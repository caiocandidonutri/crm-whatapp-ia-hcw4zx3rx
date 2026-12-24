/// <reference path="../pb_data/types.d.ts" />
// TEMPORÁRIO — apagar antes do commit (rodada 24/12 v0.0.424).
// Bootstrap + driver do reset ÚNICO autorizado pelo Dr. Caio:
// - POST /backend/v1/ops/restart-r2412 → UM restart (POST /instance/restart),
//   SEM logout, SEM QR, SEM apagar. Guard por RODADA: se um restart 2xx já foi
//   executado em key='restart_r2412', responde 409 e NÃO repete.
// - cron 1min: observa reconexão (connectionState, aceita 'open' OU
//   'connected') e depois confirma webhook (find, sem segredos). Se pedir QR ou
//   desconectar, grava stalled e PARA.
// - Disparo único via cron 'zz_fire_r2412' que faz um POST interno
//   (backend→backend) — o restart continua sendo um evento deliberado, não um
//   loop automático. Marca zz_fire_r2412_done no 1º disparo.
// JSVM: tudo inline nos callbacks; JSON via getString/set JSON.stringify.

cronAdd('zz_fire_r2412', '*/1 * * * *', () => {
  try {
    // trava do disparo: só UM POST em toda a rodada
    var done = null
    try {
      done = $app.findFirstRecordByFilter('sync_state', "key = 'zz_fire_r2412_done'", {})
    } catch (_) {}
    if (done) return

    var col = $app.findCollectionByNameOrId('sync_state')
    var rec0 = new Record(col)
    rec0.set('key', 'zz_fire_r2412_done')
    rec0.set('details', JSON.stringify({ at: new Date().toISOString() }))
    $app.save(rec0)

    // base do backend: PB_WEBHOOK_URL é a URL do webhook; deriva a base
    var WEBHOOK_PATH = '/backend/v1/whatsapp/webhook'
    var baseUrl = ''
    var candWeb = ($secrets.get('PB_WEBHOOK_URL') || '').trim()
    var candInst = ($secrets.get('PB_INSTANCE_URL') || '').trim()
    if (candWeb && candWeb.indexOf(WEBHOOK_PATH) >= 0) {
      baseUrl = candWeb.slice(0, candWeb.indexOf(WEBHOOK_PATH))
    } else if (candInst && candInst.indexOf('http') === 0) {
      baseUrl = candInst.replace(/\/+$/, '')
    }
    if (!baseUrl) {
      console.log('[r2412] base_url ausente — sem disparo')
      return
    }
    var token = ($secrets.get('OPS_DIAG_TOKEN') || '').trim()
    var r = $http.send({
      url: baseUrl + '/backend/v1/ops/restart-r2412',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CRM-Token': token },
      body: JSON.stringify({}),
      timeout: 60,
    })
    console.log(
      '[r2412] POST http=' +
        r.statusCode +
        ' body=' +
        JSON.stringify(r.json || {}).substring(0, 300),
    )
  } catch (err) {
    console.log('[r2412] fire_erro ' + String(err))
  }
})

