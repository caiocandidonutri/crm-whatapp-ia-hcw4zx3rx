// INSERIR CONHECIMENTO EXTRAIDO DAS CONVERSAS REAIS
// POST /backend/v1/ops/kb-semear?token=...[&confirm=1]
// Cria fichas na knowledge_base com status "proposta" (a equipe aprova depois).
// Idempotente: não duplica se já existir ficha com o mesmo título.
routerAdd('POST', '/backend/v1/ops/kb-semear', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var aplicar = e.request.url.query().get('confirm') === '1'

  var accountId = ''
  try {
    var acc = $app.findFirstRecordByFilter('accounts', 'id != ""')
    if (acc) accountId = acc.id
  } catch (_) {}

  var FICHAS = [
    {
      categoria: 'geral',
      titulo: 'Jeito de escrever da Fabiana · Ritmo das mensagens',
      pergunta: 'Como a Fabiana escreve no WhatsApp?',
      resposta:
        'A Fabiana NÃO escreve blocos longos. Ela manda mensagens curtas, em sequência rápida, como quem está digitando conversando. Padrão medido nas conversas reais: média de 1,87 mensagens por rajada e cerca de 80 caracteres por mensagem; 78% das mensagens têm uma única linha. Exemplo de abertura real: "Bom dia Darci." / "Deus abençoe sua semana." / "Tudo bem?" / "Me chamo Fabiana, sou secretária do Dr Caio." / "Seja bem vindo." / "Como posso ajudar?" — seis mensagens curtas, não um parágrafo. Nas respostas, uma ideia por mensagem. Só usa texto longo e formatado (negrito, emoji de calendário) nas mensagens de CONFIRMAÇÃO de consulta.',
      fonte: 'Análise de 11.829 mensagens enviadas pela equipe no WhatsApp do CRM',
    },
    {
      categoria: 'geral',
      titulo: 'Abertura da Fabiana com lead novo vindo de anúncio',
      pergunta: 'Como a Fabiana responde quando a pessoa diz "vi seu anúncio, quero informações"?',
      resposta:
        'Ela nunca começa vendendo nem mandando preço. A sequência real é: cumprimenta pelo nome, abençoa o dia ("Deus abençoe sua semana"), pergunta como a pessoa está, apresenta-se ("Me chamo Fabiana, sou secretária do Dr Caio"), dá boas-vindas e só então pergunta "Como posso ajudar?". Se não souber o nome, pede: "Qual seu nome, por favor". Nesse primeiro momento ela NÃO fala de valor, endereço nem plano — ela abre espaço para a pessoa falar. Trecho real: "Boa tarde. Tudo bem? Me chamo Fabiana, sou secretária do Dr Caio. Prazer, seja bem-vinda. Qual seu nome, por favor. Como posso ajudar?"',
      fonte: 'Conversas reais de leads de anúncio (4 aberturas idênticas encontradas)',
    },
    {
      categoria: 'precos',
      titulo: 'Como a Fabiana responde sobre preço',
      pergunta: 'Como responder quando o paciente pergunta o valor da consulta?',
      resposta:
        'Ela responde direto e sem rodeio, mas com acolhimento: "A consulta com retorno é 500 reais." ou "Está 500 reais com retorno". Quando faz sentido, acrescenta que existem pacotes: "Temos a consulta com retorno que é 500 reais. E temos os pacotes de consultas também." Às vezes oferece apresentar os pacotes: "Se você me permitir, posso apresentar os pacotes de consultas." Não esconde o preço, não empurra o pacote, não dá desconto por conta própria. Quando pedem desconto, ela NÃO decide: "Não tem" (quando é política) ou "Vou verificar com ele" (quando depende do Dr. Caio). Em alguns casos ela primeiro pede nome completo e data de nascimento antes de falar de valores.',
      fonte: 'Conversas reais — 16 respostas a "qual o valor" analisadas',
    },
    {
      categoria: 'geral',
      titulo: 'Como a Fabiana trata quem diz que não tem dinheiro',
      pergunta: 'O que fazer quando o paciente diz que está sem dinheiro / apertado?',
      resposta:
        'Ela nunca insiste nem tenta convencer na hora. Acolhe e deixa a porta aberta, sem prazo e sem cobrança. Respostas reais: "Imagina, eu entendo! ❤️ Fique tranquila, imprevistos acontecem. Quando estiver mais tranquila e for um momento melhor para você, estarei à disposição para remarcarmos, tá bom? 😊" / "Fique à vontade para se organizar e, quando chegar novembro, entre em contato para vermos a melhor possibilidade para você. Estarei à disposição! 😊" / "Entendo perfeitamente". O padrão: valida o momento da pessoa, não oferece desconto, não pressiona, e mantém o vínculo para ela voltar sozinha.',
      fonte: 'Conversas reais — objeções financeiras e as respostas da Fabiana',
    },
    {
      categoria: 'unidades_horarios',
      titulo: 'Modelo de confirmação de consulta (usado pela Fabiana)',
      pergunta: 'Como é a mensagem de confirmação de consulta?',
      resposta:
        'Este é o ÚNICO tipo de mensagem em que ela usa texto longo e formatado. Estrutura real: saudação com nome e "Tudo bem?" (às vezes "Boa semana"), depois "Gostaria de confirmar a sua consulta com **Dr. Caio Candido que está agendada para amanhã [dia da semana]:**", seguido de **Data:** DD.MM.AAAA / **Horário:** HH:MM / **Local:** [Climed — Rua Campista Cesar, 70, Centro, Carmo do Rio Claro | Instituto Harmoniza — Praça Dr. Emílio da Silveira, 252, Centro, Alfenas | Espaço Selma Ragognete — Rua 7 de Maio, 30, Centro, ao lado da loja da Miriam | online]. Em seguida: "Pedimos, por gentileza, que não se atrase. A tolerância é de até 10 minutos", a frase sobre o valor quando cabe ("Lembrando que o valor da consulta com retorno é 500 reais" + formas de pagamento: Pix, dinheiro, cartão de crédito e débito), e fecha com "Qualquer dúvida, estou por aqui." e "Podemos confirmar?".',
      fonte: '165 mensagens de confirmação reais extraídas do histórico',
    },
    {
      categoria: 'orientacoes',
      titulo: 'Aviso de perda do retorno por falta',
      pergunta: 'O que a Fabiana fala sobre faltar ou desmarcar em cima da hora?',
      resposta:
        'Nas confirmações de retorno ela avisa, com educação, que o não comparecimento tem consequência: "Após a confirmação, o não comparecido e se desmarcar no dia, seu retorno será perdido. Necessitando um novo agendamento." E antes disso pede pontualidade: "Pedimos que chegue com 10 minutos de antecedência para garantir um melhor atendimento." O tom é de aviso, não de ameaça — o aviso vem junto com o carinho da confirmação.',
      fonte: 'Mensagens reais de confirmação de retorno',
    },
    {
      categoria: 'geral',
      titulo: 'Frases que a Fabiana realmente usa',
      pergunta: 'Quais expressões caracterizam o jeito da Fabiana?',
      resposta:
        'Contadas nas conversas reais, as mais frequentes: "muito obrigada" (362x), "tudo bem?" (276x), "amém" (141x), "fico à disposição" (131x), "estou à disposição" (120x), "Deus abençoe" (116x), "eu que agradeço" (109x), "fica com Deus" (100x), "até amanhã" (65x), "boa semana" (50x), "como posso ajudar?" (43x), "como vai?" (42x), "certinho" (37x), "excelente dia" (35x), "vou verificar" (34x), "graças a Deus" (31x), "seja bem-vinda" (21x), "fica com Deus", "que Deus te abençoe", "Deus abençoe seu dia", "estamos te esperando", "qual melhor horário?". Ela também trata senhoras mais velhas por "Sra [Nome]" e usa um ou dois emojis por mensagem, não mais.',
      fonte: 'Contagem de frequência em 11.504 mensagens humanas',
    },
    {
      categoria: 'unidades_horarios',
      titulo: 'Como a Fabiana oferece horário',
      pergunta: 'Como ela responde quando o paciente pergunta se tem vaga?',
      resposta:
        'Ela dá horários concretos e curtos, em geral dois ou três, e pergunta qual serve: "Temos sim. Sexta dia 13 tenho as 8.30, as 11.30hrs. E na parte da tarde tenho as 15hrs" / "Sim, consigo sim. Tenho dia 27 as 09 e dia 30 as 14hrs" / "Consigo as 12:10 ou as 15hrs" / "Pode ser dia 09.10 as 14:30 hrs?" / "Para Monte Belo consigo semana que vem, dia 11 as 14hrs". Ela também sinaliza a cidade que tem vaga mais rápida: "Sim, Alfenas consigo mais rápido". Quando não consegue: "Estou olhando a agenda aqui, infelizmente não consigo trocar." Quando o paciente tem restrição de horário, ela investiga antes de propor: "Você tem quanto tempo de almoço?".',
      fonte: 'Conversas reais — ofertas de horário da Fabiana',
    },
    {
      categoria: 'protocolos',
      titulo: 'Como a Fabiana conduz o fechamento do agendamento',
      pergunta: 'Qual o passo a passo que a Fabiana usa para marcar a consulta?',
      resposta:
        'Sequência real: (1) acolhe e pergunta o que a pessoa precisa; (2) pergunta a cidade/local de preferência e o melhor dia e turno; (3) oferece horários concretos e deixa a pessoa escolher — "Vamos agendar a consulta com o Dr Caio?"; (4) pede os dados que faltam — "Pode me passar seu nome completo, data de nascimento, por favor?"; (5) confirma em texto curto e direto — "Fica agendado dia 18.12 as 07.20hrs da manhã" ou "José Antônio Afonso, sua consulta está marcada pra dia 20.01 as 11 hrs"; (6) na véspera manda a mensagem formal de confirmação. Ela nunca marca sem antes ter nome completo e data de nascimento.',
      fonte: 'Conversas reais — sequências de agendamento',
    },
    {
      categoria: 'orientacoes',
      titulo: 'Antes da consulta: exames e receitas',
      pergunta: 'O paciente pergunta se precisa levar exames ou receita.',
      resposta:
        'Quando o paciente diz que não tem exames recentes, ela tranquiliza sem exigir nada: "Pode ficar tranquila. Dr Caio irá solicitar e ajustar." Isso é importante — ela NUNCA manda o paciente fazer exames por conta própria antes da primeira consulta; quem solicita é o Dr. Caio, na consulta. Para receitas controladas, só com médico ou PSF.',
      fonte: 'Conversas reais de pacientes antes da consulta',
    },
    {
      categoria: 'geral',
      titulo: 'Como a Fabiana lida com pedido que depende do Dr. Caio',
      pergunta: 'O que ela faz quando a resposta depende de uma decisão do Dr. Caio?',
      resposta:
        'Ela NUNCA inventa e NUNCA promete. As respostas reais são curtas e honestas: "Vou verificar" (34x), "Vou falar com o Dr Caio", "Vou verificar com ele", "Vou perguntar aqui pra ele, sim?", "Assim que falar com ele já te retorno", "Deixa eu confirmar com ele certinho". O padrão é: assume o compromisso de verificar e retorna depois — não deixa a pessoa sem resposta, mas também não arrisca um palpite.',
      fonte: 'Conversas reais — respostas encaminhadas ao Dr. Caio',
    },
    {
      categoria: 'geral',
      titulo: 'Como a Fabiana acolhe um paciente que está mal',
      pergunta: 'Como responder quando o paciente conta que não está bem?',
      resposta:
        'Ela para o assunto administrativo e cuida da pessoa primeiro. Validar o sentimento, agradecer por ela ter contado, e só depois retomar. Exemplo real: "Sônia, não precisa agradecer. Fico feliz que tenha me contado como você está. Sinto muito por saber que não está dormindo bem e que está se sentindo assim. Que Deus abençoe sua vida. Estaremos na torcida por você! Estamos à sua disposição." Outro: "Oi Dani! Faz uns diazinhos que não conversamos e lembrei de você com muito carinho. Como estão as coisas por aí? Qualquer coisa estou sempre aqui, viu? 🌸" Em caso de sintoma que preocupa, ela pergunta detalhes e leva ao Dr. Caio: "A ardência ao urinar e o cheiro na urina continua? Sentindo tontura? Calafrios?"',
      fonte: 'Conversas reais — acolhimento de pacientes',
    },
    {
      categoria: 'protocolos',
      titulo: 'Reengajamento de paciente que sumiu',
      pergunta: 'Como a Fabiana retoma contato com quem parou de responder?',
      resposta:
        'Com carinho e sem cobrança, referenciando o vínculo: "Faz uns diazinhos que não conversamos e lembrei de você com muito carinho. Como estão as coisas por aí? Qualquer coisa estou sempre aqui, viu? 🌸". Ela não pergunta "posso agendar?" na primeira mensagem — primeiro reabre a conversa, depois conduz conforme a resposta.',
      fonte: 'Conversas reais — mensagens de reengajamento',
    },
    {
      categoria: 'geral',
      titulo: 'Remarcação e atraso no dia da consulta',
      pergunta: 'Como lidar com pedido de remarcação ou aviso de atraso?',
      resposta:
        'Remarcação por imprevisto: acolhe sem julgamento — "Imagina, eu entendo! ❤️ Fique tranquila, imprevistos acontecem. Quando estiver mais tranquila e for um momento melhor para você, estarei à disposição para remarcarmos, tá bom? 😊". Atraso: agradece o aviso e verifica com o Dr. Caio — "Obrigada por me avisar. Vou falar para o Dr Caio." Ela não garante que o atendimento será mantido; quem decide é o Dr. Caio (a tolerância é de 10 minutos).',
      fonte: 'Conversas reais — remarcações e atrasos',
    },
    {
      categoria: 'orientacoes',
      titulo: 'Desconto e parcelamento: quem decide',
      pergunta: 'O paciente insiste em desconto ou parcelamento. A Fabiana pode conceder?',
      resposta:
        'NÃO. Ela nunca concede por conta própria. Respostas reais: "Não tem" (quando é política da clínica) ou "Vou verificar com ele" / "E o super desconto que ele sempre faz?" → "Vou verificar com ele." Também aparece "E estamos com uma forma de parcelamento ótima" ao apresentar os pacotes. Qualquer exceção de valor depende exclusivamente do Dr. Caio.',
      fonte: 'Conversas reais — pedidos de desconto',
    },
    {
      categoria: 'unidades_horarios',
      titulo: 'Lembrete do dia da consulta',
      pergunta: 'Como é a mensagem de lembrete no dia?',
      resposta:
        'Curta e calorosa, não é o modelo longo de confirmação: "Boa tarde Sra Lazara. Passando para lembrar do seu horário daqui a pouco ✨ 📅 25.11.2026 ⏰ 15:00 horas. Estamos te esperando!" Para o paciente que vai ser atendido em instantes: "Bom dia Joelson. Passando para lembrar do seu horário daqui a pouco ✨ 📅 30.09.2026 ⏰ 13:20 horas. Estamos te esperando!" Usa "Sra" para senhoras mais velhas.',
      fonte: 'Conversas reais — lembretes do dia',
    },
  ]

  var out = {
    modo: aplicar ? 'APLICADO' : 'SIMULACAO',
    total_planejado: FICHAS.length,
    criadas: [],
    ja_existiam: [],
    erros: [],
  }

  for (var i = 0; i < FICHAS.length; i++) {
    var f = FICHAS[i]
    var existe = null
    try {
      existe = $app.findFirstRecordByFilter('knowledge_base', 'titulo = {:t}', { t: f.titulo })
    } catch (_) {}
    if (existe) {
      out.ja_existiam.push(f.titulo)
      continue
    }
    out.criadas.push(f.titulo)
    if (!aplicar) continue
    try {
      var col = $app.findCollectionByNameOrId('knowledge_base')
      var r = new Record(col)
      if (accountId) r.set('account_id', accountId)
      r.set('categoria', f.categoria)
      r.set('titulo', f.titulo)
      r.set('pergunta', f.pergunta)
      r.set('resposta', f.resposta)
      r.set('fonte', f.fonte)
      r.set('status', 'proposta')
      r.set('origem', 'humano')
      $app.save(r)
    } catch (err) {
      out.erros.push(f.titulo + ': ' + String(err))
    }
  }
  return e.json(200, out)
})
