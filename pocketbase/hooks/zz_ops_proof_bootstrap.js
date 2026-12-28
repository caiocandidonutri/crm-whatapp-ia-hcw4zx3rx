/// <reference path="../pb_data/types.d.ts" />

/**
 * [TEMPORÁRIO — remover após a prova] Bootstrap de prova da rodada:
 * 1) POST /backend/v1/ops/error-report com payload simulado (relator de erros);
 * 2) POST /backend/v1/ops/mirror-run-once com X-CRM-Token=OPS_DIAG_TOKEN (one-shot do mirror).
 * Não envia WhatsApp, não altera dados do CRM: error-report só registra no log;
 * mirror-run-once grava a flag 'mirror_run_now' consumida pelo cron do mirror.
 */
onBootstrap((e) => {
  e.next()

  var base = 'https://conectado-whatsapp-app-copy-clone-clone-1c293.shrd04.internal.goskip.dev'

  // ---- Prova 1: relator de erros (rota pública, sem auth) ----
  try {
    var res = $http.send({
      url: base + '/backend/v1/ops/error-report',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        error_id: 'prova-automatizada-' + new Date().toISOString(),
        route: '/home',
        message: 'erro simulado para provar o relator (teste automatizado)',
        stack: 'stack simulada — nenhum erro real; teste do hook ops_error_report.js',
        component_stack: 'component_stack simulada',
      }),
      timeout: 15,
    })
    console.log('[proof] error-report http=' + (res ? res.statusCode : 'null'))
  } catch (err1) {
    console.log('[proof] error-report falhou: ' + String(err1))
  }

  // ---- Prova 2: one-shot do mirror (autoriza com OPS_DIAG_TOKEN) ----
  try {
    var token = ($secrets.get('OPS_DIAG_TOKEN') || '').trim()
    if (token === '') {
      console.log('[proof] mirror-run-once pulado: OPS_DIAG_TOKEN vazio')
    } else {
      var res2 = $http.send({
        url: base + '/backend/v1/ops/mirror-run-once',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CRM-Token': token },
        body: JSON.stringify({ origem: 'prova-automatizada' }),
        timeout: 15,
      })
      console.log(
        '[proof] mirror-run-once http=' +
          (res2 ? res2.statusCode : 'null') +
          ' body=' +
          String(res2 && res2.raw ? res2.raw : '').slice(0, 200),
      )
    }
  } catch (err2) {
    console.log('[proof] mirror-run-once falhou: ' + String(err2))
  }
})
