// PANORAMA DA OPERAÇÃO — GET /backend/v1/ops/panorama?token=...
// Conta o que existe em cada coleção que sustenta o controle da clínica.
// Somente leitura. countRecords sem filtro (com filtro falha neste JSVM).
routerAdd('GET', '/backend/v1/ops/panorama', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  var COLECOES = [
    'crm_contacts',
    'conversations',
    'whatsapp_messages',
    'appointments',
    'tasks',
    'payments',
    'waitlist',
    'satisfaction_surveys',
    'care_alerts',
    'care_followup_rules',
    'care_followup_thresholds',
    'care_silence_periods',
    'message_templates',
    'quick_replies',
    'business_hours',
    'knowledge_base',
    'ai_agents',
  ]

  var out = { contagens: {}, erros: [] }
  for (var i = 0; i < COLECOES.length; i++) {
    var nome = COLECOES[i]
    try {
      out.contagens[nome] = $app.countRecords(nome)
    } catch (err) {
      out.contagens[nome] = -1
      out.erros.push(nome + ': ' + String(err).substring(0, 80))
    }
  }

  // Amostra de agendamentos para ver se estão em uso
  try {
    var ags = $app.findRecordsByFilter('appointments', '', '-created', 5, 0)
    out.ultimos_agendamentos = ags.map(function (a) {
      return { criado: String(a.get('created')).substring(0, 16), status: a.getString('status') }
    })
  } catch (_) {}

  // Amostra de tarefas
  try {
    var ts = $app.findRecordsByFilter('tasks', '', '-created', 5, 0)
    out.ultimas_tarefas = ts.map(function (t) {
      return {
        criado: String(t.get('created')).substring(0, 16),
        status: t.getString('status'),
        titulo: t.getString('title').substring(0, 40),
      }
    })
  } catch (_) {}

  return e.json(200, out)
})
