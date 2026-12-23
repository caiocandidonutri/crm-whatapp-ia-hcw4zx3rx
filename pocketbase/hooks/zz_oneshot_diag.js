// DIAGNÓSTICO TEMPORÁRIO (2ª versão) — compara Evolution vs banco, SEM conteúdo.
// Roda a cada minuto; remove-se da árvore após coletar as provas.
// Loga: contagens de 23/12 dos dois lados, 5 mais recentes de cada lado
// (ts, from_me, tipo, FORMATO do jid, remoteJidAlt) e lista de conversas ativas
// nas últimas 4h com contagem de recebidas após 20:59 UTC de 23/12.
cronAdd('zz_oneshot_diag', '* * * * *', () => {
  var FLAG_KEY = 'diag_run_2312_v2'
  var flag = null
  try {
    flag = $app.findFirstRecordByFilter('sync_state', "key = '" + FLAG_KEY + "'")
  } catch (_) {}
  if (flag) return

  var instanceName = 'instance_1794858668780'
  // 23/12/2026 00:00 America/Sao_Paulo = 2026-12-23T03:00:00Z = 1797994800
  var HOJE_SP_SEC = 1797994800
  // 20:59 UTC = fim da última recebida gravada
  var CUTOFF_2059 = 1798063740
  var nowSecs = Math.floor(Date.now() / 1000)
  var JANELA_4H = nowSecs - 4 * 3600

  var out = {
    ts: new Date().toISOString(),
    evo_now_iso: new Date().toISOString(),
    _startMs: Date.now(),
  }

  var apiUrl = ($secrets.get('EVOLUTION_API_URL') || '').trim()
  apiUrl = apiUrl.endsWith('/') ? apiUrl.slice(0, -1) : apiUrl
  var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
  if (!apiUrl || !apiKey) {
    out.erro = 'evolution_config_missing'
    console.log('[diag2312v2] ' + JSON.stringify(out))
    return
  }

  function tsOf(v) {
    var n = 0
    if (typeof v === 'number') n = v
    else if (typeof v === 'string') n = parseInt(v, 10) || 0
    else if (v && typeof v === 'object' && typeof v.low === 'number')
      n = (v.high || 0) * 4294967296 + (v.low >>> 0)
    if (n > 1e12) n = Math.floor(n / 1000)
    return n
  }
  function fmtJid(j) {
    if (!j) return 'vazio'
    if (j === 'status@broadcast') return 'status@broadcast'
    if (j.indexOf('@g.us') >= 0) return '@g.us'
    if (j.indexOf('@lid') >= 0) return '@lid'
    if (j.indexOf('@s.whatsapp.net') >= 0) return '@s.whatsapp.net'
    return 'outro'
  }
  function typeOf(msg) {
    var keys = Object.keys(msg.message || {})
    for (var i = 0; i < keys.length; i++) {
      if (keys[i] !== 'messageContextInfo' && keys[i] !== 'base64') return keys[i]
    }
    return keys.length ? keys[0] : 'vazio'
  }

  // ---- 1) findChats: conversas com atividade recente ----
  var chatsAtivos = [] // [{ jid, formato, evoNewestTs }]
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
    out.findchats_http = fc.statusCode
    out.findchats_total = chatsArr.length
    for (var ci = 0; ci < chatsArr.length; ci++) {
      var c = chatsArr[ci] || {}
      var cj = c.id || c.remoteJid || ''
      var ct = tsOf(c.lastMessageTimestamp || c.updatedAt || c.timestamp || 0)
      if (!cj || cj === 'status@broadcast') continue
      if (cj.indexOf('@g.us') >= 0) continue
      if (cj.indexOf('@newsletter') >= 0) continue
      if (ct >= JANELA_4H) {
        chatsAtivos.push({ jid: cj, formato: fmtJid(cj), evoNewestTs: ct })
      }
    }
    out.chats_ativos_4h = chatsAtivos.length
  } catch (fcErr) {
    out.findchats_erro = String(fcErr)
  }

  // ---- 2) Para cada chat ativo: findMessages por JID, conta recebidas > 20:59 ----
  var lista = []
  var evoHoje = 0
  var evoTeste = 0
  var evoTop = []
  var evoRecebidasApos2059 = 0
  for (var ji = 0; ji < chatsAtivos.length; ji++) {
    if (Date.now() - out._startMs > 90 * 1000) break
    var chatJid = chatsAtivos[ji].jid
    var recebidas = 0
    var env = 0
    var latest = null
    try {
      var res = $http.send({
        url: apiUrl + '/chat/findMessages/' + instanceName,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: apiKey },
        body: JSON.stringify({
          where: { key: { remoteJid: chatJid } },
          limit: 50,
          page: 1,
        }),
        timeout: 15,
      })
      var all = []
      if (Array.isArray(res.json)) all = res.json
      else if (res.json && Array.isArray(res.json.records)) all = res.json.records
      else if (res.json && res.json.messages && Array.isArray(res.json.messages.records))
        all = res.json.messages.records
      else if (res.json && Array.isArray(res.json.messages)) all = res.json.messages
      for (var i = 0; i < all.length; i++) {
        var m = all[i] || {}
        var ts = tsOf(m.messageTimestamp)
        var fm = !!(m.key && m.key.fromMe)
        if (ts >= HOJE_SP_SEC) {
          evoHoje++
          if (ts >= 1798063800 && ts <= 1798068300) evoTeste++
        }
        if (!fm && ts > CUTOFF_2059) evoRecebidasApos2059++
        if (!fm && ts > CUTOFF_2059) recebidas++
        if (fm && ts > CUTOFF_2059) env++
        if (!latest || ts > latest.ts) {
          latest = {
            ts_iso: ts > 0 ? new Date(ts * 1000).toISOString() : null,
            from_me: fm,
            tipo: typeOf(m),
            jid_fmt: fmtJid((m.key && m.key.remoteJid) || ''),
            alt_fmt: m.key && m.key.remoteJidAlt ? fmtJid(m.key.remoteJidAlt) : '',
          }
        }
        if (evoTop.length < 5 && ts >= HOJE_SP_SEC) {
          evoTop.push({
            ts_iso: ts > 0 ? new Date(ts * 1000).toISOString() : null,
            from_me: fm,
            tipo: typeOf(m),
            jid_fmt: fmtJid((m.key && m.key.remoteJid) || ''),
            alt_fmt: m.key && m.key.remoteJidAlt ? fmtJid(m.key.remoteJidAlt) : '',
          })
        }
      }
    } catch (e2) {
      latest = { erro: String(e2) }
    }
    if (recebidas > 0 || env > 0) {
      lista.push({
        jid_fmt: chatsAtivos[ji].formato,
        recebidas_apos_2059: recebidas,
        enviadas_apos_2059: env,
        latest: latest,
      })
    }
  }
  out.evo_msgs_hoje_23 = evoHoje
  out.evo_msgs_janela_teste_2207 = evoTeste
  out.evo_recebidas_apos_2059 = evoRecebidasApos2059
  out.evo_conversas_com_atividade_apos_2059 = lista.length
  out.evo_conversas_detalhe = lista
  out.evo_top5 = evoTop

  // ---- 3) Banco: contagem de 23/12 + top 5 + janela da msg de teste ----
  try {
    var dbHoje = $app.findRecordsByFilter(
      'whatsapp_messages',
      'instance_name = {:n} && timestamp >= {:t}',
      '-timestamp',
      2000,
      0,
      { n: instanceName, t: HOJE_SP_SEC },
    )
    out.db_msgs_hoje_23 = dbHoje.length
    var dbTop = []
    var dbTeste = 0
    var dbRecebidasApos2059 = 0
    for (var d = 0; d < dbHoje.length; d++) {
      var t = dbHoje[d].getInt('timestamp') || 0
      var dbfm = dbHoje[d].getBool('from_me')
      if (t >= 1798063800 && t <= 1798068300) dbTeste++
      if (!dbfm && t > CUTOFF_2059) dbRecebidasApos2059++
      if (dbTop.length < 5) {
        dbTop.push({
          ts_iso: t > 0 ? new Date(t * 1000).toISOString() : null,
          created: dbHoje[d].getString('created'),
          from_me: dbfm,
          tipo: dbHoje[d].getString('message_type'),
          jid_fmt: fmtJid(dbHoje[d].getString('remote_jid')),
        })
      }
    }
    out.db_msgs_janela_teste_2207 = dbTeste
    out.db_recebidas_apos_2059 = dbRecebidasApos2059
    out.db_top5 = dbTop
  } catch (e3) {
    out.db_erro = String(e3)
  }

  console.log('[diag2312v2] ' + JSON.stringify(out))

  // grava flag — roda UMA vez
  try {
    var ssCol = $app.findCollectionByNameOrId('sync_state')
    var flagRec = new Record(ssCol)
    flagRec.set('key', FLAG_KEY)
    flagRec.set('details', JSON.stringify(out))
    $app.saveNoValidate(flagRec)
  } catch (e4) {
    console.log('[diag2312v2] flag_erro ' + String(e4))
  }
})
