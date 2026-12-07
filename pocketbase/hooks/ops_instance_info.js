// REGISTRO COMPLETO DA INSTÂNCIA NA EVOLUTION — GET /backend/v1/ops/instance-info?token=...&instance=...
routerAdd('GET', '/backend/v1/ops/instance-info', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var q = e.request.url.query()
  var instanceName = q.get('instance') || 'instance_1794858668780'

  var urlStr = ($secrets.get('EVOLUTION_API_URL') || '').trim()
  var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
  var baseUrl = urlStr.endsWith('/') ? urlStr.slice(0, -1) : urlStr
  var headers = { apikey: apiKey, 'Content-Type': 'application/json' }
  if (!baseUrl || !apiKey) return e.json(200, { error: 'evolution_config_missing' })

  var out = { instance: instanceName, record: null, connection_state: null, error: null }

  try {
    var res = $http.send({
      url: baseUrl + '/instance/fetchInstances?instanceName=' + instanceName,
      method: 'GET',
      headers: headers,
      timeout: 20,
    })
    var j = res.json
    var arr = Array.isArray(j) ? j : j && j.instances ? j.instances : []
    for (var i = 0; i < arr.length; i++) {
      var it = arr[i] || {}
      var nm = it.name || it.instanceName || it.instance || ''
      if (nm === instanceName) {
        out.record = {
          name: nm,
          connectionStatus: it.connectionStatus || it.status || '',
          ownerJid: it.ownerJid || '',
          profileName: it.profileName || '',
          profilePicUrl: it.profilePicUrl ? 'sim' : '',
          createdAt: it.createdAt || '',
          updatedAt: it.updatedAt || '',
          disconnectionReasonCode: it.disconnectionReasonCode || '',
          disconnectionObject: it.disconnectionObject || '',
          disconnectionAt: it.disconnectionAt || '',
          wasConnected: it.wasConnected,
          _count: it._count || null,
        }
        break
      }
    }
  } catch (err1) {
    out.error = 'fetchInstances: ' + String(err1)
  }

  try {
    var cs = $http.send({
      url: baseUrl + '/instance/connectionState/' + instanceName,
      method: 'GET',
      headers: headers,
      timeout: 15,
    })
    out.connection_state = cs.json || cs.statusCode
  } catch (err2) {
    out.error = (out.error || '') + ' connectionState: ' + String(err2)
  }

  return e.json(200, out)
})
