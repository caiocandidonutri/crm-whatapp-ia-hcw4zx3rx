// ESTADO DA FILA E DO KILL-SWITCH — GET /backend/v1/ops/fila-envio?token=...[&confirm=1]
routerAdd('GET', '/backend/v1/ops/fila-envio', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var aplicar = e.request.url.query().get('confirm') === '1'
  var out = { modo: aplicar ? 'APLICADO' : 'SIMULACAO', por_status: {}, itens: [] }

  // Contagem total (sem filtro, que o JSVM suporta)
  try {
    out.total_na_colecao = $app.countRecords('whatsapp_send_queue')
  } catch (err) {
    out.erro_count = String(err)
  }

  // Lê tudo e agrupa por status
  var todos = []
  try {
    todos = $app.findRecordsByFilter('whatsapp_send_queue', '', '-created', 1000, 0)
  } catch (err2) {
    out.erro_lista = String(err2)
  }
  out.lidos = todos.length

  for (var i = 0; i < todos.length; i++) {
    var r = todos[i]
    var st = r.getString('status') || '(vazio)'
    out.por_status[st] = (out.por_status[st] || 0) + 1
    if (st === 'pending' || st === 'failed' || st === 'processing') {
      out.itens.push({
        id: r.id,
        status: st,
        criado: String(r.get('created')).substring(0, 16),
        jid: r.getString('remote_jid'),
        texto: (r.getString('content') || '').substring(0, 60),
      })
    }
  }

  // Kill-switch
  try {
    var cs = $app.findRecordsByFilter('care_alert_settings', '', '-created', 5, 0)
    out.settings = cs.map(function (s) {
      return {
        conta: s.getString('account_id'),
        pausado: s.getBool('global_automations_paused'),
        depois_horario: s.getBool('after_hours_enabled'),
      }
    })
  } catch (_) {}

  if (aplicar && out.itens.length > 0) {
    out.cancelados = 0
    for (var j = 0; j < out.itens.length; j++) {
      try {
        var rec = $app.findRecordById('whatsapp_send_queue', out.itens[j].id)
        rec.set('status', 'cancelled')
        rec.set('last_error', 'Cancelado antes de religar a IA (10/12)')
        $app.saveNoValidate(rec)
        out.cancelados++
      } catch (errC) {
        out.falhas = out.falhas || []
        out.falhas.push(String(errC).substring(0, 60))
      }
    }
  }

  return e.json(200, out)
})
