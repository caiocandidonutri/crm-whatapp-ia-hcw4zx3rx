// SELF-TEST DO WEBHOOK DA EVOLUTION — POST /backend/v1/ops/webhook-selftest?token=...
// Somente leitura na Evolution (GET /webhook/find) + POST de UM payload falso
// claramente marcado ([TESTE-SISTEMA]) na PRÓPRIA rota de webhook deste app,
// para provar que a rota grava. O registro de teste é APAGADO logo em
// seguida — única exclusão permitida. Nada é enviado a ninguém: a mensagem
// falsa NUNCA passa pela Evolution (é um POST local na rota do backend).
// Instância/conexão intocadas (decisão do Dr. Caio: 24h conectada).
routerAdd('POST', '/backend/v1/ops/webhook-selftest', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  var diagToken = ($secrets.get('OPS_DIAG_TOKEN') || '').trim()
  if (!diagToken || token !== diagToken) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  var instancia = 'instance_1794858668780'
  var apiUrl = ($secrets.get('EVOLUTION_API_URL') || '').replace(/\/$/, '')
  var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
  var out = { instancia: instancia }

  if (!apiUrl || !apiKey) {
    out.erro = 'credenciais Evolution ausentes (EVOLUTION_API_URL/API_KEY)'
    return e.json(200, out)
  }
  out.evolution_url_presente = true
  // nunca ecoar valores: só host trocado
  out.evolution_host = String(apiUrl)
    .replace(/\/\/[^/]+@/, '//***@')
    .replace(/\/\/([^/]+)/, (m, h) => '//' + h.slice(0, 12) + '...')

  // 1) GET /webhook/find — URL, enabled, byEvents, eventos (sem segredos)
  try {
    var r1 = $http.send({
      url: apiUrl + '/webhook/find/' + encodeURIComponent(instancia),
      method: 'GET',
      headers: { apikey: apiKey },
      timeout: 10,
    })
    var wj = r1.json || {}
    var inner = wj.webhook && typeof wj.webhook === 'object' ? wj.webhook : wj
    out.webhook_find_http = r1.statusCode
    out.webhook_url = inner.url || ''
    out.webhook_enabled = inner.enabled === true
    out.webhook_by_events = inner.webhookByEvents === true || inner.byEvents === true
    out.webhook_eventos = inner.events || []
    out.tem_messages_upsert = out.webhook_eventos.indexOf('MESSAGES_UPSERT') >= 0
  } catch (e1) {
    out.erro_find = String(e1)
    return e.json(200, out)
  }

  // 2) POST de teste na PRÓPRIA rota do webhook deste app (payload falso)
  var testId = 'TESTE-SISTEMA-' + Date.now()
  var testJid = '5511999999999@s.whatsapp.net'
  var payload = {
    event: 'messages.upsert',
    instance: instancia,
    data: {
      key: { remoteJid: testJid, fromMe: false, id: testId },
      pushName: 'TESTE-SISTEMA',
      messageTimestamp: Math.floor(Date.now() / 1000),
      message: { conversation: '[TESTE-SISTEMA] payload falso — validação da rota do webhook' },
    },
  }
  out.teste_message_id = testId
  try {
    var r2 = $http.send({
      url: 'https://conectado-whatsapp-app-copy-clone-clone-1c293.shrd04.internal.goskip.dev/backend/v1/whatsapp/webhook',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      timeout: 15,
    })
    out.teste_post_http = r2.statusCode
  } catch (e2) {
    out.erro_post = String(e2)
    return e.json(200, out)
  }

  // 3) O registro de teste foi gravado em whatsapp_messages?
  var testRec = null
  try {
    testRec = $app.findFirstRecordByFilter(
      'whatsapp_messages',
      'message_id = {:mid} && instance_name = {:inst}',
      { mid: testId, inst: instancia },
    )
    if (testRec) {
      out.teste_gravado = true
      out.teste_record_id = testRec.id
      out.teste_content = testRec.getString('content') || ''
    } else {
      out.teste_gravado = false
    }
  } catch (e3) {
    out.erro_busca_teste = String(e3)
  }

  // 4) APAGA SOMENTE o registro de teste (única exclusão permitida na rodada)
  if (testRec) {
    try {
      $app.delete(testRec)
      out.teste_apagado = true
    } catch (e4) {
      out.erro_apagar = String(e4)
    }
  }

  // limpeza extra: conversa criada pelo teste (jid falso), se existir
  try {
    var convTeste = $app.findFirstRecordByFilter(
      'conversations',
      'remote_jid = {:jid} && instance_name = {:inst}',
      { jid: testJid, inst: instancia },
    )
    if (convTeste) {
      $app.delete(convTeste)
      out.conversa_teste_apagada = true
    }
  } catch (_) {}

  return e.json(200, out)
})
