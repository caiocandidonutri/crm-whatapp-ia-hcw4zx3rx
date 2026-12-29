// Fila de envio REAL + reconciliação de pendings (v0.0.452).
//
// Processa a coleção whatsapp_send_queue:
//  - itens 'queued' (envio falhou no hook de send: HTTP != 2xx ou sessão morta)
//    são reenviados com backoff exponencial 1→2→4→8→16 min;
//  - esgotadas as tentativas (max_retries), cria task visível no painel;
//  - Night Shield (21h–07h horário de BRASÍLIA, fuso America/Sao_Paulo UTC-3)
//    vale para TUDO — manual incluído;
//  - kill-switch global (global_automations_paused) pausa só AUTOMAÇÕES:
//    itens origin='manual' (médico escrevendo no chat) são processados mesmo
//    com o kill-switch ativo;
//  - timeouts de 3–6s nas chamadas à Evolution.
//
// Reconciliação: quando a instância volta a 'connected', varre whatsapp_messages
// com status='pending' das últimas 24h e enfileira as que ainda não saíram
// (dedupe por message_id).
//
// Convenções JSVM: e.requestInfo() para body; JSON.parse(rec.getString(...));
// rec.set(campo, JSON.stringify(...)) para JSON. IMPORTANTE: callbacks do JSVM
// rodam em pool separado — TODA lógica é INLINE dentro de cada callback, nada
// no top-level (mesmo padrão de retomadas_queue.js e whatsapp_batch_sync.js).

