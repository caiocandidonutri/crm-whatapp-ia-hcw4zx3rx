// DIAGNÓSTICO + CONCILIAÇÃO DO ATRASO DE MENSAGENS (EVOLUTION → CRM)
// Somente LEITURA da Evolution (chat/findMessages) + INSERT dedup por
// message_id no CRM. NUNCA envia mensagem, NUNCA apaga, NUNCA toca na
// instância (a conexão fica 24h ligada). ISENTO do kill-switch global e
// roda também no Night Shield: leitura pura, zero envio — o kill-switch
// existe para impedir ENVIO ao paciente, não o espelhamento.
//
// Peças:
//   1. cron 'mirror_conciliacao' (a cada 2min no minuto ímpar: :01, :03...):
//      compara a última msg da Evolution com a última gravada; se a Evolution
//      está à frente, importa as faltantes. Também grava o diagnóstico
//      (lag_secs, source) em sync_state key 'mirror_diagnostics'.
//   2. GET /backend/v1/ops/mirror-status?token=... (OPS_DIAG_TOKEN):
//      o mesmo diagnóstico + recuperação on-demand, para leitura no painel.
//
// Dedupe: findFirstRecordByFilter(message_id + instance_name) — idêntico ao
// whatsapp_batch_sync/whatsapp_sync_conversation: reprocessar nunca duplica.
//
// JSVM (Importante): callbacks rodam em pool separado — declarações top-level
// do arquivo NÃO são visíveis dentro do callback em runtime (ReferenceError,
// mesmo de arquivos importados via pb_hooks). Por isso TODA lógica auxiliar
// (tsToUnix, previewFor, etc.) vive INLINE no corpo de cada callback, nunca
// no escopo top-level do arquivo.

