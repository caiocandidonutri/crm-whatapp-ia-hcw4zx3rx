routerAdd(
  'POST',
  '/backend/v1/whatsapp/send-message',
  (e) => {
    const body = e.requestInfo().body || {}
    const { instanceName, number, text } = body

    if (!instanceName || !number || !text) {
      throw new BadRequestError('Parâmetros ausentes: instanceName, number, text')
    }

    const userId = e.auth?.id
    if (!userId) {
      throw new UnauthorizedError('Não autorizado')
    }

    let instRecord = null
    try {
      instRecord = $app.findFirstRecordByFilter(
        'whatsapp_instances',
        'instance_name = {:instanceName} && user_id = {:userId}',
        { instanceName, userId },
      )
    } catch (_) {
      throw new ForbiddenError('Instância não encontrada ou não pertence ao usuário')
    }

    const apiUrl = $secrets.get('EVOLUTION_API_URL')
    const apiKey = $secrets.get('EVOLUTION_API_KEY')

    if (!apiUrl || !apiKey) {
      throw new InternalServerError('Configurações da Evolution API não encontradas')
    }

    let url = apiUrl
    if (url.endsWith('/')) url = url.slice(0, -1)

    // O front envia activeConversation.remote_jid no campo `number`. Pode vir como:
    //   - "12345@g.us"           (grupo)
    //   - "12345@s.whatsapp.net" (individual, com domínio)
    //   - "12345"                (número solto)
    // Antes: split('@')[0] + '@s.whatsapp.net' quebrava o JID de grupo em
    // pseudo-JID individual, criando uma "conversa nova" sem nome toda vez
    // que o user mandava msg para grupo. Agora preservamos o JID original
    // pro storage e mandamos pra Evolution o formato canônico de cada tipo.
    const incoming = String(number)
    const isGroup = incoming.endsWith('@g.us')
    const hasDomain = incoming.indexOf('@') !== -1
    const remoteJid = hasDomain ? incoming : incoming + '@s.whatsapp.net'
    const evolutionNumber = isGroup ? incoming : incoming.split('@')[0]

    const { quotedMessageId } = body
    const payload = { number: evolutionNumber, text }
    if (quotedMessageId) {
      try {
        const quotedRec = $app.findRecordById('whatsapp_messages', quotedMessageId)
        const qMsgId = quotedRec.getString('message_id')
        if (qMsgId) {
          payload.quoted = {
            key: {
              id: qMsgId,
              remoteJid: quotedRec.getString('remote_jid'),
              fromMe: quotedRec.getBool('from_me'),
            },
            message: {
              conversation: quotedRec.getString('content') || '',
            },
          }
        }
      } catch (_) {}
    }

    // ---- TRAVA DE ENVIO (interruptor mestre) ----
    // O envio humano pelo chat continua funcionando; o que NÃO sai é o reenvio
    // automático de uma mensagem que falhou. Sem o interruptor ligado, o item
    // entra na fila como 'cancelled' e o médico vê a falha na hora.
    var enviarAutomaticoLigado = false
    try {
      var gateRec = $app.findFirstRecordByFilter('sync_state', "key = 'enviar_automatico'")
      var gateTexto = String(gateRec.get('details') || '')
      enviarAutomaticoLigado =
        gateTexto.indexOf('"enabled":true') !== -1 || gateTexto.indexOf('"enabled": true') !== -1
    } catch (_) {
      enviarAutomaticoLigado = false
    }

    // ---- FILA DE ENVIO REAL: todo envio é enfileirado ANTES do POST ----
    let accountId = ''
    try {
      const member = $app.findFirstRecordByFilter('account_members', 'user_id = {:userId}', {
        userId,
      })
      accountId = member.getString('account_id')
    } catch (_) {}

    const queueCol = $app.findCollectionByNameOrId('whatsapp_send_queue')
    const qItem = new Record(queueCol)
    if (accountId) qItem.set('account_id', accountId)
    qItem.set('instance_name', instanceName)
    qItem.set('remote_jid', remoteJid)
    qItem.set('content', text)
    qItem.set('message_type', 'conversation')
    // Envio MANUAL do médico no chat — o worker da fila processa itens manuais
    // mesmo com o kill-switch global pausado (automações seguem bloqueadas).
    try {
      if (queueCol.fields.getByName('origin')) qItem.set('origin', 'manual')
    } catch (_) {}
    qItem.set('status', 'processing')
    qItem.set('retry_count', 0)
    qItem.set('max_retries', 5)
    $app.save(qItem)

    // Pré-checagem de sessão: instância fora de 'connected' no banco = sessão
    // morta → nem tenta a Evolution; enfileira direto como 'queued'.
    const precheckDead = !instRecord || instRecord.getString('status') !== 'connected'

    let res = null
    let sendFailed = false
    if (precheckDead) {
      sendFailed = true
    } else {
      try {
        res = $http.send({
          url: `${url}/message/sendText/${instanceName}`,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: apiKey,
          },
          body: JSON.stringify(payload),
          timeout: 6,
        })
        if (res.statusCode !== 200 && res.statusCode !== 201) {
          sendFailed = true
        }
      } catch (httpErr) {
        sendFailed = true
      }
    }

    if (!sendFailed) {
      // SUCESSO: fecha o item da fila como 'sent' (idempotência via message_id).
      const parsedResOk = res.json || {}
      const sentKeyIdOk = parsedResOk.key?.id || ''
      try {
        qItem.set('status', 'sent')
        qItem.set('sent_at', new Date().toISOString())
        if (sentKeyIdOk) qItem.set('message_id', sentKeyIdOk)
        qItem.set('last_error', '')
        $app.saveNoValidate(qItem)
      } catch (_) {}
    }

    if (sendFailed) {
      let errBody = ''
      try {
        errBody = res && res.body ? new TextDecoder().decode(res.body) : ''
      } catch (err) {}
      $app
        .logger()
        .error(
          '[send-message] envio falhou — mensagem enfileirada para retry',
          'instanceName',
          instanceName,
          'remote_jid',
          remoteJid,
          'status',
          res ? res.statusCode : 'sem_resposta',
          'precheck_dead',
          precheckDead,
          'body',
          errBody,
        )

      var errorDetail = ''
      try {
        if (res.json) {
          var parsed = res.json
          if (parsed.error) {
            errorDetail =
              typeof parsed.error === 'string' ? parsed.error : JSON.stringify(parsed.error)
          } else if (parsed.message) {
            errorDetail =
              typeof parsed.message === 'string' ? parsed.message : JSON.stringify(parsed.message)
          } else if (parsed.response && parsed.response.message) {
            errorDetail = parsed.response.message
          }
        }
      } catch (_) {}

      if (!errorDetail && errBody) {
        try {
          var parsedBody = JSON.parse(errBody)
          if (parsedBody.error) {
            errorDetail =
              typeof parsedBody.error === 'string'
                ? parsedBody.error
                : JSON.stringify(parsedBody.error)
          } else if (parsedBody.message) {
            errorDetail =
              typeof parsedBody.message === 'string'
                ? parsedBody.message
                : JSON.stringify(parsedBody.message)
          }
        } catch (_) {
          if (errBody.length < 500) errorDetail = errBody
        }
      }

      // Enfileira como 'queued' — a mensagem NUNCA evapora. Com o interruptor
      // mestre LIGADO o worker reenvia com backoff e teto de 3 tentativas; com
      // ele DESLIGADO o item fica 'cancelled' e NADA é reenviado automaticamente.
      // Foi o reenvio sem teto que gerou as 692 mensagens de 29/12.
      try {
        qItem.set('status', enviarAutomaticoLigado ? 'queued' : 'cancelled')
        qItem.set('retry_count', 0)
        qItem.set('next_retry_at', new Date(Date.now() + 60 * 1000).toISOString())
        var motivoFalha = precheckDead
          ? 'Sessão do WhatsApp offline no momento do envio'
          : res
            ? 'HTTP ' + res.statusCode + (errorDetail ? ' — ' + errorDetail : '')
            : 'Falha na conexão HTTP'
        qItem.set(
          'last_error',
          (enviarAutomaticoLigado ? '' : 'reenvio automático desligado — ') + motivoFalha,
        )
        $app.saveNoValidate(qItem)
      } catch (qSaveErr) {
        $app.logger().warn('[send-message] falha ao salvar item da fila', 'error', String(qSaveErr))
      }

      // Grava a mensagem no chat com status 'queued' — aparece como aguardando.
      const msgColQ = $app.findCollectionByNameOrId('whatsapp_messages')
      const msgRecordQ = new Record(msgColQ)
      msgRecordQ.set('user_id', userId)
      if (accountId) msgRecordQ.set('account_id', accountId)
      msgRecordQ.set('instance_name', instanceName)
      msgRecordQ.set('remote_jid', remoteJid)
      msgRecordQ.set('from_me', true)
      msgRecordQ.set('content', text)
      msgRecordQ.set('message_type', 'conversation')
      msgRecordQ.set('status', 'queued')
      msgRecordQ.set('timestamp', Math.floor(Date.now() / 1000))
      const crmMsgId = 'crm_' + $security.randomString(16)
      msgRecordQ.set('message_id', crmMsgId)
      try {
        if (msgColQ.fields.getByName('origin')) msgRecordQ.set('origin', 'humano_crm')
      } catch (_) {}
      try {
        $app.saveNoValidate(msgRecordQ)
        try {
          qItem.set('message_id', crmMsgId)
          $app.saveNoValidate(qItem)
        } catch (_) {}
      } catch (saveQErr) {
        $app
          .logger()
          .warn('[send-message] falha ao gravar mensagem queued no chat', 'error', String(saveQErr))
      }

      // Mantém a conversa no topo da lista com a mensagem aguardando.
      try {
        const convQ = $app.findFirstRecordByFilter(
          'conversations',
          'instance_name = {:instanceName} && remote_jid = {:remoteJid}',
          { instanceName, remoteJid },
        )
        convQ.set('last_message', text)
        convQ.set('last_message_timestamp', Math.floor(Date.now() / 1000))
        $app.saveNoValidate(convQ)
      } catch (_) {}

      var userMessage =
        'WhatsApp offline: mensagem enfileirada e sai automaticamente quando a sessão reconectar.'
      if (errorDetail) {
        userMessage = userMessage + ' (' + errorDetail + ')'
      }
      return e.json(200, {
        success: true,
        queued: true,
        queueId: qItem.id,
        message: msgRecordQ,
        detail: userMessage,
      })
    }

    const msgCol = $app.findCollectionByNameOrId('whatsapp_messages')
    const msgRecord = new Record(msgCol)
    msgRecord.set('user_id', userId)
    if (accountId) msgRecord.set('account_id', accountId)
    msgRecord.set('instance_name', instanceName)
    msgRecord.set('remote_jid', remoteJid)
    msgRecord.set('from_me', true)
    msgRecord.set('content', text)
    msgRecord.set('message_type', 'conversation')
    msgRecord.set('status', 'pending')
    msgRecord.set('timestamp', Math.floor(Date.now() / 1000))
    if (msgCol.fields.getByName('origin')) {
      msgRecord.set('origin', 'humano_crm')
    }

    const parsedRes = res.json || {}
    const sentKeyId = parsedRes.key?.id || 'crm_' + $security.randomString(16)
    msgRecord.set('message_id', sentKeyId)

    // [dedupe] Verificação pré-insert por (message_id, instance_name, remote_jid).
    // CONVENÇÃO CORRETA (v0.0.438): "no rows in result set" no catch = mensagem
    // NÃO existe = NOVA → gravar. Descartar SOMENTE quando a verificação
    // ENCONTRAR registro com a mesma chave tripla.
    let jaExiste = false
    try {
      $app.findFirstRecordByFilter(
        'whatsapp_messages',
        'message_id = {:mid} && instance_name = {:iname} && remote_jid = {:rj}',
        { mid: sentKeyId, iname: instanceName, rj: remoteJid },
      )
      jaExiste = true
    } catch (dedupeErr) {
      if (String(dedupeErr).indexOf('no rows') < 0) {
        $app
          .logger()
          .warn(
            '[dedupe] consulta de duplicidade falhou — seguindo para gravação (save valida)',
            'message_id',
            sentKeyId,
            'err',
            String(dedupeErr),
          )
      }
    }
    if (jaExiste) {
      $app.logger().info('[dedupe] message_id ' + sentKeyId + ' já existe via send-text — pulado')
      return e.json(200, { success: true, dedupe: true, message: msgRecord })
    }

    $app.save(msgRecord)

    // Fechar pendências abertas do contato/conversa como resolvida_auto
    try {
      const conv = $app.findFirstRecordByFilter(
        'conversations',
        'instance_name = {:instanceName} && remote_jid = {:remoteJid}',
        { instanceName, remoteJid },
      )
      let cContact = null
      try {
        cContact = $app.findFirstRecordByFilter(
          'crm_contacts',
          'instance_name = {:instanceName} && jid = {:remoteJid}',
          { instanceName, remoteJid },
        )
      } catch (_) {}

      const filterT = cContact
        ? "(crm_contact_id = {:cid} || conversation_id = {:convId}) && (status = 'pendente' || status = 'em_andamento')"
        : "conversation_id = {:convId} && (status = 'pendente' || status = 'em_andamento')"
      const openT = $app.findRecordsByFilter('tasks', filterT, '-created', 100, 0, {
        cid: cContact ? cContact.id : '',
        convId: conv ? conv.id : '',
      })
      if (openT && openT.length > 0) {
        const cReason = 'mensagem humana enviada às ' + new Date().toISOString()
        for (let ti = 0; ti < openT.length; ti++) {
          const tRecord = openT[ti]
          tRecord.set('status', 'resolvida_auto')
          const pDesc = tRecord.getString('description') || ''
          tRecord.set('description', pDesc ? pDesc + '\n[' + cReason + ']' : '[' + cReason + ']')
          tRecord.set('completed_at', new Date().toISOString())
          try {
            $app.saveNoValidate(tRecord)
          } catch (_) {}
        }
      }
    } catch (_) {}

    const nowTs = Math.floor(Date.now() / 1000)
    try {
      const conv = $app.findFirstRecordByFilter(
        'conversations',
        'instance_name = {:instanceName} && remote_jid = {:remoteJid}',
        { instanceName, remoteJid },
      )
      conv.set('last_message', text)
      conv.set('last_message_timestamp', nowTs)
      conv.set('unread_count', 0)

      if (conv.getBool('ai_enabled')) {
        conv.set('ai_enabled', false)
        $app
          .logger()
          .info(
            'AI disabled due to manual text send',
            'tag',
            'ai_auto_disabled',
            'conv_id',
            conv.id,
            'reason',
            'manual_text_send',
          )
      }

      $app.save(conv)
    } catch (_) {
      const convCol = $app.findCollectionByNameOrId('conversations')
      const newConv = new Record(convCol)
      newConv.set('user_id', userId)
      if (accountId) newConv.set('account_id', accountId)
      newConv.set('instance_name', instanceName)
      newConv.set('remote_jid', remoteJid)
      newConv.set('is_group', isGroup)
      newConv.set('type', isGroup ? 'group' : 'individual')
      newConv.set('last_message', text)
      newConv.set('last_message_timestamp', nowTs)
      newConv.set('unread_count', 0)
      // Responsável obrigatório em novas conversas: atribui o remetente atual se não houver
      const assignedToUser = body.assigned_to || userId
      newConv.set('assigned_to', assignedToUser)
      $app.save(newConv)
    }

    return e.json(200, { success: true, message: msgRecord })
  },
  $apis.requireAuth(),
)
