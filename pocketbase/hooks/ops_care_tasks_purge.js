// EXPORTAÇÃO E EXCLUSÃO DAS TAREFAS JÁ ARQUIVADAS
// POST /backend/v1/ops/care-tasks/purge?token=...&mode=contar
// GET  /backend/v1/ops/care-tasks/purge?token=...&mode=exportar&page=N&perPage=500
// POST /backend/v1/ops/care-tasks/purge?token=...&mode=apagar&confirm=N&lote=500
//
// Histórico: a fábrica de tarefas (sync_care_tasks e o hook de reclassificação)
// criou 92.018 tarefas com status 'arquivada_baseline' — lixo que nunca saiu da
// tabela. Arquivar não reduz o volume: a linha continua lá ocupando espaço.
//
// Regras de segurança desta rota:
//  1. SÓ toca em status = 'arquivada_baseline'. Nenhum outro status é elegível,
//     em nenhuma hipótese (nem concluida, nem cancelada, nem pendente).
//  2. `mode=apagar` exige `confirm` igual à contagem exata do momento. Se o
//     número não bater, não apaga nada — protege contra apagar mais do que o
//     aprovado.
//  3. Apaga em lotes pequenos, com pausa, para não travar o banco de quem está
//     usando o CRM agora.
//  4. `mode=exportar` devolve os registros para a planilha de cópia de segurança.

routerAdd('GET', '/backend/v1/ops/care-tasks/purge', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var q = e.request.url.query()
  var page = parseInt(q.get('page') || '1', 10)
  if (isNaN(page) || page < 1) page = 1
  var perPage = parseInt(q.get('perPage') || '500', 10)
  if (isNaN(perPage) || perPage < 1) perPage = 500
  if (perPage > 1000) perPage = 1000

  var registros = []
  try {
    registros = $app.findRecordsByFilter(
      'tasks',
      "status = 'arquivada_baseline'",
      'created',
      perPage,
      (page - 1) * perPage,
    )
  } catch (err) {
    return e.json(500, { success: false, error: String(err) })
  }

  var total = 0
  try {
    var m = new DynamicModel({ cnt: 0 })
    $app
      .db()
      .newQuery("SELECT COUNT(*) as cnt FROM tasks WHERE status = 'arquivada_baseline'")
      .one(m)
    total = m.cnt || 0
  } catch (_) {}

  var linhas = []
  for (var i = 0; i < registros.length; i++) {
    var r = registros[i]
    linhas.push({
      id: r.id,
      created: r.getString('created'),
      updated: r.getString('updated'),
      status: r.getString('status'),
      title: r.getString('title'),
      description: (r.getString('description') || '').substring(0, 300),
      priority: r.getString('priority'),
      care_category: r.getString('care_category'),
      crm_contact_id: r.getString('crm_contact_id'),
      conversation_id: r.getString('conversation_id'),
      account_id: r.getString('account_id'),
      user_id: r.getString('user_id'),
      assigned_to: r.getString('assigned_to'),
      due_date: r.getString('due_date'),
      completed_at: r.getString('completed_at'),
    })
  }

  return e.json(200, {
    success: true,
    total_arquivadas: total,
    pagina: page,
    por_pagina: perPage,
    retornadas: linhas.length,
    acabou: linhas.length < perPage,
    registros: linhas,
  })
})

routerAdd('POST', '/backend/v1/ops/care-tasks/purge', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var q = e.request.url.query()
  var modo = q.get('mode') || 'contar'

  var contar = function () {
    var m = new DynamicModel({ cnt: 0 })
    $app
      .db()
      .newQuery("SELECT COUNT(*) as cnt FROM tasks WHERE status = 'arquivada_baseline'")
      .one(m)
    return m.cnt || 0
  }
  var contarStatus = function (st) {
    var m2 = new DynamicModel({ cnt: 0 })
    $app
      .db()
      .newQuery('SELECT COUNT(*) as cnt FROM tasks WHERE status = {:st}')
      .bind({ st: st })
      .one(m2)
    return m2.cnt || 0
  }

  var totalArquivadas = 0
  try {
    totalArquivadas = contar()
  } catch (errC) {
    return e.json(500, { success: false, error: 'contagem falhou: ' + String(errC) })
  }

  // ---------- CONTAR ----------
  if (modo === 'contar') {
    return e.json(200, {
      success: true,
      modo: 'CONTAGEM — nada alterado',
      arquivadas_baseline: totalArquivadas,
      pendentes: contarStatus('pendente'),
      em_andamento: contarStatus('em_andamento'),
      concluidas: contarStatus('concluida'),
      canceladas: contarStatus('cancelada'),
      total_tarefas: $app.countRecords('tasks'),
    })
  }

  // ---------- APAGAR ----------
  if (modo === 'apagar') {
    var confirmado = parseInt(q.get('confirm') || '0', 10)
    if (isNaN(confirmado) || confirmado <= 0) {
      return e.json(400, {
        success: false,
        error: 'informe confirm=<numero exato aprovado>',
        arquivadas_agora: totalArquivadas,
      })
    }
    // TRAVA: o número aprovado tem de ser exatamente o que existe agora.
    if (confirmado !== totalArquivadas) {
      return e.json(409, {
        success: false,
        error: 'o número aprovado não confere com o banco — nada foi apagado',
        aprovado: confirmado,
        arquivadas_agora: totalArquivadas,
      })
    }

    var loteMax = parseInt(q.get('lote') || '500', 10)
    if (isNaN(loteMax) || loteMax < 1) loteMax = 500
    if (loteMax > 2000) loteMax = 2000

    var apagadas = 0
    var erros = 0
    var voltas = 0

    while (voltas < 400) {
      voltas++
      var lote = []
      try {
        lote = $app.findRecordsByFilter(
          'tasks',
          "status = 'arquivada_baseline'",
          'created',
          loteMax,
          0,
        )
      } catch (errL) {
        return e.json(500, {
          success: false,
          error: 'leitura do lote falhou: ' + String(errL),
          apagadas_ate_agora: apagadas,
        })
      }
      if (!lote || lote.length === 0) break

      var apagadasNesteLote = 0
      for (var i = 0; i < lote.length; i++) {
        // Dupla checagem antes de apagar: o status tem de ser o arquivado.
        if (lote[i].getString('status') !== 'arquivada_baseline') continue
        try {
          $app.delete(lote[i])
          apagadas++
          apagadasNesteLote++
        } catch (_) {
          erros++
        }
      }
      if (apagadasNesteLote === 0) break
    }

    $app
      .logger()
      .info('care_tasks_purge', 'apagadas', apagadas, 'erros', erros, 'restantes', contar())

    return e.json(200, {
      success: true,
      modo: 'APAGADO',
      apagadas: apagadas,
      erros: erros,
      restantes_arquivadas: contar(),
      total_tarefas_agora: $app.countRecords('tasks'),
      pendentes_intactas: contarStatus('pendente'),
      concluidas_intactas: contarStatus('concluida'),
    })
  }

  return e.json(400, { success: false, error: 'mode inválido: use contar, exportar ou apagar' })
})
