// REABERTURA SEM DESCONECTAR — GET /backend/v1/ops/revive?token=...&instance=...&mode=...
//
// Tenta fazer o Baileys voltar a entregar eventos SEM logout e SEM QR:
//   mode=restart  -> POST /instance/restart/{name}   (já tentado, mantém pareamento)
//   mode=reconnect-> POST /instance/connect/{name}   (reabre o socket reusando as credenciais salvas)
//   mode=webhook  -> regrava o webhook com o host correto (shrd04)
//   mode=all      -> restart + connect + webhook
//
// Nenhum modo chama /instance/logout nem /instance/delete. Se o pareamento
// estiver válido do lado do WhatsApp, o connect devolve state 'open' sem QR.
routerAdd('GET', '/backend/v1/ops/revive', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  var q = e.request.url.query()
  var instanceName = q.get('instance') || 'instance_1794858668780'
  var mode = q.get('mode') || 'all'

  var urlStr = ($secrets.get('EVOLUTION_API_URL') || '').trim()
  var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
  var baseUrl = urlStr.endsWith('/') ? urlStr.slice(0, -1) : urlStr
  var headers = { apikey: apiKey, 'Content-Type': 'application/json' }
  if (!baseUrl || !apiKey) return e.json(200, { success: false, error: 'evolution_config_missing' })

  var out = { instance: instanceName, mode: mode, steps: [] }
  function step(n, ok, d) {
    out.steps.push({ step: n, ok: ok, detail: d })
  }

  function state() {
    try {
      var r = $http.send({
        url: baseUrl + '/instance/connectionState/' + instanceName,
        method: 'GET',
        headers: headers,
        timeout: 15,
      })
      return r.json && r.json.instance ? r.json.instance.state : null
    } catch (_) {
      return null
    }
  }

  step('estado_inicial', true, state())

  if (mode === 'restart' || mode === 'all') {
    try {
      var r1 = $http.send({
        url: baseUrl + '/instance/restart/' + instanceName,
        method: 'POST',
        headers: headers,
        body: JSON.stringify({}),
        timeout: 60,
      })
      step('restart', r1.statusCode < 300, { http: r1.statusCode })
    } catch (err1) {
      step('restart', false, String(err1))
    }
  }

  if (mode === 'reconnect' || mode === 'all') {
    try {
      var r2 = $http.send({
        url: baseUrl + '/instance/connect/' + instanceName,
        method: 'GET',
        headers: headers,
        timeout: 40,
      })
      var j2 = r2.json || {}
      var b64 = j2.base64 || (j2.qrcode && j2.qrcode.base64) || ''
      step('connect', r2.statusCode < 300, {
        http: r2.statusCode,
        pediu_qr: !!b64,
        state: j2.instance && j2.instance.state ? j2.instance.state : null,
      })
      out.pediu_qr = !!b64
    } catch (err2) {
      step('connect', false, String(err2))
    }
  }

  if (mode === 'webhook' || mode === 'all') {
    // Regrava o webhook no host que está servindo AGORA (shrd04), mantendo todos os eventos.
    var expected = 'https://' + e.request.host + '/backend/v1/whatsapp/webhook'
    try {
      var r3 = $http.send({
        url: baseUrl + '/webhook/set/' + instanceName,
        method: 'POST',
        headers: headers,
        body: JSON.stringify({
          webhook: {
            enabled: true,
            url: expected,
            byEvents: false,
            base64: true,
            events: [
              'APPLICATION_STARTUP',
              'QRCODE_UPDATED',
              'MESSAGES_SET',
              'MESSAGES_UPSERT',
              'MESSAGES_UPDATE',
              'MESSAGES_DELETE',
              'SEND_MESSAGE',
              'CONTACTS_SET',
              'CONTACTS_UPSERT',
              'CONTACTS_UPDATE',
              'PRESENCE_UPDATE',
              'CHATS_SET',
              'CHATS_UPSERT',
              'CHATS_UPDATE',
              'CHATS_DELETE',
              'GROUPS_UPSERT',
              'GROUP_UPDATE',
              'GROUP_PARTICIPANTS_UPDATE',
              'CONNECTION_UPDATE',
              'CALL',
            ],
          },
        }),
        timeout: 30,
      })
      step('webhook', r3.statusCode < 300, { http: r3.statusCode, url: expected })
    } catch (err3) {
      step('webhook', false, String(err3))
    }
  }

  step('estado_final', true, state())
  $app.logger().info('ops_revive', 'instance', instanceName, 'mode', mode)
  return e.json(200, out)
})
