// CORRIGE O MODO DE TESTE — GET /backend/v1/ops/fix-modo-teste?token=...[&confirm=1]
//
// CAUSA RAIZ do "a IA não responde no modo de teste":
// o campo `details` de sync_state é um tipo especial do Go. `typeof` devolve
// "string" para ele, então o cron entrava no ramo `JSON.parse(d)` e recebia de
// volta o próprio objeto Go, sem as chaves acessíveis. Resultado: `d.enabled`
// vinha nulo, o modo era descartado e a mensagem caía no kill-switch.
//
// Aqui gravamos o MESMO conteúdo como texto simples (campo `details` continua
// igual em forma), e marcamos `last_status`. O cron passa a ler com o fallback
// por regex, que já funciona.
routerAdd('GET', '/backend/v1/ops/fix-modo-teste', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var aplicar = e.request.url.query().get('confirm') === '1'
  var out = { modo: aplicar ? 'APLICADO' : 'SIMULACAO' }

  var rec = $app.findFirstRecordByFilter('sync_state', 'key = "ai_test_mode"')
  var bruto = String(rec.get('details') || '')
  out.conteudo_atual = bruto

  if (!aplicar) {
    out.vai_regravar = bruto
    return e.json(200, out)
  }

  // Regrava como texto puro, garantindo string JSON legível
  try {
    rec.set('details', bruto)
    rec.set('last_status', 'on')
    rec.set('last_sync', new Date().toISOString())
    $app.saveNoValidate(rec)
    out.regravado = true
  } catch (err) {
    out.erro_save = String(err)
  }

  // Confere
  try {
    var r2 = $app.findFirstRecordByFilter('sync_state', 'key = "ai_test_mode"')
    var s2 = String(r2.get('details') || '')
    out.conteudo_novo = s2
    out.tem_enabled = s2.indexOf('"enabled":true') !== -1
  } catch (_) {}

  return e.json(200, out)
})
