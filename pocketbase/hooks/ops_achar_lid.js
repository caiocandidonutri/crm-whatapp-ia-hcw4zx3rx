// DESCOBRE O @lid DO NUMERO DE TESTE — GET /backend/v1/ops/achar-lid?token=...&numero=553599716747
// O WhatsApp novo entrega mensagens de contatos com identificador @lid em vez
// do número. Aqui descobrimos qual @lid corresponde ao número de teste, para
// colocar os DOIS na lista do modo de teste.
routerAdd('GET', '/backend/v1/ops/achar-lid', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var numero = String(e.request.url.query().get('numero') || '553599716747')
  var out = { numero: numero, lids: [], candidatos: [] }

  // 1) No banco: conversas e mensagens que contenham o número ou um @lid recente
  try {
    var convs = $app.findRecordsByFilter('conversations', '', '-updated', 200, 0)
    for (var i = 0; i < convs.length; i++) {
      var jid = convs[i].getString('remote_jid') || ''
      var nome = convs[i].getString('contact_name') || ''
      if (jid.indexOf(numero) !== -1) {
        out.lids.push({
          origem: 'conversa',
          jid: jid,
          nome: nome,
          ai: convs[i].getBool('ai_enabled'),
        })
      } else if (nome && nome.toLowerCase().indexOf('caio') !== -1) {
        out.candidatos.push({ origem: 'conversa-caio', jid: jid, nome: nome })
      }
    }
  } catch (err) {
    out.erro_conv = String(err)
  }

  // 2) Nas mensagens recentes: procura um @lid cujo conteúdo seja do Caio
  try {
    var msgs = $app.findRecordsByFilter('whatsapp_messages', 'from_me = false', '-timestamp', 80, 0)
    var vistos = {}
    for (var m = 0; m < msgs.length; m++) {
      var j = msgs[m].getString('remote_jid') || ''
      if (j.indexOf('@lid') !== -1 && !vistos[j]) {
        vistos[j] = true
        out.lids.push({
          origem: 'mensagem',
          jid: j,
          txt: (msgs[m].getString('content') || '').substring(0, 40),
          ts: msgs[m].getInt('timestamp'),
        })
      }
    }
  } catch (err2) {
    out.erro_msgs = String(err2)
  }

  // 3) Pergunta à Evolution se sabe o lid do número
  try {
    var apiUrl = ($secrets.get('EVOLUTION_API_URL') || '').replace(/\/$/, '')
    var apiKey = $secrets.get('EVOLUTION_API_KEY') || ''
    var res = $http.send({
      url: apiUrl + '/chat/whatsappNumbers/instance_1794858668780',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: apiKey },
      body: JSON.stringify({ numbers: [numero] }),
      timeout: 40,
    })
    var b = String(res.body || '')
    if (/^[0-9,\s]+$/.test(b) && b.indexOf(',') !== -1) {
      var arr = b.split(',').map(function (x) {
        return parseInt(x, 10)
      })
      var s = ''
      for (var k = 0; k < arr.length; k++) s += String.fromCharCode(arr[k])
      b = s
    }
    out.evolution = b.substring(0, 400)
    out.evolution_http = res.statusCode
  } catch (err3) {
    out.erro_evo = String(err3)
  }

  return e.json(200, out)
})
