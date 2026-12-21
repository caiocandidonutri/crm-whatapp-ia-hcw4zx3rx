//
// FALHA 4 — ETAPA DE CONTAGEM (somente leitura + log; NADA é arquivado aqui).
//
// Prepara a decisão do Dr. Caio calculando os três números do arquivamento
// com o MESMO padrão de leitura da rota ops_care_tasks_archive_prep
// (findRecordsByFilter com filtro string literal e limit — nunca leitura de
// coleção inteira nem raw query):
//
//   [care-tasks-archive-prep] duplicates_to_archive=<N>
//   [care-tasks-archive-prep] old_completed_to_archive=<N>
//   [care-tasks-archive-prep] open_tasks_after=<N>
//
// Definições:
//   - tarefa ABERTA: status fora do conjunto terminal
//     (concluida/cancelada/arquivada_baseline/resolvida_auto) — na prática
//     pendente/em_andamento;
//   - duplicatas: excedentes do grupo crm_contact_id + conversation_id +
//     care_category, mantendo a aberta MAIS RECENTE de cada grupo;
//   - concluídas antigas: status='concluida' com completed_at < 30 dias atrás;
//   - abertas após: total de abertas - duplicatas.
//
// Idempotente e inofensivo: em re-execuções (futuros deploys) apenas sai se o
// flag já existir em sync_state (única gravação permitida desta rodada).
//
migrate(
  (app) => {
    var FLAG_KEY = 'care_tasks_archive_prep_count_v1'

    // Idempotência: se a contagem desta rodada já foi registrada, não re-loga.
    try {
      var existing = app.findFirstRecordByFilter('sync_state', 'key = {:k}', { k: FLAG_KEY })
      if (existing) {
        console.log(
          '[care-tasks-archive-prep] already_counted — pulando re-log (flag em sync_state).',
        )
        return
      }
    } catch (_) {}

    var OPEN_EXCLUDED = {
      concluida: true,
      cancelada: true,
      arquivada_baseline: true,
      resolvida_auto: true,
    }
    var CUTOFF_MS = Date.now() - 30 * 24 * 3600 * 1000
    var cutoffIso = new Date(CUTOFF_MS).toISOString()

    var openTotal = 0
    var oldCompleted = 0
    var scanned = 0
    var groups = {} // "contact|conversation|category" -> { count, latestCreated }

    // Paginação por cursor de id (chave primária indexada) — nunca leitura de
    // coleção inteira. Filtro string literal, como na rota de preparação.
    var cursor = ''
    var safetyLoops = 0
    var iterErr = null
    while (safetyLoops < 5000) {
      safetyLoops++
      var filter = cursor ? 'id > "' + cursor + '"' : ''
      var batch = []
      try {
        batch = app.findRecordsByFilter('tasks', filter, 'id', 200, 0)
      } catch (pageErr) {
        iterErr = String(pageErr)
        break
      }
      if (!batch || batch.length === 0) break
      cursor = batch[batch.length - 1].id

      for (var i = 0; i < batch.length; i++) {
        var rec = batch[i]
        scanned++
        var status = rec.getString('status') || ''
        if (OPEN_EXCLUDED[status]) {
          if (status === 'concluida') {
            var comp = rec.getString('completed_at') || ''
            if (comp && new Date(comp).getTime() < CUTOFF_MS) oldCompleted++
          }
          continue
        }
        openTotal++
        var cat = rec.getString('care_category') || ''
        var contact = rec.getString('crm_contact_id') || ''
        if (!cat || cat === 'sem_categoria' || !contact) continue // sem grupo de cuidado definido
        var conv = rec.getString('conversation_id') || ''
        var gkey = contact + '|' + conv + '|' + cat
        var createdMs = new Date(rec.getString('created') || '').getTime() || 0
        if (!groups[gkey]) {
          groups[gkey] = { count: 1, latestCreated: createdMs }
        } else {
          groups[gkey].count++
          if (createdMs > groups[gkey].latestCreated) groups[gkey].latestCreated = createdMs
        }
      }
    }

    // Excedentes: para cada grupo, mantém 1 (a mais recente aberta) e conta o resto.
    var duplicates = 0
    for (var k in groups) duplicates += groups[k].count - 1

    var openAfter = openTotal - duplicates
    if (openAfter < 0) openAfter = 0

    console.log('[care-tasks-archive-prep] window=full')
    if (iterErr) console.log('[care-tasks-archive-prep] iteration_error=' + iterErr)
    console.log('[care-tasks-archive-prep] scanned=' + scanned)
    console.log('[care-tasks-archive-prep] duplicates_to_archive=' + duplicates)
    console.log('[care-tasks-archive-prep] old_completed_to_archive=' + oldCompleted)
    console.log('[care-tasks-archive-prep] open_tasks_after=' + openAfter)
    console.log(
      '[care-tasks-archive-prep] cutoff_old_completed=' + cutoffIso + ' open_total=' + openTotal,
    )

    // Flag único em sync_state (única gravação permitida nesta rodada) para
    // que futuros deploys não re-loguem a contagem.
    try {
      var col = app.findCollectionByNameOrId('sync_state')
      var flag = new Record(col)
      flag.set('key', FLAG_KEY)
      flag.set('last_status', 'done')
      flag.set('last_sync', new Date().toISOString())
      flag.set('last_error', '')
      flag.set('details', {
        duplicates_to_archive: duplicates,
        old_completed_to_archive: oldCompleted,
        open_tasks_after: openAfter,
        open_total: openTotal,
        scanned: scanned,
        window: 'full',
      })
      app.save(flag)
    } catch (flagErr) {
      console.log('[care-tasks-archive-prep] flag_write_failed=' + String(flagErr))
    }
  },
  (app) => {
    // Down: remove apenas a linha de flag criada por este migration (se existir).
    try {
      var flag = app.findFirstRecordByFilter('sync_state', 'key = {:k}', {
        k: 'care_tasks_archive_prep_count_v1',
      })
      if (flag) app.delete(flag)
    } catch (_) {}
  },
)
