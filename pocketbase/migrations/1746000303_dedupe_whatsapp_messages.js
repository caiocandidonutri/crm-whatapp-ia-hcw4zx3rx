///
/// Deduplicação de whatsapp_messages (v0.0.435).
///
/// Agrupa por (message_id, instance_name, remote_jid) e mantém apenas o
/// registro mais antigo por `created`; os extras são deletados. Corrige a
/// causa do ErrorBoundary na /conversas (keys React duplicadas).
///
/// Idempotente: em banco sem duplicatas, nada é removido e nenhum save
/// acontece (no-op). LGPD: nenhum conteúdo de mensagem é logado — apenas
/// contagens e ids de registro.
///
migrate(
  (app) => {
    var COL = 'whatsapp_messages'
    var removidas = 0
    var gruposDuplicados = 0

    // Percorre a coleção inteira ordenada por (message_id, created) e guarda a
    // primeira chave vista — que é o registro mais antigo de cada grupo.
    // Duplicatas (extras) são removidas no lugar, sem carregar tudo em memória.
    var PAGE = 2000
    var offset = 0
    var seen = {}

    for (;;) {
      var batch = []
      try {
        batch = app.findRecordsByFilter(COL, 'id != ""', 'message_id,created', PAGE, offset)
      } catch (err) {
        console.log('1746000303: erro ao buscar página (offset ' + offset + '): ' + err)
        break
      }
      if (!batch || batch.length === 0) break

      for (var i = 0; i < batch.length; i++) {
        var rec = batch[i]
        var key =
          rec.getString('message_id') +
          '|' +
          rec.getString('instance_name') +
          '|' +
          rec.getString('remote_jid')
        if (seen[key]) {
          // Duplicata: remove no lugar (a cópia mais antiga já foi vista).
          try {
            app.delete(rec)
            removidas++
            gruposDuplicados++
          } catch (delErr) {
            console.log('1746000303: erro ao remover duplicata ' + rec.id + ': ' + delErr)
          }
        } else {
          seen[key] = true
        }
      }

      offset += PAGE
      if (batch.length < PAGE) break
    }

    console.log(
      '1746000303: dedupe whatsapp_messages concluído. duplicatas removidas=' +
        removidas +
        ', grupos com duplicata=' +
        gruposDuplicados,
    )
  },
  (app) => {
    // Reversão não-destrutiva: registros únicos já limpos são preservados.
  },
)
