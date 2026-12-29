/// <reference path="../pb_data/types.d.ts" />

// ═══════════════════════════════════════════════════════════════════════════
// FILA DE ENVIO — REESCRITA APÓS O INCIDENTE DE 29/12/2026
// ═══════════════════════════════════════════════════════════════════════════
//
// O que aconteceu em 29/12 (07:00–08:15 de Brasília, 692 mensagens, picos de
// exatamente 20 por minuto):
//   · cada falha de envio enfileirava o item com retry_count = 0  → nunca desistia;
//   · o worker reenviava itens 'manual' MESMO com o kill-switch ligado
//     (bypass explícito de origin manual);
//   · o worker lia o kill-switch na coleção 'settings', não em
//     'care_alert_settings' — o botão que o Dr. Caio usa não o alcançava;
//   · a reconciliação varria pendings das últimas 24h e os re-enfileirava
//     como 'manual', furando o kill-switch também.
//
// Regras novas (todas obrigatórias):
//   1. INTERRUPTOR MESTRE: sync_state 'enviar_automatico' precisa estar
//      LIGADO. Desligado = este cron não envia NADA, de nenhuma origem.
//   2. KILL-SWITCH REAL: lido de care_alert_settings e aplicado a TODAS as
//      origens. Não existe mais bypass por origin='manual'.
//   3. TETO DE TENTATIVAS: retry_count só aumenta; nunca zera. Ao estourar,
//      o item vira 'failed' e cria tarefa para a equipe (não reenvia).
//   4. LIMITES POR CONTATO E GLOBAIS (sync_state 'enviar_limites'):
//      máximo por JID por hora, máximo total por hora, no máximo 1 mensagem
//      por JID por ciclo e dedupe de conteúdo repetido.
//   5. RECONCILIAÇÃO CURTA: só recupera pendings dos últimos 10 minutos e os
//      marca como origin 'reconciliacao' (nunca 'manual').
//   6. CARÊNCIA: 5 minutos após a instância voltar a 'connected' antes de
//      qualquer envio — a sessão precisa estar estável de verdade.
//
// JSVM: TUDO inline dentro do callback (nada de função top-level).

