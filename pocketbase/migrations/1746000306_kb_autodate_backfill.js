// Backfill: as fichas antigas da knowledge_base ficaram com created/updated
// vazios (autodate só preenche no create/save seguinte). Preenche os vazios
// com approved_at (ficha aprovada) ou um timestamp fixo da migration, para a
// ordenação da /memoria ficar estável e determinística. Idempotente.
migrate((app) => {
  var vazioBackfill = '2026-12-28 20:30:00.000Z'
  var recs = app.findRecordsByFilter('knowledge_base', '', '-approved_at', 500, 0)
  for (var i = 0; i < recs.length; i++) {
    var r = recs[i]
    var createdVazio = r.getString('created') === ''
    var updatedVazio = r.getString('updated') === ''
    if (!createdVazio && !updatedVazio) continue
    var ref = r.getString('approved_at')
    if (ref === '') ref = vazioBackfill
    if (createdVazio) r.set('created', ref)
    if (updatedVazio) r.set('updated', ref)
    app.save(r)
  }
})
