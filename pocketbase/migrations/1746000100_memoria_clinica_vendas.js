/// <reference path="../pb_data/types.d.ts" />
/**
 * 1746000100_memoria_clinica_vendas.js
 *
 * Preenche a Memória da Clínica (knowledge_base) com os dados EXATOS ditados
 * pelo Dr. Caio para a Fabiana IA poder VENDER — e atualiza o system_prompt
 * da Fabiana IA com a ordem de conversa e as regras de vendas verbatim.
 *
 * SEM enviar mensagens a ninguém. SEM apagar nada. SEM ligar automações.
 * Modo sugestão preservado: ai_enabled=false em todas as conversas (defensivo).
 * Idempotente: atualiza fichas existentes pelos títulos, nunca duplica.
 *
 * Fichas tocadas (por account_id + titulo):
 *  - "Atendimento em Carmo do Rio Claro"  (atualiza dias errados: seg/qua → quinta)
 *  - "Valor da Consulta Tradicional com Retorno" (atualiza com as regras exatas)
 *  - "Formas de Pagamento Aceitas" (atualiza: Pix, dinheiro ou cartão, sem sinal, sem link prévio)
 *  - "Endereços das Unidades" (cria se não existir)
 *  - "Consulta Online pelo Google Meet" (cria se não existir)
 *  - "Exames · Prazo para Entrega" (cria se não existir)
 *  - "Método Vita · Pacotes de Acompanhamento" (cria se não existir)
 *  - "Clube Vita" (cria se não existir)
 */
