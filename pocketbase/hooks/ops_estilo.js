// COLETA DE ESTILO REAL — GET /backend/v1/ops/estilo?token=...&limit=N&offset=N&mode=stats|sample
// Somente leitura. Devolve mensagens ENVIADAS PELA EQUIPE HUMANA (from_me = true)
// para que se possa extrair o jeito real de atendimento da Fabiana humana.
routerAdd('GET', '/backend/v1/ops/estilo', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  var q = e.request.url.query()
  var mode = q.get('mode') || 'stats'
  var limit = parseInt(q.get('limit') || '60', 10)
  if (limit > 200) limit = 200
  var offset = parseInt(q.get('offset') || '0', 10)

  var out = { mode: mode }

  if (mode === 'stats') {
    function cnt(col, filter) {
      try {
        if (!filter) return $app.countRecords(col)
        return $app.countRecords(col, filter, {})
      } catch (_) {
        return -1
      }
    }
    out.total_msgs = cnt('whatsapp_messages', '')
    out.total_from_me = cnt('whatsapp_messages', 'from_me = true')
    out.total_paciente = cnt('whatsapp_messages', 'from_me = false')
    out.total_transcritas = cnt('whatsapp_messages', 'transcription != ""')
    // origens
    var origens = ['humano_celular', 'humano_crm', 'ia', 'automacao', 'desconhecido', 'paciente']
    out.por_origem = {}
    for (var i = 0; i < origens.length; i++) {
      try {
        out.por_origem[origens[i]] = $app.countRecords(
          'whatsapp_messages',
          'origin = "' + origens[i] + '"',
          {},
        )
      } catch (_) {
        out.por_origem[origens[i]] = -1
      }
    }
    // conversas
    try {
      out.total_conversas = $app.countRecords('conversations', '', {})
      out.conversas_ai_on = $app.countRecords('conversations', 'ai_enabled = true', {})
      out.conversas_com_agente = $app.countRecords('conversations', 'ai_agent_id != ""', {})
    } catch (_) {}
    // amostra de tamanho de mensagem humana
    try {
      var amostra = $app.findRecordsByFilter(
        'whatsapp_messages',
        'from_me = true && content != ""',
        '-timestamp',
        30,
        0,
      )
      out.amostra_recente = amostra.map(function (m) {
        return {
          ts: m.getInt('timestamp'),
          origin: m.getString('origin'),
          len: m.getString('content').length,
          content: m.getString('content').substring(0, 700),
        }
      })
    } catch (_) {}
    return e.json(200, out)
  }

  // SAMPLE: mensagens humanas de uma conversa especifica ou global
  var jid = q.get('jid') || ''
  var filter = 'from_me = true && content != ""'
  if (jid) filter += ' && remote_jid = "' + jid.replace(/"/g, '') + '"'

  try {
    var msgs = $app.findRecordsByFilter('whatsapp_messages', filter, '-timestamp', limit, offset)
    out.returned = msgs.length
    out.rows = msgs.map(function (m) {
      return {
        jid: m.getString('remote_jid'),
        ts: m.getInt('timestamp'),
        origin: m.getString('origin'),
        content: m.getString('content').substring(0, 1200),
      }
    })
  } catch (err) {
    out.err = String(err)
  }
  return e.json(200, out)
})
