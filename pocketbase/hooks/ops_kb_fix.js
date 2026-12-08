// CORREÇÃO DA MEMÓRIA CLÍNICA NA CONTA CERTA
// POST /backend/v1/ops/kb-fix?token=...[&confirm=1]
//
// Contexto do problema: as rotas antigas resolviam a conta com
// findFirstRecordByFilter('accounts','id != ""'), que devolvia a "Conta de Admin".
// Resultado: as 16 fichas novas foram criadas na conta de Admin e as aprovações
// também. A conta do Caio ficou com tudo arquivado.
//
// O que esta rota faz, na conta do Caio (dona das instâncias do WhatsApp):
//  1. Reativa (status = aprovada) todas as fichas arquivadas/propostas dela.
//  2. Copia para ela toda ficha aprovada que exista em outra conta e não exista
//     com o mesmo título.
//  3. Informa o total final.
routerAdd('POST', '/backend/v1/ops/kb-fix', (e) => {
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

  var out = {
    modo: aplicar ? 'APLICADO' : 'SIMULACAO',
    conta_alvo: alvo,
    reativadas: [],
    copiadas: [],
    erros: [],
  }

  var todas = []
  try {
    todas = $app.findRecordsByFilter('knowledge_base', '', '+titulo', 400, 0)
  } catch (err) {
    return e.json(200, { erro: String(err) })
  }

  // Separar por conta
  var daConta = []
  var titulosDaConta = {}
  var aprovadasEmOutras = []
  for (var i = 0; i < todas.length; i++) {
    var f = todas[i]
    if (f.getString('account_id') === alvo) {
      daConta.push(f)
      titulosDaConta[f.getString('titulo')] = true
    } else if (f.getString('status') === 'aprovada') {
      aprovadasEmOutras.push(f)
    }
  }

  // 1) Reativar as da conta alvo
  for (var j = 0; j < daConta.length; j++) {
    var r = daConta[j]
    if (r.getString('status') === 'aprovada') continue
    out.reativadas.push({ titulo: r.getString('titulo'), de: r.getString('status') })
    if (!aplicar) continue
    try {
      r.set('status', 'aprovada')
      $app.saveNoValidate(r)
    } catch (e1) {
      out.erros.push('reativar ' + r.getString('titulo') + ': ' + String(e1))
    }
  }

  // 2) Copiar as que faltam
  var jaCopiado = {}
  for (var k = 0; k < aprovadasEmOutras.length; k++) {
    var src = aprovadasEmOutras[k]
    var t = src.getString('titulo')
    if (titulosDaConta[t] || jaCopiado[t]) continue
    jaCopiado[t] = true
    out.copiadas.push(t)
    if (!aplicar) continue
    try {
      var col = $app.findCollectionByNameOrId('knowledge_base')
      var novo = new Record(col)
      novo.set('account_id', alvo)
      novo.set('categoria', src.getString('categoria'))
      novo.set('titulo', t)
      novo.set('pergunta', src.getString('pergunta'))
      novo.set('resposta', src.getString('resposta'))
      novo.set('fonte', src.getString('fonte'))
      novo.set('status', 'aprovada')
      novo.set('origem', src.getString('origem') || 'humano')
      $app.save(novo)
    } catch (e2) {
      out.erros.push('copiar ' + t + ': ' + String(e2))
    }
  }

  out.total_aprovadas_na_conta = $app.findRecordsByFilter(
    'knowledge_base',
    'account_id = {:a} && status = "aprovada"',
    '+titulo',
    300,
    0,
    { a: alvo },
  ).length

  return e.json(200, out)
})
