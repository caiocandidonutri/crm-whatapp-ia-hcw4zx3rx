// REFAZ O REGISTRO LOCAL DA INSTÂNCIA — POST /backend/v1/ops/relink?token=...&instance=...
// O webhook marca outras instâncias como 'disconnected' quando uma conecta e,
// se o registro da instância real estiver com status errado, o painel some.
// Esta rota recria/atualiza o registro SEM apagar nada: usa a instância mais
// recente do banco para herdar user_id/account_id quando faltar.
routerAdd('POST', '/backend/v1/ops/relink', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var q = e.request.url.query()
  var instanceName = q.get('instance') || 'instance_1794858668780'
  var out = { instance: instanceName, created: false, updated: false, record: null, errors: [] }

  var rec = null
  try {
    rec = $app.findFirstRecordByFilter('whatsapp_instances', 'instance_name = {:n}', {
      n: instanceName,
    })
  } catch (_) {}

  if (!rec) {
    // Herda user/account da instância mais recente do banco (nunca inventa)
    var anyInst = []
    try {
      anyInst = $app.findRecordsByFilter('whatsapp_instances', '', '-updated', 5, 0)
    } catch (_) {}
    if (!anyInst || anyInst.length === 0) {
      out.errors.push('sem nenhuma instância no banco para herdar user/account')
      return e.json(200, out)
    }
    try {
      var col = $app.findCollectionByNameOrId('whatsapp_instances')
      rec = new Record(col)
      rec.set('instance_name', instanceName)
      rec.set('user_id', anyInst[0].getString('user_id'))
      var acc = anyInst[0].getString('account_id')
      if (acc) rec.set('account_id', acc)
      out.created = true
    } catch (errC) {
      out.errors.push('create: ' + String(errC))
      return e.json(200, out)
    }
  }

  try {
    rec.set('status', 'connected')
    rec.set('phone_number', '553598030301')
    // Auditoria de relink é reconfiguração, não evento de mensagem real:
    // só last_webhook_reconfigured_at (last_webhook_event_at é exclusivo
    // de messages.upsert no whatsapp_webhook.js).
    rec.set('last_webhook_reconfigured_at', new Date().toISOString().replace('T', ' '))
    $app.saveNoValidate(rec)
    out.updated = true
    out.record = {
      instance_name: rec.getString('instance_name'),
      status: rec.getString('status'),
      account_id: rec.getString('account_id'),
      user_id: rec.getString('user_id'),
    }
  } catch (errS) {
    out.errors.push('save: ' + String(errS))
  }

  $app.logger().info('ops_relink', 'instance', instanceName, 'created', out.created)
  return e.json(200, out)
})
