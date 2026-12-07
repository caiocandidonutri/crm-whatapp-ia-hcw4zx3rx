// COMPARAÇÃO "EVOLUTION vs BANCO" — SOMENTE LEITURA
// GET /backend/v1/ops/evolution-messages?token=...&instance=...&limit=20
// Lê /chat/findMessages na Evolution (fonte que o reparo automático usa) e
// lista as mensagens MAIS RECENTES, comparando com o que existe no banco.
// Não grava, não envia, não reinicia nada.
routerAdd('GET', '/backend/v1/ops/evolution-messages', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  var q = e.request.url.query()
  var instanceName = q.get('instance') || 'instance_1794858668780'
  var limit = parseInt(q.get('limit') || '20', 10)
  if (!limit || limit < 1 || limit > 100) limit = 20

  var out = { instance: instanceName, evolution: null, db: null, errors: [] }

  var urlStr = ($secrets.get('EVOLUTION_API_URL') || '').trim()
  var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
  var baseUrl = urlStr.endsWith('/') ? urlStr.slice(0, -1) : urlStr
  var headers = { apikey: apiKey, 'Content-Type': 'application/json' }
  if (!baseUrl || !apiKey) return e.json(200, { error: 'evolution_config_missing' })

  // 1. Mensagens mais recentes segundo a Evolution (ordem desc por timestamp)
  try {
    var rm = $http.send({
      url: baseUrl + '/chat/findMessages/' + instanceName,
      method: 'POST',
      headers: headers,
      body: JSON.stringify({
        where: { key: { remoteJid: { ne: 'status@broadcast' } } },
        limit: limit,
        page: 1,
        offset: 0,
        sort: 'messageTimestamp:desc',
      }),
      timeout: 30,
    })
    var payload = rm.json || {}
    var bucket = payload.messages && payload.messages.records ? payload.messages : null
    var arr = Array.isArray(bucket) ? bucket : Array.isArray(payload) ? payload : []
    var rows = []
    for (var i = 0; i < arr.length; i++) {
      var rec = arr[i] || {}
      var inner = rec.messages && rec.messages[0] ? rec.messages[0] : rec
      var key = inner.key || rec.key || {}
      var body = inner.message || {}
      var preview = ''
      if (typeof body === 'string') preview = body
      else if (body.conversation) preview = body.conversation
      else if (body.extendedTextMessage && body.extendedTextMessage.text)
        preview = body.extendedTextMessage.text
      else preview = '[' + Object.keys(body).join(',') + ']'
      var tsv = inner.messageTimestamp || rec.messageTimestamp || 0
      var tsNum = 0
      if (typeof tsv === 'number') tsNum = tsv
      else if (tsv && typeof tsv === 'object' && typeof tsv.low === 'number')
        tsNum = tsv.high ? tsv.high * 4294967296 + (tsv.low >>> 0) : tsv.low
      else if (typeof tsv === 'string') tsNum = parseInt(tsv, 10) || 0
      if (tsNum > 1e12) tsNum = Math.floor(tsNum / 1000)
      rows.push({
        id: key.id || '',
        jid: key.remoteJid || '',
        from_me: key.fromMe === true,
        ts_unix: tsNum,
        ts_iso: tsNum > 0 ? new Date(tsNum * 1000).toISOString() : null,
        preview: String(preview).substring(0, 80),
      })
    }
    rows.sort(function (a, b) {
      return b.ts_unix - a.ts_unix
    })
    out.evolution = {
      http: rm.statusCode,
      total_no_whatsapp: bucket && bucket.total ? bucket.total : arr.length,
      returned: arr.length,
      top: rows.slice(0, limit),
    }
  } catch (err1) {
    out.errors.push('findMessages: ' + String(err1))
  }

  // 2. O que o CRM tem gravado (últimos 7 dias)
  try {
    var nowSecs = Math.floor(Date.now() / 1000)
    var recent = $app.findRecordsByFilter(
      'whatsapp_messages',
      'instance_name = {:n} && timestamp >= {:t}',
      '-timestamp',
      limit,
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
    out.db = { count_7d: dbRows.length, top: dbRows }
  } catch (err2) {
    out.errors.push('db: ' + String(err2))
  }

  return e.json(200, out)
})
