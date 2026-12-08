// ENCERRAR O TESTE COM SEGURANÇA — POST /backend/v1/ops/encerrar-teste?token=...[&confirm=1]
//
// Faz, em um passo:
//   1. Desliga o modo de teste (sync_state/ai_test_mode).
//   2. Limpa a marca pending_ai_response das mensagens do JID de teste, para
//      que nada seja enviado de surpresa quando a sessão voltar.
//   3. Confirma que o kill-switch global continua ligado (nada dispara).
// Não mexe na conexão, não mexe em paciente algum.
routerAdd('POST', '/backend/v1/ops/encerrar-teste', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var aplicar = e.request.url.query().get('confirm') === '1'
  var jid = '553599716747@s.whatsapp.net'

  var out = { modo: aplicar ? 'APLICADO' : 'SIMULACAO', jid: jid }

  if (aplicar) {
    // 1) modo de teste off
    try {
      var rec = $app.findFirstRecordByFilter('sync_state', 'key = "ai_test_mode"')
      rec.set('details', { enabled: false })
      rec.set('last_status', 'off')
      rec.set('last_sync', new Date().toISOString())
      $app.saveNoValidate(rec)
      out.modo_teste = 'desligado'
    } catch (err) {
      out.erro_modo = String(err)
    }

    // 2) limpar pendências do JID de teste
    try {
      var msgs = $app.findRecordsByFilter('whatsapp_messages', 'remote_jid = {:j}', '', 500, 0, {
        j: jid,
      })
      var limpas = 0
      for (var i = 0; i < msgs.length; i++) {
        if (msgs[i].getBool('pending_ai_response')) {
          msgs[i].set('pending_ai_response', false)
          $app.saveNoValidate(msgs[i])
          limpas++
        }
      }
      out.pendencias_limpas = limpas
    } catch (err2) {
      out.erro_pendencias = String(err2)
    }

    // 3) conferir o kill-switch
    try {
      var cfg = $app.findFirstRecordByFilter(
        'care_alert_settings',
        'account_id = "u2cbx6yw2gm0ook"',
      )
      out.automacoes_pausadas = cfg.getBool('global_automations_paused')
    } catch (_) {}
  }

  return e.json(200, out)
})
