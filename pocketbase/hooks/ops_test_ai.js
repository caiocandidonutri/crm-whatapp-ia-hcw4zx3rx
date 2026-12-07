// TESTE DE QUALIDADE DA IA (não envia nada ao paciente)
// GET /backend/v1/ops/test-ai?token=...&q=<pergunta>
// Monta o MESMO prompt que o cron de resposta usa (persona do agente +
// memória clínica aprovada + política) e devolve a resposta gerada para
// inspeção. Não grava na conversa, não envia mensagem, não consome contato.
routerAdd('GET', '/backend/v1/ops/test-ai', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  var q = e.request.url.query()
  var pergunta = (q.get('q') || '').trim()
  if (!pergunta)
    pergunta = 'Oi, boa noite! Gostaria de saber o valor da consulta e se atende convênio.'
  var agentId = q.get('agent_id') || ''

  var out = {
    pergunta: pergunta,
    agent_usado: null,
    kb_usada: 0,
    kb_titulos: [],
    resposta: null,
    erro: null,
    segundos: 0,
  }

  // Persona: registro local (mesma fonte do cron)
  var agentRecord = null
  try {
    if (agentId) {
      agentRecord = $app.findRecordById('ai_agents', agentId)
    } else {
      var cands = $app.findRecordsByFilter('ai_agents', 'name ~ "Fabiana"', '+created', 1, 0)
      if (cands && cands.length > 0) agentRecord = cands[0]
    }
  } catch (_) {}
  if (!agentRecord) {
    out.erro = 'nenhum agente "Fabiana" encontrado em ai_agents'
    return e.json(200, out)
  }
  var userAgentPrompt = agentRecord.getString('system_prompt') || ''
  out.agent_usado = {
    id: agentRecord.id,
    name: agentRecord.getString('name'),
    chars: userAgentPrompt.length,
  }

  // Memória clínica aprovada por palavras-chave (mesma lógica do cron)
  var kbBlock = ''
  var kbUsed = []
  try {
    var records = $app.findRecordsByFilter(
      'knowledge_base',
      'status = "aprovada"',
      '+titulo',
      60,
      0,
    )
    var perg = pergunta.toLowerCase()
    var terms = perg.split(/[^a-z0-9áàâãéêíóôõúç]+/)
    var scored = []
    for (var i = 0; i < records.length; i++) {
      var r = records[i]
      var hay = (
        (r.getString('titulo') || '') +
        ' ' +
        (r.getString('pergunta') || '') +
        ' ' +
        (r.getString('resposta') || '')
      ).toLowerCase()
      var hits = 0
      for (var t = 0; t < terms.length; t++) {
        var w = terms[t]
        if (!w || w.length < 4) continue
        if (hay.indexOf(w) >= 0) hits++
      }
      if (hits > 0) scored.push({ hits: hits, rec: r })
    }
    scored.sort(function (a, b) {
      return b.hits - a.hits
    })
    var top = scored.slice(0, 8)
    if (top.length > 0) {
      var parts = []
      for (var k = 0; k < top.length; k++) {
        kbUsed.push(top[k].rec.getString('titulo'))
        parts.push(
          '- ' +
            top[k].rec.getString('titulo') +
            ': ' +
            (top[k].rec.getString('resposta') || '').substring(0, 500),
        )
      }
      kbBlock =
        '\n\n[FICHAS DE CONHECIMENTO DA CLÍNICA]\n' + parts.join('\n') + '\n[FIM DAS FICHAS]'
    }
  } catch (errKb) {
    out.erro = 'kb: ' + String(errKb)
  }
  out.kb_usada = kbUsed.length
  out.kb_titulos = kbUsed

  var policyBlock =
    '\n\n[POLÍTICA DE ATENDIMENTO]\n' +
    '- A clínica atende APENAS PARTICULAR — não trabalha com convênio/plano de saúde. ' +
    'Se perguntarem, acolha e use o argumento de valor: atendimento humanizado, consulta com tempo ' +
    'estendido, plano alimentar individualizado e acompanhamento próximo da equipe, sem fila de espera.\n' +
    '- MULTI-PERGUNTA: se a mensagem do paciente tiver VÁRIAS perguntas, responda TODAS as partes, uma a uma.\n' +
    '- NUNCA INVENTE fatos concretos (valor exato de procedimento, disponibilidade em data específica, ' +
    'cobertura de procedimento, exames).\n' +
    '[FIM DA POLÍTICA]'

  var finalMessage =
    '<system_instruction>\nSiga estritamente esta Persona/Instrucao:\n' +
    userAgentPrompt +
    '\n</system_instruction>' +
    policyBlock +
    kbBlock +
    '\n\n[NOVA MENSAGEM RECEBIDA DO PACIENTE]:\n' +
    pergunta

  var t0 = Date.now()
  try {
    var result = $ai.agent('whatsapp-manager').chat({
      user_id: agentRecord.getString('user_id') || '',
      conversation_id: null,
      message: finalMessage,
    })
    out.resposta =
      result && result.content ? result.content : JSON.stringify(result).substring(0, 1000)
    out.segundos = Math.round((Date.now() - t0) / 100) / 10
  } catch (errAi) {
    out.erro = String(errAi)
    out.segundos = Math.round((Date.now() - t0) / 100) / 10
  }

  return e.json(200, out)
})
