// FILA DE ENVIO — GET /backend/v1/ops/fila-envio?token=...[&confirm=1]
// Sem confirm: lista o que está na whatsapp_send_queue (só leitura).
// Com confirm=1: marca como 'cancelled' os itens pendentes/failed antigos,
// sem apagar histórico e sem reenviar nada.
routerAdd('GET', '/backend/v1/ops/fila-envio', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var aplicar = e.request.url.query().get('confirm') === '1'
  var out = { modo: aplicar ? 'APLICADO' : 'SIMULACAO', itens: [], por_status: {} }

  var todos = []
  try {
    todos = $app.findRecordsByFilter('whatsapp_send_queue', '', '-created', 500, 0)
  } catch (err) {
    return e.json(200, { erro: String(err) })
  }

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
        texto: (r.getString('content') || '').substring(0, 70),
        tentativas: r.getInt('retry_count'),
      })
    }
  }

  if (aplicar) {
    out.cancelados = 0
    out.falhas = []
    for (var j = 0; j < out.itens.length; j++) {
      try {
        var rec = $app.findRecordById('whatsapp_send_queue', out.itens[j].id)
        rec.set('status', 'cancelled')
        rec.set('last_error', 'Cancelado manualmente antes de religar a IA (teste de 10/12)')
        $app.saveNoValidate(rec)
        out.cancelados++
      } catch (errC) {
        out.falhas.push({ id: out.itens[j].id, erro: String(errC).substring(0, 80) })
      }
    }
  }

  return e.json(200, out)
})
