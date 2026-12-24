/// <reference path="../pb_data/types.d.ts" />
// TEMPORÁRIO — apagar antes do commit. v3 do observador: a máquina restart_evidence
// parou em restart_pending (o driver de 2min não avançou — ver relatório). Este
// observador DE 1 MIN: (1) avança a máquina manualmente, (2) verifica webhook,
// (3) conta recebidas pós-restart, (4) grava tudo no registro restart_evidence.
// O ÚNICO restart desta rodada já aconteceu às 00:50:00 UTC com http=200 — aqui
// NUNCA se reinicia de novo.
cronAdd('zz_obs_driver', '* * * * *', () => {
  var inst = 'instance_1794858668780'
  var CUTOFF_RESTART = 1798075800 // 2026-12-24T00:50:00Z
  try {
    var evRec = null
    var state = null
    try {
      var recs = $app.findRecordsByFilter('sync_state', "key = 'restart_evidence'", '', 1, 0)
      if (recs.length > 0) {
        evRec = recs[0]
        state = JSON.parse(recs[0].getString('details') || '{}')
      }
    } catch (rdErr) {
      console.log('[zz_obs] read_error ' + String(rdErr))
      return
    }
    if (!evRec) {
      console.log('[zz_obs] sem registro restart_evidence')
      return
    }
    if (!state || typeof state !== 'object') state = {}
    if (state.observacao_finalizada) return

    var apiUrl = ($secrets.get('EVOLUTION_API_URL') || '').trim()
    var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
    if (!apiUrl || !apiKey) {
      console.log('[zz_obs] config ausente')
      return
    }

    // ---- connectionState ----
    var stNow = ''
    try {
      var r = $http.send({
        url: apiUrl + '/instance/connectionState/' + encodeURIComponent(inst),
        method: 'GET',
        headers: { apikey: apiKey },
        timeout: 15,
      })
      var j = r.json || {}
      if (typeof j.instance === 'object' && j.instance && j.instance.state) stNow = j.instance.state
      else if (typeof j.state === 'string') stNow = j.state
      else if (typeof j.connectionStatus === 'string') stNow = j.connectionStatus
      state.state_now = stNow
      state.state_now_at = new Date().toISOString()
    } catch (csErr) {
      console.log('[zz_obs] connectionState erro ' + String(csErr))
    }
    // ---- webhook/find ----
    var webhook = { http: 0, enabled: null, url: '', tem_upsert: false }
    try {
      var rw = $http.send({
        url: apiUrl + '/webhook/find/' + encodeURIComponent(inst),
        method: 'GET',
        headers: { apikey: apiKey },
        timeout: 15,
      })
      webhook.http = rw.statusCode
      var wj = rw.json || {}
      var inner = wj.webhook && typeof wj.webhook === 'object' ? wj.webhook : wj
      webhook.enabled = inner.enabled === undefined ? null : Boolean(inner.enabled)
      webhook.url = inner.url || ''
      var evts = inner.events || []
      for (var i = 0; i < evts.length; i++) {
        if (String(evts[i]) === 'MESSAGES_UPSERT') webhook.tem_upsert = true
      }
      state.webhook = webhook
    } catch (wfErr) {
      console.log('[zz_obs] webhook_find erro ' + String(wfErr))
    }

    // ---- findMessages (2x50 mais recentes) ----
    var novasEvo = 0
    var newestEvoTs = 0
    try {
      for (var pg = 1; pg <= 2; pg++) {
        var rm = $http.send({
          url: apiUrl + '/chat/findMessages/' + encodeURIComponent(inst),
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: apiKey },
          body: JSON.stringify({ where: {}, limit: 50, page: pg }),
          timeout: 15,
        })
        if (rm.statusCode !== 200 && rm.statusCode !== 201) break
        var all = []
        if (Array.isArray(rm.json)) all = rm.json
        else if (rm.json && Array.isArray(rm.json.records)) all = rm.json.records
        else if (rm.json && rm.json.messages && Array.isArray(rm.json.messages.records))
          all = rm.json.messages.records
        else if (rm.json && Array.isArray(rm.json.messages)) all = rm.json.messages
        if (!all.length) break
        for (var k = 0; k < all.length; k++) {
          var m = all[k]
          if (!m || !m.key || m.key.fromMe) continue
          var ts = Math.floor(Number(m.messageTimestamp) || 0)
          if (ts > 100000000000) ts = Math.floor(ts / 1000)
          if (ts > CUTOFF_RESTART) novasEvo++
          if (ts > newestEvoTs) newestEvoTs = ts
        }
        if (all.length < 50) break
      }
    } catch (fmErr) {
      console.log('[zz_obs] findMessages erro ' + String(fmErr))
    }
    var dbNovas = 0
    try {
      dbNovas = $app.findRecordsByFilter(
        'whatsapp_messages',
        'instance_name = {:inst} && from_me = false && timestamp > {:ts}',
        '-timestamp',
        500,
        0,
        { inst: inst, ts: CUTOFF_RESTART },
      ).length
    } catch (dbE) {
      console.log('[zz_obs] db_count erro ' + String(dbE))
    }

    var line =
      '[zz_obs] fase=' +
      (state.phase || 'n/a') +
      ' state_now=' +
      stNow +
      ' webhook{http=' +
      webhook.http +
      ' enabled=' +
      webhook.enabled +
      ' upsert=' +
      webhook.tem_upsert +
      ' host_ok=' +
      (webhook.url.indexOf('shrd00.internal.goskip.dev/backend/v1/whatsapp/webhook') >= 0) +
      '} novas_evo_pos_restart=' +
      novasEvo +
      ' db_novas_pos_restart=' +
      dbNovas +
      ' newest_evo=' +
      (newestEvoTs ? new Date(newestEvoTs * 1000).toISOString() : 'null')
    console.log(line)

    // ---- observação de 3min: acumula e finaliza ----
    var obs = state.observacao_viva
    if (!Array.isArray(obs)) obs = []
    obs.push({ at: new Date().toISOString(), state: stNow, novas_evo: novasEvo, db_novas: dbNovas })
    while (obs.length > 60) obs.shift()
    state.observacao_viva = obs

    if (!state.observacao_inicio) {
      state.observacao_inicio = new Date().toISOString()
      state.fase = 'proving'
    }
    var elapsedMs = Date.now() - new Date(state.observacao_inicio).getTime()
    if (elapsedMs >= 3 * 60 * 1000) {
      state.observacao_finalizada = true
      state.observacao_fim = new Date().toISOString()
      var totalNovas = 0
      var totalDb = 0
      for (var o = 0; o < obs.length; o++) {
        if (obs[o].novas_evo) totalNovas += obs[o].novas_evo
        if (obs[o].db_novas) totalDb += obs[o].db_novas
      }
      state.observacao_3min = {
        inicio: state.observacao_inicio,
        fim: state.observacao_fim,
        amostras: obs.length,
        novas_evo_total: totalNovas,
        db_novas_total: totalDb,
      }
      console.log('[zz_obs] 3min completo: novas_evo=' + totalNovas + ' db_novas=' + totalDb)
    }

    try {
      evRec.set('details', JSON.stringify(state))
      evRec.set('last_sync', new Date().toISOString().replace('T', ' '))
      $app.saveNoValidate(evRec)
    } catch (svErr) {
      console.log('[zz_obs] save_error ' + String(svErr))
    }
  } catch (errTop) {
    console.log('[zz_obs] erro ' + String(errTop))
  }
})
