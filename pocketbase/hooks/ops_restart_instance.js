// AÇÃO CONTROLADA: reiniciar a sessão do WhatsApp na Evolution API.
// POST /backend/v1/ops/restart-instance?token=...&instance=...
//
// Usa POST /instance/restart/{name} — NÃO faz logout e NÃO despareia o celular
// (é exatamente o que o cron whatsapp_real_session_repair já faz sozinho para
// sair de "socket zumbi": connectionState 'open' mas nenhuma mensagem chega).
// Não envia mensagem a contato e não apaga registro nenhum.
routerAdd('POST', '/backend/v1/ops/restart-instance', (e) => {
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
  if (!baseUrl || !apiKey) return e.json(200, { success: false, error: 'evolution_config_missing' })

  var out = { instance: instanceName, steps: [] }

  function step(name, ok, detail) {
    out.steps.push({ step: name, ok: ok, detail: detail })
  }

  // 1. Estado antes
  try {
    var b = $http.send({
      url: baseUrl + '/instance/connectionState/' + instanceName,
      method: 'GET',
      headers: headers,
      timeout: 15,
    })
    step('estado_antes', true, b.json || b.statusCode)
  } catch (err0) {
    step('estado_antes', false, String(err0))
  }

  // 2. Restart (mantém o pareamento; só reabre o socket)
  var restartRes = null
  try {
    restartRes = $http.send({
      url: baseUrl + '/instance/restart/' + instanceName,
      method: 'POST',
      headers: headers,
      body: JSON.stringify({}),
      timeout: 45,
    })
    step('restart', restartRes.statusCode >= 200 && restartRes.statusCode < 300, {
      http: restartRes.statusCode,
      body: String(JSON.stringify(restartRes.json || {})).substring(0, 300),
    })
  } catch (err1) {
    step('restart', false, String(err1))
  }

  // 3. Estado depois
  try {
    var a = $http.send({
      url: baseUrl + '/instance/connectionState/' + instanceName,
      method: 'GET',
      headers: headers,
      timeout: 15,
    })
    step('estado_depois', true, a.json || a.statusCode)
  } catch (err2) {
    step('estado_depois', false, String(err2))
  }

  // 4. Marca no banco local (auditoria, sem apagar nada)
  try {
    var rec = $app.findFirstRecordByFilter('whatsapp_instances', 'instance_name = {:n}', {
      n: instanceName,
    })
    if (rec) {
      rec.set('last_instance_restart_at', new Date().toISOString().replace('T', ' '))
      $app.saveNoValidate(rec)
      step('registro_local', true, 'last_instance_restart_at atualizado')
    }
  } catch (err3) {
    step('registro_local', false, String(err3))
  }

  $app.logger().info('ops_restart_instance', 'instance', instanceName)
  return e.json(200, { success: true, result: out })
})
