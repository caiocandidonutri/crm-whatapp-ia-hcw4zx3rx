// DIAGNÓSTICO DO SURTO DE ENVIOS — SOMENTE LEITURA
// GET /backend/v1/ops/flood-diag?token=...&horas=48
// Responde: quem gravou e quem reenviou as mensagens from_me recentes,
// por status/origem/instância, e o estado da fila de envio e do kill-switch.
routerAdd('GET', '/backend/v1/ops/flood-diag', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var horas = parseInt(e.request.url.query().get('horas') || '48', 10)
  if (!horas || horas < 1) horas = 48
  if (horas > 240) horas = 240

  var out = {
    horas: horas,
    msgs_from_me: {},
    fila: {},
    pendencias_ia: 0,
    instancias: [],
    settings: [],
  }
  // IMPORTANTE: o campo `created` do PocketBase é gravado como
  // "AAAA-MM-DD HH:MM:SS.fffZ" (ESPAÇO, não 'T'). Comparar contra um ISO com
  // 'T' erra sempre dentro do mesmo dia (espaço 0x20 < 'T' 0x54), e foi por
  // isso que este diagnóstico mostrou hora errada. Toda janela por data aqui
  // usa o formato do banco.
  var cutoffIso = new Date(Date.now() - horas * 3600 * 1000).toISOString().replace('T', ' ')

  // 1) Mensagens from_me recentes agrupadas por status + origin
  try {
    var msgs = $app.findRecordsByFilter(
      'whatsapp_messages',
      'from_me = true && created >= {:c}',
      '-created',
      2000,
      0,
      { c: cutoffIso },
    )
    var porStatus = {}
    var porOrigem = {}
    var porMinuto = {}
    var jids = {}
    var amostra = []
    for (var i = 0; i < msgs.length; i++) {
      var m = msgs[i]
      var st = m.getString('status') || '(vazio)'
      var og = m.getString('origin') || '(vazio)'
      porStatus[st] = (porStatus[st] || 0) + 1
      porOrigem[og] = (porOrigem[og] || 0) + 1
      var criado = String(m.get('created'))
      var minuto = criado.substring(0, 16)
      porMinuto[minuto] = (porMinuto[minuto] || 0) + 1
      var jid = m.getString('remote_jid') || ''
      jids[jid] = (jids[jid] || 0) + 1
      if (amostra.length < 12) {
        amostra.push({
          criado: criado.substring(0, 19),
          st: st,
          og: og,
          jid: jid.substring(0, 18),
          push: m.getString('push_name'),
          txt: (m.getString('content') || '').substring(0, 45),
        })
      }
    }
    out.msgs_from_me.total = msgs.length
    out.msgs_from_me.por_status = porStatus
    out.msgs_from_me.por_origem = porOrigem
    out.msgs_from_me.jids_distintos = Object.keys(jids).length // top jids
    var arrJ = []
    for (var k in jids) arrJ.push({ jid: k.substring(0, 18), n: jids[k] })
    arrJ.sort(function (a, b) {
      return b.n - a.n
    })
    out.msgs_from_me.top_jids = arrJ.slice(0, 10)
    // minutos mais carregados
    var arrM = []
    for (var k2 in porMinuto) arrM.push({ minuto: k2, n: porMinuto[k2] })
    arrM.sort(function (a, b) {
      return b.n - a.n
    })
    out.msgs_from_me.top_minutos = arrM.slice(0, 12)
    out.msgs_from_me.amostra = amostra
  } catch (err1) {
    out.erro_msgs = String(err1).substring(0, 200)
  }

  // 2) Fila de envio: por status, por origin, e itens recentes
  try {
    var fila = $app.findRecordsByFilter('whatsapp_send_queue', '', '-created', 2000, 0)
    var fStatus = {}
    var fOrigem = {}
    var fRecentes = []
    for (var q = 0; q < fila.length; q++) {
      var r = fila[q]
      var s2 = r.getString('status') || '(vazio)'
      var o2 = r.getString('origin') || '(vazio)'
      fStatus[s2] = (fStatus[s2] || 0) + 1
      fOrigem[o2] = (fOrigem[o2] || 0) + 1
      if (fRecentes.length < 25) {
        fRecentes.push({
          criado: String(r.get('created')).substring(0, 19),
          st: s2,
          og: o2,
          jid: r.getString('remote_jid').substring(0, 18),
          err: (r.getString('last_error') || '').substring(0, 40),
          txt: (r.getString('content') || '').substring(0, 40),
        })
      }
    }
    out.fila.total = fila.length
    out.fila.por_status = fStatus
    out.fila.por_origem = fOrigem
    out.fila.recentes = fRecentes
  } catch (err2) {
    out.erro_fila = String(err2).substring(0, 200)
  }

  // 3) Pendências de IA abertas
  try {
    var pend = $app.findRecordsByFilter(
      'whatsapp_messages',
      'pending_ai_response = true',
      '-created',
      500,
      0,
    )
    out.pendencias_ia = pend.length
    out.pendencias_amostra = pend.slice(0, 8).map(function (m) {
      return {
        criado: String(m.get('created')).substring(0, 19),
        jid: m.getString('remote_jid').substring(0, 18),
        txt: (m.getString('content') || '').substring(0, 40),
      }
    })
  } catch (err3) {
    out.erro_pend = String(err3).substring(0, 200)
  }

  // 4) Instâncias e kill-switch
  try {
    var insts = $app.findRecordsByFilter('whatsapp_instances', '', '-updated', 200, 0)
    for (var i2 = 0; i2 < insts.length; i2++) {
      var tel = insts[i2].getString('phone_number')
      if (!tel) continue
      out.instancias.push({
        nome: insts[i2].getString('instance_name'),
        status: insts[i2].getString('status'),
        tel: tel,
        ultimo_evento: String(insts[i2].get('last_webhook_event_at')).substring(0, 19),
      })
    }
  } catch (err4) {
    out.erro_inst = String(err4).substring(0, 200)
  }
  try {
    var cs = $app.findRecordsByFilter('care_alert_settings', '', '-created', 20, 0)
    for (var c = 0; c < cs.length; c++) {
      out.settings.push({
        conta: cs[c].getString('account_id'),
        pausado: cs[c].getBool('global_automations_paused'),
        lembretes: cs[c].getBool('reminders_enabled'),
        recall: cs[c].getBool('recall_enabled'),
        pos_consulta: cs[c].getBool('post_consultation_enabled'),
      })
    }
  } catch (_) {}

  // 5) Modo de teste
  try {
    var mt = $app.findFirstRecordByFilter('sync_state', 'key = "ai_test_mode"')
    out.modo_teste = String(mt.get('details') || '').substring(0, 300)
  } catch (_) {
    out.modo_teste = '(sem registro)'
  }

  // 6) Conversas com IA ativa
  try {
    var ativas = $app.findRecordsByFilter('conversations', 'ai_enabled = true', '-updated', 500, 0)
    out.conversas_ia_ativa = ativas.length
    out.conversas_ia_amostra = ativas.slice(0, 12).map(function (cv) {
      return {
        jid: cv.getString('remote_jid').substring(0, 18),
        nome: (cv.getString('contact_name') || '').substring(0, 22),
        agente: cv.getString('ai_agent_id'),
        atualizada: String(cv.get('updated')).substring(0, 19),
      }
    })
  } catch (err5) {
    out.erro_conv = String(err5).substring(0, 200)
  }

  return e.json(200, out)
})
