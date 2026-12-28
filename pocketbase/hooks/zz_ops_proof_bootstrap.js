/// <reference path="../pb_data/types.d.ts" />

/**
 * [TEMPORÁRIO — remover após a prova] Prova da rodada via cron one-shot:
 * 1) POST /backend/v1/ops/error-report com payload simulado (relator de erros);
 * 2) POST /backend/v1/ops/mirror-run-once com X-CRM-Token=OPS_DIAG_TOKEN (one-shot do mirror).
 * Não envia WhatsApp, não altera dados do CRM: error-report só registra no log;
 * mirror-run-once grava a flag 'mirror_run_now' consumida pelo cron do mirror.
 *
 * v0.0.446: as provas foram movidas de onBootstrap para este cron ("1 0 * * *",
 * uma vez por dia). Motivo: o self-POST dentro do onBootstrap roda ANTES do
 * servidor estar atendendo requisições — provou nos logs de 22:35:16 um
 * "context deadline exceeded" estrutural (deadlock de 15s a cada boot), não uma
 * falha da rota. O cron roda com o servidor já no ar; o guard de data evita
 * re-execução no mesmo dia (reboot não refaz a prova).
 */
cronAdd('zz_proof_once', '1 0 * * *', () => {
  try {
    var hoje = new Date()
    var chaveDia =
      'proof_once_' +
      hoje.getFullYear() +
      '-' +
      ('0' + (hoje.getMonth() + 1)).slice(-2) +
      '-' +
      ('0' + hoje.getDate()).slice(-2)

    var jaRodou = false
    try {
      var rec = $app.findFirstRecordByFilter('sync_state', 'key = {:k}', { k: chaveDia })
      jaRodou = !!rec
    } catch (e0) {
      jaRodou = false
    }
    if (jaRodou) {
      console.log('[proof] já provado hoje (' + chaveDia + ') — pulando')
      return
    }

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

    // Marca que a prova de hoje já rodou (guard idempotente)
    try {
      var col = $app.findCollectionByNameOrId('sync_state')
      var novo = new Record(col)
      novo.set('key', chaveDia)
      novo.set('details', JSON.stringify({ motivo: 'guard one-shot prova rodada v0.0.446' }))
      novo.set('last_status', 'ok')
      $app.save(novo)
      console.log('[proof] guard gravado: ' + chaveDia)
    } catch (e3) {
      console.log('[proof] falha ao gravar guard: ' + String(e3))
    }
  } catch (err0) {
    console.log('[proof] erro inesperado: ' + String(err0))
  }
})
