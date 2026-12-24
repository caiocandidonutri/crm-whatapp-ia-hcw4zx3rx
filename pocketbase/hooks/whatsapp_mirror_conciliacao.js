// CONCILIAÇÃO DE ATRASO DE MENSAGENS (EVOLUTION → CRM)
// Somente LEITURA da Evolution (chat/findMessages) + INSERT dedup por
// message_id no CRM. NUNCA envia mensagem, NUNCA apaga, NUNCA desloga a
// instância (a conexão fica 24h ligada — decisão permanente do Dr. Caio).
// ISENTO do kill-switch global e roda também no Night Shield: leitura pura,
// zero envio — o kill-switch existe para impedir ENVIO ao paciente.
//
// Peças:
//   1. cron 'mirror_conciliacao' (a cada 2min): garante o webhook da Evolution
//      apontando para ESTE backend (GET /webhook/find, POST /webhook/set só se
//      estiver errado/desligado/sem MESSAGES_UPSERT), depois faz UM POLL GLOBAL
//      paginado (até 6 páginas de 100) de findMessages SEM filtro de conversa —
//      cobre TODOS os JIDs, inclusive JID novo / @lid sem conversa pré-existente.
//      Janela de conciliação: ÚLTIMAS 6 HORAS.
//   2. GET /backend/v1/ops/mirror-status?token=... (OPS_DIAG_TOKEN).
//
// LOG DE CADA ETAPA (console.log → stream 'hooks'): início, instância, URL,
// webhook verificado/corrigido, páginas buscadas, msgs recebidas, gravadas, e
// CADA saída antecipada com motivo + duração. Toda mensagem DESCARTADA é
// logada com o motivo ([mirror] descarte motivo=...).
//
// @lid: quando key.remoteJid termina em @lid, usa key.remoteJidAlt (ou
// key.senderPn) como JID canônico; sem alternativa, grava o @lid cru (a msg
// NUNCA é perdida por falta de mapeamento).
//
// Dedupe: findFirstRecordByFilter(message_id + instance_name) — reprocessar
// nunca duplica. Duplicatas são CONTADAS, não logadas uma a uma.
//
// JSVM (Importante): callbacks rodam em pool separado — declarações top-level
// do arquivo NÃO são visíveis dentro do callback em runtime. Toda lógica
// auxiliar vive INLINE no corpo do callback. $secrets NÃO tem método .has() —
// usar apenas $secrets.get(). e.request.body() não devolve JSON parseado em
// rotas — usar e.requestInfo().body.

