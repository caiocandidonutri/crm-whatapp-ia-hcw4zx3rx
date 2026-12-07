// TESTE DE ESCRITA NA SESSÃO — GET /backend/v1/ops/socket-test?token=...&instance=...
// Pede à Evolution o "checkNumber" (só consulta, não abre conversa) e o
// sendPresence (composing) para um número da própria clínica. Se a sessão
// estiver sã, a Evolution responde 200; se o socket estiver zumbi, dá erro.
routerAdd('GET', '/backend/v1/ops/socket-test', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var q = e.request.url.query()
  var instanceName = q.get('instance') || 'instance_1794858668780'
  var number = q.get('number') || '553598030301'

  var urlStr = ($secrets.get('EVOLUTION_API_URL') || '').trim()
  var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
  var baseUrl = urlStr.endsWith('/') ? urlStr.slice(0, -1) : urlStr
  var headers = { apikey: apiKey, 'Content-Type': 'application/json' }
  var out = { instance: instanceName, results: [] }

  // 1. checkNumber — consulta se o número existe no WhatsApp (leitura)
  try {
    var r1 = $http.send({
      url: baseUrl + '/chat/whatsappNumbers/' + instanceName,
      method: 'POST',
      headers: headers,
      body: JSON.stringify({ numbers: [number] }),
      timeout: 20,
    })
    out.results.push({
      test: 'whatsappNumbers',
      http: r1.statusCode,
      body: String(JSON.stringify(r1.json || {})).substring(0, 400),
    })
  } catch (err1) {
    out.results.push({ test: 'whatsappNumbers', error: String(err1) })
  }

  // 2. sendPresence composing — escrita leve no socket, não entrega mensagem
  try {
    var r2 = $http.send({
      url: baseUrl + '/chat/sendPresence/' + instanceName,
      method: 'POST',
      headers: headers,
      body: JSON.stringify({ number: number, presence: 'composing' }),
      timeout: 20,
    })
    out.results.push({
      test: 'sendPresence',
      http: r2.statusCode,
      body: String(JSON.stringify(r2.json || {})).substring(0, 400),
    })
  } catch (err2) {
    out.results.push({ test: 'sendPresence', error: String(err2) })
  }

  // 3. fetchChats — leitura de chats (endpoint novo)
  try {
    var r3 = $http.send({
      url: baseUrl + '/chat/findChats/' + instanceName,
      method: 'GET',
      headers: headers,
      timeout: 20,
    })
    out.results.push({
      test: 'findChats',
      http: r3.statusCode,
      body: String(JSON.stringify(r3.json || {})).substring(0, 300),
    })
  } catch (err3) {
    out.results.push({ test: 'findChats', error: String(err3) })
  }

  return e.json(200, out)
})
