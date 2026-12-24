// Marcador da rodada v0.0.433: diagnóstico do mirror e do /conversas.
// Nenhuma alteração de comportamento — o hook-set v0.0.432 já está no repo e
// foi levado ao servidor por deploy_backend nesta rodada (whatsapp_mirror_conciliacao.js
// mantém POST /backend/v1/ops/mirror-run-once e GET /ops/mirror-status).
export const MIRROR_HOOK_SET_VERSION = '0.0.432'
