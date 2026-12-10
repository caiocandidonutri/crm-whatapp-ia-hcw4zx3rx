// ESTADO DAS CONVERSAS E DA ATIVAÇÃO — GET /backend/v1/ops/conversas-ia?token=...[&confirm=1&jid=...]
routerAdd('GET', '/backend/v1/ops/conversas-ia', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var out = { ativas: [], total: 0, por_status: {} }

  var convs = []
  try {
    convs = $app.findRecordsByFilter('conversations', '', '-updated', 300, 0)
  } catch (err) {
    return e.json(200, { erro: String(err) })
  }
  out.total = convs.length

  for (var i = 0; i < convs.length; i++) {
    var c = convs[i]
    var st = c.getString('status') || '(vazio)'
    out.por_status[st] = (out.por_status[st] || 0) + 1
    if (c.getBool('ai_enabled')) {
      out.ativas.push({
        id: c.id,
        jid: c.getString('remote_jid'),
        nome: c.getString('contact_name'),
        agente: c.getString('ai_agent_id'),
        instancia: c.getString('instance_name'),
        atualizado: String(c.get('updated')).substring(0, 16),
      })
    }
  }

  // A conversa do número de teste
  var jidTeste = String(e.request.url.query().get('jid') || '553599716747@s.whatsapp.net')
  try {
    var t = $app.findRecordsByFilter('conversations', 'remote_jid = {:j}', '-updated', 10, 0, {
      j: jidTeste,
    })
    out.conversas_do_teste = t.map(function (r) {
      return {
        id: r.id,
        instancia: r.getString('instance_name'),
        ai_enabled: r.getBool('ai_enabled'),
        agente: r.getString('ai_agent_id'),
        status: r.getString('status'),
        atualizado: String(r.get('updated')).substring(0, 16),
      }
    })
  } catch (_) {}

  return e.json(200, out)
})