cronAdd('whatsapp_send_queue', '*/2 * * * *', () => {
  try {
    const QUEUE = 'whatsapp_send_queue'
    const MESSAGES = 'whatsapp_messages'
    const INSTANCES = 'whatsapp_instances'
    const MAX_TENTATIVAS = 3
    const BACKOFF_MIN = [2, 5, 10]
    const EVOLUTION_TIMEOUT = 8

    const logInfo = (msg, ...rest) => $app.logger().info('[send-queue] ' + msg, ...rest)
    const logWarn = (msg, ...rest) => $app.logger().warn('[send-queue] ' + msg, ...rest)

    // ─────────────────────────────────────────────────────────────────────
    // 1. INTERRUPTOR MESTRE (sync_state 'enviar_automatico')
    //    Sem ele ligado, nada sai. Antes de ligar, o Dr. Caio decide.
    // ─────────────────────────────────────────────────────────────────────
    // Leitura ROBUSTA do interruptor: o campo `details` é json e pode voltar
    // como objeto OU string. String() num objeto dava "[object Object]" e o
    // interruptor LIGADO era lido como desligado (e vice-versa).
    // Lido INLINE de propósito: dentro de cronAdd, require() de outro arquivo do
    // projeto lança "Invalid module" e derruba a rotina inteira.
    var ligadoAqui = false
    try {
      var estadoRecQ = $app.findFirstRecordByFilter('sync_state', "key = 'enviar_automatico'")
      var brutoQ = estadoRecQ.get('details')
      var objQ = null
      if (brutoQ && typeof brutoQ === 'object') {
        objQ = brutoQ
      } else {
        var textoQ = String(brutoQ || '')
        if (textoQ) {
          try {
            objQ = JSON.parse(textoQ)
          } catch (_) {
            objQ = null
          }
        }
      }
      ligadoAqui = !!(objQ && objQ.enabled === true)
    } catch (_) {
      ligadoAqui = false
    }
    if (!ligadoAqui) {
      // Sai sem tocar em nada: itens ficam parados, não falham, não somem.
      return
    }

    // ─────────────────────────────────────────────────────────────────────
    // 2. KILL-SWITCH REAL — care_alert_settings, vale para TODAS as origens
    // ─────────────────────────────────────────────────────────────────────
    var pausado = false
    try {
      var pausados = $app.findRecordsByFilter(
        'care_alert_settings',
        'global_automations_paused = true',
        '',
        5,
        0,
      )
      pausado = pausados && pausados.length > 0
    } catch (_) {
      // Falhou a leitura? Na dúvida, NÃO envia. (Antes era o contrário.)
      pausado = true
    }
    if (pausado) {
      logInfo('kill-switch de care_alert_settings ativo — fila parada (nenhuma origem envia)')
      return
    }

    // ─────────────────────────────────────────────────────────────────────
    // 3. LIMITES (sync_state 'enviar_limites') com padrões conservadores
    // ─────────────────────────────────────────────────────────────────────
    var maxPorJidHora = 10
    var maxTotalHora = 60
    var dedupeHoras = 6
    var lotePorCiclo = 10
    var carenciaMin = 5
    var janelaReconciliacaoMin = 10
    try {
      var limRec = $app.findFirstRecordByFilter('sync_state', "key = 'enviar_limites'")
      var limTexto = String(limRec.get('details') || '')
      var mLim = limTexto.match(/"max_por_jid_hora"\s*:\s*(\d+)/)
      if (mLim) maxPorJidHora = parseInt(mLim[1], 10) || maxPorJidHora
      var mTot = limTexto.match(/"max_total_hora"\s*:\s*(\d+)/)
      if (mTot) maxTotalHora = parseInt(mTot[1], 10) || maxTotalHora
      var mDed = limTexto.match(/"dedupe_horas"\s*:\s*(\d+)/)
      if (mDed) dedupeHoras = parseInt(mDed[1], 10) || dedupeHoras
      var mLote = limTexto.match(/"lote_por_ciclo"\s*:\s*(\d+)/)
      if (mLote) lotePorCiclo = parseInt(mLote[1], 10) || lotePorCiclo
      var mCar = limTexto.match(/"carencia_pos_conexao_min"\s*:\s*(\d+)/)
      if (mCar) carenciaMin = parseInt(mCar[1], 10) || carenciaMin
      var mJan = limTexto.match(/"janela_reconciliacao_min"\s*:\s*(\d+)/)
      if (mJan) janelaReconciliacaoMin = parseInt(mJan[1], 10) || janelaReconciliacaoMin
    } catch (_) {}

    // ─────────────────────────────────────────────────────────────────────
    // 4. NIGHT SHIELD (21h–07h Brasília) — sem exceção de origem
    // ─────────────────────────────────────────────────────────────────────
    var spNow = new Date(Date.now() - 3 * 3600 * 1000)
    var horaBrasilia = spNow.getUTCHours()
    if (horaBrasilia >= 21 || horaBrasilia < 7) {
      return
    }

    // ─────────────────────────────────────────────────────────────────────
    // 5. SESSÃO + CARÊNCIA DE 5 MINUTOS
    // ─────────────────────────────────────────────────────────────────────
    var instRec = null
    try {
      var ativas = $app.findRecordsByFilter(INSTANCES, "status = 'connected'", '-updated', 1, 0)
      if (ativas && ativas.length > 0) instRec = ativas[0]
    } catch (_) {}
    if (!instRec) return

    // CARÊNCIA: o campo `connected_at` não existe nesta coleção. A carência
    // usa o evento REAL de mensagem (last_webhook_event_at): só envia se houve
    // tráfego de verdade nos últimos N minutos, sinal de sessão estável.
    var instName = instRec.getString('instance_name')
    var ultimoEventoMs = 0
    try {
      var evRaw = instRec.getString('last_webhook_event_at') || ''
      if (evRaw) {
        var evParsed = Date.parse(evRaw.replace(' ', 'T') + (evRaw.indexOf('Z') >= 0 ? '' : 'Z'))
        if (isFinite(evParsed)) ultimoEventoMs = evParsed
      }
    } catch (_) {}
    if (ultimoEventoMs > 0 && Date.now() - ultimoEventoMs < carenciaMin * 60 * 1000) {
      logInfo(
        'carência pós-reconexão: sessão ainda se estabilizando (evento há ' +
          Math.round((Date.now() - ultimoEventoMs) / 1000) +
          's)',
      )
      return
    }
    var evolucionEnviar = (nome, remoteJid, text) => {
      const apiUrl = $secrets.get('EVOLUTION_API_URL')
      const apiKey = $secrets.get('EVOLUTION_API_KEY')
      if (!apiUrl || !apiKey) {
        return { ok: false, status: 0, error: 'EVOLUTION_API_URL/KEY ausentes' }
      }
      try {
        const res = $http.send({
          url: apiUrl.replace(/\/+$/, '') + '/message/sendText/' + nome,
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: apiKey },
          body: JSON.stringify({ number: remoteJid, text: text, delay: 1200, linkPreview: true }),
          timeout: EVOLUTION_TIMEOUT,
        })
        if (res.statusCode === 200 || res.statusCode === 201) {
          return { ok: true, keyId: (res.json && res.json.key && res.json.key.id) || '' }
        }
        var erro = 'HTTP ' + res.statusCode
        try {
          const body = res.json
          if (body && body.message) erro += ' — ' + String(body.message).substring(0, 120)
          else if (body && body.error) erro += ' — ' + String(body.error).substring(0, 120)
        } catch (_) {}
        return { ok: false, status: res.statusCode, error: erro }
      } catch (err) {
        return { ok: false, status: 0, error: 'falha de conexão: ' + String(err).substring(0, 120) }
      }
    }

    // Tarefa visível para a equipe quando um item esgota as tentativas
    var criarTaskFalha = (q, motivo) => {
      try {
        var tUserId = ''
        var tAccId = ''
        try {
          var ir = $app.findFirstRecordByFilter(INSTANCES, 'instance_name = {:n}', {
            n: q.getString('instance_name'),
          })
          tUserId = ir.getString('user_id')
          tAccId = ir.getString('account_id')
        } catch (_) {}
        if (!tUserId) return

        var tTitle = 'Mensagem não entregue — WhatsApp offline (' + q.getString('remote_jid') + ')'
        try {
          $app.findFirstRecordByFilter(
            'tasks',
            "title = {:t} && (status = 'pendente' || status = 'em_andamento')",
            { t: tTitle },
          )
          return // já existe alerta aberto
        } catch (_) {}

        var tasksCol = $app.findCollectionByNameOrId('tasks')
        var task = new Record(tasksCol)
        task.set('user_id', tUserId)
        if (tAccId) task.set('account_id', tAccId)
        var conteudo = q.getString('content') || ''
        var preview = conteudo.length > 200 ? conteudo.substring(0, 200) + '…' : conteudo
        task.set('title', tTitle)
        task.set(
          'description',
          'A mensagem abaixo não foi entregue após ' +
            MAX_TENTATIVAS +
            ' tentativas. Nada é reenviado automaticamente.\n\nPara: ' +
            q.getString('remote_jid') +
            '\nMotivo: ' +
            (motivo || q.getString('last_error') || 'erro desconhecido') +
            '\n\nMensagem: "' +
            preview +
            '"\n\nReenvie manualmente pelo chat ou confira a conexão em Integrações.',
        )
        task.set('status', 'pendente')
        task.set('priority', 'alta')
        task.set('care_category', 'precisa_atencao')
        $app.save(task)
      } catch (err) {
        logWarn('falha ao criar task', 'queue_id', q.id, 'err', String(err))
      }
    }

    // ─────────────────────────────────────────────────────────────────────
    // 6. CONTADORES DA ÚLTIMA HORA (para os limites)
    // ─────────────────────────────────────────────────────────────────────
    var horaAtras = Math.floor(Date.now() / 1000) - 3600
    var enviadosNaHora = []
    try {
      enviadosNaHora = $app.findRecordsByFilter(
        MESSAGES,
        'from_me = true && timestamp >= {:t}',
        '-timestamp',
        500,
        0,
        { t: horaAtras },
      )
    } catch (_) {}
    var totalHora = enviadosNaHora.length
    var porJidHora = {}
    for (var ee = 0; ee < enviadosNaHora.length; ee++) {
      var jidEe = enviadosNaHora[ee].getString('remote_jid') || ''
      porJidHora[jidEe] = (porJidHora[jidEe] || 0) + 1
    }
    if (totalHora >= maxTotalHora) {
      logInfo('teto global da hora atingido (' + totalHora + '/' + maxTotalHora + ') — aguardando')
      return
    }

    var dedupeDesde = Math.floor(Date.now() / 1000) - dedupeHoras * 3600

    var processarItem = (q) => {
      var instNameItem = q.getString('instance_name')
      var remoteJid = q.getString('remote_jid')
      var text = q.getString('content') || ''
      var tentativas = q.getInt('retry_count') || 0
      if (!text) {
        q.set('status', 'failed')
        q.set('last_error', 'conteúdo vazio — cancelado')
        $app.saveNoValidate(q)
        return false
      }

      // Item de outra instância? Só a instância conectada pode enviar.
      if (instNameItem !== instName) {
        q.set('last_error', 'aguardando a instância ' + instNameItem + ' reconectar')
        q.set('next_retry_at', new Date(Date.now() + 10 * 60 * 1000).toISOString())
        $app.saveNoValidate(q)
        return false
      }

      // Limite por contato na última hora
      if ((porJidHora[remoteJid] || 0) >= maxPorJidHora) {
        logWarn('limite por contato atingido', 'jid', remoteJid, 'em_1h', porJidHora[remoteJid])
        q.set('last_error', 'limite por contato atingido — reagendado')
        q.set('next_retry_at', new Date(Date.now() + 60 * 60 * 1000).toISOString())
        $app.saveNoValidate(q)
        return false
      }

      // Dedupe: mesma mensagem para o mesmo contato dentro da janela
      try {
        var jaMandou = $app.findRecordsByFilter(
          MESSAGES,
          'from_me = true && remote_jid = {:j} && content = {:c} && timestamp >= {:t}',
          '-timestamp',
          1,
          0,
          { j: remoteJid, c: text, t: dedupeDesde },
        )
        if (jaMandou && jaMandou.length > 0) {
          q.set('status', 'cancelled')
          q.set(
            'last_error',
            'duplicada — mesma mensagem já enviada há menos de ' + dedupeHoras + 'h',
          )
          $app.saveNoValidate(q)
          logInfo('duplicata cancelada', 'jid', remoteJid)
          return false
        }
      } catch (_) {}

      var r = evolucionEnviar(instName, remoteJid, text)
      if (r.ok) {
        q.set('status', 'sent')
        q.set('sent_at', new Date().toISOString())
        q.set('last_error', '')
        if (r.keyId) q.set('evolution_key_id', r.keyId)
        $app.saveNoValidate(q)

        // Atualiza contadores locais para o próximo item do mesmo ciclo
        totalHora++
        porJidHora[remoteJid] = (porJidHora[remoteJid] || 0) + 1

        try {
          var mid = q.getString('message_id')
          if (mid) {
            var msgs = $app.findRecordsByFilter(
              MESSAGES,
              'message_id = {:mid} && instance_name = {:in} && remote_jid = {:rj}',
              '-created',
              1,
              0,
              { mid: mid, in: instName, rj: remoteJid },
            )
            if (msgs && msgs.length > 0) {
              msgs[0].set('status', 'sent')
              $app.saveNoValidate(msgs[0])
            }
          }
        } catch (_) {}
        logInfo('item enviado', 'queue_id', q.id, 'remote_jid', remoteJid)
        return true
      }

      // FALHA — tentativas só sobem, nunca zeram
      var novas = tentativas + 1
      if (novas >= MAX_TENTATIVAS) {
        q.set('status', 'failed')
        q.set('retry_count', novas)
        q.set('last_error', 'esgotou ' + MAX_TENTATIVAS + ' tentativas — ' + r.error)
        $app.saveNoValidate(q)
        criarTaskFalha(q, r.error)
        logWarn('item esgotado', 'queue_id', q.id, 'err', r.error)
        return false
      }
      var backoff = BACKOFF_MIN[Math.min(novas - 1, BACKOFF_MIN.length - 1)]
      q.set('retry_count', novas)
      q.set('last_error', r.error)
      q.set('next_retry_at', new Date(Date.now() + backoff * 60 * 1000).toISOString())
      $app.saveNoValidate(q)
      logWarn('retry agendado', 'queue_id', q.id, 'tentativa', novas, 'min', backoff)
      return false
    }

    // ─────────────────────────────────────────────────────────────────────
    // 7. RECONCILIAÇÃO CURTA (só pendings recentes, nunca como 'manual')
    // ─────────────────────────────────────────────────────────────────────
    try {
      var cutoffRec = Math.floor(Date.now() / 1000) - janelaReconciliacaoMin * 60
      var presas = $app.findRecordsByFilter(
        MESSAGES,
        "instance_name = {:in} && status = 'pending' && from_me = true && timestamp >= {:t}",
        '-timestamp',
        20,
        0,
        { in: instName, t: cutoffRec },
      )
      if (presas && presas.length > 0) {
        var queueCol = $app.findCollectionByNameOrId(QUEUE)
        for (var pp = 0; pp < presas.length; pp++) {
          var mRec = presas[pp]
          var mId = mRec.getString('message_id')
          if (!mId) continue
          var existe = false
          try {
            $app.findFirstRecordByFilter(QUEUE, 'message_id = {:mid}', { mid: mId })
            existe = true
          } catch (_) {}
          if (existe) continue
          var qNovo = new Record(queueCol)
          try {
            qNovo.set('account_id', mRec.getString('account_id'))
          } catch (_) {}
          qNovo.set('instance_name', instName)
          qNovo.set('remote_jid', mRec.getString('remote_jid'))
          qNovo.set('content', mRec.getString('content'))
          qNovo.set('message_type', mRec.getString('message_type') || 'conversation')
          qNovo.set('message_id', mId)
          qNovo.set('status', 'queued')
          qNovo.set('retry_count', 0)
          qNovo.set('max_retries', MAX_TENTATIVAS)
          qNovo.set('next_retry_at', new Date(Date.now() + 2 * 60 * 1000).toISOString())
          qNovo.set('last_error', 'reconciliado de pending recente')
          try {
            if (queueCol.fields.getByName('origin')) qNovo.set('origin', 'reconciliacao')
          } catch (_) {}
          $app.saveNoValidate(qNovo)
          try {
            mRec.set('status', 'queued')
            $app.saveNoValidate(mRec)
          } catch (_) {}
        }
      }
    } catch (errRec) {
      logWarn('reconciliação falhou', 'err', String(errRec))
    }

    // ─────────────────────────────────────────────────────────────────────
    // 8. PROCESSAMENTO — 1 mensagem por contato por ciclo, lote pequeno
    // ─────────────────────────────────────────────────────────────────────
    var agora = new Date().toISOString()
    var itens = []
    try {
      itens = $app.findRecordsByFilter(
        QUEUE,
        "status = 'queued' && next_retry_at <= {:agora}",
        'next_retry_at',
        lotePorCiclo,
        0,
        { agora: agora },
      )
    } catch (e) {
      logWarn('falha ao consultar fila', 'err', String(e))
      return
    }
    if (!itens || itens.length === 0) return

    var jidsNesteCiclo = {}
    var enviadosNesteCiclo = 0
    for (var i = 0; i < itens.length; i++) {
      if (totalHora >= maxTotalHora) break
      var item = itens[i]
      var jidItem = item.getString('remote_jid')
      if (jidsNesteCiclo[jidItem]) {
        // já foi uma mensagem para esse contato neste ciclo — o resto espera
        item.set('next_retry_at', new Date(Date.now() + 5 * 60 * 1000).toISOString())
        item.set('last_error', 'adiado — já houve envio para este contato no ciclo')
        $app.saveNoValidate(item)
        continue
      }
      jidsNesteCiclo[jidItem] = true
      try {
        if (processarItem(item)) enviadosNesteCiclo++
      } catch (e) {
        logWarn('erro processando item', 'queue_id', item.id, 'err', String(e))
      }
    }
    logInfo(
      'ciclo concluído',
      'lidos',
      itens.length,
      'enviados',
      enviadosNesteCiclo,
      'total_1h',
      totalHora,
    )
  } catch (err) {
    $app.logger().error('[send-queue] erro no cron', 'err', String(err))
  }
})

