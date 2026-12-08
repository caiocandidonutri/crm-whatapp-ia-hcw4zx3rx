// CORREÇÃO DEFINITIVA DO HORÁRIO + SETTINGS
// POST /backend/v1/ops/horario-v2?token=...[&confirm=1]
//
// O que faz:
//  1. Conta-alvo = a dona das instâncias do WhatsApp (a do Caio).
//  2. Conta-alvo: seg-sex 07:00-18:00 ativo; sábado INATIVO; domingo sem registro.
//  3. Demais contas: restaura o padrão original (08:00-18:00, sábado 08:00-12:00,
//     unidade 'Global') — corrige o estrago feito pela rota anterior.
//  4. care_alert_settings: mantém UM registro por conta; conta-alvo com
//     after_hours_enabled=true e a pausa global INTACTA; demais voltam a false.
routerAdd('POST', '/backend/v1/ops/horario-v2', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var aplicar = e.request.url.query().get('confirm') === '1'

  var alvo = ''
  try {
    var inst = $app.findRecordsByFilter('whatsapp_instances', '', '+created', 1, 0)
    if (inst.length > 0) alvo = inst[0].getString('account_id')
  } catch (_) {}
  if (!alvo) return e.json(200, { erro: 'conta alvo nao encontrada' })

  var out = { modo: aplicar ? 'APLICADO' : 'SIMULACAO', conta_alvo: alvo, mudancas: [], erros: [] }

  // ---------- HORÁRIOS ----------
  var recs = []
  try {
    recs = $app.findRecordsByFilter('business_hours', '', '+account_id', 300, 0)
  } catch (err) {
    return e.json(200, { erro: String(err) })
  }

  for (var i = 0; i < recs.length; i++) {
    var r = recs[i]
    var aid = r.getString('account_id')
    var dia = r.getInt('dia_semana')
    var antes = {
      ativo: r.getBool('ativo'),
      abre: r.getString('abre'),
      fecha: r.getString('fecha'),
      unidade: r.getString('unidade'),
    }
    var novo = null

    if (aid === alvo) {
      // Segunda(1) a sexta(5) aberto 07-18; sabado(6) fechado; domingo(0) nao existe
      if (dia >= 1 && dia <= 5)
        novo = { ativo: true, abre: '07:00', fecha: '18:00', unidade: 'Clinica' }
      else if (dia === 6) novo = { ativo: false, abre: '07:00', fecha: '18:00', unidade: 'Clinica' }
    } else {
      // Restaura o padrao original das contas que nao sao do Caio
      if (dia >= 1 && dia <= 5)
        novo = { ativo: true, abre: '08:00', fecha: '18:00', unidade: 'Global' }
      else if (dia === 6) novo = { ativo: true, abre: '08:00', fecha: '12:00', unidade: 'Global' }
      else if (dia === 0) novo = { ativo: false, abre: '08:00', fecha: '18:00', unidade: 'Global' }
    }

    if (!novo) continue
    var mudou =
      antes.ativo !== novo.ativo ||
      antes.abre !== novo.abre ||
      antes.fecha !== novo.fecha ||
      antes.unidade !== novo.unidade
    if (!mudou) continue

    out.mudancas.push({ tipo: 'horario', conta: aid, dia: dia, de: antes, para: novo })
    if (!aplicar) continue
    try {
      r.set('ativo', novo.ativo)
      r.set('abre', novo.abre)
      r.set('fecha', novo.fecha)
      r.set('unidade', novo.unidade)
      $app.save(r)
    } catch (e1) {
      out.erros.push('horario dia ' + dia + ' (' + aid + '): ' + String(e1))
    }
  }

  // ---------- SETTINGS ----------
  var cfgs = []
  try {
    cfgs = $app.findRecordsByFilter('care_alert_settings', '', '+created', 100, 0)
  } catch (_) {}

  var porConta = {}
  for (var c = 0; c < cfgs.length; c++) {
    var cfg = cfgs[c]
    var ca = cfg.getString('account_id')
    if (!porConta[ca]) porConta[ca] = []
    porConta[ca].push(cfg)
  }

  for (var conta in porConta) {
    var lista = porConta[conta]
    // manter o mais antigo; apagar os duplicados
    for (var d = 1; d < lista.length; d++) {
      out.mudancas.push({ tipo: 'settings_duplicado', conta: conta, id: lista[d].id })
      if (aplicar) {
        try {
          $app.delete(lista[d])
        } catch (e2) {
          out.erros.push('apagar settings dup ' + lista[d].id + ': ' + String(e2))
        }
      }
    }
    var principal = lista[0]
    var deveAfter = conta === alvo
    if (principal.getBool('after_hours_enabled') !== deveAfter) {
      out.mudancas.push({
        tipo: 'after_hours',
        conta: conta,
        de: principal.getBool('after_hours_enabled'),
        para: deveAfter,
      })
      if (aplicar) {
        try {
          principal.set('after_hours_enabled', deveAfter)
          $app.save(principal)
        } catch (e3) {
          out.erros.push('after_hours ' + conta + ': ' + String(e3))
        }
      }
    }
  }

  // conta alvo sem registro de settings: criar
  if (!porConta[alvo]) {
    out.mudancas.push({ tipo: 'settings_criar', conta: alvo })
    if (aplicar) {
      try {
        var col = $app.findCollectionByNameOrId('care_alert_settings')
        var novoCfg = new Record(col)
        novoCfg.set('account_id', alvo)
        novoCfg.set('after_hours_enabled', true)
        novoCfg.set('global_automations_paused', true)
        $app.save(novoCfg)
      } catch (e4) {
        out.erros.push('criar settings: ' + String(e4))
      }
    }
  }

  return e.json(200, out)
})
