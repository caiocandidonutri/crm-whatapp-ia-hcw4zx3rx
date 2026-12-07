// PROBE DO PAREAMENTO — GET /backend/v1/ops/connect?token=...&instance=...
// Chama GET /instance/connect/{name} na Evolution e devolve SE veio um QR novo
// (o que significa que o pareamento caiu) ou não. Não faz logout, não apaga,
// não desconecta. Serve só para saber se é preciso escanear o QR de novo.
routerAdd('GET', '/backend/v1/ops/connect', (e) => {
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

  var out = { instance: instanceName, has_qr: false, pair_number: null, raw_keys: [], error: null }

  try {
    var res = $http.send({
      url: baseUrl + '/instance/connect/' + instanceName,
      method: 'GET',
      headers: headers,
      timeout: 20,
    })
    var j = res.json || {}
    out.http = res.statusCode
    out.raw_keys = Object.keys(j)
    if (j.base64) out.has_qr = true
    if (j.qrcode && j.qrcode.base64) out.has_qr = true
    if (j.pairingCode) out.pair_number = j.pairingCode
    if (j.instance && j.instance.state) out.state = j.instance.state
    if (j.instance && j.instance.wuid) out.wuid = j.instance.wuid
    if (j.instance && j.instance.profileName) out.profileName = j.instance.profileName
  } catch (err) {
    out.error = String(err)
  }

  return e.json(200, out)
})
