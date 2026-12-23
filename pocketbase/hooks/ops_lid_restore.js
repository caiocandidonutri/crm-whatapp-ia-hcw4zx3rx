// RESTAURADOR ONE-SHOT (executa UMA vez, guardado por flag em sync_state).
// Substitui o stub de lixo ops_lid_restore.js. Objetivo: trazer da Evolution
// TODAS as mensagens de 20/12/2025 00:00 (America/Sao_Paulo) até agora que
// faltam no CRM, em lotes paginados, SEM enviar nada e SEM apagar nada.
// - Aceita remoteJid @lid usando remoteJidAlt/senderPn quando vier.
// - Ignora status@broadcast e grupos (@g.us).
// - Dedupe por message_id + instance_name (nunca duplica).
// - Atualiza last_message/last_message_timestamp/unread_count de cada conversa
//   e CRIA conversa que não existe (JID novo nunca é perdido).
// - Log de cada descarte com motivo; diagnostico em sync_state
//   'lid_restore_run_v1' (flag) — remove-se da árvore após o sucesso.
//
// JSVM: toda lógica INLINE no callback (pool separado); $secrets.get() apenas.
cronAdd('zz_oneshot_lid_restore', '*/2 * * * *', () => {
  var startMs = Date.now()
  var FLAG_KEY = 'lid_restore_run_v1'
  var flag = null
  try {
    flag = $app.findFirstRecordByFilter('sync_state', "key = '" + FLAG_KEY + "'")
  } catch (_) {}
  if (flag) return

  // 20/12/2026 00:00 America/Sao_Paulo = UTC-3 → 03:00 UTC
  // 2026-12-20T03:00:00Z = 1797735600
  var SINCE_SEC = 1797735600
  var instanceName = 'instance_1794858668780'

  var apiUrl = ($secrets.get('EVOLUTION_API_URL') || '').trim()
  apiUrl = apiUrl.endsWith('/') ? apiUrl.slice(0, -1) : apiUrl
  var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
  if (!apiUrl || !apiKey) {
    console.log('[lid_restore] exit: EVOLUTION_API_URL/KEY ausentes')
    return
  }

  // Instância alvo + conta
  var target = null
  try {
    target = $app.findFirstRecordByFilter('whatsapp_instances', 'instance_name = {:n}', {
      n: instanceName,
    })
  } catch (_) {}
  if (!target) {
    console.log('[lid_restore] exit: instância ' + instanceName + ' não encontrada')
    return
  }
  var instUserId = target.getString('user_id')
  var accountId = target.getString('account_id')

  // Instâncias da mesma conta (para matching de conversa por fallback)
  var convCol = $app.findCollectionByNameOrId('conversations')
  var msgCol = $app.findCollectionByNameOrId('whatsapp_messages')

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
    if (typeof ts === 'object' && typeof ts.low === 'number') {
      var big = (ts.high || 0) * 4294967296 + (ts.low >>> 0)
      return big > 1e12 ? Math.floor(big / 1000) : big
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
    return '[Mensagem]'
  }

  function typeAndContent(m) {
    var typeKey = null
    var keys = Object.keys(m.message || {})
    for (var i = 0; i < keys.length; i++) {
      if (keys[i] !== 'messageContextInfo' && keys[i] !== 'base64') {
        typeKey = keys[i]
        break
      }
    }
    if (!typeKey) return null
    if (
      ['protocolMessage', 'senderKeyDistributionMessage', 'secretEncryptedMessage'].indexOf(
        typeKey,
      ) >= 0
    )
      return null
    var content = ''
    var msgType = ''
    var isMedia = false
    if (typeKey === 'conversation') {
      content = m.message.conversation || ''
      msgType = 'conversation'
    } else if (typeKey === 'extendedTextMessage') {
      content = (m.message.extendedTextMessage || {}).text || ''
      msgType = 'extendedTextMessage'
    } else if (
      ['imageMessage', 'videoMessage', 'audioMessage', 'documentMessage', 'stickerMessage'].indexOf(
        typeKey,
      ) >= 0
    ) {
      msgType = typeKey
      content = (m.message[typeKey] || {}).caption || ''
      isMedia = true
    } else if (typeKey === 'pollCreationMessage' || typeKey === 'pollUpdateMessage') {
      msgType = 'pollMessage'
      content = '[Enquete]'
    } else if (typeKey === 'locationMessage') {
      msgType = 'locationMessage'
      content = '[Localização compartilhada]'
    } else if (
      ['contactMessage', 'contactsMessage', 'contactsArrayMessage'].indexOf(typeKey) >= 0
    ) {
      msgType = 'contactMessage'
      content = '[Contato compartilhado]'
    } else if (typeKey === 'ephemeralMessage') {
      msgType = 'ephemeralMessage'
      content = '[Mensagem temporária]'
    } else if (typeKey === 'reactionMessage') {
      msgType = 'reactionMessage'
      content = '[Reação]'
    } else {
      msgType = typeKey
      content = '[Mensagem não suportada]'
    }
    return { type: msgType, content: content, isMedia: isMedia }
  }

  // ===== ETAPA 1: varre TODOS os chats conhecidos pela Evolution (findChats) =====
  var jids = []
  var totalChats = 0
  try {
    var fc = $http.send({
      url: apiUrl + '/chat/findChats/' + instanceName,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: apiKey },
      body: JSON.stringify({ limit: 300 }),
      timeout: 30,
    })
    var chatsArr = []
    if (Array.isArray(fc.json)) chatsArr = fc.json
    else if (fc.json && Array.isArray(fc.json.records)) chatsArr = fc.json.records
    else if (fc.json && Array.isArray(fc.json.chats)) chatsArr = fc.json.chats
    else if (fc.json && fc.json.chats && Array.isArray(fc.json.chats.records))
      chatsArr = fc.json.chats.records
    totalChats = chatsArr.length
    for (var ci = 0; ci < chatsArr.length; ci++) {
      var cj = (chatsArr[ci] || {}).id || (chatsArr[ci] || {}).remoteJid || ''
      if (!cj) continue
      if (cj === 'status@broadcast') continue
      if (cj.indexOf('@g.us') >= 0) continue
      if (cj.indexOf('@newsletter') >= 0) continue
      jids.push(cj)
    }
    console.log(
      '[lid_restore] findChats http=' +
        fc.statusCode +
        ' chats=' +
        totalChats +
        ' jids_validos=' +
        jids.length,
    )
  } catch (fcErr) {
    console.log('[lid_restore] findChats_erro ' + String(fcErr))
  }

  // ===== ETAPA 2: por JID, pagina findMessages desde 20/12 =====
  var totalReceived = 0
  var totalInserted = 0
  var totalSkippedDup = 0
  var totalDiscarded = 0
  var totalConvsTouched = 0
  var totalConvsCreated = 0
  var convSummaries = {}
  var errors = []
  var pageGlobal = 0

  for (var ji = 0; ji < jids.length; ji++) {
    if (Date.now() - startMs > 100000) {
      console.log(
        '[lid_restore] time_budget: pausando ciclo (retoma no próximo, flag ainda não gravada)',
      )
      return // sem gravar flag — próximo ciclo continua (progresso é idempotente)
    }
    var remoteJid = jids[ji]
    var page = 1
    while (true) {
      if (Date.now() - startMs > 100000) return
      pageGlobal++
      var res = null
      try {
        res = $http.send({
          url: apiUrl + '/chat/findMessages/' + instanceName,
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: apiKey },
          body: JSON.stringify({
            where: { key: { remoteJid: remoteJid } },
            limit: 100,
            page: page,
          }),
          timeout: 15,
        })
      } catch (fmErr) {
        errors.push('findMessages ' + remoteJid + ' p' + page + ': ' + String(fmErr))
        break
      }
      if (res.statusCode !== 200 && res.statusCode !== 201) {
        errors.push('findMessages ' + remoteJid + ' p' + page + ': HTTP ' + res.statusCode)
        break
      }
      var all = []
      if (Array.isArray(res.json)) all = res.json
      else if (res.json && Array.isArray(res.json.records)) all = res.json.records
      else if (res.json && res.json.messages && Array.isArray(res.json.messages.records))
        all = res.json.messages.records
      else if (res.json && Array.isArray(res.json.messages)) all = res.json.messages
      totalReceived += all.length
      if (all.length === 0) break

      var hasOldMsg = false
      var convInserted = 0
      var convNewestTs = 0
      var convNewestPreview = ''
      var convNewestFromMe = false
      var convNewestPush = ''

      for (var mi = 0; mi < all.length; mi++) {
        var m = all[mi]
        if (!m || !m.key || !m.message) {
          totalDiscarded++
          console.log('[lid_restore] descarte sem_key_ou_message jid=' + remoteJid)
          continue
        }
        var ts = tsToUnix(m.messageTimestamp)
        if (ts < SINCE_SEC) {
          hasOldMsg = true
          continue // página antiga — não gravar (pré-20/12)
        }
        var messageId = m.key.id
        if (!messageId) {
          totalDiscarded++
          console.log('[lid_restore] descarte sem_message_id jid=' + remoteJid)
          continue
        }
        // Resolve JID real: @lid com remoteJidAlt/senderPn
        var rawJid = m.key.remoteJid || remoteJid
        var realJid = rawJid
        if (rawJid.indexOf('@lid') >= 0) {
          if (m.key.remoteJidAlt && String(m.key.remoteJidAlt).indexOf('@s.whatsapp.net') >= 0) {
            realJid = m.key.remoteJidAlt
          } else if (m.key.senderPn && String(m.key.senderPn).indexOf('@s.whatsapp.net') >= 0) {
            realJid = m.key.senderPn
          } else {
            totalDiscarded++
            console.log('[lid_restore] descarte @lid_sem_alt jid=' + rawJid)
            continue
          }
        }

        // Dedupe
        var dup = false
        try {
          $app.findFirstRecordByFilter(
            'whatsapp_messages',
            'message_id = {:m} && instance_name = {:i}',
            {
              m: messageId,
              i: instanceName,
            },
          )
          dup = true
        } catch (_) {}
        if (dup) {
          totalSkippedDup++
          continue
        }

        var tc = typeAndContent(m)
        if (!tc) {
          totalDiscarded++
          console.log('[lid_restore] descarte tipo_nao_processavel jid=' + rawJid + ' ts=' + ts)
          continue
        }

        var fromMe = m.key.fromMe === true
        var pushName = m.pushName || ''
        try {
          var newMsg = new Record(msgCol)
          newMsg.set('user_id', instUserId)
          if (accountId) newMsg.set('account_id', accountId)
          newMsg.set('instance_name', instanceName)
          newMsg.set('remote_jid', realJid)
          newMsg.set('from_me', fromMe)
          newMsg.set('message_id', messageId)
          newMsg.set('push_name', fromMe ? '' : pushName)
          newMsg.set('content', tc.content)
          newMsg.set('message_type', tc.type)
          newMsg.set('status', tc.isMedia ? 'media_failed' : fromMe ? 'pending' : 'received')
          newMsg.set('timestamp', ts)
          try {
            if (msgCol.fields.getByName('participant_jid'))
              newMsg.set('participant_jid', m.key.participant || '')
          } catch (_) {}
          try {
            if (msgCol.fields.getByName('participant_pushname'))
              newMsg.set('participant_pushname', pushName)
          } catch (_) {}
          $app.save(newMsg)
          totalInserted++
          convInserted++
          if (ts > convNewestTs) {
            convNewestTs = ts
            convNewestPreview = previewFor(tc.type, tc.content)
            convNewestFromMe = fromMe
            convNewestPush = fromMe ? '' : pushName
          }
        } catch (svErr) {
          totalDiscarded++
          console.log(
            '[lid_restore] descarte erro_save jid=' +
              realJid +
              ' msgid=' +
              messageId +
              ' err=' +
              String(svErr),
          )
        }
      }

      // Conversa: busca por JID real; fallback por telefone (casar @lid com @s.whatsapp.net existente)
      if (convInserted > 0 || convNewestTs > 0) {
        var conv = null
        try {
          conv = $app.findFirstRecordByFilter(
            'conversations',
            'remote_jid = {:j} && instance_name = {:i}',
            {
              j: realJid,
              i: instanceName,
            },
          )
        } catch (_) {}
        if (!conv && realJid.indexOf('@s.whatsapp.net') >= 0) {
          var digits = realJid.split('@')[0].replace(/\D/g, '')
          var suf = digits.length > 8 ? digits.slice(-8) : digits
          try {
            conv = $app.findFirstRecordByFilter(
              'conversations',
              'remote_jid ~ {:s} && instance_name = {:i}',
              {
                s: suf,
                i: instanceName,
              },
            )
            if (conv && conv.getString('remote_jid') !== realJid) {
              console.log(
                '[lid_restore] conversa_relinkada jid_antigo=' +
                  conv.getString('remote_jid') +
                  ' jid_novo=' +
                  realJid,
              )
              conv.set('remote_jid', realJid)
              $app.saveNoValidate(conv)
            }
          } catch (_) {}
        }
        if (!conv) {
          conv = new Record(convCol)
          conv.set('user_id', instUserId)
          if (accountId) conv.set('account_id', accountId)
          conv.set('instance_name', instanceName)
          conv.set('remote_jid', realJid)
          conv.set('is_group', false)
          conv.set('type', 'individual')
          conv.set('unread_count', 0)
          if (convNewestPush) conv.set('contact_name', convNewestPush)
          try {
            $app.save(conv)
            totalConvsCreated++
          } catch (cErr2) {
            try {
              $app.saveNoValidate(conv)
              totalConvsCreated++
            } catch (cErr3) {
              console.log(
                '[lid_restore] erro_criar_conversa jid=' + realJid + ' err=' + String(cErr3),
              )
            }
          }
        }
        if (conv && convNewestTs > (conv.getInt('last_message_timestamp') || 0)) {
          try {
            conv.set('last_message_timestamp', convNewestTs)
            if (convNewestPreview) conv.set('last_message', convNewestPreview)
            if (!convNewestFromMe) {
              conv.set('unread_count', (conv.getInt('unread_count') || 0) + 1)
            }
            if (!conv.getString('contact_name') && convNewestPush)
              conv.set('contact_name', convNewestPush)
            $app.saveNoValidate(conv)
            totalConvsTouched++
          } catch (cuErr) {
            console.log(
              '[lid_restore] erro_atualizar_conversa jid=' + realJid + ' err=' + String(cuErr),
            )
          }
        }
      }

      if (all.length < 100) break
      page++
      if (page > 20) break // guarda-faixa
    }
    if (pageGlobal > 300) {
      console.log('[lid_restore] page_budget: retoma no próximo ciclo')
      return
    }
  }

  // ===== ETAPA 3: grava flag de conclusão =====
  var summary = {
    started_at_iso: new Date(startMs).toISOString(),
    finished_at_iso: new Date().toISOString(),
    duration_ms: Date.now() - startMs,
    since_iso: new Date(SINCE_SEC * 1000).toISOString(),
    chats_evolution: totalChats,
    jids_processados: jids.length,
    received: totalReceived,
    inserted: totalInserted,
    dupes_skipped: totalSkippedDup,
    discarded: totalDiscarded,
    convs_touched: totalConvsTouched,
    convs_created: totalConvsCreated,
    errors: errors.slice(0, 20),
  }
  console.log('[lid_restore] DONE ' + JSON.stringify(summary))
  try {
    var ssCol = $app.findCollectionByNameOrId('sync_state')
    var flagRec = new Record(ssCol)
    flagRec.set('key', FLAG_KEY)
    flagRec.set('details', JSON.stringify(summary))
    $app.saveNoValidate(flagRec)
  } catch (fErr) {
    console.log('[lid_restore] erro_gravar_flag ' + String(fErr))
  }
})
