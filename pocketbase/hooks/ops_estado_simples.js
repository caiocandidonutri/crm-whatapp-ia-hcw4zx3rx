// VER o registro da instância e das conversas — GET /backend/v1/ops/estado-simples?token=...
// Leitura direta, sem filtros que possam falhar no JSVM.
routerAdd('GET', '/backend/v1/ops/estado-simples', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var out = { instancias: [], conversas: 0 }

  try {
    var todos = $app.findRecordsByFilter('whatsapp_instances', '', '+instance_name', 500, 0)
    out.total_registros = todos.length
    var comTel = 0
    for (var i = 0; i < todos.length; i++) {
      var tel = todos[i].getString('phone_number')
      if (tel && tel.length > 8) {
        comTel++
        out.instancias.push({
          nome: todos[i].getString('instance_name'),
          status: todos[i].getString('status'),
          tel: tel,
          atualizado: String(todos[i].get('updated')),
        })
      }
    }
    out.com_telefone = comTel
  } catch (err) {
    out.erro = String(err)
  }

  try {
    var convs = $app.findRecordsByFilter(
      'conversations',
      'remote_jid = "553599716747@s.whatsapp.net"',
      '',
      20,
      0,
    )
    out.conversas = convs.map(function (c) {
      return {
        id: c.id,
        instancia: c.getString('instance_name'),
        ai: c.getBool('ai_enabled'),
        arquivada: c.getBool('archived'),
      }
    })
  } catch (err2) {
    out.erro_conv = String(err2)
  }

  return e.json(200, out)
})
