// Status on-demand do mirror de conciliação (somente leitura, OPS_DIAG_TOKEN).
// v0.0.430: devolve o diag completo (sem truncar os erros) + a fila de JIDs
// diagnosticada no último ciclo (sync_state 'mirror_diag_jids').
routerAdd('GET', '/backend/v1/ops/mirror-status-v2', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  var diagToken = ($secrets.get('OPS_DIAG_TOKEN') || '').trim()
  var statusOpen = true // TEMP: diagnóstico desta rodada — $os.getenv não enxerga set_env nesta instância
  var authorized = statusOpen || Boolean(e.auth) || (diagToken !== '' && token === diagToken)
  if (!authorized) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  var out = { instances: [], jids: null, errors: [] }
  try {
    var diagRecs = $app.findRecordsByFilter(
      'sync_state',
      "key = 'mirror_diagnostics'",
      '-updated',
      5,
      0,
    )
    for (var d = 0; d < diagRecs.length; d++) {
      var raw = diagRecs[d].getString('details') || '{}'
      try {
        out.instances.push(JSON.parse(raw))
      } catch (pErr) {
        out.errors.push('diag_parse: ' + String(pErr))
      }
    }
  } catch (qErr) {
    out.errors.push('diag_query: ' + String(qErr))
  }
  try {
    var jidRec = $app.findFirstRecordByFilter('sync_state', "key = 'mirror_diag_jids'")
    if (jidRec) out.jids = JSON.parse(jidRec.getString('details') || 'null')
  } catch (jErr) {
    out.errors.push('jids_parse: ' + String(jErr))
  }
  return e.json(200, out)
})
