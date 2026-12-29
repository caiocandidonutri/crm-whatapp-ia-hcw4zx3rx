/// <reference path="../pb_data/types.d.ts" />

// v0.0.457 — Arquivamento das tarefas pendentes antigas (fechamento de ano / Dr. Caio)
//
// Pedido: "iniciar o ano sem pendências". As ÚNICAS pendências ativas reais são
// as de contato pós-consulta dos pacientes atendidos entre 09 e 18/dez
// (fila de contato pós 10 dias => tarefas criadas a partir de 19/dez/2026).
//
// REGRA (idempotente, nada é apagado):
//   - ARQUIVA: tasks com status 'pendente' ou 'em_andamento' criadas ANTES de 19/dez/2026.
//     Viram 'arquivada_baseline' (mesmo status da limpeza anterior — nunca tocar em
//     concluida/cancelada/resolvida_auto).
//   - PRESERVA: tasks criadas a partir de 19/dez/2026 (janela pós-consulta 09-18/dez).
//   - Trilha de auditoria em baseline_snapshots (LGPD: só metadados, nenhum conteúdo).
//   - Reexecutar a migration não faz nada (filtro já não encontra nada).

migrate(
  (app) => {
    var cutoff = '2026-12-19 00:00:00.000Z'
    var reason = 'arquivamento_fim_de_ano_2026'

    var stale = app.findRecordsByFilter(
      'tasks',
      "(status = 'pendente' || status = 'em_andamento') && created < {:cutoff}",
      '-created',
      100000,
      0,
      { cutoff: cutoff },
    )

    var archived = 0
    var snapCol = app.findCollectionByNameOrId('baseline_snapshots')

    for (var i = 0; i < stale.length; i++) {
      var t = stale[i]
      var oldStatus = t.getString('status')
      if (oldStatus !== 'pendente' && oldStatus !== 'em_andamento') continue

      t.set('status', 'arquivada_baseline')
      app.save(t)
      archived++

      try {
        var snap = new Record(snapCol)
        snap.set('account_id', t.getString('account_id'))
        snap.set('collection_name', 'tasks')
        snap.set('record_id', t.getId())
        snap.set('field', 'status')
        snap.set('old_value', oldStatus)
        snap.set('reason', reason)
        app.save(snap)
      } catch (snapErr) {
        console.log(
          '[v0.0.457] falha ao gravar trilha para task ' + t.getId() + ': ' + String(snapErr),
        )
      }
    }

    console.log(
      '[v0.0.457] arquivamento de pendências antigas concluído: ' +
        archived +
        ' tarefas (cutoff ' +
        cutoff +
        ')',
    )
  },
  (app) => {
    // Down: restaura exatamente o que esta migration arquivou (pela trilha, pelo motivo).
    var reason = 'arquivamento_fim_de_ano_2026'
    var snaps = []
    try {
      snaps = app.findRecordsByFilter(
        'baseline_snapshots',
        'reason = {:r} && field = "status"',
        '-created',
        100000,
        0,
        {
          r: reason,
        },
      )
    } catch (_) {
      return
    }

    for (var i = 0; i < snaps.length; i++) {
      var s = snaps[i]
      if (s.getString('collection_name') !== 'tasks') continue
      try {
        var t = app.findRecordById('tasks', s.getString('record_id'))
        if (t.getString('status') === 'arquivada_baseline') {
          t.set('status', s.getString('old_value'))
          app.save(t)
        }
      } catch (_) {
        // tarefa pode não existir mais — ignorar
      }
    }
  },
)
