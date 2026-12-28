/// <reference path="../pb_data/types.d.ts" />
/**
 * 1746000309_desarmar_teste_ia_fabiana.js
 *
 * DESARME do teste controlado da IA Fabiana (segurança da paciente real
 * Elizabeth — remote_jid 553197455649@s.whatsapp.net). A IA test mode ficou
 * ARMADA numa conversa de paciente real (v0.0.445).
 *
 * 1) Desliga o MODO DE TESTE (sync_state key ai_test_mode): enabled=false,
 *    jids=[], last_status='off'. É exatamente o formato que
 *    cron_ai_delayed_response.js lê (procura '"enabled":true' no details) —
 *    gravar '"enabled":false' desarma o gatilho.
 *
 * 2) Na conversa 553197455649@s.whatsapp.net: ai_enabled=false e
 *    ai_agent_id='' (limpa o vínculo). Defensivamente, NÃO toca em nenhuma
 *    outra conversa.
 *
 * 3) O agente ai_agents (72ooilj4tqhxka2) NÃO é desativado aqui? Não — para
 *    garantir que nenhuma resposta automática saia, ele é DESATIVADO
 *    (active=false). Reativá-lo é uma decisão humana do Dr. Caio (painel
 *    Agentes), porque o agente foi criado por ele.
 *
 * GARANTIAS: kill-switch global (care_alert_settings
 * global_automations_paused=true) permanece INTOCADO; nenhuma mensagem é
 * enviada por esta migration; nenhum registro é apagado. Idempotente.
 */
migrate(
  (app) => {
    var JID_TESTE = '553197455649@s.whatsapp.net'
    var AGENTE_ID = '72ooilj4tqhxka2'

    // ---- 1) Desligar o modo de teste (ai_test_mode) ----
    var estado = null
    try {
      estado = app.findFirstRecordByFilter('sync_state', 'key = "ai_test_mode"')
    } catch (e1) {
      estado = null
    }
    if (estado) {
      var bruto = String(estado.get('details') || '')
      var jaDesarmado =
        bruto.indexOf('"enabled":true') === -1 && bruto.indexOf('"enabled": true') === -1
      if (jaDesarmado && estado.getString('last_status') === 'off') {
        console.log('[1746000309] ai_test_mode já desarmado — nada a fazer')
      } else {
        estado.set(
          'details',
          JSON.stringify({
            enabled: false,
            jids: [],
            expires_at: '',
            motivo: 'desarmado v0.0.446 — paciente real não pode receber IA',
          }),
        )
        estado.set('last_status', 'off')
        estado.set('last_sync', new Date().toISOString())
        estado.set('last_error', '')
        try {
          app.save(estado)
          console.log('[1746000309] MODO TESTE DESARMADO (ai_test_mode enabled=false)')
        } catch (e2) {
          console.log('[1746000309] falha ao desarmar ai_test_mode: ' + e2)
        }
      }
    } else {
      console.log('[1746000309] ai_test_mode não existe (nunca ligado) — ok')
    }

    // ---- 2) Desligar a IA na conversa de teste (paciente real) ----
    var conv = null
    try {
      conv = app.findFirstRecordByFilter('conversations', 'remote_jid = {:j}', '', 1, 0, {
        j: JID_TESTE,
      })
    } catch (e3) {
      conv = null
    }
    if (conv) {
      var mudou = false
      if (conv.getBool('ai_enabled')) {
        conv.set('ai_enabled', false)
        mudou = true
      }
      if (conv.getString('ai_agent_id') !== '') {
        conv.set('ai_agent_id', '')
        mudou = true
      }
      if (mudou) {
        try {
          app.save(conv)
          console.log(
            '[1746000309] conversa ' +
              JID_TESTE +
              ': ai_enabled=false, ai_agent_id="" (id ' +
              conv.id +
              ')',
          )
        } catch (e4) {
          console.log('[1746000309] falha ao desligar IA na conversa: ' + e4)
        }
      } else {
        console.log('[1746000309] conversa ' + JID_TESTE + ' já sem IA — nada a fazer')
      }
    } else {
      console.log('[1746000309] conversa de teste não encontrada — ok')
    }

    // ---- 3) Desativar o agente Fabiana criado para o teste ----
    // Motivo: com active=false nenhuma resposta automática sai nem se alguém
    // re-ligar ai_enabled por engano. Reativação é manual (painel Agentes).
    var agente = null
    try {
      agente = app.findRecordById('ai_agents', AGENTE_ID)
    } catch (e5) {
      try {
        agente = app.findFirstRecordByFilter('ai_agents', 'name = "Fabiana"', '-created', 1, 0)
      } catch (e6) {
        agente = null
      }
    }
    if (agente) {
      if (agente.getBool('active')) {
        agente.set('active', false)
        try {
          app.save(agente)
          console.log('[1746000309] agente Fabiana DESATIVADO (active=false): ' + agente.id)
        } catch (e7) {
          console.log('[1746000309] falha ao desativar agente: ' + e7)
        }
      } else {
        console.log('[1746000309] agente Fabiana já inativo: ' + agente.id)
      }
    } else {
      console.log('[1746000309] agente Fabiana não encontrado — ok')
    }
  },
  (app) => {
    // Down: volta ao estado v0.0.445 EXATAMENTE como estava (replicando o up da
    // 1746000308), porque este down é um rollback consciente do desarme — só
    // faz sentido ser executado manualmente se o Dr. Caio pedir o teste de
    // volta. Nada é apagado; kill-switch continua intocado.
    try {
      var estado = app.findFirstRecordByFilter('sync_state', 'key = "ai_test_mode"')
      if (estado) {
        var expira = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
        estado.set(
          'details',
          JSON.stringify({
            enabled: true,
            jids: ['553197455649@s.whatsapp.net'],
            expires_at: expira,
            motivo: 'rollback down 1746000309 — teste rearmado manualmente',
          }),
        )
        estado.set('last_status', 'on')
        app.save(estado)
      }
    } catch (d1) {}
    try {
      var conv = app.findFirstRecordByFilter('conversations', 'remote_jid = {:j}', '', 1, 0, {
        j: '553197455649@s.whatsapp.net',
      })
      if (conv) {
        conv.set('ai_enabled', true)
        conv.set('ai_agent_id', '72ooilj4tqhxka2')
        app.save(conv)
      }
    } catch (d2) {}
    try {
      var ag = app.findRecordById('ai_agents', '72ooilj4tqhxka2')
      ag.set('active', true)
      app.save(ag)
    } catch (d3) {}
  },
)
