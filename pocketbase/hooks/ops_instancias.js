// INVENTÁRIO DE INSTÂNCIAS — GET /backend/v1/ops/instancias?token=...
// Só leitura. Lista o que existe na Evolution e no banco, marcando o que está
// conectado com número real, para decidir o que pode ser removido com segurança.
routerAdd('GET', '/backend/v1/ops/instancias', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  var apiUrl = ($secrets.get('EVOLUTION_API_URL') || '').replace(/\/$/, '')
  var apiKey = $secrets.get('EVOLUTION_API_KEY') || ''
  var out = { evolution: {}, banco: {} }

  // ---- Evolution ----
  var lista = []
  try {
    var r = $http.send({
      url: apiUrl + '/instance/fetchInstances',
      method: 'GET',
      headers: { apikey: apiKey },
      timeout: 60,
    })
    lista = r.json || []
  } catch (err) {
    out.erro_evolution = String(err)
  }
  out.evolution.total = lista.length

  var resumo = { open: 0, connecting: 0, close: 0, com_numero: 0, vazias: 0 }
  var comNumero = []
  var nomes = []
  for (var i = 0; i < lista.length; i++) {
    var it = lista[i]
    var st = it.connectionStatus || '(sem status)'
    if (resumo[st] === undefined) resumo[st] = 0
    resumo[st]++
    var dono = it.ownerJid || ''
    if (dono) {
      resumo.com_numero++
      comNumero.push({
        nome: it.name,
        status: st,
        dono: dono,
        perfil: it.profileName || '',
        criado: it.createdAt || '',
        atualizado: it.updatedAt || '',
      })
    } else {
      resumo.vazias++
    }
    nomes.push(it.name)
  }
  out.evolution.resumo = resumo
  out.evolution.com_numero = comNumero
  out.evolution.nomes = nomes

  // ---- Banco ----
  try {
    var regs = $app.findRecordsByFilter('whatsapp_instances', '', '+instance_name', 500, 0)
    out.banco.total = regs.length
    out.banco.registros = regs.map(function (r) {
      var nome = r.getString('instance_name')
      return {
        id: r.id,
        nome: nome,
        status: r.getString('status'),
        telefone: r.getString('phone_number'),
        account_id: r.getString('account_id'),
        existe_na_evolution: nomes.indexOf(nome) !== -1,
      }
    })
  } catch (err2) {
    out.erro_banco = String(err2)
  }

  return e.json(200, out)
})