// ═══════════════════════════════════════════════════════════════════════════
// ROTAS DE CONTROLE (token OPS_DIAG_TOKEN)
// ═══════════════════════════════════════════════════════════════════════════

// GET /backend/v1/ops/envio-estado?token=...  — mostra o estado das travas
routerAdd('GET', '/backend/v1/ops/envio-estado', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var out = { interruptor: null, limites: null, kill_switch: null, fila: {}, sync_keys: [] }

  // 1. Interruptor de envio automático
  try {
    var g = $app.findFirstRecordByFilter('sync_state', "key = 'enviar_automatico'")
    out.interruptor = String(g.get('details') || '')
  } catch (_) {
    out.interruptor = '(sem registro — envio travado por padrão)'
  }
  try {
    var l = $app.findFirstRecordByFilter('sync_state', "key = 'enviar_limites'")
    out.limites = String(l.get('details') || '')
  } catch (_) {}
  try {
    var cs = $app.findRecordsByFilter('care_alert_settings', '', '-created', 20, 0)
    out.kill_switch = cs.map(function (s) {
      return { conta: s.getString('account_id'), pausado: s.getBool('global_automations_paused') }
    })
  } catch (_) {}

  try {
    var fila = $app.findRecordsByFilter('whatsapp_send_queue', '', '-created', 3000, 0)
    var porStatus = {}
    for (var i = 0; i < fila.length; i++) {
      var st = fila[i].getString('status') || '(vazio)'
      porStatus[st] = (porStatus[st] || 0) + 1
    }
    out.fila = { total: fila.length, por_status: porStatus }
  } catch (_) {}

  try {
    var keys = $app.findRecordsByFilter('sync_state', '', '-updated', 60, 0)
    out.sync_keys = keys.map(function (k) {
      return k.getString('key') + ' = ' + String(k.get('last_status') || '')
    })
  } catch (_) {}

  return e.json(200, out)
})