cronAdd('mirror_conciliacao', '1-59/2 * * * *', () => {
  // Log incondicional de início — garante que o ciclo NUNCA fica invisível
  // nos logs de hooks, mesmo que qualquer etapa abaixo falhe.
  try {
    $app.logger().info('mirror_conciliacao_start', 'at', new Date().toISOString())
  } catch (_) {}
  try {
    var cronStartMs = Date.now()

    // Normaliza messageTimestamp do Evolution/Baileys (number, string, Long
    // protobuf {low, high} ou null) para Unix segundos — mesmo padrão dos
    // outros hooks (webhook, batch_sync, sync-conversation).
    function tsToUnix(ts) {
      if (ts == null) return 0
      if (typeof ts === 'number') {
        if (!isFinite(ts) || ts <= 0) return 0
        return ts > 1e12 ? Math.floor(ts / 1000) : Math.floor(ts)
      }
      if (typeof ts === 'string') {
        var n = parseInt(ts, 10)
        if (!isFinite(n) || n <= 0) return 0
        return n > 1e12 ? Math.floor(n / 1000) : n
      }
      if (typeof ts === 'object') {
        if (typeof ts.low === 'number' && typeof ts.high === 'number') {
          var big = ts.high * 4294967296 + (ts.low >>> 0)
          if (!isFinite(big) || big <= 0) return 0
          return big > 1e12 ? Math.floor(big / 1000) : big
        }
      }
      return 0
    }

    function previewFor(msgType, content) {
      if (content && content.trim()) return content
      if (!msgType) return ''
      if (msgType.indexOf('image') >= 0) return '[Imagem]'
      if (msgType.indexOf('audio') >= 0) return '[Áudio]'
      if (msgType.indexOf('video') >= 0) return '[Vídeo]'
      if (msgType.indexOf('document') >= 0) return '[Documento]'
      if (msgType.indexOf('sticker') >= 0) return '[Sticker]'
      return ''
    }

    // ---- Grava o diagnóstico a cada execução (sem exception para cima) ----
    // Escreve/mergeia o registro sync_state key 'mirror_diagnostics' da conta
    // da instância, mantendo o history das 10 últimas entradas de ciclo.
    // Chamado TODO ciclo, inclusive quando a busca sai cedo (config_error).
    function saveMirrorDiagnostics(instRec, diag) {
      // sync_state não tem campo account_id (chave única em 'key'): busca
      // APENAS por key — filtrar por campo inexistente lança ReferenceError
      // e impedia o diagnóstico de ser gravado.
      var ssCol = $app.findCollectionByNameOrId('sync_state')
      var ssRec = null
      try {
        ssRec = $app.findFirstRecordByFilter('sync_state', "key = 'mirror_diagnostics'")
      } catch (_) {}
      if (!ssRec) {
        ssRec = new Record(ssCol)
        ssRec.set('key', 'mirror_diagnostics')
      }

      // Histórico: mantém as 10 últimas entradas de ciclo no MESMO registro.
      var history = []
      try {
        var prevVal = JSON.parse(ssRec.getString('details') || '{}')
        if (prevVal && Array.isArray(prevVal.history)) {
          history = prevVal.history
        } else if (prevVal && prevVal.checked_at_iso) {
          history = [
            {
              checked_at_iso: prevVal.checked_at_iso,
              lag_secs: prevVal.lag_secs,
              source: prevVal.source,
              inserted: prevVal.recovery ? prevVal.recovery.inserted : 0,
              errors_count: prevVal.errors && prevVal.errors.length ? prevVal.errors.length : 0,
            },
          ]
        }
      } catch (_) {}

      var errCount = diag.errors && diag.errors.length ? diag.errors.length : 0
      history.unshift({
        checked_at_iso: diag.checked_at_iso,
        lag_secs: diag.lag_secs,
        source: diag.source,
        inserted: diag.recovery ? diag.recovery.inserted : 0,
        errors_count: errCount,
      })
      if (history.length > 10) history = history.slice(0, 10)

      diag.history = history
      // "failing": a busca em si falhou nos 2 últimos ciclos. lag alto NÃO é
      // falha da busca — é atraso de entrega.
      diag.failing =
        history.length >= 2 && history[0].errors_count > 0 && history[1].errors_count > 0

      ssRec.set('details', JSON.stringify(diag))
      $app.saveNoValidate(ssRec)
    }

    // ---- Instância alvo: por instance_name fixo, SEM exigir status ----
    // ('connected' nem is_importing_history = false — se import estiver preso
    // em true, o hook desbloqueia). O nome vem do segredo MIRROR_INSTANCE_NAME
    // e cai para o padrão conhecido do Dr. Caio.
    function listEvolutionSecrets() {
      return {
        hasUrl: $secrets.has('EVOLUTION_API_URL'),
        hasKey: $secrets.has('EVOLUTION_API_KEY'),
      }
    }

    var targetName = ($secrets.get('MIRROR_INSTANCE_NAME') || '').trim()
    if (!targetName) targetName = 'instance_1794858668780'
    var target = null
    try {
      target = $app.findFirstRecordByFilter('whatsapp_instances', 'instance_name = {:name}', {
        name: targetName,
      })
    } catch (targetErr) {
      target = null
    }
    if (!target) {
      // Saída antecipada SEM exceção: loga o motivo E grava o diagnóstico
      // (source = instance_not_found) para o painel enxergar o porquê.
      $app
        .logger()
        .warn(
          'mirror_conciliacao_exit',
          'reason',
          'instance_not_found',
          'instance_name',
          targetName,
        )
      try {
        saveMirrorDiagnostics(null, {
          instance: targetName,
          checked_at_iso: new Date(cronStartMs).toISOString(),
          lag_secs: -1,
          source: 'instance_not_found',
          errors: ['instância ' + targetName + ' não encontrada em whatsapp_instances'],
          webhook_heartbeat_secs: -1,
          recovery: { inserted: 0, skipped: 0, convs: 0 },
        })
      } catch (diagErr2) {
        $app.logger().warn('mirror_conciliacao_diag_save_error', 'error', String(diagErr2))
      }
      return
    }

    // is_importing_history preso em true? desbloqueia (o cron é o dono deste
    // flag durante a sincronização; preso há > 1h é estado órfão).
    try {
      if (target.getBool('is_importing_history')) {
        $app
          .logger()
          .warn(
            'mirror_conciliacao_import_stuck',
            'instance',
            targetName,
            'action',
            'unblocking is_importing_history=true',
          )
        target.set('is_importing_history', false)
        $app.saveNoValidate(target)
      }
    } catch (importErr) {
      $app.logger().warn('mirror_conciliacao_import_check_error', 'error', String(importErr))
    }

    var instances = [target]

    var secretsInfo = listEvolutionSecrets()
    var urlStr = ($secrets.get('EVOLUTION_API_URL') || '').trim()
    var apiUrl = urlStr.endsWith('/') ? urlStr.slice(0, -1) : urlStr
    var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
    if (!apiUrl || !apiKey) {
      // Sem segredos: grava diagnóstico com o motivo e sai (o diagnóstico
      // precisa existir mesmo sem a busca, para o painel não ficar cego).
      var exitReason = !secretsInfo.hasUrl
        ? 'EVOLUTION_API_URL ausente'
        : !secretsInfo.hasKey
          ? 'EVOLUTION_API_KEY ausente'
          : 'EVOLUTION_API_URL/API_KEY vazias'
      $app.logger().warn('mirror_conciliacao_exit', 'reason', exitReason)
      try {
        saveMirrorDiagnostics(target, {
          instance: targetName,
          checked_at_iso: new Date(cronStartMs).toISOString(),
          lag_secs: -1,
          source: 'config_error',
          errors: [exitReason],
          webhook_heartbeat_secs: -1,
          recovery: { inserted: 0, skipped: 0, convs: 0 },
        })
      } catch (diagErr) {
        $app.logger().warn('mirror_conciliacao_diag_save_error', 'error', String(diagErr))
      }
      return
    }
    $app
      .logger()
      .info(
        'mirror_conciliacao_secrets_ok',
        'has_url',
        secretsInfo.hasUrl,
        'has_key',
        secretsInfo.hasKey,
      )

    var nowSecs = Math.floor(cronStartMs / 1000)
    var cutoffSec = nowSecs - 24 * 3600 // janela de conciliação: últimas 24h

    for (var ii = 0; ii < instances.length; ii++) {
      if (Date.now() - cronStartMs > 100 * 1000) break
      var instRec = instances[ii]
      var instanceName = instRec.getString('instance_name')
      var accountId = instRec.getString('account_id')
      var instUserId = instRec.getString('user_id')

      // ---- Diagnóstico: última msg na Evolution vs última gravada ----
      var evoNewestTs = 0
      var evoNewestJid = ''
      var evoTotal = 0
      var dbNewestTs = 0
      var dbNewestCreatedIso = ''
      var dbNewestMsgId = ''
      var insertedTotal = 0
      var skippedTotal = 0
      var convsProcessed = 0
      var diagErrors = []

      // Última mensagem gravada no CRM (qualquer direção) nas últimas 24h.
      try {
        var dbLatest = $app.findRecordsByFilter(
          'whatsapp_messages',
          'instance_name = {:inst} && timestamp > 0',
          '-timestamp',
          1,
          0,
          { inst: instanceName },
        )
        if (dbLatest.length > 0) {
          dbNewestTs = dbLatest[0].getInt('timestamp') || 0
          dbNewestMsgId = dbLatest[0].getString('message_id') || ''
          try {
            dbNewestCreatedIso = dbLatest[0].getString('created') || ''
          } catch (_) {}
        }
      } catch (dbErr) {
        diagErrors.push('db_latest: ' + String(dbErr))
      }

      // Leitura da Evolution: findMessages com where remoteJid (post) — a
      // MESMA leitura usada por whatsapp_sync_conversation e batch_sync.
      var convs = []
      try {
        convs = $app.findRecordsByFilter(
          'conversations',
          'instance_name = {:inst} && is_group = false && last_message_timestamp > {:cutoff}',
          '-last_message_timestamp',
          30,
          0,
          { inst: instanceName, cutoff: cutoffSec },
        )
      } catch (cErr2) {
        diagErrors.push('convs: ' + String(cErr2))
      }

      var msgCol = null
      try {
        msgCol = $app.findCollectionByNameOrId('whatsapp_messages')
      } catch (_) {}

      for (var jj = 0; jj < convs.length; jj++) {
        if (Date.now() - cronStartMs > 100 * 1000) break
        var conv = convs[jj]
        var remoteJid = conv.getString('remote_jid')
        if (!remoteJid) continue
        convsProcessed++

        try {
          var res = $http.send({
            url: apiUrl + '/chat/findMessages/' + encodeURIComponent(instanceName),
            method: 'POST',
            headers: { 'Content-Type': 'application/json', apikey: apiKey },
            body: JSON.stringify({ where: { key: { remoteJid: remoteJid } } }),
            timeout: 6,
          })
          if (res.statusCode !== 200 && res.statusCode !== 201) {
            diagErrors.push('findMessages ' + remoteJid + ': HTTP ' + res.statusCode)
            continue
          }

          var all = []
          if (Array.isArray(res.json)) all = res.json
          else if (res.json && Array.isArray(res.json.records)) all = res.json.records
          else if (res.json && res.json.messages && Array.isArray(res.json.messages.records))
            all = res.json.messages.records
          else if (res.json && Array.isArray(res.json.messages)) all = res.json.messages

          for (var kk = 0; kk < all.length; kk++) {
            var msg = all[kk]
            if (!msg || !msg.key || !msg.message) continue
            var ts = tsToUnix(msg.messageTimestamp)
            if (ts > evoNewestTs) {
              evoNewestTs = ts
              evoNewestJid = msg.key.remoteJid || remoteJid
            }
            evoTotal++
            if (ts <= cutoffSec) continue // só concilia as últimas 24h

            var messageId = msg.key.id
            if (!messageId) continue

            // Dedupe por message_id + instance (idempotente)
            try {
              $app.findFirstRecordByFilter(
                'whatsapp_messages',
                'message_id = {:mid} && instance_name = {:inst}',
                { mid: messageId, inst: instanceName },
              )
              skippedTotal++
              continue
            } catch (_) {}

            var typeKey = Object.keys(msg.message).find(
              (kt) => kt !== 'messageContextInfo' && kt !== 'base64',
            )
            if (!typeKey) continue
            if (
              ['protocolMessage', 'senderKeyDistributionMessage', 'secretEncryptedMessage'].indexOf(
                typeKey,
              ) >= 0
            )
              continue

            var fromMe = msg.key.fromMe === true
            var pushName = msg.pushName || ''
            var content = ''
            var msgType = ''
            var isMedia = false

            if (typeKey === 'conversation') {
              content = msg.message.conversation || ''
              msgType = 'conversation'
            } else if (typeKey === 'extendedTextMessage') {
              var etm = msg.message.extendedTextMessage || {}
              content = etm.text || ''
              msgType = 'extendedTextMessage'
            } else if (
              [
                'imageMessage',
                'videoMessage',
                'audioMessage',
                'documentMessage',
                'stickerMessage',
              ].indexOf(typeKey) >= 0
            ) {
              msgType = typeKey
              var mediaData = msg.message[typeKey] || {}
              content = mediaData.caption || ''
              isMedia = true
            } else if (typeKey === 'pollCreationMessage' || typeKey === 'pollUpdateMessage') {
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
              content = '[Contato compartilhado]'
            } else if (typeKey === 'ephemeralMessage') {
              msgType = 'ephemeralMessage'
              content = '[Mensagem temporária]'
            } else {
              msgType = typeKey || 'unknown'
              content = '[Mensagem não suportada]'
            }

            try {
              if (!msgCol) msgCol = $app.findCollectionByNameOrId('whatsapp_messages')
              var newMsg = new Record(msgCol)
              newMsg.set('user_id', instUserId)
              if (accountId) newMsg.set('account_id', accountId)
              newMsg.set('instance_name', instanceName)
              newMsg.set('remote_jid', remoteJid)
              newMsg.set('from_me', fromMe)
              newMsg.set('message_id', messageId)
              newMsg.set('push_name', fromMe ? '' : pushName)
              newMsg.set('content', content)
              newMsg.set('message_type', msgType)
              newMsg.set('status', isMedia ? 'media_failed' : fromMe ? 'pending' : 'received')
              newMsg.set('timestamp', ts || nowSecs)
              try {
                if (msgCol.fields.getByName('participant_jid'))
                  newMsg.set('participant_jid', msg.key.participant || '')
              } catch (_) {}
              try {
                if (msgCol.fields.getByName('participant_pushname'))
                  newMsg.set('participant_pushname', pushName)
              } catch (_) {}
              $app.save(newMsg)
              insertedTotal++
            } catch (saveErr) {
              skippedTotal++
            }
          }

          // Atualiza conversation com a mensagem mais nova importada
          if (insertedTotal > 0 && evoNewestTs > 0) {
            try {
              var convFresh = $app.findRecordById('conversations', conv.id)
              var curLast = convFresh.getInt('last_message_timestamp') || 0
              if (evoNewestTs > curLast) {
                convFresh.set('last_message_timestamp', evoNewestTs)
                convFresh.set('last_message', 'Atualizado pelo conciliador')
                if (msg.key && msg.key.fromMe !== true) {
                  convFresh.set('unread_count', (convFresh.getInt('unread_count') || 0) + 1)
                }
                $app.save(convFresh)
              }
            } catch (_) {}
          }
        } catch (loopErr) {
          diagErrors.push('conv ' + remoteJid + ': ' + String(loopErr))
        }
      }

      // ---- Grava diagnóstico em sync_state (TODO ciclo) ----
      var lagSecs = evoNewestTs > 0 ? Math.max(0, nowSecs - evoNewestTs) : -1
      var webhookHeartbeatSecs = -1
      try {
        var heRaw = instRec.getString('last_webhook_event_at') || ''
        if (heRaw) {
          var heMs = Date.parse(heRaw.replace(' ', 'T') + (heRaw.indexOf('Z') >= 0 ? '' : 'Z'))
          if (isFinite(heMs)) webhookHeartbeatSecs = Math.floor(nowSecs - heMs / 1000)
        }
      } catch (_) {}

      var source = 'desconhecida'
      if (insertedTotal === 0) {
        source = 'realtime_webhook'
      } else if (webhookHeartbeatSecs >= 0 && webhookHeartbeatSecs <= 300) {
        source = 'realtime_webhook_com_recuperacao_pontual'
      } else {
        source = 'poll_recuperacao_ativa'
      }

      var diag = {
        instance: instanceName,
        checked_at_iso: new Date(cronStartMs).toISOString(),
        lag_secs: lagSecs,
        source: source,
        evolution: {
          newest_ts_iso: evoNewestTs > 0 ? new Date(evoNewestTs * 1000).toISOString() : null,
          newest_jid: evoNewestJid,
          msgs_na_janela: evoTotal,
        },
        crm: {
          newest_ts_iso: dbNewestTs > 0 ? new Date(dbNewestTs * 1000).toISOString() : null,
          newest_created_iso: dbNewestCreatedIso,
          newest_message_id: dbNewestMsgId,
        },
        recovery: { inserted: insertedTotal, skipped: skippedTotal, convs: convsProcessed },
        webhook_heartbeat_secs: webhookHeartbeatSecs,
        errors: diagErrors.slice(0, 10),
      }

      try {
        saveMirrorDiagnostics(instRec, diag)
      } catch (ssErr) {
        $app.logger().warn('mirror_conciliacao_diag_save_error', 'error', String(ssErr))
      }

      $app
        .logger()
        .info(
          'mirror_conciliacao_done',
          'instance',
          instanceName,
          'lag_secs',
          lagSecs,
          'inserted',
          insertedTotal,
          'skipped',
          skippedTotal,
        )
    }

    if (instances.length === 0) {
      $app.logger().warn('mirror_conciliacao_exit', 'reason', 'nenhuma_instancia_listada')
    }
  } catch (fatalErr) {
    $app.logger().error('mirror_conciliacao_fatal', 'error', String(fatalErr))
  }
})

