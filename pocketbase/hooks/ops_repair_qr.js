// RE-PAREAMENTO CONTROLADO — GET /backend/v1/ops/repair-qr?token=...&instance=...&logout=1
//
// Quando o socket do Baileys vira "zumbi" (connectionState 'open', mas nenhuma
// mensagem nova chega ao store da Evolution nem ao CRM), o restart não resolve:
// o pareamento está inválido do lado do WhatsApp. O único caminho é refazer o
// pareamento com um QR novo.
//
// Ordem:
//   1. POST /instance/logout   -> encerra a sessão no celular (NÃO apaga a
//      instância nem o histórico de mensagens no banco da Evolution).
//   2. GET  /instance/connect  -> devolve o QR novo (base64) para escanear.
//
// NUNCA chama /instance/delete. NUNCA apaga registro. NUNCA envia mensagem.
// O parâmetro logout=1 é obrigatório: sem ele a rota só relata o estado.
routerAdd('GET', '/backend/v1/ops/repair-qr', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  var q = e.request.url.query()
  var instanceName = q.get('instance') || 'instance_1794858668780'
  var doLogout = q.get('logout') === '1'

  var urlStr = ($secrets.get('EVOLUTION_API_URL') || '').trim()
  var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
  var baseUrl = urlStr.endsWith('/') ? urlStr.slice(0, -1) : urlStr
  var headers = { apikey: apiKey, 'Content-Type': 'application/json' }
  if (!baseUrl || !apiKey) return e.json(200, { success: false, error: 'evolution_config_missing' })

  var out = { instance: instanceName, logged_out: false, has_qr: false, steps: [] }

  function step(n, ok, d) {
    out.steps.push({ step: n, ok: ok, detail: d })
  }

  if (doLogout) {
    try {
      var lo = $http.send({
        url: baseUrl + '/instance/logout/' + instanceName,
        method: 'DELETE',
        headers: headers,
        timeout: 30,
      })
      out.logged_out = lo.statusCode >= 200 && lo.statusCode < 300
      step('logout', out.logged_out, {
        http: lo.statusCode,
        body: String(JSON.stringify(lo.json || {})).substring(0, 250),
      })
    } catch (err0) {
      step('logout', false, String(err0))
    }
    // Marca no banco local sem apagar nada
    try {
      var rec0 = $app.findFirstRecordByFilter('whatsapp_instances', 'instance_name = {:n}', {
        n: instanceName,
      })
      if (rec0) {
        rec0.set('status', 'qrcode')
        $app.saveNoValidate(rec0)
        step('status_local', true, 'marcado como qrcode')
      }
    } catch (_) {}
  }

  // Pede o QR novo
  try {
    var cn = $http.send({
      url: baseUrl + '/instance/connect/' + instanceName,
      method: 'GET',
      headers: headers,
      timeout: 30,
    })
    var j = cn.json || {}
    var b64 = j.base64 || (j.qrcode && j.qrcode.base64) || ''
    var code = j.code || (j.qrcode && j.qrcode.code) || ''
    out.has_qr = !!b64
    out.qr_base64 = b64
    out.pairing_code = j.pairingCode || ''
    out.qr_code_text = code ? String(code).substring(0, 120) : ''
    step('connect', cn.statusCode >= 200 && cn.statusCode < 300, {
      http: cn.statusCode,
      tem_qr: !!b64,
      state: j.instance && j.instance.state ? j.instance.state : null,
    })
  } catch (err1) {
    step('connect', false, String(err1))
  }

  // Guarda o QR no registro para o app também mostrar
  if (out.has_qr) {
    try {
      var rec = $app.findFirstRecordByFilter('whatsapp_instances', 'instance_name = {:n}', {
        n: instanceName,
      })
      if (rec) {
        rec.set('qrcode_base64', out.qr_base64)
        rec.set('qr_updated_at', new Date())
        rec.set('status', 'qrcode')
        $app.saveNoValidate(rec)
        step('qr_cache', true, 'salvo em qrcode_base64')
      }
    } catch (err2) {
      step('qr_cache', false, String(err2))
    }
  }

  $app.logger().info('ops_repair_qr', 'instance', instanceName, 'logout', doLogout)
  return e.json(200, out)
})
