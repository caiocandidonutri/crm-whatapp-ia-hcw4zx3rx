/// <reference path="../pb_data/types.d.ts" />
// TEMPORÁRIO — apagar antes do commit. Roda o MESMO scan de elegibilidade do
// GET /backend/v1/retomadas (só leitura) e grava a contagem em sync_state key
// 'retomadas_count_log'. NÃO envia nada, NÃO cria rascunho.
cronAdd('retomadas_count_tmp', '* * * * *', () => {
  const RETOMADA_GAP_DAYS = [2, 2, 2, 7]
  const SP_OFFSET_MS = -3 * 3600 * 1000
  const spDayKey = (ms) => Math.floor((ms + SP_OFFSET_MS) / 86400000)

  const nowMs = new Date().getTime()
  let scanned = 0
  let elegiveis = 0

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
      if (conv.getBool('ai_enabled')) continue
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
      const msgs = $app.findRecordsByFilter(
        'whatsapp_messages',
        'instance_name = {:inst} && remote_jid = {:jid}',
        '-timestamp',
        1,
        0,
        { inst: conv.getString('instance_name'), jid: conv.getString('remote_jid') },
      )
      if (msgs.length === 0) continue
      if (!msgs[0].getBool('from_me')) continue
      const lastTs = msgs[0].getInt('timestamp') * 1000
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
      const reference = state && lastSentAt ? lastSentAt : lastTs
      const gapDays = RETOMADA_GAP_DAYS[step - 1] !== undefined ? RETOMADA_GAP_DAYS[step - 1] : 7
      if (nowMs < reference + gapDays * 86400000) continue
      if (state && lastSentAt && spDayKey(lastSentAt) === spDayKey(nowMs)) continue
      elegiveis++
    } catch (_) {
      continue
    }
  }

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

  const payload = JSON.stringify({
    at: new Date().toISOString(),
    by: 'cron_temp',
    scanned: scanned,
    elegiveis_hoje: elegiveis,
    pending_drafts: pendingDrafts,
  })
  let existing = []
  try {
    existing = $app.findRecordsByFilter('sync_state', 'key = "retomadas_count_log"', '', 1, 0)
  } catch (_) {}
  try {
    if (existing.length > 0) {
      existing[0].set('details', payload)
      $app.save(existing[0])
    } else {
      const col = $app.findCollectionByNameOrId('sync_state')
      const rec = new Record(col)
      rec.set('key', 'retomadas_count_log')
      rec.set('details', payload)
      $app.save(rec)
    }
  } catch (err) {
    console.warn('retomadas_count_tmp: ' + err.message)
  }
})
