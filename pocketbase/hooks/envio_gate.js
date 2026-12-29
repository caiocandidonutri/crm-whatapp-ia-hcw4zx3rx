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

// O campo `details` é json: pode voltar como objeto ou como string. Lê os dois.
function lerDetails(rec) {
  if (!rec) return null
  var bruto = rec.get('details')
  if (bruto && typeof bruto === 'object') {
    // Alguns retornos do JSVM embrulham o objeto; tenta as duas formas.
    if (bruto.enabled !== undefined) return bruto
    try {
      return JSON.parse(String(bruto))
    } catch (_) {
      return bruto
    }
  }
  var texto = String(bruto || '')
  if (!texto) return null
  try {
    return JSON.parse(texto)
  } catch (_) {
    // Fallback por texto (o JSVM às vezes devolve string não parseável)
    if (texto.indexOf('"enabled":true') !== -1 || texto.indexOf('"enabled": true') !== -1) {
      return { enabled: true }
    }
    return { enabled: false }
  }
}

function enviarAutomaticoLigado(app) {
  try {
    var rec = app.findFirstRecordByFilter('sync_state', "key = 'enviar_automatico'")
    var d = lerDetails(rec)
    return !!(d && d.enabled === true)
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

function limites(app) {
  var padrao = {
    max_por_jid_hora: 10,
    max_total_hora: 60,
    dedupe_horas: 6,
    lote_por_ciclo: 10,
    carencia_pos_conexao_min: 5,
    janela_reconciliacao_min: 10,
  }
  try {
    var rec = app.findFirstRecordByFilter('sync_state', "key = 'enviar_limites'")
    var d = lerDetails(rec)
    if (!d) return padrao
    for (var k in padrao) {
      if (typeof d[k] === 'number') padrao[k] = d[k]
    }
  } catch (_) {}
  return padrao
}

module.exports = {
  lerDetails: lerDetails,
  enviarAutomaticoLigado: enviarAutomaticoLigado,
  killSwitchAtivo: killSwitchAtivo,
  podeEnviarAutomatico: podeEnviarAutomatico,
  limites: limites,
}
