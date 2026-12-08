// RECONFIGURAR WEBHOOK NA INSTANCIA CERTA — POST /backend/v1/ops/webhook-fix?token=...[&confirm=1]
// Aponta o webhook da Evolution para o host atual (shrd04). Foi isto que
// destravou o recebimento em 2026-12-07.
routerAdd('POST', '/backend/v1/ops/webhook-fix', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var aplicar = e.request.url.query().get('confirm') === '1'

  var instancia = 'instance_1794858668780'
  var apiUrl = ($secrets.get('EVOLUTION_API_URL') || '').replace(/\/$/, '')
  var apiKey = $secrets.get('EVOLUTION_API_KEY') || ''
  var alvo =
    'https://conectado-whatsapp-app-copy-clone-clone-1c293.shrd04.internal.goskip.dev/backend/v1/whatsapp/webhook'

  var out = { modo: aplicar ? 'APLICADO' : 'SIMULACAO', instancia: instancia, url_alvo: alvo }

  if (!apiUrl || !apiKey) return e.json(200, { erro: 'credenciais Evolution ausentes' })

  // estado atual
  try {
    var r1 = $http.send({
      url: apiUrl + '/webhook/find/' + instancia,
      method: 'GET',
      headers: { apikey: apiKey },
      timeout: 20,
    })
    out.webhook_atual = r1.json || r1.body
  } catch (e1) {
    out.erro_ler = String(e1)
  }

  if (!aplicar) return e.json(200, out)

  var eventos = [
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
  ]

  try {
    var r2 = $http.send({
      url: apiUrl + '/webhook/set/' + instancia,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: apiKey },
      body: JSON.stringify({
        webhook: {
          enabled: true,
          url: alvo,
          byEvents: false,
          base64: false,
          events: eventos,
        },
      }),
      timeout: 30,
    })
    out.set_status = r2.statusCode
    out.set_resposta = (r2.json && JSON.stringify(r2.json).substring(0, 400)) || ''
  } catch (e2) {
    out.erro_set = String(e2)
  }

  // confirmar
  try {
    var r3 = $http.send({
      url: apiUrl + '/webhook/find/' + instancia,
      method: 'GET',
      headers: { apikey: apiKey },
      timeout: 20,
    })
    out.webhook_depois = r3.json || r3.body
  } catch (e3) {
    out.erro_confirmar = String(e3)
  }

  return e.json(200, out)
})
