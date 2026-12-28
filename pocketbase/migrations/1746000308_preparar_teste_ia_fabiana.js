/// <reference path="../pb_data/types.d.ts" />
/**
 * 1746000308_preparar_teste_ia_fabiana.js
 *
 * Preparação do TESTE CONTROLADO da IA Fabiana (pedido do Dr. Caio):
 * responder automaticamente a UM ÚNICO contato de teste, com o kill-switch
 * global PERMANECENDO PAUSADO (nada muda em care_alert_settings).
 *
 * 1) Ativa o agente "Fabiana" criado pelo usuário às 21h44 de 28/12
 *    (ai_agents id 72ooilj4tqhxka2, conta u2cbx6yw2gm0ook) — active=true.
 *    O prompt NÃO é mexido aqui (vive em ai_agents E no agente nativo
 *    $ai.agents.define slug 'fabiana-ia'; nada de prompt muda nesta rodada).
 *
 * 2) Vincula a IA SOMENTE à conversa remote_jid 553197455649@s.whatsapp.net
 *    (conversations id 0lj4ilzq6zkxlpf): ai_enabled=true + ai_agent_id do
 *    agente. Defensivamente, DESLIGA ai_enabled em qualquer OUTRA conversa
 *    que aponte para este mesmo agente (não existe nenhuma hoje — no-op).
 *
 * 3) Liga o MODO DE TESTE (sync_state key ai_test_mode, mecanismo já lido
 *    por cron_ai_delayed_response.js antes do kill-switch): enabled=true,
 *    jids=[JID de teste], expires_at = agora + 24h. Com isso a IA responde
 *    SOMENTE a este JID mesmo com automações globais pausadas. Nada acontece
 *    até o contato mandar mensagem; nenhuma mensagem é enviada por aqui.
 *
 * SEM envio, SEM tocar no kill-switch, SEM apagar nada, infra do Mentor
 * intocada. Idempotente (pode rodar de novo sem duplicar nada).
 */
migrate(
  (app) => {
    var JID_TESTE = '553197455649@s.whatsapp.net'
    var AGENTE_ID = '72ooilj4tqhxka2'

    // ---- 1) Ativar o agente "Fabiana" (id conhecido; fallback por nome) ----
    var agente = null
    try {
      agente = app.findRecordById('ai_agents', AGENTE_ID)
    } catch (e0) {
      try {
        agente = app.findFirstRecordByFilter('ai_agents', 'name = "Fabiana"', '-created', 1, 0)
      } catch (e1) {
        console.log('[1746000308] agente Fabiana não encontrado: ' + e1)
      }
    }
    if (agente) {
      AGENTE_ID = agente.id
      if (!agente.getBool('active')) {
        agente.set('active', true)
        try {
          app.save(agente)
          console.log('[1746000308] agente Fabiana ativado (active=true): ' + agente.id)
        } catch (e2) {
          console.log('[1746000308] falha ao ativar agente: ' + e2)
        }
      } else {
        console.log('[1746000308] agente Fabiana já ativo: ' + agente.id)
      }
    }

    // ---- 2) Vincular a IA apenas à conversa de teste ----
    var convTeste = null
    try {
      convTeste = app.findFirstRecordByFilter('conversations', 'remote_jid = {:j}', '', 1, 0, {
        j: JID_TESTE,
      })
    } catch (e3) {
      console.log('[1746000308] conversa de teste não encontrada: ' + e3)
    }
    if (convTeste) {
      var mudou = false
      if (!convTeste.getBool('ai_enabled')) {
        convTeste.set('ai_enabled', true)
        mudou = true
      }
      if (AGENTE_ID && convTeste.getString('ai_agent_id') !== AGENTE_ID) {
        convTeste.set('ai_agent_id', AGENTE_ID)
        mudou = true
      }
      if (mudou) {
        try {
          app.save(convTeste)
          console.log('[1746000308] IA vinculada à conversa de teste: ' + convTeste.id)
        } catch (e4) {
          console.log('[1746000308] falha ao vincular conversa de teste: ' + e4)
        }
      } else {
        console.log('[1746000308] conversa de teste já vinculada: ' + convTeste.id)
      }
    }

    // Defensivo: nenhuma OUTRA conversa pode ficar com esta IA ligada
    var outras = []
    try {
      outras = app.findRecordsByFilter(
        'conversations',
        'ai_enabled = true && remote_jid != {:j}',
        '',
        200,
        0,
        { j: JID_TESTE },
      )
    } catch (e5) {
      outras = []
    }
    for (var o = 0; o < outras.length; o++) {
      var c = outras[o]
      if (AGENTE_ID && c.getString('ai_agent_id') !== AGENTE_ID) continue
      c.set('ai_enabled', false)
      try {
        app.save(c)
        console.log('[1746000308] IA desligada em conversa fora do teste: ' + c.id)
      } catch (e6) {
        console.log('[1746000308] falha ao desligar conversa ' + c.id + ': ' + e6)
      }
    }

    // ---- 3) Modo de teste ON por 24h, só para o JID de teste ----
    var expira = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
    var details = JSON.stringify({
      enabled: true,
      jids: [JID_TESTE],
      expires_at: expira,
      motivo: 'teste controlado v0.0.445 — Fabiana só para o JID de teste',
    })
    var estado = null
    try {
      estado = app.findFirstRecordByFilter('sync_state', 'key = "ai_test_mode"')
    } catch (e7) {
      estado = null
    }
    if (!estado) {
      var col = app.findCollectionByNameOrId('sync_state')
      estado = new Record(col)
      estado.set('key', 'ai_test_mode')
    }
    estado.set('details', details)
    estado.set('last_status', 'on')
    estado.set('last_sync', new Date().toISOString())
    estado.set('last_error', '')
    try {
      app.save(estado)
      console.log('[1746000308] MODO TESTE ligado até ' + expira + ' para ' + JID_TESTE)
    } catch (e8) {
      console.log('[1746000308] falha ao gravar ai_test_mode: ' + e8)
    }
  },
  (app) => {
    // Down: apenas desliga o modo de teste e o vinculo da conversa de teste —
    // não apaga registros (regra do contrato: nada é apagado).
    try {
      var estado = app.findFirstRecordByFilter('sync_state', 'key = "ai_test_mode"')
      if (estado) {
        estado.set(
          'details',
          JSON.stringify({ enabled: false, jids: [], expires_at: '', motivo: 'down 1746000308' }),
        )
        estado.set('last_status', 'off')
        app.save(estado)
      }
    } catch (e1) {}
    try {
      var conv = app.findFirstRecordByFilter('conversations', 'remote_jid = {:j}', '', 1, 0, {
        j: '553197455649@s.whatsapp.net',
      })
      if (conv && conv.getBool('ai_enabled')) {
        conv.set('ai_enabled', false)
        app.save(conv)
      }
    } catch (e2) {}
    // active do agente fica true (ativação é benéfica e o agente é do usuário).
  },
)
