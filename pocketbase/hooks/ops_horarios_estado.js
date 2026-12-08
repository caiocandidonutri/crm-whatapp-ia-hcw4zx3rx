// ESTADO DOS HORÁRIOS — GET /backend/v1/ops/horarios-estado?token=...
// Mostra, por conta, cada registro de business_hours com todos os campos.
// Somente leitura.
routerAdd('GET', '/backend/v1/ops/horarios-estado', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  var out = { contas: {}, total: 0 }

  try {
    var recs = $app.findRecordsByFilter('business_hours', '', '+account_id', 300, 0)
    out.total = recs.length
    for (var i = 0; i < recs.length; i++) {
      var r = recs[i]
      var aid = r.getString('account_id')
      if (!out.contas[aid]) out.contas[aid] = []
      out.contas[aid].push({
        id: r.id,
        dia: r.getInt('dia_semana'),
        ativo: r.getBool('ativo'),
        abre: r.getString('abre'),
        fecha: r.getString('fecha'),
        unidade: r.getString('unidade'),
        criado: String(r.get('created')),
        atualizado: String(r.get('updated')),
      })
    }
  } catch (err) {
    out.erro = String(err)
  }
  return e.json(200, out)
})