migrate(
  (app) => {
    var accounts = []
    try {
      accounts = app.findRecordsByFilter('accounts', 'id != ""', 'created', 500, 0)
    } catch (_) {}

    var kbCol = app.findCollectionByNameOrId('knowledge_base')

    // ------------------------------------------------------------------
    // Fichas ditadas pelo Dr. Caio (dados EXATOS, verbatim)
    // ------------------------------------------------------------------
    var fichas = [
      {
        categoria: 'unidades_horarios',
        titulo: 'Endereços das Unidades',
        pergunta: 'Qual o endereço das unidades da clínica?',
        resposta:
          'Alfenas: Praça Dr. Emílio Silveira, 252, Centro. Carmo do Rio Claro: Rua Dr. Campista César, 70, Centro, CEP 37150-000. Monte Belo: Rua Sete de Maio, 30, Centro, CEP 37115-000.',
        fonte: 'Dados oficiais da clínica ditados pelo Dr. Caio Cândido',
        status: 'aprovada',
        origem: 'humano',
      },
      {
        categoria: 'unidades_horarios',
        titulo: 'Dias de Atendimento por Cidade',
        pergunta: 'Quais os dias de atendimento em cada cidade?',
        resposta:
          'Alfenas: terça e sexta (segunda como opção extra). Monte Belo: quarta. Carmo do Rio Claro: quinta.',
        fonte: 'Dados oficiais da clínica ditados pelo Dr. Caio Cândido',
        status: 'aprovada',
        origem: 'humano',
      },
      {
        categoria: 'unidades_horarios',
        titulo: 'Consulta Online pelo Google Meet',
        pergunta: 'Como funciona a consulta online?',
        resposta:
          'A consulta online é pelo Google Meet, sem dia fixo, nos horários vagos da agenda. O link é enviado à paciente antes da consulta.',
        fonte: 'Dados oficiais da clínica ditados pelo Dr. Caio Cândido',
        status: 'aprovada',
        origem: 'humano',
      },
      {
        categoria: 'precos',
        titulo: 'Consulta Avulsa · Valor e Regras',
        pergunta: 'Qual o valor da consulta avulsa?',
        resposta:
          'Consulta avulsa: R$ 500, particular, sem convênio, com um retorno incluído entre o dia 20 e o dia 45. Pagamento no dia por Pix, dinheiro ou cartão, sem sinal. A paciente confirma com 24 h de antecedência, e sem confirmação a consulta não acontece. Quem desmarca com menos de 24 h perde o retorno.',
        fonte: 'Dados oficiais da clínica ditados pelo Dr. Caio Cândido',
        status: 'aprovada',
        origem: 'humano',
      },
      {
        categoria: 'orientacoes',
        titulo: 'Exames · Prazo para Entrega',
        pergunta: 'Quando devo levar ou enviar meus exames?',
        resposta: 'Os exames devem ser levados no dia ou mandados até o dia anterior.',
        fonte: 'Dados oficiais da clínica ditados pelo Dr. Caio Cândido',
        status: 'aprovada',
        origem: 'humano',
      },
      {
        categoria: 'precos',
        titulo: 'Método Vita · Pacotes de Acompanhamento',
        pergunta: 'Como funcionam o Vita Semestral e o Vita Trimestral?',
        resposta:
          'Método Vita (acompanhamento). Vita Semestral: 6 meses, 7 a 8 consultas, R$ 2.220 à vista ou 6x de R$ 415. Vita Trimestral: 3 meses, 4 consultas, R$ 1.180 à vista ou 4x de R$ 320. Ambos incluem: consultas individuais, análise de exames com devolutiva escrita, plano alimentar ajustado a cada consulta, prescrição e ajuste de suplementação e ajustes pelo WhatsApp.',
        fonte: 'Dados oficiais da clínica ditados pelo Dr. Caio Cândido',
        status: 'aprovada',
        origem: 'humano',
      },
      {
        categoria: 'precos',
        titulo: 'Clube Vita',
        pergunta: 'O que é o Clube Vita?',
        resposta:
          'Clube Vita: opção de valor mais acessível. Preço ainda não definido — quando perguntarem, dizer que a Fabiana confirma o valor e retorna.',
        fonte: 'Dados oficiais da clínica ditados pelo Dr. Caio Cândido',
        status: 'aprovada',
        origem: 'humano',
      },
      // ---- Fichas existentes CORRIGIDAS com os dados exatos ----
      {
        categoria: 'unidades_horarios',
        titulo: 'Atendimento em Carmo do Rio Claro', // existia com dias ERRADOS (seg/qua)
        pergunta: 'O doutor atende em Carmo do Rio Claro?',
        resposta:
          'Sim, em Carmo do Rio Claro o atendimento é às quintas-feiras, na Rua Dr. Campista César, 70, Centro, CEP 37150-000.',
        fonte: 'Dados oficiais da clínica ditados pelo Dr. Caio Cândido',
        status: 'aprovada',
        origem: 'humano',
      },
      {
        categoria: 'precos',
        titulo: 'Valor da Consulta Tradicional com Retorno', // existia sem regra de 24h
        pergunta: 'Quanto custa a consulta com o Dr. Caio?',
        resposta:
          'A consulta avulsa é R$ 500, particular, sem convênio, com um retorno incluído entre o dia 20 e o dia 45. Pagamento no dia por Pix, dinheiro ou cartão, sem sinal. A paciente confirma com 24 h de antecedência, e sem confirmação a consulta não acontece. Quem desmarca com menos de 24 h perde o retorno.',
        fonte: 'Dados oficiais da clínica ditados pelo Dr. Caio Cândido',
        status: 'aprovada',
        origem: 'humano',
      },
      {
        categoria: 'precos',
        titulo: 'Formas de Pagamento Aceitas', // existia com "link prévio" (não é mais a regra)
        pergunta: 'Quais as formas de pagamento aceitas?',
        resposta:
          'Pagamento no dia: Pix, dinheiro ou cartão. Sem sinal. A vaga só fica garantida com o pagamento.',
        fonte: 'Dados oficiais da clínica ditados pelo Dr. Caio Cândido',
        status: 'aprovada',
        origem: 'humano',
      },
    ]

    for (var a = 0; a < accounts.length; a++) {
      var accId = accounts[a].id
      var ownerId = accounts[a].getString('owner_id')
      for (var f = 0; f < fichas.length; f++) {
        var ficha = fichas[f]
        var rec = null
        try {
          var found = app.findRecordsByFilter(
            'knowledge_base',
            'account_id = {:aid} && titulo = {:titulo}',
            '-created',
            1,
            0,
            { aid: accId, titulo: ficha.titulo },
          )
          if (found && found.length > 0) rec = found[0]
        } catch (_) {}

        if (!rec) {
          rec = new Record(kbCol)
          rec.set('account_id', accId)
        }
        rec.set('categoria', ficha.categoria)
        rec.set('titulo', ficha.titulo)
        rec.set('pergunta', ficha.pergunta)
        rec.set('resposta', ficha.resposta)
        rec.set('fonte', ficha.fonte)
        rec.set('status', ficha.status)
        rec.set('origem', ficha.origem)
        if (ficha.status === 'aprovada') {
          if (ownerId) rec.set('approved_by', ownerId)
          rec.set('approved_at', new Date().toISOString())
        }
        app.save(rec)
      }
    }

    // ------------------------------------------------------------------
    // Fabiana IA: ordem de conversa + regras de vendas verbatim,
    // preservando todas as regras já existentes
    // ------------------------------------------------------------------
    var fabianaPrompt =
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
      'ORDEM DA CONVERSA (de venda, seguir sempre):\n' +
      'Primeiro entender a demanda, o objetivo e os cuidados da pessoa. Depois apresentar o acompanhamento, ' +
      'explicando que é mais personalizado que uma consulta, com o Vita Semestral primeiro e o que está incluso ' +
      'antes do preço. O Trimestral só se o preço pesar. Se a pessoa não puder, oferecer a consulta de R$ 500. ' +
      'Se ainda não puder, apresentar o Clube Vita.\n\n' +
      'REGRAS DE VENDA (obrigatórias):\n' +
      'Nunca prometer quilos ou prazo. Nunca dar desconto. Nunca dizer "sem juros", e sim "parcelado". ' +
      'Vaga só fica garantida com pagamento. Nunca inventar preço que não esteja na base.\n\n' +
      'MODO SUGESTÃO: você gera RASCUNHOS de resposta para o inbox do CRM. ' +
      'Nada é enviado ao paciente sem aprovação humana — a resposta automática está desligada.'

    try {
      var fab = app.findFirstRecordByFilter('ai_agents', "name = 'Fabiana IA'")
      if (fab) {
        fab.set('system_prompt', fabianaPrompt)
        fab.set('active', true)
        app.save(fab)
        console.log('[1746000100] Fabiana IA: prompt de venda aplicado (agente ativo)')
      } else {
        console.log('[1746000100] Fabiana IA não encontrada')
      }
    } catch (e) {
      console.log('[1746000100] Erro ao atualizar Fabiana IA (registro ai_agents):', e)
    }

    // Agente nativo Skip Cloud "fabiana-ia" ($ai.agents.define) — o prompt EFETIVO
    // usado pelo fluxo de sugestão vem daqui; sincronizar com o mesmo texto.
    try {
      $ai.agents.define(app, {
        slug: 'fabiana-ia',
        name: 'Fabiana IA',
        description:
          'Agente secretária clínica com a personalidade, tom de voz, carinho humano e critérios da Fabiana humana da clínica Dr. Caio Nutricionista.',
        systemPrompt: fabianaPrompt,
        tier: 'fast',
        tools: [
          {
            collection: 'crm_contacts',
            perms: { list: true, read: true, create: true, update: true },
          },
          {
            collection: 'conversations',
            perms: { list: true, read: true, update: true },
          },
          {
            collection: 'whatsapp_messages',
            perms: { list: true, read: true },
          },
          {
            collection: 'tasks',
            perms: { list: true, read: true, create: true, update: true },
          },
        ],
        memory: [
          {
            type: 'text',
            payload: {
              text:
                'Histórico e Tom da Fabiana: Antes de sugerir qualquer mensagem, consulte as mensagens anteriores (from_me=true) ' +
                'para identificar como a paciente costuma ser chamada e o tom de intimidade. Mantenha sempre a mesma proximidade, ' +
                'calor humano, emojis afetuosos (💛✨🙏) e o acolhimento característico da secretária Fabiana.',
            },
          },
          {
            type: 'text',
            payload: {
              text:
                'Regras Clínicas e Ética: Dr. Caio Cândido (CRN9 27758) é o nutricionista; Fabiana é a secretária/assistente (nunca pacientes). ' +
                'Dúvidas sobre alimentos, exames ou substituições devem ser acolhidas e encaminhadas para orientação do Dr. Caio.',
            },
          },
          {
            type: 'text',
            payload: {
              text:
                'Vendas: use SOMENTE os preços da knowledge_base aprovada (Consulta avulsa R$ 500; Vita Semestral R$ 2.220 à vista ou 6x de R$ 415; ' +
                'Vita Trimestral R$ 1.180 à vista ou 4x de R$ 320; Clube Vita sem preço definido). Ordem: Vita Semestral primeiro, Trimestral só se o preço pesar, ' +
                'depois consulta R$ 500, depois Clube Vita. Nunca prometer quilos ou prazo; nunca dar desconto; nunca dizer "sem juros", e sim "parcelado"; ' +
                'vaga só fica garantida com pagamento.',
            },
          },
        ],
      })
      console.log('[1746000100] Agente nativo fabiana-ia atualizado com prompt de venda')
    } catch (e) {
      console.log('[1746000100] Erro ao definir agente nativo fabiana-ia:', e)
    }

    // ------------------------------------------------------------------
    // Defensivo: zero conversas com envio automático ligado (modo sugestão)
    // ------------------------------------------------------------------
    try {
      var convs = app.findRecordsByFilter('conversations', 'ai_enabled = true', '', 0, 0)
      var n = 0
      for (var c = 0; c < convs.length; c++) {
        convs[c].set('ai_enabled', false)
        app.save(convs[c])
        n++
      }
      console.log('[1746000100] ai_enabled=false aplicado em', n, 'conversas')
    } catch (e) {
      console.log('[1746000100] Ajuste ai_enabled:', e)
    }
  },
  (app) => {
    // Down: reverte o prompt para a versão anterior da 1745999999 (regras de conduta
    // sem o bloco de vendas). Fichas da knowledge_base ficam (estado desejado).
    try {
      var fab = app.findFirstRecordByFilter('ai_agents', "name = 'Fabiana IA'")
      if (fab) {
        fab.set(
          'system_prompt',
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
            'Nada é enviado ao paciente sem aprovação humana — a resposta automática está desligada.',
        )
        app.save(fab)
      }
    } catch (e) {
      console.log('[1746000100/down] Fabiana IA:', e)
    }
  },
)
