// DIAGNÓSTICO + CONCILIAÇÃO DO ATRASO DE MENSAGENS (EVOLUTION → CRM)
// Somente LEITURA da Evolution (chat/findMessages) + INSERT dedup por
// message_id no CRM. NUNCA envia mensagem, NUNCA apaga, NUNCA desloga a
// instância (a conexão fica 24h ligada — decisão permanente do Dr. Caio).
// ISENTO do kill-switch global e roda também no Night Shield: leitura pura,
// zero envio — o kill-switch existe para impedir ENVIO ao paciente.
//
// Peças:
//   1. cron 'mirror_conciliacao' (a cada 2min): garante o webhook da Evolution
//      apontando para ESTE backend (GET /webhook/find, POST /webhook/set só se
//      estiver errado/desligado/sem MESSAGES_UPSERT), depois busca as mensagens
//      das ÚLTIMAS 2 HORAS em até 30 conversas e grava as que faltam.
//   2. GET /backend/v1/ops/mirror-status?token=... (OPS_DIAG_TOKEN).
//
// LOG DE CADA ETAPA (console.log → stream 'hooks'): início, instância
// encontrada (sim/não + nome), URL da Evolution presente (sim/não), webhook
// verificado/corrigido, chamada HTTP (sim/não + status), msgs recebidas,
// gravadas, e CADA saída antecipada com motivo + duração do ciclo.
//
// Dedupe: findFirstRecordByFilter(message_id + instance_name) — reprocessar
// nunca duplica.
//
// JSVM (Importante): callbacks rodam em pool separado — declarações top-level
// do arquivo NÃO são visíveis dentro do callback em runtime. Toda lógica
// auxiliar vive INLINE no corpo do callback. $secrets NÃO tem método .has()
// (lança TypeError e matava o ciclo em ~2ms) — usar apenas $secrets.get().
// e.request.body() não devolve JSON parseado em rotas — usar e.requestInfo().body.

