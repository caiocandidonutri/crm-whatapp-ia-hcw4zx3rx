// TESTE DE ENVIO REAL — GET /backend/v1/ops/teste-envio?token=...
// Manda uma mensagem de verdade para o número de teste e informa o resultado.
// Serve só para provar se a instância está enviando.
routerAdd('GET', '/backend/v1/ops/teste-envio', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var numero = String(e.request.url.query().get('numero') || '553599716747')
  var texto = String(e.request.url.query().get('texto') || 'Teste de envio do sistema (ignorar).')
  var out = { numero: numero }

  var apiUrl = ($secrets.get('EVOLUTION_API_URL') || '').replace(/\/$/, '')
  var apiKey = $secrets.get('EVOLUTION_API_KEY') || ''
  var inst = 'instance_1794858668780'

  try {
    var res = $http.send({
      url: apiUrl + '/message/sendText/' + inst,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: apiKey },
      body: JSON.stringify({ number: numero, text: texto }),
      timeout: 40,
    })
    out.http = res.statusCode
    var body = String(res.body || '')
    if (/^[0-9,\s]+$/.test(body) && body.indexOf(',') !== -1) {
      var arr = body.split(',').map(function (x) {
        return parseInt(x, 10)
      })
      var s = ''
      for (var i = 0; i < arr.length; i++) s += String.fromCharCode(arr[i])
      body = s
    }
    out.resposta = body.substring(0, 400)
  } catch (err) {
    out.erro = String(err)
  }

  return e.json(200, out)
})
