/// <reference path="../pb_data/types.d.ts" />
// 1746000313 — Fila do Dia: dívida de tasks + coleção de error reports + KB.
//
// 1) tasks: fechar (status='arquivada_baseline', padronizado por crm_care_service
//    no baseline antigo) as tarefas com 30+ dias sem atualizar em status órfão
//    (resolvida_auto e pendente sem vinculação a contato — nada de hoje/recente,
//    nunca toca em concluida/cancelada nem em task < 30 dias).
//    IDEMPOTENTE: só seleciona o que ainda está no status órfão.
// 2) error_reports: coleção única e padronizada para o relato de erro do
//    ErrorBoundary (o hook ops_error_report.js passa a GRAVAR nela, além do log),
//    com regras que só permitem create via hook — leitura via painel Admin.
// 3) knowledge_base: índice para sort=-created (o 400 "Something went wrong"
//    vem do sort em created sobre uma coleção com 400+ fichas, consultada sem
//    filtro em todas as telas; com o índice a consulta passa a ser O(log n)).

migrate(
  (app) => {
    // ---------- 1) Dívida de tarefas antigas ----------
    const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().replace('T', ' ')

    // a) resolvida_auto antigas → arquivada_baseline (fecha a dívida sem apagar nada)
    const orfas = app.findRecordsByFilter(
      'tasks',
      'updated < {:cutoff} && status = "resolvida_auto"',
      '',
      0,
      0,
      { cutoff },
    )
    let arquivadasResolvidas = 0
    for (const r of orfas) {
      r.set('status', 'arquivada_baseline')
      app.saveNoValidate(r)
      arquivadasResolvidas++
    }

    // b) pendentes antigas SEM contato vinculado → arquivada_baseline (órfãs)
    const pendentesOrfas = app.findRecordsByFilter(
      'tasks',
      'updated < {:cutoff} && status = "pendente" && crm_contact_id = ""',
      '',
      0,
      0,
      { cutoff },
    )
    let arquivadasPendentesOrfas = 0
    for (const r of pendentesOrfas) {
      r.set('status', 'arquivada_baseline')
      app.saveNoValidate(r)
      arquivadasPendentesOrfas++
    }

    console.log(
      '[migrate 1746000313] tasks arquivadas: ' +
        arquivadasResolvidas +
        ' resolvida_auto + ' +
        arquivadasPendentesOrfas +
        ' pendentes órfãs',
    )

    // ---------- 2) Coleção error_reports ----------
    let col = null
    try {
      col = app.findCollectionByNameOrId('error_reports')
    } catch (_) {}

    if (!col) {
      col = new Collection({
        name: 'error_reports',
        type: 'base',
        listRule: null, // só superuser/admin lê (pelo painel)
        viewRule: null,
        createRule: null, // ninguém cria via API pública — só o hook (psp_token)
        updateRule: null,
        deleteRule: null,
        fields: [
          { name: 'error_id', type: 'text', required: false },
          { name: 'route', type: 'text', required: false },
          { name: 'message', type: 'text', required: false },
          { name: 'stack', type: 'text', required: false },
          { name: 'component_stack', type: 'text', required: false },
          { name: 'user_agent', type: 'text', required: false },
          // autodate: sem estes campos a coluna "created" não existe no SQLite
          // e o índice idx_error_reports_created falha ("no such column").
          { name: 'created', type: 'autodate', onCreate: true },
          { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
        ],
        indexes: [
          'CREATE INDEX idx_error_reports_created ON error_reports (created)',
          'CREATE INDEX idx_error_reports_error_id ON error_reports (error_id)',
        ],
      })
      app.save(col)
      console.log('[migrate 1746000313] coleção error_reports criada')
    }

    // ---------- 3) Índices da knowledge_base ----------
    const kb = app.findCollectionByNameOrId('knowledge_base')
    const idxs = kb.indexes || []
    const wantCreated = 'CREATE INDEX idx_kb_created ON knowledge_base (created)'
    const wantAccount = 'CREATE INDEX idx_kb_account ON knowledge_base (account_id, status)'
    let changed = false
    if (!idxs.some((i) => i.includes('idx_kb_created'))) {
      idxs.push(wantCreated)
      changed = true
    }
    if (!idxs.some((i) => i.includes('idx_kb_account'))) {
      idxs.push(wantAccount)
      changed = true
    }
    if (changed) {
      // JSVM: campo de coleção não aceita .set() — atribuição direta.
      kb.indexes = JSON.stringify(idxs)
      app.save(kb)
      console.log('[migrate 1746000313] índices adicionados à knowledge_base')
    }
  },
  (app) => {
    // Down: remove índices; NÃO remove a coleção (pode ter relatórios reais)
    try {
      const kb = app.findCollectionByNameOrId('knowledge_base')
      const idxs = (kb.indexes || []).filter(
        (i) => !i.includes('idx_kb_created') && !i.includes('idx_kb_account'),
      )
      // JSVM: campo de coleção não aceita .set() — atribuição direta.
      kb.indexes = JSON.stringify(idxs)
      app.save(kb)
    } catch (_) {}
  },
)
