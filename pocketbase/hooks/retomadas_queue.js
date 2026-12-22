/// <reference path="../pb_data/types.d.ts" />
// ═══════════════════════════════════════════════════════════════════════════
// RETOMADAS — fila de rascunhos (modo sugestão). NADA é enviado automaticamente.
// A geração usa o MESMO mecanismo da sugestão de resposta existente:
// $ai.agent('fabiana-ia') + message_templates is_fabiana_voice + knowledge_base
// status='aprovada'. A secretária revisa e clica enviar (envio pelo fluxo de
// WhatsApp que já existe — whatsapp_service.enviarTexto no frontend).
//
// IMPORTANTE (limitação do JSVM do PocketBase): callbacks de rota rodam em um
// pool de VM separado — funções/constantes de TOP LEVEL não são visíveis dentro
// deles. TODA a lógica vive DENTRO do corpo de cada callback (duplicada entre
// as rotas de propósito).
// ═══════════════════════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════════════════════
// GET /backend/v1/retomadas — lista conversas elegíveis agora (sem gerar nada)
// ═══════════════════════════════════════════════════════════════════════════
routerAdd('GET', '/backend/v1/retomadas', (e) => {
  // ---- constantes (inline de propósito: JSVM não expõe top-level aos callbacks) ----
  const RETOMADA_GAP_DAYS = [2, 2, 2, 7]
  const STEP_LABELS = ['1a', '2a', '3a', 'ultima']
  const STEP_LABELS_LONGOS = {
    '1a': '1ª retomada',
    '2a': '2ª retomada',
    '3a': '3ª retomada',
    ultima: 'Última retomada',
  }
  const SP_OFFSET_MS = -3 * 3600 * 1000
  const spDayKey = (ms) => Math.floor((ms + SP_OFFSET_MS) / 86400000)

  const info = e.requestInfo()
  const auth = info.auth
  // Via de operação: mesmo padrão das rotas /backend/v1/ops/* (X-CRM-Token ou ?token=)
  let opToken = ''
  try {
    opToken = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  } catch (_) {}
  const viaToken =
    opToken &&
    (($secrets.get('OPS_DIAG_TOKEN') && opToken === $secrets.get('OPS_DIAG_TOKEN')) ||
      ($secrets.get('RETOMADAS_OPS_TOKEN') && opToken === $secrets.get('RETOMADAS_OPS_TOKEN')))
  if (!auth && !viaToken) {
    if (opToken) {
      // diagnóstico de operação: só flags booleanas, nunca valores
      return e.json(401, {
        error: 'não autenticado',
        diag: {
          token_recebido: true,
          tem_ops_diag: !!$secrets.get('OPS_DIAG_TOKEN'),
          tem_retomadas: !!$secrets.get('RETOMADAS_OPS_TOKEN'),
        },
      })
    }
    return e.json(401, { error: 'não autenticado' })
  }
  // (autenticação 100% no callback: o middleware $apis.requireAuth() roda ANTES
  // do callback e barraria a via de token de operação)

  const nowMs = new Date().getTime()
  const out = []
  let scanned = 0
  let totalElegiveis = 0

  const convs = $app.findRecordsByFilter(
    'conversations',
    'is_group = false && type != "group" && archived = false',
    '-last_message_timestamp',
    300,
    0,
  )

  for (const conv of convs) {
    scanned++
    try {
      if (conv.getBool('is_group') || conv.getString('type') === 'group') continue
      if (conv.getBool('archived')) continue
      if (conv.getBool('ai_enabled')) continue

      // "sem interesse" no CRM tira da fila na hora
      let semInteresse = false
      try {
        const crm = $app.findRecordsByFilter(
          'crm_contacts',
          'jid = {:jid} && (stage ~ "sem interesse" || stage ~ "sem_interesse" || care_state ~ "sem_interesse")',
          '',
          1,
          0,
          { jid: conv.getString('remote_jid') },
        )
        if (crm.length > 0) semInteresse = true
      } catch (_) {}
      if (semInteresse) continue

      // Última mensagem da conversa precisa ser NOSSA (from_me) e sem resposta depois
      const msgs = $app.findRecordsByFilter(
        'whatsapp_messages',
        'instance_name = {:inst} && remote_jid = {:jid}',
        '-timestamp',
        2,
        0,
        { inst: conv.getString('instance_name'), jid: conv.getString('remote_jid') },
      )
      if (msgs.length === 0) continue
      const last = msgs[0]
      if (!last.getBool('from_me')) continue
      const lastTs = last.getInt('timestamp') * 1000

      // ─── estado da sequência ────────────────────────────────────────────────
      let state = null
      try {
        const found = $app.findRecordsByFilter(
          'retomada_state',
          'conversation = {:cid}',
          '',
          1,
          0,
          {
            cid: conv.id,
          },
        )
        if (found.length > 0) state = found[0]
      } catch (_) {}

      let step = 1
      let lastSentAt = 0
      if (state) {
        step = state.getInt('step') || 1
        lastSentAt = state.getDateTime('last_sent_at')
          ? state.getDateTime('last_sent_at').time()
          : 0
        if (state.getBool('stopped')) continue
      }
      if (step > 4) continue

      // ─── cadência: 1ª conta da nossa última msg; seguintes, da retomada anterior ──
      const reference = state && lastSentAt ? lastSentAt : lastTs
      const gapDays = RETOMADA_GAP_DAYS[step - 1] !== undefined ? RETOMADA_GAP_DAYS[step - 1] : 7
      const dueMs = reference + gapDays * 86400000
      if (nowMs < dueMs) continue

      // nunca duas mensagens para a mesma pessoa no mesmo dia (America/Sao_Paulo)
      if (state && lastSentAt && spDayKey(lastSentAt) === spDayKey(nowMs)) continue

      totalElegiveis++

      // rascunho pending já existe para essa conversa?
      let draft = null
      try {
        const found = $app.findRecordsByFilter(
          'retomada_drafts',
          'conversation = {:cid} && status = "pending"',
          '',
          1,
          0,
          { cid: conv.id },
        )
        if (found.length > 0) draft = found[0]
      } catch (_) {}

      out.push({
        conversation_id: conv.id,
        contact_name: conv.getString('contact_name'),
        remote_jid: conv.getString('remote_jid'),
        instance_name: conv.getString('instance_name'),
        contact_phone: conv.getString('contact_phone') || '',
        step: step,
        step_label: STEP_LABELS_LONGOS[STEP_LABELS[step - 1]],
        has_pending_draft: !!draft,
        draft_id: draft ? draft.id : null,
        draft_text: draft ? draft.getString('draft_text') : null,
        draft_step: draft ? draft.getInt('step') : null,
        draft_step_label: draft ? STEP_LABELS_LONGOS[STEP_LABELS[draft.getInt('step') - 1]] : null,
        last_message_at: new Date(lastTs || 0).toISOString(),
        due_label:
          state && lastSentAt ? 'pronto para a próxima retomada' : 'pronto para a 1ª retomada',
      })
    } catch (convErr) {
      // registro ruim não derruba a listagem
      try {
        console.warn('retomadas: conversa ignorada ' + conv.id + ': ' + convErr.message)
      } catch (_) {}
      continue
    }
  }

  // Contagem de rascunhos pendentes reais
  let pendingDrafts = 0
  try {
    pendingDrafts = $app.findRecordsByFilter(
      'retomada_drafts',
      'status = "pending"',
      '',
      500,
      0,
    ).length
  } catch (_) {}

  // Log de contagem em sync_state (somente leitura + registro, para o relatório)
  try {
    let existing = []
    try {
      existing = $app.findRecordsByFilter('sync_state', 'key = "retomadas_count_log"', '', 1, 0)
    } catch (_) {}
    const payload = JSON.stringify({
      at: new Date().toISOString(),
      by: auth ? auth.id : 'ops_token',
      scanned: scanned,
      elegiveis_hoje: totalElegiveis,
      pending_drafts: pendingDrafts,
    })
    if (existing.length > 0) {
      existing[0].set('data', payload)
      $app.save(existing[0])
    } else {
      const col = $app.findCollectionByNameOrId('sync_state')
      const rec = new Record(col)
      rec.set('key', 'retomadas_count_log')
      rec.set('data', payload)
      $app.save(rec)
    }
  } catch (_) {}

  return e.json(200, {
    scanned: scanned,
    elegiveis_hoje: totalElegiveis,
    pending_drafts: pendingDrafts,
    conversas: out,
  })
})

