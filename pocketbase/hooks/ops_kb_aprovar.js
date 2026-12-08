// APROVAR TODAS AS PROPOSTAS — POST /backend/v1/ops/kb-aprovar?token=...[&confirm=1]
// Aprova as fichas em status "proposta". Sem confirm=1 apenas lista.
routerAdd('POST', '/backend/v1/ops/kb-aprovar', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var aplicar = e.request.url.query().get('confirm') === '1'
  var out = { modo: aplicar ? 'APLICADO' : 'SIMULACAO', aprovadas: [], erros: [] }

  var props = []
  try {
    props = $app.findRecordsByFilter('knowledge_base', 'status = "proposta"', '+titulo', 300, 0)
  } catch (err) {
    return e.json(200, { erro: String(err) })
  }

  for (var i = 0; i < props.length; i++) {
    var r = props[i]
    out.aprovadas.push(r.getString('titulo'))
    if (!aplicar) continue
    try {
      r.set('status', 'aprovada')
      $app.saveNoValidate(r)
    } catch (err2) {
      out.erros.push(r.getString('titulo') + ': ' + String(err2))
    }
  }

  if (aplicar) {
    try {
      var ap = $app.findRecordsByFilter('knowledge_base', 'status = "aprovada"', '+titulo', 300, 0)
      out.total_aprovadas_depois = ap.length
    } catch (_) {}
  }
  return e.json(200, out)
})
