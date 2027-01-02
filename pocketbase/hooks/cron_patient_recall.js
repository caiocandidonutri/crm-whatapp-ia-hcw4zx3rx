/// <reference path="../pb_data/types.d.ts" />

/**
 * CRON DE RECALL DE PACIENTES INATIVOS — versão corrigida em 02/01/2027
 *
 * 08:00 de Brasília = 05:00 UTC -> '0 5 * * *'.
 *
 * O que mudou nesta versão:
 * 1. A trava de envio (interruptor 'enviar_automatico' + kill-switch) agora é
 *    lida DENTRO do cron. Antes era require(`${__hooks}/envio_gate.js`), que
 *    dentro de cronAdd dá "Invalid module" e derrubava o cron todo dia desde
 *    30/12/2026. É o mesmo conserto já usado em cron_confirmation_24h.js.
 * 2. A marca de saída (outbox_marks) é gravada inline, sem require.
 * 3. Sem acúmulo: o recall escolhe quem está inativo HOJE, no máximo
 *    recall_daily_limit por dia. Não existe fila dos dias parados. Além disso,
 *    nos primeiros 24h depois de o envio automático ser ligado, o limite cai
 *    para a metade (religar devagar). Quem já tem consulta futura é pulado.
 * 4. Texto do lembrete mantido (a versão com aviso de IA espera o ok).
 * 5. Logs sem nome, telefone ou JID: só o id do registro.
 * 6. O número enviado para a Evolution é o número limpo com 55 (antes ia o
 *    campo bruto).
 */
