// Fila de envio REAL + reconciliação de pendings (v0.0.447).
//
// Processa a coleção whatsapp_send_queue:
//  - itens 'queued' (envio falhou no hook de send: HTTP != 2xx ou sessão morta)
//    são reenviados com backoff exponencial 1→2→4→8→16 min;
//  - esgotadas as tentativas (max_retries), cria task visível no painel;
//  - kill-switch global (global_automations_paused) e Night Shield (21h–07h)
//    são respeitados, como nos outros crons que enviam mensagem;
//  - timeouts de 3–6s nas chamadas à Evolution.
//
// Reconciliação: quando a instância volta a 'connected', varre whatsapp_messages
// com status='pending' das últimas 24h e enfileira as que ainda não saíram
// (dedupe por message_id) — caso real: 3 msgs de 21h53/21h56 de 24/12 pendings.
//
// Convenções JSVM: e.requestInfo() para body; JSON.parse(rec.getString(...));
// rec.set(campo, JSON.stringify(...)) para JSON.

const QUEUE = 'whatsapp_send_queue'
const MESSAGES = 'whatsapp_messages'
const INSTANCES = 'whatsapp_instances'
const SETTINGS = 'settings'
const MAX_RETRIES = 5
const BACKOFF_MIN = [1, 2, 4, 8, 16]
const EVOLUTION_TIMEOUT = 6

function logInfo(msg, ...rest) {
  $app.logger().info('[send-queue] ' + msg, ...rest)
}
function logWarn(msg, ...rest) {
  $app.logger().warn('[send-queue] ' + msg, ...rest)
}

// ---- Kill-switch global + Night Shield ----

function automacoesPausadas() {
  try {
    const s = $app.findFirstRecordByFilter(SETTINGS, "key = 'global_automations_paused'")
    return s.getString('value') === 'true'
  } catch (_) {
    return false
  }
}

function isNightShield() {
  const h = new Date().getHours()
  return h >= 21 || h < 7
}

// ---- Resolução dinâmica da instância ativa ----

function instanciaAtiva(accountId) {
  try {
    let filter = "status = 'connected'"
    if (accountId) {
      filter += ' && account_id = {:acc}'
    }
    const recs = $app.findRecordsByFilter(INSTANCES, filter, '-updated', 1, 0, {
      acc: accountId,
    })
    return recs && recs.length > 0 ? recs[0] : null
  } catch (_) {
    return null
  }
}

// ---- Criação de task (padrão 'IA não soube responder') ----

function criarTaskFalha(q, motivo) {
  try {
    // tasks.user_id é REQUIRED — resolve dono pela instância (padrão do
    // createReconnectTask do repair). account_id, conversation_id completam.
    var tUserId = ''
    var tAccId = ''
    try {
      const instRec = $app.findFirstRecordByFilter(INSTANCES, 'instance_name = {:n}', {
        n: q.getString('instance_name'),
      })
      tUserId = instRec.getString('user_id')
      tAccId = instRec.getString('account_id')
    } catch (_) {}
    if (!tUserId) return

    // Idempotência: um alerta aberto por destino — não duplica enquanto existir.
    const tTitle = 'Mensagem não entregue — WhatsApp offline (' + q.getString('remote_jid') + ')'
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

// ---- Envio de um item da fila ----

function evolucionEnviar(instName, remoteJid, text) {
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
        erro += ' — ' + (typeof body.error === 'string' ? body.error : JSON.stringify(body.error))
      else if (body && body.message)
        erro +=
          ' — ' + (typeof body.message === 'string' ? body.message : JSON.stringify(body.message))
    } catch (_) {}
    return { ok: false, status: res.statusCode, error: erro }
  } catch (err) {
    return { ok: false, status: 0, error: 'falha de conexão: ' + String(err) }
  }
}

// ---- Processa um item 'queued' ----

function processarItem(q) {
  const instName = q.getString('instance_name')
  const remoteJid = q.getString('remote_jid')
  const text = q.getString('content') || ''
  const retries = q.getInt('retry_count') || 0

  // Sessão precisa estar 'connected' — sem isso, nem tenta (guarda next_retry_at
  // para tentar de novo no próximo ciclo; não conta como tentativa).
  let instStatus = ''
  try {
    const inst = $app.findFirstRecordByFilter(INSTANCES, 'instance_name = {:n}', { n: instName })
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

    // Promove a mensagem do chat de 'queued' → 'sent' (mesma chave tripla usada
    // pelo dedupe do hook de send: message_id da fila = message_id da mensagem).
    try {
      const msgId = originalMsgId
      if (msgId) {
        const msgs = $app.findRecordsByFilter(
          MESSAGES,
          'message_id = {:mid} && instance_name = {:in} && remote_jid = {:rj}',
          '-created',
          1,
          0,
          { mid: msgId, in: instName, rj: remoteJid },
        )
        if (msgs && msgs.length > 0) {
          msgs[0].set('status', 'sent')
          $app.saveNoValidate(msgs[0])
          logInfo('mensagem promovida para sent', 'message_id', msgId, 'remote_jid', remoteJid)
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

// ---- Reconciliação de pendings presos ----

function reconciliarPendings(instRec) {
  if (!instRec) return
  const instName = instRec.getString('instance_name')
  const cutoff = Math.floor(Date.now() / 1000) - 24 * 3600
  try {
    const presas = $app.findRecordsByFilter(
      MESSAGES,
      "instance_name = {:in} && status = 'pending' && from_me = true && timestamp >= {:cutoff}",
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

// ---- Cron principal (a cada 2 min) ----

cronAdd('whatsapp_send_queue', '*/2 * * * *', () => {
  try {
    const pausado = automacoesPausadas()
    if (pausado) {
      logInfo('kill-switch global ativo — fila pausada')
      return
    }
    if (isNightShield()) {
      // Night Shield: a fila de envio NÃO roda (regra do projeto: crons que
      // enviam mensagem respeitam o shield). Reconciliação também aguarda 07h.
      logInfo('night shield ativo — fila aguarda 07h')
      return
    }

    // 1) Reconcilia pendings quando a instância ativa está connected.
    try {
      const instRec = instanciaAtiva('')
      if (instRec && instRec.getString('status') === 'connected') {
        reconciliarPendings(instRec)
      }
    } catch (e) {
      logWarn('falha na reconciliação', 'err', String(e))
    }

    // 2) Processa itens 'queued' cujo next_retry_at já chegou.
    const agora = new Date().toISOString()
    let itens = []
    try {
      itens = $app.findRecordsByFilter(
        QUEUE,
        "status = 'queued' && next_retry_at <= {:agora}",
        'next_retry_at',
        20,
        0,
        { agora: agora },
      )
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

// ---- Rota de diagnóstico ----

routerAdd(
  'GET',
  '/ops/send-queue-status',
  (e) => {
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
