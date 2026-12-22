/// <reference path="../pb_data/types.d.ts" />
// ═══════════════════════════════════════════════════════════════════════════
// RETOMADAS — fila de rascunhos de retomada (modo sugestão, nada automático)
// Cadência ditada pelo Dr. Caio: 1ª +2d, 2ª +2d, 3ª +2d, última +7d.
// Geração do rascunho usa o MESMO mecanismo da sugestão de resposta existente
// ($ai.agent('fabiana-ia') + message_templates is_fabiana_voice + knowledge_base
// status='aprovada'). NENHUM envio automático: a secretária revisa e clica enviar.
// ═══════════════════════════════════════════════════════════════════════════
migrate(
  (app) => {
    const accountsId = app.findCollectionByNameOrId('accounts').id
    const conversationsCol = app.findCollectionByNameOrId('conversations')
    const crmContactsId = app.findCollectionByNameOrId('crm_contacts').id

    // ---- 1. Campos de sequência em conversations (idempotente) ----
    const wanted = [
      { name: 'retomada_step', type: 'number' },
      { name: 'retomada_last_sent_at', type: 'date' },
      { name: 'retomada_status', type: 'text' },
    ]
    for (const w of wanted) {
      let exists = false
      for (const f of conversationsCol.fields) {
        if (f.name === w.name) {
          exists = true
          break
        }
      }
      if (!exists) {
        conversationsCol.fields.add(new Field({ type: w.type, name: w.name }))
      }
    }
    app.save(conversationsCol)

    // ---- 2. Coleção retomada_drafts (rascunhos da fila, nunca enviados sozinhos) ----
    const memberRule =
      "@request.auth.id != '' && account_id.account_members_via_account_id.user_id ?= @request.auth.id"

    let drafts
    try {
      drafts = app.findCollectionByNameOrId('retomada_drafts')
    } catch (_) {
      drafts = new Collection({
        type: 'base',
        name: 'retomada_drafts',
        listRule: memberRule,
        viewRule: memberRule,
        createRule: memberRule,
        updateRule: memberRule,
        deleteRule: memberRule,
        fields: [
          {
            name: 'account_id',
            type: 'relation',
            required: true,
            collectionId: accountsId,
            maxSelect: 1,
          },
          {
            name: 'conversation',
            type: 'relation',
            required: true,
            collectionId: conversationsCol.id,
            maxSelect: 1,
          },
          {
            name: 'contact',
            type: 'relation',
            required: false,
            collectionId: crmContactsId,
            maxSelect: 1,
          },
          { name: 'instance_name', type: 'text' },
          { name: 'remote_jid', type: 'text' },
          { name: 'contact_name', type: 'text' },
          { name: 'contact_phone', type: 'text' },
          { name: 'step', type: 'number' },
          {
            name: 'step_label',
            type: 'select',
            values: ['1a', '2a', '3a', 'ultima'],
            maxSelect: 1,
          },
          { name: 'draft_text', type: 'text', max: 2000 },
          {
            name: 'status',
            type: 'select',
            values: ['pending', 'sent', 'discarded', 'no_interest'],
            maxSelect: 1,
          },
          { name: 'sent_at', type: 'date' },
          { name: 'discarded_at', type: 'date' },
          { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
          { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
        ],
        indexes: [
          'CREATE UNIQUE INDEX idx_retomada_drafts_conv_pending ON retomada_drafts (conversation) WHERE status = "pending"',
          'CREATE INDEX idx_retomada_drafts_account ON retomada_drafts (account_id, status)',
        ],
      })
      app.save(drafts)
    }

    // ---- 3. Coleção retomada_state (estado da sequência por conversa) ----
    let state
    try {
      state = app.findCollectionByNameOrId('retomada_state')
    } catch (_) {
      state = new Collection({
        type: 'base',
        name: 'retomada_state',
        listRule: memberRule,
        viewRule: memberRule,
        createRule: memberRule,
        updateRule: memberRule,
        deleteRule: memberRule,
        fields: [
          {
            name: 'account_id',
            type: 'relation',
            required: true,
            collectionId: accountsId,
            maxSelect: 1,
          },
          {
            name: 'conversation',
            type: 'relation',
            required: true,
            collectionId: conversationsCol.id,
            maxSelect: 1,
          },
          { name: 'step', type: 'number' },
          { name: 'last_sent_at', type: 'date' },
          { name: 'last_eligible_at', type: 'date' },
          { name: 'stopped', type: 'bool' },
          { name: 'stop_reason', type: 'text' },
          { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
          { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
        ],
        indexes: [
          'CREATE UNIQUE INDEX idx_retomada_state_conv ON retomada_state (conversation)',
          'CREATE INDEX idx_retomada_state_account ON retomada_state (account_id)',
        ],
      })
      app.save(state)
    }
  },
  (app) => {
    try {
      app.delete(app.findCollectionByNameOrId('retomada_state'))
    } catch (_) {}
    try {
      app.delete(app.findCollectionByNameOrId('retomada_drafts'))
    } catch (_) {}
    try {
      const convs = app.findCollectionByNameOrId('conversations')
      for (const fname of ['retomada_step', 'retomada_last_sent_at', 'retomada_status']) {
        try {
          convs.fields.removeByName(fname)
        } catch (_) {}
      }
      app.save(convs)
    } catch (_) {}
  },
)
