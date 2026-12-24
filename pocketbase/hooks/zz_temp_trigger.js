/// <reference path="../pb_data/types.d.ts" />
// TEMPORÁRIO — apagar antes do commit. Gatilho do bootstrap do restart (v2):
// POST interno autenticado em /backend/v1/ops/restart-evidence usando a MESMA
// cadeia de URL do cron_webhook_silence_monitor (PB_WEBHOOK_URL ||
// PB_INSTANCE_URL || POCKETBASE_URL). O primeiro giro (00:43) criou
// zz_trigger_done mas o POST não chegou (URL ausente) — esta versão RETENTA
// até o POST chegar (máx 15 tentativas), depois se neutraliza em
// zz_trigger_done2. SEM restart automático em loop: o POST é o bootstrap
// deliberado e único; a rota tem guard que impede 2º restart.
cronAdd('zz_trigger_bootstrap', '* * * * *', () => {
  try {
    var done2 = null
    try {
      done2 = $app.findFirstRecordByFilter('sync_state', "key = 'zz_trigger_done2'", {})
    } catch (_) {}
    if (done2) return

    var col = $app.findCollectionByNameOrId('sync_state')
    var first = null
    try {
      first = $app.findFirstRecordByFilter('sync_state', "key = 'zz_trigger_done'", {})
    } catch (_) {}
    var attempts = 0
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

    var baseUrl = (
      $secrets.get('PB_WEBHOOK_URL') ||
      $secrets.get('PB_INSTANCE_URL') ||
      $secrets.get('POCKETBASE_URL') ||
      ''
    )
      .trim()
      .replace(/\/$/, '')
    if (!baseUrl) {
      console.log('[zz_trigger] URL base ausente (tentativa ' + attempts + ')')
      return
    }
    var token = ($secrets.get('OPS_DIAG_TOKEN') || '').trim()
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
