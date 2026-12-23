// DIAGNÓSTICO TEMPORÁRIO — compara Evolution vs banco, SEM conteúdo.
// Roda a cada minuto; será REMOVIDO da árvore após coletar as provas.
// Loga: connectionState, status da instância, contagens de 23/12 dos dois
// lados e as 5 mais recentes de cada lado (ts, from_me, tipo, FORMATO do jid).
cronAdd('zz_oneshot_diag', '* * * * *', () => {
  var FLAG_KEY = 'diag_run_2312_v1'
  var flag = null
  try {
    flag = $app.findFirstRecordByFilter('sync_state', "key = '" + FLAG_KEY + "'")
  } catch (_) {}
  if (flag) return

  var instanceName = 'instance_1794858668780'
  // 23/12/2026 00:00 America/Sao_Paulo = 2026-12-23T03:00:00Z = 1797994800
  var HOJE_SP_SEC = 1797994800
  // Mensagem de teste ~22:07Z = 1798066020; janela 21:30Z–22:45Z
  var TESTE_LO = 1798063800
  var TESTE_HI = 1798068300

  var out = { ts: new Date().toISOString() }

  // ---- 0) estado da instância no banco ----
  try {
    var inst = $app.findFirstRecordByFilter('whatsapp_instances', 'instance_name = {:n}', {
      n: instanceName,
    })
    if (inst) {
      out.instancia = {
        status: inst.getString('status'),
        last_webhook_event_at: inst.getString('last_webhook_event_at'),
        updated: inst.getString('updated'),
      }
    } else {
      out.instancia = 'nao_encontrada'
    }
  } catch (e0) {
    out.instancia_erro = String(e0)
  }

  var apiUrl = ($secrets.get('EVOLUTION_API_URL') || '').trim()
  apiUrl = apiUrl.endsWith('/') ? apiUrl.slice(0, -1) : apiUrl
  var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
  if (!apiUrl || !apiKey) {
    out.erro = 'evolution_config_missing'
    console.log('[diag2312] ' + JSON.stringify(out))
    return
  }

  // ---- 1) connectionState (LEITURA; nunca reinicia nem gera QR) ----
  try {
    var cs = $http.send({
      url: apiUrl + '/instance/connectionState/' + instanceName,
      method: 'GET',
      headers: { apikey: apiKey },
      timeout: 15,
    })
    out.connectionState = { http: cs.statusCode, body: String(cs.body || '').substring(0, 200) }
  } catch (e1) {
    out.connectionState = 'erro: ' + String(e1)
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

  // ---- 2) Evolution: 4 primeiras páginas de findMessages (mais novas primeiro) ----
  var evoHoje = 0
  var evoTeste = 0
  var evoTop = []
  for (var pg = 1; pg <= 4; pg++) {
    try {
      var res = $http.send({
        url: apiUrl + '/chat/findMessages/' + instanceName,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: apiKey },
        body: JSON.stringify({ where: {}, limit: 100, page: pg }),
        timeout: 20,
      })
      var all = []
      if (Array.isArray(res.json)) all = res.json
      else if (res.json && Array.isArray(res.json.records)) all = res.json.records
      else if (res.json && res.json.messages && Array.isArray(res.json.messages.records))
        all = res.json.messages.records
      else if (res.json && Array.isArray(res.json.messages)) all = res.json.messages
      if (pg === 1) out.evo_http = res.statusCode
      if (all.length === 0) break
      var maisAntiga = Infinity
      for (var i = 0; i < all.length; i++) {
        var m = all[i] || {}
        var ts = tsOf(m.messageTimestamp)
        if (ts > 0 && ts < maisAntiga) maisAntiga = ts
        if (ts >= HOJE_SP_SEC) {
          evoHoje++
          if (ts >= TESTE_LO && ts <= TESTE_HI) evoTeste++
        }
        if (evoTop.length < 5) {
          evoTop.push({
            ts_iso: ts > 0 ? new Date(ts * 1000).toISOString() : null,
            from_me: !!(m.key && m.key.fromMe),
            tipo: typeOf(m),
            jid_fmt: fmtJid((m.key && m.key.remoteJid) || ''),
            alt_fmt: m.key && m.key.remoteJidAlt ? fmtJid(m.key.remoteJidAlt) : '',
          })
        }
      }
      out.evo_pagina_mais_antiga_iso =
        isFinite(maisAntiga) && maisAntiga > 0 ? new Date(maisAntiga * 1000).toISOString() : null
      if (maisAntiga < HOJE_SP_SEC) break // já passou da meia-noite de 23/12
    } catch (e2) {
      out.evo_erro = String(e2)
      break
    }
  }
  out.evo_msgs_hoje_23 = evoHoje
  out.evo_msgs_janela_teste = evoTeste
  out.evo_top5 = evoTop

  // ---- 3) Banco: contagem de 23/12 + top 5 + busca da msg de teste ----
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
    for (var d = 0; d < dbHoje.length; d++) {
      var t = dbHoje[d].getInt('timestamp') || 0
      if (t >= TESTE_LO && t <= TESTE_HI) dbTeste++
      if (dbTop.length < 5) {
        dbTop.push({
          ts_iso: t > 0 ? new Date(t * 1000).toISOString() : null,
          created: dbHoje[d].getString('created'),
          from_me: dbHoje[d].getBool('from_me'),
          tipo: dbHoje[d].getString('message_type'),
          jid_fmt: fmtJid(dbHoje[d].getString('remote_jid')),
        })
      }
    }
    out.db_msgs_janela_teste = dbTeste
    out.db_total_msg_teste_janela = dbTeste
    out.db_top5 = dbTop
  } catch (e3) {
    out.db_erro = String(e3)
  }

  console.log('[diag2312] ' + JSON.stringify(out))

  // grava flag — roda UMA vez
  try {
    var ssCol = $app.findCollectionByNameOrId('sync_state')
    var flagRec = new Record(ssCol)
    flagRec.set('key', FLAG_KEY)
    flagRec.set('details', JSON.stringify(out))
    $app.saveNoValidate(flagRec)
  } catch (e4) {
    console.log('[diag2312] flag_erro ' + String(e4))
  }
})
