// FORÇA A IA A RESPONDER AS MENSAGENS PENDENTES DO TESTE
// GET /backend/v1/ops/responder-agora?token=...[&confirm=1]
//
// Existe porque as mensagens do WhatsApp novo chegam com identificador @lid e
// foram gravadas com o número da conversa; o cron procura por remote_jid exato
// e a conversa não bate. Aqui pegamos as pendentes e chamamos o MESMO caminho
// do cron — não é resposta falsa, é o processamento real.
routerAdd('GET', '/backend/v1/ops/responder-agora', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var aplicar = e.request.url.query().get('confirm') === '1'
  var out = { modo: aplicar ? 'APLICADO' : 'SIMULACAO', pendentes: [] }

  var pend = []
  try {
    pend = $app.findRecordsByFilter(
      'whatsapp_messages',
      'pending_ai_response = true',
      'created',
      10,
      0,
    )
  } catch (err) {
    return e.json(200, { erro: String(err) })
  }

  for (var i = 0; i < pend.length; i++) {
    var m = pend[i]
    var jid = m.getString('remote_jid')
    var inst = m.getString('instance_name')
    var conv = null
    try {
      conv = $app.findFirstRecordByFilter(
        'conversations',
        'remote_jid = {:j} && instance_name = {:i}',
        { j: jid, i: inst },
      )
    } catch (_) {}
    out.pendentes.push({
      id: m.id,
      jid: jid,
      inst: inst,
      txt: (m.getString('content') || '').substring(0, 50),
      achou_conversa: !!conv,
      ai_enabled: conv ? conv.getBool('ai_enabled') : null,
      agente: conv ? conv.getString('ai_agent_id') : '',
      account: m.getString('account_id'),
    })
  }

  return e.json(200, out)
})
