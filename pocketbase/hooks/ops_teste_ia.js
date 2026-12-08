// TESTE DA IA SEM ENVIAR NADA — POST /backend/v1/ops/teste-ia
// Body JSON: { "mensagem": "...", "historico": ["...", "..."], "nome": "Fulano" }
// Gera a resposta da Fabiana com o prompt e as fichas REAIS, e devolve o texto
// já quebrado em bolhas — exatamente como sairia no WhatsApp. NÃO envia nada
// e NÃO grava nada. Token obrigatório.
routerAdd('POST', '/backend/v1/ops/teste-ia', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  var body = {}
  try {
    body = e.requestInfo().body || {}
  } catch (_) {}
  var mensagem = String(body.mensagem || '').trim()
  if (!mensagem) return e.json(400, { erro: 'informe mensagem' })
  var nome = String(body.nome || 'Paciente')
  var historico = body.historico || []

  // Conta dona das instancias do WhatsApp
  var accountId = ''
  var userId = ''
  try {
    var inst = $app.findRecordsByFilter('whatsapp_instances', '', '+created', 1, 0)
    if (inst.length > 0) {
      accountId = inst[0].getString('account_id')
      userId = inst[0].getString('user_id')
    }
  } catch (_) {}

  // Agente Fabiana
  var agente = null
  try {
    agente = $app.findFirstRecordByFilter('ai_agents', 'name = "Fabiana IA"')
  } catch (_) {}
  if (!agente) return e.json(200, { erro: 'agente Fabiana IA nao encontrado' })
  var persona = agente.getString('system_prompt')

  // Fichas aprovadas — mesma busca por palavra-chave do cron
  var fichas = []
  try {
    fichas = $app.findRecordsByFilter(
      'knowledge_base',
      'account_id = {:a} && status = "aprovada"',
      '+titulo',
      100,
      0,
      { a: accountId },
    )
  } catch (_) {}

  var stopWords =
    'a o e de da do das dos em no na nos nas um uma uns umas para por com sem que qual quais quando onde como quanto custa vale tem posso pode você voce doutor dr caio'
  var stop = {}
  var sw = stopWords.split(' ')
  for (var s = 0; s < sw.length; s++) stop[sw[s]] = true

  var busca = mensagem + ' ' + historico.join(' ')
  var termos = []
  var palavras = busca
    .toLowerCase()
    .replace(/[^a-z0-9à-ú\s]/g, ' ')
    .split(/\s+/)
  for (var w = 0; w < palavras.length; w++) {
    if (palavras[w].length >= 3 && !stop[palavras[w]] && termos.indexOf(palavras[w]) === -1) {
      termos.push(palavras[w])
    }
  }
  // SINONIMOS (mesma tabela do cron): "achei caro" precisa achar "sem dinheiro"
  var SINONIMOS = {
    caro: ['dinheiro', 'preco', 'valor'],
    carinho: ['dinheiro', 'preco'],
    apertado: ['dinheiro', 'sem'],
    apertada: ['dinheiro', 'sem'],
    grana: ['dinheiro'],
    dinheiro: ['preco', 'valor'],
    desconto: ['desconto', 'preco'],
    parcelar: ['parcelamento', 'pacote'],
    parcelado: ['parcelamento', 'pacote'],
    convenio: ['particular', 'convenio'],
    plano: ['convenio', 'particular'],
    vaga: ['horario', 'agenda'],
    horario: ['agenda', 'horario'],
    remarcar: ['remarcacao', 'reagend'],
    desmarcar: ['remarcacao', 'reagend'],
    atraso: ['atraso', 'tolerancia'],
    atrasar: ['atraso', 'tolerancia'],
  }
  for (var key in SINONIMOS) {
    if (termos.indexOf(key) !== -1) {
      var alvos = SINONIMOS[key]
      for (var al = 0; al < alvos.length; al++) {
        if (alvos[al] && termos.indexOf(alvos[al]) === -1) termos.push(alvos[al])
      }
    }
  }

  var pontuadas = []
  for (var i = 0; i < fichas.length; i++) {
    var f = fichas[i]
    var hay = (
      f.getString('pergunta') +
      ' ' +
      f.getString('titulo') +
      ' ' +
      f.getString('resposta')
    ).toLowerCase()
    var score = 0
    for (var q = 0; q < termos.length; q++) {
      if (hay.indexOf(termos[q]) !== -1) score++
    }
    if (score > 0) pontuadas.push({ f: f, score: score })
  }
  pontuadas.sort(function (a, b) {
    return b.score - a.score
  })

  var linhasFicha = []
  var max = pontuadas.length < 6 ? pontuadas.length : 6
  for (var k = 0; k < max; k++) {
    linhasFicha.push(
      '- ' + pontuadas[k].f.getString('titulo') + ': ' + pontuadas[k].f.getString('resposta'),
    )
  }
  var knowledgeBlock =
    linhasFicha.length > 0
      ? '\n\n[FICHA DE CONHECIMENTO DA CLÍNICA — fonte aprovada pela equipe. Use estes fatos como verdade; NÃO invente nada além deles]\n' +
        linhasFicha.join('\n') +
        '\n[FIM DA FICHA DE CONHECIMENTO]'
      : ''

  var historyBlock = ''
  if (historico.length > 0) {
    var hl = []
    for (var h = 0; h < historico.length; h++) {
      var item = historico[h]
      if (typeof item === 'string') {
        hl.push('- ' + item)
      } else {
        hl.push(
          '- ' +
            (item.de === 'fabiana' ? 'Atendente/Fabiana' : 'Paciente (' + nome + ')') +
            ': ' +
            item.txt,
        )
      }
    }
    historyBlock =
      '\n\n[HISTÓRICO RECENTE DA CONVERSA DESTE CONTATO]\n' + hl.join('\n') + '\n[FIM DO HISTÓRICO]'
  }

  var leadContext =
    '\n\n[CONTEXTO DO CONTATO NO CRM]' +
    '\nNome do contato / Paciente: ' +
    nome +
    '\nFase do pipeline: lead_novo' +
    '\nOrientacao de tom para esta fase (lead_novo): LEAD NOVO / PRIMEIRO CONTATO: aja como secretaria acolhedora e atenta. Faca boas-vindas, apresente-se com carinho, esclareca duvidas sobre os servicos e conduza ao agendamento.' +
    '\n[ FIM DO CONTEXTO DO CONTATO ]'

  var policyBlock =
    '\n\n[POLÍTICA DE ATENDIMENTO]\n' +
    '- A clínica atende APENAS PARTICULAR — não trabalha com convênio/plano de saúde.\n' +
    '- MULTI-PERGUNTA: responda TODAS as partes, uma a uma.\n' +
    '- NUNCA INVENTE fatos concretos. Sem certeza, diga que vai confirmar com o Dr. Caio.\n' +
    '[FIM DA POLÍTICA]'

  var finalMessage =
    '<system_instruction>\nSiga estritamente esta Persona/Instrucao:\n' +
    persona +
    '\n</system_instruction>' +
    leadContext +
    policyBlock +
    historyBlock +
    knowledgeBlock +
    '\n\n[NOVA MENSAGEM RECEBIDA DO PACIENTE ' +
    nome.toUpperCase() +
    ']:\n' +
    mensagem

  // Chamada a IA (sem gravar conversa nova a cada teste)
  var result = null
  try {
    result = $ai.agent('whatsapp-manager').chat({
      user_id: userId,
      message: finalMessage,
    })
  } catch (err) {
    return e.json(200, {
      erro_ia: String(err),
      prompt_chars: finalMessage.length,
      fichas_usadas: linhasFicha.length,
    })
  }

  var resposta = (result && result.content) || ''

  // Mesma quebra em bolhas do envio real
  var linhasBrutas = resposta.split(/\n+/)
  var montadas = []
  for (var lb = 0; lb < linhasBrutas.length; lb++) {
    var l = linhasBrutas[lb].trim()
    if (!l) continue
    var ehFechamento =
      linhasBrutas.length > 2 &&
      lb >= linhasBrutas.length - 1 &&
      montadas.length > 0 &&
      l.length <= 60
    if (ehFechamento) montadas[montadas.length - 1] = montadas[montadas.length - 1] + '\n' + l
    else montadas.push(l)
  }
  if (montadas.length === 0) montadas.push(resposta)
  if (montadas.length === 1 && montadas[0].length > 320) {
    var u = montadas[0]
    var m = u.lastIndexOf('. ', 240)
    if (m > 80) montadas = [u.substring(0, m + 1).trim(), u.substring(m + 1).trim()]
  }
  if (montadas.length > 4) montadas = montadas.slice(0, 3).concat([montadas.slice(3).join('\n')])

  return e.json(200, {
    resposta_completa: resposta,
    bolhas: montadas,
    total_bolhas: montadas.length,
    prompt_chars: finalMessage.length,
    fichas_usadas: linhasFicha.length,
    fichas: linhasFicha,
  })
})
