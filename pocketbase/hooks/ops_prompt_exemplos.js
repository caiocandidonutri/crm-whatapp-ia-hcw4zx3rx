// INJETAR BLOCO DE EXEMPLOS REAIS NO PROMPT
// POST /backend/v1/ops/prompt-exemplos?token=...[&confirm=1]
// Body JSON: { "bloco": "<texto>", "substituir_secao2": false }
// Idempotente: remove o bloco anterior antes de inserir o novo.
routerAdd('POST', '/backend/v1/ops/prompt-exemplos', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var aplicar = e.request.url.query().get('confirm') === '1'

  var body = {}
  try {
    body = e.requestInfo().body || {}
  } catch (_) {}
  var bloco = String(body.bloco || '')
  if (!bloco) return e.json(400, { erro: 'body.bloco vazio' })

  var agente = null
  try {
    agente = $app.findFirstRecordByFilter('ai_agents', 'name = "Fabiana IA"')
  } catch (_) {
    return e.json(200, { erro: 'agente nao encontrado' })
  }
  var atual = agente.getString('system_prompt')

  var SEP = '═══════════════════════════════════════════════════════════════════\n'
  var MARCA_INI = '═══ 2.1 EXEMPLOS REAIS DE ATENDIMENTO'
  var MARCA_FIM = '═══ FIM DOS EXEMPLOS ═══'

  // Remove bloco anterior, se houver
  var base = atual
  var removeu = false
  var posIni = base.indexOf(MARCA_INI)
  if (posIni >= 0) {
    var posFim = base.indexOf(MARCA_FIM)
    if (posFim > posIni) {
      base = base.substring(0, posIni) + base.substring(posFim + MARCA_FIM.length)
      base = base.replace(/^\n+/, '')
      removeu = true
    }
  }

  // Insere antes da secao 3
  var pos3 = base.indexOf(SEP + '3.')
  if (pos3 < 0) return e.json(200, { erro: 'secao 3 nao encontrada', tamanho_antes: atual.length })

  var novo = base.substring(0, pos3) + bloco + '\n\n' + base.substring(pos3)

  var out = {
    modo: aplicar ? 'APLICADO' : 'SIMULACAO',
    removeu_bloco_anterior: removeu,
    tamanho_antes: atual.length,
    tamanho_bloco: bloco.length,
    tamanho_depois: novo.length,
  }

  if (novo.length > 50000) {
    out.erro = 'passaria do limite de 50000 chars do campo'
    return e.json(200, out)
  }

  if (aplicar) {
    try {
      agente.set('system_prompt', novo)
      $app.save(agente)
      out.salvo = true
    } catch (err) {
      out.erro = String(err)
    }
  }
  return e.json(200, out)
})
