// DIAGNÓSTICO DE CONTAS — GET /backend/v1/ops/contas?token=...
// Mostra as contas, qual tem a instancia do WhatsApp e quantos registros de
// care_alert_settings / business_hours cada uma tem. Somente leitura.
routerAdd('GET', '/backend/v1/ops/contas', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  var out = { contas: [], instancias: [], settings: [], horarios: 0, msgs_por_conta: [] }

  try {
    var accs = $app.findRecordsByFilter('accounts', '', '+name', 50, 0)
    for (var i = 0; i < accs.length; i++) {
      out.contas.push({ id: accs[i].id, nome: accs[i].getString('name') })
    }
  } catch (err) {
    out.err_acc = String(err)
  }

  try {
    var insts = $app.findRecordsByFilter('whatsapp_instances', '', '+instance_name', 50, 0)
    for (var j = 0; j < insts.length; j++) {
      out.instancias.push({
        nome: insts[j].getString('instance_name'),
        account_id: insts[j].getString('account_id'),
        status: insts[j].getString('status'),
      })
    }
  } catch (err2) {
    out.err_inst = String(err2)
  }

  try {
    var cfgs = $app.findRecordsByFilter('care_alert_settings', '', '+created', 50, 0)
    for (var k = 0; k < cfgs.length; k++) {
      out.settings.push({
        id: cfgs[k].id,
        account_id: cfgs[k].getString('account_id'),
        pausado: cfgs[k].getBool('global_automations_paused'),
        after_hours: cfgs[k].getBool('after_hours_enabled'),
      })
    }
  } catch (err3) {
    out.err_cfg = String(err3)
  }

  try {
    out.horarios = $app.findRecordsByFilter('business_hours', '', '+created', 200, 0).length
  } catch (_) {}

  return e.json(200, out)
})