cronAdd('mirror_conciliacao', '1-59/2 * * * *', () => {
  console.log('[mirror] start')
  var cronStartMs = Date.now()

  // Normaliza messageTimestamp do Evolution/Baileys para Unix segundos.
  function tsToUnix(ts) {
    if (ts == null) return 0
    if (typeof ts === 'number') {
      if (!isFinite(ts) || ts <= 0) return 0
      return ts > 1e12 ? Math.floor(ts / 1000) : Math.floor(ts)
    }
    if (typeof ts === 'string') {
      var n = parseInt(ts, 10)
      if (!isFinite(n) || n <= 0) return 0
      return n > 1e12 ? Math.floor(n / 1000) : n
    }
    if (typeof ts === 'object') {
      if (typeof ts.low === 'number' && typeof ts.high === 'number') {
        var big = ts.high * 4294967296 + (ts.low >>> 0)
        if (!isFinite(big) || big <= 0) return 0
        return big > 1e12 ? Math.floor(big / 1000) : big
      }
    }
    return 0
  }

  function previewFor(msgType, content) {
    if (content && content.trim()) return content
    if (!msgType) return ''
    if (msgType.indexOf('image') >= 0) return '[Imagem]'
    if (msgType.indexOf('audio') >= 0) return '[Áudio]'
    if (msgType.indexOf('video') >= 0) return '[Vídeo]'
    if (msgType.indexOf('document') >= 0) return '[Documento]'
    if (msgType.indexOf('sticker') >= 0) return '[Sticker]'
    return ''
  }

  // ---- Diagnóstico em sync_state key 'mirror_diagnostics' (TODO ciclo) ----
  function saveMirrorDiagnostics(diag) {
    var ssCol = $app.findCollectionByNameOrId('sync_state')
    var ssRec = null
    try {
      ssRec = $app.findFirstRecordByFilter('sync_state', "key = 'mirror_diagnostics'")
    } catch (_) {}
    if (!ssRec) {
      ssRec = new Record(ssCol)
      ssRec.set('key', 'mirror_diagnostics')
    }
    var history = []
    try {
      var prevVal = JSON.parse(ssRec.getString('details') || '{}')
      if (prevVal && Array.isArray(prevVal.history)) history = prevVal.history
    } catch (_) {}
    var errCount = diag.errors && diag.errors.length ? diag.errors.length : 0
    history.unshift({
      checked_at_iso: diag.checked_at_iso,
      lag_secs: diag.lag_secs,
      source: diag.source,
      inserted: diag.recovery ? diag.recovery.inserted : 0,
      received: diag.recovery ? diag.recovery.received : 0,
      duration_ms: diag.duration_ms != null ? diag.duration_ms : null,
      errors_count: errCount,
    })
    if (history.length > 10) history = history.slice(0, 10)
    diag.history = history
    // "failing": a busca em si falhou nos 2 últimos ciclos. Lag alto NÃO é
    // falha da busca — é atraso de entrega.
    diag.failing = history.length >= 2 && history[0].errors_count > 0 && history[1].errors_count > 0
    ssRec.set('details', JSON.stringify(diag))
    $app.saveNoValidate(ssRec)
  }

  // ---- Saída antecipada com motivo: loga E grava o diagnóstico ----
  function exitEarly(diag, reason) {
    console.log('[mirror] exit_early reason=' + reason + ' dur_ms=' + (Date.now() - cronStartMs))
    try {
      saveMirrorDiagnostics(diag)
    } catch (dErr) {
      console.log('[mirror] diag_save_error ' + String(dErr))
    }
  }

  // ---- Instância alvo: por nome fixo, SEM exigir status 'connected' ----
  var targetName = ($secrets.get('MIRROR_INSTANCE_NAME') || '').trim()
  if (!targetName) targetName = 'instance_1794858668780'
  var target = null
  try {
    target = $app.findFirstRecordByFilter('whatsapp_instances', 'instance_name = {:name}', {
      name: targetName,
    })
  } catch (targetErr) {
    target = null
  }
  console.log(
    '[mirror] step instancia_encontrada=' + (target ? 'sim' : 'nao') + ' nome=' + targetName,
  )
  if (!target) {
    exitEarly(
      {
        instance: targetName,
        checked_at_iso: new Date(cronStartMs).toISOString(),
        lag_secs: -1,
        source: 'instance_not_found',
        errors: ['instância ' + targetName + ' não encontrada em whatsapp_instances'],
        webhook_heartbeat_secs: -1,
        recovery: { inserted: 0, received: 0, skipped: 0, convs: 0 },
        duration_ms: Date.now() - cronStartMs,
      },
      'instance_not_found',
    )
    return
  }

  // is_importing_history preso em true? desbloqueia (estado órfão > 1 ciclo).
  try {
    if (target.getBool('is_importing_history')) {
      console.log('[mirror] step import_preso_desbloqueado')
      target.set('is_importing_history', false)
      $app.saveNoValidate(target)
    }
  } catch (importErr) {
    console.log('[mirror] import_check_error ' + String(importErr))
  }

  // ---- URL/KEY da Evolution presentes? ----
  var urlStr = ($secrets.get('EVOLUTION_API_URL') || '').trim()
  var apiUrl = urlStr.endsWith('/') ? urlStr.slice(0, -1) : urlStr
  var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
  console.log(
    '[mirror] step url_evolution_presente=' +
      (apiUrl && apiKey ? 'sim' : 'nao') +
      ' url_definida=' +
      (apiUrl ? 'sim' : 'nao') +
      ' key_definida=' +
      (apiKey ? 'sim' : 'nao'),
  )
  if (!apiUrl || !apiKey) {
    var exitReason = !urlStr
      ? 'EVOLUTION_API_URL ausente'
      : !apiKey
        ? 'EVOLUTION_API_KEY ausente'
        : 'EVOLUTION_API_URL/API_KEY vazias'
    exitEarly(
      {
        instance: targetName,
        checked_at_iso: new Date(cronStartMs).toISOString(),
        lag_secs: -1,
        source: 'config_error',
        errors: [exitReason],
        webhook_heartbeat_secs: -1,
        recovery: { inserted: 0, received: 0, skipped: 0, convs: 0 },
        duration_ms: Date.now() - cronStartMs,
      },
      exitReason,
    )
    return
  }

  var nowSecs = Math.floor(cronStartMs / 1000)
  var cutoffSec = nowSecs - 2 * 3600 // janela de conciliação: ÚLTIMAS 2 HORAS

  // ---- ETAPA WEBHOOK: garantir apontando para ESTE backend ----
  // MESMA instância, MESMA conexão — só regrava a config do webhook quando
  // estiver com URL errada, desligado ou sem MESSAGES_UPSERT. NUNCA desloga.
  var webhookFixed = false
  try {
    var wfFind = $http.send({
      url: apiUrl + '/webhook/find/' + targetName,
      method: 'GET',
      headers: { apikey: apiKey },
      timeout: 10,
    })
    var wj = wfFind.json || {}
    var inner = wj.webhook && typeof wj.webhook === 'object' ? wj.webhook : wj
    var actualUrl = inner.url || ''
    var hostOk = actualUrl.indexOf('shrd04.internal.goskip.dev/backend/v1/whatsapp/webhook') >= 0
    var enabledOk = inner.enabled === true
    var upsertOk = (inner.events || []).indexOf('MESSAGES_UPSERT') >= 0
    console.log(
      '[mirror] step webhook_find http=' +
        wfFind.statusCode +
        ' enabled=' +
        enabledOk +
        ' host_ok=' +
        hostOk +
        ' tem_upsert=' +
        upsertOk +
        ' eventos=' +
        (inner.events || []).length +
        ' by_events=' +
        (inner.webhookByEvents === true),
    )
    if (!(hostOk && enabledOk && upsertOk)) {
      var alvo =
        'https://conectado-whatsapp-app-copy-clone-clone-1c293.shrd04.internal.goskip.dev/backend/v1/whatsapp/webhook'
      var eventos = [
        'APPLICATION_STARTUP',
        'QRCODE_UPDATED',
        'MESSAGES_SET',
        'MESSAGES_UPSERT',
        'MESSAGES_UPDATE',
        'MESSAGES_DELETE',
        'SEND_MESSAGE',
        'CONTACTS_SET',
        'CONTACTS_UPSERT',
        'CONTACTS_UPDATE',
        'PRESENCE_UPDATE',
        'CHATS_SET',
        'CHATS_UPSERT',
        'CHATS_UPDATE',
        'CHATS_DELETE',
        'GROUPS_UPSERT',
        'GROUP_UPDATE',
        'GROUP_PARTICIPANTS_UPDATE',
        'CONNECTION_UPDATE',
        'CALL',
      ]
      var wfSet = $http.send({
        url: apiUrl + '/webhook/set/' + targetName,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: apiKey },
        body: JSON.stringify({
          webhook: { enabled: true, url: alvo, byEvents: false, base64: false, events: eventos },
        }),
        timeout: 20,
      })
      webhookFixed = true
      console.log('[mirror] step webhook_CORRIGIDO http=' + wfSet.statusCode + ' url=' + alvo)
      try {
        target.set('last_webhook_reconfigured_at', new Date().toISOString().replace('T', ' '))
        $app.saveNoValidate(target)
      } catch (_) {}
    }
  } catch (wErr) {
    console.log('[mirror] webhook_check_error ' + String(wErr))
  }

  // ---- ETAPA BUSCA: findMessages das últimas 2h por conversa ----
  var instUserId = target.getString('user_id')
  var accountId = target.getString('account_id')
  var evoNewestTs = 0
  var evoNewestJid = ''
  var dbNewestTs = 0
  var dbNewestMsgId = ''
  var insertedTotal = 0
  var receivedTotal = 0
  var skippedTotal = 0
  var httpCalls = 0
  var convsProcessed = 0
  var diagErrors = []

  try {
    var dbLatest = $app.findRecordsByFilter(
      'whatsapp_messages',
      'instance_name = {:inst} && timestamp > 0',
      '-timestamp',
      1,
      0,
      { inst: targetName },
    )
    if (dbLatest.length > 0) {
      dbNewestTs = dbLatest[0].getInt('timestamp') || 0
      dbNewestMsgId = dbLatest[0].getString('message_id') || ''
    }
  } catch (dbErr) {
    diagErrors.push('db_latest: ' + String(dbErr))
  }

  var convs = []
  try {
    convs = $app.findRecordsByFilter(
      'conversations',
      'instance_name = {:inst} && is_group = false && last_message_timestamp > {:cutoff}',
      '-last_message_timestamp',
      30,
      0,
      { inst: targetName, cutoff: cutoffSec },
    )
  } catch (cErr2) {
    diagErrors.push('convs: ' + String(cErr2))
  }
  console.log('[mirror] step conversas_na_janela_2h=' + convs.length)

  var msgCol = null
  try {
    msgCol = $app.findCollectionByNameOrId('whatsapp_messages')
  } catch (_) {}

  for (var jj = 0; jj < convs.length; jj++) {
    if (Date.now() - cronStartMs > 100 * 1000) break
    var conv = convs[jj]
    var remoteJid = conv.getString('remote_jid')
    if (!remoteJid) continue
    convsProcessed++

    var convInserted = 0
    var convNewestTs = 0
    var convNewestPreview = ''
    var convNewestFromMe = false

    try {
      var res = $http.send({
        url: apiUrl + '/chat/findMessages/' + encodeURIComponent(targetName),
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: apiKey },
        body: JSON.stringify({ where: { key: { remoteJid: remoteJid } }, limit: 50 }),
        timeout: 6,
      })
      httpCalls++
      console.log('[mirror] step findMessages http=' + res.statusCode + ' jid=' + remoteJid)
      if (res.statusCode !== 200 && res.statusCode !== 201) {
        diagErrors.push('findMessages ' + remoteJid + ': HTTP ' + res.statusCode)
        continue
      }

      var all = []
      if (Array.isArray(res.json)) all = res.json
      else if (res.json && Array.isArray(res.json.records)) all = res.json.records
      else if (res.json && res.json.messages && Array.isArray(res.json.messages.records))
        all = res.json.messages.records
      else if (res.json && Array.isArray(res.json.messages)) all = res.json.messages
      console.log('[mirror] step mensagens_recebidas=' + all.length + ' jid=' + remoteJid)
      receivedTotal += all.length

      for (var kk = 0; kk < all.length; kk++) {
        var msg = all[kk]
        if (!msg || !msg.key || !msg.message) continue
        var ts = tsToUnix(msg.messageTimestamp)
        if (ts > evoNewestTs) {
          evoNewestTs = ts
          evoNewestJid = msg.key.remoteJid || remoteJid
        }
        if (ts <= cutoffSec) continue // só concilia as últimas 2h

        var messageId = msg.key.id
        if (!messageId) continue

        // Dedupe por message_id + instance (idempotente)
        try {
          $app.findFirstRecordByFilter(
            'whatsapp_messages',
            'message_id = {:mid} && instance_name = {:inst}',
            { mid: messageId, inst: targetName },
          )
          skippedTotal++
          continue
        } catch (_) {}

        var typeKey = Object.keys(msg.message).find(
          (kt) => kt !== 'messageContextInfo' && kt !== 'base64',
        )
        if (!typeKey) continue
        if (
          ['protocolMessage', 'senderKeyDistributionMessage', 'secretEncryptedMessage'].indexOf(
            typeKey,
          ) >= 0
        )
          continue

        var fromMe = msg.key.fromMe === true
        var pushName = msg.pushName || ''
        var content = ''
        var msgType = ''
        var isMedia = false

        if (typeKey === 'conversation') {
          content = msg.message.conversation || ''
          msgType = 'conversation'
        } else if (typeKey === 'extendedTextMessage') {
          var etm = msg.message.extendedTextMessage || {}
          content = etm.text || ''
          msgType = 'extendedTextMessage'
        } else if (
          [
            'imageMessage',
            'videoMessage',
            'audioMessage',
            'documentMessage',
            'stickerMessage',
          ].indexOf(typeKey) >= 0
        ) {
          msgType = typeKey
          var mediaData = msg.message[typeKey] || {}
          content = mediaData.caption || ''
          isMedia = true
        } else if (typeKey === 'pollCreationMessage' || typeKey === 'pollUpdateMessage') {
          msgType = 'pollMessage'
          content = '[Enquete]'
        } else if (typeKey === 'locationMessage') {
          msgType = 'locationMessage'
          content = '[Localização compartilhada]'
        } else if (
          typeKey === 'contactMessage' ||
          typeKey === 'contactsMessage' ||
          typeKey === 'contactsArrayMessage'
        ) {
          msgType = 'contactMessage'
          content = '[Contato compartilhado]'
        } else if (typeKey === 'ephemeralMessage') {
          msgType = 'ephemeralMessage'
          content = '[Mensagem temporária]'
        } else {
          msgType = typeKey || 'unknown'
          content = '[Mensagem não suportada]'
        }

        try {
          if (!msgCol) msgCol = $app.findCollectionByNameOrId('whatsapp_messages')
          var newMsg = new Record(msgCol)
          newMsg.set('user_id', instUserId)
          if (accountId) newMsg.set('account_id', accountId)
          newMsg.set('instance_name', targetName)
          newMsg.set('remote_jid', remoteJid)
          newMsg.set('from_me', fromMe)
          newMsg.set('message_id', messageId)
          newMsg.set('push_name', fromMe ? '' : pushName)
          newMsg.set('content', content)
          newMsg.set('message_type', msgType)
          newMsg.set('status', isMedia ? 'media_failed' : fromMe ? 'pending' : 'received')
          newMsg.set('timestamp', ts || nowSecs)
          try {
            if (msgCol.fields.getByName('participant_jid'))
              newMsg.set('participant_jid', msg.key.participant || '')
          } catch (_) {}
          try {
            if (msgCol.fields.getByName('participant_pushname'))
              newMsg.set('participant_pushname', pushName)
          } catch (_) {}
          $app.save(newMsg)
          insertedTotal++
          convInserted++
          if (ts > convNewestTs) {
            convNewestTs = ts
            convNewestPreview = previewFor(msgType, content)
            convNewestFromMe = fromMe
          }
        } catch (saveErr) {
          skippedTotal++
        }
      }

      // Atualiza a conversa com a mensagem mais nova importada NELA
      if (convInserted > 0 && convNewestTs > 0) {
        try {
          var convFresh = $app.findRecordById('conversations', conv.id)
          var curLast = convFresh.getInt('last_message_timestamp') || 0
          if (convNewestTs > curLast) {
            convFresh.set('last_message_timestamp', convNewestTs)
            if (convNewestPreview) convFresh.set('last_message', convNewestPreview)
            if (!convNewestFromMe) {
              convFresh.set('unread_count', (convFresh.getInt('unread_count') || 0) + 1)
            }
            $app.save(convFresh)
          }
        } catch (cuErr) {
          diagErrors.push('conv_update ' + remoteJid + ': ' + String(cuErr))
        }
      }
      if (convInserted > 0) {
        console.log('[mirror] step gravadas_na_conversa=' + convInserted + ' jid=' + remoteJid)
      }
    } catch (loopErr) {
      diagErrors.push('conv ' + remoteJid + ': ' + String(loopErr))
    }
  }

  var durationMs = Date.now() - cronStartMs
  var lagSecs = evoNewestTs > 0 ? Math.max(0, nowSecs - evoNewestTs) : -1
  var webhookHeartbeatSecs = -1
  try {
    var heRaw = target.getString('last_webhook_event_at') || ''
    if (heRaw) {
      var heMs = Date.parse(heRaw.replace(' ', 'T') + (heRaw.indexOf('Z') >= 0 ? '' : 'Z'))
      if (isFinite(heMs)) webhookHeartbeatSecs = Math.floor(nowSecs - heMs / 1000)
    }
  } catch (_) {}

  var source = 'desconhecida'
  if (insertedTotal === 0) {
    source = 'realtime_webhook'
  } else if (webhookHeartbeatSecs >= 0 && webhookHeartbeatSecs <= 300) {
    source = 'realtime_webhook_com_recuperacao_pontual'
  } else {
    source = 'poll_recuperacao_ativa'
  }

  var diag = {
    instance: targetName,
    checked_at_iso: new Date(cronStartMs).toISOString(),
    lag_secs: lagSecs,
    source: source,
    evolution: {
      newest_ts_iso: evoNewestTs > 0 ? new Date(evoNewestTs * 1000).toISOString() : null,
      newest_jid: evoNewestJid,
      msgs_na_janela: receivedTotal,
    },
    crm: {
      newest_ts_iso: dbNewestTs > 0 ? new Date(dbNewestTs * 1000).toISOString() : null,
      newest_message_id: dbNewestMsgId,
    },
    recovery: {
      inserted: insertedTotal,
      received: receivedTotal,
      skipped: skippedTotal,
      convs: convsProcessed,
      http_calls: httpCalls,
    },
    webhook_heartbeat_secs: webhookHeartbeatSecs,
    webhook_fixed_this_cycle: webhookFixed,
    errors: diagErrors.slice(0, 10),
    duration_ms: durationMs,
  }

  console.log(
    '[mirror] done dur_ms=' +
      durationMs +
      ' http_calls=' +
      httpCalls +
      ' recebidas=' +
      receivedTotal +
      ' gravadas=' +
      insertedTotal +
      ' skipped=' +
      skippedTotal +
      ' lag_secs=' +
      lagSecs +
      ' heartbeat_secs=' +
      webhookHeartbeatSecs +
      ' erros=' +
      diagErrors.length,
  )
  try {
    saveMirrorDiagnostics(diag)
  } catch (ssErr) {
    console.log('[mirror] diag_save_error ' + String(ssErr))
  }
})

