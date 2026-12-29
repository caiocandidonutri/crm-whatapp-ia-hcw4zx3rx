// Libera as 3 mensagens do chat 553197455649@s.whatsapp.net (Elizabeth) —
// itens 'queued' no whatsapp_send_queue esperando há mais de 24h. São
// mensagens MANUAIS do médico (paciente foi a última a mandar; sem risco de
// colisão com conversa ativa), então:
//  1. garante o campo origin='manual' na collection (o worker ignora o
//     kill-switch para manuais);
//  2. marca os 3 itens como origin='manual' e next_retry_at = agora — saem na
//     próxima passada do cron (mesmo dentro da janela noturna, pois o
//     Night Shield calculado em Brasília pode estar ligado e o envio é manual).
//
// O envio real acontece no worker (cron_whatsapp_retry_queue): a migration só
// marca/enfileira, NÃO envia e NÃO apaga nada.
//
// Idempotência: condicionada a status='queued' com last_error='enfileirado por
// migration (pending fora da janela de 24h)' — só toca nos itens enfileirados
// pela migration 1746000311. Re-aplicar não re-muda nada (stale = não-queued).
migrate(
  (app) => {
    const QUEUE = 'whatsapp_send_queue'
    const CHAT = '553197455649@s.whatsapp.net'
    const MARCA_ORIGEM = 'enfileirado por migration (pending fora da janela de 24h)'

    // 1) Campo origin (select) na collection — se ainda não existir.
    const col = app.findCollectionByNameOrId(QUEUE)
    if (!col.fields.getByName('origin')) {
      col.fields.add(
        new SelectField({
          name: 'origin',
          values: ['manual', 'ia', 'automacao', 'reconciliacao', 'desconhecido'],
          maxSelect: 1,
        }),
      )
      app.save(col)
      app.logger().info('[libera-elizabeth] campo origin criado na fila')
    }

    // 2) Itens alvo: queued + marca da migration 1746000311 + chat da Elizabeth.
    let itens = []
    try {
      itens = app.findRecordsByFilter(
        QUEUE,
        "remote_jid = {:rj} && status = 'queued' && last_error = {:marca}",
        '-created',
        50,
        0,
        { rj: CHAT, marca: MARCA_ORIGEM },
      )
    } catch (err) {
      app.logger().error('[libera-elizabeth] falha ao buscar itens', 'err', String(err))
      return
    }

    if (!itens || itens.length === 0) {
      app
        .logger()
        .info('[libera-elizabeth] nenhum item queued com a marca — nada a fazer (idempotente)')
      return
    }

    const agora = new Date().toISOString()
    let liberadas = 0
    for (let i = 0; i < itens.length; i++) {
      try {
        const q = itens[i]
        q.set('origin', 'manual')
        q.set('next_retry_at', agora)
        q.set(
          'last_error',
          'liberado por migration — manual do médico (Elizabeth, chat 553197455649)',
        )
        app.saveNoValidate(q)
        liberadas++
      } catch (errItem) {
        app
          .logger()
          .warn(
            '[libera-elizabeth] falha ao liberar item',
            'id',
            itens[i].id,
            'err',
            String(errItem),
          )
      }
    }
    app.logger().info('[libera-elizabeth] liberadas ' + liberadas + ' de ' + itens.length)
  },
  (app) => {
    // Down: não faz nada — campo permanece (estrutura); itens já enviados ou
    // liberados não devem voltar a next_retry_at antigo.
  },
)