cronAdd('mirror_conciliacao', '1-59/2 * * * *', () => {
  // One-shot manual: a rota POST /backend/v1/ops/mirror-run-once grava a flag
  // 'mirror_run_now'; o próximo tick do cron consome a flag e roda fora do
  // horário (tudo inline neste callback — JSVM não acessa funções top-level).
  var runNow = false
  try {
    var rnRec = $app.findFirstRecordByFilter('sync_state', "key = 'mirror_run_now'")
    if (rnRec) {
      runNow = true
      $app.delete(rnRec)
    }
  } catch (_) {}
  if (!runNow) {
    var mmin = new Date().getUTCMinutes()
    if ((mmin - 1) % 2 !== 0) return // só nos minutos ímpares (1-59/2)
  }
  console.log('[mirror] start' + (runNow ? ' modo=manual_oneshot' : ''))
  var cronStartMs = Date.now()
  var JANELA_HORAS = $os.getenv('MIRROR_JANELA_HORAS')
    ? parseInt($os.getenv('MIRROR_JANELA_HORAS'), 10) || 6
    : 6
  var MIRROR_BUSCA_MODO = ($os.getenv('MIRROR_BUSCA_MODO') || 'janela').trim() // 'janela' | 'tudo'
  var MAX_PAGINAS = 10
  var LIMITE_PAGINA = 100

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

  // JID canônico: @lid → remoteJidAlt/senderPn quando disponível.
  function jidCanonico(key) {
    var raw = (key && key.remoteJid) || ''
    if (!raw) return { jid: '', origem: 'sem_jid' }
    if (raw.indexOf('@lid') < 0) return { jid: raw, origem: 'direto' }
    var alt = (key.remoteJidAlt || key.senderPn || '').trim()
    if (alt && alt.indexOf('@') > 0 && alt.indexOf('@lid') < 0) {
      return { jid: alt, origem: 'lid_para_alt' }
    }
    return { jid: raw, origem: 'lid_sem_alt' } // grava o @lid cru — não descarta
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
  var cutoffSec = nowSecs - JANELA_HORAS * 3600 // janela de conciliação: 6 HORAS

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

  // ---- ETAPA BUSCA: POLL GLOBAL paginado, SEM filtro de conversa ----
  // Cobre TODOS os JIDs da Evolution na janela, inclusive JID novo / @lid sem
  // conversa pré-existente (causa raiz da perda detectada em 23/12).
  var instUserId = target.getString('user_id')
  var accountId = target.getString('account_id')
  var evoNewestTs = 0
  var evoNewestJid = ''
  var dbNewestTs = 0
  var dbNewestMsgId = ''
  var insertedTotal = 0
  var receivedTotal = 0
  var skippedTotal = 0
  var discardedTotal = 0
  var httpCalls = 0
  var convsTouched = {}
  var convsCount = 0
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

  var msgCol = null
  try {
    msgCol = $app.findCollectionByNameOrId('whatsapp_messages')
  } catch (_) {}
  var convCol = null
  try {
    convCol = $app.findCollectionByNameOrId('conversations')
  } catch (_) {}

  // Mapa jid → { newestTs, preview, fromMe, pushName, convId } para o flush de conversas
  var convAgg = {}

  var paginasUsadas = 0
  var paginasVaziasOuAntigas = 0
  var stopReason = 'max_paginas'
  var seenMsgIds = {} // dedupe local entre páginas da MESMA rodada
  for (var pg = 1; pg <= MAX_PAGINAS; pg++) {
    if (Date.now() - cronStartMs > 100 * 1000) {
      stopReason = 'timeout_100s'
      break
    }
    var res = null
    try {
      res = $http.send({
        url: apiUrl + '/chat/findMessages/' + encodeURIComponent(targetName),
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: apiKey },
        // SEM where de janela: a Evolution desta instância IGNORA/maltrata
        // where de messageTimestamp e devolve HTTP 200 com lista VAZIA
        // (comprovado em logs 24/12: com where → msgs=0; sem where → 50 msgs).
        // Varredura desc página a página, dedupe local, corte ao cruzar a
        // janela de 6h (ou MAX_PAGINAS).
        body: JSON.stringify({
          where: {},
          limit: LIMITE_PAGINA,
          page: pg,
          orderBy: { messageTimestamp: 'desc' },
        }),
        timeout: 15,
      })
    } catch (hErr) {
      diagErrors.push('findMessages pg' + pg + ': ' + String(hErr))
      break
    }
    httpCalls++
    if (res.statusCode !== 200 && res.statusCode !== 201) {
      diagErrors.push('findMessages pg' + pg + ': HTTP ' + res.statusCode)
      break
    }

    var all = []
    if (Array.isArray(res.json)) all = res.json
    else if (res.json && Array.isArray(res.json.records)) all = res.json.records
    else if (res.json && res.json.messages && Array.isArray(res.json.messages.records))
      all = res.json.messages.records
    else if (res.json && Array.isArray(res.json.messages)) all = res.json.messages

    console.log('[mirror] step pagina=' + pg + ' http=' + res.statusCode + ' msgs=' + all.length)
    if (all.length === 0) {
      paginasVaziasOuAntigas++
      // pg=1 vazia com 200 (sem where): re-tenta UMA vez sem page/orderBy
      // (default da Evolution) antes de declarar cegueira — nunca para na
      // 1ª página com msgs=0 sem ao menos uma segunda tentativa.
      if (pg === 1) {
        console.log('[mirror] step pagina1_vazia_200 tentando_sem_paginacao')
        try {
          var res2 = $http.send({
            url: apiUrl + '/chat/findMessages/' + encodeURIComponent(targetName),
            method: 'POST',
            headers: { 'Content-Type': 'application/json', apikey: apiKey },
            body: JSON.stringify({ where: {}, limit: LIMITE_PAGINA }),
            timeout: 15,
          })
          httpCalls++
          if (res2.statusCode === 200 || res2.statusCode === 201) {
            var all2 = []
            if (Array.isArray(res2.json)) all2 = res2.json
            else if (res2.json && Array.isArray(res2.json.records)) all2 = res2.json.records
            else if (res2.json && res2.json.messages && Array.isArray(res2.json.messages.records))
              all2 = res2.json.messages.records
            else if (res2.json && Array.isArray(res2.json.messages)) all2 = res2.json.messages
            console.log(
              '[mirror] step retry_sem_paginacao http=' + res2.statusCode + ' msgs=' + all2.length,
            )
            if (all2.length > 0) {
              all = all2
              res = res2
            }
          }
        } catch (r2Err) {
          console.log('[mirror] step retry_erro ' + String(r2Err))
        }
        if (all.length === 0) {
          stopReason = 'pagina1_vazia_200'
          break
        }
      } else {
        stopReason = 'pagina_vazia_pg' + pg
        break
      }
    }
    paginasUsadas = pg
    receivedTotal += all.length

    // Fallback de CEGUEIRA da Evolution: nesta instância, o where de janela
    // (messageTimestamp gte/lte) devolve HTTP 200 com lista VAZIA mesmo com
    // mensagens novas (comprovado 24/12: com where → msgs=0; sem where → 50).
    // Se a página voltou vazia com 200 e o CRM já tem mensagens mais novas que
    // a janela, a Evolution está cega — desloca a janela para 48h e continua
    // varrendo (só leitura, dedupe por message_id; nunca duplica).
    if (
      all.length === 0 &&
      pg === 1 &&
      dbNewestTs > 0 &&
      nowSecs - dbNewestTs > JANELA_HORAS * 3600
    ) {
      JANELA_HORAS = 48
      cutoffSec = nowSecs - JANELA_HORAS * 3600
      console.log(
        '[mirror] fallback_janela_48h db_newest=' + new Date(dbNewestTs * 1000).toISOString(),
      )
    }

    // (modo 'tudo': o gate de janela abaixo é liberado — o dedupe por message_id
    //  protege contra duplicar; o corte por página antiga também é liberado)

    var maisAntigaDaPagina = Infinity
    for (var kk = 0; kk < all.length; kk++) {
      var msg = all[kk]
      if (!msg || !msg.key) {
        discardedTotal++
        console.log('[mirror] descarte motivo=sem_key pagina=' + pg + ' idx=' + kk)
        continue
      }
      var ts = tsToUnix(msg.messageTimestamp)
      if (ts > 0 && ts < maisAntigaDaPagina) maisAntigaDaPagina = ts
      if (ts > evoNewestTs) {
        evoNewestTs = ts
        evoNewestJid = msg.key.remoteJid || ''
      }
      if (MIRROR_BUSCA_MODO === 'tudo') {
        console.log(
          '[mirror] busca_tudo msg ts=' +
            ts +
            ' iso=' +
            new Date(ts * 1000).toISOString() +
            ' jid=' +
            (msg.key.remoteJid || '') +
            ' fromMe=' +
            (msg.key.fromMe === true) +
            ' id=' +
            (msg.key.id || ''),
        )
      }
      if (MIRROR_BUSCA_MODO !== 'tudo' && ts <= cutoffSec) continue // fora da janela — não é descarte, é janela

      var rawJid = msg.key.remoteJid || ''
      if (!rawJid || rawJid === 'status@broadcast') {
        discardedTotal++
        console.log('[mirror] descarte motivo=status_broadcast pagina=' + pg)
        continue
      }
      if (rawJid.indexOf('@g.us') >= 0) {
        discardedTotal++
        console.log('[mirror] descarte motivo=grupo pagina=' + pg)
        continue
      }
      if (!msg.message) {
        discardedTotal++
        console.log('[mirror] descarte motivo=sem_message jid=' + rawJid)
        continue
      }

      var jc = jidCanonico(msg.key)
      var jid = jc.jid || rawJid
      var messageId = msg.key.id
      if (!messageId) {
        discardedTotal++
        console.log('[mirror] descarte motivo=sem_message_id jid=' + jid)
        continue
      }
      if (jc.origem === 'lid_para_alt') {
        console.log('[mirror] lid_mapeado de=' + rawJid + ' para=' + jid + ' msg=' + messageId)
      } else if (jc.origem === 'lid_sem_alt') {
        console.log('[mirror] lid_sem_alt mantido jid=' + jid + ' msg=' + messageId)
      }

      var fromMe = msg.key.fromMe === true
      var pushName = msg.pushName || ''

      if (seenMsgIds[messageId]) {
        skippedTotal++
        continue
      }
      seenMsgIds[messageId] = true
      // Dedupe por message_id + instance (idempotente) — contado, não logado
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
      if (!typeKey) {
        discardedTotal++
        console.log('[mirror] descarte motivo=sem_typekey jid=' + jid + ' msg=' + messageId)
        continue
      }
      if (
        ['protocolMessage', 'senderKeyDistributionMessage', 'secretEncryptedMessage'].indexOf(
          typeKey,
        ) >= 0
      ) {
        discardedTotal++
        console.log('[mirror] descarte motivo=tipo_protegido tipo=' + typeKey + ' msg=' + messageId)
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
        newMsg.set('instance_name', targetName)
        newMsg.set('remote_jid', jid)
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
        console.log(
          '[mirror] gravada chat=' +
            jid +
            ' ts=' +
            new Date((ts || nowSecs) * 1000).toISOString() +
            ' fromMe=' +
            fromMe +
            ' msg=' +
            messageId,
        )

        // acumula por conversa (jid canônico)
        var ag = convAgg[jid]
        if (!ag) {
          ag = { newestTs: 0, preview: '', fromMe: false, pushName: '' }
          convAgg[jid] = ag
          convsCount++
        }
        if ((ts || nowSecs) > ag.newestTs) {
          ag.newestTs = ts || nowSecs
          ag.preview = previewFor(msgType, content)
          ag.fromMe = fromMe
          ag.pushName = fromMe ? '' : pushName
        }
      } catch (saveErr) {
        discardedTotal++
        diagErrors.push('save ' + messageId + ': ' + String(saveErr))
        console.log(
          '[mirror] descarte motivo=erro_gravacao msg=' + messageId + ' err=' + String(saveErr),
        )
      }
    }

    // Página inteira mais antiga que a janela → nada mais novo adiante (com
    // ordenação DESC, isto só acontece DEPOIS de varrer as recentes).
    if (
      MIRROR_BUSCA_MODO !== 'tudo' &&
      isFinite(maisAntigaDaPagina) &&
      maisAntigaDaPagina > 0 &&
      maisAntigaDaPagina < cutoffSec
    ) {
      paginasVaziasOuAntigas++
      stopReason = 'cruzou_janela_6h_pg=' + pg
      console.log('[mirror] step pagina_mais_antiga_que_janela pg=' + pg + ' parando')
      break
    }
  }

  // ---- FLUSH: atualiza/cria conversas tocadas ----
  for (var jidC in convAgg) {
    if (Date.now() - cronStartMs > 115 * 1000) break
    var agC = convAgg[jidC]
    var convRec = null
    try {
      convRec = $app.findFirstRecordByFilter(
        'conversations',
        'remote_jid = {:jid} && instance_name = {:inst}',
        { jid: jidC, inst: targetName },
      )
    } catch (_) {
      convRec = null
    }
    try {
      if (!convRec && convCol) {
        convRec = new Record(convCol)
        convRec.set('user_id', instUserId)
        if (accountId) convRec.set('account_id', accountId)
        convRec.set('instance_name', targetName)
        convRec.set('remote_jid', jidC)
        convRec.set('is_group', false)
        convRec.set('type', 'individual')
        convRec.set('unread_count', 0)
        console.log('[mirror] conversa_criada jid=' + jidC)
      }
      if (!convRec) continue
      var curLast = convRec.getInt('last_message_timestamp') || 0
      if (agC.newestTs > curLast) {
        convRec.set('last_message_timestamp', agC.newestTs)
        if (agC.preview) convRec.set('last_message', agC.preview)
        if (!agC.fromMe) {
          convRec.set('unread_count', (convRec.getInt('unread_count') || 0) + 1)
        }
        // contact_name: só preenche se vazio/inválido e o pushName for válido
        if (agC.pushName) {
          var curName = (convRec.getString('contact_name') || '').trim()
          if (!curName) convRec.set('contact_name', agC.pushName)
        }
        $app.saveNoValidate(convRec)
      }
    } catch (cuErr) {
      diagErrors.push('conv_update ' + jidC + ': ' + String(cuErr))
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
    janela_horas: JANELA_HORAS,
    evolution: {
      newest_ts_iso: evoNewestTs > 0 ? new Date(evoNewestTs * 1000).toISOString() : null,
      newest_jid: evoNewestJid,
      msgs_na_janela: receivedTotal,
      paginas: paginasUsadas,
      paginas_vazias_ou_antigas: paginasVaziasOuAntigas,
    },
    crm: {
      newest_ts_iso: dbNewestTs > 0 ? new Date(dbNewestTs * 1000).toISOString() : null,
      newest_message_id: dbNewestMsgId,
    },
    recovery: {
      inserted: insertedTotal,
      received: receivedTotal,
      msgs_lidas: receivedTotal,
      gravadas_novas: insertedTotal,
      skipped: skippedTotal,
      discarded: discardedTotal,
      convs: convsCount,
      http_calls: httpCalls,
      stop_reason: stopReason,
    },
    webhook_heartbeat_secs: webhookHeartbeatSecs,
    webhook_fixed_this_cycle: webhookFixed,
    errors: diagErrors.slice(0, 10),
    duration_ms: durationMs,
  }

  console.log(
    '[mirror] done dur_ms=' +
      durationMs +
      ' paginas=' +
      paginasUsadas +
      ' http_calls=' +
      httpCalls +
      ' recebidas=' +
      receivedTotal +
      ' gravadas=' +
      insertedTotal +
      ' skipped=' +
      skippedTotal +
      ' descartadas=' +
      discardedTotal +
      ' conversas=' +
      convsCount +
      ' lag_secs=' +
      lagSecs +
      ' heartbeat_secs=' +
      webhookHeartbeatSecs +
      ' stop=' +
      stopReason +
      ' erros=' +
      diagErrors.length,
  )
  try {
    saveMirrorDiagnostics(diag)
  } catch (ssErr) {
    console.log('[mirror] diag_save_error ' + String(ssErr))
  }
})

// Rota one-shot (bootstrap desta rodada): roda UM ciclo do mirror AGORA.
// JSVM: não dá para chamar a função top-level daqui — mas o cron 'mirror_conciliacao'
// pode ser observado via sync_state; então, para disparar o ciclo AGORA, gravamos
// a flag 'mirror_run_now' e o próprio cron roda fora do horário (flag consumida
// no callback dele — que é inline e tem acesso a tudo).
routerAdd('POST', '/backend/v1/ops/mirror-run-once', (e) => {
  var token = e.request.header.get('X-CRM-Token') || ''
  var diagToken = ($secrets.get('OPS_DIAG_TOKEN') || '').trim()
  var authorized = Boolean(e.auth) || (diagToken !== '' && token === diagToken)
  if (!authorized) return e.json(401, { success: false, error: 'unauthorized' })
  try {
    var ssCol = $app.findCollectionByNameOrId('sync_state')
    var rec = null
    try {
      rec = $app.findFirstRecordByFilter('sync_state', "key = 'mirror_run_now'")
    } catch (_) {}
    if (!rec) {
      rec = new Record(ssCol)
      rec.set('key', 'mirror_run_now')
    }
    rec.set('details', JSON.stringify({ requested_at: new Date().toISOString() }))
    if (rec.id) $app.saveNoValidate(rec)
    else $app.save(rec)
    return e.json(200, { success: true, ciclo: 'agendado_proximo_tick' })
  } catch (mErr) {
    return e.json(500, { success: false, error: 'run_once: ' + String(mErr) })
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
          hist[h].instance = diagJson.instance
          out.history.push(hist[h])
        }
      } catch (pErr) {
        out.errors.push('diag_parse: ' + String(pErr))
      }
    }
  } catch (qErr) {
    out.errors.push('diag_query: ' + String(qErr))
  }
  return e.json(200, out)
})
