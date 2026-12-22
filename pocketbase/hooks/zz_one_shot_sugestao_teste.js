/// <reference path="../pb_data/types.d.ts" />
/**
 * zz_one_shot_sugestao_teste.js
 *
 * TESTE ONE-SHOT (somente leitura + log): roda o MESMO prompt do fluxo de
 * sugestão da Fabiana IA (whatsapp_suggest_reply.js) contra a pergunta
 * "qual o valor da consulta?" e LOGA o texto gerado na stream 'hooks'.
 *
 * NÃO envia mensagem a ninguém. NÃO grava em nenhuma coleção. NÃO liga IA
 * automática — chama diretamente $ai.agent('fabiana-ia').chat(), igual ao
 * modo sugestão do inbox (rascunho + aprovação humana).
 *
 * Proteção: só roda se o header X-Test-One-Shot for exatamente "sugestao-valor".
 * Depois de validado, APAGAR este arquivo (prefixo zz_ marca uso temporário).
 *
 * Rodar: curl -X POST <base>/backend/v1/ops/teste-sugestao-fabiana \
 *          -H "X-Test-One-Shot: sugestao-valor"
 */
routerAdd('POST', '/backend/v1/ops/teste-sugestao-fabiana', (e) => {
  try {
    var guard = e.request.header.get('X-Test-One-Shot') || ''
    if (guard !== 'sugestao-valor') {
      return e.json(403, { error: 'rota de teste inativa' })
    }

    var pergunta = 'qual o valor da consulta?'

    // Mesmos blocos do fluxo real de sugestão do inbox
    var kbItems = []
    try {
      var approvedKb = $app.findRecordsByFilter(
        'knowledge_base',
        'status = "aprovada"',
        '-updated',
        30,
      )
      for (var i = 0; i < approvedKb.length; i++) {
        var kTit = approvedKb[i].getString('titulo')
        var kResp = approvedKb[i].getString('resposta')
        var kCat = approvedKb[i].getString('categoria') || 'geral'
        if (kTit && kResp) {
          kbItems.push('• [' + kCat.toUpperCase() + '] ' + kTit + ': ' + kResp)
        }
      }
    } catch (errKb) {
      $app.logger().warn('teste-sugestao: falha ao carregar knowledge_base', 'error', String(errKb))
    }

    var kbKnowledgeBlock =
      '\n\n[MEMÓRIA E CONHECIMENTO CLÍNICO OFICIAL DA CLÍNICA (APENAS FICHAS APROVADAS)]\n' +
      'Respeite rigorosamente estas informações oficiais da clínica (protocolos, preços, formas de pagamento, logística, expediente e funcionamento do projeto):\n' +
      kbItems.join('\n') +
      '\n[FIM DA MEMÓRIA CLÍNICA OFICIAL]'

    var contactName = 'Paciente Teste'
    var contactPhone = '00000000000'

    var crmContextBlock =
      '\n\n[CONTEXTO DO CONTATO NO CRM]' +
      '\nNome do contato / Paciente: ' +
      contactName +
      '\nTelefone / WhatsApp: ' +
      contactPhone +
      '\nFase do pipeline: nao definido' +
      '\nStatus de cuidado: nao definido' +
      '\nData da ultima consulta: sem registro' +
      '\nDISCIPLINA DE RESPOSTA E RITMO:\n' +
      '- Responda APENAS ao que foi perguntado na última mensagem do paciente.\n' +
      '- SÓ mencione endereço/local se o paciente perguntou expressamente onde fica. NUNCA envie endereço antes da hora.\n' +
      '- Uma mensagem = um assunto. Nunca empilhe múltiplos tópicos.' +
      '\n[ FIM DO CONTEXTO DO CONTATO ]'

    var fabianaVoiceBlock =
      '\n\n[DIRETRIZES DA VOZ DA FABIANA]\n' +
      '- Saudações acolhedoras, calorosas e educadas, transmitindo segurança e cuidado clínico.\n' +
      '- Clareza clínica com empatia: orientar sobre consultas, retornos e valores com total transparência.\n' +
      '- Fechamento humanizado e atencioso.\n' +
      '- Esta resposta é sempre um RASCUNHO que a atendente humana irá revisar antes de enviar via WhatsApp.\n' +
      '[FIM DAS DIRETRIZES DA VOZ DA FABIANA]'

    var historyBlock =
      '\n\n[HISTÓRICO RECENTE DA CONVERSA DESTE CONTATO]\n' +
      '- Paciente (Paciente Teste): qual o valor da consulta?\n' +
      '[FIM DO HISTÓRICO]'

    var finalMessage =
      fabianaVoiceBlock +
      kbKnowledgeBlock +
      crmContextBlock +
      historyBlock +
      '\n\n[NOVA MENSAGEM RECEBIDA DO PACIENTE ' +
      contactName.toUpperCase() +
      ']:\n' +
      pergunta +
      '\n\nGere a melhor sugestão de resposta em formato de rascunho com a Voz da Fabiana para a atendente humana aprovar e enviar neste momento, seguindo o ritmo acolhedor, respondendo APENAS ao que foi perguntado e sem inventar disponibilidade de agenda.'

    var result = $ai.agent('fabiana-ia').chat({
      message: finalMessage,
    })

    var texto = result && result.content ? result.content : '(sem conteúdo)'

    $app.logger().info('════ TESTE ONE-SHOT: SUGESTÃO DA FABIANA IA ════')
    $app.logger().info('pergunta_testada', 'pergunta', pergunta)
    $app.logger().info('sugestao_gerada_INICIO', 'texto', texto, 'FIM', '===FIM===')
    $app.logger().info('════ FIM DO TESTE ONE-SHOT ════')

    return e.json(200, {
      teste: 'sugestao-valor',
      pergunta: pergunta,
      sugestao: texto,
      enviado: false,
    })
  } catch (err) {
    $app.logger().error('teste-sugestao falhou', 'error', String(err), 'stack', err?.stack || '')
    if (err instanceof SkipAiConfigError) {
      return e.json(503, { error: 'IA temporariamente indisponível' })
    }
    if (err instanceof SkipAiAgentsError || err instanceof SkipAiError) {
      return e.json(err.status || 502, { error: err.message || 'falha na IA' })
    }
    return e.json(500, { error: String(err) })
  }
})(
  // ════ TEMPORÁRIO: gatilho one-shot para rodar o teste 1x e logar o texto ════
  // Roda 1x após o deploy do arquivo; o próximo deploy SEM este arquivo remove o cron.
  function () {
    try {
      cronAdd('zz_teste_sugestao_fabiana', '*/2 * * * *', function () {
        // Idempotente: se o teste já rodou nesta instalação, não roda de novo.
        var jaRodou = false
        try {
          $app.findFirstRecordByFilter('sync_state', "key = 'zz_teste_sugestao_fabiana'")
          jaRodou = true
        } catch (_) {}
        if (jaRodou) return

        var result = null
        try {
          result = $ai.agent('fabiana-ia').chat({
            message:
              '\n\n[DIRETRIZES DA VOZ DA FABIANA]\n' +
              '- Saudações acolhedoras, calorosas e educadas, transmitindo segurança e cuidado clínico.\n' +
              '- Clareza clínica com empatia: orientar sobre consultas, retornos e valores com total transparência.\n' +
              '- Fechamento humanizado e atencioso.\n' +
              '- Esta resposta é sempre um RASCUNHO que a atendente humana irá revisar antes de enviar via WhatsApp.\n' +
              '[FIM DAS DIRETRIZES DA VOZ DA FABIANA]\n\n' +
              '[HISTÓRICO RECENTE DA CONVERSA DESTE CONTATO]\n' +
              '- Paciente (Paciente Teste): qual o valor da consulta?\n' +
              '[FIM DO HISTÓRICO]\n\n' +
              '[NOVA MENSAGEM RECEBIDA DO PACIENTE PACIENTE TESTE]:\n' +
              'qual o valor da consulta?\n\n' +
              'Gere a melhor sugestão de resposta em formato de rascunho com a Voz da Fabiana para a atendente humana aprovar e enviar neste momento, seguindo o ritmo acolhedor, respondendo APENAS ao que foi perguntado e sem inventar disponibilidade de agenda.',
          })
          var texto = result && result.content ? result.content : '(sem conteúdo)'
          $app.logger().info('════ TESTE ONE-SHOT: SUGESTÃO DA FABIANA IA ════')
          $app.logger().info('pergunta_testada', 'pergunta', 'qual o valor da consulta?')
          $app.logger().info('sugestao_gerada_INICIO', 'texto', texto, 'FIM', '===FIM===')
          $app.logger().info('════ FIM DO TESTE ONE-SHOT ════')
          // Marca como rodado para não repetir
          var col = $app.findCollectionByNameOrId('sync_state')
          var rec = new Record(col)
          rec.set('key', 'zz_teste_sugestao_fabiana')
          rec.set('last_status', 'ok')
          rec.set('details', JSON.stringify({ enviado: false }))
          $app.save(rec)
        } catch (err) {
          $app.logger().error('teste-sugestao (cron) falhou', 'error', String(err))
        }
      })
    } catch (err) {
      $app.logger().error('falha ao registrar cron de teste', 'error', String(err))
    }
  },
)()
