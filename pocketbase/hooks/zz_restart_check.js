/// <reference path="../pb_data/types.d.ts" />
// TEMPORÁRIO (itens 1/2/3 desta rodada) — remove-se do código após a prova.
//
// restart-evidence v5: máquina de fases em sync_state key='restart_evidence'.
//   restart_pending → waiting → (proving → done | stalled_not_connected)
// Driver: cron a cada 1min (avança uma fase por tick) + rota POST manual para
// forçar avanço imediato + rota GET para ler o estado. Tudo logado com
// [restart_evidence]. O restart é ÚNICO, SEM logout, SEM desparear, SEM QR.
// Se 'connected' não voltar em ~120s → fase 'stalled_not_connected' e para.
// Tudo INLINE nos callbacks (JSVM executa callbacks em pool separado).

// (constantes INST/KEY são redeclaradas dentro de cada callback — exigência do JSVM)

routerAdd('POST', '/backend/v1/ops/restart-evidence', (e) => {
  var INST = 'instance_1794858668780'
  var KEY = 'restart_evidence'
  // ---- helpers inline (escopo JSVM: nada fora do callback) ----
  function _col() {
    return $app.findCollectionByNameOrId('sync_state')
  }
  function _loadRec() {
    try {
      return $app.findFirstRecordByFilter(_col(), "key = '" + KEY + "'")
    } catch (_) {
      return null
    }
  }
  function _saveDetails(rec, patch) {
    var det = {}
    try {
      det = JSON.parse(rec.getString('details') || '{}') || {}
    } catch (_) {
      det = {}
    }
    if (typeof det !== 'object' || Array.isArray(det)) det = {}
    for (var k in patch) det[k] = patch[k]
    rec.set('details', JSON.stringify(det))
    rec.set('last_sync', new Date().toISOString())
    $app.saveNoValidate(rec)
  }
  function _log(nome, detalhe) {
    console.log('[restart_evidence] ' + nome + ' ' + detalhe)
  }

  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  var diagToken = ($secrets.get('OPS_DIAG_TOKEN') || '').trim()
  if (diagToken === '' || token !== diagToken) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  try {
    // ---- config Evolution (mesmos segredos do whatsapp_mirror_conciliacao.js) ----
    var urlStr = ($secrets.get('EVOLUTION_API_URL') || '').trim()
    var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
    var baseUrl = urlStr.endsWith('/') ? urlStr.slice(0, -1) : urlStr
    if (!baseUrl || !apiKey) {
      _log('erro', 'config_ausente EVOLUTION_API_URL/EVOLUTION_API_KEY')
      return e.json(200, { success: false, error: 'evolution_config_missing' })
    }
    var headers = { apikey: apiKey, 'Content-Type': 'application/json' }

    function _lerEstado() {
      var r = $http.send({
        url: baseUrl + '/instance/connectionState/' + INST,
        method: 'GET',
        headers: headers,
        timeout: 15,
      })
      var st = r.json || {}
      var state =
        (st.instance && st.instance.state) || st.state || JSON.stringify(st).substring(0, 120)
      return { http: r.statusCode, state: String(state) }
    }

    // ---- máquina de fases (o corpo inteiro de _step, inline) ----
    var rec = _loadRec()
    if (!rec) {
      rec = new Record(_col())
      rec.set('key', KEY)
      rec.set(
        'details',
        JSON.stringify({ phase: 'restart_pending', requested_at: new Date().toISOString() }),
      )
      $app.saveNoValidate(rec)
      rec = _loadRec()
      _log('bootstrap', 'registro_criado phase=restart_pending')
    }
    var det = {}
    try {
      det = JSON.parse(rec.getString('details') || '{}') || {}
    } catch (_) {
      det = {}
    }
    var phase = det.phase || 'restart_pending'
    _log('phase', 'antes=' + phase)

    var result = null
    if (phase === 'done' || phase === 'stalled_not_connected') {
      _log('phase_final', 'phase=' + phase + ' (nada mais a fazer)')
      result = { success: phase === 'done', phase: phase, result: det }
    } else if (phase === 'restart_pending') {
      // ---- restart_pending → restart ÚNICO (PUT; 404/405→POST) → waiting ----
      var antes = null
      try {
        antes = _lerEstado()
        _log('estado_antes', 'http=' + antes.http + ' state=' + antes.state)
      } catch (e0) {
        _log('estado_antes_erro', String(e0))
        antes = { http: 0, state: 'erro:' + String(e0) }
      }
      if (antes.state === 'open' || antes.state === 'connected') {
        _saveDetails(rec, {
          phase: 'waiting',
          state_before: antes.state,
          restart_http: 0,
          restart_body: 'skipped_ja_connectado',
          restart_at: new Date().toISOString(),
          wait_started_at: Date.now(),
        })
        _log('restart_skip', 'ja_connectado state=' + antes.state + ' — sem segundo restart')
        return e.json(200, {
          success: true,
          phase: 'waiting',
          state_before: antes.state,
          note: 'restart_skip_ja_connectado',
        })
      }
      var restartHttp = 0
      var restartBody = ''
      var restartErr = ''
      var tentativas = []
      try {
        var rPut = $http.send({
          url: baseUrl + '/instance/restart/' + INST,
          method: 'PUT',
          headers: headers,
          body: JSON.stringify({}),
          timeout: 45,
        })
        restartHttp = rPut.statusCode
        restartBody = JSON.stringify(rPut.json || {}).substring(0, 300)
        if (restartHttp === 404 || restartHttp === 405) {
          tentativas.push('PUT:' + restartHttp)
          _log('restart_put_negado', 'http=' + restartHttp + ' — tentando POST')
          var rPost = $http.send({
            url: baseUrl + '/instance/restart/' + INST,
            method: 'POST',
            headers: headers,
            body: JSON.stringify({}),
            timeout: 45,
          })
          restartHttp = rPost.statusCode
          restartBody = JSON.stringify(rPost.json || {}).substring(0, 300)
          tentativas.push('POST:' + restartHttp)
        }
      } catch (e1) {
        restartErr = String(e1)
      }
      _log(
        'restart',
        'tentativas=' +
          tentativas.join(',') +
          ' http=' +
          restartHttp +
          ' body=' +
          restartBody +
          (restartErr ? ' erro=' + restartErr : ''),
      )
      _saveDetails(rec, {
        phase: 'waiting',
        state_before: antes.state,
        restart_http: restartHttp,
        restart_body: restartBody,
        restart_error: restartErr,
        restart_at: new Date().toISOString(),
        wait_started_at: Date.now(),
      })
      result = {
        success: restartHttp >= 200 && restartHttp < 300,
        phase: 'waiting',
        state_before: antes.state,
        restart_http: restartHttp,
        restart_body: restartBody,
        restart_error: restartErr,
      }
    } else if (phase === 'waiting') {
      // ---- waiting → poll connectionState ----
      var st = null
      try {
        st = _lerEstado()
      } catch (e2) {
        _log('connectionState_erro', String(e2))
        return e.json(200, { success: false, phase: 'waiting', error: String(e2) })
      }
      var elapsed = Math.floor((Date.now() - (det.wait_started_at || Date.now())) / 1000)
      _log('waiting_poll', 'state=' + st.state + ' http=' + st.http + ' elapsed_s=' + elapsed)
      if (st.state === 'connected' || st.state === 'open') {
        _saveDetails(rec, {
          phase: 'proving',
          state_after: st.state,
          connected_at: new Date().toISOString(),
          reconnect_secs: elapsed,
        })
        result = { success: true, phase: 'proving', state: st.state, elapsed_s: elapsed }
      } else if (elapsed > 120) {
        _saveDetails(rec, {
          phase: 'stalled_not_connected',
          state_after: st.state,
          stalled_at: new Date().toISOString(),
        })
        _log('stalled', 'state=' + st.state + ' apos_120s — PARANDO sem QR, sem logout')
        result = { success: false, phase: 'stalled_not_connected', state: st.state }
      } else {
        result = {
          success: false,
          phase: 'waiting',
          state: st.state,
          elapsed_s: elapsed,
          note: 'aguardando_proximo_tick',
        }
      }
    } else if (phase === 'proving') {
      // ---- proving → findMessages + webhook/find → done ----
      var find = { recebidas: 0, total: 0, mais_recente: null, paginas: 0, erros: [] }
      var CUTOFF = 0
      try {
        var dNow = new Date()
        CUTOFF = Math.floor(
          new Date(Date.UTC(dNow.getUTCFullYear(), 11, 23, 20, 59, 9)).getTime() / 1000,
        )
      } catch (_) {}
      var vistos = {}
      for (var pg = 1; pg <= 3; pg++) {
        try {
          var r3 = $http.send({
            url: baseUrl + '/chat/findMessages/' + encodeURIComponent(INST),
            method: 'POST',
            headers: headers,
            body: JSON.stringify({ where: {}, limit: 100, page: pg }),
            timeout: 20,
          })
          find.paginas++
          var all = []
          if (Array.isArray(r3.json)) all = r3.json
          else if (r3.json && Array.isArray(r3.json.records)) all = r3.json.records
          else if (r3.json && r3.json.messages && Array.isArray(r3.json.messages.records))
            all = r3.json.messages.records
          else if (r3.json && Array.isArray(r3.json.messages)) all = r3.json.messages
          if (all.length === 0) break
          for (var i = 0; i < all.length; i++) {
            var m = all[i]
            if (!m || !m.key) continue
            var mid = m.key.id || ''
            if (!mid || vistos[mid]) continue
            vistos[mid] = true
            var tsRaw = m.messageTimestamp
            var ts = 0
            if (typeof tsRaw === 'number' && isFinite(tsRaw) && tsRaw > 0) {
              ts = tsRaw > 1e12 ? Math.floor(tsRaw / 1000) : Math.floor(tsRaw)
            } else if (tsRaw && typeof tsRaw === 'object' && typeof tsRaw.low === 'number') {
              ts = tsRaw.high * 4294967296 + (tsRaw.low >>> 0)
              if (ts > 1e12) ts = Math.floor(ts / 1000)
            }
            find.total++
            if (ts > CUTOFF && m.key.fromMe !== true) {
              find.recebidas++
              if (!find.mais_recente || ts > find.mais_recente.ts) {
                find.mais_recente = {
                  ts: ts,
                  iso: new Date(ts * 1000).toISOString(),
                  jid: (m.key.remoteJid || '').substring(0, 60),
                }
              }
            }
          }
        } catch (e3) {
          find.erros.push('pg' + pg + ': ' + String(e3))
        }
      }
      _log(
        'findMessages',
        'paginas=' +
          find.paginas +
          ' total=' +
          find.total +
          ' recebidas_pos_23_12_2059=' +
          find.recebidas +
          ' mais_recente=' +
          (find.mais_recente ? find.mais_recente.iso + ' jid=' + find.mais_recente.jid : 'nenhuma'),
      )

      var web = { http: 0, url: '', enabled: false, tem_upsert: false, eventos: 0 }
      try {
        var r5 = $http.send({
          url: baseUrl + '/webhook/find/' + encodeURIComponent(INST),
          method: 'GET',
          headers: headers,
          timeout: 15,
        })
        web.http = r5.statusCode
        var wj = r5.json || {}
        var inner = wj.webhook && typeof wj.webhook === 'object' ? wj.webhook : wj
        web.url = inner.url || ''
        web.enabled = inner.enabled === true
        web.tem_upsert = (inner.events || []).indexOf('MESSAGES_UPSERT') >= 0
        web.eventos = (inner.events || []).length
        _log(
          'webhook_find',
          'http=' +
            web.http +
            ' enabled=' +
            web.enabled +
            ' upsert=' +
            web.tem_upsert +
            ' eventos=' +
            web.eventos +
            ' host=' +
            (web.url.split('/')[2] || ''),
        )
      } catch (e5) {
        _log('webhook_find_erro', String(e5))
      }

      _saveDetails(rec, {
        phase: 'done',
        find_recebidas: find.recebidas,
        find_total: find.total,
        find_mais_recente: find.mais_recente,
        webhook_url: web.url,
        webhook_enabled: web.enabled,
        webhook_upsert: web.tem_upsert,
        webhook_eventos: web.eventos,
        finished_at: new Date().toISOString(),
      })
      _log('done', 'recebidas=' + find.recebidas + ' webhook_enabled=' + web.enabled)
      result = { success: true, phase: 'done', find: find, webhook: web }
    } else {
      result = { success: false, phase: phase, note: 'fase_desconhecida' }
    }

    return e.json(200, result)
  } catch (err) {
    _log('erro', String(err))
    return e.json(200, { success: false, error: String(err) })
  }
})

