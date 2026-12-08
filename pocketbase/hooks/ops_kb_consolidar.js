// CONSOLIDAÇÃO DA MEMÓRIA CLÍNICA — GET (simula) / POST (aplica)
// GET  /backend/v1/ops/kb-consolidar?token=...            -> só mostra o plano
// POST /backend/v1/ops/kb-consolidar?token=...&confirm=1  -> aplica
//
// O que faz:
//   1. Agrupa as fichas por (titulo + resposta) normalizados.
//   2. Em cada grupo mantém UM registro (o mais antigo) e ARQUIVA os repetidos
//      — nunca apaga, então dá para reverter mudando o status de volta.
//   3. Aprova as fichas indicadas em APROVAR (as que foram revisadas).
// Retorna sempre o relatório do que fez/pareceria fazer.
routerAdd('POST', '/backend/v1/ops/kb-consolidar', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  var q = e.request.url.query()
  var aplicar = q.get('confirm') === '1'

  // Títulos já revisados e considerados corretos (aprovados manualmente).
  var APROVAR = [
    'Formas de Pagamento Aceitas',
    'Logística de Agenda · Expediente e Prazos por Cidade',
    'Pacotes de Consulta Criados pelo Dr. Caio',
    'Política de Retornos da Consulta',
    'Receitas Controladas · Encaminhamento ao PSF ou Médico Assistente',
  ]

  var out = {
    modo: aplicar ? 'APLICADO' : 'SIMULACAO',
    total_antes: 0,
    grupos: [],
    arquivadas: [],
    aprovadas: [],
    erros: [],
    total_depois_aprovadas: 0,
  }

  var recs = []
  try {
    recs = $app.findRecordsByFilter('knowledge_base', '', '+titulo', 500, 0)
  } catch (err) {
    return e.json(200, { error: String(err) })
  }
  out.total_antes = recs.length

  function norm(s) {
    return String(s || '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim()
  }

  // Agrupar mantendo o primeiro (mais antigo) de cada conteúdo
  var grupos = {}
  var ordem = []
  for (var i = 0; i < recs.length; i++) {
    var r = recs[i]
    var chave = norm(r.getString('titulo')) + '||' + norm(r.getString('resposta'))
    if (!grupos[chave]) {
      grupos[chave] = { manter: r, repetidas: [] }
      ordem.push(chave)
    } else {
      grupos[chave].repetidas.push(r)
    }
  }

  for (var g = 0; g < ordem.length; g++) {
    var grp = grupos[ordem[g]]
    var titulo = grp.manter.getString('titulo')
    out.grupos.push({
      titulo: titulo,
      status_original: grp.manter.getString('status'),
      repetidas: grp.repetidas.length,
    })

    // 1) Arquivar as repetidas
    for (var rep = 0; rep < grp.repetidas.length; rep++) {
      var rr = grp.repetidas[rep]
      out.arquivadas.push({ id: rr.id, titulo: rr.getString('titulo') })
      if (aplicar) {
        try {
          rr.set('status', 'arquivada')
          $app.saveNoValidate(rr)
        } catch (e1) {
          out.erros.push('arquivar ' + rr.id + ': ' + String(e1))
        }
      }
    }

    // 2) Aprovar o exemplar mantido, se estiver na lista revisada
    if (APROVAR.indexOf(titulo) >= 0 && grp.manter.getString('status') !== 'aprovada') {
      out.aprovadas.push({ id: grp.manter.id, titulo: titulo })
      if (aplicar) {
        try {
          grp.manter.set('status', 'aprovada')
          grp.manter.set('approved_at', new Date().toISOString().replace('T', ' '))
          $app.saveNoValidate(grp.manter)
        } catch (e2) {
          out.erros.push('aprovar ' + grp.manter.id + ': ' + String(e2))
        }
      }
    }
  }

  // Contagem final
  try {
    out.total_depois_aprovadas = $app.countRecords('knowledge_base', 'status = "aprovada"', {})
    out.total_depois_total = $app.countRecords('knowledge_base', '', {})
  } catch (_) {}

  $app.logger().info('ops_kb_consolidar', 'modo', out.modo, 'arquivadas', out.arquivadas.length)
  return e.json(200, out)
})
