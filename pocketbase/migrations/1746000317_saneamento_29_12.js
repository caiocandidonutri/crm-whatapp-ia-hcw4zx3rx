/// <reference path="../pb_data/types.d.ts" />

/**
 * SANEAMENTO FINAL — 29/12/2026, após a trava de envio.
 *
 * O que faz (idempotente, sem apagar nada de paciente):
 *   1. Cancela qualquer item de fila que ainda esteja em aberto
 *      (queued/processing/pending) — nada do surto espera a reconexão.
 *   2. Marca como 'cancelled' as mensagens from_me que ficaram 'pending'
 *      ou 'queued' (tentativas que nunca saíram).
 *   3. Grava um resumo em sync_state para auditoria.
 *
 * NÃO envia, NÃO apaga, NÃO toca em sessão do WhatsApp.
 */
migrate(
  (app) => {
    var ssCol = app.findCollectionByNameOrId('sync_state')

    // ---------- 1. Fila em aberto ----------
    var fila = []
    try {
      fila = app.findRecordsByFilter('whatsapp_send_queue', '', '-created', 5000, 0)
    } catch (_) {}
    var filaCancelada = 0
    for (var i = 0; i < fila.length; i++) {
      var st = fila[i].getString('status')
      if (st === 'queued' || st === 'processing' || st === 'pending') {
        fila[i].set('status', 'cancelled')
        fila[i].set('last_error', 'cancelado no saneamento de 29/12/2026 (surto de envios)')
        try {
          app.saveNoValidate(fila[i])
          filaCancelada++
        } catch (_) {}
      }
    }

    // ---------- 2. Mensagens pendentes/queued ----------
    var pend = []
    try {
      pend = app.findRecordsByFilter(
        'whatsapp_messages',
        "from_me = true && (status = 'pending' || status = 'queued')",
        '-created',
        3000,
        0,
      )
    } catch (_) {}
    var msgsCanceladas = 0
    for (var j = 0; j < pend.length; j++) {
      pend[j].set('status', 'cancelled')
      try {
        app.saveNoValidate(pend[j])
        msgsCanceladas++
      } catch (_) {}
    }

    // ---------- 3. Resumo ----------
    var reg = null
    try {
      reg = app.findFirstRecordByFilter('sync_state', "key = 'saneamento_29_12'")
    } catch (_) {}
    if (!reg) {
      reg = new Record(ssCol)
      reg.set('key', 'saneamento_29_12')
    }
    reg.set(
      'details',
      JSON.stringify({
        aplicado_em: new Date().toISOString(),
        fila_cancelada: filaCancelada,
        mensagens_canceladas: msgsCanceladas,
      }),
    )
    reg.set('last_status', 'done')
    reg.set('last_sync', new Date().toISOString().replace('T', ' '))
    app.saveNoValidate(reg)

    app
      .logger()
      .info(
        '[saneamento-29-12] fila cancelada: ' +
          filaCancelada +
          ' | mensagens canceladas: ' +
          msgsCanceladas,
      )
  },
  (app) => {
    // Sem rollback: cancelar é a única direção segura.
  },
)
