// LIMPAR INSTÂNCIAS VAZIAS — POST /backend/v1/ops/limpar-instancias?token=...[&confirm=1][&limite=40]
//
// Apaga APENAS instâncias sem número (sem ownerJid) — o lixo criado a cada hora.
//
// PROTEÇÕES (nunca apagadas, mesmo sendo "vazias"):
//   - instance_1794858668780  (Fabiana, número 553598030301)
//   - metodo-vita             (segundo número, 553599288027)
//   - instance_1785519369909  (cópia morta da Fabiana — mantida a pedido do Caio
//                              para continuar os testes)
//   - qualquer instância com ownerJid preenchido
//   - qualquer nome que exista em whatsapp_instances com telefone
//
// Sem confirm=1 apenas simula. Devolve quantas sobraram para rodar em lotes.
routerAdd('POST', '/backend/v1/ops/limpar-instancias', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var q = e.request.url.query()
  var aplicar = q.get('confirm') === '1'
  var limite = parseInt(q.get('limite') || '40', 10)
  if (limite > 100) limite = 100

  var PROTEGIDAS = {
    instance_1794858668780: true,
    'metodo-vita': true,
    instance_1785519369909: true,
  }

  // Nomes protegidos por terem telefone no banco
  try {
    var regs = $app.findRecordsByFilter('whatsapp_instances', '', '+instance_name', 500, 0)
    for (var i = 0; i < regs.length; i++) {
      var tel = regs[i].getString('phone_number')
      if (tel && tel.length > 8) PROTEGIDAS[regs[i].getString('instance_name')] = true
    }
  } catch (_) {}

  var apiUrl = ($secrets.get('EVOLUTION_API_URL') || '').replace(/\/$/, '')
  var apiKey = $secrets.get('EVOLUTION_API_KEY') || ''

  var lista = []
  try {
    var r = $http.send({
      url: apiUrl + '/instance/fetchInstances',
      method: 'GET',
      headers: { apikey: apiKey },
      timeout: 90,
    })
    lista = r.json || []
  } catch (err) {
    return e.json(200, { erro: 'falha ao listar: ' + String(err) })
  }

  // Separar candidatas: sem dono e fora da lista de proteção
  var candidatas = []
  var protegidasVistas = []
  for (var j = 0; j < lista.length; j++) {
    var it = lista[j]
    var nome = it.name
    var dono = it.ownerJid || ''
    if (PROTEGIDAS[nome]) {
      protegidasVistas.push({ nome: nome, dono: dono, status: it.connectionStatus })
      continue
    }
    if (dono) continue // tem número: não é vazia
    candidatas.push(nome)
  }

  var out = {
    modo: aplicar ? 'APLICADO' : 'SIMULACAO',
    total_na_evolution: lista.length,
    candidatas_vazias: candidatas.length,
    protegidas: protegidasVistas,
    limite_desta_rodada: limite,
    apagadas: [],
    falhas: [],
    sobraram: 0,
  }

  if (!aplicar) {
    out.exemplo = candidatas.slice(0, 8)
    return e.json(200, out)
  }

  var alvo = candidatas.slice(0, limite)
  for (var k = 0; k < alvo.length; k++) {
    var n = alvo[k]
    try {
      var del = $http.send({
        url: apiUrl + '/instance/delete/' + n,
        method: 'DELETE',
        headers: { apikey: apiKey },
        timeout: 30,
      })
      if (del.statusCode >= 200 && del.statusCode < 300) {
        out.apagadas.push(n)
      } else {
        out.falhas.push({ nome: n, status: del.statusCode })
      }
    } catch (e1) {
      out.falhas.push({ nome: n, erro: String(e1).substring(0, 120) })
    }
  }

  out.sobraram = candidatas.length - out.apagadas.length
  $app
    .logger()
    .info('ops_limpar_instancias', 'apagadas', out.apagadas.length, 'sobraram', out.sobraram)
  return e.json(200, out)
})
