// DIAGNÓSTICO DO RECEBIMENTO — GET /backend/v1/ops/diag-recebimento?token=...
// Olha o webhook, a fila de IA e as últimas mensagens de TODAS as instâncias,
// para achar onde a mensagem de teste se perdeu.
routerAdd('GET', '/backend/v1/ops/diag-recebimento', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var out = { por_instancia: {}, pendentes: [], fila_enviar: [], ultima_geral: null }

  // Últimas mensagens agrupadas por instância
  try {
    var recs = $app.findRecordsByFilter('whatsapp_messages', '', '-timestamp', 60, 0)
    for (var i = 0; i < recs.length; i++) {
      var r = recs[i]
      var inst = r.getString('instance_name') || '(vazio)'
      if (!out.por_instancia[inst]) out.por_instancia[inst] = []
      if (out.por_instancia[inst].length < 3) {
        out.por_instancia[inst].push({
          jid: r.getString('remote_jid'),
          de_mim: r.getBool('from_me'),
          txt: (r.getString('content') || '').substring(0, 45),
          ts: r.getInt('timestamp'),
        })
      }
    }
  } catch (err) {
    out.erro_msgs = String(err)
  }

  // Mensagens pendentes para a IA
  try {
    var pend = $app.findRecordsByFilter(
      'whatsapp_messages',
      'pending_ai_response = true',
      '-timestamp',
      20,
      0,
    )
    out.pendentes = pend.map(function (p) {
      return {
        id: p.id,
        jid: p.getString('remote_jid'),
        inst: p.getString('instance_name'),
        txt: (p.getString('content') || '').substring(0, 50),
        ts: p.getInt('timestamp'),
        erro: (p.getString('ai_response_error') || '').substring(0, 60),
      }
    })
  } catch (errP) {
    out.erro_pend = String(errP)
  }

  // Fila de envio
  try {
    var f = $app.findRecordsByFilter('whatsapp_send_queue', '', '-created', 20, 0)
    out.fila_enviar = f.map(function (q) {
      return {
        id: q.id,
        status: q.getString('status'),
        jid: q.getString('remote_jid'),
        txt: (q.getString('content') || '').substring(0, 40),
        erro: (q.getString('last_error') || '').substring(0, 60),
        criado: String(q.get('created')).substring(0, 19),
      }
    })
  } catch (_) {}

  // Conversa do 6747 em qualquer instância
  try {
    var cv = $app.findRecordsByFilter(
      'conversations',
      'remote_jid ~ "553599716747"',
      '-updated',
      10,
      0,
    )
    out.conversas_6747 = cv.map(function (c) {
      return {
        id: c.id,
        inst: c.getString('instance_name'),
        ai: c.getBool('ai_enabled'),
        agente: c.getString('ai_agent_id'),
        upd: String(c.get('updated')).substring(0, 19),
      }
    })
  } catch (err6) {
    out.erro_6747 = String(err6)
  }

  return e.json(200, out)
})
