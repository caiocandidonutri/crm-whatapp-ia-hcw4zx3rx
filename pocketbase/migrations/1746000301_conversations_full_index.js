///
/// Índice completo para a query da lista de conversas:
/// (account_id, instance_name, archived, last_message_timestamp) — o sort
/// por last_message_timestamp DESC passa a andar dentro do índice, sem
/// sort temp em disco. Recria 'idx_conv_account_instance_archived'
/// incluindo a 4ª coluna (idempotente: só atualiza se mudou).
///
migrate(
  (app) => {
    const convCol = app.findCollectionByNameOrId('conversations')

    let needsRebuild = true
    try {
      const existing = convCol.indexes.filter(
        (idx) => idx.name === 'idx_conv_account_instance_archived',
      )
      if (
        existing.length === 1 &&
        JSON.stringify(existing[0].columns) ===
          JSON.stringify(['account_id', 'instance_name', 'archived', 'last_message_timestamp'])
      ) {
        needsRebuild = false
      }
    } catch (_) {
      needsRebuild = true
    }

    if (needsRebuild) {
      try {
        convCol.removeIndex('idx_conv_account_instance_archived')
      } catch (_) {
        // índice pode não existir com esse nome — segue para criar
      }
      convCol.addIndex(
        'idx_conv_account_instance_archived',
        false,
        'account_id, instance_name, archived, last_message_timestamp',
        '',
      )
      app.save(convCol)
    }
  },
  (app) => {
    const convCol = app.findCollectionByNameOrId('conversations')
    try {
      convCol.removeIndex('idx_conv_account_instance_archived')
    } catch (_) {}
    convCol.addIndex(
      'idx_conv_account_instance_archived',
      false,
      'account_id, instance_name, archived',
      '',
    )
    app.save(convCol)
  },
)
