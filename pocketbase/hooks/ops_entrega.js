// ESTADO DAS MENSAGENS ENVIADAS — GET /backend/v1/ops/entrega?token=...
routerAdd('GET', '/backend/v1/ops/entrega', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var out = { enviadas: [], recebidas: [] }

  try {
    var env = $app.findRecordsByFilter(
      'whatsapp_messages',
      'from_me = true && remote_jid = "553599716747@s.whatsapp.net"',
      '-created',
      8,
      0,
    )
    out.enviadas = env.map(function (m) {
      return {
        criado: String(m.get('created')),
        status: m.getString('status'),
        instancia: m.getString('instance_name'),
        msg_id: m.getString('message_id'),
        content: m.getString('content').substring(0, 60),
      }
    })
  } catch (err) {
    out.err1 = String(err)
  }

  try {
    var rec = $app.findRecordsByFilter(
      'whatsapp_messages',
      'from_me = false && remote_jid = "553599716747@s.whatsapp.net"',
      '-created',
      5,
      0,
    )
    out.recebidas = rec.map(function (m) {
      return {
        criado: String(m.get('created')),
        content: m.getString('content').substring(0, 60),
      }
    })
  } catch (err2) {
    out.err2 = String(err2)
  }

  return e.json(200, out)
})
