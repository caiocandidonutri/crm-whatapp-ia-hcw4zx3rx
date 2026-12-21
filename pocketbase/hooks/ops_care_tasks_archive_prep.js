// FALHA 4 — ETAPA 2: PREPARAÇÃO DO ARQUIVAMENTO DE TAREFAS DUPLICADAS/ANTIGAS
// SOMENTE PREPARAÇÃO: NADA é arquivado sem o parâmetro apply=true.
// Rota de diagnóstico/ops com X-CRM-Token (mesmo padrão das rotas /backend/v1/ops/*).
//
// 1. dry-run (default): retorna contadores do que SERIA arquivado:
//    - duplicatas: pares (crm_contact_id, care_category) com >1 tarefa aberta
//      → o registro MAIS RECENTE fica aberto, os demais são contados para arquivar
//    - concluídas antigas: status='concluida' (ou 'cancelada') com
//      completed_at (ou created) anteriores ao corte (default 30 dias)
// 2. apply=true: arquiva de verdade (soft-archive, status='arquivada_baseline',
//    nunca delete), em lotes com limite máximo por chamada.
//
// Critério de "tarefa aberta": status IN ('pendente','em_andamento').
//
routerAdd('POST', '/backend/v1/ops/care-tasks/archive-prep', (e) => {
  var token = e.request.header.get('X-CRM-Token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  var q = e.request.url.query()
  var apply = q.get('apply') === 'true'
  var daysParam = parseInt(q.get('days') || '30', 10)
  if (isNaN(daysParam) || daysParam < 1) daysParam = 30
  var batchMax = parseInt(q.get('limit') || '2000', 10)
  if (isNaN(batchMax) || batchMax < 1) batchMax = 2000
  if (batchMax > 10000) batchMax = 10000

  var nowIso = new Date().toISOString()
  var oldCutoff = new Date(Date.now() - daysParam * 24 * 3600 * 1000).toISOString()

  // ---------- 1. Contagem de duplicatas abertas (por contato+categoria) ----------
  var dupGroups = []
  var totalDupToArchive = 0
  try {
    var dupRows = $app
      .db()
      .newQuery(
        'SELECT crm_contact_id, care_category, COUNT(*) as total ' +
          "FROM tasks WHERE care_category != '' AND care_category != 'sem_categoria' " +
          "AND (status = 'pendente' || status = 'em_andamento') " +
          'GROUP BY crm_contact_id, care_category HAVING COUNT(*) > 1',
      )
      .all()
    for (var d = 0; d < dupRows.length; d++) {
      var total = dupRows[d].total || 0
      totalDupToArchive += total - 1
      dupGroups.push({
        crm_contact_id: dupRows[d].crm_contact_id,
        care_category: dupRows[d].care_category,
        abertas: total,
        serao_arquivadas: total - 1,
      })
    }
  } catch (dupErr) {
    return e.json(500, { success: false, error: 'dup_count_failed: ' + String(dupErr) })
  }

  // ---------- 2. Contagem de concluídas/canceladas antigas (> N dias) ----------
  var totalOldDone = 0
  try {
    var oldRow = new DynamicModel({ cnt: 0 })
    $app
      .db()
      .newQuery(
        "SELECT COUNT(*) as cnt FROM tasks WHERE (status = 'concluida' || status = 'cancelada') " +
          'AND COALESCE(completed_at, created) < {:cutoff}',
      )
      .bind({ cutoff: oldCutoff })
      .one(oldRow)
    totalOldDone = oldRow.cnt || 0
  } catch (oldErr) {
    return e.json(500, { success: false, error: 'old_done_count_failed: ' + String(oldErr) })
  }

  // ---------- 3. Resumo atual da coleção (para o relatório) ----------
  var summary = { total: 0, pendente: 0, em_andamento: 0, concluida: 0, arquivada_baseline: 0 }
  try {
    var sumRows = $app
      .db()
      .newQuery('SELECT status, COUNT(*) as cnt FROM tasks GROUP BY status')
      .all()
    for (var s = 0; s < sumRows.length; s++) {
      var st = sumRows[s].status || ''
      var cnt = sumRows[s].cnt || 0
      summary.total += cnt
      if (st === 'pendente') summary.pendente = cnt
      else if (st === 'em_andamento') summary.em_andamento = cnt
      else if (st === 'concluida') summary.concluida = cnt
      else if (st === 'arquivada_baseline') summary.arquivada_baseline = cnt
    }
  } catch (_) {}

  if (!apply) {
    return e.json(200, {
      success: true,
      mode: 'dry-run',
      nada_foi_modificado: true,
      dias_corte_concluidas: daysParam,
      duplicatas: {
        grupos: dupGroups.length,
        serao_arquivadas: totalDupToArchive,
        detalhe: dupGroups.slice(0, 30),
      },
      concluidas_antigas: { corte_iso: oldCutoff, serao_arquivadas: totalOldDone },
      total_sera_arquivado: totalDupToArchive + totalOldDone,
      resumo_atual: summary,
      proximo_passo:
        'Adicione ?apply=true&days=30&limit=2000 para executar o soft-archive em lotes.',
    })
  }

  // ---------- 4. APLICAÇÃO (soft-archive, em lotes) ----------
  var archivedDups = 0
  var archivedOld = 0
  var errors = 0

  // 4a. Duplicatas: mantém a MAIS RECENTE de cada grupo, arquiva as demais.
  //     O mesmo filtro do dry-run é reexecutado a cada iteração (self-healing:
  //     se um grupo fica com 1 aberta, sai da consulta) com limite de segurança.
  var dupBatches = 0
  while (archivedDups < batchMax && dupBatches < 50) {
    dupBatches++
    var batch = []
    try {
      batch = $app.findRecordsByFilter(
        'tasks',
        "care_category != '' && care_category != 'sem_categoria' && (status = 'pendente' || status = 'em_andamento')",
        '-created',
        200,
        0,
      )
    } catch (_) {}
    if (!batch || batch.length === 0) break

    // Agrupa o lote por contato+categoria
    var groups = {}
    for (var b = 0; b < batch.length; b++) {
      var key = batch[b].getString('crm_contact_id') + '|' + batch[b].getString('care_category')
      if (!groups[key]) groups[key] = []
      groups[key].push(batch[b])
    }

    var archivedThisBatch = 0
    for (var gk in groups) {
      var arr = groups[gk]
      if (arr.length < 2) continue
      // O lote veio ordenado por '-created': índice 0 é o mais recente → fica aberto
      for (var r = 1; r < arr.length; r++) {
        try {
          arr[r].set('status', 'arquivada_baseline')
          arr[r].set('completed_at', nowIso)
          $app.saveNoValidate(arr[r])
          archivedDups++
          archivedThisBatch++
        } catch (_) {
          errors++
        }
        if (archivedDups >= batchMax) break
      }
      if (archivedDups >= batchMax) break
    }
    if (archivedThisBatch === 0) break // grupos restantes têm ≤1 aberta → concluído
  }

  // 4b. Concluídas/canceladas antigas (> N dias), em lotes pequenos.
  var oldBatches = 0
  while (archivedOld < batchMax && oldBatches < 100) {
    oldBatches++
    var oldBatch = []
    try {
      oldBatch = $app.findRecordsByFilter(
        'tasks',
        "(status = 'concluida' || status = 'cancelada') && (completed_at < {:cutoff} || (completed_at = '' && created < {:cutoff}))",
        '-created',
        100,
        0,
        { cutoff: oldCutoff },
      )
    } catch (_) {}
    if (!oldBatch || oldBatch.length === 0) break
    var archivedOldBatch = 0
    for (var o = 0; o < oldBatch.length; o++) {
      try {
        oldBatch[o].set('status', 'arquivada_baseline')
        $app.saveNoValidate(oldBatch[o])
        archivedOld++
        archivedOldBatch++
      } catch (_) {
        errors++
      }
      if (archivedOld >= batchMax) break
    }
    if (archivedOldBatch === 0) break
  }

  $app
    .logger()
    .info(
      'care_tasks_archive_prep',
      'mode',
      'apply',
      'archived_duplicates',
      archivedDups,
      'archived_old_done',
      archivedOld,
      'errors',
      errors,
    )

  return e.json(200, {
    success: true,
    mode: 'apply',
    archived_duplicates: archivedDups,
    archived_old_done: archivedOld,
    errors: errors,
    batch_max: batchMax,
    dias_corte: daysParam,
    next:
      archivedDups + archivedOld >= batchMax
        ? 'Limite do lote atingido — chame novamente com apply=true para continuar.'
        : 'Concluído: nenhuma duplicata aberta ou concluída antiga restante no corte.',
  })
})
