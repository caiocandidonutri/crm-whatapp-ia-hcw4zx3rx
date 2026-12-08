// DIAGNÓSTICO: por que o automático não dispara — GET /backend/v1/ops/diag-auto?token=...
// Compara, para o JID de teste, a conversa de cada instância e qual delas o
// webhook alimenta. Somente leitura.
routerAdd('GET', '/backend/v1/ops/diag-auto', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  var jid = '553599716747@s.whatsapp.net'
  var out = { jid: jid, conversas: [], mensagens: [] }

  // Conversas desse JID, por instância
  try {
    var cs = $app.findRecordsByFilter('conversations', 'remote_jid = {:j}', '', 20, 0, { j: jid })
    out.conversas = cs.map(function (c) {
      return {
        id: c.id,
        instancia: c.getString('instance_name'),
        ai_enabled: c.getBool('ai_enabled'),
        agent_id: c.getString('ai_agent_id'),
        arquivada: c.getBool('archived'),
      }
    })
  } catch (err) {
    out.err_conv = String(err)
  }

  // Mensagens desse JID: instância gravada e pendência
  try {
    var ms = $app.findRecordsByFilter('whatsapp_messages', 'remote_jid = {:j}', '-created', 6, 0, {
      j: jid,
    })
    out.mensagens = ms.map(function (m) {
      return {
        criado: String(m.get('created')),
        de_mim: m.getBool('from_me'),
        instancia: m.getString('instance_name'),
        pendente: m.getBool('pending_ai_response'),
        tentou: String(m.get('ai_response_attempted_at')),
        origem: m.getString('origin'),
        txt: m.getString('content').substring(0, 45),
      }
    })
  } catch (err2) {
    out.err_msg = String(err2)
  }

  // Instância realmente conectada
  try {
    var insts = $app.findRecordsByFilter(
      'whatsapp_instances',
      'status = "connected"',
      '-updated',
      10,
      0,
    )
    out.conectadas = insts.map(function (i) {
      return { nome: i.getString('instance_name'), tel: i.getString('phone_number') }
    })
  } catch (_) {}

  return e.json(200, out)
})
