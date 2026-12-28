migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('whatsapp_send_queue')

    // (a) status passa a aceitar 'queued' (fila de envio real com retry)
    const statusField = col.fields.getByName('status')
    if (statusField) {
      const values = statusField.values || []
      if (values.indexOf('queued') < 0) {
        values.push('queued')
        statusField.values = values
      }
    }

    // (b) evolution_key_id: keyId real devolvido pela Evolution no reenvio
    if (!col.fields.getByName('evolution_key_id')) {
      col.fields.add(new TextField({ name: 'evolution_key_id' }))
    }

    app.save(col)
  },
  (app) => {
    const col = app.findCollectionByNameOrId('whatsapp_send_queue')
    const keyField = col.fields.getByName('evolution_key_id')
    if (keyField) {
      col.fields.removeByName('evolution_key_id')
    }
    const statusField = col.fields.getByName('status')
    if (statusField) {
      const values = statusField.values || []
      const idx = values.indexOf('queued')
      if (idx >= 0) {
        values.splice(idx, 1)
        statusField.values = values
      }
    }
    app.save(col)
  },
)
