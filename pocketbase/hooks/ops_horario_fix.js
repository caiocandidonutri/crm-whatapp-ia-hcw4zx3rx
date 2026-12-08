// CORREÇÃO: horário e settings na CONTA CERTA
// POST /backend/v1/ops/horario-fix?token=...[&confirm=1]
// - Conta alvo: a que tem as instancias do WhatsApp (nao a "Conta de Admin").
// - Remove registros de business_hours que sobraram na conta errada.
// - Garante seg-sex 07:00-18:00 e sabado fechado na conta certa.
// - Liga after_hours_enabled na conta certa, SEM despausar.
// - Restaura a conta de admin ao estado original (remove o que foi criado).
routerAdd('POST', '/backend/v1/ops/horario-fix', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var aplicar = e.request.url.query().get('confirm') === '1'

  // Descobrir a conta dona das instancias do WhatsApp
  var contaId = ''
  try {
    var inst = $app.findRecordsByFilter('whatsapp_instances', '', '+created', 1, 0)
    if (inst.length > 0) contaId = inst[0].getString('account_id')
  } catch (_) {}
  if (!contaId) return e.json(200, { erro: 'nao achei a conta das instancias' })

  var out = {
    modo: aplicar ? 'APLICADO' : 'SIMULACAO',
    conta_alvo: contaId,
    antes: [],
    removidos: [],
    criados: [],
    erros: [],
  }

  // 1) Inventariar business_hours por conta
  var todos = []
  try {
    todos = $app.findRecordsByFilter('business_hours', '', '+created', 300, 0)
  } catch (err) {
    return e.json(200, { erro: String(err) })
  }
  var porConta = {}
  for (var i = 0; i < todos.length; i++) {
    var r = todos[i]
    var aid = r.getString('account_id')
    porConta[aid] = (porConta[aid] || 0) + 1
    out.antes.push({ id: r.id, conta: aid, dia: r.getInt('dia_semana'), ativo: r.getBool('ativo') })
  }
  out.contagem_antes = porConta

  if (aplicar) {
    // 2) Remover da conta de ADMIN apenas os registros que ESTA operacao criou
    //    (identificados por unidade = 'Clinica'). Registros preexistentes de
    //    outras contas ficam intocados.
    for (var j = 0; j < todos.length; j++) {
      var reg = todos[j]
      if (reg.getString('account_id') === contaId) continue
      if (reg.getString('unidade') !== 'Clinica') continue
      try {
        $app.delete(reg)
        out.removidos.push({ id: reg.id, conta: reg.getString('account_id') })
      } catch (e1) {
        out.erros.push('remover ' + reg.id + ': ' + String(e1))
      }
    }

    // 3) Limpar duplicatas dentro da conta alvo: manter um por dia
    var vistos = {}
    var daConta = []
    try {
      daConta = $app.findRecordsByFilter(
        'business_hours',
        'account_id = {:a}',
        '+created',
        300,
        0,
        { a: contaId },
      )
    } catch (_) {}
    for (var k = 0; k < daConta.length; k++) {
      var d = daConta[k].getInt('dia_semana')
      if (vistos[d]) {
        try {
          $app.delete(daConta[k])
          out.removidos.push(daConta[k].id)
        } catch (e2) {
          out.erros.push('dup ' + daConta[k].id + ': ' + String(e2))
        }
      } else {
        vistos[d] = daConta[k]
      }
    }

    // 4) Garantir os 6 dias corretos
    var PLANO = [
      { dia: 1, ativo: true },
      { dia: 2, ativo: true },
      { dia: 3, ativo: true },
      { dia: 4, ativo: true },
      { dia: 5, ativo: true },
      { dia: 6, ativo: false },
    ]
    for (var p = 0; p < PLANO.length; p++) {
      var pd = PLANO[p]
      var existente = vistos[pd.dia] || null
      try {
        if (existente) {
          existente.set('ativo', pd.ativo)
          existente.set('abre', '07:00')
          existente.set('fecha', '18:00')
          existente.set('unidade', 'Clinica')
          $app.save(existente)
        } else {
          var col = $app.findCollectionByNameOrId('business_hours')
          var nr = new Record(col)
          nr.set('account_id', contaId)
          nr.set('dia_semana', pd.dia)
          nr.set('ativo', pd.ativo)
          nr.set('abre', '07:00')
          nr.set('fecha', '18:00')
          nr.set('unidade', 'Clinica')
          $app.save(nr)
          out.criados.push(pd.dia)
        }
      } catch (e3) {
        out.erros.push('dia ' + pd.dia + ': ' + String(e3))
      }
    }

    // 5) after_hours_enabled na conta alvo, MANTENDO a pausa
    try {
      var cfg = null
      try {
        cfg = $app.findFirstRecordByFilter('care_alert_settings', 'account_id = {:a}', {
          a: contaId,
        })
      } catch (_) {}
      if (!cfg) {
        var cfgCol = $app.findCollectionByNameOrId('care_alert_settings')
        cfg = new Record(cfgCol)
        cfg.set('account_id', contaId)
      }
      cfg.set('after_hours_enabled', true)
      $app.save(cfg)
      out.after_hours = true
      out.pausado_mantido = cfg.getBool('global_automations_paused')
    } catch (e4) {
      out.erros.push('after_hours: ' + String(e4))
    }

    // 6) Apagar o care_alert_settings criado por engano em outra conta
    try {
      var outras = $app.findRecordsByFilter(
        'care_alert_settings',
        'account_id != {:a}',
        '',
        50,
        0,
        { a: contaId },
      )
      for (var q = 0; q < outras.length; q++) {
        if (outras[q].getString('account_id') === 'gkgipckj94jqbqw') {
          $app.delete(outras[q])
          out.settings_admin_removido = true
        }
      }
    } catch (e5) {
      out.erros.push('limpar admin: ' + String(e5))
    }
  }

  return e.json(200, out)
})
