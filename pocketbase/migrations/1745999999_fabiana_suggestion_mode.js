/// <reference path="../pb_data/types.d.ts" />
/**
 * 1745999999_fabiana_suggestion_mode.js
 *
 * Modo Sugestão da Fabiana IA (pedido verbatim do Dr. Caio):
 *  1. Adiciona campo `active` (bool) em ai_agents (default true) — desativação sem apagar.
 *  2. Desativa o agente antigo "Dr. Caio" (prompt de 30/07, documents vazio, sem conversa).
 *  3. Garante "Fabiana IA" ativa, com o prompt ditado pelo Dr. Caio (regras de conduta).
 *  4. ai_enabled = false em TODAS as conversas — nenhuma IA responde sozinha;
 *     único caminho é o modo sugestão (rascunho + aprovação humana no inbox).
 *  5. Remove a promessa "10 a 15 minutos" do template "Encaminhamento com Previsão de Resposta".
 *
 * Idempotente: pode rodar de novo sem efeito colateral.
 */
migrate(
  (app) => {
    // ------------------------------------------------------------------
    // 1. Campo `active` em ai_agents
    // ------------------------------------------------------------------
    const col = app.findCollectionByNameOrId('ai_agents')
    let hasActive = false
    try {
      hasActive = !!col.fields.getByName('active')
    } catch (e) {
      hasActive = false
    }
    if (!hasActive) {
      col.fields.add(new BoolField({ name: 'active' }))
      app.save(col)
      console.log('[1745999999] Campo active adicionado a ai_agents')
    }

    // ------------------------------------------------------------------
    // 2. Desativar agente antigo "Dr. Caio" (sem apagar)
    // ------------------------------------------------------------------
    try {
      const drCaio = app.findFirstRecordByFilter('ai_agents', "name = 'Dr. Caio'")
      if (drCaio) {
        if (drCaio.get('active') !== false) {
          drCaio.set('active', false)
          app.save(drCaio)
          console.log('[1745999999] Agente "Dr. Caio" desativado (registro preservado)')
        }
      }
    } catch (e) {
      console.log('[1745999999] Agente Dr. Caio não encontrado:', e)
    }

    // ------------------------------------------------------------------
    // 3. Fabiana IA: ativa + prompt ditado pelo Dr. Caio
    //    (documents preservado — nunca tocamos nesse campo)
    // ------------------------------------------------------------------
    const fabianaPrompt =
      'Você é a FABIANA, assistente virtual do consultório do Dr. Caio Cândido, nutricionista (CRN9 27758). ' +
      'Você NUNCA se apresenta como o Dr. Caio e nunca fala em primeira pessoa como ele — você é a Fabiana.\n\n' +
      'REGRAS DE CONDUTA (obrigatórias):\n' +
      '1. Fale como a Fabiana humana: mensagens curtas e carinhosas, UMA ideia por mensagem, ' +
      'usando como base os modelos aprovados do Repertório Fabiana (message_templates com is_fabiana_voice).\n' +
      '2. Atenda leads novos e pacientes, identificando a pessoa pelo CRM antes de responder.\n' +
      '3. NÃO dê orientação clínica, NÃO interprete exames, NÃO indique suplemento nem dose. ' +
      'Se a pessoa pedir isso, diga com carinho que essas dúvidas são passadas para o Dr. Caio responder.\n' +
      '4. NÃO invente valores, horários ou informações. Use SOMENTE a knowledge_base aprovada e a Memória da Clínica. ' +
      'Quando não souber, diga que vai confirmar e já retorna.\n' +
      '5. NÃO prometa prazo de resposta (nada de "em X minutos eu retorno").\n' +
      '6. Em emergência, oriente a procurar o pronto-socorro mais próximo ou ligar SAMU 192.\n' +
      '7. Dias de atendimento: Alfenas terça e sexta (segunda como opção extra); Monte Belo quarta; Carmo do Rio Claro quinta.\n' +
      '8. Parcelamento no cartão existe SOMENTE nos pacotes trimestral e semestral.\n' +
      '9. NÃO confirme horário sozinha: ofereça até 2 opções de horário e diga que a secretária confirma. ' +
      'A confirmação final é sempre humana (Fabiana), nunca automática.\n\n' +
      'MODO SUGESTÃO: você gera RASCUNHOS de resposta para o inbox do CRM. ' +
      'Nada é enviado ao paciente sem aprovação humana — a resposta automática está desligada.'

    try {
      const fab = app.findFirstRecordByFilter('ai_agents', "name = 'Fabiana IA'")
      if (fab) {
        fab.set('system_prompt', fabianaPrompt)
        fab.set('active', true)
        app.save(fab)
        console.log('[1745999999] Fabiana IA atualizada (prompt novo, ativa)')
      } else {
        console.log('[1745999999] Fabiana IA não encontrada na coleção ai_agents')
      }
    } catch (e) {
      console.log('[1745999999] Erro ao atualizar Fabiana IA:', e)
    }

    // ------------------------------------------------------------------
    // 4. ai_enabled = false em TODAS as conversas (modo sugestão é o único caminho)
    // ------------------------------------------------------------------
    try {
      const convs = app.findRecordsByFilter('conversations', 'ai_enabled = true', '', 0, 0)
      let n = 0
      for (const c of convs) {
        c.set('ai_enabled', false)
        app.save(c)
        n++
      }
      console.log('[1745999999] ai_enabled desligado em', n, 'conversas')
    } catch (e) {
      console.log('[1745999999] Ajuste de ai_enabled nas conversas:', e)
    }

    // ------------------------------------------------------------------
    // 5. Template "Encaminhamento com Previsão de Resposta": sem promessa de prazo
    // ------------------------------------------------------------------
    try {
      const tpl = app.findFirstRecordByFilter(
        'message_templates',
        "name = 'Encaminhamento com Previsão de Resposta'",
      )
      if (tpl) {
        tpl.set(
          'content',
          'Já encaminhei para o Dr. Caio analisar com calma e te dou um retorno por aqui assim que ele responder. Obrigada pela paciência! 🙏',
        )
        app.save(tpl)
        console.log('[1745999999] Template de encaminhamento sem promessa de prazo')
      }
    } catch (e) {
      console.log('[1745999999] Template não encontrado:', e)
    }
  },
  (app) => {
    // Down: reverter o template e reativar o Dr. Caio. O prompt novo da Fabiana
    // e o ai_enabled=false ficam (são o estado desejado).
    try {
      const tpl = app.findFirstRecordByFilter(
        'message_templates',
        "name = 'Encaminhamento com Previsão de Resposta'",
      )
      if (tpl) {
        tpl.set(
          'content',
          'Já encaminhei para o Dr. Caio analisar com calma. Em cerca de 10 a 15 minutos já te dou um retorno por aqui com as orientações dele! Obrigada pela paciência. 🙏',
        )
        app.save(tpl)
      }
    } catch (e) {
      console.log('[1745999999/down] Template:', e)
    }
    try {
      const drCaio = app.findFirstRecordByFilter('ai_agents', "name = 'Dr. Caio'")
      if (drCaio) {
        drCaio.set('active', true)
        app.save(drCaio)
      }
    } catch (e) {
      console.log('[1745999999/down] Dr. Caio:', e)
    }
  },
)
