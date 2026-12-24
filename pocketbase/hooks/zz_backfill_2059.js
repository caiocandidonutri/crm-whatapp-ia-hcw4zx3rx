/// <reference path="../pb_data/types.d.ts" />
// TEMPORÁRIO — apagar antes do commit. v4 (tudo inline — exigência do JSVM):
// backfill 23/12 20:59 UTC → agora, lendo findMessages da Evolution e gravando
// no whatsapp_messages (dedupe por message_id+instance), atualizando conversas.
// - guard aceita 'open' OU 'connected' (bug conhecido desta Evolution)
// - NÃO envia nada, NÃO apaga nada, NÃO gera QR.

cronAdd('backfill_2059_driver', '*/2 * * * *', () => {
  var CUTOFF_2059 = 1798075540 // 23/12 20:59:00 UTC
  var MAX_PAGINAS = 20
  var LIMITE_PAGINA = 50
  var inst = 'instance_1794858668780'

  var recs = $app.findRecordsByFilter('sync_state', "key = 'backfill_2059'", '', 1, 0)
  var state = null
  var rec = null
  if (recs.length > 0) {
    rec = recs[0]
    try {
      state = JSON.parse(rec.getString('details') || '{}')
    } catch (_) {
      state = {}
    }
  }
  if (!state || !state.phase) return // bootstrap ainda não disparado
  var phase = state.phase
  if (phase === 'done' || phase === 'stalled') return

  var apiUrl = ($secrets.get('EVOLUTION_API_URL') || '').trim()
  var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
  if (!apiUrl || !apiKey) {
    state.phase = 'stalled'
    state.abort_motivo = 'evolution_config_ausente'
    rec.set('details', JSON.stringify(state))
    $app.saveNoValidate(rec)
    return
  }

  var target = null
  try {
    target = $app.findFirstRecordByFilter('whatsapp_instances', 'instance_name = {:n}', { n: inst })
  } catch (_) {}
  if (!target) {
    state.phase = 'stalled'
    state.abort_motivo = 'instancia_nao_encontrada'
    rec.set('details', JSON.stringify(state))
    $app.saveNoValidate(rec)
    return
  }

  var instUserId = target.getString('user_id')
  var accountId = target.getString('account_id')

  function saveState() {
    rec.set('details', JSON.stringify(state))
    $app.saveNoValidate(rec)
  }

  function tsToUnix(v) {
    var n = Number(v) || 0
    if (n > 100000000000) return Math.floor(n / 1000)
    return Math.floor(n)
  }

  function jidCanonico(key) {
    var raw = key.remoteJid || ''
    if (raw.indexOf('@lid') > 0) {
      var alt = key.remoteJidAlt || key.senderPn || ''
      if (alt && alt.indexOf('@s.whatsapp.net') > 0) {
        return { jid: alt, origem: 'lid_para_alt' }
      }
      return { jid: raw, origem: 'lid_sem_alt' }
    }
    return { jid: raw, origem: 'direto' }
  }

  function previewFor(msgType, content) {
    var label =
      msgType === 'imageMessage'
        ? '[Imagem]'
        : msgType === 'videoMessage'
          ? '[Vídeo]'
          : msgType === 'audioMessage'
            ? '[Áudio]'
            : msgType === 'documentMessage'
              ? '[Documento]'
              : msgType === 'stickerMessage'
                ? '[Sticker]'
                : null
    if (label) return label
    var c = String(content || '').trim()
    return c.length > 120 ? c.slice(0, 117) + '...' : c
  }

  // ---- FASE guard: aceita 'open' OU 'connected' (v4 corrige o bug da v0.0.421) ----
  if (phase === 'guard') {
    try {
      var r = $http.send({
        url: apiUrl + '/instance/connectionState/' + encodeURIComponent(inst),
        method: 'GET',
        headers: { apikey: apiKey },
        timeout: 15,
      })
      if (r.statusCode !== 200 && r.statusCode !== 201) throw new Error('HTTP ' + r.statusCode)
      var j = r.json || {}
      var st = ''
      if (typeof j.instance === 'object' && j.instance && j.instance.state) st = j.instance.state
      else if (typeof j.state === 'string') st = j.state
      else if (typeof j.connectionStatus === 'string') st = j.connectionStatus
      state.state = st
      var sLow = String(st).toLowerCase()
      if (sLow === 'open' || sLow === 'connected') {
        state.phase = 'running'
        state.guard_aceita_open = true
        console.log('[backfill_2059] guard ok state=' + st + ' → running')
        saveState()
      } else {
        state.phase = 'stalled'
        state.abort_motivo = 'instancia_nem_open_nem_connected_sem_QR_sem_retry'
        saveState()
        console.log('[backfill_2059] guard abort state=' + st)
        return
      }
    } catch (gErr) {
      // erro de rede: mantém em guard, tenta no próximo ciclo (sem abortar)
      state.last_error = String(gErr)
      saveState()
      console.log('[backfill_2059] guard erro (retry prox ciclo): ' + String(gErr))
      return
    }
  }

  // ---- FASE running: paginação findMessages + gravação + flush de conversas ----
  if (state.phase !== 'running') return

  var cronStartMs = Date.now()
  var insertedTotal = 0
  var receivedTotal = 0
  var skippedTotal = 0
  var discardedTotal = 0
  var convAgg = {}
  var msgCol = null
  try {
    msgCol = $app.findCollectionByNameOrId('whatsapp_messages')
  } catch (_) {}
  var convCol = null
  try {
    convCol = $app.findCollectionByNameOrId('conversations')
  } catch (_) {}

  for (var pg = 1; pg <= MAX_PAGINAS; pg++) {
    if (Date.now() - cronStartMs > 100 * 1000) break
    var res = null
    try {
      res = $http.send({
        url: apiUrl + '/chat/findMessages/' + encodeURIComponent(inst),
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: apiKey },
        body: JSON.stringify({ where: {}, limit: LIMITE_PAGINA, page: pg }),
        timeout: 15,
      })
    } catch (hErr) {
      state.last_error = String(hErr)
      break
    }
    if (res.statusCode !== 200 && res.statusCode !== 201) {
      state.last_error = 'findMessages HTTP ' + res.statusCode
      break
    }
    var all = []
    if (Array.isArray(res.json)) all = res.json
    else if (res.json && Array.isArray(res.json.records)) all = res.json.records
    else if (res.json && res.json.messages && Array.isArray(res.json.messages.records))
      all = res.json.messages.records
    else if (res.json && Array.isArray(res.json.messages)) all = res.json.messages
    if (!all.length) break

    receivedTotal += all.length
    var maisAntigaDaPagina = Infinity
    for (var kk = 0; kk < all.length; kk++) {
      var msg = all[kk]
      if (!msg || !msg.key) {
        discardedTotal++
        continue
      }
      var ts = tsToUnix(msg.messageTimestamp)
      if (ts > 0 && ts < maisAntigaDaPagina) maisAntigaDaPagina = ts
      if (ts <= CUTOFF_2059) continue

      var rawJid = msg.key.remoteJid || ''
      if (!rawJid || rawJid === 'status@broadcast') {
        discardedTotal++
        continue
      }
      if (rawJid.indexOf('@g.us') >= 0) {
        discardedTotal++
        continue
      }
      if (!msg.message) {
        discardedTotal++
        continue
      }

      var jc = jidCanonico(msg.key)
      var jid = jc.jid || rawJid
      var messageId = msg.key.id
      if (!messageId) {
        discardedTotal++
        continue
      }
      if (jc.origem === 'lid_para_alt') {
        console.log(
          '[backfill_2059] lid_mapeado de=' + rawJid + ' para=' + jid + ' msg=' + messageId,
        )
      }

      var fromMe = msg.key.fromMe === true
      var pushName = msg.pushName || ''

      // dedupe por message_id + instance
      try {
        $app.findFirstRecordByFilter(
          'whatsapp_messages',
          'message_id = {:mid} && instance_name = {:inst}',
          { mid: messageId, inst: inst },
        )
        skippedTotal++
        continue
      } catch (_) {}

      var typeKey = Object.keys(msg.message).find(
        (kt) => kt !== 'messageContextInfo' && kt !== 'base64',
      )
      if (!typeKey) {
        discardedTotal++
        continue
      }
      if (
        ['protocolMessage', 'senderKeyDistributionMessage', 'secretEncryptedMessage'].indexOf(
          typeKey,
        ) >= 0
      ) {
        discardedTotal++
        continue
      }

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
        newMsg.set('instance_name', inst)
        newMsg.set('remote_jid', jid)
        newMsg.set('from_me', fromMe)
        newMsg.set('message_id', messageId)
        newMsg.set('push_name', fromMe ? '' : pushName)
        newMsg.set('content', content)
        newMsg.set('message_type', msgType)
        newMsg.set('status', isMedia ? 'media_failed' : fromMe ? 'pending' : 'received')
        newMsg.set('timestamp', ts || Math.floor(cronStartMs / 1000))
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

        var ag = convAgg[jid]
        if (!ag) {
          ag = { newestTs: 0, preview: '', fromMe: false, pushName: '' }
          convAgg[jid] = ag
        }
        if ((ts || Math.floor(cronStartMs / 1000)) > ag.newestTs) {
          ag.newestTs = ts || Math.floor(cronStartMs / 1000)
          ag.preview = previewFor(msgType, content)
          ag.fromMe = fromMe
          ag.pushName = fromMe ? '' : pushName
        }
      } catch (saveErr) {
        discardedTotal++
        state.last_error = 'save ' + messageId + ': ' + String(saveErr)
        console.log('[backfill_2059] erro_gravacao msg=' + messageId + ' err=' + String(saveErr))
      }
    }

    if (
      isFinite(maisAntigaDaPagina) &&
      maisAntigaDaPagina > 0 &&
      maisAntigaDaPagina < CUTOFF_2059
    ) {
      console.log('[backfill_2059] pagina_mais_antiga_que_cutoff pg=' + pg + ' — fim')
      break
    }
    if (all.length < LIMITE_PAGINA) break
  }

  // FLUSH das conversas tocadas
  var convsCount = 0
  for (var jidC in convAgg) {
    if (Date.now() - cronStartMs > 115 * 1000) break
    var agC = convAgg[jidC]
    var convRec = null
    try {
      convRec = $app.findFirstRecordByFilter(
        'conversations',
        'remote_jid = {:jid} && instance_name = {:inst}',
        { jid: jidC, inst: inst },
      )
    } catch (_) {
      convRec = null
    }
    try {
      if (!convRec && convCol) {
        convRec = new Record(convCol)
        convRec.set('user_id', instUserId)
        if (accountId) convRec.set('account_id', accountId)
        convRec.set('instance_name', inst)
        convRec.set('remote_jid', jidC)
        convRec.set('is_group', false)
        convRec.set('type', 'individual')
        convRec.set('unread_count', 0)
        console.log('[backfill_2059] conversa_criada jid=' + jidC)
      }
      if (!convRec) continue
      var curLast = convRec.getInt('last_message_timestamp') || 0
      if (agC.newestTs > curLast) {
        convRec.set('last_message_timestamp', agC.newestTs)
        if (agC.preview) convRec.set('last_message', agC.preview)
        if (!agC.fromMe) {
          convRec.set('unread_count', (convRec.getInt('unread_count') || 0) + 1)
        }
        if (agC.pushName) {
          var curName = (convRec.getString('contact_name') || '').trim()
          if (!curName) convRec.set('contact_name', agC.pushName)
        }
        $app.saveNoValidate(convRec)
      }
      convsCount++
    } catch (cuErr) {
      state.last_error = 'conv_update ' + jidC + ': ' + String(cuErr)
    }
  }

  state.inserted_total = (state.inserted_total || 0) + insertedTotal
  state.received_total = (state.received_total || 0) + receivedTotal
  state.skipped_total = (state.skipped_total || 0) + skippedTotal
  state.discarded_total = (state.discarded_total || 0) + discardedTotal
  state.convs_touchadas = (state.convs_touchadas || 0) + convsCount
  state.last_run_at = new Date().toISOString()
  // findMessages global só cobre o que a Evolution tem em memória — done após
  // 1 ciclo completo de paginação; o cron conciliador contínuo
  // (whatsapp_mirror_conciliacao) segue cobrindo novas entradas.
  state.phase = 'done'
  state.done_at = new Date().toISOString()
  saveState()
  console.log(
    '[backfill_2059] done inseridas=' +
      insertedTotal +
      ' recebidas=' +
      receivedTotal +
      ' skipped=' +
      skippedTotal +
      ' descartadas=' +
      discardedTotal +
      ' conversas=' +
      convsCount,
  )
})

