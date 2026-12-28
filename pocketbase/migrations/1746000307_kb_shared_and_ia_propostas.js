/// <reference path="../pb_data/types.d.ts" />
/**
 * 1746000307_kb_shared_across_accounts.js
 *
 * Memória da Clínica (knowledge_base) — alinhamento de conta + 8 fichas novas.
 *
 * 1) REPLICAR as fichas existentes para TODAS as contas: as fichas ricas
 *    (19+) estavam gravadas só em "Conta de Caio Candido" (u2cbx6yw2gm0ook) e
 *    "Conta de Admin" (gkgipckj94jqbqw) — quem loga noutra conta vê a lista
 *    vazia por design. Modelo adotado (multi-usuário compartilhado do CRM):
 *    toda ficha da Memória da Clínica fica visível em todas as contas da
 *    clínica. NADA é apagado: só leitura/cópia (dedupe por account_id+titulo).
 *
 * 2) CRIAR 8 fichas novas com status 'proposta' e origem 'ia' (em todas as
 *    contas), derivadas do conhecimento já acumulado da Fabiana. Elas NÃO
 *    entram no prompt da IA nesta rodada (nada vai à IA sem aprovação humana
 *    na tela /memoria). Conteúdo em PT-BR no tom da Fabiana; nenhum preço ou
 *    protocolo além dos dados oficiais já conhecidos.
 *
 * SEM envio de mensagem, SEM automação nova, SEM tocar no prompt da Fabiana
 * (ai_agents / $ai.agents.define), infra do Mentor intocada. Idempotente.
 */
