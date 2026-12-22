/// <reference path="../pb_data/types.d.ts" />
// ═══════════════════════════════════════════════════════════════════════════
// RETOMADAS — fila de rascunhos (modo sugestão). NADA é enviado automaticamente.
// A geração usa o MESMO mecanismo da sugestão de resposta existente:
// $ai.agent('fabiana-ia') + message_templates is_fabiana_voice + knowledge_base
// status='aprovada'. A secretária revisa e clica enviar (envio pelo fluxo de
// WhatsApp que já existe — whatsapp_service.enviarTexto no frontend).
// ═══════════════════════════════════════════════════════════════════════════

// Cadência ditada pelo Dr. Caio: dias após a mensagem anterior
const RETOMADA_GAP_DAYS = [2, 2, 2, 7]
const STEP_LABELS = ['1a', '2a', '3a', 'ultima']
const STEP_LABELS_LONGOS = {
  '1a': '1ª retomada',
  '2a': '2ª retomada',
  '3a': '3ª retomada',
  ultima: 'Última retomada',
}

// Fuso da clínica (America/Sao_Paulo) — offset fixo, sem horário de verão
const SP_OFFSET_MS = -3 * 3600 * 1000

function spDayKey(ms) {
  return Math.floor((ms + SP_OFFSET_MS) / 86400000)
}
function spHour(ms) {
  const h = new Date(ms + SP_OFFSET_MS).getUTCHours()
  return h
}

function isNightShield(ms) {
  const h = spHour(ms)
  return h >= 21 || h < 7
}

// ─── util: memória da clínica (knowledge_base aprovada) ───────────────────────
function loadKnowledgeBase() {
  const lines = []
  try {
    const kb = $app.findRecordsByFilter('knowledge_base', 'status = "aprovada"', '-updated', 25, 0)
    for (const rec of kb) {
      const t = rec.getString('titulo')
      const r = rec.getString('resposta')
      if (t && r) lines.push('• ' + t + ': ' + r)
    }
  } catch (_) {}
  return lines
}

// ─── util: voz da Fabiana (message_templates is_fabiana_voice) ────────────────
function loadFabianaVoice() {
  const lines = []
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
      if (c) lines.push(c)
    }
  } catch (_) {}
  return lines
}

// ─── util: últimas N mensagens de uma conversa ────────────────────────────────
function loadRecentMessages(instanceName, remoteJid, n) {
  const parts = []
  try {
    const msgs = $app.findRecordsByFilter(
      'whatsapp_messages',
      'instance_name = {:inst} && remote_jid = {:jid}',
      '-timestamp',
      n,
      0,
      { inst: instanceName, jid: remoteJid },
    )
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i]
      const who = m.getBool('from_me') ? 'Fabiana/clinica' : 'contato'
      const c = m.getString('content') || '(midia)'
      parts.push(who + ': ' + c.substring(0, 300))
    }
  } catch (_) {}
  return parts
}

// ─── geração do rascunho (mesmo mecanismo da sugestão de resposta) ───────────
function generateRetomadaDraft(conv, step, nextStepNum) {
  const kbLines = loadKnowledgeBase()
  const voiceLines = loadFabianaVoice()

  const sys =
    'Você é a Fabiana, secretária da clínica de nutrição do Dr. Caio Cândido.\n' +
    'Tarefa: escrever uma mensagem de RETOMADA para um contato que parou de responder.\n' +
    'É a retomada nº ' +
    nextStepNum +
    ' de no máximo 4 (a 4ª é a última tentativa, gentil, sem pressão).\n' +
    'Regras OBRIGATÓRIAS (do Dr. Caio):\n' +
    '- Curta (1 a 2 frases), carinhosa, leve, SEM cobrar resposta, sem guilt.\n' +
    '- Uma ideia por mensagem. Nada de lista de benefícios.\n' +
    '- SEM cobrar, SEM prometer prazo, SEM prometer quilos, SEM desconto.\n' +
    '- Use APENAS dados da Memória da Clínica abaixo — nunca invente preço, prazo ou promessa.\n' +
    '- Jeito da Fabiana humana — exemplos de frases dela:\n' +
    (voiceLines.length ? voiceLines.join('\n') : '(sem exemplos salvos)') +
    '\n' +
    (kbLines.length ? '\nMemória da Clínica (única fonte de fatos):\n' + kbLines.join('\n') : '') +
    '\nResponda APENAS com o texto da mensagem, sem aspas, sem explicação.'

  const hist = loadRecentMessages(conv.instance_name, conv.remote_jid, 8)
  const user =
    'Contexto da conversa (mais recente por último):\n' +
    (hist.length ? hist.join('\n') : '(sem mensagens)') +
    '\n\nNome do contato: ' +
    (conv.contact_name || 'cliente') +
    '\nEscreva a retomada nº ' +
    nextStepNum +
    '.'

  const reply = $ai.agent('fabiana-ia').chat(user, { system: sys })
  const text = String(reply || '').trim()
  if (!text) throw new Error('resposta vazia da IA')
  return text.substring(0, 900)
}

