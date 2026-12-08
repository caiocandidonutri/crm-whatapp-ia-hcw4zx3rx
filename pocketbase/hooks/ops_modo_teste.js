// MODO DE TESTE — controle
// POST /backend/v1/ops/modo-teste?token=...[&confirm=1][&off=1]
//   liga (ou desliga com off=1) o modo de teste.
// GET  /backend/v1/ops/modo-teste?token=...   -> mostra o estado
//
// COMO FUNCIONA
// Grava em sync_state (key = 'ai_test_mode'):
//   { enabled: true, jids: ['553599716747@s.whatsapp.net'], expires_at: <iso> }
//
// Com o modo ligado, o cron responde SOMENTE para os JIDs da lista, mesmo com o
// kill-switch global pausado. Nenhum outro contato recebe nada. Expira sozinho.
routerAdd('POST', '/backend/v1/ops/modo-teste', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var q = e.request.url.query()
  var aplicar = q.get('confirm') === '1'
  var desligar = q.get('off') === '1'

  var body = {}
  try {
    body = e.requestInfo().body || {}
  } catch (_) {}
  var jids = body.jids || ['553599716747@s.whatsapp.net']
  var minutos = parseInt(body.minutos || '180', 10)

  function achar() {
    try {
      return $app.findFirstRecordByFilter('sync_state', 'key = "ai_test_mode"')
    } catch (_) {
      return null
    }
  }

  var out = { modo: aplicar ? 'APLICADO' : 'SIMULACAO', desligar: desligar }

  if (!aplicar) {
    var atual0 = achar()
    out.atual = atual0 ? atual0.get('details') : null
    out.vai_gravar = desligar ? { enabled: false } : { enabled: true, jids: jids, minutos: minutos }
    return e.json(200, out)
  }

  var rec = achar()
  if (!rec) {
    var col = $app.findCollectionByNameOrId('sync_state')
    rec = new Record(col)
    rec.set('key', 'ai_test_mode')
  }

  if (desligar) {
    rec.set('details', { enabled: false })
    rec.set('last_status', 'off')
  } else {
    var expira = new Date(Date.now() + minutos * 60 * 1000).toISOString()
    rec.set('details', { enabled: true, jids: jids, expires_at: expira })
    rec.set('last_status', 'on')
  }
  rec.set('last_sync', new Date().toISOString())
  $app.saveNoValidate(rec)

  out.gravado = rec.get('details')
  return e.json(200, out)
})

routerAdd('GET', '/backend/v1/ops/modo-teste', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var out = { estado: null }
  try {
    var rec = $app.findFirstRecordByFilter('sync_state', 'key = "ai_test_mode"')
    out.estado = rec.get('details')
  } catch (_) {}
  return e.json(200, out)
})
