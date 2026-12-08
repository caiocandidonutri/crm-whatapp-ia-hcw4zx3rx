// APONTAR O TESTE PARA A INSTANCIA REAL — POST /backend/v1/ops/fix-instancia-teste?token=...[&confirm=1]
//
// A conversa do JID de teste estava apontando para uma instancia morta
// (instance_1785377018448), por isso o envio dava 404 "Not Found".
// Aqui descobrimos a instancia realmente conectada com o numero da clinica e
// movemos a conversa (e a mensagem pendente) para ela.
routerAdd('POST', '/backend/v1/ops/fix-instancia-teste', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var aplicar = e.request.url.query().get('confirm') === '1'
  var jid = '553599716747@s.whatsapp.net'

  // 1) Descobrir a instancia conectada
  var conectada = ''
  var conectadaTel = ''
  try {
    var insts = $app.findRecordsByFilter(
      'whatsapp_instances',
      'status = "connected"',
      '-updated',
      10,
      0,
    )
    // preferir a que tem telefone
    for (var i = 0; i < insts.length; i++) {
      var tel = insts[i].getString('phone_number')
      if (tel && tel.length > 8) {
        conectada = insts[i].getString('instance_name')
        conectadaTel = tel
        break
      }
    }
    if (!conectada && insts.length > 0) conectada = insts[0].getString('instance_name')
  } catch (err) {
    return e.json(200, { erro: String(err) })
  }
  if (!conectada) return e.json(200, { erro: 'nenhuma instancia conectada' })

  var out = {
    modo: aplicar ? 'APLICADO' : 'SIMULACAO',
    instancia_conectada: conectada,
    telefone: conectadaTel,
  }

  // 2) Ver as outras conversas desse JID
  var convs = []
  try {
    convs = $app.findRecordsByFilter('conversations', 'remote_jid = {:j}', '', 20, 0, { j: jid })
  } catch (_) {}
  out.conversas = convs.map(function (c) {
    return {
      id: c.id,
      instancia: c.getString('instance_name'),
      ai_enabled: c.getBool('ai_enabled'),
      arquivada: c.getBool('archived'),
      account_id: c.getString('account_id'),
    }
  })

  // 3) Escolher a conversa da instancia certa (ou criar)
  var alvo = null
  for (var k = 0; k < convs.length; k++) {
    if (convs[k].getString('instance_name') === conectada) alvo = convs[k]
  }

  if (aplicar) {
    var agentId = ''
    try {
      var ag = $app.findFirstRecordByFilter('ai_agents', 'name = "Fabiana IA"')
      agentId = ag.id
    } catch (_) {}

    if (!alvo) {
      try {
        var col = $app.findCollectionByNameOrId('conversations')
        alvo = new Record(col)
        var base = convs.length > 0 ? convs[0] : null
        if (base) {
          alvo.set('user_id', base.getString('user_id'))
          alvo.set('account_id', base.getString('account_id'))
        }
        alvo.set('instance_name', conectada)
        alvo.set('remote_jid', jid)
        alvo.set('type', 'individual')
        alvo.set('last_message', '')
        alvo.set('last_message_timestamp', Math.floor(Date.now() / 1000))
        alvo.set('unread_count', 0)
        if (agentId) alvo.set('ai_agent_id', agentId)
        alvo.set('ai_enabled', true)
        alvo.set('archived', false)
        $app.save(alvo)
        out.conversa_criada = alvo.id
      } catch (e1) {
        out.erro_criar = String(e1)
      }
    } else {
      try {
        alvo.set('ai_enabled', true)
        if (agentId) alvo.set('ai_agent_id', agentId)
        alvo.set('archived', false)
        $app.save(alvo)
        out.conversa_ajustada = alvo.id
      } catch (e2) {
        out.erro_ajustar = String(e2)
      }
    }

    // 4) Mover as mensagens de teste pendentes para a instancia certa
    try {
      var pend = $app.findRecordsByFilter(
        'whatsapp_messages',
        'remote_jid = {:j} && pending_ai_response = true',
        '',
        50,
        0,
        { j: jid },
      )
      out.mensagens_pendentes = pend.length
      for (var p = 0; p < pend.length; p++) {
        pend[p].set('instance_name', conectada)
        if (alvo) {
          pend[p].set('account_id', alvo.getString('account_id'))
          pend[p].set('user_id', alvo.getString('user_id'))
        }
        $app.saveNoValidate(pend[p])
      }
      out.mensagens_movidas = pend.length
    } catch (e3) {
      out.erro_mover = String(e3)
    }
  }

  out.instancia_alvo = conectada
  return e.json(200, out)
})
