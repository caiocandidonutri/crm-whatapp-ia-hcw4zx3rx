// COMPARAÇÃO "EVOLUTION vs BANCO" — SOMENTE LEITURA
// GET /backend/v1/ops/evolution-messages?token=...&instance=...&page=1
routerAdd('GET', '/backend/v1/ops/evolution-messages', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  var q = e.request.url.query()
  var instanceName = q.get('instance') || 'instance_1794858668780'
  var page = parseInt(q.get('page') || '1', 10)
  if (!page || page < 1) page = 1

  var out = { instance: instanceName, page: page, evolution: null, db: null, errors: [] }

  var urlStr = ($secrets.get('EVOLUTION_API_URL') || '').trim()
  var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
  var baseUrl = urlStr.endsWith('/') ? urlStr.slice(0, -1) : urlStr
  var headers = { apikey: apiKey, 'Content-Type': 'application/json' }
  if (!baseUrl || !apiKey) return e.json(200, { error: 'evolution_config_missing' })

  function tsOf(v) {
    var n = 0
    if (typeof v === 'number') n = v
    else if (typeof v === 'string') n = parseInt(v, 10) || 0
    else if (v && typeof v === 'object' && typeof v.low === 'number')
      n = v.high ? v.high * 4294967296 + (v.low >>> 0) : v.low
    if (n > 1e12) n = Math.floor(n / 1000)
    return n
  }

  try {
    var rm = $http.send({
      url: baseUrl + '/chat/findMessages/' + instanceName,
      method: 'POST',
      headers: headers,
      body: JSON.stringify({ where: {}, limit: 20, page: page }),
      timeout: 30,
    })
    var payload = rm.json || {}
    var meta = payload.messages || {}
    var arr = meta.records || []
    var rows = []
    for (var i = 0; i < arr.length; i++) {
      var rec = arr[i] || {}
      var key = rec.key || {}
      var body = rec.message || {}
      var preview = ''
      if (body.conversation) preview = body.conversation
      else if (body.extendedTextMessage && body.extendedTextMessage.text)
        preview = body.extendedTextMessage.text
      else preview = '[' + Object.keys(body).join(',') + ']'
      var tsNum = tsOf(rec.messageTimestamp)
      rows.push({
        jid: key.remoteJid || '',
        from_me: key.fromMe === true,
        ts_unix: tsNum,
        ts_iso: tsNum > 0 ? new Date(tsNum * 1000).toISOString() : null,
        preview: String(preview).substring(0, 70),
      })
    }
    var newest = 0
    for (var r2 = 0; r2 < rows.length; r2++)
      if (rows[r2].ts_unix > newest) newest = rows[r2].ts_unix
    out.evolution = {
      http: rm.statusCode,
      total_no_whatsapp: meta.total || 0,
      paginas: meta.pages || 0,
      returned: rows.length,
      mais_recente_iso: newest > 0 ? new Date(newest * 1000).toISOString() : null,
      rows: rows,
    }
  } catch (err1) {
    out.errors.push('findMessages: ' + String(err1))
  }

  try {
    var nowSecs = Math.floor(Date.now() / 1000)
    var recent = $app.findRecordsByFilter(
      'whatsapp_messages',
      'instance_name = {:n} && timestamp >= {:t}',
      '-timestamp',
      15,
      0,
      { n: instanceName, t: nowSecs - 7 * 86400 },
    )
    var dbRows = []
    for (var z = 0; z < recent.length; z++) {
      var t = recent[z].getInt('timestamp') || 0
      dbRows.push({
        message_id: recent[z].getString('message_id'),
        jid: recent[z].getString('remote_jid'),
        ts_iso: t > 0 ? new Date(t * 1000).toISOString() : null,
        gravado_em: recent[z].getString('created'),
      })
    }
    out.db = { total_7d_amostra: dbRows.length, rows: dbRows }
  } catch (err2) {
    out.errors.push('db: ' + String(err2))
  }

  return e.json(200, out)
})
