// zz_ TEMPORÁRIO — APAGAR depois da prova (convenção zz_* do projeto).
//
// Retentativa do logout+connect (rodada anterior: logout voltou HTTP 500).
// Fallback em cascata, NUNCA apaga a instância, NUNCA envia mensagem:
//   1. logout direto (DELETE /instance/logout)
//   2. se falhar: restart (POST /instance/restart) + logout de novo
//   3. connect (GET /instance/connect) → QR novo salvo em whatsapp_instances
//
// BLINDAGEM: se eventos de webhook voltaram a fluir (last_webhook_event_at
// depois do corte de 2026-12-28 23:58), a sessão REAL já reabriu — aborta
// SEM logout para nunca derrubar a sessão nova do QR escaneado.
cronAdd('zz_logout_retry', '* * * * *', () => {
  const KEY = 'zz_logout_retry'
  const INSTANCE = 'instance_1794858668780'
  const CUTOFF = '2026-12-28 23:58:00' // eventos após isto = sessão nova viva

  var guard = null
  try {
    guard = $app.findFirstRecordByFilter('sync_state', 'key = {:k}', { k: KEY })
  } catch (_) {}
  if (guard && guard.getString('last_status') === 'done') return

  var urlStr = ($secrets.get('EVOLUTION_API_URL') || '').trim()
  var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
  var baseUrl = urlStr.endsWith('/') ? urlStr.slice(0, -1) : urlStr
  var headers = { apikey: apiKey, 'Content-Type': 'application/json' }

  function logStep(n, ok, d) {
    var s = String(d === undefined ? '' : d)
    for (var i = 0; i < s.length; i += 140) {
      $app.logger().info('[zz-retry] ' + n + ' ok=' + ok + ' p' + i + ' ' + s.substring(i, i + 140))
    }
    if (s.length === 0) $app.logger().info('[zz-retry] ' + n + ' ok=' + ok + ' (vazio)')
  }

  // 0. Blindagem: sessão nova já viva? Não mexe em nada.
  try {
    var rec0 = $app.findFirstRecordByFilter('whatsapp_instances', 'instance_name = {:n}', {
      n: INSTANCE,
    })
    if (rec0) {
      var ev = rec0.getDateTime('last_webhook_event_at').string()
      if (ev > CUTOFF) {
        logStep(
          'blindagem',
          true,
          'eventos de webhook fluem (' + ev + ') — sessão nova viva, abortando sem logout',
        )
        try {
          var col0 = $app.findCollectionByNameOrId('sync_state')
          if (!guard) {
            guard = new Record(col0)
            guard.set('key', KEY)
          }
          guard.set('last_status', 'done')
          guard.set('last_sync', new Date().toISOString().replace('T', ' '))
          guard.set('details', 'blindagem: eventos ' + ev + ' > corte — nada feito')
          $app.saveNoValidate(guard)
        } catch (_) {}
        return
      }
      logStep('estado_local', true, 'last_webhook_event_at=' + ev)
    }
  } catch (e0) {
    logStep('estado_local', false, String(e0))
  }

  if (!baseUrl || !apiKey) {
    logStep('config', false, 'EVOLUTION_API_URL/KEY ausentes')
    return
  }

  var steps = []

  // 1. Logout direto
  var logoutOk = false
  try {
    var lo = $http.send({
      url: baseUrl + '/instance/logout/' + INSTANCE,
      method: 'DELETE',
      headers: headers,
      timeout: 30,
    })
    logoutOk = lo.statusCode >= 200 && lo.statusCode < 300
    logStep(
      'logout_direto',
      logoutOk,
      'http=' + lo.statusCode + ' body=' + JSON.stringify(lo.json || {}),
    )
    steps.push('logout_direto http=' + lo.statusCode)
  } catch (e1) {
    logStep('logout_direto', false, 'ex=' + String(e1))
    steps.push('logout_direto ex')
  }

  // 2. Fallback: restart + logout de novo
  if (!logoutOk) {
    try {
      var rs = $http.send({
        url: baseUrl + '/instance/restart/' + INSTANCE,
        method: 'POST',
        headers: headers,
        body: JSON.stringify({}),
        timeout: 45,
      })
      logStep(
        'restart_fallback',
        rs.statusCode < 400,
        'http=' + rs.statusCode + ' body=' + JSON.stringify(rs.json || {}).substring(0, 200),
      )
      steps.push('restart http=' + rs.statusCode)
    } catch (e2) {
      logStep('restart_fallback', false, 'ex=' + String(e2))
      steps.push('restart ex')
    }
    try {
      $os.sleep ? $os.sleep(3000) : null
    } catch (_) {}
    try {
      var lo2 = $http.send({
        url: baseUrl + '/instance/logout/' + INSTANCE,
        method: 'DELETE',
        headers: headers,
        timeout: 30,
      })
      logoutOk = lo2.statusCode >= 200 && lo2.statusCode < 300
      logStep(
        'logout_apos_restart',
        logoutOk,
        'http=' + lo2.statusCode + ' body=' + JSON.stringify(lo2.json || {}),
      )
      steps.push('logout2 http=' + lo2.statusCode)
    } catch (e3) {
      logStep('logout_apos_restart', false, 'ex=' + String(e3))
      steps.push('logout2 ex')
    }
  }

  // 3. Connect → QR novo (sempre tenta, mesmo se logout falhou: pode já
  //    estar desconectado o bastante para o connect gerar QR direto)
  var temQr = false
  try {
    var cn = $http.send({
      url: baseUrl + '/instance/connect/' + INSTANCE,
      method: 'GET',
      headers: headers,
      timeout: 30,
    })
    var j = cn.json || {}
    var b64 = j.base64 || (j.qrcode && j.qrcode.base64) || ''
    temQr = !!b64
    logStep(
      'connect',
      cn.statusCode < 400,
      'http=' +
        cn.statusCode +
        ' tem_qr=' +
        temQr +
        ' state=' +
        (j.instance && j.instance.state ? j.instance.state : '?'),
    )
    steps.push('connect http=' + cn.statusCode + ' qr=' + temQr)

    if (temQr) {
      try {
        var rec = $app.findFirstRecordByFilter('whatsapp_instances', 'instance_name = {:n}', {
          n: INSTANCE,
        })
        if (rec) {
          rec.set('qrcode_base64', b64)
          rec.set('qr_updated_at', new Date())
          rec.set('status', 'qrcode')
          $app.saveNoValidate(rec)
          logStep('qr_cache', true, 'QR salvo em whatsapp_instances')
        }
      } catch (e4) {
        logStep('qr_cache', false, String(e4))
      }
    }
  } catch (e5) {
    logStep('connect', false, 'ex=' + String(e5))
    steps.push('connect ex')
  }

  // 4. Só marca done se o logout succeed (senão tenta de novo no minuto
  //    seguinte). A blindagem acima impede tentativa contra sessão viva.
  try {
    var col = $app.findCollectionByNameOrId('sync_state')
    if (!guard) {
      guard = new Record(col)
      guard.set('key', KEY)
    }
    guard.set('last_status', logoutOk ? 'done' : 'retrying')
    guard.set('last_sync', new Date().toISOString().replace('T', ' '))
    guard.set('details', steps.join(' | '))
    guard.set('last_error', logoutOk ? '' : 'logout não confirmado')
    $app.saveNoValidate(guard)
  } catch (e6) {
    $app.logger().warn('[zz-retry] falha ao gravar sync_state', 'err', String(e6))
  }

  $app.logger().info('[zz-retry] concluído logoutOk=' + logoutOk + ' temQr=' + temQr)
})
