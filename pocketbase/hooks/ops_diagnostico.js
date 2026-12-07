// DIAGNÓSTICO DE CONECTIVIDADE DO WHATSAPP — SOMENTE LEITURA
// GET /backend/v1/ops/diagnostico?token=...   (ou header X-CRM-Token)
//
// Responde em JSON o estado real do espelhamento:
//   - instâncias da Evolution API e o connectionStatus de cada uma
//   - URL do webhook configurado na Evolution vs a esperada (nossa rota)
//   - estado do registro local (status, last_webhook_event_at, etc.)
//   - última mensagem gravada e quantas entraram por dia
// Zero escrita na Evolution (só GET). Não envia mensagem. Não apaga nada.
routerAdd('GET', '/backend/v1/ops/diagnostico', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  var expected = $secrets.get('OPS_DIAG_TOKEN') || ''
  if (!expected || token !== expected) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  var out = {
    now: new Date().toISOString(),
    backend_host: e.request.host,
    target_webhook: null,
    secrets_present: {},
    evolution: { status_code: null, error: null, instances: [] },
    webhook_check: [],
    local_instances: [],
    last_messages: [],
    messages_per_day: [],
    transcribe_breaker: null,
  }

  var urlStr = ($secrets.get('EVOLUTION_API_URL') || '').trim()
  var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
  var baseUrl = urlStr.endsWith('/') ? urlStr.slice(0, -1) : urlStr

  var pbUrl = (
    $secrets.get('PB_WEBHOOK_URL') ||
    $secrets.get('PB_INSTANCE_URL') ||
    $secrets.get('POCKETBASE_URL') ||
    ''
  ).trim()
  out.target_webhook = pbUrl ? pbUrl.replace(/\/$/, '') + '/backend/v1/whatsapp/webhook' : null

  out.secrets_present = {
    EVOLUTION_API_URL: !!$secrets.get('EVOLUTION_API_URL'),
    EVOLUTION_API_KEY: !!$secrets.get('EVOLUTION_API_KEY'),
    PB_WEBHOOK_URL: !!$secrets.get('PB_WEBHOOK_URL'),
    PB_INSTANCE_URL: !!$secrets.get('PB_INSTANCE_URL'),
  }

  // 1. Registros locais
  try {
    var recs = $app.findRecordsByFilter('whatsapp_instances', '', '-updated', 10, 0)
    for (var r = 0; r < recs.length; r++) {
      out.local_instances.push({
        instance_name: recs[r].getString('instance_name'),
        status: recs[r].getString('status'),
        phone_number: recs[r].getString('phone_number'),
        last_webhook_event_at: recs[r].getString('last_webhook_event_at'),
        last_webhook_reconfigured_at: recs[r].getString('last_webhook_reconfigured_at'),
        is_importing_history: recs[r].getBool('is_importing_history'),
        updated: recs[r].getString('updated'),
      })
    }
  } catch (err0) {
    out.local_instances_error = String(err0)
  }

  // 2. Instâncias na Evolution (uma chamada, timeout curto)
  if (baseUrl && apiKey) {
    var headers = { apikey: apiKey, 'Content-Type': 'application/json' }
    try {
      var res = $http.send({
        url: baseUrl + '/instance/fetchInstances',
        method: 'GET',
        headers: headers,
        timeout: 8,
      })
      out.evolution.status_code = res.statusCode
      var list = res.json
      if (list && !Array.isArray(list) && Array.isArray(list.instances)) list = list.instances
      if (Array.isArray(list)) {
        for (var i = 0; i < list.length; i++) {
          var it = list[i] || {}
          out.evolution.instances.push({
            name: it.name || it.instanceName || it.instance || '',
            connectionStatus: it.connectionStatus || it.status || '',
            owner: it.ownerJid || it.owner || '',
            profileName: it.profileName || '',
          })
        }
      } else {
        out.evolution.error = 'non-array response'
      }
    } catch (err1) {
      out.evolution.error = String(err1)
    }

    // 3. Webhook gravado — só para as instâncias do banco local (evita N chamadas)
    for (var k = 0; k < out.local_instances.length && k < 3; k++) {
      var nm = out.local_instances[k].instance_name
      if (!nm) continue
      var row = { instance: nm, url: '', enabled: null, events: [], matches: false, error: null }
      try {
        var wf = $http.send({
          url: baseUrl + '/webhook/find/' + nm,
          method: 'GET',
          headers: headers,
          timeout: 6,
        })
        var wj = wf.json || {}
        var inner = wj.webhook && typeof wj.webhook === 'object' ? wj.webhook : wj
        row.url = inner.url || ''
        row.enabled = inner.enabled === undefined ? null : inner.enabled
        row.events = inner.events || []
        row.matches = row.url === out.target_webhook
      } catch (err2) {
        row.error = String(err2)
      }
      out.webhook_check.push(row)
    }
  }

  // 4. Últimas mensagens gravadas
  try {
    var msgs = $app.findRecordsByFilter('whatsapp_messages', '', '-created', 5, 0)
    var nowSecs = Math.floor(Date.now() / 1000)
    for (var m = 0; m < msgs.length; m++) {
      var ts = msgs[m].getInt('timestamp') || 0
      out.last_messages.push({
        instance_name: msgs[m].getString('instance_name'),
        timestamp: ts,
        iso: ts > 0 ? new Date(ts * 1000).toISOString() : null,
        hours_ago: ts > 0 ? Math.round((nowSecs - ts) / 360) / 10 : null,
        created: msgs[m].getString('created'),
        from_me: msgs[m].getBool('from_me'),
        message_type: msgs[m].getString('message_type'),
      })
    }
  } catch (err3) {
    out.last_messages_error = String(err3)
  }

  // 5. Mensagens gravadas por dia (últimos 7 dias, por created)
  try {
    for (var d = 0; d < 7; d++) {
      var dd = new Date(Date.now() - d * 86400 * 1000)
      var dayKey =
        dd.getUTCFullYear() +
        '-' +
        String(dd.getUTCMonth() + 1).padStart(2, '0') +
        '-' +
        String(dd.getUTCDate()).padStart(2, '0')
      var count = -1
      try {
        count = $app.countRecords('whatsapp_messages', 'created >= {:a} && created <= {:b}', {
          a: dayKey + ' 00:00:00.000Z',
          b: dayKey + ' 23:59:59.999Z',
        })
      } catch (_) {}
      out.messages_per_day.push({ day: dayKey, count: count })
    }
  } catch (_) {}

  // 6. Disjuntor de transcrição
  try {
    var brk = $app.findFirstRecordByFilter('sync_state', 'key = {:k}', {
      k: 'transcribe_openai_breaker',
    })
    out.transcribe_breaker = {
      last_status: brk.getString('last_status'),
      last_error: brk.getString('last_error'),
      details: brk.get('details'),
    }
  } catch (_) {}

  return e.json(200, out)
})
