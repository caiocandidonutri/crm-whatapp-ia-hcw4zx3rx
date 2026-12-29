/// <reference path="../pb_data/types.d.ts" />

/**
 * TRAVA DE ENVIO — pós-incidente de 29/12/2026.
 *
 * Contexto: entre 07:00 e 08:15 (Brasília) o CRM disparou 692 mensagens
 * para 11 números, com picos de exatamente 20 por minuto. Causa: laço de
 * reenvio da fila (item 'manual' furava o kill-switch, o retry zerava o
 * contador a cada falha e a reconciliação re-enfileirava pendings antigos).
 *
 * Esta migration:
 *   1. Cria o interruptor 'enviar_automatico' em sync_state, DESLIGADO.
 *      Nenhum envio automático (fila, IA, lembretes) sai sem ele ligado.
 *   2. Cria os limites de proteção em sync_state 'enviar_limites'.
 *   3. Cancela todo item pendente da fila de envio (queued/processing/pending)
 *      — nada do surto fica esperando a sessão reconectar.
 *   4. Marca como 'cancelled' as mensagens from_me que ficaram 'pending'
 *      (tentativas do surto que nunca saíram).
 *
 * NÃO apaga nada de paciente, NÃO toca em sessão, NÃO envia mensagem.
 */
migrate(
  (app) => {
    // ---------- 1. Interruptor de envio automático (desligado) ----------
    var ssCol = app.findCollectionByNameOrId('sync_state')

    var gate = null
    try {
      gate = app.findFirstRecordByFilter('sync_state', "key = 'enviar_automatico'")
    } catch (_) {}
    if (!gate) {
      gate = new Record(ssCol)
      gate.set('key', 'enviar_automatico')
    }
    gate.set(
      'details',
      JSON.stringify({
        enabled: false,
        motivo: 'trava pós-incidente de 29/12/2026 — religar só depois de conferir',
        desde: new Date().toISOString(),
      }),
    )
    gate.set('last_status', 'off')
    gate.set('last_sync', new Date().toISOString().replace('T', ' '))
    app.saveNoValidate(gate)

    // ---------- 2. Limites de proteção ----------
    var limites = null
    try {
      limites = app.findFirstRecordByFilter('sync_state', "key = 'enviar_limites'")
    } catch (_) {}
    if (!limites) {
      limites = new Record(ssCol)
      limites.set('key', 'enviar_limites')
    }
    limites.set(
      'details',
      JSON.stringify({
        max_por_jid_hora: 10, // mesmo contato não recebe mais que isso por hora
        max_total_hora: 60, // teto global de envios automáticos por hora
        dedupe_horas: 6, // mesma mensagem para o mesmo contato: 1x a cada 6h
        lote_por_ciclo: 10, // itens processados por rodada do worker
        uma_por_jid_por_ciclo: true, // nunca 2 mensagens ao mesmo contato no mesmo ciclo
        carencia_pos_conexao_min: 5, // espera após reconectar antes de enviar
        janela_reconciliacao_min: 10, // só recupera pendings recentes
      }),
    )
    app.saveNoValidate(limites)

    // ---------- 3. Cancela a fila pendente ----------
    var fila = []
    try {
      fila = app.findRecordsByFilter('whatsapp_send_queue', '', '-created', 5000, 0)
    } catch (_) {}
    var cancelados = 0
    for (var i = 0; i < fila.length; i++) {
      var st = fila[i].getString('status')
      if (st === 'queued' || st === 'processing' || st === 'pending') {
        fila[i].set('status', 'cancelled')
        fila[i].set('last_error', 'cancelado na trava pós-incidente de 29/12/2026')
        try {
          app.saveNoValidate(fila[i])
          cancelados++
        } catch (_) {}
      }
    }
    app.logger().info('[trava-envio] itens da fila cancelados', 'n', cancelados)

    // ---------- 4. Mensagens from_me que ficaram 'pending' ----------
    var pendentes = []
    try {
      pendentes = app.findRecordsByFilter(
        'whatsapp_messages',
        "from_me = true && status = 'pending'",
        '-created',
        2000,
        0,
      )
    } catch (_) {}
    var marcadas = 0
    for (var j = 0; j < pendentes.length; j++) {
      pendentes[j].set('status', 'cancelled')
      try {
        app.saveNoValidate(pendentes[j])
        marcadas++
      } catch (_) {}
    }
    app.logger().info('[trava-envio] mensagens pending marcadas como cancelled', 'n', marcadas)

    // ---------- 5. Registro da aplicação ----------
    var reg = null
    try {
      reg = app.findFirstRecordByFilter('sync_state', "key = 'trava_envio_29_12'")
    } catch (_) {}
    if (!reg) {
      reg = new Record(ssCol)
      reg.set('key', 'trava_envio_29_12')
    }
    reg.set(
      'details',
      JSON.stringify({
        aplicada_em: new Date().toISOString(),
        fila_cancelada: cancelados,
        mensagens_canceladas: marcadas,
      }),
    )
    reg.set('last_status', 'done')
    reg.set('last_sync', new Date().toISOString().replace('T', ' '))
    app.saveNoValidate(reg)
  },
  (app) => {
    // Rollback: apenas remove os interruptores. NÃO religa envio nem
    // ressuscita a fila cancelada (o surto não volta por rollback).
    try {
      var g = app.findFirstRecordByFilter('sync_state', "key = 'enviar_automatico'")
      app.delete(g)
    } catch (_) {}
    try {
      var l = app.findFirstRecordByFilter('sync_state', "key = 'enviar_limites'")
      app.delete(l)
    } catch (_) {}
  },
)
