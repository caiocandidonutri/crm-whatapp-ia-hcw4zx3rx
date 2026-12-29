// Liberação expressa das 3 mensagens da Elizabeth (chat 553197455649@s.whatsapp.net):
// o Dr. Caio confirmou que a paciente foi a última a mandar mensagem (sem risco
// de colisão com conversa ativa) e que o envio manual deve sair AGORA, mesmo
// dentro da janela noturna (21h–07h Brasília).
//
//  1. Garante o campo booleano bypass_shield na collection (só itens com ele
//     true furam o Night Shield no worker — exceção única e auditável);
//  2. Marca bypass_shield=true nos 3 itens queued originários da migration
//     1746000311 (identificados pela marca em last_error) e já marcados
//     origin='manual' pela 1746000312.
//
// Não envia mensagem (quem envia é o worker), não apaga nada. Idempotente:
// só toca em itens com a marca em last_error e bypass_shield ainda vazio/false.
migrate(
  (app) => {
    const QUEUE = 'whatsapp_send_queue'
    const CHAT = '553197455649@s.whatsapp.net'
    const MARCA = 'liberado por migration — manual do médico (Elizabeth, chat 553197455649)'

    // 1) Campo bypass_shield (bool) — se ainda não existir.
    const col = app.findCollectionByNameOrId(QUEUE)
    if (!col.fields.getByName('bypass_shield')) {
      col.fields.add(new BoolField({ name: 'bypass_shield' }))
      app.save(col)
      app.logger().info('[libera-elizabeth-2] campo bypass_shield criado na fila')
    }

    // 2) Itens alvo: queued + marca da 1746000312 + chat da Elizabeth.
    let itens = []
    try {
      itens = app.findRecordsByFilter(
        QUEUE,
        "remote_jid = {:rj} && status = 'queued' && last_error = {:marca}",
        '-created',
        50,
        0,
        { rj: CHAT, marca: MARCA },
      )
    } catch (err) {
      app.logger().error('[libera-elizabeth-2] falha ao buscar itens', 'err', String(err))
      return
    }

    if (!itens || itens.length === 0) {
      app
        .logger()
        .info('[libera-elizabeth-2] nenhum item queued com a marca — nada a fazer (idempotente)')
      return
    }

    let marcados = 0
    for (let i = 0; i < itens.length; i++) {
      try {
        const q = itens[i]
        q.set('bypass_shield', true)
        q.set('origin', 'manual')
        app.saveNoValidate(q)
        marcados++
      } catch (errItem) {
        app
          .logger()
          .warn(
            '[libera-elizabeth-2] falha ao marcar item',
            'id',
            itens[i].id,
            'err',
            String(errItem),
          )
      }
    }
    app.logger().info('[libera-elizabeth-2] marcados ' + marcados + ' de ' + itens.length)
  },
  (app) => {
    // Down: nada — itens já enviados não devem voltar a esperar.
  },
)
