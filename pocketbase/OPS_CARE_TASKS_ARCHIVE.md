# Ops — Arquivamento de care tasks (FALHA 4)

Status: EXECUTADO em 2026-12-21.

- Migration: `1740000220_care_tasks_archive_apply.js` (idempotente, soft-archive,
  status='arquivada_baseline', sem delete).
- Critério: contato + conversa + categoria (duplicatas) e concluídas antigas
  (> 30 dias com completed_at), conforme contagem aprovada (1740000219).
- Rota manual de fallback: `POST /backend/v1/ops/care-tasks/archive-prep`
  (`ops_care_tasks_archive_prep.js`, X-CRM-Token, dry-run por default;
  `?apply=true` só em emergência).
- Progresso/totais em `sync_state` key `care_tasks_archive_apply_v1`
  (status=done, archived_duplicates=6, archived_old_completed=111435).

NÃO re-executar o arquivamento. NÃO criar migration nova.
