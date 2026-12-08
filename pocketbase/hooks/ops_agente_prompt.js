// EXTRATO DE FICHA / PROMPT — GET /backend/v1/ops/agente-prompt?token=...&id=...
// Somente leitura, para inspeção.
routerAdd('GET', '/backend/v1/ops/agente-prompt', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var id = e.request.url.query().get('id') || ''
  var out = { agentes: [] }
  try {
    var recs = $app.findRecordsByFilter('ai_agents', '', '+name', 50, 0)
    for (var i = 0; i < recs.length; i++) {
      var r = recs[i]
      var p = r.getString('system_prompt')
      var item = { id: r.id, nome: r.getString('name'), tamanho: p.length }
      if (id && r.id === id) item.prompt = p
      out.agentes.push(item)
    }
  } catch (err) {
    out.err = String(err)
  }
  return e.json(200, out)
})
