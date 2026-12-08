// DISPARAR TESTE — grava a mensagem do paciente e deixa o cron responder
// POST /backend/v1/ops/disparar-teste?token=...[&confirm=1][&historico=1]
// Body: { "mensagem": "..." }
//
// Segurança:
//  - Só roda se o modo de teste estiver ligado e não expirado.
//  - Só grava para o JID autorizado nesse modo.
//  - Nada além disso é tocado: nenhum outro contato, nenhuma outra conversa.
routerAdd('POST', '/backend/v1/ops/disparar-teste', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var aplicar = e.request.url.query().get('confirm') === '1'
  var limparHistorico = e.request.url.query().get('historico') === '0'

  var body = {}
  try {
    body = e.requestInfo().body || {}
  } catch (_) {}
  var mensagem = String(body.mensagem || '').trim()
  if (!mensagem) return e.json(400, { erro: 'informe mensagem' })

  var modo = null
  var modoBruto = null
  try {
    var rec = $app.findFirstRecordByFilter('sync_state', 'key = "ai_test_mode"')
    modoBruto = rec.get('details')
    modo = modoBruto
    if (typeof modo === 'string') modo = JSON.parse(modo)
  } catch (_) {}
  if (!modo || !modo.enabled) {
    return e.json(200, { erro: 'modo de teste desligado', bruto: String(modoBruto) })
  }
  if (modo.expires_at && new Date(modo.expires_at).getTime() < Date.now()) {
    return e.json(200, { erro: 'modo de teste expirado' })
  }
  var jid = (modo.jids && modo.jids[0]) || ''
  if (!jid) return e.json(200, { erro: 'nenhum JID autorizado' })

  var conv = null
  try {
    conv = $app.findFirstRecordByFilter('conversations', 'remote_jid = {:j}', { j: jid })
  } catch (_) {}
  if (!conv) return e.json(200, { erro: 'conversa nao encontrada para ' + jid })

  var instancia = conv.getString('instance_name')
  var accountId = conv.getString('account_id')
  var userId = conv.getString('user_id')
  var agentId = conv.getString('ai_agent_id')

  if (!agentId) {
    try {
      var ag = $app.findFirstRecordByFilter('ai_agents', 'name = "Fabiana IA"')
      agentId = ag.id
    } catch (_) {}
  }

  var out = {
    modo: aplicar ? 'APLICADO' : 'SIMULACAO',
    jid: jid,
    instancia: instancia,
    ai_enabled_antes: conv.getBool('ai_enabled'),
    agent_id: agentId,
    mensagem: mensagem,
  }

  if (!aplicar) return e.json(200, out)

  // 1) Ligar a IA nesta conversa e apontar o agente
  try {
    conv.set('ai_enabled', true)
    if (agentId) conv.set('ai_agent_id', agentId)
    // Limpa a sessão de IA para o teste não herdar contexto antigo
    if (limparHistorico) conv.set('ai_conversation_id', '')
    $app.save(conv)
  } catch (e1) {
    out.erro_conv = String(e1)
  }

  // 2) Se pediram para não usar histórico, marca as mensagens antigas como lidas
  //    (o cron busca as últimas 20 por remote_jid; não há como excluir sem apagar).
  //    Aqui apenas informamos quantas existem.
  try {
    var antigas = $app.findRecordsByFilter(
      'whatsapp_messages',
      'remote_jid = {:j} && instance_name = {:i}',
      '-timestamp',
      200,
      0,
      { j: jid, i: instancia },
    )
    out.mensagens_existentes = antigas.length
  } catch (_) {}

  // 3) Gravar a mensagem do "paciente"
  try {
    var msgCol = $app.findCollectionByNameOrId('whatsapp_messages')
    var m = new Record(msgCol)
    m.set('user_id', userId)
    if (accountId) m.set('account_id', accountId)
    m.set('instance_name', instancia)
    m.set('remote_jid', jid)
    m.set('from_me', false)
    m.set('push_name', 'Caio Candido')
    m.set('content', mensagem)
    m.set('message_type', 'conversation')
    m.set('status', 'received')
    m.set('timestamp', Math.floor(Date.now() / 1000))
    m.set('origin', 'paciente')
    m.set('pending_ai_response', true)
    m.set('message_id', 'teste_' + $security.randomString(12))
    $app.save(m)
    out.mensagem_gravada_id = m.id
    out.proximo_cron = 'em ate 5 minutos'
  } catch (e2) {
    out.erro_msg = String(e2)
  }

  return e.json(200, out)
})
