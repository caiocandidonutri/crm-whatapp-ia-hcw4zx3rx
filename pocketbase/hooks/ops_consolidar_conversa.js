// CONSOLIDAR AS CONVERSAS DO NÚMERO DE TESTE
// POST /backend/v1/ops/consolidar-conversa?token=...[&confirm=1]
//
// Problema: o mesmo JID tinha 4 conversas, uma por instância fantasma. O webhook
// procurava a conversa pela instância do evento, achava uma que não é a ativa e
// concluía "IA desligada" — então a mensagem entrava SEM pending_ai_response e o
// cron nunca tinha nada na fila.
//
// O que faz:
//  1. Descobre a instância realmente conectada.
//  2. Mantém a conversa dessa instância (criando se faltar).
//  3. Move para ela as mensagens das outras e APAGA as duplicadas.
// Só age no JID autorizado no modo de teste.
routerAdd('POST', '/backend/v1/ops/consolidar-conversa', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var aplicar = e.request.url.query().get('confirm') === '1'

  // Só o JID do modo de teste
  var jid = ''
  try {
    var recModo = $app.findFirstRecordByFilter('sync_state', 'key = "ai_test_mode"')
    var bruto = String(recModo.get('details') || '')
    var m = bruto.match(/[0-9]{12,13}@s\.whatsapp\.net/)
    if (m) jid = m[0]
  } catch (_) {}
  if (!jid) return e.json(200, { erro: 'modo de teste sem JID' })

  // Instância conectada
  var alvo = ''
  var tel = ''
  try {
    var insts = $app.findRecordsByFilter(
      'whatsapp_instances',
      'status = "connected"',
      '-updated',
      10,
      0,
    )
    for (var i = 0; i < insts.length; i++) {
      var t = insts[i].getString('phone_number')
      if (t && t.length > 8) {
        alvo = insts[i].getString('instance_name')
        tel = t
        break
      }
    }
  } catch (_) {}
  if (!alvo) return e.json(200, { erro: 'nenhuma instancia conectada no banco' })

  var agentId = ''
  try {
    var ag = $app.findFirstRecordByFilter('ai_agents', 'name = "Fabiana IA"')
    agentId = ag.id
  } catch (_) {}

  var convs = []
  try {
    convs = $app.findRecordsByFilter('conversations', 'remote_jid = {:j}', '', 30, 0, { j: jid })
  } catch (err) {
    return e.json(200, { erro: String(err) })
  }

  var out = {
    modo: aplicar ? 'APLICADO' : 'SIMULACAO',
    jid: jid,
    instancia_alvo: alvo,
    telefone: tel,
    encontradas: convs.map(function (c) {
      return { id: c.id, instancia: c.getString('instance_name'), ai: c.getBool('ai_enabled') }
    }),
    manter: '',
    apagar: [],
    movidas: 0,
    erros: [],
  }

  var manter = null
  for (var k = 0; k < convs.length; k++) {
    if (convs[k].getString('instance_name') === alvo) manter = convs[k]
  }

  var base = convs.length > 0 ? convs[0] : null

  if (aplicar) {
    if (!manter) {
      try {
        var col = $app.findCollectionByNameOrId('conversations')
        manter = new Record(col)
        if (base) {
          manter.set('user_id', base.getString('user_id'))
          manter.set('account_id', base.getString('account_id'))
        }
        manter.set('instance_name', alvo)
        manter.set('remote_jid', jid)
        manter.set('type', 'individual')
        manter.set('last_message', '')
        manter.set('last_message_timestamp', Math.floor(Date.now() / 1000))
        manter.set('unread_count', 0)
        $app.save(manter)
        out.criada = manter.id
      } catch (e1) {
        return e.json(200, { erro_criar: String(e1) })
      }
    }
    out.manter = manter.id

    try {
      manter.set('ai_enabled', true)
      if (agentId) manter.set('ai_agent_id', agentId)
      manter.set('archived', false)
      $app.save(manter)
    } catch (e2) {
      out.erros.push('ajustar principal: ' + String(e2))
    }

    // Apagar as outras conversas do mesmo JID
    for (var d = 0; d < convs.length; d++) {
      if (convs[d].id === manter.id) continue
      out.apagar.push(convs[d].id)
      try {
        $app.delete(convs[d])
      } catch (e3) {
        out.erros.push('apagar ' + convs[d].id + ': ' + String(e3))
      }
    }

    // Mover TODAS as mensagens do JID para a instância real
    try {
      var msgs = $app.findRecordsByFilter('whatsapp_messages', 'remote_jid = {:j}', '', 500, 0, {
        j: jid,
      })
      for (var mm = 0; mm < msgs.length; mm++) {
        if (msgs[mm].getString('instance_name') === alvo) continue
        msgs[mm].set('instance_name', alvo)
        $app.saveNoValidate(msgs[mm])
        out.movidas++
      }
    } catch (e4) {
      out.erros.push('mover msgs: ' + String(e4))
    }
  } else {
    for (var p = 0; p < convs.length; p++) {
      if (convs[p].getString('instance_name') !== alvo) out.apagar.push(convs[p].id)
    }
  }

  return e.json(200, out)
})
