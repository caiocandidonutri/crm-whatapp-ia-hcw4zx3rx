// CONSOLIDAÇÃO DA MEMÓRIA CLÍNICA
// POST /backend/v1/ops/consolidar?token=...[&confirm=1]
// Sem confirm=1 apenas simula e devolve o plano.
routerAdd('POST', '/backend/v1/ops/consolidar', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  var aplicar = e.request.url.query().get('confirm') === '1'

  var fila = [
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
  }

  var recs = []
  try {
    recs = $app.findRecordsByFilter('knowledge_base', '', '+titulo', 500, 0)
  } catch (err) {
    return e.json(200, { error: String(err) })
  }
  out.total_antes = recs.length

  var grupos = {}
  var ordem = []
  for (var i = 0; i < recs.length; i++) {
    var r = recs[i]
    var t = String(r.getString('titulo') || '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim()
    var a = String(r.getString('resposta') || '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim()
    var chave = t + '||' + a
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

    var jaAprovada = grp.manter.getString('status') === 'aprovada'
    if (fila.indexOf(titulo) >= 0 && !jaAprovada) {
      out.aprovadas.push({ id: grp.manter.id, titulo: titulo })
      if (aplicar) {
        try {
          grp.manter.set('status', 'aprovada')
          $app.saveNoValidate(grp.manter)
        } catch (e2) {
          out.erros.push('aprovar ' + grp.manter.id + ': ' + String(e2))
        }
      }
    }
  }

  if (aplicar) {
    try {
      out.apos_aprovadas = $app.countRecords('knowledge_base', 'status = "aprovada"', {})
      out.apos_arquivadas = $app.countRecords('knowledge_base', 'status = "arquivada"', {})
      out.apos_total = $app.countRecords('knowledge_base', '', {})
    } catch (_) {}
  }

  $app.logger().info('ops_consolidar_kb', 'modo', out.modo, 'arq', out.arquivadas.length)
  return e.json(200, out)
})
