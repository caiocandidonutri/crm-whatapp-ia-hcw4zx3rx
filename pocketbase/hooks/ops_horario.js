// CONFIGURAR HORÁRIO COMERCIAL — POST /backend/v1/ops/horario?token=...[&confirm=1]
// Cria/atualiza a tabela business_hours: seg-sex 07:00-18:00, sab/dom fechados.
// Também liga after_hours_enabled (necessário para a resposta fora do horário).
// GET  -> mostra o estado atual sem alterar.
routerAdd('POST', '/backend/v1/ops/horario', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var aplicar = e.request.url.query().get('confirm') === '1'

  var accountId = ''
  try {
    var acc = $app.findFirstRecordByFilter('accounts', 'id != ""')
    if (acc) accountId = acc.id
  } catch (_) {}
  if (!accountId) return e.json(200, { erro: 'conta nao encontrada' })

  // 0=domingo .. 6=sabado
  var PLANO = [
    { dia: 0, ativo: false, abre: '07:00', fecha: '18:00' }, // domingo fechado
    { dia: 1, ativo: true, abre: '07:00', fecha: '18:00' },
    { dia: 2, ativo: true, abre: '07:00', fecha: '18:00' },
    { dia: 3, ativo: true, abre: '07:00', fecha: '18:00' },
    { dia: 4, ativo: true, abre: '07:00', fecha: '18:00' },
    { dia: 5, ativo: true, abre: '07:00', fecha: '18:00' },
    { dia: 6, ativo: false, abre: '07:00', fecha: '18:00' }, // sabado fechado
  ]

  var out = {
    modo: aplicar ? 'APLICADO' : 'SIMULACAO',
    criados: 0,
    atualizados: 0,
    dias: [],
    erros: [],
  }

  for (var i = 0; i < PLANO.length; i++) {
    var p = PLANO[i]
    var existe = null
    try {
      existe = $app.findFirstRecordByFilter(
        'business_hours',
        'account_id = {:aid} && dia_semana = {:d}',
        { aid: accountId, d: p.dia },
      )
    } catch (_) {}

    out.dias.push({ dia: p.dia, ativo: p.ativo, abre: p.abre, fecha: p.fecha, existia: !!existe })
    if (!aplicar) continue

    try {
      if (existe) {
        existe.set('ativo', p.ativo)
        existe.set('abre', p.abre)
        existe.set('fecha', p.fecha)
        existe.set('unidade', 'Clinica')
        $app.save(existe)
        out.atualizados++
      } else {
        var col = $app.findCollectionByNameOrId('business_hours')
        var r = new Record(col)
        r.set('account_id', accountId)
        r.set('dia_semana', p.dia)
        r.set('ativo', p.ativo)
        r.set('abre', p.abre)
        r.set('fecha', p.fecha)
        r.set('unidade', 'Clinica')
        $app.save(r)
        out.criados++
      }
    } catch (err) {
      out.erros.push('dia ' + p.dia + ': ' + String(err))
    }
  }

  // Ligar a resposta de fora do horário
  if (aplicar) {
    try {
      var cfg = $app.findFirstRecordByFilter('care_alert_settings', 'account_id = {:aid}', {
        aid: accountId,
      })
      if (cfg) {
        cfg.set('after_hours_enabled', true)
        $app.save(cfg)
        out.after_hours_enabled = true
      }
    } catch (err2) {
      out.erros.push('after_hours: ' + String(err2))
    }
  }

  return e.json(200, out)
})
