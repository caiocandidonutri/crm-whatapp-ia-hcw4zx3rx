// TESTA A LEITURA DO MODO DE TESTE COMO O CRON FAZ
// GET /backend/v1/ops/teste-leitura-modo?token=...
// Reproduz exatamente o lerModoTeste() do cron e mostra o que ele devolve.
routerAdd('GET', '/backend/v1/ops/teste-leitura-modo', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var out = {}

  var rec = null
  try {
    rec = $app.findFirstRecordByFilter('sync_state', 'key = "ai_test_mode"')
  } catch (err) {
    return e.json(200, { erro_busca: String(err) })
  }
  if (!rec) return e.json(200, { encontrou_registro: false })

  // Como o campo está armazenado
  out.tipo_do_campo = typeof rec.get('details')
  var bruto = rec.get('details')
  out.bruto_string = String(bruto).substring(0, 300)

  // Tenta JSON.parse (como o cron faz)
  var d = null
  try {
    if (typeof bruto === 'string') {
      d = JSON.parse(bruto)
    } else {
      d = bruto
    }
  } catch (errP) {
    out.erro_json_parse = String(errP)
  }
  out.parse_ok = !!d
  if (d) {
    out.enabled = d.enabled
    out.jids = d.jids
    out.expires_at = d.expires_at
  }

  // Tenta por regex (alternativa)
  var s = String(bruto)
  out.regex_enabled_true = s.indexOf('"enabled":true') !== -1 || s.indexOf('"enabled": true') !== -1
  var mj = s.match(/[0-9]{12,13}@s\.whatsapp\.net/g)
  out.regex_jids = mj
  var me = s.match(/"expires_at"\s*:\s*"([^"]+)"/)
  out.regex_expira = me ? me[1] : null

  // Simula o veredito do cron
  var jidAlvo = '553599716747@s.whatsapp.net'
  out.cron_diria_alvo_de_teste =
    out.regex_enabled_true && out.regex_jids && out.regex_jids.indexOf(jidAlvo) !== -1

  return e.json(200, out)
})
