// DIAGNÓSTICO E CORREÇÃO DA CONTA DAS FICHAS
// GET  /backend/v1/ops/kb-contas?token=...              -> mostra por conta
// POST /backend/v1/ops/kb-contas?token=...[&confirm=1]  -> move para a conta do Caio
routerAdd('POST', '/backend/v1/ops/kb-contas', (e) => {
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

  var fichas = []
  try {
    fichas = $app.findRecordsByFilter('knowledge_base', '', '+account_id', 300, 0)
  } catch (err) {
    return e.json(200, { erro: String(err) })
  }

  var porConta = {}
  for (var i = 0; i < fichas.length; i++) {
    var a = fichas[i].getString('account_id') || '(vazio)'
    if (!porConta[a]) porConta[a] = { total: 0, aprovadas: 0, propostas: 0, arquivadas: 0 }
    porConta[a].total++
    var st = fichas[i].getString('status')
    if (st === 'aprovada') porConta[a].aprovadas++
    else if (st === 'proposta') porConta[a].propostas++
    else if (st === 'arquivada') porConta[a].arquivadas++
  }

  var out = {
    modo: aplicar ? 'APLICADO' : 'SIMULACAO',
    conta_alvo: alvo,
    por_conta: porConta,
    movidas: [],
    erros: [],
  }

  if (aplicar) {
    for (var j = 0; j < fichas.length; j++) {
      var f = fichas[j]
      if (f.getString('account_id') === alvo) continue
      try {
        f.set('account_id', alvo)
        $app.saveNoValidate(f)
        out.movidas.push(f.getString('titulo'))
      } catch (e1) {
        out.erros.push(f.getString('titulo') + ': ' + String(e1))
      }
    }
  }
  return e.json(200, out)
})
