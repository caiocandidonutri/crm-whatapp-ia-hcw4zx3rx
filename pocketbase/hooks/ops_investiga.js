// INVESTIGAÇÃO DO RECEBIMENTO — GET /backend/v1/ops/investiga?token=...
// Só leitura. Compara o que a Evolution diz, o que o banco diz, e o que está
// configurado no webhook. Não altera nada.
routerAdd('GET', '/backend/v1/ops/investiga', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  var apiUrl = ($secrets.get('EVOLUTION_API_URL') || '').replace(/\/$/, '')
  var apiKey = $secrets.get('EVOLUTION_API_KEY') || ''
  var inst = 'instance_1794858668780'
  var out = {}

  // 1) O que a Evolution diz da instancia
  try {
    var r1 = $http.send({
      url: apiUrl + '/instance/fetchInstances?instanceName=' + inst,
      method: 'GET',
      headers: { apikey: apiKey },
      timeout: 25,
    })
    out.evolution_instancia = r1.json || r1.body
  } catch (e1) {
    out.erro_evolution = String(e1)
  }

  // 2) Webhook configurado
  try {
    var r2 = $http.send({
      url: apiUrl + '/webhook/find/' + inst,
      method: 'GET',
      headers: { apikey: apiKey },
      timeout: 25,
    })
    out.webhook = r2.json || r2.body
  } catch (e2) {
    out.erro_webhook = String(e2)
  }

  // 3) Registro local
  try {
    var loc = $app.findFirstRecordByFilter('whatsapp_instances', 'instance_name = {:n}', {
      n: inst,
    })
    out.banco = {
      status: loc.getString('status'),
      telefone: loc.getString('phone_number'),
      ultimo_evento: String(loc.get('last_webhook_event_at')),
      atualizado: String(loc.get('updated')),
      user_id: loc.getString('user_id'),
      account_id: loc.getString('account_id'),
    }
  } catch (e3) {
    out.erro_banco = String(e3)
  }

  // 4) Últimas mensagens gravadas por minuto (para ver se algo entra)
  try {
    var ult = $app.findRecordsByFilter('whatsapp_messages', '', '-created', 5, 0)
    out.ultimas_gravadas = ult.map(function (m) {
      return {
        criado: String(m.get('created')),
        de_mim: m.getBool('from_me'),
        inst: m.getString('instance_name'),
        jid: m.getString('remote_jid').substring(0, 25),
        txt: m.getString('content').substring(0, 40),
      }
    })
  } catch (e4) {
    out.erro_msgs = String(e4)
  }

  // 5) A instancia do teste existe na Evolution?
  try {
    var r5 = $http.send({
      url: apiUrl + '/instance/connectionState/' + inst,
      method: 'GET',
      headers: { apikey: apiKey },
      timeout: 25,
    })
    out.connection_state = r5.json || r5.body
  } catch (e5) {
    out.erro_state = String(e5)
  }

  return e.json(200, out)
})
