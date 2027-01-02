// MONITOR DE SILÊNCIO DO WEBHOOK (a cada 15min) — v2 (decisão Dr. Caio)
// Detecta webhook morto: instância connected + nenhuma MENSAGEM REAL há >30min
// (silêncio calculado EXCLUSIVAMENTE por last_webhook_event_at — regravação do
// webhook NÃO engana este monitor).
// Ações (nesta ordem):
//  1. Silêncio > 30min EM HORÁRIO COMERCIAL (07h-20h, fuso da clínica):
//     chama POST /instance/restart/{name} na Evolution — NO MÁXIMO 1 tentativa
//     a cada 30min, e no máximo 2 tentativas por período de silêncio (após 2
//     restarts sem cura, restart não resolve mais — só QR novo resolve).
//     Cada tentativa é registrada em sync_state key 'webhook_silence_monitor'.
//  2. Silêncio > 2h APÓS 2 restarts: cria task prioridade ALTA
//     "WhatsApp precisa de QR novo — escanear".
//     NUNCA faz logout (decisão Dr. Caio 24/12: logout só com ele sabendo que
//     o telefone mostra desconectado). NUNCA apaga nada.
//  3. Task "Webhook silencioso": dedupe considera SOMENTE tasks criadas nas
//     ÚLTIMAS 2h (task antiga pendente de outro dia NÃO silencia o alerta).
//  4. MADRUGADA / Night Shield (21h-07h, fuso UTC-3): NENHUMA chamada à
//     Evolution — só task para agir de manhã.
//  5. Fora do horário comercial mas antes do Night Shield (20h-21h): sem
//     restart, só task.
// NUNCA envia mensagem — ISENTO do kill-switch global (ele existe para impedir
// ENVIO ao paciente; bloquear aqui deixaria o espelhamento cego).
cronAdd('webhook_silence_monitor', '*/15 * * * *', () => {
  try {
    var cronStartMs = Date.now()

    // ---------- config ----------
    var urlStr = ($secrets.get('EVOLUTION_API_URL') || '').trim()
    var apiUrl = urlStr.endsWith('/') ? urlStr.slice(0, -1) : urlStr
    var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
    if (!apiUrl || !apiKey) return

    // Mesma fonte de instância do cron_appointment_reminders (MIRROR_INSTANCE_NAME).
    var targetInstName =
      $secrets.get('MIRROR_INSTANCE_NAME') ||
      $os.getenv('MIRROR_INSTANCE_NAME') ||
      'instance_1798544933859'
    targetInstName = String(targetInstName).replace(/^['" ]+|['" ]+$/g, '')
    if (!targetInstName) return

    var MONITOR_KEY = 'webhook_silence_monitor'
    var SILENCE_LIMIT_SECS = 30 * 60 // > 30min = silêncio suspeito
    var TASK_DEDUPE_MS = 2 * 3600 * 1000 // task "Webhook silencioso" vale por 2h
    var QR_SILENCE_SECS = 2 * 3600 // silêncio > 2h após 2 restarts = QR novo
    var MAX_RESTARTS = 2 // por período de silêncio

    // Fuso da clínica (UTC-3). Horário comercial 07h-20h; Night Shield 21h-07h.
    var hSp = new Date(cronStartMs - 3 * 3600 * 1000).getUTCHours()
    var nightShield = hSp >= 21 || hSp < 7
    var horarioComercial = hSp >= 7 && hSp < 20

    var nowSecs = Math.floor(cronStartMs / 1000)

    // ---------- estado persistente (sync_state) ----------
    function loadMonitorState() {
      var st = {
        last_check: '',
        last_status: '',
        last_silence_secs: 0,
        last_restart_at: '',
        restarts_since_event: 0,
        restart_history: [],
      }
      try {
        var rec = $app.findFirstRecordByFilter('sync_state', "key = '" + MONITOR_KEY + "'")
        var raw = rec.getString('details') || ''
        if (raw) {
          var parsed = JSON.parse(raw)
          if (parsed && typeof parsed === 'object') {
            if (parsed.last_restart_at) st.last_restart_at = String(parsed.last_restart_at)
            if (typeof parsed.restarts_since_event === 'number')
              st.restarts_since_event = parsed.restarts_since_event
            if (Array.isArray(parsed.restart_history)) st.restart_history = parsed.restart_history
          }
        }
      } catch (_) {}
      return st
    }

    function saveMonitorState(st, status, errorMsg) {
      try {
        var col = $app.findCollectionByNameOrId('sync_state')
        var rec = null
        try {
          rec = $app.findFirstRecordByFilter('sync_state', "key = '" + MONITOR_KEY + "'")
        } catch (_) {}
        if (!rec) rec = new Record(col)
        rec.set('key', MONITOR_KEY)
        rec.set('last_status', status)
        rec.set('last_sync', new Date(cronStartMs).toISOString())
        rec.set('last_error', errorMsg || '')
        rec.set(
          'details',
          JSON.stringify({
            last_check: new Date(cronStartMs).toISOString(),
            last_silence_secs: st.last_silence_secs,
            last_restart_at: st.last_restart_at,
            restarts_since_event: st.restarts_since_event,
            restart_history: st.restart_history.slice(-10),
          }),
        )
        $app.save(rec)
      } catch (saveErr) {
        $app.logger().warn('webhook_silence_monitor_state_save_err', 'error', String(saveErr))
      }
    }

    // ---------- task "Webhook silencioso" (dedupe 2h) ----------
    function createSilenceTask(st, silenceSecs, lastEventTs, extra) {
      try {
        var cutoff = new Date(cronStartMs - TASK_DEDUPE_MS).toISOString().replace('T', ' ')
        var recentes = $app.findRecordsByFilter(
          'tasks',
          "title ~ 'Webhook silencioso' && created > {:cutoff}",
          '-created',
          10,
          0,
          { cutoff: cutoff },
        )
        for (var i = 0; i < recentes.length; i++) {
          var desc = recentes[i].getString('description') || ''
          if (desc.indexOf(targetInstName) >= 0) return // alerta recente desta instância já existe
        }
        var tasksCol = $app.findCollectionByNameOrId('tasks')
        var task = new Record(tasksCol)
        var accId = extra.inst.getString('account_id')
        task.set('user_id', extra.inst.getString('user_id'))
        if (accId) task.set('account_id', accId)
        task.set('title', 'Webhook silencioso: ' + targetInstName)
        task.set(
          'description',
          'A instância WhatsApp "' +
            targetInstName +
            '" está connected mas nenhuma mensagem chegou há ' +
            Math.floor(silenceSecs / 60) +
            ' minutos (último evento em ' +
            new Date(lastEventTs * 1000).toISOString() +
            '). ' +
            extra.contexto +
            ' Nenhuma mensagem foi enviada pelo CRM. Verificar em /conversas se as mensagens novas estão chegando.',
        )
        task.set('status', 'pendente')
        task.set('priority', 'alta')
        task.set('care_category', 'precisa_atencao')
        $app.save(task)
        $app.logger().info('webhook_silence_monitor_task_created', 'instance', targetInstName)
      } catch (taskErr) {
        $app.logger().warn('webhook_silence_monitor_task_error', 'error', String(taskErr))
      }
    }

    // ---------- task "QR novo" (dedupe enquanto houver aberta) ----------
    function createQrTask(inst) {
      try {
        try {
          $app.findFirstRecordByFilter(
            'tasks',
            "title = {:t} && (status = 'pendente' || status = 'em_andamento')",
            { t: 'WhatsApp precisa de QR novo — escanear' },
          )
          return // já existe alerta aberto — sem spam
        } catch (_) {}
        var tasksCol = $app.findCollectionByNameOrId('tasks')
        var task = new Record(tasksCol)
        var accId = inst.getString('account_id')
        task.set('user_id', inst.getString('user_id'))
        if (accId) task.set('account_id', accId)
        task.set('title', 'WhatsApp precisa de QR novo — escanear')
        task.set(
          'description',
          'O WhatsApp da clínica está silencioso há mais de 2h e 2 reinicializações automáticas da sessão não resolveram. ' +
            'Confira no CELULAR se o WhatsApp mostra desconectado. Se mostrar, vá em Integrações → WhatsApp e escaneie o novo QR code. ' +
            'IMPORTANTE: se o celular mostra CONECTADO, não escaneie nada — avise o Dr. Caio (logout manual só com ele ciente). ' +
            'Nenhuma mensagem foi enviada pelo CRM.',
        )
        task.set('status', 'pendente')
        task.set('priority', 'alta')
        task.set('care_category', 'precisa_atencao')
        $app.save(task)
        $app.logger().info('webhook_silence_monitor_qr_task_created', 'instance', targetInstName)
      } catch (qrErr) {
        $app.logger().warn('webhook_silence_monitor_qr_task_error', 'error', String(qrErr))
      }
    }

    // ---------- 1. Registro local da instância ----------
    var inst = null
    try {
      inst = $app.findFirstRecordByFilter('whatsapp_instances', 'instance_name = {:n}', {
        n: targetInstName,
      })
    } catch (_) {}
    if (!inst) {
      saveMonitorState(
        loadMonitorState(),
        'sem_registro_local',
        'instância não encontrada no banco',
      )
      return
    }
    if (inst.getString('status') !== 'connected') {
      // Já está desconectada (ou pendente de QR): sem monitor de silêncio aqui —
      // o whatsapp_real_session_repair cuida do reparo/QR.
      saveMonitorState(loadMonitorState(), 'instancia_nao_conectada', '')
      return
    }

    // ---------- 2. Heartbeat: última MENSAGEM REAL ----------
    var lastEventTs = 0
    try {
      var heRaw = inst.getString('last_webhook_event_at') || ''
      if (heRaw) {
        var heMs = Date.parse(heRaw.replace(' ', 'T') + (heRaw.indexOf('Z') >= 0 ? '' : 'Z'))
        if (isFinite(heMs)) lastEventTs = Math.floor(heMs / 1000)
      }
    } catch (_) {}
    if (lastEventTs === 0) {
      try {
        var lastMsgs = $app.findRecordsByFilter(
          'whatsapp_messages',
          'instance_name = {:inst} && timestamp > 0',
          '-timestamp',
          1,
          0,
          { inst: targetInstName },
        )
        if (lastMsgs.length > 0) lastEventTs = lastMsgs[0].getInt('timestamp') || 0
      } catch (_) {}
    }
    if (lastEventTs === 0) return // sem baseline: aguarda o primeiro evento

    var st = loadMonitorState()
    var silenceSecs = nowSecs - lastEventTs
    st.last_silence_secs = silenceSecs

    // ---------- 3. Saudável: silêncio dentro do limite ----------
    if (silenceSecs <= SILENCE_LIMIT_SECS) {
      if (st.restarts_since_event > 0 || st.restart_history.length > 0) {
        st.restarts_since_event = 0
        st.restart_history = []
        st.last_restart_at = ''
      }
      saveMonitorState(st, 'ok', '')
      return
    }

    // ---------- 4. Silencioso ----------
    $app
      .logger()
      .warn(
        'webhook_silence_detected',
        'instance',
        targetInstName,
        'silence_min',
        Math.floor(silenceSecs / 60),
        'restarts_since_event',
        st.restarts_since_event,
      )

    // Madrugada (Night Shield): NENHUMA chamada à Evolution — só task p/ manhã.
    if (nightShield) {
      createSilenceTask(st, silenceSecs, lastEventTs, {
        inst: inst,
        contexto:
          'Night Shield ativo (21h-07h): nenhuma ação automática foi feita na Evolution de madrugada — agir de manhã.',
      })
      saveMonitorState(st, 'night_shield', '')
      return
    }

    var restartFeito = false
    var restartOk = false
    var restartHttp = 0

    // Horário comercial (07h-20h): restart permitido, máx. 1 a cada 30min,
    // e no máximo 2 por período de silêncio (2 falhas = só QR resolve).
    if (horarioComercial && st.restarts_since_event < MAX_RESTARTS) {
      var lastRestartMs = 0
      try {
        if (st.last_restart_at) lastRestartMs = Date.parse(st.last_restart_at) || 0
      } catch (_) {}
      if (cronStartMs - lastRestartMs >= 30 * 60 * 1000) {
        restartFeito = true
        try {
          var resRestart = $http.send({
            url: apiUrl + '/instance/restart/' + encodeURIComponent(targetInstName),
            method: 'POST',
            headers: { apikey: apiKey, 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
            timeout: 15,
          })
          restartHttp = resRestart.statusCode
          restartOk = restartHttp >= 200 && restartHttp < 300
          $app
            .logger()
            .info(
              'webhook_silence_monitor_restart',
              'instance',
              targetInstName,
              'status',
              restartHttp,
              'attempt',
              st.restarts_since_event + 1,
            )
        } catch (rErr) {
          $app.logger().warn('webhook_silence_monitor_restart_err', 'error', String(rErr))
        }
        st.restarts_since_event += 1
        st.last_restart_at = new Date(cronStartMs).toISOString()
        st.restart_history.push({
          at: st.last_restart_at,
          ok: restartOk,
          http: restartHttp,
          silence_min: Math.floor(silenceSecs / 60),
        })
        if (restartOk) {
          try {
            var instFresh = $app.findRecordById('whatsapp_instances', inst.id)
            instFresh.set(
              'last_instance_restart_at',
              new Date(cronStartMs).toISOString().replace('T', ' '),
            )
            $app.saveNoValidate(instFresh)
          } catch (_) {}
        }
      }
    }

    // Task "Webhook silencioso" (dedupe: só tasks criadas nas últimas 2h).
    createSilenceTask(st, silenceSecs, lastEventTs, {
      inst: inst,
      contexto: restartFeito
        ? 'Foi feita 1 reinicialização automática da sessão na Evolution API (' +
          (restartOk ? 'aceita' : 'falhou') +
          '), tentativa ' +
          st.restarts_since_event +
          ' de ' +
          MAX_RESTARTS +
          '.'
        : horarioComercial
          ? 'Nenhuma reinicialização automática nesta passagem (limite de ' +
            MAX_RESTARTS +
            ' tentativas já atingido neste período de silêncio).'
          : 'Fora do horário comercial (07h-20h): nenhuma ação automática na Evolution — agir em horário útil.',
    })

    saveMonitorState(
      st,
      'silencioso',
      restartFeito && !restartOk ? 'restart http ' + restartHttp : '',
    )

    // ---------- 5. Escalação: silêncio > 2h após 2 restarts → QR novo ----------
    if (silenceSecs > QR_SILENCE_SECS && st.restarts_since_event >= MAX_RESTARTS) {
      createQrTask(inst)
    }
  } catch (fatalErr) {
    $app.logger().error('webhook_silence_monitor_fatal', 'error', String(fatalErr))
  }
})
