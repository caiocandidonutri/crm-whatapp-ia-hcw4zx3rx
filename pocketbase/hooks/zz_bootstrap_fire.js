/// <reference path="../pb_data/types.d.ts" />
// EFÊMERO — dispara o bootstrap do restart-evidence e remove-se antes do commit.
// POST interno autenticado à rota /backend/v1/ops/restart-evidence a cada minuto
// (idempotente: o restart só roda na fase restart_pending; depois apenas acompanha).

cronAdd('zz_bootstrap_fire', '* * * * *', () => {
  var token = ($secrets.get('OPS_DIAG_TOKEN') || '').trim()
  if (!token) {
    console.log('[bootstrap_fire] erro token_ops_diag_ausente')
    return
  }
  var r = $http.send({
    url: 'https://conectado-whatsapp-app-copy-clone-clone-1c293.shrd04.internal.goskip.dev/backend/v1/ops/restart-evidence',
    method: 'POST',
    headers: { 'X-CRM-Token': token, 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
    timeout: 60,
  })
  console.log(
    '[bootstrap_fire] http=' +
      r.statusCode +
      ' body=' +
      JSON.stringify(r.json || {}).substring(0, 400),
  )
})
