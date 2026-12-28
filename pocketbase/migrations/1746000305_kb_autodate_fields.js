// Memória da Clínica: adiciona os autodates `created`/`updated` na knowledge_base.
//
// A coleção foi criada na 0135 SEM os campos autodate padrão do PocketBase
// (diferente de todas as outras coleções — accounts, tasks, appointments…).
// Consequência em produção: toda query de listagem com sort=-created
// (src/services/knowledge_base_service.ts) retorna 400 — a /memoria dizia
// que atualizava mas nada aparecia, pois a listagem inteira falhava.
//
// Idempotente: só adiciona o campo se ele não existir. Os registros antigos
// ganham o timestamp do momento da migration (não há valor original).
migrate(
  (app) => {
    var col = app.findCollectionByNameOrId('knowledge_base')

    var hasCreated = false
    var hasUpdated = false
    var fields = col.fields
    for (var i = 0; i < fields.length; i++) {
      if (fields[i].name === 'created') hasCreated = true
      if (fields[i].name === 'updated') hasUpdated = true
    }

    var mudou = false
    if (!hasCreated) {
      col.fields.add(
        new Field({
          name: 'created',
          type: 'autodate',
          onCreate: true,
          onUpdate: false,
        }),
      )
      mudou = true
    }
    if (!hasUpdated) {
      col.fields.add(
        new Field({
          name: 'updated',
          type: 'autodate',
          onCreate: true,
          onUpdate: true,
        }),
      )
      mudou = true
    }

    if (mudou) {
      app.save(col)
    }
  },
  (app) => {
    // Revert: remove os campos autodate se existirem
    var col = app.findCollectionByNameOrId('knowledge_base')
    var fields = col.fields
    for (var i = fields.length - 1; i >= 0; i--) {
      if (fields[i].name === 'created' || fields[i].name === 'updated') {
        col.fields.remove(i)
      }
    }
    app.save(col)
  },
)
