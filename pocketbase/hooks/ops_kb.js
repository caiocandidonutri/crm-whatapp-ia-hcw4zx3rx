// LISTA DE FICHAS DA MEMÓRIA CLÍNICA — SOMENTE LEITURA
// GET /backend/v1/ops/kb?token=...[&status=proposta|aprovada|arquivada][&full=1]
// Devolve titulo, categoria, status, origem, pergunta e resposta de cada ficha.
routerAdd('GET', '/backend/v1/ops/kb', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var q = e.request.url.query()
  var status = q.get('status') || ''
  var full = q.get('full') === '1'

  var filter = ''
  if (status) filter = 'status = "' + status + '"'

  var out = { filtro: status || '(todas)', total: 0, fichas: [] }
  try {
    var recs = $app.findRecordsByFilter('knowledge_base', filter, '+titulo', 300, 0)
    out.total = recs.length
    for (var i = 0; i < recs.length; i++) {
      var r = recs[i]
      var resp = r.getString('resposta') || ''
      out.fichas.push({
        id: r.id,
        titulo: r.getString('titulo'),
        categoria: r.getString('categoria'),
        status: r.getString('status'),
        origem: r.getString('origem'),
        pergunta: r.getString('pergunta') || '',
        resposta: full ? resp : resp.substring(0, 240),
        tamanho: resp.length,
      })
    }
  } catch (err) {
    out.error = String(err)
  }
  return e.json(200, out)
})
