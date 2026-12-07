// DIAGNÓSTICO COMPLETO DO ESPELHAMENTO — SOMENTE LEITURA + 1 chamada de teste
// GET /backend/v1/ops/check?token=...
//   ?instance=<nome>   (default: instância connected do banco)
//   &webhook=1         testa o POST /webhook/find na Evolution (sem gravar)
//   &webhookfix=1      (com cuidado) regrava o webhook para o host desta requisição
//
// Nada aqui apaga, faz logout, reinicia instância ou envia mensagem a contato.
routerAdd('GET', '/backend/v1/ops/check', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  var q = e.request.url.query()
  var wantInstance = q.get('instance') || ''
  var out = { checks: [], instance: null, webhook: null, last_events: [] }

  function add(name, ok, detail) {
    out.checks.push({ name: name, ok: ok, detail: detail })
  }

  // ---- 1. Instância alvo ----
  var inst = null
  try {
    if (wantInstance) {
      inst = $app.findFirstRecordByFilter('whatsapp_instances', 'instance_name = {:n}', {
        n: wantInstance,
      })
    }
  } catch (_) {}
  if (!inst) {
    try {
      var conn = $app.findRecordsByFilter(
        'whatsapp_instances',
        "status = 'connected'",
        '-updated',
        10,
        0,
      )
      for (var c = 0; c < conn.length; c++) {
        var nmc = conn[c].getString('instance_name')
        if (nmc === 'metodo-vita') continue
        inst = conn[c]
        break
      }
    } catch (_) {}
  }
  if (!inst) {
    add('instancia_local', false, 'nenhum registro connected em whatsapp_instances')
    return e.json(200, out)
  }

  var instanceName = inst.getString('instance_name')
  var accountId = inst.getString('account_id')
  var userId = inst.getString('user_id')
  out.instance = {
    instance_name: instanceName,
    status: inst.getString('status'),
    phone: inst.getString('phone_number'),
    account_id: accountId,
    user_id: userId,
    last_webhook_event_at: inst.getString('last_webhook_event_at'),
    last_webhook_reconfigured_at: inst.getString('last_webhook_reconfigured_at'),
  }
  add('instancia_local', true, instanceName)

  // ---- 2. Conexão real na Evolution ----
  var urlStr = ($secrets.get('EVOLUTION_API_URL') || '').trim()
  var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
  var baseUrl = urlStr.endsWith('/') ? urlStr.slice(0, -1) : urlStr
  var headers = { apikey: apiKey, 'Content-Type': 'application/json' }

  if (baseUrl && apiKey) {
    try {
      var st = $http.send({
        url: baseUrl + '/instance/connectionState/' + instanceName,
        method: 'GET',
        headers: headers,
        timeout: 10,
      })
      var state =
        st.json && st.json.instance && st.json.instance.state ? st.json.instance.state : 'unknown'
      add('evolution_connectionState', state === 'open', { state: state, code: st.statusCode })
    } catch (err) {
      add('evolution_connectionState', false, String(err))
    }

    // ---- 3. Webhook gravado ----
    var expectedHost = e.request.host
    var expectedUrl = 'https://' + expectedHost + '/backend/v1/whatsapp/webhook'
    try {
      var wf = $http.send({
        url: baseUrl + '/webhook/find/' + instanceName,
        method: 'GET',
        headers: headers,
        timeout: 10,
      })
      var wj = wf.json || {}
      var inner = wj.webhook && typeof wj.webhook === 'object' ? wj.webhook : wj
      var actualUrl = inner.url || ''
      var actualHost = actualUrl
        .replace(/^https?:\/\//, '')
        .split('/')[0]
        .trim()
      out.webhook = {
        enabled: inner.enabled === undefined ? null : inner.enabled,
        url: actualUrl,
        host_gravado: actualHost,
        host_esperado: expectedHost,
        mesmo_host: actualHost === expectedHost,
        evento_count: (inner.events || []).length,
        tem_messages_upsert: (inner.events || []).indexOf('MESSAGES_UPSERT') >= 0,
      }
      add('webhook_url', out.webhook.mesmo_host, out.webhook)
      add('webhook_enabled', inner.enabled === true, inner.enabled)
      add('webhook_messages_upsert', out.webhook.tem_messages_upsert, null)
    } catch (err2) {
      add('webhook_find', false, String(err2))
    }
  } else {
    add('evolution_config', false, 'EVOLUTION_API_URL/KEY ausentes')
  }

  // ---- 4. Mensagens gravadas: hoje x ontem ----
  var nowSecs = Math.floor(Date.now() / 1000)
  var byJid = {}
  var msgs
  try {
    msgs = $app.findRecordsByFilter(
      'whatsapp_messages',
      'instance_name = {:n}',
      '-timestamp',
      300,
      0,
      { n: instanceName },
    )
  } catch (_) {
    msgs = []
  }
  var newestTs = 0
  for (var i = 0; i < msgs.length; i++) {
    var ts = msgs[i].getInt('timestamp') || 0
    if (ts > newestTs) newestTs = ts
    var jid = msgs[i].getString('remote_jid')
    if (!byJid[jid]) byJid[jid] = { jid: jid, count: 0, last_ts: 0, last_from_me: null }
    byJid[jid].count++
    if (ts > byJid[jid].last_ts) {
      byJid[jid].last_ts = ts
      byJid[jid].last_from_me = msgs[i].getBool('from_me')
    }
  }
  var convs = []
  for (var k in byJid) {
    convs.push({
      jid: byJid[k].jid,
      msgs: byJid[k].count,
      ultima_iso: byJid[k].last_ts > 0 ? new Date(byJid[k].last_ts * 1000).toISOString() : null,
      horas_atras:
        byJid[k].last_ts > 0 ? Math.round(((nowSecs - byJid[k].last_ts) / 3600) * 10) / 10 : null,
      ultima_from_me: byJid[k].last_from_me,
    })
  }
  convs.sort(function (a, b) {
    return (b.ultima_iso || '').localeCompare(a.ultima_iso || '')
  })
  out.last_events = convs.slice(0, 15)
  add(
    'mensagem_mais_recente',
    newestTs > 0 && nowSecs - newestTs < 3600,
    newestTs > 0
      ? {
          iso: new Date(newestTs * 1000).toISOString(),
          horas_atras: Math.round(((nowSecs - newestTs) / 3600) * 10) / 10,
        }
      : 'nenhuma mensagem',
  )

  // ---- 5. Fila e automações ----
  try {
    var pend = $app.countRecords(
      'whatsapp_messages',
      'instance_name = {:n} && pending_ai_response = true',
      { n: instanceName },
    )
    add('fila_ia_pendente', pend === 0, pend)
  } catch (_) {}
  try {
    var paused = $app.findFirstRecordByFilter(
      'care_alert_settings',
      'global_automations_paused = true',
    )
    add('automacoes_pausadas', false, 'PAUSADAS (kill-switch ativo em alguma conta)')
  } catch (_) {
    add('automacoes_pausadas', true, 'nenhuma pausa global')
  }

  return e.json(200, out)
})
