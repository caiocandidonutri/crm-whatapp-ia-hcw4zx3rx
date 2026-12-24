/// <reference path="../pb_data/types.d.ts" />
// TEMPORÁRIO — apagar antes do commit. Dispara UM ciclo do mirror imediatamente
// (POST interno em /backend/v1/ops/mirror-run-once). Sem hora marcada: roda no
// 1º tick após o deploy, marca zz_r2412_fired e nunca mais dispara.
cronAdd('zz_r2412_fire', '* * * * *', () => {
  var fired = null
  try {
    fired = $app.findFirstRecordByFilter('sync_state', "key = 'zz_r2412_fired'", {})
  } catch (_) {}
  if (fired) return // já disparou nesta rodada — nada a fazer

  var baseUrl = ''
  var candWeb = ($secrets.get('PB_WEBHOOK_URL') || '').trim()
  var WEBHOOK_PATH = '/backend/v1/whatsapp/webhook'
  if (candWeb && candWeb.indexOf(WEBHOOK_PATH) >= 0) {
    baseUrl = candWeb.slice(0, candWeb.indexOf(WEBHOOK_PATH))
  } else {
    var candInst = ($secrets.get('PB_INSTANCE_URL') || '').trim()
    if (candInst && candInst.indexOf('http') === 0) baseUrl = candInst.replace(/\/+$/, '')
    else if (candWeb && candWeb.indexOf('http') === 0) baseUrl = candWeb.replace(/\/+$/, '')
  }
  if (!baseUrl) {
    console.log('[zz_r2412_fire] URL base ausente — retry no próximo minuto')
    return
  }
  var token = ($secrets.get('OPS_DIAG_TOKEN') || '').trim()
  try {
    var r = $http.send({
      url: baseUrl + '/backend/v1/ops/mirror-run-once',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CRM-Token': token },
      body: JSON.stringify({}),
      timeout: 150,
    })
    console.log(
      '[zz_r2412_fire] POST mirror-run-once http=' +
        r.statusCode +
        ' gravadas=' +
        ((r.json && r.json.recovery && r.json.recovery.gravadas_novas) || '?') +
        ' recebidas=' +
        ((r.json && r.json.recovery && r.json.recovery.recebidas) || '?'),
    )
    if (r.statusCode === 200) {
      var col = $app.findCollectionByNameOrId('sync_state')
      var recD = new Record(col)
      recD.set('key', 'zz_r2412_fired')
      recD.set('details', JSON.stringify({ http: r.statusCode, at: new Date().toISOString() }))
      $app.save(recD)
    }
  } catch (err) {
    console.log('[zz_r2412_fire] erro ' + String(err) + ' — retry no próximo minuto')
  }
})
