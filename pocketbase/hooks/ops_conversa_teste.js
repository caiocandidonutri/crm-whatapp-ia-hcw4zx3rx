// CONVERSA DO NUMERO DE TESTE — GET /backend/v1/ops/conversa-teste?token=...[&confirm=1&min=120]
// Mostra as últimas mensagens da conversa do 6747 e o estado da resposta da IA.
routerAdd('GET', '/backend/v1/ops/conversa-teste', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var jid = String(e.request.url.query().get('jid') || '553599716747@s.whatsapp.net')
  var out = { jid: jid, conversas: [], mensagens: [], recentes: [] }

  // Conversas do JID
  try {
    var convs = $app.findRecordsByFilter('conversations', 'remote_jid = {:j}', '-updated', 10, 0, {
      j: jid,
    })
    out.conversas = convs.map(function (c) {
      return {
        id: c.id,
        instancia: c.getString('instance_name'),
        ai_enabled: c.getBool('ai_enabled'),
        agente: c.getString('ai_agent_id'),
        atualizado: String(c.get('updated')).substring(0, 19),
      }
    })
  } catch (err) {
    out.erro_conv = String(err)
  }

  // Mensagens do JID (mais recentes)
  try {
    var msgs = $app.findRecordsByFilter(
      'whatsapp_messages',
      'remote_jid = {:j}',
      '-timestamp',
      25,
      0,
      { j: jid },
    )
    out.mensagens = msgs.map(function (m) {
      return {
        id: m.id,
        de_mim: m.getBool('from_me'),
        instancia: m.getString('instance_name'),
        conteudo: (m.getString('content') || '').substring(0, 90),
        ts: m.getInt('timestamp'),
        pendente_ia: m.getBool('pending_ai_response'),
        erro_ia: (m.getString('ai_response_error') || '').substring(0, 90),
        tipo: m.getString('message_type'),
      }
    })
  } catch (err2) {
    out.erro_msgs = String(err2)
  }

  // Últimas mensagens da coleção inteira, para ver se a IA respondeu algo
  try {
    var recs = $app.findRecordsByFilter('whatsapp_messages', '', '-timestamp', 12, 0)
    out.recentes = recs.map(function (r) {
      return {
        jid: r.getString('remote_jid'),
        de_mim: r.getBool('from_me'),
        conteudo: (r.getString('content') || '').substring(0, 60),
        ts: r.getInt('timestamp'),
        pendente: r.getBool('pending_ai_response'),
      }
    })
  } catch (_) {}

  return e.json(200, out)
})