cronAdd('zz_driver_r2412', '*/1 * * * *', () => {
  var st = null
  var rec = null
  try {
    rec = $app.findFirstRecordByFilter('sync_state', "key = 'restart_r2412'", {})
    if (rec) st = JSON.parse(rec.getString('details') || '{}')
  } catch (rdE) {
    console.log('[r2412] read_erro ' + String(rdE))
  }
  if (!rec || !st || !st.phase) return
  var phase = st.phase
  if (phase === 'done' || phase === 'stalled') return

  var inst = 'instance_1794858668780'
  var apiUrl = ($secrets.get('EVOLUTION_API_URL') || '').trim()
  var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
  if (!apiUrl || !apiKey) return

  function save() {
    try {
      rec.set('details', JSON.stringify(st))
      $app.saveNoValidate(rec)
    } catch (svE) {
      console.log('[r2412] save_erro ' + String(svE))
    }
  }

  try {
    var r = $http.send({
      url: apiUrl + '/instance/connectionState/' + encodeURIComponent(inst),
      method: 'GET',
      headers: { apikey: apiKey },
      timeout: 15,
    })
    var j = r.json || {}
    var state = ''
    if (j.instance && typeof j.instance === 'object' && j.instance.state) state = j.instance.state
    else if (typeof j.state === 'string') state = j.state
    else if (typeof j.connectionStatus === 'string') state = j.connectionStatus
    st.last_state = state
    st.last_poll_at = new Date().toISOString()

    var low = String(state).toLowerCase()
    if (low === 'open' || low === 'connected') {
      if (phase === 'restart_pending') {
        st.phase = 'verifying_webhook'
        st.reconnected_at = new Date().toISOString()
        console.log('[r2412] reconectado state=' + state)
      } else if (phase === 'verifying_webhook') {
        // confirma webhook: enabled, URL do backend interno, MESSAGES_UPSERT
        var wf = $http.send({
          url: apiUrl + '/webhook/find/' + encodeURIComponent(inst),
          method: 'GET',
          headers: { apikey: apiKey },
          timeout: 15,
        })
        var wj = wf.json || {}
        var inner = wj.webhook && typeof wj.webhook === 'object' ? wj.webhook : wj
        var url = inner.url || ''
        st.webhook_enabled = inner.enabled === true
        st.webhook_host_ok =
          url.indexOf('shrd04.internal.goskip.dev/backend/v1/whatsapp/webhook') >= 0
        st.webhook_upsert = (inner.events || []).indexOf('MESSAGES_UPSERT') >= 0
        st.webhook_http = wf.statusCode
        // NUNCA loga a URL com token/segredo — só o host
        var hostPart = url.replace(/^https?:\/\//, '').split('/')[0]
        console.log(
          '[r2412] webhook http=' +
            wf.statusCode +
            ' enabled=' +
            st.webhook_enabled +
            ' host_ok=' +
            st.webhook_host_ok +
            ' upsert=' +
            st.webhook_upsert +
            ' host=' +
            hostPart,
        )
        if (st.webhook_enabled && st.webhook_host_ok && st.webhook_upsert) {
          st.phase = 'done'
          st.done_at = new Date().toISOString()
          console.log('[r2412] done state=' + state + ' webhook ok')
        } else if (!st.webhook_polls) {
          st.webhook_polls = 1 // mirror corrige no próximo ciclo; segue observando
          console.log('[r2412] webhook ainda não ok — mirror vai corrigir')
        } else {
          st.phase = 'done'
          st.done_at = new Date().toISOString()
          console.log('[r2412] done (webhook aguardando correção do mirror)')
        }
      }
    } else {
      var waited = Date.now() - new Date(st.restart_at || st.started_at).getTime()
      if (waited > 10 * 60 * 1000) {
        st.phase = 'stalled'
        st.abort_motivo = 'nao_reconectou_state=' + state + ' — PARADO (sem QR, sem retry)'
        console.log('[r2412] stalled state=' + state + ' — PARADO')
      } else {
        console.log('[r2412] aguardando reconexao state=' + state + ' waited_ms=' + waited)
      }
    }
    save()
  } catch (e2) {
    console.log('[r2412] poll_erro ' + String(e2))
  }
})

routerAdd('POST', '/backend/v1/ops/restart-r2412', (e) => {
  var diagToken = ($secrets.get('OPS_DIAG_TOKEN') || '').trim()
  var hdr = e.request.header.get('X-CRM-Token') || ''
  var authorized = Boolean(e.auth) || (diagToken !== '' && hdr === diagToken)
  if (!authorized) return e.json(401, { success: false, error: 'unauthorized' })

  var inst = 'instance_1794858668780'
  var apiUrl = ($secrets.get('EVOLUTION_API_URL') || '').trim()
  var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
  if (!apiUrl || !apiKey) return e.json(500, { success: false, error: 'evolution_config_ausente' })

  // ---- GUARD 409: já houve restart nesta rodada? ----
  var rec = null
  var prev = {}
  var col = $app.findCollectionByNameOrId('sync_state')
  try {
    rec = $app.findFirstRecordByFilter('sync_state', "key = 'restart_r2412'", {})
    if (rec) prev = JSON.parse(rec.getString('details') || '{}')
  } catch (_) {}
  if (prev.restart_http >= 200 && prev.restart_http < 300) {
    return e.json(409, {
      success: false,
      error: 'restart_ja_executado_nesta_rodada',
      restart_at: prev.restart_at,
      restart_http: prev.restart_http,
    })
  }
  if (prev.phase && prev.phase !== 'done' && prev.phase !== 'stalled') {
    return e.json(409, { success: false, error: 'restart_ja_em_andamento', phase: prev.phase })
  }

  // ---- estado antes: aceita 'open' OU 'connected' (esta Evolution reporta 'open') ----
  var stateBefore = ''
  try {
    var rg = $http.send({
      url: apiUrl + '/instance/connectionState/' + encodeURIComponent(inst),
      method: 'GET',
      headers: { apikey: apiKey },
      timeout: 15,
    })
    var jg = rg.json || {}
    if (jg.instance && typeof jg.instance === 'object' && jg.instance.state)
      stateBefore = jg.instance.state
    else if (typeof jg.state === 'string') stateBefore = jg.state
    else if (typeof jg.connectionStatus === 'string') stateBefore = jg.connectionStatus
  } catch (gE) {
    return e.json(500, { success: false, error: 'connectionState_erro: ' + String(gE) })
  }
  var lowB = String(stateBefore).toLowerCase()
  if (lowB !== 'open' && lowB !== 'connected') {
    var stAb = {
      phase: 'stalled',
      abort_motivo: 'pre_restart_state=' + stateBefore,
      started_at: new Date().toISOString(),
    }
    if (!rec) {
      rec = new Record(col)
      rec.set('key', 'restart_r2412')
    }
    rec.set('details', JSON.stringify(stAb))
    if (rec.id) $app.saveNoValidate(rec)
    else $app.save(rec)
    return e.json(200, { success: false, abortado: true, state: stateBefore })
  }

  // ---- UM RESTART (POST /instance/restart) — SEM logout, SEM QR ----
  var restartHttp = 0
  try {
    var rr = $http.send({
      url: apiUrl + '/instance/restart/' + encodeURIComponent(inst),
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: apiKey },
      timeout: 30,
    })
    restartHttp = rr.statusCode
    var bodyTxt =
      typeof rr.json === 'object' && rr.json
        ? JSON.stringify(rr.json).slice(0, 300)
        : String(rr.body || '').slice(0, 300)
    console.log('[r2412] restart http=' + restartHttp + ' state_before=' + stateBefore)
    var st2 = {
      phase: restartHttp >= 200 && restartHttp < 300 ? 'restart_pending' : 'stalled',
      started_at: new Date().toISOString(),
      restart_at: restartHttp >= 200 && restartHttp < 300 ? new Date().toISOString() : null,
      restart_http: restartHttp,
      restart_body: bodyTxt,
      state_before: stateBefore,
    }
    if (!rec) {
      rec = new Record(col)
      rec.set('key', 'restart_r2412')
    }
    rec.set('details', JSON.stringify(st2))
    if (rec.id) $app.saveNoValidate(rec)
    else $app.save(rec)
    // cooldown do whatsapp_real_session_repair: grava o restart na instância
    try {
      var tgt = $app.findFirstRecordByFilter('whatsapp_instances', 'instance_name = {:n}', {
        n: inst,
      })
      if (tgt) {
        tgt.set('last_instance_restart_at', new Date().toISOString().replace('T', ' '))
        tgt.set('webhook_reconfigured_streak', 0)
        $app.saveNoValidate(tgt)
      }
    } catch (lE) {
      console.log('[r2412] last_restart_at erro ' + String(lE))
    }
    if (!(restartHttp >= 200 && restartHttp < 300)) {
      return e.json(200, { success: false, abortado: true, restart_http: restartHttp })
    }
    return e.json(200, { success: true, restart_http: restartHttp, state_before: stateBefore })
  } catch (rE) {
    var stE = { phase: 'stalled', abort_motivo: 'restart_erro: ' + String(rE) }
    if (!rec) {
      rec = new Record(col)
      rec.set('key', 'restart_r2412')
    }
    rec.set('details', JSON.stringify(stE))
    if (rec.id) $app.saveNoValidate(rec)
    else $app.save(rec)
    return e.json(500, { success: false, error: 'restart_erro: ' + String(rE) })
  }
})

routerAdd('GET', '/backend/v1/ops/restart-r2412', (e) => {
  var diagToken = ($secrets.get('OPS_DIAG_TOKEN') || '').trim()
  var hdr = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  var authorized = Boolean(e.auth) || (diagToken !== '' && hdr === diagToken)
  if (!authorized) return e.json(401, { success: false, error: 'unauthorized' })
  var out = null
  try {
    var rec = $app.findFirstRecordByFilter('sync_state', "key = 'restart_r2412'", {})
    if (rec) out = JSON.parse(rec.getString('details') || '{}')
  } catch (_) {}
  return e.json(200, { state: out })
})
