// Enfileira as 3 mensagens from_me=true status='pending' do chat
// 553197455649@s.whatsapp.net (21h53/21h56, origin humano_crm) em
// whatsapp_send_queue com status='queued' — elas estão FORA da janela de 24h
// da reconciliação do cron_whatsapp_retry_queue e só saem sozinhas se
// enfileiradas. Idempotente: dedupe por message_id (não duplica item já
// existente na fila). NÃO apaga nada, NÃO envia mensagem.
migrate(
  (app) => {
    const QUEUE = 'whatsapp_send_queue'
    const MESSAGES = 'whatsapp_messages'
    const INSTANCIA = 'instance_1794858668780'
    const CHAT = '553197455649@s.whatsapp.net'
    const MAX_RETRIES = 5

    let presas = []
    try {
      presas = app.findRecordsByFilter(
        MESSAGES,
        "instance_name = {:in} && remote_jid = {:rj} && from_me = true && status = 'pending'",
        'timestamp',
        50,
        0,
        { in: INSTANCIA, rj: CHAT },
      )
    } catch (err) {
      app.logger().error('[fila-pending-3] falha ao buscar pendings', 'err', String(err))
      return
    }

    if (!presas || presas.length === 0) {
      app.logger().info('[fila-pending-3] nenhuma pending encontrada — nada a fazer')
      return
    }

    const queueCol = app.findCollectionByNameOrId(QUEUE)
    const agora = Date.now()
    let enfileiradas = 0

    for (let i = 0; i < presas.length; i++) {
      const m = presas[i]
      const msgId = m.getString('message_id')

      // Dedupe por message_id: se já existe item na fila para esta mensagem, pula.
      try {
        app.findFirstRecordByFilter(QUEUE, 'message_id = {:mid}', { mid: msgId })
        continue
      } catch (dupErr) {
        if (String(dupErr).indexOf('no rows') < 0) continue
      }

      try {
        const qItem = new Record(queueCol)
        try {
          qItem.set('account_id', m.getString('account_id'))
        } catch (_) {}
        qItem.set('instance_name', INSTANCIA)
        qItem.set('remote_jid', CHAT)
        qItem.set('content', m.getString('content'))
        qItem.set('message_type', m.getString('message_type') || 'conversation')
        qItem.set('message_id', msgId)
        qItem.set('status', 'queued')
        qItem.set('retry_count', 0)
        qItem.set('max_retries', MAX_RETRIES)
        // next_retry_at = agora +5min (só é processado quando a sessão estiver
        // 'connected' de novo; o cron guarda retry de 5min enquanto estiver off).
        qItem.set('next_retry_at', new Date(agora + 5 * 60 * 1000).toISOString())
        qItem.set('last_error', 'enfileirado por migration (pending fora da janela de 24h)')
        app.saveNoValidate(qItem)

        // Marca a mensagem como 'queued' (aguardando a fila, não mais solta).
        try {
          m.set('status', 'queued')
          app.saveNoValidate(m)
        } catch (_) {}

        enfileiradas++
      } catch (errItem) {
        app
          .logger()
          .warn('[fila-pending-3] falha ao enfileirar', 'message_id', msgId, 'err', String(errItem))
      }
    }

    app
      .logger()
      .info('[fila-pending-3] enfileiradas ' + enfileiradas + ' de ' + presas.length + ' pendings')
  },
  (app) => {
    // Down: remove apenas itens criados POR esta migration (marca no last_error)
    // para o chat alvo — nunca toca em itens de outros fluxos.
    try {
      const itens = app.findRecordsByFilter(
        'whatsapp_send_queue',
        "remote_jid = {:rj} && last_error = 'enfileirado por migration (pending fora da janela de 24h)'",
        '-created',
        50,
        0,
        { rj: '553197455649@s.whatsapp.net' },
      )
      for (let i = 0; i < itens.length; i++) {
        app.delete(itens[i])
      }
    } catch (_) {}
  },
)