// ═══════════════════════════════════════════════════════════════════════════
// POST /backend/v1/retomadas/gerar — gera o rascunho da próxima retomada
// de UMA conversa (modo sugestão: cria/refresh um retomada_drafts pending).
// Não envia nada. Bloqueado fora do expediente (07h–20h SP) e no Night Shield.
// ═══════════════════════════════════════════════════════════════════════════
routerAdd(
  'POST',
  '/backend/v1/retomadas/gerar',
  (e) => {
    const RETOMADA_GAP_DAYS = [2, 2, 2, 7]
    const STEP_LABELS = ['1a', '2a', '3a', 'ultima']
    const STEP_LABELS_LONGOS = {
      '1a': '1ª retomada',
      '2a': '2ª retomada',
      '3a': '3ª retomada',
      ultima: 'Última retomada',
    }
    const SP_OFFSET_MS = -3 * 3600 * 1000
    const spDayKey = (ms) => Math.floor((ms + SP_OFFSET_MS) / 86400000)
    const spHour = (ms) => new Date(ms + SP_OFFSET_MS).getUTCHours()

    const info = e.requestInfo()
    const auth = info.auth
    if (!auth) return e.json(401, { error: 'não autenticado' })
    const body = info.body || {}
    const conversationId = body.conversation_id
    if (!conversationId) return e.json(400, { error: 'conversation_id obrigatório' })

    const conv = $app.findRecordById('conversations', conversationId)
    const nowMs = new Date().getTime()

    // Expediente clínico 07h-20h SP; Night Shield 21h-07h — fora disso não gera
    const h = spHour(nowMs)
    if (h < 7 || h >= 21) {
      return e.json(423, {
        error:
          'fora do expediente da clínica (07h-20h, horário de Brasília) e dentro do Night Shield (21h-07h)',
      })
    }
    if (h >= 20) {
      return e.json(423, { error: 'fora do expediente da clínica (07h-20h, horário de Brasília)' })
    }

    // ---- re-avaliação da elegibilidade (mesma lógica do GET, inline) ----
    if (conv.getBool('is_group') || conv.getString('type') === 'group') {
      return e.json(409, { error: 'conversa não elegível', reason: 'grupo' })
    }
    if (conv.getBool('archived')) {
      return e.json(409, { error: 'conversa não elegível', reason: 'arquivada' })
    }
    if (conv.getBool('ai_enabled')) {
      return e.json(409, { error: 'conversa não elegível', reason: 'ai_enabled' })
    }

    let semInteresse = false
    try {
      const crm = $app.findRecordsByFilter(
        'crm_contacts',
        'jid = {:jid} && (stage ~ "sem interesse" || stage ~ "sem_interesse" || care_state ~ "sem_interesse")',
        '',
        1,
        0,
        { jid: conv.getString('remote_jid') },
      )
      if (crm.length > 0) semInteresse = true
    } catch (_) {}
    if (semInteresse) {
      return e.json(409, { error: 'conversa não elegível', reason: 'sem_interesse' })
    }

    const msgs = $app.findRecordsByFilter(
      'whatsapp_messages',
      'instance_name = {:inst} && remote_jid = {:jid}',
      '-timestamp',
      2,
      0,
      { inst: conv.getString('instance_name'), jid: conv.getString('remote_jid') },
    )
    if (msgs.length === 0) {
      return e.json(409, { error: 'conversa não elegível', reason: 'sem mensagens' })
    }
    const last = msgs[0]
    if (!last.getBool('from_me')) {
      return e.json(409, { error: 'conversa não elegível', reason: 'contato respondeu' })
    }
    const lastTs = last.getInt('timestamp') * 1000

    let state = null
    try {
      const found = $app.findRecordsByFilter('retomada_state', 'conversation = {:cid}', '', 1, 0, {
        cid: conv.id,
      })
      if (found.length > 0) state = found[0]
    } catch (_) {}

    let step = 1
    let lastSentAt = 0
    if (state) {
      step = state.getInt('step') || 1
      lastSentAt = state.getDateTime('last_sent_at') ? state.getDateTime('last_sent_at').time() : 0
      if (state.getBool('stopped')) {
        return e.json(409, {
          error: 'conversa não elegível',
          reason: state.getString('stop_reason') || 'sequência parada',
        })
      }
    }
    if (step > 4) {
      return e.json(409, { error: 'conversa não elegível', reason: 'sequência completa' })
    }

    const reference = state && lastSentAt ? lastSentAt : lastTs
    const gapDays = RETOMADA_GAP_DAYS[step - 1] !== undefined ? RETOMADA_GAP_DAYS[step - 1] : 7
    const dueMs = reference + gapDays * 86400000
    if (nowMs < dueMs) {
      return e.json(409, {
        error: 'conversa não elegível',
        reason:
          'aguardando cadência (próxima retomada só em ' + new Date(dueMs).toISOString() + ')',
        due_at: new Date(dueMs).toISOString(),
        step: step,
      })
    }
    if (state && lastSentAt && spDayKey(lastSentAt) === spDayKey(nowMs)) {
      return e.json(409, { error: 'conversa não elegível', reason: 'já enviou retomada hoje' })
    }

    const nextStep = step

    // ---- geração do rascunho (mesmo mecanismo da sugestão de resposta) ----
    const kbLines = []
    try {
      const kb = $app.findRecordsByFilter(
        'knowledge_base',
        'status = "aprovada"',
        '-updated',
        25,
        0,
      )
      for (const rec of kb) {
        const t = rec.getString('titulo')
        const r = rec.getString('resposta')
        if (t && r) kbLines.push('• ' + t + ': ' + r)
      }
    } catch (_) {}

    const voiceLines = []
    try {
      const tpl = $app.findRecordsByFilter(
        'message_templates',
        'is_fabiana_voice = true',
        '-updated',
        15,
        0,
      )
      for (const rec of tpl) {
        const c = rec.getString('content')
        if (c) voiceLines.push(c)
      }
    } catch (_) {}

    const histParts = []
    try {
      const recent = $app.findRecordsByFilter(
        'whatsapp_messages',
        'instance_name = {:inst} && remote_jid = {:jid}',
        '-timestamp',
        8,
        0,
        { inst: conv.getString('instance_name'), jid: conv.getString('remote_jid') },
      )
      for (let i = recent.length - 1; i >= 0; i--) {
        const m = recent[i]
        const who = m.getBool('from_me') ? 'Fabiana/clinica' : 'contato'
        let c = ''
        try {
          c = m.getString('content') || ''
        } catch (_) {}
        if (!c) c = '(midia)'
        histParts.push(who + ': ' + c.substring(0, 300))
      }
    } catch (_) {}

    const sys =
      'Você é a Fabiana, secretária da clínica de nutrição do Dr. Caio Cândido.\n' +
      'Tarefa: escrever uma mensagem de RETOMADA para um contato que parou de responder.\n' +
      'É a retomada nº ' +
      nextStep +
      ' de no máximo 4 (a 4ª é a última tentativa, gentil, sem pressão).\n' +
      'Regras OBRIGATÓRIAS (do Dr. Caio):\n' +
      '- Curta (1 a 2 frases), carinhosa, leve, SEM cobrar resposta, sem guilt.\n' +
      '- Uma ideia por mensagem. Nada de lista de benefícios.\n' +
      '- SEM cobrar, SEM prometer prazo, SEM prometer quilos, SEM desconto.\n' +
      '- Use APENAS dados da Memória da Clínica abaixo — nunca invente preço, prazo ou promessa.\n' +
      '- Jeito da Fabiana humana — exemplos de frases dela:\n' +
      (voiceLines.length ? voiceLines.join('\n') : '(sem exemplos salvos)') +
      '\n' +
      (kbLines.length
        ? '\nMemória da Clínica (única fonte de fatos):\n' + kbLines.join('\n')
        : '') +
      '\nResponda APENAS com o texto da mensagem, sem aspas, sem explicação.'

    const user =
      'Contexto da conversa (mais recente por último):\n' +
      (histParts.length ? histParts.join('\n') : '(sem mensagens)') +
      '\n\nNome do contato: ' +
      (conv.getString('contact_name') || 'cliente') +
      '\nEscreva a retomada nº ' +
      nextStep +
      '.'

    let draftText = ''
    try {
      const reply = $ai.agent('fabiana-ia').chat(user, { system: sys })
      draftText = String(reply || '').trim()
    } catch (aiErr) {
      return e.json(502, { error: 'falha ao gerar rascunho: ' + aiErr.message })
    }
    if (!draftText) {
      return e.json(502, { error: 'falha ao gerar rascunho: resposta vazia da IA' })
    }
    draftText = draftText.substring(0, 900)

    // ---- grava em retomada_drafts (um pending por conversa) ----
    const accountId = conv.getString('account_id') || ''
    let draft = null
    try {
      const found = $app.findRecordsByFilter(
        'retomada_drafts',
        'conversation = {:cid} && status = "pending"',
        '',
        1,
        0,
        { cid: conv.id },
      )
      if (found.length > 0) draft = found[0]
    } catch (_) {}

    if (!draft) {
      const col = $app.findCollectionByNameOrId('retomada_drafts')
      draft = new Record(col)
      draft.set('conversation', conv.id)
      draft.set('account_id', accountId)
    }
    draft.set('instance_name', conv.getString('instance_name'))
    draft.set('remote_jid', conv.getString('remote_jid'))
    draft.set('contact_name', conv.getString('contact_name'))
    draft.set('contact_phone', conv.getString('contact_phone'))
    draft.set('step', nextStep)
    draft.set('step_label', STEP_LABELS[nextStep - 1])
    draft.set('draft_text', draftText)
    draft.set('status', 'pending')
    $app.save(draft)

    // ---- atualiza retomada_state (sem last_sent_at — só quando ENVIAR de verdade) ----
    let stateToSave = null
    try {
      const found = $app.findRecordsByFilter('retomada_state', 'conversation = {:cid}', '', 1, 0, {
        cid: conv.id,
      })
      if (found.length > 0) stateToSave = found[0]
    } catch (_) {}
    if (!stateToSave) {
      const col = $app.findCollectionByNameOrId('retomada_state')
      stateToSave = new Record(col)
      stateToSave.set('conversation', conv.id)
      stateToSave.set('account_id', accountId)
    }
    stateToSave.set('step', nextStep)
    stateToSave.set('last_eligible_at', new Date(nowMs).toISOString())
    stateToSave.set('stopped', false)
    stateToSave.set('stop_reason', '')
    $app.save(stateToSave)

    return e.json(200, {
      draft_id: draft.id,
      conversation_id: conv.id,
      step: nextStep,
      step_label: STEP_LABELS_LONGOS[STEP_LABELS[nextStep - 1]],
      draft_text: draftText,
    })
  },
  $apis.requireAuth(),
)

