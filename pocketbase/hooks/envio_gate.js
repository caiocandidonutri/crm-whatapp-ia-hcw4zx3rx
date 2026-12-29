// ═══════════════════════════════════════════════════════════════════════════
// TRAVA ÚNICA DE ENVIO AUTOMÁTICO
// ═══════════════════════════════════════════════════════════════════════════
//
// Uso em qualquer hook/cron que envie mensagem sozinho:
//
//   var gate = require(`${__hooks}/envio_gate.js`)
//   if (!gate.podeEnviarAutomatico($app)) return
//
// Regras (em ordem):
//   1. sync_state 'enviar_automatico' precisa estar com enabled:true.
//      Ausente ou desligado = NADA automático sai.
//   2. Nenhuma conta pode estar com global_automations_paused = true
//      (care_alert_settings) — o kill-switch do Dr. Caio vale para tudo.
//
// Motivo: em 29/12/2026 o CRM disparou 692 mensagens repetidas porque o
// worker da fila ignorava o kill-switch (lia a coleção errada) e toda
// automação tinha a sua própria checagem, inconsistente. Agora há UMA.
//
// Função pura de leitura: não grava nada, não envia nada.

function enviarAutomaticoLigado(app) {
  try {
    var rec = app.findFirstRecordByFilter('sync_state', "key = 'enviar_automatico'")
    var texto = String(rec.get('details') || '')
    return texto.indexOf('"enabled":true') !== -1 || texto.indexOf('"enabled": true') !== -1
  } catch (_) {
    return false // sem registro = travado
  }
}

function killSwitchAtivo(app) {
  try {
    var pausados = app.findRecordsByFilter(
      'care_alert_settings',
      'global_automations_paused = true',
      '',
      5,
      0,
    )
    return !!(pausados && pausados.length > 0)
  } catch (_) {
    return true // falhou a leitura? na dúvida, não envia
  }
}

function podeEnviarAutomatico(app) {
  if (!enviarAutomaticoLigado(app)) return false
  if (killSwitchAtivo(app)) return false
  return true
}

module.exports = {
  enviarAutomaticoLigado: enviarAutomaticoLigado,
  killSwitchAtivo: killSwitchAtivo,
  podeEnviarAutomatico: podeEnviarAutomatico,
}
