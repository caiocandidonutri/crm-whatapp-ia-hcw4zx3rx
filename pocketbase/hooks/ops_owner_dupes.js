// QUEM MAIS USA O MESMO NÚMERO — GET /backend/v1/ops/owner-dupes?token=...&owner=553598030301
routerAdd('GET', '/backend/v1/ops/owner-dupes', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var owner = e.request.url.query().get('owner') || '553598030301'

  var urlStr = ($secrets.get('EVOLUTION_API_URL') || '').trim()
  var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
  var baseUrl = urlStr.endsWith('/') ? urlStr.slice(0, -1) : urlStr
  var headers = { apikey: apiKey, 'Content-Type': 'application/json' }

  var out = { owner: owner, matches: [], open_count: 0, error: null }
  try {
    var res = $http.send({
      url: baseUrl + '/instance/fetchInstances',
      method: 'GET',
      headers: headers,
      timeout: 20,
    })
    var j = res.json
    var arr = Array.isArray(j) ? j : j && j.instances ? j.instances : []
    for (var i = 0; i < arr.length; i++) {
      var it = arr[i] || {}
      var oj = String(it.ownerJid || '')
      var st = String(it.connectionStatus || it.status || '')
      if (oj.indexOf(owner) === 0) {
        out.matches.push({
          name: it.name || it.instanceName || '',
          status: st,
          owner: oj,
          profileName: it.profileName || '',
          updatedAt: it.updatedAt || '',
          msgs: it._count && it._count.Message ? it._count.Message : null,
        })
        if (st === 'open') out.open_count++
      }
    }
  } catch (err) {
    out.error = String(err)
  }
  return e.json(200, out)
})