// ---- Rota de status on-demand (somente leitura, protegida por OPS_DIAG_TOKEN) ----
routerAdd('GET', '/backend/v1/ops/mirror-status', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  var diagToken = ($secrets.get('OPS_DIAG_TOKEN') || '').trim()
  var authorized = Boolean(e.auth) || (diagToken !== '' && token === diagToken)
  if (!authorized) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  var out = { instances: [], history: [], errors: [] }
  try {
    var diagRecs = $app.findRecordsByFilter(
      'sync_state',
      "key = 'mirror_diagnostics'",
      '-updated',
      5,
      0,
    )
    for (var d = 0; d < diagRecs.length; d++) {
      var raw = diagRecs[d].getString('details') || '{}'
      try {
        var diagJson = JSON.parse(raw)
        out.instances.push(diagJson)
        var hist = diagJson && Array.isArray(diagJson.history) ? diagJson.history : []
        if (hist.length === 0 && diagJson && diagJson.checked_at_iso) {
          hist = [
            {
              checked_at_iso: diagJson.checked_at_iso,
              lag_secs: diagJson.lag_secs,
              source: diagJson.source,
            },
          ]
        }
        for (var h = 0; h < hist.length; h++) {
          out.history.push({
            instance: diagJson.instance || '',
            checked_at_iso: hist[h].checked_at_iso,
            lag_secs: hist[h].lag_secs,
            source: hist[h].source,
            inserted: hist[h].inserted != null ? hist[h].inserted : null,
            received: hist[h].received != null ? hist[h].received : null,
            duration_ms: hist[h].duration_ms != null ? hist[h].duration_ms : null,
            errors_count: hist[h].errors_count != null ? hist[h].errors_count : null,
          })
        }
      } catch (pErr) {
        out.errors.push('parse: ' + String(pErr))
      }
    }
  } catch (listErr) {
    out.errors.push('list: ' + String(listErr))
  }
  return e.json(200, out)
})
