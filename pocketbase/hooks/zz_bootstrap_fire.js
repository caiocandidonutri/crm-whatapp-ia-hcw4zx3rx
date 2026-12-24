/// <reference path="../pb_data/types.d.ts" />
// TEMPORÁRIO — apagar antes do commit. Dispara UM ciclo: POST interno na
// /backend/v1/ops/restart-r2412 às HH:MM do dia corrente (env R2412_FIRE_AT,
// formato HH:MM local do servidor/UTC). IGNORA travas de rodadas antigas
// (zz_trigger_done/done2) — esta rodada tem guard próprio (restart_r2412).
cronAdd('zz_r2412_fire', '* * * * *', () => {
  var fired = null
  try {
    fired = $app.findFirstRecordByFilter('sync_state', "key = 'zz_r2412_fired'", {})
  } catch (_) {}
  if (fired) return // já disparou nesta rodada — nada a fazer

  var alvo = ($os.getenv('R2412_FIRE_AT') || '').trim()
  if (!alvo) return // sem horário configurado — não faz nada
  var parts = alvo.split(':')
  var hh = parseInt(parts[0], 10)
  var mm = parts.length > 1 ? parseInt(parts[1], 10) : 0
  if (!isFinite(hh) || !isFinite(mm)) return
  var now = new Date()
  if (now.getUTCHours() !== hh || now.getUTCMinutes() !== mm) return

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
      url: baseUrl + '/backend/v1/ops/restart-r2412',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CRM-Token': token },
      body: JSON.stringify({}),
      timeout: 60,
    })
    console.log(
      '[zz_r2412_fire] POST restart-r2412 http=' +
        r.statusCode +
        ' body=' +
        JSON.stringify(r.json || {}).substring(0, 300),
    )
    if (r.statusCode === 200 || r.statusCode === 409) {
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
