// COLETA DE ESTILO REAL — somente leitura.
// GET /backend/v1/ops/estilo?token=...&mode=stats
// GET /backend/v1/ops/estilo?token=...&mode=page&offset=0&limit=200[&jid=...][&lado=equipe|paciente]
// Objetivo: extrair como a equipe humana (Fabiana / Dr. Caio) realmente escreve,
// para ensinar a IA. Não altera nada.
routerAdd('GET', '/backend/v1/ops/estilo', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  var q = e.request.url.query()
  var mode = q.get('mode') || 'stats'
  var limit = parseInt(q.get('limit') || '200', 10)
  if (limit > 300) limit = 300
  var offset = parseInt(q.get('offset') || '0', 10)
  var lado = q.get('lado') || 'equipe'
  var jid = q.get('jid') || ''

  var out = { mode: mode, offset: offset, lado: lado }

  function buildFilter() {
    var f = lado === 'equipe' ? 'from_me = true' : 'from_me = false'
    f += ' && content != ""'
    if (jid) f += ' && remote_jid = "' + String(jid).replace(/"/g, '') + '"'
    return f
  }

  if (mode === 'stats') {
    out.total_msgs = $app.countRecords('whatsapp_messages')
    out.total_conversas = $app.countRecords('conversations')

    // amostra paginada para medir proporções localmente
    try {
      var am = $app.findRecordsByFilter('whatsapp_messages', '', '-timestamp', 300, 0)
      var eq = 0
      var pac = 0
      var orig = {}
      for (var i = 0; i < am.length; i++) {
        var m = am[i]
        if (m.getBool('from_me')) eq++
        else pac++
        var o = m.getString('origin') || '(vazio)'
        orig[o] = (orig[o] || 0) + 1
      }
      out.amostra_300 = { total: am.length, equipe: eq, paciente: pac, origens: orig }
      out.mais_recente = am.length ? am[0].getInt('timestamp') : 0
    } catch (err) {
      out.err = String(err)
    }
    return e.json(200, out)
  }

  // mode = page
  try {
    var msgs = $app.findRecordsByFilter(
      'whatsapp_messages',
      buildFilter(),
      '-timestamp',
      limit,
      offset,
    )
    out.returned = msgs.length
    out.rows = msgs.map(function (m) {
      return {
        jid: m.getString('remote_jid'),
        ts: m.getInt('timestamp'),
        origin: m.getString('origin'),
        push: m.getString('push_name'),
        tipo: m.getString('message_type'),
        txt: m.getString('content').substring(0, 1500),
        transc: m.getString('transcription').substring(0, 1500),
      }
    })
  } catch (err) {
    out.err = String(err)
  }
  return e.json(200, out)
})
