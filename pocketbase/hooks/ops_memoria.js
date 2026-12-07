// FICHAS DA MEMÓRIA CLÍNICA — SOMENTE LEITURA
// GET /backend/v1/ops/memoria?token=...[&status=proposta][&full=1]
routerAdd('GET', '/backend/v1/ops/memoria', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  var st = e.request.url.query().get('status') || ''
  var full = e.request.url.query().get('full') === '1'
  var filt = st ? 'status = "' + st + '"' : ''

  var fichas = []
  try {
    var recs = $app.findRecordsByFilter('knowledge_base', filt, '+titulo', 300, 0)
    for (var i = 0; i < recs.length; i++) {
      var r = recs[i]
      var resp = r.getString('resposta') || ''
      fichas.push({
        id: r.id,
        titulo: r.getString('titulo'),
        categoria: r.getString('categoria'),
        status: r.getString('status'),
        origem: r.getString('origem'),
        pergunta: r.getString('pergunta') || '',
        resposta: full ? resp : resp.substring(0, 200),
        tamanho: resp.length,
      })
    }
  } catch (err) {
    return e.json(200, { error: String(err) })
  }

  return e.json(200, { filtro: st || 'todas', total: fichas.length, fichas: fichas })
})
