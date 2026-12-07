// COMPARAÇÃO "EVOLUTION vs BANCO" — SOMENTE LEITURA
// GET /backend/v1/ops/evolution-messages?token=...[&instance=...][&days=2]
// Lê /chat/findChats e /chat/findMessages na Evolution e mostra o que existe
// do lado do WhatsApp (mesma fonte que o reparo automático usa). Não grava,
// não envia, não reinicia nada.
routerAdd('GET', '/backend/v1/ops/evolution-messages', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  var q = e.request.url.query()
  var instanceName = q.get('instance') || 'instance_1794858668780'
  var out = { instance: instanceName, chats: null, messages: null, errors: [], db_compare: null }

  var urlStr = ($secrets.get('EVOLUTION_API_URL') || '').trim()
  var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
  var baseUrl = urlStr.endsWith('/') ? urlStr.slice(0, -1) : urlStr
  var headers = { apikey: apiKey, 'Content-Type': 'application/json' }

  if (!baseUrl || !apiKey) {
    return e.json(200, { error: 'evolution_config_missing' })
  }

  // 1. Chats recentes conforme a Evolution
  try {
    var rc = $http.send({
      url: baseUrl + '/chat/findChats/' + instanceName,
      method: 'GET',
      headers: headers,
      timeout: 25,
    })
    var cj = rc.json
    if (Array.isArray(cj)) {
      var list = []
      for (var i = 0; i < cj.length; i++) {
        var ch = cj[i] || {}
        var ts = ch.updatedAt || ch.lastMessageTimestamp || ''
        list.push({
          jid: ch.remoteJid || (ch.id && ch.id.remote) || ch.jid || '',
          name: ch.name || ch.pushName || '',
          last_ts: String(ts),
        })
      }
      list.sort(function (a, b) {
        return String(b.last_ts).localeCompare(String(a.last_ts))
      })
      out.chats = { status: rc.statusCode, total: list.length, top: list.slice(0, 15) }
    } else {
      out.chats = { status: rc.statusCode, raw: String(JSON.stringify(cj)).substring(0, 400) }
    }
  } catch (err1) {
    out.errors.push('findChats: ' + String(err1))
  }

  // 2. Mensagens recentes conforme a Evolution
  try {
    var rm = $http.send({
      url: baseUrl + '/chat/findMessages/' + instanceName,
      method: 'POST',
      headers: headers,
      body: JSON.stringify({ where: {}, limit: 30, page: 1 }),
      timeout: 30,
    })
    var mj = rm.json
    var arr = null
    if (Array.isArray(mj)) arr = mj
    else if (mj && mj.messages && Array.isArray(mj.messages)) arr = mj.messages
    else if (mj && mj.records && Array.isArray(mj.records)) arr = mj.records
    if (arr) {
      var rows = []
      for (var k = 0; k < arr.length; k++) {
        var m = arr[k] || {}
        var msg = m.message && m.message[0] ? m.message[0] : m.message || {}
        rows.push({
          id: (m.key && m.key.id) || m.id || '',
          jid: (m.key && m.key.remoteJid) || m.remoteJid || '',
          from_me: m.key ? !!m.key.fromMe : null,
          ts: String(m.messageTimestamp || ''),
          preview: String(
            (msg.conversation || '') +
              (msg.extendedTextMessage ? msg.extendedTextMessage.text : ''),
          ).substring(0, 60),
        })
      }
      rows.sort(function (a, b) {
        return Number(b.ts) - Number(a.ts)
      })
      out.messages = { status: rm.statusCode, total: arr.length, top: rows.slice(0, 15) }
    } else {
      out.messages = { status: rm.statusCode, raw: String(JSON.stringify(mj)).substring(0, 400) }
    }
  } catch (err2) {
    out.errors.push('findMessages: ' + String(err2))
  }

  // 3. O que o banco tem de hoje (para comparar)
  try {
    var nowSecs = Math.floor(Date.now() / 1000)
    var todayStart = new Date()
    todayStart.setUTCHours(0, 0, 0, 0)
    var todayIso = todayStart.toISOString().replace('T', ' ').substring(0, 19)
    var recent = $app.findRecordsByFilter(
      'whatsapp_messages',
      'instance_name = {:n} && timestamp >= {:t}',
      '-timestamp',
      10,
      0,
      { n: instanceName, t: nowSecs - 2 * 86400 },
    )
    var dbRows = []
    for (var z = 0; z < recent.length; z++) {
      dbRows.push({
        id: recent[z].getString('message_id'),
        jid: recent[z].getString('remote_jid'),
        ts: new Date((recent[z].getInt('timestamp') || 0) * 1000).toISOString(),
        created: recent[z].getString('created'),
      })
    }
    out.db_compare = { last_48h_count_sample: dbRows.length, rows: dbRows }
  } catch (err3) {
    out.errors.push('db: ' + String(err3))
  }

  return e.json(200, out)
})
