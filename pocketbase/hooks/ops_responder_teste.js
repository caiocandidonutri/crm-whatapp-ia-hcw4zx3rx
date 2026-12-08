// RESPONDER AGORA (mesmo caminho da IA, mas com erro visível)
// POST /backend/v1/ops/responder-teste?token=...[&confirm=1]
// Body opcional: { "mensagem": "..." }  (se vier, grava antes)
//
// Só funciona com o modo de teste ligado, e só para o JID autorizado.
// Usa a persona REAL, as fichas REAIS, o histórico REAL, quebra em bolhas
// e envia pelo WhatsApp. Devolve cada passo para dar para conferir.
routerAdd('POST', '/backend/v1/ops/responder-teste', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var aplicar = e.request.url.query().get('confirm') === '1'

  var body = {}
  try {
    body = e.requestInfo().body || {}
  } catch (_) {}
  var mensagemNova = String(body.mensagem || '').trim()

  var bruto = ''
  try {
    var recModo = $app.findFirstRecordByFilter('sync_state', 'key = "ai_test_mode"')
    bruto = String(recModo.get('details') || '')
  } catch (_) {}
  if (bruto.indexOf('"enabled":true') === -1)
    return e.json(200, { erro: 'modo de teste desligado' })

  var jid = '553599716747@s.whatsapp.net'
  var mJid = bruto.match(/[0-9]{12,13}@s\.whatsapp\.net/)
  if (mJid) jid = mJid[0]

  // Escolhe a conversa da INSTANCIA CONECTADA (havia varias para o mesmo JID,
  // e a que vinha primeiro apontava para uma instancia morta -> 404).
  var instConectada = ''
  var instTel = ''
  try {
    var insts = $app.findRecordsByFilter(
      'whatsapp_instances',
      'status = "connected"',
      '-updated',
      10,
      0,
    )
    for (var ii = 0; ii < insts.length; ii++) {
      var t = insts[ii].getString('phone_number')
      if (t && t.length > 8) {
        instConectada = insts[ii].getString('instance_name')
        instTel = t
        break
      }
    }
    if (!instConectada && insts.length > 0) instConectada = insts[0].getString('instance_name')
  } catch (_) {}

  var convs = []
  try {
    convs = $app.findRecordsByFilter('conversations', 'remote_jid = {:j}', '', 20, 0, { j: jid })
  } catch (_) {}
  var conv = null
  for (var ci = 0; ci < convs.length; ci++) {
    if (convs[ci].getString('instance_name') === instConectada) conv = convs[ci]
  }
  if (!conv && convs.length > 0) conv = convs[0]
  if (!conv) return e.json(200, { erro: 'conversa nao encontrada' })

  var instancia = conv.getString('instance_name')
  if (instConectada && instancia !== instConectada) instancia = instConectada
  var accountId = conv.getString('account_id')
  var userId = conv.getString('user_id')

  var out = { jid: jid, instancia: instancia }

  // 1) Se veio mensagem nova, grava como paciente
  if (mensagemNova && aplicar) {
    try {
      var msgCol0 = $app.findCollectionByNameOrId('whatsapp_messages')
      var m0 = new Record(msgCol0)
      m0.set('user_id', userId)
      m0.set('account_id', accountId)
      m0.set('instance_name', instancia)
      m0.set('remote_jid', jid)
      m0.set('from_me', false)
      m0.set('push_name', 'Caio Candido')
      m0.set('content', mensagemNova)
      m0.set('message_type', 'conversation')
      m0.set('status', 'received')
      m0.set('timestamp', Math.floor(Date.now() / 1000))
      m0.set('origin', 'paciente')
      m0.set('message_id', 'teste_' + $security.randomString(12))
      $app.save(m0)
      out.mensagem_gravada = m0.id
    } catch (e0) {
      out.erro_gravar = String(e0)
    }
  }

  // 2) Última mensagem do paciente
  var última = null
  try {
    var lista = $app.findRecordsByFilter(
      'whatsapp_messages',
      'remote_jid = {:j} && from_me = false',
      '-created',
      1,
      0,
      { j: jid },
    )
    if (lista.length > 0) última = lista[0]
  } catch (e1) {
    out.erro_busca = String(e1)
  }
  if (!última) return e.json(200, { erro: 'nenhuma mensagem do paciente' })
  out.texto_paciente = última.getString('content').substring(0, 200)

  // 3) Persona
  var persona = ''
  try {
    var ag = $app.findFirstRecordByFilter('ai_agents', 'name = "Fabiana IA"')
    persona = ag.getString('system_prompt')
  } catch (_) {}
  if (!persona) return e.json(200, { erro: 'persona nao encontrada' })

  // 4) Fichas (com sinônimos, igual ao cron)
  var fichas = []
  try {
    fichas = $app.findRecordsByFilter(
      'knowledge_base',
      'account_id = {:a} && status = "aprovada"',
      '+titulo',
      200,
      0,
      { a: accountId },
    )
  } catch (_) {}
  out.fichas_disponiveis = fichas.length

  // 5) Histórico
  var hist = []
  try {
    hist = $app.findRecordsByFilter(
      'whatsapp_messages',
      'remote_jid = {:j} && id != {:id}',
      '-timestamp',
      14,
      0,
      { j: jid, id: última.id },
    )
  } catch (_) {}
  hist.reverse()
  var linhasHist = []
  for (var h = 0; h < hist.length; h++) {
    var hm = hist[h]
    var txt = hm.getString('content')
    if (hm.getString('transcription')) txt = hm.getString('transcription')
    if (!txt || txt.indexOf('[image') === 0 || txt === '[image]') continue
    linhasHist.push(
      '- ' +
        (hm.getBool('from_me') ? 'Atendente/Fabiana' : 'Paciente') +
        ': ' +
        String(txt).substring(0, 200),
    )
  }

  // 6) Monta o prompt
  var textoPaciente = última.getString('content')
  var termos = []
  var palavras = (textoPaciente + ' ' + linhasHist.join(' '))
    .toLowerCase()
    .replace(/[^a-z0-9à-ú\s]/g, ' ')
    .split(/\s+/)
  var stopArr =
    'a o e de da do das dos em no na nos nas um uma uns umas para por com sem que qual quais quando onde como quanto custa vale tem posso pode você voce doutor dr caio'.split(
      ' ',
    )
  var stop = {}
  for (var s = 0; s < stopArr.length; s++) stop[stopArr[s]] = true
  for (var w = 0; w < palavras.length; w++) {
    if (palavras[w].length >= 3 && !stop[palavras[w]] && termos.indexOf(palavras[w]) === -1)
      termos.push(palavras[w])
  }
  var SIN = {
    caro: ['dinheiro', 'preco', 'valor'],
    carinho: ['dinheiro', 'preco'],
    apertado: ['dinheiro', 'sem'],
    apertada: ['dinheiro', 'sem'],
    grana: ['dinheiro'],
    dinheiro: ['preco', 'valor'],
    desconto: ['desconto', 'preco'],
    parcelar: ['parcelamento'],
    parcelado: ['parcelamento'],
    convenio: ['particular', 'convenio'],
    plano: ['convenio', 'particular'],
    vaga: ['horario', 'agenda'],
    remarcar: ['remarcacao', 'reagend'],
    desmarcar: ['remarcacao', 'reagend'],
  }
  for (var k in SIN) {
    if (termos.indexOf(k) !== -1) {
      for (var a2 = 0; a2 < SIN[k].length; a2++) {
        if (termos.indexOf(SIN[k][a2]) === -1) termos.push(SIN[k][a2])
      }
    }
  }
  var pont = []
  for (var i3 = 0; i3 < fichas.length; i3++) {
    var f3 = fichas[i3]
    var hay = (
      f3.getString('pergunta') +
      ' ' +
      f3.getString('titulo') +
      ' ' +
      f3.getString('resposta')
    ).toLowerCase()
    var sc = 0
    for (var t3 = 0; t3 < termos.length; t3++) {
      if (hay.indexOf(termos[t3]) !== -1) sc++
    }
    if (sc > 0) pont.push({ f: f3, s: sc })
  }
  pont.sort(function (x, y) {
    return y.s - x.s
  })
  var linhasFicha = []
  var maxF = pont.length < 6 ? pont.length : 6
  for (var p3 = 0; p3 < maxF; p3++)
    linhasFicha.push(
      '- ' + pont[p3].f.getString('titulo') + ': ' + pont[p3].f.getString('resposta'),
    )
  out.fichas_usadas = linhasFicha.length

  var prompt =
    '<system_instruction>\nSiga estritamente esta Persona/Instrucao:\n' +
    persona +
    '\n</system_instruction>' +
    '\n\n[CONTEXTO DO CONTATO NO CRM]\nNome do contato / Paciente: Caio Candido\nFase do pipeline: lead_novo\n[ FIM DO CONTEXTO ]' +
    '\n\n[POLÍTICA DE ATENDIMENTO]\n- A clínica atende APENAS PARTICULAR — não trabalha com convênio.\n- Responda TODAS as perguntas.\n- NUNCA INVENTE fatos. Sem certeza, diga que vai confirmar com o Dr. Caio.\n[FIM DA POLÍTICA]' +
    (linhasHist.length > 0
      ? '\n\n[HISTÓRICO RECENTE]\n' + linhasHist.join('\n') + '\n[FIM DO HISTÓRICO]'
      : '') +
    (linhasFicha.length > 0
      ? '\n\n[FICHA DE CONHECIMENTO DA CLÍNICA — use como verdade; NÃO invente além disso]\n' +
        linhasFicha.join('\n') +
        '\n[FIM DA FICHA]'
      : '') +
    '\n\n[NOVA MENSAGEM RECEBIDA DO PACIENTE CAIO CANDIDO]:\n' +
    textoPaciente
  out.prompt_chars = prompt.length

  if (!aplicar) return e.json(200, out)

  // 7) Chamar a IA
  var resposta = ''
  try {
    var r = $ai.agent('whatsapp-manager').chat({ user_id: userId, message: prompt })
    resposta = (r && r.content) || ''
    out.ia_ok = true
  } catch (errIA) {
    out.erro_ia = String(errIA)
    return e.json(200, out)
  }
  if (!resposta) return e.json(200, { erro: 'IA devolveu vazio' })
  out.resposta = resposta

  // 8) Bolhas
  var linhas = resposta.split(/\n+/)
  var montadas = []
  for (var l4 = 0; l4 < linhas.length; l4++) {
    var lx = linhas[l4].trim()
    if (!lx) continue
    var fech =
      linhas.length > 2 && l4 >= linhas.length - 1 && montadas.length > 0 && lx.length <= 60
    if (fech) montadas[montadas.length - 1] = montadas[montadas.length - 1] + '\n' + lx
    else montadas.push(lx)
  }
  if (montadas.length === 0) montadas.push(resposta)
  if (montadas.length === 1 && montadas[0].length > 320) {
    var u4 = montadas[0]
    var m4 = u4.lastIndexOf('. ', 240)
    if (m4 > 80) montadas = [u4.substring(0, m4 + 1).trim(), u4.substring(m4 + 1).trim()]
  }
  if (montadas.length > 4) montadas = montadas.slice(0, 3).concat([montadas.slice(3).join('\n')])
  out.bolhas = montadas

  // 9) Enviar
  var apiUrlRaw = $secrets.get('EVOLUTION_API_URL') || ''
  var apiUrl = apiUrlRaw.endsWith('/') ? apiUrlRaw.slice(0, -1) : apiUrlRaw
  var evKey = $secrets.get('EVOLUTION_API_KEY') || ''
  if (!apiUrl || !evKey)
    return e.json(200, { erro: 'credenciais Evolution ausentes', bolhas: montadas })

  var numero = jid.split('@')[0]
  var enviadas = []
  for (var b4 = 0; b4 < montadas.length; b4++) {
    var env = $http.send({
      url: apiUrl + '/message/sendText/' + instancia,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: evKey },
      body: JSON.stringify({ number: numero, text: montadas[b4] }),
      timeout: 20,
    })
    var st = env.statusCode
    enviadas.push({ bolha: montadas[b4], status: st })
    if (st < 200 || st >= 300) {
      try {
        var corpo = ''
        if (env.body) {
          if (typeof env.body === 'string') corpo = env.body
          else corpo = JSON.stringify(env.body)
        }
        enviadas[enviadas.length - 1].erro = String(corpo).substring(0, 300)
      } catch (_) {}
      break
    }
    // registra no CRM
    try {
      var mc = $app.findCollectionByNameOrId('whatsapp_messages')
      var nm = new Record(mc)
      nm.set('user_id', userId)
      nm.set('account_id', accountId)
      nm.set('instance_name', instancia)
      nm.set('remote_jid', jid)
      nm.set('from_me', true)
      nm.set('push_name', 'Assistente')
      nm.set('content', montadas[b4])
      nm.set('message_type', 'conversation')
      nm.set('status', 'pending')
      nm.set('origin', 'ia')
      nm.set('timestamp', Math.floor(Date.now() / 1000))
      nm.set(
        'message_id',
        (env.json && env.json.key && env.json.key.id) || 'ia_' + $security.randomString(12),
      )
      $app.save(nm)
    } catch (_) {}
  }
  out.enviadas = enviadas
  out.total_enviadas = enviadas.length

  return e.json(200, out)
})