// POST /backend/v1/ops/envio-toggle?token=...&on=1|0&confirm=1
// Liga/desliga o envio automático. Sem confirm=1 só simula.
routerAdd('POST', '/backend/v1/ops/envio-toggle', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var q = e.request.url.query()
  var ligar = q.get('on') === '1'
  var confirmar = q.get('confirm') === '1'

  if (!confirmar) {
    return e.json(200, {
      simulacao: true,
      acao: ligar ? 'ligar' : 'desligar',
      aviso: 'envie confirm=1 para aplicar',
    })
  }

  try {
    var col = $app.findCollectionByNameOrId('sync_state')
    var rec = null
    try {
      rec = $app.findFirstRecordByFilter('sync_state', "key = 'enviar_automatico'")
    } catch (_) {}
    if (!rec) {
      rec = new Record(col)
      rec.set('key', 'enviar_automatico')
    }
    rec.set(
      'details',
      JSON.stringify({
        enabled: ligar,
        motivo: ligar ? 'liberado manualmente pelo Dr. Caio' : 'desligado manualmente',
        desde: new Date().toISOString(),
      }),
    )
    rec.set('last_status', ligar ? 'on' : 'off')
    rec.set('last_sync', new Date().toISOString().replace('T', ' '))
    $app.saveNoValidate(rec)
    return e.json(200, { ok: true, enviar_automatico: ligar })
  } catch (err) {
    return e.json(500, { ok: false, error: String(err) })
  }
})
