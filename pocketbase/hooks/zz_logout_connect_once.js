// zz_ TEMPORÁRIO — APAGAR depois da prova (convenção zz_* do projeto).
//
// One-shot: logout + connect (QR novo) da instância zumbi
// instance_1794858668780 (autorizado pelo Dr. Caio, regra 24/12 — sessão
// morta desde 21h56, restart e webhook já tentados sem efeito).
//
//  1. DELETE /instance/logout/{name}  — encerra a sessão no celular (NÃO
//     apaga a instância, histórico nem nada no CRM).
//  2. GET  /instance/connect/{name}   — QR novo, salvo em whatsapp_instances
//     (qrcode_base64 + qr_updated_at + status='qrcode').
//  3. sync_state 'zz_logout_connect_once' marca 'done' (idempotente).
//
// NÃO envia mensagem, NÃO apaga registro, NÃO toca em kill-switch,
// prompt de IA, ai_agents nem infra do Mentor.
cronAdd('zz_logout_connect_once', '* * * * *', () => {
  const KEY = 'zz_logout_connect_once'
  const INSTANCE = 'instance_1794858668780'

  // Guard idempotente: já executou? sai.
  var guard = null
  try {
    guard = $app.findFirstRecordByFilter('sync_state', 'key = {:k}', { k: KEY })
  } catch (_) {}
  if (guard && guard.getString('last_status') === 'done') return

  var urlStr = ($secrets.get('EVOLUTION_API_URL') || '').trim()
  var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
  var baseUrl = urlStr.endsWith('/') ? urlStr.slice(0, -1) : urlStr
  var headers = { apikey: apiKey, 'Content-Type': 'application/json' }

  var steps = []
  function step(n, ok, d) {
    steps.push({ step: n, ok: ok, detail: d })
    $app.logger().info('[zz-logout] ' + n + ' ok=' + ok + ' ' + String(d).substring(0, 220))
  }

  if (!baseUrl || !apiKey) {
    step('config', false, 'EVOLUTION_API_URL/KEY ausentes')
    return
  }

  // 0. Estado antes
  try {
    var b = $http.send({
      url: baseUrl + '/instance/connectionState/' + INSTANCE,
      method: 'GET',
      headers: headers,
      timeout: 15,
    })
    step('estado_antes', true, JSON.stringify(b.json || b.statusCode))
  } catch (err0) {
    step('estado_antes', false, String(err0))
  }

  // 1. Logout (DELETE /instance/logout)
  try {
    var lo = $http.send({
      url: baseUrl + '/instance/logout/' + INSTANCE,
      method: 'DELETE',
      headers: headers,
      timeout: 30,
    })
    step(
      'logout',
      lo.statusCode >= 200 && lo.statusCode < 300,
      JSON.stringify(lo.json || lo.statusCode),
    )
  } catch (err1) {
    step('logout', false, String(err1))
  }

  // 2. Connect → QR novo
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
    step('connect', cn.statusCode >= 200 && cn.statusCode < 300, {
      http: cn.statusCode,
      tem_qr: temQr,
      state: j.instance && j.instance.state ? j.instance.state : null,
    })

    // 3. Guarda o QR no registro local (o status hook do app serve ele
    // fresco por 55s e chama /connect de novo quando expira).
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
          step('qr_cache', true, 'QR salvo em whatsapp_instances')
        }
      } catch (err2) {
        step('qr_cache', false, String(err2))
      }
    }
  } catch (err3) {
    step('connect', false, String(err3))
  }

  // 4. Marca done em sync_state (auditoria + idempotência)
  try {
    var col = $app.findCollectionByNameOrId('sync_state')
    if (!guard) {
      guard = new Record(col)
      guard.set('key', KEY)
    }
    guard.set('last_status', 'done')
    guard.set('last_sync', new Date().toISOString().replace('T', ' '))
    guard.set('details', JSON.stringify(steps))
    $app.saveNoValidate(guard)
  } catch (err4) {
    $app.logger().warn('[zz-logout] falha ao gravar sync_state', 'err', String(err4))
  }

  $app.logger().info('[zz-logout] concluído', 'tem_qr', temQr)
})