// ═══════════════════════════════════════════════════════════════════════════
// POST /backend/v1/retomadas/descartar — descarta o rascunho pending de uma
// conversa e PARA a sequência na hora. body: { conversation_id, marcar_sem_interesse?: bool }
// Se marcar_sem_interesse: grava stop_reason='sem_interesse' e marca o lead no CRM.
// Se a pessoa responder de novo, o GET já tira da fila (última msg deixa de ser nossa).
// ═══════════════════════════════════════════════════════════════════════════
routerAdd(
  'POST',
  '/backend/v1/retomadas/descartar',
  (e) => {
    const info = e.requestInfo()
    const auth = info.auth
    if (!auth) return e.json(401, { error: 'não autenticado' })
    const body = info.body || {}
    const conversationId = body.conversation_id
    if (!conversationId) return e.json(400, { error: 'conversation_id obrigatório' })

    const conv = $app.findRecordById('conversations', conversationId)
    const marcar = !!body.marcar_sem_interesse

    // descarta drafts pending da conversa
    const found = $app.findRecordsByFilter(
      'retomada_drafts',
      'conversation = {:cid} && status = "pending"',
      '',
      10,
      0,
      { cid: conv.id },
    )
    for (const d of found) {
      d.set('status', marcar ? 'no_interest' : 'discarded')
      d.set('discarded_at', new Date().toISOString())
      $app.save(d)
    }

    // para a sequência
    let state = null
    try {
      const st = $app.findRecordsByFilter('retomada_state', 'conversation = {:cid}', '', 1, 0, {
        cid: conv.id,
      })
      if (st.length > 0) state = st[0]
    } catch (_) {}
    if (!state) {
      const col = $app.findCollectionByNameOrId('retomada_state')
      state = new Record(col)
      state.set('conversation', conv.id)
      state.set('account_id', conv.getString('account_id') || '')
    }
    state.set('stopped', true)
    state.set('stop_reason', marcar ? 'sem_interesse' : 'descartado')
    $app.save(state)

    // marca "sem interesse" no lead/contato do CRM (campos existentes)
    if (marcar) {
      try {
        const crm = $app.findRecordsByFilter('crm_contacts', 'jid = {:jid}', '-updated', 1, 0, {
          jid: conv.getString('remote_jid'),
        })
        if (crm.length > 0) {
          const c = crm[0]
          c.set('stage', 'sem_interesse')
          c.set('care_state', 'sem_interesse')
          $app.save(c)
        }
      } catch (_) {}
    }

    return e.json(200, { ok: true, sem_interesse: marcar })
  },
  $apis.requireAuth(),
)

