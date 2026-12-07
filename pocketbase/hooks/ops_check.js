// DIAGNÓSTICO COMPLETO DO ESPELHAMENTO — SOMENTE LEITURA
// GET /backend/v1/ops/check?token=[...]&instance=<nome>
routerAdd('GET', '/backend/v1/ops/check', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  var q = e.request.url.query()
  var wantInstance = q.get('instance') || ''
  var out = { checks: [], instance: null, webhook: null, last_events: [], webhook_test: null }

  function add(name, ok, detail) {
    out.checks.push({ name: name, ok: ok, detail: detail })
  }

  // ---- 1. Instância alvo ----
  var inst = null
  try {
    if (wantInstance) {
      inst = $app.findFirstRecordByFilter('whatsapp_instances', 'instance_name = {:n}', {
        n: wantInstance,
      })
    }
  } catch (_) {}
  if (!inst) {
    try {
      var conn = $app.findRecordsByFilter(
        'whatsapp_instances',
        "status = 'connected'",
        '-updated',
        20,
        0,
      )
      for (var c = 0; c < conn.length; c++) {
        var nmc = conn[c].getString('instance_name')
        if (nmc === 'metodo-vita') continue
        inst = conn[c]
        break
      }
    } catch (_) {}
  }
  if (!inst) {
    add('instancia_local', false, 'nenhum registro connected em whatsapp_instances')
    return e.json(200, out)
  }

  var instanceName = inst.getString('instance_name')
  out.instance = {
    instance_name: instanceName,
    status: inst.getString('status'),
    phone: inst.getString('phone_number'),
    account_id: inst.getString('account_id'),
    user_id: inst.getString('user_id'),
    last_webhook_event_at: inst.getString('last_webhook_event_at'),
    last_webhook_reconfigured_at: inst.getString('last_webhook_reconfigured_at'),
    last_restart_at: inst.getString('last_instance_restart_at'),
  }
  add('instancia_local', inst.getString('status') === 'connected', instanceName)

  // ---- 2. Conexão real na Evolution ----
  var urlStr = ($secrets.get('EVOLUTION_API_URL') || '').trim()
  var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
  var baseUrl = urlStr.endsWith('/') ? urlStr.slice(0, -1) : urlStr
  var headers = { apikey: apiKey, 'Content-Type': 'application/json' }

  if (baseUrl && apiKey) {
    try {
      var st = $http.send({
        url: baseUrl + '/instance/connectionState/' + instanceName,
        method: 'GET',
        headers: headers,
        timeout: 10,
      })
      var state =
        st.json && st.json.instance && st.json.instance.state ? st.json.instance.state : 'unknown'
      add('evolution_sessao', state === 'open', { state: state, http: st.statusCode })
    } catch (err) {
      add('evolution_sessao', false, String(err))
    }

    // ---- 3. Webhook gravado ----
    var expectedHost = e.request.host
    try {
      var wf = $http.send({
        url: baseUrl + '/webhook/find/' + instanceName,
        method: 'GET',
        headers: headers,
        timeout: 10,
      })
      var wj = wf.json || {}
      var inner = wj.webhook && typeof wj.webhook === 'object' ? wj.webhook : wj
      var actualUrl = inner.url || ''
      var actualHost = actualUrl
        .replace(/^https?:\/\//, '')
        .split('/')[0]
        .trim()
      out.webhook = {
        enabled: inner.enabled === undefined ? null : inner.enabled,
        url: actualUrl,
        host_gravado: actualHost,
        host_esperado: expectedHost,
        mesmo_host: actualHost === expectedHost,
        eventos: (inner.events || []).length,
        tem_upsert: (inner.events || []).indexOf('MESSAGES_UPSERT') >= 0,
      }
      add('webhook_host', out.webhook.mesmo_host, actualHost)
      add('webhook_ativo', inner.enabled === true, inner.enabled)
      add('webhook_upsert', out.webhook.tem_upsert, null)
    } catch (err2) {
      add('webhook_find', false, String(err2))
    }
  } else {
    add('evolution_config', false, 'EVOLUTION_API_URL/KEY ausentes')
  }

  // ---- 4. Mensagens gravadas ----
  var nowSecs = Math.floor(Date.now() / 1000)
  var byJid = {}
  var msgs = []
  try {
    msgs = $app.findRecordsByFilter(
      'whatsapp_messages',
      'instance_name = {:n}',
      '-timestamp',
      300,
      0,
      { n: instanceName },
    )
  } catch (_) {}
  var newestTs = 0
  for (var i = 0; i < msgs.length; i++) {
    var ts = msgs[i].getInt('timestamp') || 0
    if (ts > newestTs) newestTs = ts
    var jid = msgs[i].getString('remote_jid')
    if (!byJid[jid]) byJid[jid] = { jid: jid, count: 0, last_ts: 0, from_me: null }
    byJid[jid].count++
    if (ts > byJid[jid].last_ts) {
      byJid[jid].last_ts = ts
      byJid[jid].from_me = msgs[i].getBool('from_me')
    }
  }
  var convs = []
  for (var k in byJid) {
    convs.push({
      jid: byJid[k].jid,
      msgs: byJid[k].count,
      ultima: byJid[k].last_ts > 0 ? new Date(byJid[k].last_ts * 1000).toISOString() : null,
      horas_atras:
        byJid[k].last_ts > 0 ? Math.round(((nowSecs - byJid[k].last_ts) / 3600) * 10) / 10 : null,
      ultima_minha: byJid[k].from_me,
    })
  }
  convs.sort(function (a, b) {
    return (b.ultima || '').localeCompare(a.ultima || '')
  })
  out.last_events = convs.slice(0, 12)
  add(
    'mensagem_recente_1h',
    newestTs > 0 && nowSecs - newestTs < 3600,
    newestTs > 0
      ? {
          iso: new Date(newestTs * 1000).toISOString(),
          horas_atras: Math.round(((nowSecs - newestTs) / 3600) * 10) / 10,
        }
      : 'sem mensagens',
  )

  // ---- 5. Fila da IA e kill-switch ----
  try {
    var pend = $app.countRecords(
      'whatsapp_messages',
      'instance_name = {:n} && pending_ai_response = true',
      { n: instanceName },
    )
    add('fila_ia_pendente', pend >= 0, pend)
  } catch (_) {}

  var pausedList = []
  try {
    var ps = $app.findRecordsByFilter('care_alert_settings', '', '-updated', 20, 0)
    for (var z = 0; z < ps.length; z++) {
      pausedList.push({
        account_id: ps[z].getString('account_id'),
        pausadas: ps[z].getBool('global_automations_paused'),
        pausado_em: ps[z].getString('global_automations_paused_at'),
        por: ps[z].getString('global_automations_paused_by'),
        ia_fora_horario: ps[z].getBool('after_hours_enabled'),
        plantao_fim_de_semana: ps[z].getBool('plantao_fim_de_semana'),
      })
    }
  } catch (_) {}
  out.kill_switch = pausedList

  // ---- 6. Conversas com IA ligada ----
  var aiConvs = []
  try {
    var cv = $app.findRecordsByFilter(
      'conversations',
      'instance_name = {:n} && ai_enabled = true',
      '-updated',
      20,
      0,
      { n: instanceName },
    )
    for (var v = 0; v < cv.length; v++) {
      aiConvs.push({
        jid: cv[v].getString('remote_jid'),
        ai_enabled: cv[v].getBool('ai_enabled'),
        agent: cv[v].getString('ai_agent_id'),
        archived: cv[v].getBool('archived'),
      })
    }
  } catch (_) {}
  out.conversas_com_ia = aiConvs

  return e.json(200, out)
})
