// GESTÃO DOS AGENTES DE IA
// GET  /backend/v1/ops/agentes?token=...                  -> diagnostico (sem alterar nada)
// POST /backend/v1/ops/agentes?token=...[&confirm=1][&keep=<id>]  -> reatribui conversas e remove duplicados
//
// Regra de segurança: só remove registros que tenham o MESMO nome de outro
// registro que será mantido. Nunca apaga o último de um nome. Sempre reatribui
// as conversas que apontavam para o removido antes de apagar.
routerAdd('POST', '/backend/v1/ops/agentes', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  var q = e.request.url.query()
  var aplicar = q.get('confirm') === '1'
  var keepForcado = q.get('keep') || ''

  var out = {
    modo: aplicar ? 'APLICADO' : 'SIMULACAO',
    grupos: [],
    removidos: [],
    reatribuidas: 0,
    erros: [],
  }

  var agentes = []
  try {
    agentes = $app.findRecordsByFilter('ai_agents', '', '+name', 200, 0)
  } catch (err) {
    return e.json(200, { error: String(err) })
  }

  // Agrupar por nome
  var porNome = {}
  var ordem = []
  for (var i = 0; i < agentes.length; i++) {
    var a = agentes[i]
    var n = a.getString('name')
    if (!porNome[n]) {
      porNome[n] = []
      ordem.push(n)
    }
    porNome[n].push(a)
  }

  for (var g = 0; g < ordem.length; g++) {
    var nome = ordem[g]
    var lista = porNome[nome]

    // escolher quem fica: o indicado em keep=, senão o que conversas usam, senão o mais antigo
    var manter = null
    if (keepForcado) {
      for (var k = 0; k < lista.length; k++) {
        if (lista[k].id === keepForcado) manter = lista[k]
      }
    }
    if (!manter) {
      var melhorUso = -1
      for (var u = 0; u < lista.length; u++) {
        var cnt = 0
        try {
          cnt = $app.countRecords('conversations', 'ai_agent_id = {:id}', { id: lista[u].id })
        } catch (_) {}
        if (cnt > melhorUso) {
          melhorUso = cnt
          manter = lista[u]
        }
      }
    }

    var info = {
      nome: nome,
      total: lista.length,
      manter: {
        id: manter ? manter.id : '',
        prompt_len: manter ? manter.getString('system_prompt').length : 0,
      },
      remover: [],
    }
    if (lista.length < 2) {
      out.grupos.push(info)
      continue
    }

    for (var r = 0; r < lista.length; r++) {
      var outro = lista[r]
      if (outro.id === manter.id) continue
      info.remover.push(outro.id)
      out.removidos.push({ id: outro.id, nome: nome })

      if (aplicar) {
        // reatribuir conversas
        var convs = []
        try {
          convs = $app.findRecordsByFilter('conversations', 'ai_agent_id = {:id}', '', 5000, 0, {
            id: outro.id,
          })
        } catch (_) {}
        for (var c = 0; c < convs.length; c++) {
          try {
            convs[c].set('ai_agent_id', manter.id)
            $app.saveNoValidate(convs[c])
            out.reatribuidas++
          } catch (e1) {
            out.erros.push('reatribuir conv ' + convs[c].id + ': ' + String(e1))
          }
        }
        // apagar o duplicado
        try {
          $app.delete(outro)
        } catch (e2) {
          out.erros.push('apagar agente ' + outro.id + ': ' + String(e2))
        }
      }
    }
    out.grupos.push(info)
  }

  $app.logger().info('ops_agentes', 'modo', out.modo, 'removidos', out.removidos.length)
  return e.json(200, out)
})
