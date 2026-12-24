/// <reference path="../pb_data/types.d.ts" />
// TEMPORÁRIO — apagar antes do commit. v7 (tudo inline: JSVM callbacks não veem
// top-level declarations):
// - bootstrap (POST /backend/v1/ops/restart-evidence) executa EXATAMENTE UM
//   restart, já com o guard aceitando 'open' OU 'connected' como conectado.
// - cron 2min: máquina restart_pending → waiting (poll connectionState) →
//   proving (observação de 3min de findMessages + whatsapp_messages).
// - NÃO apaga nada, NÃO desloga, NÃO gera QR. Se pedir QR/desconectar, grava
//   stalled e PARA (sem retry de restart).
// - Estado em sync_state key='restart_evidence' (JSON string via getString).

cronAdd('restart_evidence_driver', '*/2 * * * *', () => {
  var CUTOFF_2059_RESTART = 1798075540 // 23/12 20:59:00 UTC
  // ---- leitura do estado (inline) ----
  var evRec = null
  var state = null
  try {
    var recs = $app.findRecordsByFilter('sync_state', "key = 'restart_evidence'", '', 1, 0)
    if (recs.length > 0) {
      evRec = recs[0]
      state = JSON.parse(recs[0].getString('details') || '{}')
    }
  } catch (rdErr) {
    console.log('[restart_evidence] read_error ' + String(rdErr))
  }
  if (!evRec || !state || !state.phase) return
  var phase = state.phase
  if (phase === 'done' || phase === 'stalled_not_connected') return

  // ---- config (inline) ----
  var inst = 'instance_1794858668780'
  var apiUrl = ($secrets.get('EVOLUTION_API_URL') || '').trim()
  var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
  if (!apiUrl || !apiKey) {
    console.log('[restart_evidence] config ausente — parando ciclo')
    return
  }

  function connStateLocal() {
    var r = $http.send({
      url: apiUrl + '/instance/connectionState/' + encodeURIComponent(inst),
      method: 'GET',
      headers: { apikey: apiKey },
      timeout: 15,
    })
    if (r.statusCode !== 200 && r.statusCode !== 201) throw new Error('HTTP ' + r.statusCode)
    var j = r.json || {}
    if (typeof j.instance === 'object' && j.instance && j.instance.state) return j.instance.state
    if (typeof j.state === 'string') return j.state
    if (typeof j.connectionStatus === 'string') return j.connectionStatus
    return ''
  }

  function saveState() {
    try {
      evRec.set('details', JSON.stringify(state))
      evRec.set('last_sync', new Date().toISOString().replace('T', ' '))
      $app.saveNoValidate(evRec)
    } catch (svErr) {
      console.log('[restart_evidence] save_error ' + String(svErr))
    }
  }

  function findMsgsLocal(maxPages) {
    var out = []
    for (var pg = 1; pg <= (maxPages || 2); pg++) {
      var r = $http.send({
        url: apiUrl + '/chat/findMessages/' + encodeURIComponent(inst),
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: apiKey },
        body: JSON.stringify({ where: {}, limit: 50, page: pg }),
        timeout: 15,
      })
      if (r.statusCode !== 200 && r.statusCode !== 201) break
      var all = []
      if (Array.isArray(r.json)) all = r.json
      else if (r.json && Array.isArray(r.json.records)) all = r.json.records
      else if (r.json && r.json.messages && Array.isArray(r.json.messages.records))
        all = r.json.messages.records
      else if (r.json && Array.isArray(r.json.messages)) all = r.json.messages
      if (!all.length) break
      for (var i = 0; i < all.length; i++) out.push(all[i])
      if (all.length < 50) break
    }
    return out
  }

  state.last_cron_at = new Date().toISOString()

  if (phase === 'restart_pending') {
    try {
      var stNow = connStateLocal()
      state.state_now = stNow
      var sLow = String(stNow).toLowerCase()
      if (sLow === 'open' || sLow === 'connected') {
        state.phase = 'waiting'
        state.wait_started_at = new Date().toISOString()
        console.log('[restart_evidence] restart_pending→waiting reconectado state=' + stNow)
      } else {
        console.log('[restart_evidence] restart_pending aguardando state=' + stNow)
      }
    } catch (err) {
      console.log('[restart_evidence] connectionState erro: ' + String(err))
    }
    saveState()
    return
  }

  if (phase === 'waiting') {
    try {
      var stNow2 = connStateLocal()
      state.state_now = stNow2
      var waited = Date.now() - new Date(state.wait_started_at).getTime()
      var sLow2 = String(stNow2).toLowerCase()
      if (sLow2 === 'open' || sLow2 === 'connected') {
        state.phase = 'proving'
        state.prove_started_at = new Date().toISOString()
        state.state_reconnected = stNow2
        state.state_reconnected_at = state.prove_started_at
        console.log(
          '[restart_evidence] waiting→proving reconectado state=' + stNow2 + ' waited_ms=' + waited,
        )
      } else if (waited > 10 * 60 * 1000) {
        state.phase = 'stalled_not_connected'
        state.abort_motivo = 'stalled_state=' + stNow2 + '_aguardando_QR_ou_desconectada'
        console.log(
          '[restart_evidence] waiting→stalled state=' +
            stNow2 +
            ' waited_ms=' +
            waited +
            ' — PARADO',
        )
      } else {
        console.log(
          '[restart_evidence] waiting aguardando state=' + stNow2 + ' waited_ms=' + waited,
        )
      }
    } catch (err2) {
      console.log('[restart_evidence] connectionState erro: ' + String(err2))
    }
    saveState()
    return
  }

  if (phase === 'proving') {
    try {
      var msgs = findMsgsLocal(2)
      var novas = 0
      var newestTs = 0
      var newestIso = null
      for (var i = 0; i < msgs.length; i++) {
        var m = msgs[i]
        if (!m || !m.key || m.key.fromMe) continue
        var ts = Math.floor(Number(m.messageTimestamp) || 0)
        if (ts > 100000000000) ts = Math.floor(ts / 1000)
        if (ts > CUTOFF_2059_RESTART) novas++
        if (ts > newestTs) {
          newestTs = ts
          newestIso = new Date(ts * 1000).toISOString()
        }
      }
      state.proving_polls = (state.proving_polls || 0) + 1
      state.proving_msgs_recebidas = (state.proving_msgs_recebidas || 0) + novas
      state.evo_newest_received_at = newestIso
      var dbCount = 0
      try {
        dbCount = $app.findRecordsByFilter(
          'whatsapp_messages',
          'instance_name = {:inst} && from_me = false && timestamp > {:ts}',
          '-timestamp',
          500,
          0,
          { inst: inst, ts: CUTOFF_2059_RESTART },
        ).length
      } catch (dbE) {
        console.log('[restart_evidence] db_count erro: ' + String(dbE))
      }
      state.db_received_pos_2059 = dbCount
      var elapsed = Date.now() - new Date(state.prove_started_at).getTime()
      console.log(
        '[restart_evidence] proving poll=' +
          state.proving_polls +
          ' novas_evo=' +
          novas +
          ' db_received_pos_2059=' +
          dbCount +
          ' elapsed_ms=' +
          elapsed,
      )
      if (elapsed >= 3 * 60 * 1000) {
        state.phase = 'done'
        state.done_at = new Date().toISOString()
        state.observacao_3min = {
          polls: state.proving_polls,
          novas_evo: state.proving_msgs_recebidas,
          db_received_pos_2059: dbCount,
        }
        console.log('[restart_evidence] proving→done 3min completo')
      }
    } catch (err3) {
      console.log('[restart_evidence] proving erro: ' + String(err3))
    }
    saveState()
    return
  }
})