routerAdd('GET', '/backend/v1/ops/restart-evidence', (e) => {
  var INST = 'instance_1794858668780'
  var KEY = 'restart_evidence'
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  var diagToken = ($secrets.get('OPS_DIAG_TOKEN') || '').trim()
  if (diagToken === '' || token !== diagToken) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var rec = null
  try {
    rec = $app.findFirstRecordByFilter(
      $app.findCollectionByNameOrId('sync_state'),
      "key = '" + KEY + "'",
    )
  } catch (_) {
    rec = null
  }
  if (!rec) return e.json(200, { success: false, phase: 'inexistente' })
  var det = {}
  try {
    det = JSON.parse(rec.getString('details') || '{}') || {}
  } catch (_) {
    det = {}
  }
  return e.json(200, { success: true, phase: det.phase || 'idle', result: det })
})

cronAdd('zz_restart_evidence_driver', '* * * * *', () => {
  var INST = 'instance_1794858668780'
  var KEY = 'restart_evidence'
  // ---- helpers inline (escopo JSVM: nada fora do callback) ----
  function _col() {
    return $app.findCollectionByNameOrId('sync_state')
  }
  function _loadRec() {
    try {
      return $app.findFirstRecordByFilter(_col(), "key = '" + KEY + "'")
    } catch (_) {
      return null
    }
  }
  function _saveDetails(rec, patch) {
    var det = {}
    try {
      det = JSON.parse(rec.getString('details') || '{}') || {}
    } catch (_) {
      det = {}
    }
    if (typeof det !== 'object' || Array.isArray(det)) det = {}
    for (var k in patch) det[k] = patch[k]
    rec.set('details', JSON.stringify(det))
    rec.set('last_sync', new Date().toISOString())
    $app.saveNoValidate(rec)
  }
  function _log(nome, detalhe) {
    console.log('[restart_evidence] ' + nome + ' ' + detalhe)
  }
  try {
    // ---- config Evolution (mesmos segredos do whatsapp_mirror_conciliacao.js) ----
    var urlStr = ($secrets.get('EVOLUTION_API_URL') || '').trim()
    var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
    var baseUrl = urlStr.endsWith('/') ? urlStr.slice(0, -1) : urlStr
    if (!baseUrl || !apiKey) return

    var headers = { apikey: apiKey, 'Content-Type': 'application/json' }

    function _lerEstado() {
      var r = $http.send({
        url: baseUrl + '/instance/connectionState/' + INST,
        method: 'GET',
        headers: headers,
        timeout: 15,
      })
      var st = r.json || {}
      var state =
        (st.instance && st.instance.state) || st.state || JSON.stringify(st).substring(0, 120)
      return { http: r.statusCode, state: String(state) }
    }

    var rec = _loadRec()
    if (!rec) return
    var det = {}
    try {
      det = JSON.parse(rec.getString('details') || '{}') || {}
    } catch (_) {
      det = {}
    }
    var phase = det.phase || 'restart_pending'
    // cron só avança quando foi pedido via POST (bootstrap); post-bootstrap
    // ele apenas acompanha. 'done'/'stalled' não fazem nada.
    if (phase === 'done' || phase === 'stalled_not_connected') return
    _log('cron_phase', 'antes=' + phase)

    if (phase === 'restart_pending') {
      var antes = null
      try {
        antes = _lerEstado()
        _log('estado_antes', 'http=' + antes.http + ' state=' + antes.state)
      } catch (e0) {
        antes = { http: 0, state: 'erro:' + String(e0) }
      }
      if (antes.state === 'open' || antes.state === 'connected') {
        _saveDetails(rec, {
          phase: 'waiting',
          state_before: antes.state,
          restart_http: 0,
          restart_body: 'skipped_ja_connectado',
          restart_at: new Date().toISOString(),
          wait_started_at: Date.now(),
        })
        _log('restart_skip', 'ja_connectado state=' + antes.state + ' — sem segundo restart')
        return
      }
      var restartHttp = 0
      var restartBody = ''
      var restartErr = ''
      var tentativas = []
      try {
        var rPut = $http.send({
          url: baseUrl + '/instance/restart/' + INST,
          method: 'PUT',
          headers: headers,
          body: JSON.stringify({}),
          timeout: 45,
        })
        restartHttp = rPut.statusCode
        restartBody = JSON.stringify(rPut.json || {}).substring(0, 300)
        if (restartHttp === 404 || restartHttp === 405) {
          tentativas.push('PUT:' + restartHttp)
          var rPost = $http.send({
            url: baseUrl + '/instance/restart/' + INST,
            method: 'POST',
            headers: headers,
            body: JSON.stringify({}),
            timeout: 45,
          })
          restartHttp = rPost.statusCode
          restartBody = JSON.stringify(rPost.json || {}).substring(0, 300)
          tentativas.push('POST:' + restartHttp)
        }
      } catch (e1) {
        restartErr = String(e1)
      }
      _log(
        'restart',
        'tentativas=' +
          tentativas.join(',') +
          ' http=' +
          restartHttp +
          ' body=' +
          restartBody +
          (restartErr ? ' erro=' + restartErr : ''),
      )
      _saveDetails(rec, {
        phase: 'waiting',
        state_before: antes.state,
        restart_http: restartHttp,
        restart_body: restartBody,
        restart_error: restartErr,
        restart_at: new Date().toISOString(),
        wait_started_at: Date.now(),
      })
      return
    }

    if (phase === 'waiting') {
      var st = null
      try {
        st = _lerEstado()
      } catch (e2) {
        _log('connectionState_erro', String(e2))
        return
      }
      var elapsed = Math.floor((Date.now() - (det.wait_started_at || Date.now())) / 1000)
      _log('waiting_poll', 'state=' + st.state + ' http=' + st.http + ' elapsed_s=' + elapsed)
      if (st.state === 'connected' || st.state === 'open') {
        _saveDetails(rec, {
          phase: 'proving',
          state_after: st.state,
          connected_at: new Date().toISOString(),
          reconnect_secs: elapsed,
        })
        return
      }
      if (elapsed > 120) {
        _saveDetails(rec, {
          phase: 'stalled_not_connected',
          state_after: st.state,
          stalled_at: new Date().toISOString(),
        })
        _log('stalled', 'state=' + st.state + ' apos_120s — PARANDO sem QR, sem logout')
        return
      }
      return
    }

    if (phase === 'proving') {
      var find = { recebidas: 0, total: 0, mais_recente: null, paginas: 0, erros: [] }
      var CUTOFF = 0
      try {
        var dNow = new Date()
        CUTOFF = Math.floor(
          new Date(Date.UTC(dNow.getUTCFullYear(), 11, 23, 20, 59, 9)).getTime() / 1000,
        )
      } catch (_) {}
      var vistos = {}
      for (var pg = 1; pg <= 3; pg++) {
        try {
          var r3 = $http.send({
            url: baseUrl + '/chat/findMessages/' + encodeURIComponent(INST),
            method: 'POST',
            headers: headers,
            body: JSON.stringify({ where: {}, limit: 100, page: pg }),
            timeout: 20,
          })
          find.paginas++
          var all = []
          if (Array.isArray(r3.json)) all = r3.json
          else if (r3.json && Array.isArray(r3.json.records)) all = r3.json.records
          else if (r3.json && r3.json.messages && Array.isArray(r3.json.messages.records))
            all = r3.json.messages.records
          else if (r3.json && Array.isArray(r3.json.messages)) all = r3.json.messages
          if (all.length === 0) break
          for (var i = 0; i < all.length; i++) {
            var m = all[i]
            if (!m || !m.key) continue
            var mid = m.key.id || ''
            if (!mid || vistos[mid]) continue
            vistos[mid] = true
            var tsRaw = m.messageTimestamp
            var ts = 0
            if (typeof tsRaw === 'number' && isFinite(tsRaw) && tsRaw > 0) {
              ts = tsRaw > 1e12 ? Math.floor(tsRaw / 1000) : Math.floor(tsRaw)
            } else if (tsRaw && typeof tsRaw === 'object' && typeof tsRaw.low === 'number') {
              ts = tsRaw.high * 4294967296 + (tsRaw.low >>> 0)
              if (ts > 1e12) ts = Math.floor(ts / 1000)
            }
            find.total++
            if (ts > CUTOFF && m.key.fromMe !== true) {
              find.recebidas++
              if (!find.mais_recente || ts > find.mais_recente.ts) {
                find.mais_recente = {
                  ts: ts,
                  iso: new Date(ts * 1000).toISOString(),
                  jid: (m.key.remoteJid || '').substring(0, 60),
                }
              }
            }
          }
        } catch (e3) {
          find.erros.push('pg' + pg + ': ' + String(e3))
        }
      }
      _log(
        'findMessages',
        'paginas=' +
          find.paginas +
          ' total=' +
          find.total +
          ' recebidas_pos_23_12_2059=' +
          find.recebidas +
          ' mais_recente=' +
          (find.mais_recente ? find.mais_recente.iso + ' jid=' + find.mais_recente.jid : 'nenhuma'),
      )

      var web = { http: 0, url: '', enabled: false, tem_upsert: false, eventos: 0 }
      try {
        var r5 = $http.send({
          url: baseUrl + '/webhook/find/' + encodeURIComponent(INST),
          method: 'GET',
          headers: headers,
          timeout: 15,
        })
        web.http = r5.statusCode
        var wj = r5.json || {}
        var inner = wj.webhook && typeof wj.webhook === 'object' ? wj.webhook : wj
        web.url = inner.url || ''
        web.enabled = inner.enabled === true
        web.tem_upsert = (inner.events || []).indexOf('MESSAGES_UPSERT') >= 0
        web.eventos = (inner.events || []).length
        _log(
          'webhook_find',
          'http=' +
            web.http +
            ' enabled=' +
            web.enabled +
            ' upsert=' +
            web.tem_upsert +
            ' eventos=' +
            web.eventos +
            ' host=' +
            (web.url.split('/')[2] || ''),
        )
      } catch (e5) {
        _log('webhook_find_erro', String(e5))
      }

      _saveDetails(rec, {
        phase: 'done',
        find_recebidas: find.recebidas,
        find_total: find.total,
        find_mais_recente: find.mais_recente,
        webhook_url: web.url,
        webhook_enabled: web.enabled,
        webhook_upsert: web.tem_upsert,
        webhook_eventos: web.eventos,
        finished_at: new Date().toISOString(),
      })
      _log('done', 'recebidas=' + find.recebidas + ' webhook_enabled=' + web.enabled)
      return
    }
  } catch (err) {
    _log('cron_erro', String(err))
  }
})
