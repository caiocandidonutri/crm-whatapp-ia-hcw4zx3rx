// DIAGNÓSTICO DE CONECTIVIDADE DO WHATSAPP — SOMENTE LEITURA
// GET /backend/v1/ops/diagnostico?token=...   (ou header X-CRM-Token)
//
// Responde em JSON o estado real do espelhamento:
//   - instâncias da Evolution API e o connectionStatus de cada uma
//   - URL do webhook configurado na Evolution vs a esperada (nossa rota)
//   - estado do registro local (status, last_webhook_event_at, etc.)
//   - última mensagem gravada (timestamp/idade) e contagem por dia
//   - estado do disjuntor de transcrição da OpenAI
// Zero escrita na Evolution (só GET). Não envia mensagem. Não apaga nada.
var OPS_DIAG_TOKEN_FALLBACK = ''

routerAdd('GET', '/backend/v1/ops/diagnostico', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  var expected = $secrets.get('OPS_DIAG_TOKEN') || OPS_DIAG_TOKEN_FALLBACK
  if (!expected || token !== expected) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  var out = {
    now: new Date().toISOString(),
    target_webhook: null,
    evolution: { url_configured: false, status_code: null, error: null, instances: [] },
    local_instances: [],
    webhook_check: [],
    last_messages: [],
    messages_per_day: [],
    transcribe_breaker: null,
    agents: [],
  }

  var urlStr = ($secrets.get('EVOLUTION_API_URL') || '').trim()
  var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
  var baseUrl = urlStr.endsWith('/') ? urlStr.slice(0, -1) : urlStr
  out.evolution.url_configured = !!(baseUrl && apiKey)

  // Webhook que DEVERIA estar gravado na Evolution (mesma precedência dos hooks).
  var pbUrl = (
    $secrets.get('PB_WEBHOOK_URL') ||
    $secrets.get('PB_INSTANCE_URL') ||
    $secrets.get('POCKETBASE_URL') ||
    ''
  ).trim()
  out.target_webhook = pbUrl ? pbUrl.replace(/\/$/, '') + '/backend/v1/whatsapp/webhook' : null
  // Host real do backend que está respondendo agora (referência de comparação).
  out.backend_host = e.request.host
  out.secrets_present = {
    EVOLUTION_API_URL: !!$secrets.get('EVOLUTION_API_URL'),
    EVOLUTION_API_KEY: !!$secrets.get('EVOLUTION_API_KEY'),
    PB_WEBHOOK_URL: !!$secrets.get('PB_WEBHOOK_URL'),
    PB_INSTANCE_URL: !!$secrets.get('PB_INSTANCE_URL'),
    OPENAI_API_KEY: !!$secrets.get('OPENAI_API_KEY'),
  }

  if (baseUrl && apiKey) {
    var headers = { apikey: apiKey, 'Content-Type': 'application/json' }

    // 1. Instâncias reais na Evolution
    try {
      var res = $http.send({
        url: baseUrl + '/instance/fetchInstances',
        method: 'GET',
        headers: headers,
        timeout: 15,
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
            number: it.number || '',
          })
        }
      } else {
        out.evolution.error = 'fetchInstances returned non-array: ' + JSON.stringify(res.json)
      }
    } catch (err) {
      out.evolution.error = String(err)
    }

    // 2. Webhook gravado em cada instância conhecida (Evolution)
    for (var k = 0; k < out.evolution.instances.length; k++) {
      var nm = out.evolution.instances[k].name
      if (!nm) continue
      var row = { instance: nm, url: null, enabled: null, events: [], error: null, matches: false }
      try {
        var wf = $http.send({
          url: baseUrl + '/webhook/find/' + nm,
          method: 'GET',
          headers: headers,
          timeout: 10,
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

  // 3. Registros locais das instâncias
  try {
    var recs = $app.findRecordsByFilter('whatsapp_instances', '', '-updated', 20, 0)
    for (var r = 0; r < recs.length; r++) {
      out.local_instances.push({
        instance_name: recs[r].getString('instance_name'),
        status: recs[r].getString('status'),
        phone_number: recs[r].getString('phone_number'),
        last_webhook_event_at: recs[r].getString('last_webhook_event_at'),
        last_webhook_reconfigured_at: recs[r].getString('last_webhook_reconfigured_at'),
        last_instance_restart_at: recs[r].getString('last_instance_restart_at'),
        is_importing_history: recs[r].getBool('is_importing_history'),
        updated: recs[r].getString('updated'),
      })
    }
  } catch (err3) {
    out.local_instances_error = String(err3)
  }

  // 4. Últimas mensagens gravadas (mais recentes por timestamp do WhatsApp)
  try {
    var msgs = $app.findRecordsByFilter('whatsapp_messages', '', '-timestamp', 5, 0)
    var nowSecs = Math.floor(Date.now() / 1000)
    for (var m = 0; m < msgs.length; m++) {
      var ts = msgs[m].getInt('timestamp') || 0
      out.last_messages.push({
        id: msgs[m].id,
        instance_name: msgs[m].getString('instance_name'),
        timestamp: ts,
        iso: ts > 0 ? new Date(ts * 1000).toISOString() : null,
        minutes_ago: ts > 0 ? Math.round((nowSecs - ts) / 60) : null,
        created: msgs[m].getString('created'),
        from_me: msgs[m].getBool('from_me'),
        message_type: msgs[m].getString('message_type'),
        remote_jid: msgs[m].getString('remote_jid'),
      })
    }
  } catch (err4) {
    out.last_messages_error = String(err4)
  }

  // 5. Quantas mensagens entraram por dia nos últimos 7 dias (por 'created')
  try {
    var since = new Date(Date.now() - 7 * 86400 * 1000).toISOString().replace('T', ' ')
    for (var d = 0; d < 7; d++) {
      var dayStart = new Date(Date.now() - d * 86400 * 1000)
      var y = dayStart.getUTCFullYear()
      var mo = String(dayStart.getUTCMonth() + 1).padStart(2, '0')
      var da = String(dayStart.getUTCDate()).padStart(2, '0')
      var dayKey = y + '-' + mo + '-' + da
      var count = 0
      try {
        count = $app.countRecords('whatsapp_messages', 'created >= {:a} && created < {:b}', {
          a: dayKey + ' 00:00:00',
          b: dayKey + ' 23:59:59',
        })
      } catch (_) {
        count = -1
      }
      out.messages_per_day.push({ day: dayKey, count: count })
    }
  } catch (_) {}

  // 6. Estado do disjuntor da transcrição
  try {
    var brk = $app.findFirstRecordByFilter('sync_state', 'key = {:k}', {
      k: 'transcribe_openai_breaker',
    })
    out.transcribe_breaker = {
      last_status: brk.getString('last_status'),
      last_error: brk.getString('last_error'),
      details: brk.get('details'),
    }
  } catch (_) {
    out.transcribe_breaker = null
  }

  // 7. Agentes IA hospedados (para conferir qual atende)
  try {
    var ags = $app.findRecordsByFilter('ai_agents', '', '-updated', 10, 0)
    for (var a = 0; a < ags.length; a++) {
      out.agents.push({ slug: ags[a].getString('slug'), name: ags[a].getString('name') })
    }
  } catch (_) {}

  $app.logger().info('ops_diagnostico_executed', 'by', 'token')

  return e.json(200, out)
})
