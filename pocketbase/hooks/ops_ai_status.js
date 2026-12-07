// PRONTIDÃO DA IA — SOMENTE LEITURA
// GET /backend/v1/ops/ai-status?token=...
// Mostra, sem alterar nada: qual agente o código realmente chama, quantas
// fichas de memória clínica existem por status, quantas conversas têm IA
// ligada, o estado do kill-switch e a configuração de horário.
routerAdd('GET', '/backend/v1/ops/ai-status', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  var out = {
    agents: [],
    knowledge_base: {},
    conversations: {},
    settings: {},
    templates: 0,
    business_hours: [],
  }

  // 1. Agentes cadastrados
  try {
    var ags = $app.findRecordsByFilter('ai_agents', '', '-updated', 20, 0)
    for (var i = 0; i < ags.length; i++) {
      out.agents.push({
        id: ags[i].id,
        slug: ags[i].getString('slug'),
        name: ags[i].getString('name'),
        prompt_chars: (ags[i].getString('system_prompt') || '').length,
        documents: ags[i].getString('documents') || '',
        updated: ags[i].getString('updated'),
      })
    }
  } catch (err0) {
    out.agents_error = String(err0)
  }

  // 2. Memória clínica (knowledge_base) por status
  try {
    var all = $app.findRecordsByFilter('knowledge_base', '', '-created', 500, 0)
    var byStatus = {}
    var byCategory = {}
    var origens = {}
    for (var k = 0; k < all.length; k++) {
      var st = all[k].getString('status') || '(vazio)'
      byStatus[st] = (byStatus[st] || 0) + 1
      var cat = all[k].getString('categoria') || '(sem categoria)'
      byCategory[cat] = (byCategory[cat] || 0) + 1
      var og = all[k].getString('origem') || '(vazio)'
      origens[og] = (origens[og] || 0) + 1
    }
    out.knowledge_base = {
      total: all.length,
      por_status: byStatus,
      por_categoria: byCategory,
      por_origem: origens,
    }
  } catch (err1) {
    out.knowledge_base = { error: String(err1) }
  }

  // 3. Conversas: quantas com IA ligada / quantas existem
  try {
    var totalConv = 0
    try {
      totalConv = $app.countRecords('conversations', '', {})
    } catch (_) {}
    var comIa = $app.findRecordsByFilter('conversations', 'ai_enabled = true', '-updated', 50, 0)
    out.conversations = {
      total: totalConv,
      com_ia_ligada: comIa.length,
      detalhe: [],
    }
    for (var c = 0; c < comIa.length && c < 20; c++) {
      out.conversations.detalhe.push({
        jid: comIa[c].getString('remote_jid'),
        agent_id: comIa[c].getString('ai_agent_id'),
        archived: comIa[c].getBool('archived'),
      })
    }
  } catch (err2) {
    out.conversations = { error: String(err2) }
  }

  // 4. Configurações de automação da conta
  try {
    var st2 = $app.findRecordsByFilter('care_alert_settings', '', '-updated', 5, 0)
    for (var s = 0; s < st2.length; s++) {
      out.settings[st2[s].getString('account_id') || st2[s].id] = {
        automacoes_pausadas: st2[s].getBool('global_automations_paused'),
        pausado_em: st2[s].getString('global_automations_paused_at'),
        pausado_por: st2[s].getString('global_automations_paused_by'),
        ia_fora_horario: st2[s].getBool('after_hours_enabled'),
        plantao_fim_de_semana: st2[s].getBool('plantao_fim_de_semana'),
        lembretes: st2[s].getBool('reminders_enabled'),
        recall: st2[s].getBool('recall_enabled'),
      }
    }
  } catch (err3) {
    out.settings_error = String(err3)
  }

  // 5. Modelos de mensagem e horários
  try {
    out.templates = $app.countRecords('message_templates', '', {})
  } catch (_) {}
  try {
    var bh = $app.findRecordsByFilter('business_hours', '', '+created', 30, 0)
    for (var b = 0; b < bh.length; b++) {
      out.business_hours.push({
        weekday: bh[b].get('weekday'),
        open: bh[b].getString('open_time'),
        close: bh[b].getString('close_time'),
        enabled: bh[b].get('enabled'),
      })
    }
  } catch (_) {}

  return e.json(200, out)
})
