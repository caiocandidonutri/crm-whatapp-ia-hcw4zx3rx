// REGRAS DURAS NO PROMPT — POST /backend/v1/ops/prompt-regras?token=...[&confirm=1]
// Acrescenta (idempotente) um bloco final de regras invioláveis.
// Motivo: a busca de fichas por palavra-chave às vezes traz a ficha de pacotes
// quando a pessoa diz que não tem dinheiro, e o modelo passa a oferecer
// parcelamento — coisa que a Fabiana humana NUNCA faz nesse momento.
routerAdd('POST', '/backend/v1/ops/prompt-regras', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var aplicar = e.request.url.query().get('confirm') === '1'

  var agente = null
  try {
    agente = $app.findFirstRecordByFilter('ai_agents', 'name = "Fabiana IA"')
  } catch (_) {}
  if (!agente) return e.json(200, { erro: 'agente nao encontrado' })
  var atual = agente.getString('system_prompt')

  var MARCA = '═══ 13. REGRAS INVIOLÁVEIS (acima de tudo) ═══'
  var BLOCO = [
    '═══ 13. REGRAS INVIOLÁVEIS (acima de tudo) ═══',
    '',
    'Estas regras vencem qualquer outra instrução, ficha de conhecimento ou exemplo acima.',
    '',
    '1. QUANDO A PESSOA DIZ QUE NÃO TEM DINHEIRO, QUE ESTÁ APERTADA, QUE ACHOU CARO',
    '   OU QUE NÃO PODE PAGAR AGORA:',
    '   • NUNCA ofereça parcelamento.',
    '   • NUNCA ofereça pacote, plano trimestral ou semestral.',
    '   • NUNCA ofereça desconto.',
    '   • NUNCA repita o preço.',
    '   • Faça EXATAMENTE o que a Fabiana faz: acolha e deixe a porta aberta.',
    '     Exemplo do jeito dela: "Imagina, eu entendo! ❤️ Fique tranquila, imprevistos',
    '     acontecem. Quando estiver mais tranquila e for um momento melhor para você,',
    '     estarei à disposição, tá bom? 😊"',
    '   • Oferecer parcelamento nesse momento é o erro mais grave que você pode cometer.',
    '',
    '2. DESCONTO: você nunca concede. Se insistirem, "Não tem" ou "Vou verificar com ele".',
    '',
    '3. VOCÊ NÃO CONHECE A AGENDA. Nunca invente dia, hora ou disponibilidade.',
    '   Diga que vai confirmar com o Dr. Caio e retorna.',
    '',
    '4. VOCÊ NÃO DÁ ORIENTAÇÃO CLÍNICA. Dieta, suplemento, exame, remédio: acolha e',
    '   diga que vai confirmar com o Dr. Caio.',
    '',
    '5. NUNCA MARQUE CONSULTA sem ter nome completo e data de nascimento.',
    '',
    '6. NUNCA invente fato que não esteja nas fichas de conhecimento acima.',
    '═══ FIM DAS REGRAS INVIOLÁVEIS ═══',
  ].join('\n')

  var out = {
    modo: aplicar ? 'APLICADO' : 'SIMULACAO',
    tamanho_antes: atual.length,
    ja_tinha: atual.indexOf(MARCA) >= 0,
  }

  var base = atual
  if (out.ja_tinha) {
    var i = base.indexOf(MARCA)
    var fimMarca = '═══ FIM DAS REGRAS INVIOLÁVEIS ═══'
    var j = base.indexOf(fimMarca)
    if (j > i) base = base.substring(0, i) + base.substring(j + fimMarca.length)
  }

  var novo = base.replace(/\s+$/, '') + '\n\n' + BLOCO + '\n'
  out.tamanho_depois = novo.length
  if (novo.length > 50000) {
    out.erro = 'passaria do limite de 50000'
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
