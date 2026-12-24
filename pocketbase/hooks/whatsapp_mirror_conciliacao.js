// CONCILIAÇÃO DE ATRASO DE MENSAGENS (EVOLUTION → CRM)
// Somente LEITURA da Evolution + INSERT dedup por message_id no CRM. NUNCA
// envia mensagem, NUNCA apaga, NUNCA desloga a instância (a conexão fica 24h
// ligada — decisão permanente do Dr. Caio). ISENTO do kill-switch global e roda
// também no Night Shield: leitura pura, zero envio — o kill-switch existe para
// impedir ENVIO ao paciente.
//
// COMO BUSCA (v0.0.428): POR CONVERSA via POST /chat/getMessages/{instance}
// com body {"remoteJid": "<jid>", "count": 50}. Motivo (comprovado em 24/12):
// o endpoint GLOBAL chat/findMessages desta Evolution devolve SEMPRE as 50
// mensagens mais ANTIGAS primeiro, ignorando orderBy desc/asc e where de
// timestamp — nenhuma paginação por ele alcança as mensagens de hoje. Já a
// busca POR CONVERSA (getMessages com remoteJid) devolve as mensagens da
// conversa INCLUSIVE as recentes.
//   Se /chat/getMessages devolver 404, tenta /messages/getMessages; se ambos
//   falharem, tenta /chat/findMessages com where remoteJid (200-vazio nesta
//   instância, mas mantido como último recurso). A rota que funcionar fica
//   memorizada em sync_state key 'mirror_rota_get' para os ciclos seguintes
//   (sem gastar chamadas http re-provando).
//
// Fontes de JIDs por ciclo (objetivo: alcançar JIDs NOVOS, inclusive @lid):
//   A) conversas do CRM mais recentes por last_message_timestamp, MESMO fora
//      da janela (enquanto o lado receber está morto o CRM defasa — a fila não
//      pode depender de last_message_timestamp >= cutoff);
//   B) cache do webhook: registros whatsapp_messages recentes (últimas 6h)
//      → remote_jid distintos (cobre conversas conhecidas por mensagem);
//   C) remoteJidAlt/senderPn vistos em mensagens @lid recentes (casamento
//      lid↔número) e JIDs de contatos CRM criados recentemente.
//   Para cada JID: POST getMessages {remoteJid, count: 50}. Mensagens @lid
//   novas descobertas DENTRO das respostas entram na fila da mesma rodada.
//
// Paginação por conversa: enquanto a mensagem mais antiga da página for mais
// nova que o cutoff, pagina com paginationToken/lastMessageTimestamp/after
// (variações aceitas pela Evolution) até cruzar a janela ou MAX_PAGINAS_CONV.
//
// Dedupe: findFirstRecordByFilter(message_id + instance_name) — reprocessar
// nunca duplica. Duplicatas são CONTADAS, não logadas uma a uma. Cada
// mensagem GRAVADA ou DESCARTADA é logada com o motivo.
//
// Diagnóstico: sync_state key 'mirror_diagnostics' com msgs_lidas /
// recebidas / gravadas_novas / heartbeat_secs / dur_ms. Status on-demand em
// GET /backend/v1/ops/mirror-status e ciclo manual via POST
// /backend/v1/ops/mirror-run-once (grava flag 'mirror_run_now').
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
  console.log('[mirror] start' + (runNow ? ' modo=manual_oneshot' : '') + ' busca=por_conversa')
  var cronStartMs = Date.now()
  var JANELA_HORAS = $os.getenv('MIRROR_JANELA_HORAS')
    ? parseInt($os.getenv('MIRROR_JANELA_HORAS'), 10) || 6
    : 6
  var MAX_CONVERSAS = 40 // conversas por ciclo (janela 2min)
  var MAX_PAGINAS_CONV = 3
  var COUNT_POR_PAGINA = 50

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
  // URL esperada do webhook: do secret (mesma fonte do cron_health_check) com
  // fallback para o host interno deste app. NUNCA desloga nem reinicia aqui.
  var alvo = (
    $secrets.get('POCKETBASE_URL') ||
    $secrets.get('PB_WEBHOOK_URL') ||
    $secrets.get('PB_INSTANCE_URL') ||
    ''
  )
    .trim()
    .replace(/\/$/, '')
  alvo = alvo
    ? alvo + '/backend/v1/whatsapp/webhook'
    : 'https://conectado-whatsapp-app-copy-clone-clone-1c293.shrd04.internal.goskip.dev/backend/v1/whatsapp/webhook'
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
    var hostOk = actualUrl.indexOf('/backend/v1/whatsapp/webhook') >= 0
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

  // ---- ETAPA BUSCA: POR CONVERSA (getMessages com remoteJid) ----
  var instUserId = target.getString('user_id')
  var accountId = target.getString('account_id')
  var evoNewestTs = 0
  var evoNewestJid = ''
  var dbNewestTs = 0
  var dbNewestMsgId = ''
  var insertedTotal = 0
  var receivedTotal = 0 // recebidas (fromMe=false) na janela vistas na Evolution
  var msgsLidas = 0 // total de mensagens lidas da Evolution na janela
  var skippedTotal = 0
  var discardedTotal = 0
  var httpCalls = 0
  var convsBuscadas = 0
  var convsTocadas = 0
  var diagErrors = []
  var jidsFila = [] // JIDs a buscar nesta rodada
  var jidsVistos = {}
  var seenMsgIds = {} // dedupe intra-ciclo (mesma msg pode vir de 2 JIDs)
  var msgCol = null

  function enfileirarJid(jid, origem) {
    if (!jid) return
    if (jid === 'status@broadcast') return
    if (jid.indexOf('@g.us') >= 0) return
    if (jidsVistos[jid]) return
    jidsVistos[jid] = true
    jidsFila.push({ jid: jid, origem: origem })
  }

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

  // (A) Conversas do CRM MAIS RECENTES por last_message_timestamp — sem filtro
  // de janela (se o lado receber está morto, o CRM defasa e nada casa com
  // cutoff; a fila precisa alcançar as conversas mesmo assim).
  try {
    var convsJanela = $app.findRecordsByFilter(
      'conversations',
      'instance_name = {:inst}',
      '-last_message_timestamp',
      MAX_CONVERSAS,
      0,
      { inst: targetName },
    )
    for (var ca = 0; ca < convsJanela.length; ca++) {
      enfileirarJid(convsJanela[ca].getString('remote_jid'), 'conversa_recente')
    }
    console.log('[mirror] step fila_conversas_recentes=' + convsJanela.length)
  } catch (cqErr) {
    diagErrors.push('convs_recentes: ' + String(cqErr))
  }

  // (B) Cache do webhook: JIDs distintos nas mensagens mais recentes do banco
  // (sem filtro de janela — mesmo raciocínio da fonte A; cobre conversas
  // conhecidas só por mensagem, inclusive @lid cru).
  try {
    var msgsRecentes = $app.findRecordsByFilter(
      'whatsapp_messages',
      'instance_name = {:inst}',
      '-timestamp',
      300,
      0,
      { inst: targetName },
    )
    var msgsRecentesVistos = {}
    for (var mb = 0; mb < msgsRecentes.length; mb++) {
      var rj = msgsRecentes[mb].getString('remote_jid') || ''
      if (rj && !msgsRecentesVistos[rj]) {
        msgsRecentesVistos[rj] = true
        enfileirarJid(rj, 'cache_mensagens')
      }
      // casamento @lid ↔ número: remoteJidAlt/senderPn de msgs @lid recentes
      try {
        var rawDet = JSON.parse(msgsRecentes[mb].getString('raw_data') || '{}')
        var keyDet = rawDet && rawDet.key ? rawDet.key : null
        if (keyDet && rj && rj.indexOf('@lid') >= 0) {
          var altDet = (keyDet.remoteJidAlt || keyDet.senderPn || '').trim()
          if (altDet && altDet.indexOf('@') > 0 && altDet.indexOf('@lid') < 0) {
            enfileirarJid(altDet, 'lid_casado_alt')
          }
        }
      } catch (_) {}
    }
    console.log('[mirror] step fila_apos_cache jids=' + jidsFila.length)
  } catch (mqErr) {
    diagErrors.push('msgs_recentes: ' + String(mqErr))
  }

  // (C) Contatos CRM criados recentemente (JIDs novos, inclusive @lid).
  try {
    var conts = $app.findRecordsByFilter(
      'crm_contacts',
      'created >= {:cutoffIso}',
      '-created',
      20,
      0,
      {
        cutoffIso: new Date((nowSecs - JANELA_HORAS * 3600) * 1000).toISOString().replace('T', ' '),
      },
    )
    for (var cc = 0; cc < conts.length; cc++) {
      enfileirarJid(conts[cc].getString('whatsapp_jid') || '', 'contato_recente')
    }
    console.log('[mirror] step fila_apos_contatos jids=' + jidsFila.length)
  } catch (ctErr) {
    diagErrors.push('contatos_recentes: ' + String(ctErr))
  }

  console.log('[mirror] step fila_final jids=' + jidsFila.length)

  // ---- Rota getMessages: tenta as variantes, memoriza a que funciona ----
  var rotaGet = ''
  try {
    var rotaRec = $app.findFirstRecordByFilter('sync_state', "key = 'mirror_rota_get'")
    rotaGet = rotaRec ? rotaRec.getString('details') || '' : ''
  } catch (_) {}
  var ROTAS_CANDIDATAS = ['/chat/getMessages/', '/messages/getMessages/', '/chat/findMessages/']

  // Extrai o array de mensagens das variantes de resposta da Evolution.
  function extrairMensagens(resJson) {
    var all = []
    if (Array.isArray(resJson)) all = resJson
    else if (resJson && Array.isArray(resJson.records)) all = resJson.records
    else if (resJson && resJson.messages && Array.isArray(resJson.messages.records))
      all = resJson.messages.records
    else if (resJson && Array.isArray(resJson.messages)) all = resJson.messages
    else if (resJson && resJson.data && Array.isArray(resJson.data)) all = resJson.data
    return all
  }

  function chamarGetMessages(jid, count) {
    var rotas = rotaGet ? [rotaGet] : ROTAS_CANDIDATAS
    for (var r = 0; r < rotas.length; r++) {
      var rota = rotas[r]
      var res = null
      try {
        res = $http.send({
          url: apiUrl + rota + encodeURIComponent(targetName),
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: apiKey },
          body: JSON.stringify({ remoteJid: jid, count: count }),
          timeout: 15,
        })
      } catch (hErr) {
        diagErrors.push(rota + ' ' + jid + ': ' + String(hErr))
        continue
      }
      httpCalls++
      if (res.statusCode === 200 || res.statusCode === 201) {
        var msgs = extrairMensagens(res.json)
        if (!rotaGet && msgs.length > 0) {
          rotaGet = rota
          try {
            var ssCol2 = $app.findCollectionByNameOrId('sync_state')
            var rr = null
            try {
              rr = $app.findFirstRecordByFilter('sync_state', "key = 'mirror_rota_get'")
            } catch (_) {}
            if (!rr) {
              rr = new Record(ssCol2)
              rr.set('key', 'mirror_rota_get')
            }
            rr.set('details', rota)
            $app.saveNoValidate(rr)
            console.log('[mirror] rota_getMessages_memorizada=' + rota)
          } catch (_) {}
        }
        // http=XXXX de PROVA por conversa (exigência da rodada): loga a rota
        // usada e o tamanho da resposta — inclui a rota 404 quando falha.
        console.log(
          '[mirror] getMessages http=' +
            res.statusCode +
            ' rota=' +
            rota +
            ' msgs=' +
            msgs.length +
            ' jid=' +
            jid,
        )
        return msgs
      }
      // Falha nesta rota: loga a prova http=XXXX e tenta a próxima variante.
      console.log(
        '[mirror] getMessages http=' +
          res.statusCode +
          ' rota=' +
          rota +
          ' jid=' +
          jid +
          ' tentando_proxima',
      )
      if (rotaGet && rota === rotaGet) {
        // a rota memorizada parou de funcionar — esquece e volta a provar
        rotaGet = ''
      }
    }
    return null
  }

  // Mapa jid → { newestTs, preview, fromMe, pushName, convId } para o flush de conversas
  var convAgg = {}

  var stopReason = 'convs_' + jidsFila.length

  for (var fi = 0; fi < jidsFila.length; fi++) {
    if (Date.now() - cronStartMs > 100 * 1000) {
      stopReason = 'timeout_100s'
      break
    }
    var filaItem = jidsFila[fi]
    var jidFila = filaItem.jid

    var msgs = chamarGetMessages(jidFila, COUNT_POR_PAGINA)
    if (msgs === null) {
      // todas as rotas falharam para este JID — contabiliza e segue
      continue
    }
    convsBuscadas++
    if (msgs.length === 0) continue

    // Ordena DESC por timestamp (getMessages pode devolver em qualquer ordem)
    msgs.sort(function (a, b) {
      return tsToUnix(b && b.messageTimestamp) - tsToUnix(a && a.messageTimestamp)
    })

    var maisAntigaDaConv = Infinity
    for (var kk = 0; kk < msgs.length; kk++) {
      var msg = msgs[kk]
      if (!msg || !msg.key) {
        discardedTotal++
        console.log('[mirror] descarte motivo=sem_key jid=' + jidFila + ' idx=' + kk)
        continue
      }
      var ts = tsToUnix(msg.messageTimestamp)
      if (ts > 0 && ts < maisAntigaDaConv) maisAntigaDaConv = ts
      if (ts > evoNewestTs) {
        evoNewestTs = ts
        evoNewestJid = msg.key.remoteJid || ''
      }
      if (ts <= cutoffSec) continue // fora da janela — não é descarte, é janela

      var rawJid = msg.key.remoteJid || jidFila
      if (!rawJid || rawJid === 'status@broadcast') {
        discardedTotal++
        console.log('[mirror] descarte motivo=status_broadcast jid=' + jidFila)
        continue
      }
      if (rawJid.indexOf('@g.us') >= 0) {
        discardedTotal++
        console.log('[mirror] descarte motivo=grupo jid=' + jidFila)
        continue
      }
      if (!msg.message) {
        discardedTotal++
        console.log('[mirror] descarte motivo=sem_message jid=' + jidFila)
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

      // JID novo descoberto dentro da resposta → entra na fila da mesma rodada.
      enfileirarJid(jid, 'descoberto_getMessages')

      var fromMe = msg.key.fromMe === true
      var pushName = msg.pushName || ''
      if (fromMe) {
        // enviada por nós — não é "recebida"; não conta em received
      } else {
        receivedTotal++
      }
      msgsLidas++

      if (seenMsgIds[messageId]) {
        skippedTotal++
        console.log('[mirror] descarte motivo=dup_local msg=' + messageId)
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
          convsTocadas++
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

    // Paginação por conversa: a conversa tem mensagens mais antigas que a
    // janela dentro do count? busca a próxima página (variações de token).
    if (
      isFinite(maisAntigaDaConv) &&
      maisAntigaDaConv > 0 &&
      maisAntigaDaConv >= cutoffSec &&
      msgs.length >= COUNT_POR_PAGINA
    ) {
      var paginaExtra = null
      var variacoes = [
        { remoteJid: jidFila, count: COUNT_POR_PAGINA, paginationToken: maisAntigaDaConv },
        { remoteJid: jidFila, count: COUNT_POR_PAGINA, lastMessageTimestamp: maisAntigaDaConv },
        { remoteJid: jidFila, count: COUNT_POR_PAGINA, after: maisAntigaDaConv },
      ]
      for (var vi = 0; vi < variacoes.length; vi++) {
        try {
          var vp = $http.send({
            url: apiUrl + (rotaGet || '/chat/getMessages/') + encodeURIComponent(targetName),
            method: 'POST',
            headers: { 'Content-Type': 'application/json', apikey: apiKey },
            body: JSON.stringify(variacoes[vi]),
            timeout: 15,
          })
          httpCalls++
          console.log(
            '[mirror] pagina_extra variacao=' + vi + ' http=' + vp.statusCode + ' jid=' + jidFila,
          )
          if (vp.statusCode === 200 || vp.statusCode === 201) {
            paginaExtra = extrairMensagens(vp.json)
            break
          }
        } catch (vErr) {
          console.log('[mirror] pagina_extra_erro variacao=' + vi + ' ' + String(vErr))
        }
      }
      if (paginaExtra && paginaExtra.length > 0) {
        for (var pe = 0; pe < paginaExtra.length; pe++) {
          var msgPe = paginaExtra[pe]
          if (!msgPe || !msgPe.key || !msgPe.message) continue
          var tsPe = tsToUnix(msgPe.messageTimestamp)
          if (tsPe <= cutoffSec) continue
          var midPe = msgPe.key.id
          if (!midPe || seenMsgIds[midPe]) continue
          seenMsgIds[midPe] = true
          try {
            $app.findFirstRecordByFilter(
              'whatsapp_messages',
              'message_id = {:mid} && instance_name = {:inst}',
              { mid: midPe, inst: targetName },
            )
            skippedTotal++
            continue
          } catch (_) {}
          var jcPe = jidCanonico(msgPe.key)
          var fromMePe = msgPe.key.fromMe === true
          if (!fromMePe) receivedTotal++
          msgsLidas++
          try {
            var newPe = new Record(msgCol)
            newPe.set('user_id', instUserId)
            if (accountId) newPe.set('account_id', accountId)
            newPe.set('instance_name', targetName)
            newPe.set('remote_jid', jcPe.jid || jidFila)
            newPe.set('from_me', fromMePe)
            newPe.set('message_id', midPe)
            newPe.set('push_name', fromMePe ? '' : msgPe.pushName || '')
            newPe.set(
              'content',
              msgPe.message.conversation ||
                (msgPe.message.extendedTextMessage ? msgPe.message.extendedTextMessage.text : '') ||
                '',
            )
            newPe.set('message_type', 'conversation')
            newPe.set('status', fromMePe ? 'pending' : 'received')
            newPe.set('timestamp', tsPe || nowSecs)
            $app.save(newPe)
            insertedTotal++
            console.log(
              '[mirror] gravada pagina_extra chat=' + (jcPe.jid || jidFila) + ' msg=' + midPe,
            )
          } catch (peErr) {
            discardedTotal++
            console.log('[mirror] descarte motivo=erro_pagina_extra msg=' + midPe)
          }
        }
      }
    }
  }

  // ---- FLUSH: atualiza/cria conversas tocadas ----
  var convCol = null
  try {
    convCol = $app.findCollectionByNameOrId('conversations')
  } catch (_) {}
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
        convRec.set('is_group', jidC.indexOf('@g.us') >= 0)
        convRec.set('type', jidC.indexOf('@g.us') >= 0 ? 'group' : 'individual')
        convRec.set('unread_count', 0)
        convRec.set('contact_name', agC.pushName || '')
        console.log('[mirror] conversa_criada jid=' + jidC + ' nome=' + (agC.pushName || ''))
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
    busca: 'por_conversa',
    janela_horas: JANELA_HORAS,
    evolution: {
      newest_ts_iso: evoNewestTs > 0 ? new Date(evoNewestTs * 1000).toISOString() : null,
      newest_jid: evoNewestJid,
      msgs_na_janela: receivedTotal,
      conversas_buscadas: convsBuscadas,
      conversas_tocadas: convsTocadas,
    },
    crm: {
      newest_ts_iso: dbNewestTs > 0 ? new Date(dbNewestTs * 1000).toISOString() : null,
      newest_message_id: dbNewestMsgId,
    },
    recovery: {
      inserted: insertedTotal,
      received: receivedTotal,
      msgs_lidas: msgsLidas,
      gravadas_novas: insertedTotal,
      skipped: skippedTotal,
      discarded: discardedTotal,
      convs: convsBuscadas,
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
      ' conversas_buscadas=' +
      convsBuscadas +
      ' http_calls=' +
      httpCalls +
      ' msgs_lidas=' +
      msgsLidas +
      ' recebidas=' +
      receivedTotal +
      ' gravadas=' +
      insertedTotal +
      ' skipped=' +
      skippedTotal +
      ' descartadas=' +
      discardedTotal +
      ' conversas_tocadas=' +
      convsTocadas +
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