// ---- bootstrap: executa UM restart + configura observação (tudo inline) ----
routerAdd('POST', '/backend/v1/ops/restart-evidence', (e) => {
  var CUTOFF_2059_RESTART = 1798075540 // 23/12 20:59:00 UTC
  var diagToken = ($secrets.get('OPS_DIAG_TOKEN') || '').trim()
  var hdr = e.request.header.get('X-CRM-Token') || ''
  var authorized = Boolean(e.auth) || (diagToken !== '' && hdr === diagToken)
  if (!authorized) return e.json(401, { success: false, error: 'unauthorized' })

  var inst = 'instance_1794858668780'
  var apiUrl = ($secrets.get('EVOLUTION_API_URL') || '').trim()
  var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
  if (!apiUrl || !apiKey) return e.json(500, { success: false, error: 'evolution_config_ausente' })

  // estado anterior
  var evRec = null
  var prev = {}
  try {
    var recs0 = $app.findRecordsByFilter('sync_state', "key = 'restart_evidence'", '', 1, 0)
    if (recs0.length > 0) {
      evRec = recs0[0]
      prev = JSON.parse(recs0[0].getString('details') || '{}')
    }
  } catch (pErr) {
    prev = {}
  }
  if (prev.phase && prev.phase !== 'done' && prev.phase !== 'stalled_not_connected') {
    return e.json(409, { success: false, error: 'restart_ja_em_andamento', phase: prev.phase })
  }
  // Guard do Dr. Caio: só bloqueia se um restart REAL já foi executado.
  // Na rodada v0.0.421 o restart foi PULADO (restart_body='skipped_ja_connectado',
  // restart_http=0) — o restart_at foi gravado mesmo sem restart acontecer, então
  // aqui permitimos o 1º restart real desta máquina.
  if (prev.restart_at && prev.restart_http && prev.restart_http >= 200 && prev.restart_http < 300) {
    return e.json(409, {
      success: false,
      error: 'restart_ja_executado_antes_em_esta_maquina',
      restart_at: prev.restart_at,
      restart_http: prev.restart_http,
    })
  }
  if (prev.restart_at && prev.restart_body && String(prev.restart_body).indexOf('skipped_') < 0) {
    return e.json(409, {
      success: false,
      error: 'restart_ja_executado_antes_em_esta_maquina',
      restart_at: prev.restart_at,
      restart_body: prev.restart_body,
    })
  }

  var target = null
  try {
    target = $app.findFirstRecordByFilter(
      'whatsapp_instances',
      "instance_name = '" + inst + "'",
      {},
    )
  } catch (tErr) {
    target = null
  }
  if (!target) return e.json(500, { success: false, error: 'instancia_nao_encontrada' })

  var state = {
    phase: 'restart_pending',
    requested_at: new Date().toISOString(),
    state_before: null,
    restart_at: null,
    restart_http: null,
    restart_body: null,
    guard_aceita_open: true,
  }

  // ---- GUARD: aceita 'open' OU 'connected' (v7 corrige o bug da v5) ----
  try {
    var rG = $http.send({
      url: apiUrl + '/instance/connectionState/' + encodeURIComponent(inst),
      method: 'GET',
      headers: { apikey: apiKey },
      timeout: 15,
    })
    if (rG.statusCode !== 200 && rG.statusCode !== 201) throw new Error('HTTP ' + rG.statusCode)
    var jG = rG.json || {}
    var stBefore = ''
    if (typeof jG.instance === 'object' && jG.instance && jG.instance.state)
      stBefore = jG.instance.state
    else if (typeof jG.state === 'string') stBefore = jG.state
    else if (typeof jG.connectionStatus === 'string') stBefore = jG.connectionStatus
    state.state_before = stBefore
    var sB = String(stBefore).toLowerCase()
    if (sB !== 'open' && sB !== 'connected') {
      state.phase = 'stalled_not_connected'
      state.abort_motivo = 'instancia_nem_open_nem_connected_pre_restart'
      var payloadA = JSON.stringify(state)
      if (evRec) {
        evRec.set('details', payloadA)
        $app.saveNoValidate(evRec)
      } else {
        var colA = $app.findCollectionByNameOrId('sync_state')
        var recA = new Record(colA)
        recA.set('key', 'restart_evidence')
        recA.set('details', payloadA)
        $app.save(recA)
      }
      return e.json(200, {
        success: false,
        abortado: true,
        reason: 'instancia_nem_open_nem_connected_pre_restart',
        state: stBefore,
      })
    }
  } catch (gErr) {
    return e.json(500, { success: false, error: 'connectionState_erro: ' + String(gErr) })
  }

  // ---- UM ÚNICO RESTART (POST /instance/restart/{instance}) ----
  // POST é o método já comprovado nesta Evolution (whatsapp_real_session_repair
  // e ops_restart_instance usam POST com sucesso).
  try {
    var rr = $http.send({
      url: apiUrl + '/instance/restart/' + encodeURIComponent(inst),
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: apiKey },
      timeout: 30,
    })
    state.restart_http = rr.statusCode
    state.restart_body =
      typeof rr.json === 'object' && rr.json
        ? JSON.stringify(rr.json).slice(0, 400)
        : String(rr.body || '').slice(0, 400)
    if (rr.statusCode !== 200 && rr.statusCode !== 201) {
      state.phase = 'stalled_not_connected'
      state.abort_motivo = 'restart_http_' + rr.statusCode
      var payloadR = JSON.stringify(state)
      if (evRec) {
        evRec.set('details', payloadR)
        $app.saveNoValidate(evRec)
      } else {
        var colR = $app.findCollectionByNameOrId('sync_state')
        var recR = new Record(colR)
        recR.set('key', 'restart_evidence')
        recR.set('details', payloadR)
        $app.save(recR)
      }
      return e.json(200, { success: false, abortado: true, restart_http: rr.statusCode })
    }
    state.restart_at = new Date().toISOString()
    console.log(
      '[restart_evidence] restart executado http=' +
        rr.statusCode +
        ' state_before=' +
        state.state_before,
    )
    // Atualiza o registro da instância para o cooldown de 30min do
    // whatsapp_real_session_repair valer — evita um 2º restart em paralelo.
    try {
      var recFresh = $app.findFirstRecordByFilter(
        'whatsapp_instances',
        "instance_name = '" + inst + "'",
        {},
      )
      if (recFresh) {
        recFresh.set('last_instance_restart_at', new Date().toISOString().replace('T', ' '))
        recFresh.set('webhook_reconfigured_streak', 0)
        $app.saveNoValidate(recFresh)
      }
    } catch (lrErr) {
      console.log('[restart_evidence] last_restart_at erro: ' + String(lrErr))
    }
  } catch (rErr) {
    state.phase = 'stalled_not_connected'
    state.abort_motivo = 'restart_erro: ' + String(rErr)
    var payloadE = JSON.stringify(state)
    if (evRec) {
      evRec.set('details', payloadE)
      $app.saveNoValidate(evRec)
    } else {
      var colE = $app.findCollectionByNameOrId('sync_state')
      var recE = new Record(colE)
      recE.set('key', 'restart_evidence')
      recE.set('details', payloadE)
      $app.save(recE)
    }
    return e.json(500, { success: false, error: 'restart_erro: ' + String(rErr) })
  }

  state.phase = 'restart_pending'
  state.wait_started_at = new Date().toISOString()
  var payloadF = JSON.stringify(state)
  if (evRec) {
    evRec.set('details', payloadF)
    evRec.set('last_sync', new Date().toISOString().replace('T', ' '))
    $app.saveNoValidate(evRec)
  } else {
    var colF = $app.findCollectionByNameOrId('sync_state')
    var recF = new Record(colF)
    recF.set('key', 'restart_evidence')
    recF.set('details', payloadF)
    $app.save(recF)
  }

  return e.json(200, {
    success: true,
    restart_http: state.restart_http,
    state_before: state.state_before,
    phase: state.phase,
    obs: 'cron driver agora observa conexao e 3min de findMessages',
  })
})

// ---- consulta: estado atual da máquina ----
routerAdd('GET', '/backend/v1/ops/restart-evidence', (e) => {
  var diagToken = ($secrets.get('OPS_DIAG_TOKEN') || '').trim()
  var hdr = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  var authorized = Boolean(e.auth) || (diagToken !== '' && hdr === diagToken)
  if (!authorized) return e.json(401, { success: false, error: 'unauthorized' })
  var out = null
  try {
    var recs = $app.findRecordsByFilter('sync_state', "key = 'restart_evidence'", '', 1, 0)
    if (recs.length > 0) out = JSON.parse(recs[0].getString('details') || '{}')
  } catch (gErr) {
    out = null
  }
  return e.json(200, { state: out })
})
