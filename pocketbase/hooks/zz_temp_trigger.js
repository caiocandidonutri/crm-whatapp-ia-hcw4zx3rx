/// <reference path="../pb_data/types.d.ts" />
// TEMPORÁRIO — apagar antes do commit. Gatilho do bootstrap do restart (v3):
// - usa o PATH EXATO da rota do zz_restart_check.js:
//   /backend/v1/ops/restart-evidence (conferido em list_backend_functions)
// - só grava zz_trigger_done (sucesso) após HTTP 200/409 na rota correta
// - respeita trava pré-existente zz_trigger_done2 (sucesso registrado)
// - nada de restart automático em loop: o POST é o bootstrap deliberado e único
cronAdd('zz_trigger_bootstrap', '* * * * *', () => {
  try {
    // Limpeza de travas antigas (só registros de controle zz_trigger*, nada de
    // dados de clientes) — controlada por env var de sessão.
    if (($os.getenv('ZZ_CLEAR_TRIGGER_LOCKS') || '').trim() === '1') {
      var travas = ['zz_trigger_done', 'zz_trigger_done2']
      for (var t = 0; t < travas.length; t++) {
        try {
          var rt = $app.findFirstRecordByFilter('sync_state', "key = '" + travas[t] + "'", {})
          if (rt) {
            console.log('[zz_trigger] limpando trava antiga ' + travas[t])
            $app.delete(rt)
          }
        } catch (_) {}
      }
    }

    var done2 = null
    try {
      done2 = $app.findFirstRecordByFilter('sync_state', "key = 'zz_trigger_done2'", {})
    } catch (_) {}
    if (done2) {
      var d2 = null
      try {
        d2 = JSON.parse(done2.getString('details') || '{}')
      } catch (_) {}
      if (d2 && (d2.http === 200 || d2.http === 409)) return // sucesso confirmado
      // trava antiga sem sucesso — limpa para permitir reexecução correta
      $app.delete(done2)
    }

    var col = $app.findCollectionByNameOrId('sync_state')
    var attempts = 0
    var first = null
    try {
      first = $app.findFirstRecordByFilter('sync_state', "key = 'zz_trigger_done'", {})
    } catch (_) {}
    if (first) {
      try {
        attempts = (JSON.parse(first.getString('details') || '{}').attempts || 0) + 1
      } catch (_) {
        attempts = 1
      }
      first.set(
        'details',
        JSON.stringify({ attempts: attempts, last_at: new Date().toISOString() }),
      )
      $app.saveNoValidate(first)
    } else {
      var rec0 = new Record(col)
      rec0.set('key', 'zz_trigger_done')
      rec0.set('details', JSON.stringify({ attempts: 1, last_at: new Date().toISOString() }))
      $app.save(rec0)
    }
    if (attempts > 15) {
      console.log('[zz_trigger] desistindo apos 15 tentativas')
      var recFim = new Record(col)
      recFim.set('key', 'zz_trigger_done2')
      recFim.set('details', JSON.stringify({ gave_up: true, attempts: attempts }))
      $app.save(recFim)
      return
    }

    // PB_WEBHOOK_URL é a URL COMPLETA do WEBHOOK (…/backend/v1/whatsapp/webhook),
    // NÃO a base do backend — por isso a 404 acima. Deriva a BASE removendo o
    // sufixo da rota do webhook; PB_INSTANCE_URL é usado como fallback.
    var WEBHOOK_PATH = '/backend/v1/whatsapp/webhook'
    var baseUrl = ''
    var candWeb = ($secrets.get('PB_WEBHOOK_URL') || '').trim()
    var candInst = ($secrets.get('PB_INSTANCE_URL') || '').trim()
    if (candWeb && candWeb.indexOf(WEBHOOK_PATH) >= 0) {
      baseUrl = candWeb.slice(0, candWeb.indexOf(WEBHOOK_PATH))
    } else if (candInst && candInst.indexOf('http') === 0) {
      baseUrl = candInst.replace(/\/+$/, '')
    } else if (candWeb && candWeb.indexOf('http') === 0) {
      baseUrl = candWeb.replace(/\/+$/, '')
    }
    if (!baseUrl) {
      console.log(
        '[zz_trigger] URL base do backend ausente (tentativa ' +
          attempts +
          ') web=' +
          candWeb +
          ' inst=' +
          candInst,
      )
      return
    }
    var token = ($secrets.get('OPS_DIAG_TOKEN') || '').trim()
    // probe GET primeiro: a rota GET também está registrada; se ela também
    // der 404, a URL escolhida não é este backend (rota não existe lá).
    var gStatus = 0
    try {
      var rg = $http.send({
        url: baseUrl + '/backend/v1/ops/restart-evidence',
        method: 'GET',
        headers: { 'X-CRM-Token': token },
        timeout: 20,
      })
      gStatus = rg.statusCode
    } catch (gE) {
      console.log('[zz_trigger] GET probe erro ' + String(gE))
    }
    console.log(
      '[zz_trigger] probe GET status=' + gStatus + ' host=' + baseUrl.replace('https://', ''),
    )
    var r = $http.send({
      url: baseUrl + '/backend/v1/ops/restart-evidence',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CRM-Token': token },
      body: JSON.stringify({}),
      timeout: 60,
    })
    console.log(
      '[zz_trigger] POST restart-evidence http=' +
        r.statusCode +
        ' body=' +
        JSON.stringify(r.json || {}).substring(0, 300),
    )
    if (r.statusCode === 200 || r.statusCode === 409) {
      var recD = new Record(col)
      recD.set('key', 'zz_trigger_done2')
      recD.set('details', JSON.stringify({ http: r.statusCode, at: new Date().toISOString() }))
      $app.save(recD)
    }
  } catch (err) {
    console.log('[zz_trigger] erro ' + String(err))
  }
})