// ═══════════════════════════════════════════════════════════════════════════
// POST /backend/v1/retomadas/registrar-envio — chamado pelo FRONTEND DEPOIS
// que a secretária clica "Enviar" no fluxo de WhatsApp JÁ EXISTENTE. Só grava
// o fato: draft status='sent', state.step+1, last_sent_at=agora (reinicia a
// cadência 2/2/2/7). NÃO envia nada — o envio já aconteceu (ou não) pelo fluxo
// humano de sempre.
// ═══════════════════════════envio═══════════════════════════════════════════
routerAdd(
  'POST',
  '/backend/v1/retomadas/registrar-envio',
  (e) => {
    const STEP_LABELS = ['1a', '2a', '3a', 'ultima']
    const SP_OFFSET_MS = -3 * 3600 * 1000
    const spDayKey = (ms) => Math.floor((ms + SP_OFFSET_MS) / 86400000)

    const info = e.requestInfo()
    const auth = info.auth
    if (!auth) return e.json(401, { error: 'não autenticado' })
    const body = info.body || {}
    const conversationId = body.conversation_id
    if (!conversationId) return e.json(400, { error: 'conversation_id obrigatório' })

    const conv = $app.findRecordById('conversations', conversationId)
    const nowMs = new Date().getTime()

    // marca o draft pending como sent
    const found = $app.findRecordsByFilter(
      'retomada_drafts',
      'conversation = {:cid} && status = "pending"',
      '',
      10,
      0,
      { cid: conv.id },
    )
    let stepSent = 0
    for (const d of found) {
      stepSent = Math.max(stepSent, d.getInt('step'))
      d.set('status', 'sent')
      d.set('sent_at', new Date(nowMs).toISOString())
      $app.save(d)
    }

    // avança o estado da sequência
    let state = null
    try {
      const st = $app.findRecordsByFilter('retomada_state', 'conversation = {:cid}', '', 1, 0, {
        cid: conv.id,
      })
      if (st.length > 0) state = st[0]
    } catch (_) {}
    if (!state) {
      const col = $app.findCollectionByNameOrId('retomada_state')
      state = new Record(col)
      state.set('conversation', conv.id)
      state.set('account_id', conv.getString('account_id') || '')
    }
    if (stepSent > 0) state.set('step', stepSent)
    else if (!state.get('step')) state.set('step', 1)
    state.set('last_sent_at', new Date(nowMs).toISOString())
    state.set('stopped', false)
    state.set('stop_reason', '')
    $app.save(state)

    const nextStep = (stepSent > 0 ? stepSent : state.getInt ? state.getInt('step') : 1) + 1
    const nextGap = nextStep === 4 ? 7 : 2
    const nextLabel =
      nextStep <= 4
        ? STEP_LABELS[nextStep - 1] + ' em ' + nextGap + ' dias'
        : 'sequência completa (sem próxima)'
    return e.json(200, {
      ok: true,
      step: stepSent,
      next_step: nextStep,
      next_label: nextLabel,
      sent_day_key: spDayKey(nowMs),
    })
  },
  $apis.requireAuth(),
)