cronAdd('daily_patient_recall', '0 5 * * *', () => {
  // ── TRAVA ÚNICA DE ENVIO (inline) ────────────────────────────────────────
  var gateLigadoEm = 0
  var ligado = false
  try {
    var estadoRec = $app.findFirstRecordByFilter('sync_state', "key = 'enviar_automatico'")
    var bruto = estadoRec.get('details')
    var texto = String(bruto || '')
    var obj = null
    if (bruto && typeof bruto === 'object' && bruto.enabled !== undefined) {
      obj = bruto
    } else if (texto) {
      try {
        obj = JSON.parse(texto)
      } catch (_) {
        obj = null
      }
      if (!obj || obj.enabled === undefined) {
        obj = {
          enabled:
            texto.indexOf('"enabled":true') !== -1 || texto.indexOf('"enabled": true') !== -1,
        }
      }
    }
    ligado = !!(obj && obj.enabled === true)
    try {
      gateLigadoEm = new Date(estadoRec.getString('updated')).getTime() || 0
    } catch (_) {
      gateLigadoEm = 0
    }
  } catch (_) {
    ligado = false // sem registro = travado
  }
  if (!ligado) {
    $app.logger().info('daily_patient_recall: trava de envio fechada — sem disparos')
    return
  }
  try {
    var pausado = $app.findRecordsByFilter(
      'care_alert_settings',
      'global_automations_paused = true',
      '',
      1,
      0,
    )
    if (pausado && pausado.length > 0) {
      $app.logger().info('daily_patient_recall: kill-switch ativo — sem disparos')
      return
    }
  } catch (_) {
    return // na dúvida, não envia
  }

  // ── NIGHT SHIELD: nada entre 21h e 07h de Brasília ──────────────────────
  var spNow = new Date(Date.now() - 3 * 3600 * 1000)
  var hSp = spNow.getUTCHours()
  if (hSp >= 21 || hSp < 7) {
    $app.logger().info('daily_patient_recall: Night Shield ativo')
    return
  }

  var nowMs = Date.now()
  var nowSpDay = spNow.getUTCDay()
  var nowSpHHMM =
    ('0' + spNow.getUTCHours()).slice(-2) + ':' + ('0' + spNow.getUTCMinutes()).slice(-2)
  var religadoRecente = gateLigadoEm > 0 && nowMs - gateLigadoEm < 24 * 3600 * 1000

  function cleanDigits(val) {
    if (!val) return ''
    return String(val).replace(/\D/g, '')
  }

  function isSilenced(accountId) {
    if (!accountId) return false
    try {
      var periods = $app.findRecordsByFilter(
        'care_silence_periods',
        'account_id = {:aid} && enabled = true',
        '-created',
        50,
        0,
        { aid: accountId },
      )
      for (var sp = 0; sp < periods.length; sp++) {
        var spStart = periods[sp].getString('start_time')
        var spEnd = periods[sp].getString('end_time')
        if (!spStart || !spEnd) continue
        var wdRaw = periods[sp].get('weekdays')
        var wd = []
        if (wdRaw) {
          try {
            var parsed = typeof wdRaw === 'string' ? JSON.parse(wdRaw) : wdRaw
            if (Array.isArray(parsed)) wd = parsed
          } catch (_) {}
        }
        if (wd.length > 0 && wd.indexOf(nowSpDay) === -1) continue
        if (spStart <= spEnd) {
          if (nowSpHHMM >= spStart && nowSpHHMM < spEnd) return true
        } else if (nowSpHHMM >= spStart || nowSpHHMM < spEnd) {
          return true
        }
      }
    } catch (_) {}
    return false
  }

  function resolveEvolutionInstance() {
    var apiUrlRaw = $secrets.get('EVOLUTION_API_URL') || $os.getenv('EVOLUTION_API_URL') || ''
    var apiUrl = apiUrlRaw.endsWith('/') ? apiUrlRaw.slice(0, -1) : apiUrlRaw
    var apiKey = $secrets.get('EVOLUTION_API_KEY') || $os.getenv('EVOLUTION_API_KEY') || ''
    if (!apiUrl || !apiKey) return null
    var inst = null
    try {
      inst = $app.findFirstRecordByFilter('whatsapp_instances', 'status = "connected"')
    } catch (_) {}
    if (!inst) return null
    return {
      apiUrl: apiUrl,
      apiKey: apiKey,
      instanceName: inst.getString('instance_name'),
      userId: inst.getString('user_id'),
    }
  }

  function sendWhatsAppText(instInfo, phone, text, accountId) {
    var num = cleanDigits(phone)
    if (num.length < 8) return false
    if (num.length === 10 || num.length === 11) num = '55' + num
    var remoteJid = num + '@s.whatsapp.net'
    try {
      var res = $http.send({
        url: instInfo.apiUrl + '/message/sendText/' + instInfo.instanceName,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: instInfo.apiKey },
        body: JSON.stringify({ number: num, text: text }),
        timeout: 5,
      })
      if (res.statusCode < 200 || res.statusCode >= 300) return false
      var sentMsgId = ''
      try {
        sentMsgId = res.json && res.json.key && res.json.key.id
      } catch (_) {}
      if (!sentMsgId) sentMsgId = 'rec_' + $security.randomString(16)

      // Marca de saída inline (sem require: em cronAdd não funciona)
      try {
        var outboxCol = $app.findCollectionByNameOrId('outbox_marks')
        var mark = new Record(outboxCol)
        mark.set('message_id', String(sentMsgId).trim())
        mark.set('origin', 'automacao')
        $app.save(mark)
      } catch (_) {}

      try {
        var msgCol = $app.findCollectionByNameOrId('whatsapp_messages')
        var newMsg = new Record(msgCol)
        newMsg.set('user_id', instInfo.userId)
        if (accountId) newMsg.set('account_id', accountId)
        newMsg.set('instance_name', instInfo.instanceName)
        newMsg.set('remote_jid', remoteJid)
        newMsg.set('from_me', true)
        newMsg.set('message_id', sentMsgId)
        newMsg.set('push_name', 'Assistente')
        newMsg.set('content', text)
        newMsg.set('message_type', 'auto_reminder')
        newMsg.set('status', 'pending')
        newMsg.set('timestamp', Math.floor(Date.now() / 1000))
        $app.save(newMsg)
      } catch (_) {}

      try {
        var conv = $app.findFirstRecordByFilter(
          'conversations',
          'remote_jid = {:jid} && instance_name = {:inst}',
          { jid: remoteJid, inst: instInfo.instanceName },
        )
        conv.set('last_message', text)
        conv.set('last_message_timestamp', Math.floor(Date.now() / 1000))
        $app.save(conv)
      } catch (_) {}
      return true
    } catch (err) {
      $app.logger().error('daily_patient_recall: falha no envio', 'error', String(err))
    }
    return false
  }

  // ── CONTAS ──────────────────────────────────────────────────────────────
  var allSettings = []
  try {
    allSettings = $app.findRecordsByFilter('care_alert_settings', '', '-created', 100, 0)
  } catch (_) {}

  var contas = []
  for (var s = 0; s < allSettings.length; s++) {
    var st = allSettings[s]
    var aid = st.getString('account_id')
    if (!aid) continue
    if (st.get('recall_enabled') === false) continue
    contas.push({
      accountId: aid,
      daysInactive: st.getInt('recall_days_inactive') || 14,
      clubDaysInactive: st.getInt('club_recall_days_inactive') || 45,
      dailyLimit: st.getInt('recall_daily_limit') || 15,
    })
  }
  if (contas.length === 0) {
    $app.logger().info('daily_patient_recall: nenhuma conta com recall configurado')
    return
  }

  var instInfo = resolveEvolutionInstance()
  if (!instInfo) {
    $app.logger().warn('daily_patient_recall: nenhuma instância conectada')
    return
  }

  var total = 0
  for (var ac = 0; ac < contas.length; ac++) {
    var item = contas[ac]
    if (isSilenced(item.accountId)) continue

    var limite = religadoRecente ? Math.max(1, Math.floor(item.dailyLimit / 2)) : item.dailyLimit
    var cutoffInactive = new Date(nowMs - item.daysInactive * 86400000).toISOString()
    var cutoffClub = new Date(nowMs - item.clubDaysInactive * 86400000).toISOString()
    var cutoffRecall30d = new Date(nowMs - 30 * 86400000).toISOString()

    var candidatos = []
    try {
      candidatos = $app.findRecordsByFilter(
        'crm_contacts',
        'account_id = {:aid} && archived != true && (stage = "cliente" || is_patient = true) && (last_recall_sent_at = "" || last_recall_sent_at < {:rc})',
        '+last_recall_sent_at',
        100,
        0,
        { aid: item.accountId, rc: cutoffRecall30d },
      )
    } catch (cErr) {
      $app.logger().warn('daily_patient_recall: consulta falhou', 'error', String(cErr))
      continue
    }

    var enviados = 0
    for (var ci = 0; ci < candidatos.length; ci++) {
      if (enviados >= limite) break
      var contact = candidatos[ci]
      var phone = contact.getString('phone') || contact.getString('jid')
      var digits = cleanDigits(phone)
      if (digits.length < 8) continue

      var isClub =
        contact.getBool('is_club_member') ||
        contact.getString('care_status') === 'clube' ||
        contact.getString('care_status') === 'acompanhamento'
      var cutoff = isClub ? cutoffClub : cutoffInactive

      // Inativo = sem mensagem humana (paciente ou equipe) no período
      var temHumana = false
      try {
        var recentes = $app.findRecordsByFilter(
          'whatsapp_messages',
          'remote_jid ~ {:suf} && created >= {:cutoff}',
          '-created',
          10,
          0,
          { suf: digits.slice(-8), cutoff: cutoff },
        )
        for (var rm = 0; rm < recentes.length; rm++) {
          var mt = recentes[rm].getString('message_type') || ''
          if (mt !== 'template_auto' && mt !== 'system_notification' && mt !== 'auto_reminder') {
            temHumana = true
            break
          }
        }
      } catch (_) {}
      if (temHumana) continue

      // Consulta futura marcada? Então não precisa de recall.
      var temConsultaFutura = false
      try {
        $app.findFirstRecordByFilter(
          'appointments',
          'patient_id = {:pid} && starts_at >= {:agora} && status != "cancelado"',
          { pid: contact.id, agora: new Date().toISOString() },
        )
        temConsultaFutura = true
      } catch (_) {}
      if (temConsultaFutura) continue

      // Texto mantido igual ao atual. A versão que se identifica como IA
      // (CFN 856/2026) está pronta à parte e entra só com o ok do Dr. Caio.
      var nome = contact.getString('contact_name') || contact.getString('push_name') || ''
      var primeiro = nome.trim().split(' ')[0]
      if (!primeiro || primeiro.toLowerCase() === 'paciente') primeiro = 'amigo(a)'
      var textoRecall =
        'Oi ' +
        primeiro +
        '! Faz uns diazinhos que não conversamos e lembrei de você com muito carinho. Como estão as coisas por aí? Qualquer coisa estou sempre aqui, viu? 🌸'

      if (sendWhatsAppText(instInfo, phone, textoRecall, item.accountId)) {
        enviados++
        total++
        contact.set('last_recall_sent_at', new Date().toISOString())
        contact.set('recall_count', (contact.getInt('recall_count') || 0) + 1)
        contact.set('care_status', 'reengajamento')
        try {
          $app.saveNoValidate(contact)
        } catch (_) {}
        $app.logger().info('daily_patient_recall: enviado', 'contact_id', contact.id)
      }
    }
  }

  $app.logger().info('daily_patient_recall: fim', 'total_enviado', total)
})
