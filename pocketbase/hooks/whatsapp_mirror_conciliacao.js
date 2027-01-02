// CONCILIAÇÃO DE ATRASO DE MENSAGENS (EVOLUTION → CRM)
// Somente LEITURA da Evolution + INSERT dedup por message_id no CRM. NUNCA
// envia mensagem, NUNCA apaga, NUNCA desloga a instância (a conexão fica 24h
// ligada — decisão permanente do Dr. Caio). ISENTO do kill-switch global e roda
// também no Night Shield: leitura pura, zero envio — o kill-switch existe para
// impedir ENVIO ao paciente.
//
// COMO BUSCA (v0.0.430): POR CONVERSA via POST /chat/findMessages/{instance}
// com body {"where":{"key":{"remoteJid":"<jid>"}},"page":N,"offset":50}.
// Provas (24/12): /chat/getMessages e /messages/getMessages NÃO existem nesta
// instância (404). Fonte oficial Evolution 2.3.8 (whatsapp.baileys.service.ts):
// o service monta keyFilters com remoteJid OU remoteJidAlt e pagina com
// orderBy messageTimestamp DESC + skip(offset*(page-1)) — page:1/offset:50 =
// skip 0, MAIS RECENTES primeiro. Filtro de timestamp (where.timestamp) já foi
// provado 200-vazio nesta instância: NÃO usar — a janela de 6h é aplicada em
// JS com tsToUnix. A rota que responder fica memorizada em sync_state key
// 'mirror_rota_get' para os ciclos seguintes.
//
// Fontes de JIDs por ciclo (objetivo: alcançar JIDs NOVOS, inclusive @lid):
//   A) conversas do CRM mais recentes por last_message_timestamp, MESMO fora
//      da janela (enquanto o lado receber está morto o CRM defasa — a fila não
//      pode depender de last_message_timestamp >= cutoff);
//   B) cache do webhook: registros whatsapp_messages recentes (últimas 6h)
//      → remote_jid distintos (cobre conversas conhecidas por mensagem);
//   C) remoteJidAlt/senderPn vistos em mensagens @lid recentes (casamento
//      lid↔número) e JIDs de contatos CRM criados recentemente.
//   Para cada JID: POST findMessages {"where":{"key":{"remoteJid": jid}},
//   "page": N, "offset": 50}. Mensagens @lid novas descobertas DENTRO das
//   respostas entram na fila da mesma rodada.
//
// Paginação por conversa DE TRÁS PARA FRENTE (v0.0.445): nesta instância o
// findMessages IGNORA orderBy e a página 1 traz as 50 mais ANTIGAS — parar na
// página 1 deixava o mirror semiancego (gravadas=0, lag crescendo). A resposta
// oficial traz messages.pages (total de páginas); a ÚLTIMA página contém as
// mais RECENTES. Estratégia: descobrir o total de páginas na página 1
// (fallback: sondar páginas crescentes se a metadata não vier) e processar de
// pagesTotal → 1, parando quando a página inteira for mais antiga que o cutoff
// (páginas menores são ainda mais antigas) ou ao atingir MAX_PAGINAS_CONV
// páginas processadas por conversa a partir do fim. Dedupe pré-insert
// (message_id, instance_name, remote_jid) inalterado.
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
  var MAX_PAGINAS_CONV = 6
  var MAX_SONDAGEM_CONV = 12 // só no fallback (metadata pages ausente)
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
  // Sanitização CENTRAL de valores que entram em URL/path/header: trim + remove
  // aspas simples/duplas e contrabarras das PONTAS (idempotente). CAUSA RAIZ
  // 24/12: o segredo EVOLUTION_API_URL chegava com aspas literais nas pontas
  // (JSON stringificado/env com aspas) e a URL concatenada virava
  // '...easypanel.host"/chat/findMessages/"instance' → DNS no-such-host em
  // TODOS os POSTs findMessages. Todo valor que entra em URL passa por aqui.
  function limparValor(v) {
    var s = String(v == null ? '' : v)
    return s.replace(/^[\s'"\\]+/, '').replace(/[\s'"\\]+$/, '')
  }
  // CORREÇÃO 02/01/2027: o mirror olhava a instância antiga
  // (instance_1794858668780, pelo segredo ou pelo padrão) e não a que está em
  // uso, então há dias não recuperava nada. Agora segue a instância que o
  // reparo de sessão marca como 'connected' (a mesma que o CRM mostra). Só se
  // nenhuma estiver conectada cai no segredo e, por fim, na instância em uso.
  var targetName = ''
  var target = null
  try {
    target = $app.findFirstRecordByFilter('whatsapp_instances', 'status = "connected"')
    if (target) targetName = target.getString('instance_name')
  } catch (_) {
    target = null
  }
  if (!target) {
    targetName = limparValor($secrets.get('MIRROR_INSTANCE_NAME')) || 'instance_1798544933859'
    try {
      target = $app.findFirstRecordByFilter('whatsapp_instances', 'instance_name = {:name}', {
        name: targetName,
      })
    } catch (targetErr) {
      target = null
    }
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
  // CAUSA RAIZ 24/12: apiUrl com ASPAS LITERAIS embutidas (ex. '"https://...',
  // '...host"') vinham do segredo/env e a URL concatenada virava
  // host" → DNS "no such host" em TODOS os POSTs findMessages (o GET
  // webhook_find funcionava por montar a URL em outro ponto). Sanitização
  // CENTRAL: todo valor que entra em URL/key passa por limparValor(), que faz
  // trim e remove aspas simples/duplas e contrabarras das PONTAS (idempotente).
  function limparValor(v) {
    var s = String(v == null ? '' : v)
    // remove contrabarras soltas nas pontas (de JSON stringificado 2x)
    s = s.replace(/^[\\'" \t\r\n]+/, '').replace(/[\\'" \t\r\n]+$/, '')
    return s
  }
  var urlStr = limparValor($secrets.get('EVOLUTION_API_URL'))
  // Normaliza também aspas/contrabarras embutidas NO MEIO (coladas ao host,
  // ex. 'host"/chat' — sobram só as que vieram do env, removidas aqui).
  var apiUrl = urlStr
    .replace(/["'\\]/g, '')
    .trim()
    .replace(/\/+$/, '')
  var apiKey = limparValor($secrets.get('EVOLUTION_API_KEY')).replace(/["'\\]/g, '')
  // Nome da instância: idem (o nome entra na URL como path).
  targetName = limparValor(targetName)
  // Host para log (sem chave, sem path completo — uma vez por ciclo).
  var apiUrlHost = ''
  try {
    apiUrlHost = String(apiUrl)
      .replace(/^https?:\/\//i, '')
      .split('/')[0]
  } catch (_) {}
  console.log(
    '[mirror] step url_evolution_presente=' +
      (apiUrl && apiKey ? 'sim' : 'nao') +
      ' url_definida=' +
      (apiUrl ? 'sim' : 'nao') +
      ' key_definida=' +
      (apiKey ? 'sim' : 'nao') +
      ' host=' +
      apiUrlHost,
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
  var alvo = limparValor(
    $secrets.get('POCKETBASE_URL') ||
      $secrets.get('PB_WEBHOOK_URL') ||
      $secrets.get('PB_INSTANCE_URL') ||
      '',
  ).replace(/\/+$/, '')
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
    // O webhook da instância em uso é regravado só pelo reparo de sessão
    // (whatsapp_real_session_repair, formato oficial). O mirror apenas lê, para
    // os dois não brigarem gravando formatos diferentes.
    if (false && !(hostOk && enabledOk && upsertOk)) {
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

  // Diagnóstico da fila: primeiros JIDs com origem (sync_state 'mirror_diag_jids')
  try {
    var ssColJ = $app.findCollectionByNameOrId('sync_state')
    var jidsRec = null
    try {
      jidsRec = $app.findFirstRecordByFilter('sync_state', "key = 'mirror_diag_jids'")
    } catch (_) {}
    if (!jidsRec) {
      jidsRec = new Record(ssColJ)
      jidsRec.set('key', 'mirror_diag_jids')
    }
    jidsRec.set(
      'details',
      JSON.stringify({
        checked_at_iso: new Date(cronStartMs).toISOString(),
        total: jidsFila.length,
        primeiros: jidsFila.slice(0, 10),
      }),
    )
    $app.saveNoValidate(jidsRec)
  } catch (jdErr) {
    console.log('[mirror] diag_jids_error ' + String(jdErr))
  }

  // ---- Rota getMessages: tenta as variantes, memoriza a que funciona ----
  var rotaGet = ''
  try {
    var rotaRec = $app.findFirstRecordByFilter('sync_state', "key = 'mirror_rota_get'")
    // rota também entra na URL — mesma sanitização (aspas nunca devem sobrar)
    rotaGet = rotaRec ? limparValor(rotaRec.getString('details') || '') : ''
  } catch (_) {}
  var ROTAS_CANDIDATAS = ['/chat/findMessages/']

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

  // Total de páginas da ÚLTIMA resposta 200 (metadata messages.pages da
  // Evolution: {messages:{total,pages,currentPage,records}}). 0 = metadata
  // ausente — o chamador então sonda páginas para achar o fim.
  var ultimaPaginasTotal = 0
  function paginasDeResposta(resJson) {
    try {
      if (!resJson) return 0
      var m = resJson.messages || (resJson.data && resJson.data.messages) || null
      var p = 0
      if (m && typeof m.pages === 'number') p = m.pages
      else if (typeof resJson.pages === 'number') p = resJson.pages
      return p > 0 ? Math.floor(p) : 0
    } catch (_) {
      return 0
    }
  }

  // Fallback sem metadata: acha a última página COM conteúdo por sondagem em
  // dobro (2,4,8...) + bisseção entre a última cheia e a primeira vazia. Cap
  // rígido de chamadas HTTP (MAX_SONDAGEM_CONV) para não estourar o ciclo.
  function sondarUltimaPagina(jid) {
    var chamadas = 0
    var baixo = 1 // última página conhecida com conteúdo
    var alto = 0 // primeira página conhecida vazia (0 = desconhecida)
    var passo = 2
    while (chamadas < MAX_SONDAGEM_CONV) {
      var p = alto === 0 ? passo : Math.floor((baixo + alto) / 2)
      var m = buscarPagina(jid, p)
      chamadas++
      if (m === null) break // rota falhou — usa o que já se sabe
      if (m.length > 0) {
        baixo = p
        if (alto === 0) {
          passo = passo * 2
          if (passo > 4096) break
        } else if (alto - baixo <= 1) break
      } else {
        alto = p
        if (p === 1) {
          baixo = 0 // nenhuma página tem conteúdo
          break
        }
        if (alto - baixo <= 1) break
      }
    }
    return baixo
  }

  // Uma página de mensagens DE UMA conversa via /chat/findMessages/{inst}.
  // Body oficial (fonte Evolution 2.3.8, keyFilters): where.key.remoteJid +
  // page (1-based) + offset (SKIP por página, default 50 — sempre explícito).
  // NÃO usar filtro de timestamp: nesta instância devolve 200-vazio — a janela
  // é aplicada em JS com tsToUnix. Memoriza a rota que responder 200 em
  // sync_state key 'mirror_rota_get'; se a memorizada falhar, esquece e volta
  // a provar as candidatas.
  function buscarPagina(jid, page) {
    var rotas = rotaGet ? [rotaGet] : ROTAS_CANDIDATAS
    for (var r = 0; r < rotas.length; r++) {
      var rota = rotas[r]
      var res = null
      try {
        res = $http.send({
          url: apiUrl + rota + encodeURIComponent(targetName),
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: apiKey },
          body: JSON.stringify({
            where: { key: { remoteJid: jid } },
            page: page,
            offset: COUNT_POR_PAGINA,
          }),
          timeout: 15,
        })
      } catch (hErr) {
        var hErrStr = String(hErr)
        diagErrors.push(rota + ' ' + jid + ': ' + hErrStr)
        console.log('[mirror] http_send_error rota=' + rota + ' jid=' + jid + ' err=' + hErrStr)
        continue
      }
      httpCalls++
      if (res.statusCode === 200 || res.statusCode === 201) {
        var msgs = extrairMensagens(res.json)
        ultimaPaginasTotal = paginasDeResposta(res.json)
        if (!rotaGet) {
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
            console.log('[mirror] rota_findMessages_memorizada=' + rota)
          } catch (_) {}
        }
        // http=XXXX de PROVA por conversa: loga rota, página e tamanho.
        console.log(
          '[mirror] findMessages http=' +
            res.statusCode +
            ' rota=' +
            rota +
            ' page=' +
            page +
            ' msgs=' +
            msgs.length +
            ' pages=' +
            ultimaPaginasTotal +
            ' jid=' +
            jid,
        )
        return msgs
      }
      // Falha nesta rota: loga a prova http=XXXX e tenta a próxima variante.
      console.log(
        '[mirror] findMessages http=' +
          res.statusCode +
          ' rota=' +
          rota +
          ' page=' +
          page +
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

    // Paginação DE TRÁS PARA FRENTE (v0.0.445): nesta instância o findMessages
    // IGNORA orderBy — página 1 traz as 50 mais ANTIGAS; páginas ALTAS trazem
    // as RECENTES. Passo 1: buscar página 1 só para ler a metadata (total de
    // páginas). Passo 2: processar de pagesTotal DESCENDO até 1, parando na
    // primeira página inteira mais antiga que o cutoff (tudo abaixo é ainda
    // mais antigo) ou no teto MAX_PAGINAS_CONV páginas por conversa. Sem
    // metadata (pages=0) e página 1 cheia: sondar a última página (dobro +
    // bisseção). A página 1 já buscada fica em cache (não é re-buscada).
    var cachePagina1 = buscarPagina(jidFila, 1)
    if (cachePagina1 === null) {
      // rota falhou — próxima conversa
      continue
    }
    var paginasTotal = ultimaPaginasTotal
    var paginaInicial = paginasTotal > 1 ? paginasTotal : 1
    if (paginasTotal === 0 && cachePagina1.length === COUNT_POR_PAGINA) {
      paginaInicial = sondarUltimaPagina(jidFila)
      if (paginaInicial <= 1) paginaInicial = 1
    }
    var pagina = paginaInicial
    var paginasProcessadas = 0
    var convTemMsgs = false
    while (pagina >= 1 && paginasProcessadas < MAX_PAGINAS_CONV) {
      var msgs = pagina === 1 && cachePagina1 ? cachePagina1 : buscarPagina(jidFila, pagina)
      if (msgs === null || msgs.length === 0) {
        if (
          pagina === paginaInicial &&
          paginaInicial > 1 &&
          cachePagina1 &&
          cachePagina1.length > 0
        ) {
          // metadata apontava página alta vazia/inconsistente — cai para a
          // página 1 (comportamento antigo) para não perder a conversa
          msgs = cachePagina1
          pagina = 1
        } else {
          // página vazia ou rota falhou — encerra a paginação deste JID
          break
        }
      }
      paginasProcessadas++
      if (!convTemMsgs) {
        convsBuscadas++
        convTemMsgs = true
      }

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
          console.log('[mirror] descarte motivo=dup_intra_ciclo msg=' + messageId)
          continue
        }
        seenMsgIds[messageId] = true
        // [dedupe] Verificação pré-insert por (message_id, instance_name, remote_jid).
        // CONVENÇÃO CORRETA (v0.0.438): findFirstRecordByFilter lança "sql: no rows
        // in result set" quando a mensagem NÃO existe — ou seja, é NOVA: gravar.
        // Descartar como duplicata SOMENTE quando a verificação ENCONTRAR registro
        // com a mesma chave tripla (o catch acima é o fluxo de NOVA mensagem, não
        // de erro — era o bug que descartou 100% das mensagens desde 24/12).
        try {
          $app.findFirstRecordByFilter(
            'whatsapp_messages',
            'message_id = {:mid} && instance_name = {:inst} && remote_jid = {:jid}',
            { mid: messageId, inst: targetName, jid: jid },
          )
          skippedTotal++
          console.log('[dedupe] message_id ' + messageId + ' já existe via mirror — pulado')
          continue
        } catch (dedupeErr) {
          if (String(dedupeErr).indexOf('no rows') < 0) {
            // erro real de consulta: loga e segue para gravação (o save valida)
            console.log(
              '[mirror] dedupe_erro_real segue_gravando msg=' +
                messageId +
                ' err=' +
                String(dedupeErr),
            )
          }
        }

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
          console.log(
            '[mirror] descarte motivo=tipo_protegido tipo=' + typeKey + ' msg=' + messageId,
          )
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
          // CAUSA RAIZ DO SURTO DE 29/12: mensagens que JÁ SAÍRAM eram gravadas
          // aqui como 'pending'. O worker da fila varria esses pendings e os
          // reenviava — por isso a mesma bolha voltava para o mesmo paciente.
          // Mensagem nossa recuperada do WhatsApp já está entregue: nasce 'sent'.
          newMsg.set('status', isMedia ? 'media_failed' : fromMe ? 'sent' : 'received')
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

      // Condições de parada da DESCIDA: página inteira mais antiga que o
      // cutoff (páginas menores são ainda mais antigas) ou teto de páginas.
      // NÃO parar em página curta: no fim invertido a página ALTA (a mais
      // recente) pode ser curta sem ser o fim — o limite natural é chegar à
      // página 1 (pagina-- -> 0 encerra o while).
      if (isFinite(maisAntigaDaConv) && maisAntigaDaConv > 0 && maisAntigaDaConv < cutoffSec) {
        break
      }
      pagina--
    } // while (pagina >= 1 && paginasProcessadas < MAX_PAGINAS_CONV)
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
