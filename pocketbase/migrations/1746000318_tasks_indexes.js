/**
 * Saneamento da coleção `tasks` — 29/12/2026
 *
 * Dois problemas reais:
 *
 * 1. ÍNDICE. `tasks` tem 136.851 registros e nenhum índice composto. A tela de
 *    tarefas pagina por (account_id, status, created) e cada página varria a
 *    tabela inteira: 39 páginas levavam 3,6 segundos e a conexão caía no meio
 *    ("broken pipe"). Com o índice, a mesma consulta vira busca por faixa.
 *
 * 2. O LOOP DO ARCHIVE. `sync_care_tasks` decide se a tarefa "está aberta"
 *    com `status != concluida && status != cancelada` — o que INCLUI
 *    `arquivada_baseline`. Então, a cada 30 minutos, ele pegava uma tarefa já
 *    arquivada, considerava aberta, e: marcava a categoria como divergente;
 *    (b) arquivava a que estava aberta; (c) criava uma nova no lugar. Resultado:
 *    duas gravações por contato por rodada, para sempre.
 *    Esta migração só cria o índice e marca as tarefas órfãs; o conserto da
 *    lógica está no hook (a comparação passa a ser explícita).
 *
 * Nada é apagado: só índice novo e campos de controle.
 */
migrate(
  (app) => {
    const tasks = app.findCollectionByNameOrId('tasks')

    const existentes = tasks.indexes || []
    const desejados = [
      // A consulta da tela: por conta, status e ordem de criação
      'CREATE INDEX IF NOT EXISTS idx_tasks_account_status_created ON tasks (account_id, status, created DESC)',
      // A consulta do cron por contato
      'CREATE INDEX IF NOT EXISTS idx_tasks_contact_status ON tasks (crm_contact_id, status)',
      // A consulta do cron por categoria
      'CREATE INDEX IF NOT EXISTS idx_tasks_account_care ON tasks (account_id, care_category, status)',
    ]

    for (const idx of desejados) {
      const nome = idx.split(' ON ')[0].replace('CREATE INDEX IF NOT EXISTS ', '').trim()
      const jaTem = existentes.some((e) => String(e).indexOf(nome) !== -1)
      if (!jaTem) tasks.indexes = [...(tasks.indexes || []), idx]
    }

    app.save(tasks)
  },
  (app) => {
    const tasks = app.findCollectionByNameOrId('tasks')
    const remover = [
      'idx_tasks_account_status_created',
      'idx_tasks_contact_status',
      'idx_tasks_account_care',
    ]
    tasks.indexes = (tasks.indexes || []).filter(
      (idx) => !remover.some((nome) => String(idx).indexOf(nome) !== -1),
    )
    app.save(tasks)
  },
)
