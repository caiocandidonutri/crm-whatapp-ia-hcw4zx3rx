//
// FALHA 4 — APLICAÇÃO DO ARQUIVAMENTO (autorizado pelo Dr. Caio em 2026-12-21):
// "Pode arquivar. Use o critério da contagem (contato + conversa + categoria),
// só status 'arquivada', sem apagar nada, sem enviar mensagens e sem ligar
// automações. Não arquive tarefas pendentes ou atribuídas a alguém."
//
// Soft-archive: status -> 'arquivada_baseline' (mesmo valor já usado pelo
// baseline 2026-10-27 e pelo crm_sync_care_tasks). NENHUM delete, NENHUM
// registro removido, nenhum outro campo da tarefa é tocado.
//
// Critérios — EXATAMENTE os da contagem (migration 1740000219):
//   a) Duplicatas abertas: grupos de crm_contact_id + conversation_id +
//      care_category com mais de UMA tarefa aberta (pendente/em_andamento);
//      mantém a MAIS RECENTE (maior created), arquiva as demais (~6).
//      Os ids do PocketBase são aleatórios, então o grupo é montado GLOBAL
//      (varredura completa das abertas antes de arquivar) — nunca por lote.
//   b) Concluídas antigas: status='concluida' com completed_at < 30 dias
//      atrás (~111.427), processadas por lote independente.
//   NUNCA arquiva: pendentes (exceto excedente de duplicata), atribuídas a
//   alguém, canceladas, nem qualquer caso fora dos dois critérios.
//
// Idempotência: o que já está 'arquivada_baseline' sai dos critérios —
// rodar de novo é no-op.
//
// Retomada: a passagem 1 (abertas, ~centenas de registros) é refeita do
// início a cada execução — barata e auto-reparadora. A passagem 2 persiste
// o cursor de id em sync_state após cada lote; se a execução for interrompida
// por limite de tempo, o próximo deploy retoma exatamente de onde parou.
//
migrate(
  (app) => {
    var FLAG_KEY = 'care_tasks_archive_apply_v1'
    var OLD_COMPLETED_CUTOFF_MS = Date.now() - 30 * 24 * 3600 * 1000
    var CUTOFF_ISO = new Date(OLD_COMPLETED_CUTOFF_MS).toISOString()

    // ---------- Progresso em sync_state (retomada + totais executados) ----------
    var state = null
    try {
      state = app.findFirstRecordByFilter('sync_state', 'key = {:k}', { k: FLAG_KEY })
    } catch (_) {}

    if (!state) {
      var syncStateCol = app.findCollectionByNameOrId('sync_state')
      state = new Record(syncStateCol)
      state.set('key', FLAG_KEY)
      state.set('last_status', 'running')
      state.set('last_error', '')
      state.set('last_sync', new Date().toISOString())
      state.set('details', {
        status: 'running',
        cursor: '',
        archived_duplicates: 0,
        archived_old_completed: 0,
        scanned: 0,
        cutoff_old_completed: CUTOFF_ISO,
      })
      app.save(state)
    }

    var progress = {}
    try {
      var rawDetails = state.getString('details') || ''
      progress = rawDetails ? JSON.parse(rawDetails) : {}
    } catch (_) {
      progress = {}
    }
    if (!progress || typeof progress !== 'object') progress = {}

    if (progress.status === 'done') {
      console.log(
        '[care-tasks-archive-apply] already_done archived_duplicates=' +
          (progress.archived_duplicates || 0) +
          ' archived_old_completed=' +
          (progress.archived_old_completed || 0),
      )
      return
    }

    var archivedDuplicates = 0
    var archivedOld = progress.archived_old_completed || 0
    var scannedTotal = 0
    var dupPhaseHadError = false

    function persistProgress(status, cursor, errText) {
      state.set('last_status', status === 'done' ? 'done' : 'running')
      state.set('last_sync', new Date().toISOString())
      state.set('last_error', errText || '')
      state.set('details', {
        status: status,
        cursor: cursor,
        archived_duplicates: progress.archived_duplicates || 0,
        archived_old_completed: archivedOld,
        scanned: progress.scanned_old || 0,
        cutoff_old_completed: CUTOFF_ISO,
      })
      app.save(state)
    }

    // ========================================================================
    // Passagem 1 — duplicatas abertas (contato + conversa + categoria).
    // Varredura completa das ABERTAS (pendentes/em_andamento) por cursor de id,
    // montando o mapa GLOBAL antes de arquivar qualquer coisa. Barata: apenas
    // as abertas entram no filtro (centenas em ~135k).
    // ========================================================================
    var openGroups = {} // gkey -> { keeper: {id, created}, losers: [id] }
    var openScanned = 0
    var openCursor = ''
    var openErr = null
    var openLoops = 0
    while (openLoops < 20000) {
      openLoops++
      var filterOpen = openCursor
        ? 'id > "' + openCursor + '" && (status = "pendente" || status = "em_andamento")'
        : '(status = "pendente" || status = "em_andamento")'
      var openBatch = []
      try {
        openBatch = app.findRecordsByFilter('tasks', filterOpen, 'id', 200, 0)
      } catch (errPage) {
        openErr = String(errPage)
        break
      }
      if (!openBatch || openBatch.length === 0) break
      openCursor = openBatch[openBatch.length - 1].id

      for (var i = 0; i < openBatch.length; i++) {
        var rec = openBatch[i]
        openScanned++
        var cat = rec.getString('care_category') || ''
        var contact = rec.getString('crm_contact_id') || ''
        if (!cat || cat === 'sem_categoria' || !contact) continue // fora do critério da contagem
        var conv = rec.getString('conversation_id') || ''
        var gkey = contact + '|' + conv + '|' + cat
        var createdStr = rec.getString('created') || ''
        var assignedTo = rec.getString('assigned_to') || ''
        var entry = { id: rec.id, created: createdStr, assigned: assignedTo }
        var g = openGroups[gkey]
        if (!g) {
          openGroups[gkey] = { keeper: entry, losers: [] }
        } else {
          // Keeper = mais recente pela data de criação (empate → percorre id).
          if (
            createdStr > g.keeper.created ||
            (createdStr === g.keeper.created && rec.id > g.keeper.id)
          ) {
            g.losers.push(g.keeper)
            g.keeper = entry
          } else {
            g.losers.push(entry)
          }
        }
      }
    }

    if (openErr) {
      // Falha de leitura na passagem 1: NÃO archiva nada (critério incompleto
      // poderia arquivar a tarefa errada do grupo). Persiste estado e sai.
      persistProgress('running', progress.cursor || '', 'open_scan_failed: ' + openErr)
      console.log('[care-tasks-archive-apply] open_scan_failed=' + openErr)
      return
    }

    // Arquiva os excedentes (nunca a mais recente do grupo; nunca atribuídas).
    var dupGroups = 0
    for (var gk in openGroups) {
      var group = openGroups[gk]
      if (group.losers.length === 0) continue
      dupGroups++
      for (var l = 0; l < group.losers.length; l++) {
        var loser = group.losers[l]
        if (loser.assigned) continue // proteção extra: atribuída a alguém nunca é arquivada
        try {
          var dupRec = app.findRecordById('tasks', loser.id)
          if (
            dupRec.getString('status') !== 'pendente' &&
            dupRec.getString('status') !== 'em_andamento'
          ) {
            continue // já mudou de estado desde a varredura (ex.: sync a passou para concluida)
          }
          dupRec.set('status', 'arquivada_baseline')
          app.saveNoValidate(dupRec)
          archivedDuplicates++
        } catch (errDup) {
          dupPhaseHadError = true
          console.log(
            '[care-tasks-archive-apply] dup_save_failed id=' + loser.id + ' err=' + String(errDup),
          )
        }
      }
    }

    progress.archived_duplicates = (progress.archived_duplicates || 0) + archivedDuplicates
    persistProgress('running', progress.cursor || '', dupPhaseHadError ? 'dup_save_partial' : '')
    console.log(
      '[care-tasks-archive-apply] duplicates archived=' +
        archivedDuplicates +
        ' groups=' +
        dupGroups +
        ' open_scanned=' +
        openScanned,
    )

    // ========================================================================
    // Passagem 2 — concluídas antigas (status='concluida', completed_at <
    // 30 dias atrás). Lotes de 200, filtro literal, cursor de id persistido.
    // ========================================================================
    var resumeCursor = progress.cursor || ''
    var scannedOld = progress.scanned_old || 0
    var oldLoops = 0
    var oldErr = null
    while (oldLoops < 20000) {
      oldLoops++
      var filterOld = resumeCursor
        ? 'id > "' + resumeCursor + '" && status = "concluida" && completed_at < {:cutoff}'
        : 'status = "concluida" && completed_at < {:cutoff}'
      var oldBatch = []
      try {
        oldBatch = app.findRecordsByFilter('tasks', filterOld, 'id', 200, 0, { cutoff: CUTOFF_ISO })
      } catch (errPageOld) {
        oldErr = String(errPageOld)
        break
      }
      if (!oldBatch || oldBatch.length === 0) break
      resumeCursor = oldBatch[oldBatch.length - 1].id

      var archivedThisBatch = 0
      for (var o = 0; o < oldBatch.length; o++) {
        scannedOld++
        try {
          oldBatch[o].set('status', 'arquivada_baseline')
          app.saveNoValidate(oldBatch[o])
          archivedOld++
          archivedThisBatch++
        } catch (errSave) {
          console.log(
            '[care-tasks-archive-apply] old_save_failed id=' +
              oldBatch[o].id +
              ' err=' +
              String(errSave),
          )
        }
      }

      // Persiste o progresso a cada lote (retomada em caso de interrupção).
      progress.cursor = resumeCursor
      progress.scanned_old = scannedOld
      persistProgress('running', resumeCursor, '')

      if (archivedThisBatch > 0 && oldLoops % 20 === 0) {
        console.log(
          '[care-tasks-archive-apply] progress old archived=' +
            archivedOld +
            ' scanned=' +
            scannedOld +
            ' cursor=' +
            resumeCursor,
        )
      }
    }

    if (oldErr) {
      // Interrompida no meio: progresso (cursor + totais) já está em sync_state;
      // o próximo deploy retoma deste ponto. Mantém status 'running'.
      persistProgress('running', resumeCursor, 'old_scan_paused: ' + oldErr)
      console.log(
        '[care-tasks-archive-apply] paused old archived=' +
          archivedOld +
          ' cursor=' +
          resumeCursor +
          ' err=' +
          oldErr,
      )
      return
    }

    // ---------- Abertas restantes (contador do relatório) ----------
    var openTasksAfter = 0
    try {
      openTasksAfter =
        app.countRecords('tasks', '(status = "pendente" || status = "em_andamento")') || 0
    } catch (errCount) {
      console.log('[care-tasks-archive-apply] count_open_failed=' + String(errCount))
    }

    // ---------- Totais finais em sync_state + log para a stream hooks ----------
    progress.status = 'done'
    progress.cursor = ''
    progress.scanned_old = scannedOld
    persistProgress('done', '', '')
    console.log(
      '[care-tasks-archive-apply] archived_duplicates=' +
        progress.archived_duplicates +
        ' archived_old_completed=' +
        archivedOld +
        ' open_tasks_after=' +
        openTasksAfter +
        ' scanned=' +
        (openScanned + scannedOld),
    )
  },
  (app) => {
    // Down: remove apenas a linha de progresso criada por este migration
    // (os registros arquivados NÃO são revertidos — soft-archive permanente).
    try {
      var flag = app.findFirstRecordByFilter('sync_state', 'key = {:k}', {
        k: 'care_tasks_archive_apply_v1',
      })
      if (flag) app.delete(flag)
    } catch (_) {}
  },
)
