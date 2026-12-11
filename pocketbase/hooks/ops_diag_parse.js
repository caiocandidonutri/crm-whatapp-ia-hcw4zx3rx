// DIAGNOSTICA POR QUE O OBJETO PARSEADO VEM SEM OS CAMPOS
// GET /backend/v1/ops/diag-parse?token=...
routerAdd('GET', '/backend/v1/ops/diag-parse', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var out = {}
  var rec = $app.findFirstRecordByFilter('sync_state', 'key = "ai_test_mode"')
  var bruto = rec.get('details')
  out.tipo = typeof bruto
  out.chaves = Object.keys(bruto || {})
  out.bruto = String(bruto).substring(0, 200)

  // parse direto
  var d = null
  try {
    d = JSON.parse(String(bruto))
  } catch (err) {
    out.erro = String(err)
  }
  out.parse_tipo = typeof d
  out.parse_chaves = d ? Object.keys(d) : null
  out.parse_enabled = d ? d['enabled'] : null
  out.parse_enabled_dot = d ? d.enabled : null
  out.parse_json = d ? JSON.stringify(d).substring(0, 200) : null

  return e.json(200, out)
})
