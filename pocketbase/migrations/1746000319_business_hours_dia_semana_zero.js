/// Corrige HTTP 400 em POST/PATCH business_hours com dia_semana=0 (domingo).
/// O PocketBase trata o valor numérico 0 como "em branco" em campos number
/// required ("validation_required: Cannot be blank"), bloqueando o salvamento
/// do domingo pela tela /integracoes. Remove o required (o valor continua
/// limitado por min=0/max=6), sem alterar tipo nem hooks.
migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('business_hours')
    const field = col.fields.getByName('dia_semana')
    if (!field) {
      throw new Error('campo dia_semana não encontrado em business_hours')
    }
    field.required = false
    field.min = 0
    field.max = 6
    app.save(col)
  },
  (app) => {
    const col = app.findCollectionByNameOrId('business_hours')
    const field = col.fields.getByName('dia_semana')
    if (!field) {
      throw new Error('campo dia_semana não encontrado em business_hours')
    }
    field.required = true
    field.min = 0
    field.max = 6
    app.save(col)
  },
)
