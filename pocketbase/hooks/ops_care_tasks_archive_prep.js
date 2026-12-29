// CONTAGEM E ARQUIVAMENTO DE TAREFAS — POST /backend/v1/ops/care-tasks/archive-prep
//
// Sem `apply=true` é SÓ CONTAGEM: nada é alterado, nenhum registro é tocado.
// Com `apply=true` arquiva de verdade, mas em lotes e só o que a contagem mostrou.
//
// Critério (o mesmo na contagem e na aplicação, para o número aprovado valer):
//
//  · "ABERTA" = status 'pendente' ou 'em_andamento'.
//    A versão anterior considerava aberta qualquer coisa diferente de concluída
//    e cancelada — e isso incluía 'arquivada_baseline'. Era esse detalhe que
//    fazia a rotina de cuidado recriar a mesma tarefa a cada 30 minutos.
//
//  · DUPLICATA = mesma (contato, conversa, categoria) com mais de uma tarefa
//    aberta. Fica aberta a MAIS RECENTE; as demais são arquivadas.
//    Tarefa atribuída a alguém (assigned_to preenchido) NUNCA é arquivada —
//    é trabalho que alguém assumiu.
//
//  · CONCLUÍDA ANTIGA = status 'concluida' com completed_at anterior ao corte
//    (padrão 30 dias). 'cancelada' não entra.
//
//  · Nunca apaga: arquivar é trocar o status para 'arquivada_baseline'.
//
// A rotina anterior devolvia erro 500 nesta contagem ("Invalid variable type:
// must be a pointer") porque usava .all() sem uma lista de DynamicModel.
// Corrigido aqui.
routerAdd('POST', '/backend/v1/ops/care-tasks/archive-prep', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  var q = e.request.url.query()
  var apply = q.get('apply') === 'true'
  var daysParam = parseInt(q.get('days') || '30', 10)
  if (isNaN(daysParam) || daysParam < 1) daysParam = 30
  var batchMax = parseInt(q.get('limit') || '3000', 10)
  if (isNaN(batchMax) || batchMax < 1) batchMax = 3000
  if (batchMax > 10000) batchMax = 10000

  var oldCutoff = new Date(Date.now() - daysParam * 24 * 3600 * 1000).toISOString()

  // ---------- 1. Retrato atual da coleção ----------
  var porStatus = {}
  var totalTarefas = 0
  try {
    var linhas = arrayOf(new DynamicModel({ status: '', cnt: 0 }))
    $app.db().newQuery('SELECT status, COUNT(*) as cnt FROM tasks GROUP BY status').all(linhas)
    for (var i = 0; i < linhas.length; i++) {
      var chave = linhas[i].status || '(vazio)'
      porStatus[chave] = linhas[i].cnt || 0
      totalTarefas += linhas[i].cnt || 0
    }
  } catch (err) {
    return e.json(500, { success: false, error: 'resumo_falhou: ' + String(err) })
  }

  // ---------- 2. Duplicatas abertas — cálculo exato ----------
  // Página as tarefas abertas com categoria válida e agrupa em memória, para que
  // o número bata exatamente com o que a aplicação vai arquivar (incluindo a
  // regra de não mexer em tarefa atribuída).
  var CAP_LEITURA = 50000
  var abertasValidas = []
  var truncado = false
  try {
    var page = 1
    while (true) {
      var lote = $app.findRecordsByFilter(
        'tasks',
        "care_category != '' && care_category != 'sem_categoria' && (status = 'pendente' || status = 'em_andamento')",
        '-created',
        500,
        (page - 1) * 500,
      )
      if (!lote || lote.length === 0) break
      for (var j = 0; j < lote.length; j++) {
        abertasValidas.push(lote[j])
      }
      if (abertasValidas.length >= CAP_LEITURA) {
        truncado = true
        break
      }
      if (lote.length < 500) break
      page++
    }
  } catch (err2) {
    return e.json(500, { success: false, error: 'leitura_abertas_falhou: ' + String(err2) })
  }

  var grupos = {}
  var atribuidasProtegidas = 0
  for (var k = 0; k < abertasValidas.length; k++) {
    var t = abertasValidas[k]
    var chaveG =
      t.getString('crm_contact_id') +
      '|' +
      (t.getString('conversation_id') || '') +
      '|' +
      t.getString('care_category')
    if (!grupos[chaveG]) grupos[chaveG] = []
    grupos[chaveG].push(t)
  }

  var gruposDuplicados = 0
  var aArquivarDuplicatas = 0
  var detalheGrupos = []
  for (var g in grupos) {
    var lista = grupos[g]
    if (lista.length < 2) continue
    gruposDuplicados++
    // lista já vem ordenada por -created: índice 0 é a mais recente e fica aberta
    var arquivaveisAqui = 0
    for (var m = 1; m < lista.length; m++) {
      if (lista[m].getString('assigned_to')) {
        atribuidasProtegidas++
        continue
      }
      arquivaveisAqui++
    }
    aArquivarDuplicatas += arquivaveisAqui
    if (detalheGrupos.length < 20 && arquivaveisAqui > 0) {
      var exemplo = lista[0]
      detalheGrupos.push({
        contato: exemplo.getString('crm_contact_id'),
        categoria: exemplo.getString('care_category'),
        abertas: lista.length,
        serao_arquivadas: arquivaveisAqui,
        titulo: (exemplo.getString('title') || exemplo.getString('description') || '').substring(
          0,
          70,
        ),
        criada_mais_recente: exemplo.getString('created'),
      })
    }
  }

  // ---------- 3. Concluídas antigas ----------
  var concluidasAntigas = 0
  try {
    var mCnt = new DynamicModel({ cnt: 0 })
    $app
      .db()
      .newQuery(
        "SELECT COUNT(*) as cnt FROM tasks WHERE status = 'concluida' AND completed_at != '' AND completed_at < {:cutoff}",
      )
      .bind({ cutoff: oldCutoff })
      .one(mCnt)
    concluidasAntigas = mCnt.cnt || 0
  } catch (err3) {
    return e.json(500, { success: false, error: 'concluidas_falhou: ' + String(err3) })
  }

  var totalArquivar = aArquivarDuplicatas + concluidasAntigas

  // ---------- 4. CATEGORIAS MAIS AFETADAS ----------
  var porCategoria = {}
  for (var g2 in grupos) {
    var l2 = grupos[g2]
    if (l2.length < 2) continue
    var cat = l2[0].getString('care_category')
    porCategoria[cat] = (porCategoria[cat] || 0) + (l2.length - 1)
  }
  var topCategorias = []
  for (var c in porCategoria) {
    topCategorias.push({ categoria: c, a_arquivar: porCategoria[c] })
  }
  topCategorias.sort(function (a, b) {
    return b.a_arquivar - a.a_arquivar
  })

  if (!apply) {
    return e.json(200, {
      success: true,
      modo: 'CONTAGEM — nada foi alterado',
      nada_foi_modificado: true,
      dias_corte_concluidas: daysParam,
      corte_iso: oldCutoff,
      colecao: { total: totalTarefas, por_status: porStatus },
      duplicatas: {
        tarefas_abertas_com_categoria: abertasValidas.length,
        leitura_truncada: truncado,
        grupos_com_duplicata: gruposDuplicados,
        serao_arquivadas: aArquivarDuplicatas,
        atribuidas_protegidas: atribuidasProtegidas,
        top_categorias: topCategorias.slice(0, 6),
        exemplos: detalheGrupos,
      },
      concluidas_antigas: { serao_arquivadas: concluidasAntigas },
      total_sera_arquivado: totalArquivar,
      permanece_intacto: totalTarefas - totalArquivar,
    })
  }

  // ---------- 5. APLICAÇÃO (só depois da aprovação do número) ----------
  var arquivadasDup = 0
  var arquivadasAntigas = 0
  var erros = 0

  for (var g3 in grupos) {
    if (arquivadasDup >= batchMax) break
    var l3 = grupos[g3]
    if (l3.length < 2) continue
    for (var n = 1; n < l3.length; n++) {
      if (arquivadasDup >= batchMax) break
      if (l3[n].getString('assigned_to')) continue
      try {
        l3[n].set('status', 'arquivada_baseline')
        $app.saveNoValidate(l3[n])
        arquivadasDup++
      } catch (_) {
        erros++
      }
    }
  }

  if (arquivadasDup < batchMax) {
    var restante = batchMax - arquivadasDup
    var pag = 1
    while (arquivadasAntigas < restante) {
      var loteAntigo = []
      try {
        loteAntigo = $app.findRecordsByFilter(
          'tasks',
          "status = 'concluida' && completed_at != '' && completed_at < {:cutoff}",
          '-created',
          100,
          0,
          { cutoff: oldCutoff },
        )
      } catch (_) {}
      if (!loteAntigo || loteAntigo.length === 0) break
      var nesteLote = 0
      for (var o = 0; o < loteAntigo.length; o++) {
        if (arquivadasAntigas >= restante) break
        try {
          loteAntigo[o].set('status', 'arquivada_baseline')
          $app.saveNoValidate(loteAntigo[o])
          arquivadasAntigas++
          nesteLote++
        } catch (_) {
          erros++
        }
      }
      if (nesteLote === 0) break
      pag++
    }
  }

  $app
    .logger()
    .info('care_tasks_archive', 'dup', arquivadasDup, 'antigas', arquivadasAntigas, 'erros', erros)

  return e.json(200, {
    success: true,
    modo: 'APLICADO',
    arquivadas_duplicatas: arquivadasDup,
    arquivadas_concluidas_antigas: arquivadasAntigas,
    erros: erros,
    limite_do_lote: batchMax,
    continuar: arquivadasDup + arquivadasAntigas >= batchMax,
  })
})