// ─── elegibilidade de uma conversa ────────────────────────────────────────────
// Retorna { eligible, step, reason } — ou null se a conversa não pode entrar.
function evalRetomada(conv, nowMs) {
  if (conv.getBool('is_group') || conv.getString('type') === 'group')
    return { eligible: false, reason: 'grupo' }
  if (conv.getBool('archived')) return { eligible: false, reason: 'arquivada' }
  if (conv.getBool('ai_enabled')) return { eligible: false, reason: 'ai_enabled' }

  // "sem interesse" no CRM tira da fila na hora
  try {
    const crm = $app.findRecordsByFilter(
      'crm_contacts',
      'jid = {:jid} && (stage ~ "sem interesse" || stage ~ "sem_interesse" || care_state ~ "sem_interesse")',
      '',
      1,
      0,
      { jid: conv.getString('remote_jid') },
    )
    if (crm.length > 0) return { eligible: false, reason: 'sem_interesse' }
  } catch (_) {}

  // Última mensagem da conversa precisa ser NOSSA (from_me) e sem resposta depois
  const msgs = $app.findRecordsByFilter(
    'whatsapp_messages',
    'instance_name = {:inst} && remote_jid = {:jid}',
    '-timestamp',
    2,
    0,
    { inst: conv.instance_name, jid: conv.remote_jid },
  )
  if (msgs.length === 0) return { eligible: false, reason: 'sem mensagens' }
  const last = msgs[0]
  if (!last.getBool('from_me')) return { eligible: false, reason: 'contato respondeu' }
  const lastTs = last.getInt('timestamp') * 1000

  // ─── estado da sequência ────────────────────────────────────────────────────
  let state = null
  try {
    const found = $app.findRecordsByFilter('retomada_state', 'conversation = {:cid}', '', 1, 0, {
      cid: conv.id,
    })
    if (found.length > 0) state = found[0]
  } catch (_) {}

  let step = 1
  let lastSentAt = 0
  let stopped = false
  if (state) {
    step = state.getInt('step') || 1
    lastSentAt = state.getDateTime('last_sent_at') ? state.getDateTime('last_sent_at').time() : 0
    stopped = state.getBool('stopped')
  }
  if (stopped) return { eligible: false, reason: state.getString('stop_reason') || 'parada' }

  if (step > 4) return { eligible: false, reason: 'sequência completa' }

  // ─── cadência: gap em dias desde a última mensagem enviada (ou da 1ª) ──────
  // A 1ª retomada conta a partir da NOSSA última mensagem; as seguintes, da
  // retomada anterior (sempre 2/2/2/7 dias).
  const reference = state && lastSentAt ? lastSentAt : lastTs
  const gapDays = RETOMADA_GAP_DAYS[step - 1] !== undefined ? RETOMADA_GAP_DAYS[step - 1] : 7
  const dueMs = reference + gapDays * 86400000
  if (nowMs < dueMs) {
    return { eligible: false, reason: 'aguardando cadência', due_at: dueMs, step }
  }

  // ─── nunca duas mensagens para a mesma pessoa no mesmo dia ──────────────────
  if (state && lastSentAt && spDayKey(lastSentAt) === spDayKey(nowMs)) {
    return { eligible: false, reason: 'já enviou hoje', step }
  }

  return { eligible: true, step, lastTs }
}

