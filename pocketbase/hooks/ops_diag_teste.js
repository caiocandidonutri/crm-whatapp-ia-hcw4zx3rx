// DIAGNÓSTICO DA ÚLTIMA MENSAGEM DE TESTE — GET /backend/v1/ops/diag-teste?token=...
routerAdd('GET', '/backend/v1/ops/diag-teste', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var out = {}
  var jid = '553599716747@s.whatsapp.net'

  try {
    var msgs = $app.findRecordsByFilter(
      'whatsapp_messages',
      'remote_jid = {:j}',
      '-created',
      5,
      0,
      { j: jid },
    )
    out.ultimas = msgs.map(function (m) {
      return {
        id: m.id,
        de_mim: m.getBool('from_me'),
        pendente: m.getBool('pending_ai_response'),
        tipo: m.getString('message_type'),
        content: m.getString('content').substring(0, 90),
        erro_ia: m.getString('ai_response_error').substring(0, 300),
        tentativa: String(m.get('ai_response_attempted_at')),
        criado: String(m.get('created')),
      }
    })
  } catch (err) {
    out.err_msgs = String(err)
  }

  try {
    var conv = $app.findFirstRecordByFilter('conversations', 'remote_jid = {:j}', { j: jid })
    out.conversa = {
      ai_enabled: conv.getBool('ai_enabled'),
      agent_id: conv.getString('ai_agent_id'),
      arquivada: conv.getBool('archived'),
      instancia: conv.getString('instance_name'),
      account_id: conv.getString('account_id'),
      ai_conv_id: conv.getString('ai_conversation_id'),
      last_message: conv.getString('last_message').substring(0, 80),
    }
  } catch (err2) {
    out.err_conv = String(err2)
  }

  try {
    var rec = $app.findFirstRecordByFilter('sync_state', 'key = "ai_test_mode"')
    out.modo_teste = String(rec.get('details'))
  } catch (_) {}

  return e.json(200, out)
})