migrate(
  (app) => {
    var kbCol = app.findCollectionByNameOrId('knowledge_base')

    var accounts = []
    try {
      accounts = app.findRecordsByFilter('accounts', 'id != ""', 'created', 500, 0)
    } catch (e1) {
      console.log('[1746000307] contas não listadas: ' + e1)
    }
    var accIds = []
    for (var a = 0; a < accounts.length; a++) accIds.push(accounts[a].id)
    if (accIds.length === 0) accIds = ['u2cbx6yw2gm0ook', 'gkgipckj94jqbqw']

    // Títulos já existentes por conta (para não duplicar nada)
    var titulosPorConta = {}
    var existentes = []
    try {
      existentes = app.findRecordsByFilter('knowledge_base', 'id != ""', '-updated', 0, 0)
    } catch (e2) {
      console.log('[1746000307] fichas não listadas: ' + e2)
    }
    for (var i = 0; i < existentes.length; i++) {
      var r = existentes[i]
      var aid = r.getString('account_id')
      var t = r.getString('titulo')
      if (!titulosPorConta[aid]) titulosPorConta[aid] = {}
      titulosPorConta[aid][t] = true
    }

    // ------------------------------------------------------------------
    // 1) Replicar fichas existentes para as contas que ainda não as têm
    // ------------------------------------------------------------------
    var replicadas = 0
    var campos = [
      'categoria',
      'titulo',
      'pergunta',
      'resposta',
      'fonte',
      'status',
      'origem',
      'approved_at',
      'approved_by',
    ]
    for (var e = 0; e < existentes.length; e++) {
      var orig = existentes[e]
      var origAcc = orig.getString('account_id')
      var titulo = orig.getString('titulo')
      for (var ai = 0; ai < accIds.length; ai++) {
        var target = accIds[ai]
        if (target === origAcc) continue
        if (titulosPorConta[target] && titulosPorConta[target][titulo]) continue
        var copy = new Record(kbCol)
        copy.set('account_id', target)
        for (var cf = 0; cf < campos.length; cf++) {
          var campo = campos[cf]
          var valor = orig.getString(campo)
          if (valor) copy.set(campo, valor)
        }
        try {
          app.save(copy)
          if (!titulosPorConta[target]) titulosPorConta[target] = {}
          titulosPorConta[target][titulo] = true
          replicadas++
        } catch (e3) {
          console.log('[1746000307] falha ao replicar "' + titulo + '" → ' + target + ': ' + e3)
        }
      }
    }
    console.log('[1746000307] fichas replicadas para outras contas: ' + replicadas)

    // ------------------------------------------------------------------
    // 2) As 8 fichas novas (status 'proposta', origem 'ia') em todas as contas
    // ------------------------------------------------------------------
    var FONT_NOVA = 'Síntese IA v0.0.443 — dados oficiais da clínica + Memória da Clínica aprovada'
    var fichas = [
      {
        categoria: 'precos',
        titulo: 'Tabela de Pacotes e Valores Fechados',
        pergunta: 'Quanto custa cada acompanhamento da clínica?',
        resposta:
          'Consulta avulsa: R$ 500 (com um retorno incluído). Método Vita Semestral: R$ 2.220, parcelado em 6x de R$ 415. Método Vita Trimestral: R$ 1.180, parcelado em 4x de R$ 320. Clube Vita: valor sob consulta — eu confirmo com o Dr. Caio e já te retorno. 💛 Na conversa, apresento o Semestral primeiro, explico o que está incluso antes do preço e nunca dou desconto. Prefiro dizer "parcelado" (nada de "sem juros"). A vaga só fica garantida com o pagamento.',
      },
      {
        categoria: 'unidades_horarios',
        titulo: 'Unidades, Dias de Atendimento e Expediente',
        pergunta: 'Quais as unidades e os dias de atendimento?',
        resposta:
          'Temos duas unidades: Alfenas (Praça Dr. Emílio Silveira, 252, Centro) e Carmo do Rio Claro (Rua Dr. Campista César, 70, Centro). Em Alfenas o atendimento é às terças e sextas, com segunda como opção extra. Em Carmo do Rio Claro é às quintas. O expediente da clínica vai das 07h às 20h, no horário de cá. Também temos consulta online pelo Google Meet nos horários vagos da agenda.',
      },
      {
        categoria: 'orientacoes',
        titulo: 'Preparo para a Bioimpedância',
        pergunta: 'Como devo me preparar para a bioimpedância?',
        resposta:
          'Pra bioimpedância ficar certinha, o ideal é vir em jejum (só água, sem comida e sem café ou bebida adocicada por algumas horas antes), sem ter feito atividade física intensa logo antes, sem estar menstruada não é impedimento, mas se preferir a gente pode ajustar o horário. Levar roupa leve e confortável. O exame é rapidinho, leva pouquinhos minutos. Qualquer dúvida sobre o preparo eu mesma te guio com carinho. 🙏',
      },
      {
        categoria: 'geral',
        titulo: 'Primeira Consulta: Como Funciona e o que Levar',
        pergunta: 'O que acontece na primeira consulta?',
        resposta:
          'Na primeira consulta o Dr. Caio escuta sua história, entende seus objetivos e cuidados, analisa seus exames e já monta seu plano. Ela dura um tempinho, então é bom vir com folga na agenda. Traga exames recentes (se tiver — se não tiver, pode ficar tranquila que o Dr. Caio solicita e ajusta) e a lista dos remédios e suplementos que usa. Em Alfenas te espero na Praça Dr. Emílio Silveira, 252, Centro; em Carmo do Rio Claro, na Rua Dr. Campista César, 70, Centro. Deus abençoe sua caminhada! ✨',
      },
      {
        categoria: 'suplementos',
        titulo: 'Planos e Suplementos: Como a Fabiana Responde',
        pergunta: 'A Fabiana indica suplemento ou plano alimentar?',
        resposta:
          'NÃO — e isso é uma proteção pra você. A Fabiana não dá orientação clínica, não interpreta exame e não indica suplemento, dose, plano alimentar nem protocolo. Quando a pergunta for de conteúdo clínico, a resposta é sempre: "vou verificar com o Dr. Caio e já te retorno". A devolutiva vem do Dr. Caio (ou da Fabiana com o retorno dele), nunca inventada. Se a pessoa relatar sintoma, acolher e escalar — ver a ficha de urgências.',
      },
      {
        categoria: 'protocolos',
        titulo: 'Depois da Consulta: Plano Alimentar e Acompanhamento',
        pergunta: 'E depois da consulta, como funciona?',
        resposta:
          'Depois da consulta, o Dr. Caio entrega o plano alimentar e a suplementação ajustados pra você, e o acompanhamento segue conforme o pacote (consultas programadas, devolutiva escrita dos exames e ajustes pelo WhatsApp). Pro dia a dia: dúvida de horário, pagamento, remarcação ou local — pode chamar a Fabiana que eu resolvo. Dúvida sobre o plano, substituição de alimento, ajuste de suplemento ou algo que o Dr. Caio pediu — essa vai pro Dr. Caio responder. Assim ninguém fica sem resposta certa. 💛',
      },
      {
        categoria: 'geral',
        titulo: 'Urgências e Sintomas: Acionar o Dr. Caio',
        pergunta: 'A paciente relata um sintoma. O que a Fabiana faz?',
        resposta:
          'Regra de ouro: NUNCA opinar, NUNCA diagnosticar, NUNCA dar conduta clínica. Acolher primeiro — "Obrigada por me contar, fico feliz que você tenha falado. 💛" — e escalar: a Fabiana encaminha pro Dr. Caio e avisa que ele vai retornar. Em situação de emergência (dor forte, mal-estar súbito, desmaio, algo que não pode esperar), orientar de imediato a procurar o pronto-socorro mais próximo ou ligar SAMU 192. LGPD: conteúdo de conversa não sai do CRM — só metadados (nome, horário, assunto de agenda) circulam entre a Fabiana e o Dr. Caio.',
      },
      {
        categoria: 'unidades_horarios',
        titulo: 'Feriados e Recesso: Aviso e Remarcação',
        pergunta: 'Como a clínica avisa feriado ou recesso?',
        resposta:
          'Quando a clínica pausa (feriado ou recesso), a Fabiana avisa as pacientes com antecedência, com mensagem curtinha e carinhosa, e já oferece a remarcação: primeiro um acolhimento, depois as datas disponíveis após a volta. Quem já tem consulta marcada no dia é remarcada antes — ninguém fica sem resposta. Exemplo do tom: "Oii! Passando pra te avisar com carinho que a clínica estará fechada no dia X. Sua consulta será remarcada — posso te oferecer o dia Y ou Z? 💛". Nada de remarcação automática: a confirmação é sempre humana, da Fabiana.',
      },
    ]

    var criadas = 0
    for (var ai2 = 0; ai2 < accIds.length; ai2++) {
      var accId = accIds[ai2]
      if (!titulosPorConta[accId]) titulosPorConta[accId] = {}
      for (var f = 0; f < fichas.length; f++) {
        var ficha = fichas[f]
        if (titulosPorConta[accId][ficha.titulo]) continue
        var novo = new Record(kbCol)
        novo.set('account_id', accId)
        novo.set('categoria', ficha.categoria)
        novo.set('titulo', ficha.titulo)
        novo.set('pergunta', ficha.pergunta)
        novo.set('resposta', ficha.resposta)
        novo.set('fonte', FONT_NOVA)
        novo.set('status', 'proposta')
        novo.set('origem', 'ia')
        try {
          app.save(novo)
          titulosPorConta[accId][ficha.titulo] = true
          criadas++
        } catch (e4) {
          console.log('[1746000307] falha ao criar "' + ficha.titulo + '" → ' + accId + ': ' + e4)
        }
      }
    }
    console.log('[1746000307] fichas proposta criadas: ' + criadas)
  },
  (app) => {
    // Down: remove apenas as 8 fichas 'proposta'/origem 'ia' criadas aqui
    // (identificadas pelo fonte desta versão). Nada mais é apagado.
    var alvo = "origem = 'ia' && status = 'proposta' && fonte ~ 'Síntese IA v0.0.443'"
    try {
      var recs = app.findRecordsByFilter('knowledge_base', alvo, '', 0, 0)
      for (var i = 0; i < recs.length; i++) app.delete(recs[i])
      console.log('[1746000307/down] removidas ' + recs.length + ' fichas proposta da rodada')
    } catch (e) {
      console.log('[1746000307/down] ' + e)
    }
  },
)