cronAdd('whatsapp_send_queue', '*/2 * * * *', () => {
  try {
    const QUEUE = 'whatsapp_send_queue'
    const MESSAGES = 'whatsapp_messages'
    const INSTANCES = 'whatsapp_instances'
    const SETTINGS = 'settings'
    const MAX_RETRIES = 5
    const BACKOFF_MIN = [1, 2, 4, 8, 16]
    const EVOLUTION_TIMEOUT = 6

    const logInfo = (msg, ...rest) => $app.logger().info('[send-queue] ' + msg, ...rest)
    const logWarn = (msg, ...rest) => $app.logger().warn('[send-queue] ' + msg, ...rest)

    // ---- Kill-switch global + Night Shield ----
    let pausado = false
    try {
      const s = $app.findFirstRecordByFilter(SETTINGS, "key = 'global_automations_paused'")
      pausado = s.getString('value') === 'true'
    } catch (_) {
      pausado = false
    }

    // Night Shield no fuso de BRASÍLIA (America/Sao_Paulo, UTC-3): o servidor
    // roda em UTC e new Date().getHours() devolve hora UTC — o shield ligava
    // às 18h locais e desligava às 04h, travando a fila 7h além da conta.
    // Mesmo padrão dos outros crons (cron_ai_delayed_response etc.): subtrai
    // 3h do epoch e lê a hora em UTC.
    const spNow = new Date(Date.now() - 3 * 3600 * 1000)
    const horaBrasilia = spNow.getUTCHours()
    const shield = horaBrasilia >= 21 || horaBrasilia < 7

    // Night Shield local (21h–07h BRASÍLIA): vale para TUDO, incluindo manual,
    // EXCETO itens marcados bypass_shield=true (liberação expressa auditável —
    // v0.0.458: APENAS o one-shot zz_send_elizabeth_once seta isso; o worker
    // nunca marca). Nada mais fura o shield; automações nunca furam.
    // IMPORTANTE (v0.0.458): com o kill-switch global PAUSADO, o shield NEM
    // chega a ser avaliado — o return logo abaixo congela a fila inteira.
    if (shield && !pausado) {
      try {
        const filtroLiberados =
          "status = 'queued' && bypass_shield = true && next_retry_at <= {:agora}"
        const liberados = $app.findRecordsByFilter(QUEUE, filtroLiberados, 'next_retry_at', 20, 0, {
          agora: new Date().toISOString(),
        })
        if (!liberados || liberados.length === 0) {
          logInfo(
            'night shield ativo (Brasília ' + horaBrasilia + 'h) — nada liberado, aguarda 07h',
          )
          return
        }
        logInfo(
          'night shield ativo — processando ' +
            liberados.length +
            ' item(ns) liberado(s) expressamente',
        )
        for (let i = 0; i < liberados.length; i++) {
          try {
            processarItem(liberados[i])
          } catch (e) {
            logWarn('erro processando item liberado', 'queue_id', liberados[i].id, 'err', String(e))
          }
        }
      } catch (e) {
        logWarn('falha ao consultar itens liberados', 'err', String(e))
      }
      return
    }

    // ---- Helpers do ciclo ----

    const instanciaAtiva = (accountId) => {
      try {
        let filter = "status = 'connected'"
        if (accountId) filter += ' && account_id = {:acc}'
        const recs = $app.findRecordsByFilter(INSTANCES, filter, '-updated', 1, 0, {
          acc: accountId,
        })
        return recs && recs.length > 0 ? recs[0] : null
      } catch (_) {
        return null
      }
    }

    const criarTaskFalha = (q, motivo) => {
      try {
        // tasks.user_id é REQUIRED — resolve dono pela instância (padrão do
        // createReconnectTask do repair). account_id, conversation_id completam.
        let tUserId = ''
        let tAccId = ''
        try {
          const instRec = $app.findFirstRecordByFilter(INSTANCES, 'instance_name = {:n}', {
            n: q.getString('instance_name'),
          })
          tUserId = instRec.getString('user_id')
          tAccId = instRec.getString('account_id')
        } catch (_) {}
        if (!tUserId) return

        // Idempotência: um alerta aberto por destino — não duplica enquanto existir.
        const tTitle =
          'Mensagem não entregue — WhatsApp offline (' + q.getString('remote_jid') + ')'
        try {
          $app.findFirstRecordByFilter(
            'tasks',
            "title = {:t} && (status = 'pendente' || status = 'em_andamento')",
            { t: tTitle },
          )
          return // já existe alerta aberto — sem spam
        } catch (_) {}

        const tasksCol = $app.findCollectionByNameOrId('tasks')
        const task = new Record(tasksCol)
        task.set('user_id', tUserId)
        if (tAccId) task.set('account_id', tAccId)
        try {
          const conv = $app.findFirstRecordByFilter(
            'conversations',
            'instance_name = {:in} && remote_jid = {:rj}',
            { in: q.getString('instance_name'), rj: q.getString('remote_jid') },
          )
          if (conv) task.set('conversation_id', conv.id)
        } catch (_) {}

        const conteudo = q.getString('content') || ''
        const preview = conteudo.length > 200 ? conteudo.slice(0, 200) + '…' : conteudo
        const desc =
          'A mensagem abaixo não foi entregue no WhatsApp após ' +
          MAX_RETRIES +
          ' tentativas.\n\nPara: ' +
          q.getString('remote_jid') +
          '\nMotivo: ' +
          (motivo || q.getString('last_error') || 'erro desconhecido') +
          '\n\nMensagem: "' +
          preview +
          '"\n\nReenvie manualmente pelo chat ou verifique a conexão do WhatsApp em Integrações.'

        task.set('title', tTitle)
        task.set('description', desc)
        task.set('status', 'pendente')
        task.set('priority', 'alta')
        task.set('care_category', 'precisa_atencao')
        $app.save(task)
        logInfo('task criada para item esgotado', 'queue_id', q.id)
      } catch (err) {
        logWarn('falha ao criar task', 'queue_id', q.id, 'err', String(err))
      }
    }

    const evolucionEnviar = (instName, remoteJid, text) => {
      const apiUrl = $secrets.get('EVOLUTION_API_URL')
      const apiKey = $secrets.get('EVOLUTION_API_KEY')
      if (!apiUrl || !apiKey) {
        return { ok: false, status: 0, error: 'EVOLUTION_API_URL/KEY não configuradas' }
      }
      try {
        const res = $http.send({
          url: apiUrl.replace(/\/+$/, '') + '/message/sendText/' + instName,
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: apiKey },
          body: JSON.stringify({ number: remoteJid, text: text, delay: 1200, linkPreview: true }),
          timeout: EVOLUTION_TIMEOUT,
        })
        if (res.statusCode === 200 || res.statusCode === 201) {
          return { ok: true, keyId: (res.json && res.json.key && res.json.key.id) || '' }
        }
        let erro = 'HTTP ' + res.statusCode
        try {
          const body = res.json
          if (body && body.error)
            erro +=
              ' — ' + (typeof body.error === 'string' ? body.error : JSON.stringify(body.error))
          else if (body && body.message)
            erro +=
              ' — ' +
              (typeof body.message === 'string' ? body.message : JSON.stringify(body.message))
        } catch (_) {}
        return { ok: false, status: res.statusCode, error: erro }
      } catch (err) {
        return { ok: false, status: 0, error: 'falha de conexão: ' + String(err) }
      }
    }

    const processarItem = (q) => {
      const instName = q.getString('instance_name')
      const remoteJid = q.getString('remote_jid')
      const text = q.getString('content') || ''
      const retries = q.getInt('retry_count') || 0

      // GUARDA FINAL (v0.0.458) — item 'sent' NUNCA é reprocessado. É o
      // mecanismo mais importante contra disparo repetido: mesmo que um bug
      // reenfileire um item já enviado, o processamento o descarta aqui.
      if (q.getString('status') === 'sent') {
        logWarn('item já enviado descartado (nunca reprocessar sent)', 'queue_id', q.id)
        return
      }

      // Sessão precisa estar 'connected' — sem isso, nem tenta (guarda
      // next_retry_at para tentar de novo; não conta como tentativa).
      let instStatus = ''
      try {
        const inst = $app.findFirstRecordByFilter(INSTANCES, 'instance_name = {:n}', {
          n: instName,
        })
        instStatus = inst.getString('status')
      } catch (_) {}
      if (instStatus !== 'connected') {
        q.set(
          'last_error',
          'aguardando sessão reconectar (status: ' + (instStatus || 'desconhecido') + ')',
        )
        q.set('next_retry_at', new Date(Date.now() + 5 * 60 * 1000).toISOString())
        $app.saveNoValidate(q)
        return
      }

      const originalMsgId = q.getString('message_id')
      const r = evolucionEnviar(instName, remoteJid, text)
      if (r.ok) {
        q.set('status', 'sent')
        q.set('sent_at', new Date().toISOString())
        q.set('last_error', '')
        if (r.keyId) q.set('evolution_key_id', r.keyId)
        try {
          $app.saveNoValidate(q)
        } catch (_) {}

        // Promove a mensagem do chat de 'queued' → 'sent' (mesma chave tripla
        // usada pelo dedupe do hook de send: message_id da fila = message_id).
        try {
          if (originalMsgId) {
            const msgs = $app.findRecordsByFilter(
              MESSAGES,
              'message_id = {:mid} && instance_name = {:in} && remote_jid = {:rj}',
              '-created',
              1,
              0,
              { mid: originalMsgId, in: instName, rj: remoteJid },
            )
            if (msgs && msgs.length > 0) {
              msgs[0].set('status', 'sent')
              $app.saveNoValidate(msgs[0])
              logInfo(
                'mensagem promovida para sent',
                'message_id',
                originalMsgId,
                'remote_jid',
                remoteJid,
              )
            }
          }
        } catch (e) {
          logWarn('falha ao promover mensagem para sent', 'queue_id', q.id, 'err', String(e))
        }
        logInfo('item enviado com sucesso', 'queue_id', q.id, 'remote_jid', remoteJid)
        return
      }

      const newCount = retries + 1
      if (newCount >= MAX_RETRIES) {
        q.set('status', 'failed')
        q.set('last_error', 'esgotou ' + MAX_RETRIES + ' tentativas — ' + r.error)
        $app.saveNoValidate(q)
        criarTaskFalha(q, r.error)
        return
      }

      const backoffMin = BACKOFF_MIN[Math.min(newCount - 1, BACKOFF_MIN.length - 1)]
      q.set('retry_count', newCount)
      q.set('last_error', r.error)
      q.set('next_retry_at', new Date(Date.now() + backoffMin * 60 * 1000).toISOString())
      $app.saveNoValidate(q)
      logInfo('retry agendado', 'queue_id', q.id, 'tentativa', newCount, 'backoff_min', backoffMin)
    }

    const reconciliarPendings = (instRec) => {
      if (!instRec) return
      const instName = instRec.getString('instance_name')
      const cutoff = Math.floor(Date.now() / 1000) - 24 * 3600
      try {
        // v0.0.458: presas = mensagens que PASSARAM pela fila e nunca foram
        // para a Evolution ('queued' com falha definitiva / 'failed'). A partir
        // da v0.0.456, todo envio novo grava direto 'sent' — e as regras novas
        // (v0.0.438 dedupe do webhook; v0.0.439 mirror) já não gravam ecos
        // from_me como 'pending'. Qualquer 'pending' de from_me hoje é:
        //  - eco já confirmado pelo webhook/mirror (chave tripla já gravada), ou
        //  - mensagem de automation (origin != 'humano_crm').
        // Reenfileirar qualquer um dos dois é o que CAUSOU o disparo repetido
        // em produção (eco sent → 'pending' → reenvio literal). Por isso:
        //   1) NUNCA reenfileirar de 'pending' — fila só aceita item novo.
        //   2) Ecos confirmados (mesma chave tripla já gravada como sent) são
        //      simplesmente promovidos para 'sent', sem novo item de fila.
        const presas = $app.findRecordsByFilter(
          MESSAGES,
          "instance_name = {:in} && (status = 'failed' || (status = 'queued' && origin = 'humano_crm')) && timestamp >= {:cutoff}",
          '-timestamp',
          100,
          0,
          { in: instName, cutoff: cutoff },
        )
        if (!presas || presas.length === 0) return
        const queueCol = $app.findCollectionByNameOrId(QUEUE)
        let enfileiradas = 0
        for (let i = 0; i < presas.length; i++) {
          const m = presas[i]
          const msgId = m.getString('message_id')
          // Dedupe: nunca enfileirar a mesma mensagem duas vezes.
          try {
            $app.findFirstRecordByFilter(QUEUE, 'message_id = {:mid}', { mid: msgId })
            continue
          } catch (dupErr) {
            if (String(dupErr).indexOf('no rows') < 0) continue
          }
          // GUARDA 1 (v0.0.458) — nunca reenfileirar mensagem JÁ ENVIADA. A busca
          // pela mesma chave tripla no chat: se existe e está 'sent'/'received',
          // a mensagem JÁ SAIU — só promove o status e pula.
          let msgJaEnviada = false
          try {
            const dup = $app.findRecordsByFilter(
              MESSAGES,
              'message_id = {:mid} && instance_name = {:in} && remote_jid = {:rj}',
              '-created',
              1,
              0,
              { mid: msgId, in: instName, rj: m.getString('remote_jid') },
            )
            if (dup && dup.length > 0) {
              const st = dup[0].getString('status')
              if (st === 'sent' || st === 'received') {
                msgJaEnviada = true
                try {
                  m.set('status', st)
                  $app.saveNoValidate(m)
                } catch (_) {}
              }
            }
          } catch (gErr) {
            logWarn('falha na guarda de já-enviado', 'message_id', msgId, 'err', String(gErr))
            continue
          }
          if (msgJaEnviada) continue

          // GUARDA 2 (v0.0.458) — dedupe por contato + conteúdo: se o MESMO
          // texto já foi enfileirado (qualquer status) para este remote_jid nos
          // últimos 7 dias, NÃO enfileira de novo — é disparo repetido.
          try {
            const cutoffDedupe = Math.floor(Date.now() / 1000) - 7 * 24 * 3600
            const dupQ = $app.findRecordsByFilter(
              QUEUE,
              "remote_jid = {:rj} && content = {:txt} && status != 'failed' && created >= {:cd}",
              '-created',
              1,
              0,
              {
                rj: m.getString('remote_jid'),
                txt: m.getString('content') || '',
                cd: new Date(cutoffDedupe * 1000).toISOString(),
              },
            )
            if (dupQ && dupQ.length > 0) {
              logWarn(
                'dedupe contato+conteúdo: texto já enviado/enfileirado para este contato — pulado',
                'message_id',
                msgId,
              )
              try {
                m.set('status', 'sent')
                $app.saveNoValidate(m)
              } catch (_) {}
              continue
            }
          } catch (g2Err) {
            logWarn('falha no dedupe de fila', 'message_id', msgId, 'err', String(g2Err))
            continue
          }

          try {
            const qItem = new Record(queueCol)
            try {
              qItem.set('account_id', m.getString('account_id'))
            } catch (_) {}
            qItem.set('instance_name', instName)
            qItem.set('remote_jid', m.getString('remote_jid'))
            qItem.set('content', m.getString('content'))
            qItem.set('message_type', m.getString('message_type') || 'conversation')
            qItem.set('message_id', msgId)
            qItem.set('status', 'queued')
            qItem.set('retry_count', 0)
            qItem.set('max_retries', MAX_RETRIES)
            qItem.set('next_retry_at', new Date(Date.now() + 30 * 1000).toISOString())
            qItem.set('last_error', 'reconciliado de pending após reconexão')
            // Itens reconciliados vêm de envio humano no chat → origem manual.
            try {
              if (queueCol.fields.getByName('origin')) qItem.set('origin', 'manual')
            } catch (_) {}
            // v0.0.458: automações NUNCA furam o Night Shield. Com o kill-switch
            // global PAUSADO, item reconciliado de origem não-humana fica preso
            // no worker (filtro origin='manual') — não seta bypass_shield.
            $app.saveNoValidate(qItem)
            // Marca a mensagem como aguardando a fila (não mais 'pending' solta).
            try {
              m.set('status', 'queued')
              $app.saveNoValidate(m)
            } catch (_) {}
            enfileiradas++
          } catch (e) {
            logWarn('falha ao enfileirar pending', 'message_id', msgId, 'err', String(e))
          }
        }
        if (enfileiradas > 0) {
          logInfo('reconciliação: ' + enfileiradas + ' pendings enfileiradas', 'instance', instName)
        }
      } catch (err) {
        logWarn('falha na varredura de pendings', 'instance', instName, 'err', String(err))
      }
    }

    // 1) Reconcilia pendings — SOMENTE com o kill-switch LIGADO (v0.0.458).
    //    Era aqui que o kill-switch PAUSADO era furado: o worker seguia
    //    processando itens 'manual' (que podem ser ecos de envio humano em
    //    rajada, dedupe à parte). Com a automação PAUSADA, a fila INTEIRA
    //    congela — nada é enfileirado nem enviado até religar.
    if (pausado) {
      logInfo('kill-switch global ativo — fila inteira congelada (nenhum envio)')
      return
    }
    try {
      const instRec = instanciaAtiva('')
      if (instRec && instRec.getString('status') === 'connected') {
        reconciliarPendings(instRec)
      }
    } catch (e) {
      logWarn('falha na reconciliação', 'err', String(e))
    }

    // 2) Processa itens 'queued' cujo next_retry_at já chegou. Com o kill-switch
    //    pausado, SOMENTE itens origin='manual' são processados (automações,
    //    lembretes e demais origens ficam presos — automação não envia).
    const agora = new Date().toISOString()
    let itens = []
    try {
      let filtro = "status = 'queued' && next_retry_at <= {:agora}"
      if (pausado) filtro += " && origin = 'manual'"
      itens = $app.findRecordsByFilter(QUEUE, filtro, 'next_retry_at', 20, 0, { agora: agora })
    } catch (e) {
      logWarn('falha ao consultar fila', 'err', String(e))
      return
    }
    for (let i = 0; i < itens.length; i++) {
      try {
        processarItem(itens[i])
      } catch (e) {
        logWarn('erro processando item', 'queue_id', itens[i].id, 'err', String(e))
      }
    }
  } catch (err) {
    $app.logger().error('[send-queue] erro no cron', 'err', String(err))
  }
})

// ---- Rota de diagnóstico (lógica inline — JSVM) ----

routerAdd(
  'GET',
  '/ops/send-queue-status',
  (e) => {
    const QUEUE = 'whatsapp_send_queue'
    const res = { pending: 0, queued: 0, sent: 0, failed: 0, proximos: [] }
    try {
      for (const st of ['queued', 'sent', 'failed']) {
        res[st] = $app.countRecords(QUEUE, 'status = {:s}', { s: st })
      }
      const prox = $app.findRecordsByFilter(QUEUE, "status = 'queued'", 'next_retry_at', 5, 0, {})
      for (const p of prox) {
        res.proximos.push({
          id: p.id,
          remote_jid: p.getString('remote_jid'),
          retry_count: p.getInt('retry_count'),
          next_retry_at: p.getString('next_retry_at'),
          last_error: p.getString('last_error'),
        })
      }
    } catch (err) {
      return e.json(200, { ...res, erro: String(err) })
    }
    return e.json(200, res)
  },
  $apis.requireAuth(),
)
