// PREPARAR A CONVERSA DE TESTE — POST /backend/v1/ops/preparar-teste?token=...[&confirm=1]
// Desarquiva a conversa do JID autorizado e garante IA ligada + agente correto.
routerAdd('POST', '/backend/v1/ops/preparar-teste', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var aplicar = e.request.url.query().get('confirm') === '1'
  var jid = '553599716747@s.whatsapp.net'

  var conv = null
  try {
    conv = $app.findFirstRecordByFilter('conversations', 'remote_jid = {:j}', { j: jid })
  } catch (_) {}
  if (!conv) return e.json(200, { erro: 'conversa nao encontrada' })

  var agentId = ''
  try {
    var ag = $app.findFirstRecordByFilter('ai_agents', 'name = "Fabiana IA"')
    agentId = ag.id
  } catch (_) {}

  var out = {
    modo: aplicar ? 'APLICADO' : 'SIMULACAO',
    antes: {
      arquivada: conv.getBool('archived'),
      ai_enabled: conv.getBool('ai_enabled'),
      agent_id: conv.getString('ai_agent_id'),
    },
    agent_id_alvo: agentId,
  }

  if (aplicar) {
    try {
      conv.set('archived', false)
      conv.set('ai_enabled', true)
      if (agentId) conv.set('ai_agent_id', agentId)
      $app.save(conv)
      out.aplicado = true
      out.depois = {
        arquivada: conv.getBool('archived'),
        ai_enabled: conv.getBool('ai_enabled'),
        agent_id: conv.getString('ai_agent_id'),
      }
    } catch (err) {
      out.erro = String(err)
    }
  }
  return e.json(200, out)
})
