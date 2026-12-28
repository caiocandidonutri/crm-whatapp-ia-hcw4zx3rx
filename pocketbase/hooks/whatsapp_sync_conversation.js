routerAdd(
  'POST',
  '/backend/v1/whatsapp/sync-conversation',
  (e) => {
    function isInvalidOrClinicNameSync(val) {
      if (!val) return true
      var trimmed = String(val).trim()
      if (!trimmed) return true
      if (trimmed.indexOf('@') !== -1) return true
      if (/^[.\-_*#@!?,:;~^`'"]+$/.test(trimmed)) return true
      if (/^\d{10,}$/.test(trimmed)) return true
      if (!/[a-zA-Z\u00C0-\u017F]/.test(trimmed)) return true

      var lower = trimmed.toLowerCase()
      var blocked = [
        'você',
        'voce',
        'eu',
        'you',
        'me',
        'i',
        'contato whatsapp',
        'sem nome',
        'null',
        'undefined',
        'desconhecido',
      ]
      if (blocked.indexOf(lower) !== -1) return true

      if (
        (lower.indexOf('fabiana') !== -1 && lower.indexOf('assistente') !== -1) ||
        (lower.indexOf('assistente') !== -1 &&
          (lower.indexOf('dr.') !== -1 ||
            lower.indexOf('dr ') !== -1 ||
            lower.indexOf('caio') !== -1 ||
            lower.indexOf('nutri') !== -1)) ||
        (lower.indexOf('dr. caio') !== -1 && lower.indexOf('nutri') !== -1) ||
        lower === 'fabiana assistente dr. caio nutricionista' ||
        lower === 'fabiana assistente dr. caio cândido nutri'
      ) {
        return true
      }
      return false
    }

    // Normaliza messageTimestamp do Evolution/Baileys (number, string, Long
    // protobuf {low, high, unsigned} ou null/undefined) para Unix segundos.
    // Retorna 0 quando não dá pra interpretar.
    // (Mesma função que está em whatsapp_webhook.js — duplicada de propósito
    // para não depender de shared-scope da JSVM do PocketBase.)
    function tsToUnixSecondsSync(ts) {
      if (ts == null) return 0
      if (typeof ts === 'number') {
        if (!isFinite(ts) || ts <= 0) return 0
        return ts > 1e12 ? Math.floor(ts / 1000) : Math.floor(ts)
      }
      if (typeof ts === 'string') {
        const n = parseInt(ts, 10)
        if (!isFinite(n) || n <= 0) return 0
        return n > 1e12 ? Math.floor(n / 1000) : n
      }
      if (typeof ts === 'object') {
        if (typeof ts.low === 'number' && typeof ts.high === 'number') {
          const n = ts.high * 4294967296 + (ts.low >>> 0)
          if (!isFinite(n) || n <= 0) return 0
          return n > 1e12 ? Math.floor(n / 1000) : n
        }
        if (typeof ts.toNumber === 'function') {
          try {
            const n = ts.toNumber()
            if (typeof n === 'number' && isFinite(n) && n > 0) {
              return n > 1e12 ? Math.floor(n / 1000) : n
            }
          } catch (_) {}
        }
      }
      return 0
    }

    try {
      const body = e.requestInfo().body || {}
      const remoteJid = body.remote_jid
      // Paginação / Filtros temporais:
      // - `before` (Unix segundos): retorna até 50 mensagens com messageTimestamp < before (histórico antigo).
      // - `since` (Unix segundos): retorna até 50 mensagens com messageTimestamp > since (catch-up incremental de novas).
      // Sem `before` e sem `since`, comporta-se como sync inicial (50 mais recentes).
      const beforeTs = typeof body.before === 'number' && body.before > 0 ? body.before : 0
      const sinceTs = typeof body.since === 'number' && body.since > 0 ? body.since : 0
      if (!remoteJid) {
        return e.badRequestError('remote_jid é obrigatório')
      }

      const authId = e.auth.id

      // Resolver a instância: quando o front envia um nome válido de uma
      // instância da conta, usar esse; quando não envia (ou envia uma morta —
      // erro atual: Instance_not_found para instance_1786021758855), resolver
      // a ativa da conta: a mais recente 'connected', senão a mais recente.
      let instanceRecord = null
      let instanceName = typeof body.instance_name === 'string' ? body.instance_name : ''
      if (instanceName) {
        try {
          instanceRecord = $app.findFirstRecordByFilter(
            'whatsapp_instances',
            'instance_name = {:name} && user_id = {:userId}',
            { name: instanceName, userId: authId },
          )
        } catch (_) {}
      }
      if (!instanceRecord) {
        // Nenhuma instância nomeada válida: resolve a ativa da conta —
        // 1) a mais recente 'connected'; 2) senão, a mais recente em geral.
        // Nunca 400: conversas antigas pertencem a instâncias que já não
        // existem no DB (ex.: instance_1786021758855).
        const accountIdParam = body.account_id || ''
        if (accountIdParam) {
          try {
            const connected = $app.findRecordsByFilter(
              'whatsapp_instances',
              'account_id = {:accountId} && status = "connected"',
              '-created',
              1,
              0,
              { accountId: accountIdParam },
            )
            if (connected.length > 0) instanceRecord = connected[0]
          } catch (_) {}
        }
        if (!instanceRecord) {
          try {
            const anyFilter = accountIdParam ? 'account_id = {:accountId}' : 'user_id = {:userId}'
            const anyParams = accountIdParam ? { accountId: accountIdParam } : { userId: authId }
            const any = $app.findRecordsByFilter(
              'whatsapp_instances',
              anyFilter,
              '-created',
              1,
              0,
              anyParams,
            )
            if (any.length > 0) instanceRecord = any[0]
          } catch (_) {}
        }
      }
      if (!instanceRecord) {
        return e.badRequestError('instance_not_found')
      }
      instanceName = instanceRecord.getString('instance_name')

      let accountId = instanceRecord.getString('account_id')
      if (!accountId) {
        try {
          const member = $app.findFirstRecordByFilter('account_members', 'user_id = {:userId}', {
            userId: authId,
          })
          accountId = member.getString('account_id')
        } catch (_) {}
      }

      // Buscar/criar conversation
      let convRecord
      try {
        convRecord = $app.findFirstRecordByFilter(
          'conversations',
          'remote_jid = {:jid} && instance_name = {:name} && user_id = {:userId}',
          { jid: remoteJid, name: instanceName, userId: authId },
        )
      } catch (_) {
        try {
          // Conversa criada sob outra instância (ex.: a morta) — reata-la à ativa
          // para não criar duplicata nem perder histórico já salvo.
          convRecord = $app.findFirstRecordByFilter(
            'conversations',
            'remote_jid = {:jid} && user_id = {:userId}',
            { jid: remoteJid, userId: authId },
          )
          try {
            convRecord.set('instance_name', instanceName)
            $app.save(convRecord)
          } catch (_) {}
        } catch (_) {}
      }
      if (!convRecord) {
        const isGroup = remoteJid.endsWith('@g.us')
        const convCol = $app.findCollectionByNameOrId('conversations')
        convRecord = new Record(convCol)
        convRecord.set('user_id', authId)
        if (accountId) convRecord.set('account_id', accountId)
        convRecord.set('instance_name', instanceName)
        convRecord.set('remote_jid', remoteJid)
        convRecord.set('is_group', isGroup)
        convRecord.set('type', isGroup ? 'group' : 'individual')
        convRecord.set('unread_count', 0)
        try {
          $app.save(convRecord)
        } catch (saveErr) {
          $app
            .logger()
            .error(
              'sync_conversation_create_conv_error',
              'jid',
              remoteJid,
              'error',
              String(saveErr),
            )
          return e.json(500, { success: false, error: 'create_conversation_failed' })
        }
      }

      // Lock idempotente: 60s
      // Pular o lock quando o caller pede paginação (before > 0) ou catch-up incremental (since > 0)
      // pois ambos visam buscar apenas lacunas de mensagens sem bloquear a navegação.
      if (beforeTs === 0 && sinceTs === 0) {
        const lastSync = convRecord.getString('history_synced_at')
        if (lastSync) {
          const lastSyncTime = new Date(lastSync).getTime()
          if (!isNaN(lastSyncTime) && Date.now() - lastSyncTime < 60 * 1000) {
            return e.json(200, { success: true, skipped: true, reason: 'recent_sync' })
          }
        }
      }
      // Config Evolution
      const urlStr = $secrets.get('EVOLUTION_API_URL') || ''
      const apiUrl = urlStr.endsWith('/') ? urlStr.slice(0, -1) : urlStr
      const apiKey = $secrets.get('EVOLUTION_API_KEY') || ''

      if (!apiUrl || !apiKey) {
        return e.json(500, { success: false, error: 'evolution_config_missing' })
      }

      // Chamar findMessages
      let res
      try {
        res = $http.send({
          url: apiUrl + '/chat/findMessages/' + instanceName,
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: apiKey },
          body: JSON.stringify({ where: { key: { remoteJid: remoteJid } } }),
          timeout: 20,
        })
      } catch (httpErr) {
        $app
          .logger()
          .error('sync_conversation_evolution_error', 'jid', remoteJid, 'error', String(httpErr))
        return e.json(502, { success: false, error: 'evolution_request_failed' })
      }

      if (res.statusCode !== 200 && res.statusCode !== 201) {
        $app
          .logger()
          .error('sync_conversation_evolution_status', 'jid', remoteJid, 'status', res.statusCode)
        return e.json(502, {
          success: false,
          error: 'evolution_returned_error',
          statusCode: res.statusCode,
        })
      }

      // Extrair array de mensagens (suporta múltiplos formatos)
      let allMessages = []
      if (Array.isArray(res.json)) {
        allMessages = res.json
      } else if (res.json && Array.isArray(res.json.records)) {
        allMessages = res.json.records
      } else if (res.json && res.json.messages && Array.isArray(res.json.messages.records)) {
        allMessages = res.json.messages.records
      } else if (res.json && Array.isArray(res.json.messages)) {
        allMessages = res.json.messages
      }

      // Paginação / Catch-up:
      // - beforeTs > 0: busca mensagens com timestamp < beforeTs (mensagens mais antigas)
      // - sinceTs > 0: busca mensagens com timestamp > sinceTs (mensagens mais novas / catch-up incremental)
      // - caso padrão (beforeTs === 0 && sinceTs === 0): as 50 mais recentes
      let candidates = allMessages
      if (beforeTs > 0) {
        candidates = allMessages.filter((m) => {
          const ts = tsToUnixSecondsSync(m && m.messageTimestamp)
          return ts > 0 && ts < beforeTs
        })
      } else if (sinceTs > 0) {
        candidates = allMessages.filter((m) => {
          const ts = tsToUnixSecondsSync(m && m.messageTimestamp)
          return ts > 0 && ts > sinceTs
        })
      }

      candidates.sort((a, b) => {
        const tsA = tsToUnixSecondsSync(a && a.messageTimestamp)
        const tsB = tsToUnixSecondsSync(b && b.messageTimestamp)
        return tsB - tsA
      })
      const top50 = candidates.slice(0, 50)
      let inserted = 0
      let skipped = 0
      let oldestTimestamp = 0
      let newestTimestamp = 0
      const userId = instanceRecord.getString('user_id')
      const msgCol = $app.findCollectionByNameOrId('whatsapp_messages')

      for (const msg of top50) {
        try {
          if (!msg || !msg.key || !msg.message) {
            skipped++
            continue
          }

          const messageId = msg.key.id
          if (!messageId) {
            skipped++
            continue
          }

          const typeKey = Object.keys(msg.message).find((k) => k !== 'messageContextInfo')
          if (!typeKey) {
            skipped++
            continue
          }

          if (
            [
              'protocolMessage',
              'senderKeyDistributionMessage',
              'secretEncryptedMessage',
              'reactionMessage',
            ].includes(typeKey)
          ) {
            skipped++
            continue
          }

          const fromMe = msg.key.fromMe === true
          const participantJid = msg.key.participant || ''
          const pushName = msg.pushName || ''

          const instPhone = (instanceRecord.getString('phone_number') || '').replace(/\D/g, '')
          const senderPhone = (participantJid || remoteJid).split('@')[0].replace(/\D/g, '')
          const isOwnSender = fromMe || (instPhone && senderPhone === instPhone)
          const validPatientPushName =
            isOwnSender || isInvalidOrClinicNameSync(pushName) ? '' : pushName

          // [dedupe] Verificação pré-insert por (message_id, instance_name, remote_jid).
          // CONVENÇÃO CORRETA (v0.0.438): "no rows in result set" no catch =
          // mensagem NÃO existe = NOVA → gravar. Descartar SOMENTE quando a
          // verificação ENCONTRAR registro com a mesma chave tripla. Erro real
          // de consulta não descarta: segue para o save (que valida).
          let jaExiste = false
          try {
            $app.findFirstRecordByFilter(
              'whatsapp_messages',
              'message_id = {:msgId} && instance_name = {:name} && remote_jid = {:jid}',
              { msgId: messageId, name: instanceName, jid: remoteJid },
            )
            jaExiste = true
          } catch (dedupeErr) {
            if (String(dedupeErr).indexOf('no rows') < 0) {
              $app
                .logger()
                .warn(
                  '[dedupe] consulta de duplicidade falhou — seguindo para gravação (save valida)',
                  'message_id',
                  messageId,
                  'err',
                  String(dedupeErr),
                )
            }
          }
          if (jaExiste) {
            skipped++
            $app
              .logger()
              .info(
                '[dedupe] message_id ' + messageId + ' já existe via sync-conversation — pulado',
              )
            continue
          }

          let content = ''
          let msgType = ''
          let linkPreview = null
          let isMediaPlaceholder = false

          if (typeKey === 'conversation') {
            content = msg.message.conversation || ''
            msgType = 'conversation'
          } else if (typeKey === 'extendedTextMessage') {
            const etm = msg.message.extendedTextMessage || {}
            content = etm.text || ''
            msgType = 'extendedTextMessage'
            if (etm.canonicalUrl || etm.matchedText) {
              linkPreview = {
                url: etm.canonicalUrl || etm.matchedText || '',
                title: etm.title || '',
                description: etm.description || '',
                thumbnail: etm.jpegThumbnail || '',
              }
            }
          } else if (
            [
              'imageMessage',
              'videoMessage',
              'audioMessage',
              'documentMessage',
              'stickerMessage',
            ].includes(typeKey)
          ) {
            // Antes pulávamos mídia totalmente, o que fazia o "Carregar mais
            // antigas" parar de funcionar (todas as msgs de mídia viravam
            // skipped, inserted=0 → front desligava o botão).
            // Agora criamos uma mensagem PLACEHOLDER com o tipo correto e o
            // caption (se houver) como conteúdo. NÃO baixamos a mídia binary
            // — o findMessages da Evolution não retorna base64 em histórico
            // antigo, então o download falharia mesmo. UI mostra "Mídia não
            // disponível neste histórico" no balão (status='media_unavailable').
            msgType = typeKey
            const mediaData = msg.message[typeKey] || {}
            const caption = mediaData.caption || ''
            content = caption // se vazio, fica vazio — o front cai no fallback
            isMediaPlaceholder = true
          } else if (['pollCreationMessage', 'pollUpdateMessage'].includes(typeKey)) {
            msgType = 'pollMessage'
            content = '[Enquete]'
          } else if (typeKey === 'locationMessage') {
            msgType = 'locationMessage'
            content = '[Localização compartilhada]'
          } else if (
            typeKey === 'contactMessage' ||
            typeKey === 'contactsMessage' ||
            typeKey === 'contactsArrayMessage'
          ) {
            msgType = 'contactMessage'
            content =
              typeKey === 'contactsArrayMessage' || typeKey === 'contactsMessage'
                ? '[Contatos compartilhados]'
                : '[Contato compartilhado]'
          } else if (typeKey === 'reactionMessage') {
            msgType = 'reactionMessage'
            content = '[Reação]'
          } else if (typeKey === 'ephemeralMessage') {
            msgType = 'ephemeralMessage'
            content = '[Mensagem temporária]'
          } else if (typeKey === 'protocolMessage') {
            msgType = 'protocolMessage'
            content = '[Mensagem do sistema]'
          } else if (typeKey === 'albumMessage') {
            msgType = 'album'
            content = '[Álbum de mídia]'
          } else if (typeKey === 'pinInChatMessage') {
            msgType = 'pinInChat'
            content = '[Mensagem fixada]'
          } else {
            msgType = typeKey || 'unknown'
            content = '[Mensagem não suportada]'
          }

          const msgTs = tsToUnixSecondsSync(msg.messageTimestamp)
          if (msgTs > 0 && (oldestTimestamp === 0 || msgTs < oldestTimestamp)) {
            oldestTimestamp = msgTs
          }
          if (msgTs > newestTimestamp) {
            newestTimestamp = msgTs
          }

          const newMsg = new Record(msgCol)
          newMsg.set('user_id', userId)
          if (accountId) newMsg.set('account_id', accountId)
          newMsg.set('instance_name', instanceName)
          newMsg.set('remote_jid', remoteJid)
          newMsg.set('from_me', fromMe)
          newMsg.set('message_id', messageId)
          newMsg.set('push_name', validPatientPushName || (fromMe ? pushName : ''))
          newMsg.set('content', content)
          newMsg.set('message_type', msgType)
          // Status especial pra mídias de histórico: marca que o arquivo
          // binário não está disponível (UI já trata 'media_failed' como
          // "Mídia indisponível"; reusamos esse caminho).
          newMsg.set(
            'status',
            isMediaPlaceholder ? 'media_failed' : fromMe ? 'pending' : 'received',
          )
          newMsg.set('timestamp', msgTs || Math.floor(Date.now() / 1000))

          if (msgCol.fields.getByName('participant_jid')) {
            newMsg.set('participant_jid', participantJid)
          }
          if (msgCol.fields.getByName('participant_pushname')) {
            newMsg.set('participant_pushname', pushName)
          }

          if (linkPreview && msgCol.fields.getByName('link_url')) {
            newMsg.set('link_url', linkPreview.url)
            newMsg.set('link_title', linkPreview.title)
            newMsg.set('link_description', linkPreview.description)
            newMsg.set('link_thumbnail_b64', linkPreview.thumbnail)
          }

          $app.save(newMsg)
          inserted++
        } catch (msgErr) {
          $app
            .logger()
            .warn('sync_conversation_msg_error', 'jid', remoteJid, 'error', String(msgErr))
          skipped++
        }
      }

      // Atualizar conversation
      try {
        // Em paginação (beforeTs > 0), só atualizamos history_oldest_timestamp.
        // Em sync inicial ou catch-up (beforeTs === 0):
        // Atualiza history_synced_at e last_message_timestamp se houver mensagem mais nova.
        if (beforeTs === 0) {
          convRecord.set('history_synced_at', new Date().toISOString().replace('T', ' '))
          const currentLastTs = convRecord.getInt('last_message_timestamp') || 0
          if (newestTimestamp > currentLastTs) {
            convRecord.set('last_message_timestamp', newestTimestamp)
          }
          if (newestTimestamp > 0) {
            // Encontra a mensagem mais recente para atualizar last_message da conversa
            for (const m of top50) {
              const ts = tsToUnixSecondsSync(m && m.messageTimestamp)
              if (ts === newestTimestamp && m.message) {
                const tk = Object.keys(m.message).find((k) => k !== 'messageContextInfo')
                let lastTxt = ''
                if (tk === 'conversation') lastTxt = m.message.conversation || ''
                else if (tk === 'extendedTextMessage')
                  lastTxt = m.message.extendedTextMessage?.text || ''
                else if (tk === 'imageMessage')
                  lastTxt = m.message.imageMessage?.caption
                    ? `[Imagem] ${m.message.imageMessage.caption}`
                    : '[Imagem]'
                else if (tk === 'audioMessage') lastTxt = '[Áudio]'
                else if (tk === 'videoMessage') lastTxt = '[Vídeo]'
                else if (tk === 'documentMessage') lastTxt = '[Documento]'
                if (lastTxt) convRecord.set('last_message', lastTxt)
                break
              }
            }
          }
        } // Se conversation não tem contact_name válido, busca na lista de mensagens syncadas
        const existingConvName = convRecord.getString('contact_name') || ''
        if (!convRecord.getBool('is_group') && isInvalidOrClinicNameSync(existingConvName)) {
          for (const cm of top50) {
            if (
              cm &&
              cm.key &&
              !cm.key.fromMe &&
              cm.pushName &&
              !isInvalidOrClinicNameSync(cm.pushName)
            ) {
              convRecord.set('contact_name', cm.pushName)
              break
            }
          }
        }
        if (oldestTimestamp > 0) {
          const currentOldest = convRecord.getInt('history_oldest_timestamp') || 0
          if (currentOldest === 0 || oldestTimestamp < currentOldest) {
            convRecord.set('history_oldest_timestamp', oldestTimestamp)
          }
        }
        $app.save(convRecord)
      } catch (updErr) {
        $app
          .logger()
          .warn('sync_conversation_update_conv_error', 'jid', remoteJid, 'error', String(updErr))
      }

      $app
        .logger()
        .info(
          'sync_conversation_done',
          'jid',
          remoteJid,
          'inserted',
          inserted,
          'skipped',
          skipped,
          'total',
          allMessages.length,
        )

      // has_more: se conseguimos preencher 50 candidatos anteriores ao
      // beforeTs, é provável que tenha mais. Se top50 < 50, esgotou o que
      // a Evolution tinha em cache para o filtro pedido.
      // Usado pelo front pra decidir mostrar/esconder o botão "Carregar
      // mais antigas". Antes o front desligava o botão quando inserted===0,
      // o que confundia "todas as 50 já existiam (dedup)" com "esgotou".
      const hasMore = top50.length === 50

      return e.json(200, {
        success: true,
        inserted: inserted,
        skipped: skipped,
        total_returned: allMessages.length,
        has_more: hasMore,
      })
    } catch (err) {
      $app.logger().error('sync_conversation_fatal', 'error', String(err))
      return e.json(500, { success: false, error: 'internal_error' })
    }
  },
  $apis.requireAuth(),
)