// ═══════════════════════════════════════════════════════════════════════════
// GET /backend/v1/retomadas — lista conversas elegíveis agora (sem gerar nada)
// ═══════════════════════════════════════════════════════════════════════════
routerAdd(
  'GET',
  '/backend/v1/retomadas',
  (e) => {
    const info = e.requestInfo()
    const auth = info.auth
    if (!auth) return e.json(401, { error: 'não autenticado' })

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
      const res = evalRetomada(conv, nowMs)
      if (res.eligible) {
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
          step: res.step || null,
          step_label: STEP_LABELS_LONGOS[STEP_LABELS[(res.step || 1) - 1]],
          has_pending_draft: !!draft,
          draft_text: draft ? draft.getString('draft_text') : null,
          draft_id: draft ? draft.id : null,
          last_message_at: new Date(res.lastTs || 0).toISOString(),
        })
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

    // Log de contagem em sync_state (para o relatório, somente leitura)
    try {
      let existing = []
      try {
        existing = $app.findRecordsByFilter(
          'sync_state',
          'key = "retomadas_count_log"',
          '-created',
          1,
          0,
        )
      } catch (_) {}
      const payload = JSON.stringify({
        at: new Date().toISOString(),
        scanned,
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
      scanned,
      elegiveis_hoje: totalElegiveis,
      pending_drafts: pendingDrafts,
      conversas: out,
    })
  },
  $apis.requireAuth(),
)

// ═════════════════════════════════════════Record helpers════════════════════════════════════════
function findAccountForUser(userId) {
  try {
    const mem = $app.findRecordsByFilter('account_members', 'user_id = {:uid}', '', 1, 0, {
      uid: userId,
    })
    if (mem.length > 0) return mem[0].getString('account_id') || ''
  } catch (_) {}
  return ''
}

// ═══════════════════════════════════════════════════════════════════════════
// POST /backend/v1/retomadas/gerar — gera o rascunho da próxima retomada
// de UMA conversa (modo sugestão: cria/refresh um retomada_drafts pending).
// Não envia nada. Não roda no Night Shield (21h-07h SP).
// ═══════════════════════════════════════Exemplo════════════════════════════════════════
routerAdd(
  'POST',
  '/backend/v1/retomadas/gerar',
  (e) => {
    const info = e.requestInfo()
    const auth = info.auth
    if (!auth) return e.json(401, { error: 'não autenticado' })
    const body = info.body || {}
    const conversationId = body.conversation_id
    if (!conversationId) return e.json(400, { error: 'conversation_id obrigatório' })

    const conv = $app.findRecordById('conversations', conversationId)
    const nowMs = new Date().getTime()

    // Expediente clínico 07h-20h SP; Night Shield 21h-07h — fora disso não gera
    if (isNightShield(nowMs) || spHour(nowMs) < 7 || spHour(nowMs) >= 20) {
      return e.json(423, { error: 'fora do expediente da clínica (07h-20h, horário de Brasília)' })
    }

    const res = evalRetomada(conv, nowMs)
    if (!res.eligible) {
      return e.json(409, { error: 'conversa não elegível', reason: res.reason || null })
    }

    const nextStep = res.step
    let draftText = ''
    try {
      draftText = generateRetomadaDraft(conv, nextStep, nextStep)
    } catch (err) {
      return e.json(502, { error: 'falha ao gerar rascunho: ' + err.message })
    }

    // ─── grava em retomada_drafts (um pending por conversa) ────────────────────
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

    const accountId = conv.getString('account_id') || findAccountForUser(auth.id)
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

    // ─── atualiza retomada_state (sem last_sent_at — só quando enviar) ─────────
    let state = null
    try {
      const found = $app.findRecordsByFilter('retomada_state', 'conversation = {:cid}', '', 1, 0, {
        cid: conv.id,
      })
      if (found.length > 0) state = found[0]
    } catch (_) {}
    if (!state) {
      const col = $app.findCollectionByNameOrId('retomada_state')
      state = new Record(col)
      state.set('conversation', conv.id)
      state.set('account_id', accountId)
    }
    state.set('step', nextStep)
    state.set('last_eligible_at', new Date(nowMs).toISOString())
    state.set('stopped', false)
    state.set('stop_reason', '')
    $app.save(state)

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
// conversa. body: { conversation_id, marcar_sem_interesse?: bool }
// Se marcar_sem_interesse: grava stop_reason e marca o lead no CRM.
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
      state.set('account_id', conv.getString('account_id') || findAccountForUser(auth.id))
    }
    state.set('stopped', true)
    state.set('stop_reason', marcar ? 'sem_interesse' : 'descartado')
    $app.save(state)

    // marca "sem interesse" no lead/contato do CRM (campo stage existente)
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