// ---- bootstrap: reinicia o backfill (guard legado abortava por 'open') ----
routerAdd('POST', '/backend/v1/ops/backfill-2059', (e) => {
  var diagToken = ($secrets.get('OPS_DIAG_TOKEN') || '').trim()
  var hdr = e.request.header.get('X-CRM-Token') || ''
  var authorized = Boolean(e.auth) || (diagToken !== '' && hdr === diagToken)
  if (!authorized) return e.json(401, { success: false, error: 'abortado: unauthorized' })

  var inst = 'instance_1794858668780'
  var recs = $app.findRecordsByFilter('sync_state', "key = 'backfill_2059'", '', 1, 0)
  var prev = null
  if (recs.length > 0) {
    try {
      prev = JSON.parse(recs[0].getString('details') || '{}')
    } catch (_) {}
  }
  // Guard do Dr. Caio: aborta se já rodou um backfill completo nesta máquina
  if (prev && prev.phase === 'done' && prev.inserted_total > 0) {
    return e.json(409, {
      success: false,
      error: 'backfill_ja_executado_antes_em_esta_maquina',
      inserted_total: prev.inserted_total,
      done_at: prev.done_at,
    })
  }

  var target = null
  try {
    target = $app.findFirstRecordByFilter('whatsapp_instances', 'instance_name = {:n}', { n: inst })
  } catch (_) {}
  if (!target) {
    return e.json(500, { success: false, error: 'instancia_nao_encontrada' })
  }

  var state = {
    phase: 'guard',
    requested_at: new Date().toISOString(),
    guard_aceita_open: true,
  }
  var payload = JSON.stringify(state)
  if (recs.length > 0) {
    recs[0].set('details', payload)
    $app.saveNoValidate(recs[0])
  } else {
    var col = $app.findCollectionByNameOrId('sync_state')
    var newRec = new Record(col)
    newRec.set('key', 'backfill_2059')
    newRec.set('details', payload)
    $app.save(newRec)
  }
  return e.json(200, {
    success: true,
    phase: 'guard',
    msg: 'backfill reiniciado; cron driver executa no próximo ciclo',
  })
})

routerAdd('GET', '/backend/v1/ops/backfill-2059', (e) => {
  var diagToken = ($secrets.get('OPS_DIAG_TOKEN') || '').trim()
  var hdr = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  var authorized = Boolean(e.auth) || (diagToken !== '' && hdr === diagToken)
  if (!authorized) return e.json(401, { success: false, error: 'unauthorized' })
  var recs = $app.findRecordsByFilter('sync_state', "key = 'backfill_2059'", '', 1, 0)
  var st = null
  try {
    st = recs && recs.length > 0 ? JSON.parse(recs[0].getString('details') || '{}') : null
  } catch (pErr) {
    st = null
  }
  return e.json(200, { state: st })
})
