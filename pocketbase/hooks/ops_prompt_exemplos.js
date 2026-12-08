// ROTA DESATIVADA (era temporaria, usada uma unica vez em 2026-12-08 para
// injetar o bloco de exemplos reais no prompt da Fabiana).
// Mantida apenas como stub: NAO altera nada. O arquivo nao sai do pod quando
// apagado do repositorio, entao ele precisa existir e ser inofensivo.
routerAdd('POST', '/backend/v1/ops/prompt-exemplos', (e) => {
  return e.json(410, { erro: 'rota desativada', nota: 'exemplos ja foram injetados no prompt' })
})