// ---- Rota de status on-demand (somente leitura, protegida por OPS_DIAG_TOKEN) ----
routerAdd('GET', '/backend/v1/ops/mirror-status', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  var diagToken = ($secrets.get('OPS_DIAG_TOKEN') || '').trim()
  var authorized = Boolean(e.auth) || (diagToken !== '' && token === diagToken)
  if (!authorized) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  var out = { instances: [], history: [], errors: [] }
  try {
    var diagRecs = $app.findRecordsByFilter(
      'sync_state',
      "key = 'mirror_diagnostics'",
      '-updated',
      5,
      0,
    )
    for (var d = 0; d < diagRecs.length; d++) {
      // O campo da collection sync_state chama-se 'details' (não 'value').
      var raw = diagRecs[d].getString('details') || '{}'
      try {
        var diagJson = JSON.parse(raw)
        out.instances.push(diagJson)
        // Histórico dos ciclos (últimos 10): timestamp + lag_secs, para provar
        // a execução a cada 2min. Fallback: se o registro ainda é legado (sem
        // history), expõe o ciclo atual como única entrada.
        var hist = diagJson && Array.isArray(diagJson.history) ? diagJson.history : []
        if (hist.length === 0 && diagJson && diagJson.checked_at_iso) {
          hist = [
            {
              checked_at_iso: diagJson.checked_at_iso,
              lag_secs: diagJson.lag_secs,
              source: diagJson.source,
            },
          ]
        }
        for (var h = 0; h < hist.length; h++) {
          out.history.push({
            instance: diagJson.instance || '',
            checked_at_iso: hist[h].checked_at_iso,
            lag_secs: hist[h].lag_secs,
            source: hist[h].source,
            inserted: hist[h].inserted != null ? hist[h].inserted : null,
            errors_count: hist[h].errors_count != null ? hist[h].errors_count : null,
          })
        }
      } catch (pErr) {
        out.errors.push('parse: ' + String(pErr))
      }
    }
  } catch (listErr) {
    out.errors.push('list: ' + String(listErr))
  }
  return e.json(200, out)
})
