// CRON DE RESPOSTA DELAYED DE IA (Executa 1x por hora no minuto 33)
// Restaurado da emergência com espaçamento para 1h, kill-switch, night shield (21h-07h) e timeout 6s
// A cada 5 min: antes era de hora em hora (minuto 33), o que deixava o paciente
// esperando ate 60 minutos. Com 5 min a resposta sai em menos de 5 minutos.
cronAdd('ai_delayed_response', '*/5 * * * *', () => {
  try {
    // TRAVA ÚNICA: interruptor 'enviar_automatico' + kill-switch de
    // care_alert_settings. Se qualquer um estiver fechado, a IA não responde
    // nada — a mensagem fica pendente (não se perde).
    // Lida INLINE: require() de arquivo do projeto dentro de cronAdd dá
    // "Invalid module" (mesmo conserto de cron_confirmation_24h.js).
    var gateLigadoEmTs = 0
    var gateLigado = false
    try {
      var gateRec = $app.findFirstRecordByFilter('sync_state', "key = 'enviar_automatico'")
      var gateTxt = String(gateRec.get('details') || '')
      gateLigado =
        gateTxt.indexOf('"enabled":true') !== -1 || gateTxt.indexOf('"enabled": true') !== -1
      try {
        gateLigadoEmTs = Math.floor(new Date(gateRec.getString('updated')).getTime() / 1000) || 0
      } catch (_) {
        gateLigadoEmTs = 0
      }
    } catch (_) {
      gateLigado = false
    }
    var killSwitch = false
    try {
      var pausadosGate = $app.findRecordsByFilter(
        'care_alert_settings',
        'global_automations_paused = true',
        '',
        1,
        0,
      )
      killSwitch = !!(pausadosGate && pausadosGate.length > 0)
    } catch (_) {
      killSwitch = true
    }
    if (!gateLigado || killSwitch) {
      $app.logger().info('[ai] trava de envio fechada — nenhuma resposta automática')
      return
    }
    // SEM ACÚMULO: mensagem recebida antes de o envio ser religado, ou há mais
    // de 6 horas, não recebe resposta automática atrasada. Ela sai da fila e
    // vira tarefa para a equipe responder (ver laço abaixo).
    var corteAcumuloTs = Math.max(gateLigadoEmTs, Math.floor(Date.now() / 1000) - 6 * 3600)

    // NÃO abortamos mais na primeira linha. O kill-switch era checado antes do
    // modo de teste, então NADA rodava (nem o teste). Agora cada mensagem passa
    // pelo modo de teste primeiro, e o kill-switch é verificado POR MENSAGEM,
    // logo depois dele. Efeito prático é o mesmo: com as automações pausadas,
    // só o número autorizado no teste recebe resposta.

    // Night Shield desativado a pedido do Dr. Caio (2026-12-08): a IA precisa
    // atender a madrugada. O kill-switch e a pausa por credito continuam valendo.
    function isNightShieldActive() {
      return false
    }

    var now = new Date()
    var brazilMs = now.getTime() - 3 * 60 * 60 * 1000
    var brazilTime = new Date(brazilMs)
    var dayOfWeek = brazilTime.getUTCDay()
    var hour = brazilTime.getUTCHours()
    var isWeekend = dayOfWeek === 0 || dayOfWeek === 6
    // Expediente da secretaria humana (Fabiana) e 7h-17h (almoco 11h-13h),
    // embora a clinica atenda ate 18h. A IA cobre 17h-7h e o fim de semana.
    var isBusinessHours = !isWeekend && ((hour >= 7 && hour < 11) || (hour >= 13 && hour < 17))
    var nowTs = Math.floor(Date.now() / 1000)

    var pendingMsgs = []
    try {
      pendingMsgs = $app.findRecordsByFilter(
        'whatsapp_messages',
        'pending_ai_response = true',
        'created',
        5,
        0,
      )
    } catch (_) {
      return
    }

    if (!pendingMsgs || pendingMsgs.length === 0) return

    // ---- MODO DE TESTE ----
    // Com sync_state/ai_test_mode ligado, a IA responde SOMENTE para os JIDs
    // listados, mesmo com o kill-switch global pausado. Nada mais dispara.
    var lerModoTeste = function () {
      try {
        var rec = $app.findFirstRecordByFilter('sync_state', 'key = "ai_test_mode"')
        var bruto = String(rec.get('details') || '')
        if (!bruto) return null
        // O campo `details` volta como tipo especial do Go: typeof diz "string"
        // e JSON.parse devolve o proprio objeto sem as chaves. Por isso a leitura
        // e feita por texto (regex), que sempre funciona aqui.
        if (bruto.indexOf('"enabled":true') === -1 && bruto.indexOf('"enabled": true') === -1) {
          return null
        }
        var mj = bruto.match(/[0-9]{12,13}@s\.whatsapp\.net/g) || []
        var me = bruto.match(/"expires_at"\s*:\s*"([^"]+)"/)
        if (me && new Date(me[1]).getTime() < Date.now()) return null
        return { enabled: true, jids: mj, expires_at: me ? me[1] : '' }
      } catch (_) {
        return null
      }
    }

    var isGlobalAutomationsPaused = function (accountId) {
      try {
        var filter = 'global_automations_paused = true'
        if (accountId) {
          filter = 'account_id = "' + accountId + '" && global_automations_paused = true'
        }
        var pausedRec = $app.findFirstRecordByFilter('care_alert_settings', filter)
        if (pausedRec) return true
      } catch (_) {}
      // Se não encontrou específico, verifica se há qualquer conta pausada
      try {
        var anyPaused = $app.findFirstRecordByFilter(
          'care_alert_settings',
          'global_automations_paused = true',
        )
        if (anyPaused) return true
      } catch (_) {}
      return false
    }

    // Verifica se o horário atual está dentro de um período de silêncio
    // configurado para a conta. Se sim, NÃO dispara mensagens automáticas
    // da IA — o paciente continuará pendente e será reavaliado no próximo
    // minuto quando o silêncio terminar.
    var isAccountSilenced = function (accountId) {
      if (!accountId) return false
      var periods = []
      try {
        periods = $app.findRecordsByFilter(
          'care_silence_periods',
          'account_id = {:aid} && enabled = true',
          '-created',
          50,
          0,
          { aid: accountId },
        )
      } catch (_) {
        return false
      }
      if (!periods || periods.length === 0) return false
      var silNow = new Date()
      var silHHMM =
        ('0' + silNow.getHours()).slice(-2) + ':' + ('0' + silNow.getMinutes()).slice(-2)
      var silDay = silNow.getDay()
      for (var sp = 0; sp < periods.length; sp++) {
        var spStart = periods[sp].getString('start_time')
        var spEnd = periods[sp].getString('end_time')
        if (!spStart || !spEnd) continue
        var spWdRaw = periods[sp].get('weekdays')
        var spWd = []
        if (spWdRaw) {
          try {
            var spParsed = typeof spWdRaw === 'string' ? JSON.parse(spWdRaw) : spWdRaw
            if (Array.isArray(spParsed)) spWd = spParsed
          } catch (_) {}
        }
        if (spWd.length > 0 && spWd.indexOf(silDay) === -1) continue
        if (spStart <= spEnd) {
          if (silHHMM >= spStart && silHHMM < spEnd) return true
        } else {
          if (silHHMM >= spStart || silHHMM < spEnd) return true
        }
      }
      return false
    }

    // ---- Ficha de conhecimento da clínica (knowledge_base) ----
    // Busca simples por palavras-chave: conta quantos termos da pergunta do
    // paciente (e do histórico recente) batem com a pergunta/título/resposta
    // de cada ficha APROVADA da conta. Sem embedding, sem serviço externo.
    var buildKnowledgeContext = function (accountId, patientText, historyBlock) {
      if (!accountId || !patientText) return ''
      var records = []
      try {
        records = $app.findRecordsByFilter(
          'knowledge_base',
          'account_id = {:aid} && status = "aprovada"',
          '-updated',
          60,
          0,
          { aid: accountId },
        )
      } catch (_) {
        return ''
      }
      if (!records || records.length === 0) return ''

      var stop = {}
      var stopWords =
        'a o e de da do das dos em no na nos nas um uma uns umas para por com sem que qual quais quando onde como quanto custa vale tem posso pode você voce doutor dr caio'
      var swParts = stopWords.split(' ')
      for (var s = 0; s < swParts.length; s++) stop[swParts[s]] = true

      // Termos de busca: pergunta atual + histórico recente (perguntas de acompanhamento
      // tipo "e o valor?" só fazem sentido com o fio da conversa)
      var searchTexts = [String(patientText)]
      if (historyBlock) searchTexts.push(String(historyBlock))
      var queryTerms = []
      for (var t = 0; t < searchTexts.length; t++) {
        var words = searchTexts[t]
          .toLowerCase()
          .replace(/[^a-z0-9à-ú\s]/g, ' ')
          .split(/\s+/)
        for (var w = 0; w < words.length; w++) {
          var word = words[w]
          if (word.length >= 3 && !stop[word] && queryTerms.indexOf(word) === -1) {
            queryTerms.push(word)
          }
        }
      }
      // SINONIMOS: a busca e por palavra, entao "achei caro" nao acha a ficha de
      // "sem dinheiro" sem esta ponte. Cada gatilho puxa o assunto certo.
      var SINONIMOS = {
        caro: ['dinheiro', 'preco', 'valor'],
        carinho: ['dinheiro', 'preco'],
        apertado: ['dinheiro', 'sem'],
        apertada: ['dinheiro', 'sem'],
        grana: ['dinheiro'],
        dinheiro: ['preco', 'valor'],
        desconto: ['desconto', 'preco'],
        parcelar: ['parcelamento', 'pacote'],
        parcelado: ['parcelamento', 'pacote'],
        convenio: ['particular', 'convenio'],
        plano: ['convenio', 'particular'],
        vaga: ['horario', 'agenda'],
        horario: ['agenda', 'horario'],
        remarcar: ['remarcacao', 'reagend'],
        desmarcar: ['remarcacao', 'reagend'],
        atraso: ['atraso', 'tolerancia'],
        atrasar: ['atraso', 'tolerancia'],
      }
      for (var key in SINONIMOS) {
        if (termos.indexOf(key) !== -1 || queryTerms.indexOf(key) !== -1) {
          var alvos = SINONIMOS[key]
          for (var al = 0; al < alvos.length; al++) {
            if (alvos[al] && queryTerms.indexOf(alvos[al]) === -1) queryTerms.push(alvos[al])
          }
        }
      }
      if (queryTerms.length === 0) return ''

      var scored = []
      for (var i = 0; i < records.length; i++) {
        var rec = records[i]
        var hay =
          (
            rec.getString('pergunta') +
            ' ' +
            rec.getString('titulo') +
            ' ' +
            rec.getString('resposta')
          ).toLowerCase() + ''
        var score = 0
        for (var q = 0; q < queryTerms.length; q++) {
          if (hay.indexOf(queryTerms[q]) !== -1) score++
        }
        if (score > 0) scored.push({ rec: rec, score: score })
      }
      scored.sort(function (a, b) {
        return b.score - a.score
      })

      var lines = []
      var max = scored.length < 5 ? scored.length : 5
      for (var k = 0; k < max; k++) {
        var r = scored[k].rec
        lines.push('- ' + r.getString('titulo') + ': ' + r.getString('resposta'))
      }
      if (lines.length === 0) return ''
      return (
        '\n\n[FICHA DE CONHECIMENTO DA CLÍNICA — fonte aprovada pela equipe. ' +
        'Use estes fatos como verdade; NÃO invente nada além deles]\n' +
        lines.join('\n') +
        '\n[FIM DA FICHA DE CONHECIMENTO]'
      )
    }

    // ---- Task para a equipe quando a IA não sabe responder com certeza ----
    // A IA diz ao paciente que vai confirmar; a task registra a dúvida para a
    // Fabiana/equipe responder com o fato concreto. Sem inventar resposta.
    var createUncertaintyTask = function (msg, contactName, textContent) {
      var accountId = msg.getString('account_id')
      var remoteJid = msg.getString('remote_jid')
      var instanceName = msg.getString('instance_name')

      if (!accountId || !remoteJid) return

      // Dedup: se já existe task pendente para este contato com a mesma dúvida, não cria outra
      var existing = null
      try {
        existing = $app.findFirstRecordByFilter(
          'tasks',
          'account_id = {:aid} && status = "pendente" && title ~ {:frag}',
          { aid: accountId, frag: String(textContent).substring(0, 20) },
        )
      } catch (_) {}
      if (existing) return

      var contact = null
      try {
        contact = $app.findFirstRecordByFilter(
          'crm_contacts',
          'instance_name = {:inst} && jid = {:jid}',
          { inst: instanceName, jid: remoteJid },
        )
      } catch (_) {}

      var tasksCol = $app.findCollectionByNameOrId('tasks')
      var task = new Record(tasksCol)
      task.set('user_id', msg.getString('user_id'))
      if (accountId) task.set('account_id', accountId)
      if (contact) task.set('crm_contact_id', contact.id)
      task.set('title', 'IA não soube responder: ' + String(textContent).substring(0, 80))
      task.set(
        'description',
        'A IA Fabiana não tinha certeza para responder esta dúvida do paciente ' +
          contactName +
          ' (' +
          remoteJid.replace('@s.whatsapp.net', '') +
          '). A IA pediu para aguardar confirmação. Dúvida original: "' +
          String(textContent).substring(0, 500) +
          '". Verificar o fato (valor/disponibilidade/procedimento) e responder ao paciente.',
      )
      task.set('status', 'pendente')
      task.set('priority', 'media')
      task.set('care_category', 'precisa_atencao')
      $app.save(task)
    }

    var processAiResponse = function (msg) {
      var remoteJid = msg.getString('remote_jid')
      var instanceName = msg.getString('instance_name')
      var userId = msg.getString('user_id')

      var conv
      try {
        conv = $app.findFirstRecordByFilter(
          'conversations',
          'remote_jid = {:jid} && instance_name = {:instance}',
          { jid: remoteJid, instance: instanceName },
        )
      } catch (_) {
        return false
      }

      if (!conv.getBool('ai_enabled')) return false
      var agentId = conv.getString('ai_agent_id')
      if (!agentId) return false

      var userAgentPrompt = ''
      var agentRecord = null
      try {
        agentRecord = $app.findRecordById('ai_agents', agentId)
        userAgentPrompt = agentRecord.getString('system_prompt')
      } catch (_) {
        return false
      }

      var documentContext = ''
      var availableDocs = []
      if (agentRecord) {
        var docsStr = agentRecord.getString('documents')
        if (docsStr) {
          availableDocs = docsStr
            .split(',')
            .map(function (d) {
              return d.trim()
            })
            .filter(function (d) {
              return d.length > 0
            })
          if (availableDocs.length > 0) {
            documentContext = '\n\nDocumentos disponiveis para envio ao paciente:\n'
            for (var i = 0; i < availableDocs.length; i++) {
              documentContext += i + 1 + '. ' + availableDocs[i] + '\n'
            }
            documentContext +=
              'Se precisar enviar um documento, inclua exatamente [ENVIAR_DOCUMENTO:nome_do_arquivo] em sua resposta.'
          }
        }
      }

      var incomingCount = 0
      try {
        var prevMsgs = $app.findRecordsByFilter(
          'whatsapp_messages',
          'remote_jid = {:jid} && instance_name = {:inst} && from_me = false',
          '-timestamp',
          5,
          0,
          { jid: remoteJid, inst: instanceName },
        )
        incomingCount = prevMsgs.length
      } catch (_) {}
      var isNewLead = incomingCount <= 2

      // ---- Contexto do CRM do contato ----
      // Buscamos o registro em crm_contacts pelo (instance_name, jid) para
      // enriquecer o prompt com a identificação exata do paciente (nome completo,
      // telefone sem @s.whatsapp.net), fase no pipeline, status de cuidado,
      // data da última consulta e ação sugerida.
      var crmContact = null
      try {
        crmContact = $app.findFirstRecordByFilter(
          'crm_contacts',
          'instance_name = {:inst} && jid = {:jid}',
          { inst: instanceName, jid: remoteJid },
        )
      } catch (_) {}

      // Resolução robusta do nome do contato
      var rawContactName = ''
      if (crmContact) {
        rawContactName =
          crmContact.getString('contact_name') || crmContact.getString('push_name') || ''
      }
      if (!rawContactName && conv) {
        rawContactName = conv.getString('contact_name') || conv.getString('push_name') || ''
      }
      if (!rawContactName && msg) {
        rawContactName = msg.getString('push_name') || ''
      }

      // Filtra nomes inválidos / que pertençam à equipe da clínica
      var lowerRaw = rawContactName.toLowerCase().trim()
      var isSelfName =
        lowerRaw === 'você' ||
        lowerRaw === 'voce' ||
        lowerRaw === 'assistente' ||
        lowerRaw === 'dr. caio' ||
        lowerRaw === 'dr caio' ||
        lowerRaw === 'dr. caio cândido nutri' ||
        lowerRaw === 'dr caio candido nutri' ||
        lowerRaw === 'dr. caio nutricionista' ||
        lowerRaw === 'dr caio nutricionista' ||
        (lowerRaw.indexOf('fabiana') !== -1 && lowerRaw.indexOf('assistente') !== -1) ||
        lowerRaw === 'fabiana assistente dr. caio nutricionista' ||
        lowerRaw === 'fabiana assistente dr. caio cândido nutri' ||
        lowerRaw === 'fabiana assistente dr. caio candido nutri'

      var contactName = !isSelfName && rawContactName.trim() ? rawContactName.trim() : 'Paciente'
      var contactPhone = remoteJid.replace('@s.whatsapp.net', '').replace('@c.us', '')

      var crmStage = crmContact ? crmContact.getString('stage') || '' : ''
      var crmCareStatus = crmContact ? crmContact.getString('care_status') || '' : ''
      var crmConvertedAt = crmContact ? crmContact.getString('converted_at') || '' : ''
      var crmAiSuggestedAction = crmContact ? crmContact.getString('ai_suggested_action') || '' : ''
      var crmAiPriority = crmContact ? crmContact.getInt('ai_priority') || 0 : 0

      // ---- Tom/orientacao por fase ----
      var toneGuidance = ''
      var phaseKey = ''

      var stageLower = crmStage.toLowerCase()
      if (crmCareStatus === 'nao_respondeu' || stageLower === 'nao_respondido') {
        phaseKey = 'reengajamento'
        toneGuidance =
          'REENGAJAMENTO: o contato nao respondeu ha algum tempo. Use um tom caloroso e breve, ' +
          'convidando a pessoa a retomar a conversa sem pressao. Nao insista em agendamento agora.'
      } else if (crmCareStatus === 'precisa_retorno') {
        phaseKey = 'retorno_urgente'
        toneGuidance =
          'RETORNO URGENTE: o contato precisa de retorno. Lembre-o com urgencia adequada (sem alarmismo) ' +
          'da importancia de retornar/agendar. Seja objetivo e ofereca horarios concretos.'
      } else if (
        stageLower === 'em atendimento' ||
        stageLower === 'em_atendimento' ||
        crmCareStatus === 'precisa_consulta' ||
        crmCareStatus === 'precisa_atencao'
      ) {
        phaseKey = 'em_atendimento'
        toneGuidance =
          'EM ATENDIMENTO: o contato esta em atendimento ou precisa de consulta. Incentive o ' +
          'agendamento, oferea informacoes sobre o servico e esclareca duvidas. Tom proativo e acolhedor.'
      } else if (stageLower === 'cliente' || crmAiSuggestedAction) {
        phaseKey = 'pos_consulta'
        var daysSinceConverted = ''
        if (crmConvertedAt) {
          try {
            var convDate = new Date(crmConvertedAt + 'T00:00:00Z')
            var diffMs = Date.now() - convDate.getTime()
            var diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24))
            if (diffDays >= 0) daysSinceConverted = String(diffDays)
          } catch (_) {}
        }
        toneGuidance =
          'POS-CONSULTA: o contato ja e cliente/paciente. Faca um follow-up personalizado' +
          (daysSinceConverted ? ' (ultima consulta ha ' + daysSinceConverted + ' dias)' : '') +
          '. Pergunte como esta, se ha duvidas ou dificuldades, e sugira retorno se for o caso.'
      } else {
        phaseKey = isNewLead ? 'lead_novo' : 'lead_qualificacao'
        toneGuidance = isNewLead
          ? 'LEAD NOVO / PRIMEIRO CONTATO: aja como secretária acolhedora e atenta. Faca boas-vindas, ' +
            'apresente-se com carinho, esclareca duvidas sobre os servicos e conduza ao agendamento.'
          : 'LEAD / QUALIFICACAO: o contato ainda nao e paciente. Conduza com perguntas ' +
            'atenciosas e incentive o agendamento de uma primeira consulta.'
      }

      var crmContextBlock = '\n\n[CONTEXTO DO CONTATO NO CRM]'
      crmContextBlock += '\nNome do contato / Paciente: ' + contactName
      crmContextBlock += '\nTelefone / WhatsApp: ' + contactPhone
      crmContextBlock += '\nFase do pipeline: ' + (crmStage || 'nao definido')
      crmContextBlock += '\nStatus de cuidado: ' + (crmCareStatus || 'nao definido')
      crmContextBlock += '\nData da ultima consulta: ' + (crmConvertedAt || 'sem registro')
      if (crmAiSuggestedAction) {
        var isContaminatedAction =
          crmAiSuggestedAction.indexOf('Edvan') !== -1 ||
          crmAiSuggestedAction.indexOf('Elayne') !== -1 ||
          crmAiSuggestedAction.indexOf('Elaine') !== -1
        if (!isContaminatedAction) {
          crmContextBlock += '\nAcao sugerida anteriormente: ' + crmAiSuggestedAction
        }
      }
      if (crmAiPriority > 0) {
        crmContextBlock += '\nPrioridade IA: ' + crmAiPriority + ' (1-10)'
      }
      crmContextBlock += '\nOrientacao de tom para esta fase (' + phaseKey + '): ' + toneGuidance
      crmContextBlock +=
        '\nDISCIPLINA DE RESPOSTA E RITMO:\n' +
        '- Responda APENAS ao que foi perguntado na última mensagem do paciente.\n' +
        '- NÃO ofereça horários, datas ou disponibilidade de agenda — a agenda real da clínica NÃO é conhecida aqui.\n' +
        '- Se o paciente pedir agendamento, acolha com carinho e diga que vai confirmar os horários com o Dr. Caio e já retorna ("Deixa eu confirmar aqui os horários com o Dr. Caio e já te retorno, tá bom? 😊").\n' +
        '- SÓ mencione endereço/local se o paciente perguntou expressamente onde fica. NUNCA envie endereço antes da hora.\n' +
        '- Uma mensagem = um assunto. Nunca empilhe múltiplos tópicos.'
      crmContextBlock +=
        '\nIMPORTANTE: Este atendimento e EXCLUSIVO para "' +
        contactName +
        '" (' +
        contactPhone +
        '). NUNCA use nomes de outras pessoas, pacientes anteriores ou assuntos de outros atendimentos. Use apenas o historico real abaixo.'
      crmContextBlock += '\n[ FIM DO CONTEXTO DO CONTATO ]'

      // ---- HISTÓRICO REAL DA CONVERSA DESTE CONTATO ----
      // Busca até 20 mensagens anteriores deste contato estrito (remote_jid + instance_name)
      // para que o modelo tenha o fio da conversa (perguntas de acompanhamento tipo
      // "e o valor?", "e segunda-feira tem vaga?") e nunca alucine nomes ou assuntos alheios.
      var historyBlock = ''
      try {
        var recentHistory = $app.findRecordsByFilter(
          'whatsapp_messages',
          'remote_jid = {:jid} && instance_name = {:inst} && id != {:curId}',
          '-timestamp',
          20,
          0,
          { jid: remoteJid, inst: instanceName, curId: msg.id },
        )

        if (recentHistory && recentHistory.length > 0) {
          // Ordena cronologicamente (mais antiga para mais recente)
          recentHistory.reverse()
          var historyLines = []
          for (var h = 0; h < recentHistory.length; h++) {
            var hMsg = recentHistory[h]
            var hContent = hMsg.getString('content') || ''
            var hTrans = hMsg.getString('transcription') || ''
            // Se tiver transcrição de áudio e conteúdo vazio, usa a transcrição
            if (
              (!hContent || hContent.startsWith('[audio') || hContent.startsWith('[Áudio')) &&
              hTrans &&
              hTrans !== 'SKIP_NO_TRANSCRIBE'
            ) {
              hContent = '[Áudio transcrito]: ' + hTrans
            }
            if (!hContent) continue
            var senderLabel = hMsg.getBool('from_me')
              ? 'Atendente/Fabiana'
              : 'Paciente (' + contactName + ')'
            historyLines.push('- ' + senderLabel + ': ' + hContent.trim())
          }
          if (historyLines.length > 0) {
            historyBlock =
              '\n\n[HISTÓRICO RECENTE DA CONVERSA DESTE CONTATO]\n' +
              historyLines.join('\n') +
              '\n[FIM DO HISTÓRICO]'
          }
        }
      } catch (histErr) {
        $app
          .logger()
          .error('cron_ai: error fetching conversation history', 'error', String(histErr))
      }

      var textContent = msg.getString('content') || ''
      var msgTrans = msg.getString('transcription') || ''
      if (
        (!textContent || textContent.startsWith('[audio') || textContent.startsWith('[Áudio')) &&
        msgTrans &&
        msgTrans !== 'SKIP_NO_TRANSCRIBE'
      ) {
        textContent = '[Áudio transcrito]: ' + msgTrans
      }
      if (!textContent) textContent = 'Mensagem em formato de midia.'

      var leadContext = crmContextBlock

      // Ficha de conhecimento da clínica (knowledge_base aprovada) + política de atendimento
      var knowledgeBlock = buildKnowledgeContext(
        conv.getString('account_id') || msg.getString('account_id') || '',
        textContent,
        historyBlock,
      )

      var policyBlock =
        '\n\n[POLÍTICA DE ATENDIMENTO]\n' +
        '- A clínica atende APENAS PARTICULAR — não trabalha com convênio/plano de saúde. ' +
        'Se perguntarem, acolha e use o argumento de valor: atendimento humanizado, consulta com tempo ' +
        'estendido, plano alimentar individualizado e acompanhamento próximo da equipe, sem fila de espera.\n' +
        '- MULTI-PERGUNTA: se a mensagem do paciente tiver VÁRIAS perguntas, responda TODAS as partes, uma a uma.\n' +
        '- NUNCA INVENTE fatos concretos (valor exato de procedimento, disponibilidade em data específica, ' +
        'cobertura de procedimento, exames). Quando não tiver certeza pela ficha de conhecimento, diga que vai ' +
        'confirmar com o Dr. Caio/equipe e já retorna — a equipe é avisada automaticamente por task.\n' +
        '[FIM DA POLÍTICA]'

      var finalMessage =
        '<system_instruction>\nSiga estritamente esta Persona/Instrucao:\n' +
        userAgentPrompt +
        '\n</system_instruction>' +
        leadContext +
        documentContext +
        policyBlock +
        historyBlock +
        knowledgeBlock +
        '\n\n[NOVA MENSAGEM RECEBIDA DO PACIENTE ' +
        contactName.toUpperCase() +
        ']:\n' +
        textContent
      // ISOLAMENTO DE SESSÃO: Garante conversation_id exclusivo por conversa
      // ISOLAMENTO DE SESSÃO: Garante conversation_id exclusivo por conversa
      var aiConvId = conv.getString('ai_conversation_id') || ''
      try {
        var agentConv = $ai.agent('whatsapp-manager').getOrCreateConversation({
          user_id: userId,
          id: aiConvId || null,
          title: 'WhatsApp: ' + contactName + ' (' + contactPhone + ')',
        })
        if (agentConv && agentConv.id) {
          aiConvId = agentConv.id
          if (conv.getString('ai_conversation_id') !== aiConvId) {
            conv.set('ai_conversation_id', aiConvId)
            try {
              $app.save(conv)
            } catch (_) {}
          }
        }
      } catch (getConvErr) {
        $app.logger().warn('cron_ai: getOrCreateConversation fallback', 'error', String(getConvErr))
      }

      $app
        .logger()
        .info(
          'cron_ai: prompt dispatch',
          'contact',
          contactName,
          'phone',
          contactPhone,
          'remote_jid',
          remoteJid,
          'conv_id',
          aiConvId,
        )

      var result
      try {
        result = $ai.agent('whatsapp-manager').chat({
          user_id: userId,
          conversation_id: aiConvId || null,
          message: finalMessage,
        })
      } catch (err) {
        $app.logger().error('cron_ai: agent chat failed', 'error', String(err))
        msg.set('ai_response_error', String(err.message || err).substring(0, 1000))
        return false
      }

      if (!conv.getString('ai_conversation_id') && result && result.conversation_id) {
        conv.set('ai_conversation_id', result.conversation_id)
        try {
          $app.save(conv)
        } catch (_) {}
      }

      var replyText = result.content || ''
      if (!replyText) return false

      // Se a IA sinalizou incerteza (não soube responder com certeza), registra
      // task para a equipe confirmar o fato — em paralelo à resposta enviada.
      try {
        var lowered = String(replyText).toLowerCase()
        if (
          lowered.indexOf('vou confirmar') !== -1 ||
          lowered.indexOf('vou verificar') !== -1 ||
          lowered.indexOf('confirmar para você') !== -1 ||
          lowered.indexOf('confirmar com a equipe') !== -1 ||
          lowered.indexOf('confirmar com o dr') !== -1
        ) {
          createUncertaintyTask(msg, contactName, textContent)
        }
      } catch (taskErr) {
        $app.logger().warn('cron_ai: uncertainty task error', 'err', String(taskErr))
      }

      var docToSend = null
      if (availableDocs.length > 0) {
        var docMatch = replyText.match(/\[ENVIAR_DOCUMENTO:([^\]]+)\]/)
        if (docMatch) {
          var requestedDoc = docMatch[1].trim()
          replyText = replyText.replace(/\[ENVIAR_DOCUMENTO:[^\]]+\]/g, '').trim()
          for (var j = 0; j < availableDocs.length; j++) {
            if (availableDocs[j] === requestedDoc) {
              docToSend = requestedDoc
              break
            }
          }
        }
      }

      if (isNightShieldActive()) {
        $app
          .logger()
          .info(
            'cron_ai: processAiResponse skip por Night Shield (21h-07h de Brasília) — mensagem continua pendente',
            'msg_id',
            msg.id,
          )
        return false
      }

      var apiUrlRaw = $secrets.get('EVOLUTION_API_URL') || ''
      var apiUrl = apiUrlRaw.endsWith('/') ? apiUrlRaw.slice(0, -1) : apiUrlRaw
      var evApiKey = $secrets.get('EVOLUTION_API_KEY') || ''

      if (!apiUrl || !evApiKey) {
        msg.set('ai_response_error', 'Evolution API credentials missing')
        return false
      }

      var evolutionNumber = remoteJid.split('@')[0]
      var accountId = msg.getString('account_id')
      var msgCol = $app.findCollectionByNameOrId('whatsapp_messages')

      // ==== ENVIO EM RAJADAS (jeito real da Fabiana) ====
      // A Fabiana humana escreve em varias mensagens curtas seguidas: media de
      // 1,87 mensagens por rajada e 80 caracteres por mensagem, 78% delas numa
      // unica linha. Um bloco unico e longo e a maior pista de que e um robô.
      // Quebramos a resposta em bolhas curtas por linha, com pausa entre elas.
      // O prompt pode pedir envio unico usando a marca [UMA_MENSAGEM].
      var usarRajada = replyText.indexOf('[UMA_MENSAGEM]') === -1
      replyText = replyText.replace(/\[UMA_MENSAGEM\]/g, '').trim()

      var partes = [replyText]
      if (usarRajada) {
        // REGRA: cada LINHA que o modelo escrever vira uma bolha separada.
        // Assim o ritmo fica totalmente nas maos do prompt (que ja foi ensinado
        // a escrever uma ideia por linha). Linhas curtas de fechamento
        // (ex.: "Qualquer dúvida, estou por aqui.") juntam com a anterior para
        // nao virar enxurrada. Blocos de chaves protocolares continuam juntos.
        var linhasBrutas = replyText.split(/\n+/)
        var montadas = []
        for (var lb = 0; lb < linhasBrutas.length; lb++) {
          var l = linhasBrutas[lb].trim()
          if (!l) continue
          var ehFechamento =
            linhasBrutas.length > 2 &&
            lb >= linhasBrutas.length - 1 &&
            montadas.length > 0 &&
            l.length <= 60
          if (ehFechamento) {
            montadas[montadas.length - 1] = montadas[montadas.length - 1] + '\n' + l
          } else {
            montadas.push(l)
          }
        }
        if (montadas.length === 0) montadas.push(replyText)
        // Se o modelo escreveu um paragrafo unico muito longo, divide em 2
        if (montadas.length === 1 && montadas[0].length > 320) {
          var unico = montadas[0]
          var meio = unico.lastIndexOf('. ', 200)
          if (meio > 80) {
            montadas = [unico.substring(0, meio + 1).trim(), unico.substring(meio + 1).trim()]
          }
        }
        // Teto de 4 bolhas: mais que isso vira enxurrada
        if (montadas.length > 4) {
          var juntado = montadas.slice(0, 3)
          juntado.push(montadas.slice(3).join('\n'))
          montadas = juntado
        }
        partes = montadas
      }

      var sendRes = null
      var sentMsgId = ''
      var enviadas = []
      for (var pi = 0; pi < partes.length; pi++) {
        var pedaco = String(partes[pi] || '').trim()
        if (!pedaco) continue
        var sendRes1 = $http.send({
          url: apiUrl + '/message/sendText/' + instanceName,
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: evApiKey },
          body: JSON.stringify({ number: evolutionNumber, text: pedaco }),
          timeout: 10,
        })
        if (sendRes1.statusCode < 200 || sendRes1.statusCode >= 300) {
          if (pi === 0) {
            msg.set('ai_response_error', 'Evolution API Error: ' + sendRes1.statusCode)
            return false
          }
          break
        }
        sendRes = sendRes1
        var idPedaco = ''
        try {
          idPedaco = sendRes1.json && sendRes1.json.key && sendRes1.json.key.id
        } catch (_) {}
        if (!idPedaco) idPedaco = 'ai_' + $security.randomString(16)
        if (!sentMsgId) sentMsgId = idPedaco
        enviadas.push({ id: idPedaco, texto: pedaco })
        // pausa entre bolhas, como quem esta digitando. $os.sleep pode nao
        // existir neste JSVM, entao ha um fallback de espera ativa curta.
        if (pi < partes.length - 1) {
          var espera = partes[pi].length > 120 ? 1800 : 1100
          var esperou = false
          try {
            if (typeof $os !== 'undefined' && typeof $os.sleep === 'function') {
              $os.sleep(espera)
              esperou = true
            }
          } catch (_) {}
          if (!esperou) {
            var fimEspera = Date.now() + espera
            while (Date.now() < fimEspera) {}
          }
        }
      }

      if (!sendRes) {
        msg.set('ai_response_error', 'Evolution API: nenhuma mensagem enviada')
        return false
      }

      // Gravação local imediata em outbox_marks antes do webhook chegar
      try {
        var outboxColIa = $app.findCollectionByNameOrId('outbox_marks')
        for (var om = 0; om < enviadas.length; om++) {
          try {
            var markIa = new Record(outboxColIa)
            markIa.set('message_id', String(enviadas[om].id).trim())
            markIa.set('origin', 'ia')
            $app.save(markIa)
          } catch (_) {}
        }
      } catch (markErr) {
        $app.logger().warn('cron_ai: outbox mark error', 'err', String(markErr))
      }

      for (var gm = 0; gm < enviadas.length; gm++) {
        var newMsg = new Record(msgCol)
        newMsg.set('user_id', userId)
        if (accountId) newMsg.set('account_id', accountId)
        newMsg.set('instance_name', instanceName)
        newMsg.set('remote_jid', remoteJid)
        newMsg.set('from_me', true)
        newMsg.set('message_id', enviadas[gm].id)
        newMsg.set('push_name', 'Assistente')
        newMsg.set('content', enviadas[gm].texto)
        newMsg.set('message_type', 'conversation')
        newMsg.set('status', 'pending')
        newMsg.set('timestamp', nowTs + gm)
        $app.save(newMsg)
      }

      conv.set('last_message', enviadas[enviadas.length - 1].texto)
      conv.set('last_message_timestamp', nowTs)
      conv.set('unread_count', 0)
      $app.save(conv)

      if (docToSend && agentRecord) {
        try {
          var pbUrl = $secrets.get('PB_INSTANCE_URL') || ''
          var pbBase = pbUrl.endsWith('/') ? pbUrl.slice(0, -1) : pbUrl
          var superToken = $secrets.get('PB_SUPERUSER_TOKEN') || ''
          var docUrl = pbBase + '/api/files/ai_agents/' + agentRecord.id + '/' + docToSend

          var docRes = $http.send({
            url: docUrl,
            method: 'GET',
            headers: { Authorization: superToken },
            timeout: 6,
          })

          if (docRes.statusCode === 200 && docRes.body) {
            var bytes = docRes.body
            var b64chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
            var base64 = ''
            var blen = bytes.length
            for (var k = 0; k < blen; k += 3) {
              var c1 = bytes[k] & 0xff
              var c2 = k + 1 < blen ? bytes[k + 1] & 0xff : 0
              var c3 = k + 2 < blen ? bytes[k + 2] & 0xff : 0
              base64 += b64chars.charAt(c1 >> 2)
              base64 += b64chars.charAt(((c1 & 3) << 4) | (c2 >> 4))
              base64 += k + 1 < blen ? b64chars.charAt(((c2 & 15) << 2) | (c3 >> 6)) : '='
              base64 += k + 2 < blen ? b64chars.charAt(c3 & 63) : '='
            }

            var ext = docToSend.split('.').pop().toLowerCase()
            var mediatype = 'document'
            var mimetype = 'application/octet-stream'
            if (ext === 'pdf') {
              mimetype = 'application/pdf'
            } else if (ext === 'jpg' || ext === 'jpeg') {
              mimetype = 'image/jpeg'
              mediatype = 'image'
            } else if (ext === 'png') {
              mimetype = 'image/png'
              mediatype = 'image'
            } else if (ext === 'webp') {
              mimetype = 'image/webp'
              mediatype = 'image'
            }

            var mediaRes = $http.send({
              url: apiUrl + '/message/sendMedia/' + instanceName,
              method: 'POST',
              headers: { 'Content-Type': 'application/json', apikey: evApiKey },
              body: JSON.stringify({
                number: evolutionNumber,
                mediatype: mediatype,
                mimetype: mimetype,
                caption: '',
                media: base64,
                fileName: docToSend,
              }),
              timeout: 6,
            })

            if (mediaRes.statusCode >= 200 && mediaRes.statusCode < 300) {
              var mediaMsgId = ''
              try {
                mediaMsgId = mediaRes.json && mediaRes.json.key && mediaRes.json.key.id
              } catch (_) {}
              if (!mediaMsgId) mediaMsgId = 'ai_doc_' + $security.randomString(16)

              // Gravação local imediata em outbox_marks antes do webhook chegar
              try {
                var markMedia = new Record($app.findCollectionByNameOrId('outbox_marks'))
                markMedia.set('message_id', String(mediaMsgId).trim())
                markMedia.set('origin', 'ia')
                $app.save(markMedia)
              } catch (markMediaErr) {
                $app.logger().warn('cron_ai: outbox mark media error', 'err', String(markMediaErr))
              }

              var mediaMsg = new Record(msgCol)
              mediaMsg.set('user_id', userId)
              if (accountId) mediaMsg.set('account_id', accountId)
              mediaMsg.set('instance_name', instanceName)
              mediaMsg.set('remote_jid', remoteJid)
              mediaMsg.set('from_me', true)
              mediaMsg.set('message_id', mediaMsgId)
              mediaMsg.set('push_name', 'Assistente')
              mediaMsg.set('content', '[Documento] ' + docToSend)
              mediaMsg.set('message_type', mediatype)
              mediaMsg.set('status', 'pending')
              mediaMsg.set('timestamp', Math.floor(Date.now() / 1000))
              $app.save(mediaMsg)
            }
          }
        } catch (docErr) {
          $app.logger().error('cron_ai: document send failed', 'error', String(docErr))
        }
      }

      return true
    }

    var sendOrientation = function (msg) {
      var remoteJid = msg.getString('remote_jid')
      var instanceName = msg.getString('instance_name')
      var userId = msg.getString('user_id')

      var recentAi = []
      try {
        recentAi = $app.findRecordsByFilter(
          'whatsapp_messages',
          'remote_jid = {:jid} && instance_name = {:inst} && from_me = true && push_name = {:name}',
          '-timestamp',
          1,
          0,
          { jid: remoteJid, inst: instanceName, name: 'Assistente' },
        )
      } catch (_) {}

      if (recentAi.length > 0) {
        var lastAiTs = recentAi[0].getInt('timestamp') || 0
        if (nowTs - lastAiTs < 2 * 60 * 60) return true
      }

      if (isNightShieldActive()) {
        $app
          .logger()
          .info(
            'cron_ai: sendOrientation skip por Night Shield (21h-07h de Brasília) — mensagem continua pendente',
            'msg_id',
            msg.id,
          )
        return false
      }

      var apiUrlRaw = $secrets.get('EVOLUTION_API_URL') || ''
      var apiUrl = apiUrlRaw.endsWith('/') ? apiUrlRaw.slice(0, -1) : apiUrlRaw
      var evApiKey = $secrets.get('EVOLUTION_API_KEY') || ''
      if (!apiUrl || !evApiKey) return false

      var evolutionNumber = remoteJid.split('@')[0]
      var accountId = msg.getString('account_id')
      var crmContact = null
      try {
        crmContact = $app.findFirstRecordByFilter(
          'crm_contacts',
          'instance_name = {:inst} && jid = {:jid}',
          { inst: instanceName, jid: remoteJid },
        )
      } catch (_) {}

      var rawName = ''
      if (crmContact) {
        rawName = crmContact.getString('contact_name') || crmContact.getString('push_name') || ''
      }
      if (!rawName) {
        rawName = msg.getString('push_name') || ''
      }
      var lowerR = rawName.toLowerCase().trim()
      var isSelf =
        lowerR === 'você' ||
        lowerR === 'voce' ||
        lowerR === 'assistente' ||
        lowerR === 'dr. caio' ||
        lowerR === 'dr caio' ||
        (lowerR.indexOf('fabiana') !== -1 && lowerR.indexOf('assistente') !== -1)
      var cNameGreeting = !isSelf && rawName.trim() ? ' ' + rawName.trim() : ''

      var orientationText =
        'Olá' +
        cNameGreeting +
        '! Recebemos sua mensagem. Nosso atendimento humano está em pausa de almoço e retornará em breve. Obrigado pela paciência! 🙏'

      var sendRes = $http.send({
        url: apiUrl + '/message/sendText/' + instanceName,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: evApiKey },
        body: JSON.stringify({ number: evolutionNumber, text: orientationText }),
        timeout: 6,
      })

      if (sendRes.statusCode < 200 || sendRes.statusCode >= 300) return false

      var sentMsgId = ''
      try {
        sentMsgId = sendRes.json && sendRes.json.key && sendRes.json.key.id
      } catch (_) {}
      if (!sentMsgId) sentMsgId = 'ai_ori_' + $security.randomString(16)

      // Gravação local imediata em outbox_marks antes do webhook chegar (orientação automática do cron de IA)
      try {
        var markOri = new Record($app.findCollectionByNameOrId('outbox_marks'))
        markOri.set('message_id', String(sentMsgId).trim())
        markOri.set('origin', 'ia')
        $app.save(markOri)
      } catch (markOriErr) {
        $app.logger().warn('cron_ai: outbox mark ori error', 'err', String(markOriErr))
      }

      var msgCol = $app.findCollectionByNameOrId('whatsapp_messages')
      var newMsg = new Record(msgCol)
      newMsg.set('user_id', userId)
      if (accountId) newMsg.set('account_id', accountId)
      newMsg.set('instance_name', instanceName)
      newMsg.set('remote_jid', remoteJid)
      newMsg.set('from_me', true)
      newMsg.set('message_id', sentMsgId)
      newMsg.set('push_name', 'Assistente')
      newMsg.set('content', orientationText)
      newMsg.set('message_type', 'conversation')
      newMsg.set('status', 'pending')
      newMsg.set('timestamp', nowTs)
      $app.save(newMsg)

      try {
        var conv = $app.findFirstRecordByFilter(
          'conversations',
          'remote_jid = {:jid} && instance_name = {:instance}',
          { jid: remoteJid, instance: instanceName },
        )
        conv.set('last_message', orientationText)
        conv.set('last_message_timestamp', nowTs)
        conv.set('unread_count', 0)
        $app.save(conv)
      } catch (_) {}

      return true
    }

    for (var i = 0; i < pendingMsgs.length; i++) {
      var msg = pendingMsgs[i]
      var remoteJid = msg.getString('remote_jid')
      var instanceName = msg.getString('instance_name')
      var msgTs = msg.getInt('timestamp') || 0
      var msgAccountId = msg.getString('account_id')

      if (msg.getBool('from_me') || remoteJid.endsWith('@g.us')) {
        msg.set('pending_ai_response', false)
        $app.saveNoValidate(msg)
        continue
      }

      // SEM ACÚMULO: não responde atrasado o que chegou enquanto o envio estava
      // desligado (ou há mais de 6h). Tira da fila e deixa tarefa para a equipe.
      if (msgTs > 0 && msgTs < corteAcumuloTs) {
        msg.set('pending_ai_response', false)
        msg.set(
          'ai_response_error',
          'sem_resposta_automatica: mensagem anterior ao religamento do envio',
        )
        $app.saveNoValidate(msg)
        try {
          var convAc = $app.findFirstRecordByFilter(
            'conversations',
            'remote_jid = {:jid} && instance_name = {:inst}',
            { jid: remoteJid, inst: instanceName },
          )
          var tituloAc = 'Responder: mensagem chegou com o envio automático desligado'
          var jaTem = false
          try {
            $app.findFirstRecordByFilter(
              'tasks',
              'conversation_id = {:cid} && title = {:t} && status = "pendente"',
              { cid: convAc.id, t: tituloAc },
            )
            jaTem = true
          } catch (_) {}
          if (!jaTem) {
            var taskAc = new Record($app.findCollectionByNameOrId('tasks'))
            if (msgAccountId) taskAc.set('account_id', msgAccountId)
            taskAc.set('user_id', msg.getString('user_id') || convAc.getString('user_id'))
            taskAc.set('title', tituloAc)
            taskAc.set('status', 'pendente')
            taskAc.set('priority', 'media')
            taskAc.set('care_category', 'precisa_atencao')
            taskAc.set('conversation_id', convAc.id)
            $app.save(taskAc)
          }
        } catch (_) {}
        continue
      }

      // NIGHT SHIELD: entre 21h e 07h de Brasília, pular envio mantendo pendente
      if (isNightShieldActive()) {
        $app
          .logger()
          .info(
            'Envio adiado: Night Shield ativo (21h-07h de Brasília)',
            'cron',
            'cron_ai_delayed_response',
            'msg_id',
            msg.id,
          )
        continue
      }

      // MODO DE TESTE: olha ANTES do kill-switch e do horario. Se o JID esta
      // na lista de teste, a IA responde mesmo com as automacoes pausadas.
      var modoTeste = lerModoTeste()
      var ehAlvoDeTeste = false
      if (modoTeste && modoTeste.jids) {
        for (var mt = 0; mt < modoTeste.jids.length; mt++) {
          if (modoTeste.jids[mt] === remoteJid) ehAlvoDeTeste = true
        }
      }

      if (ehAlvoDeTeste) {
        $app
          .logger()
          .info('MODO TESTE: respondendo JID de teste', 'jid', remoteJid, 'msg_id', msg.id)
        try {
          var okTeste = processAiResponse(msg)
          msg.set('pending_ai_response', false)
          $app.saveNoValidate(msg)
        } catch (errTeste) {
          msg.set('ai_response_error', String(errTeste.message || errTeste).substring(0, 1000))
          $app.saveNoValidate(msg)
        }
        continue
      }

      // KILL SWITCH GLOBAL: se automações pausadas, NUNCA disparar e manter mensagem pendente
      if (isGlobalAutomationsPaused(msgAccountId)) {
        $app
          .logger()
          .info(
            'Envio cancelado: automações globais pausadas',
            'cron',
            'cron_ai_delayed_response',
            'msg_id',
            msg.id,
          )
        continue
      }

      // Respeita os períodos de silêncio configurados pela conta: se o
      // horário atual está silenciado, NÃO dispara a IA nem a orientação
      // automática. A mensagem permanece pendente para ser processada
      // quando o silêncio terminar.
      if (isAccountSilenced(msgAccountId)) {
        continue
      }

      if (isBusinessHours) {
        msg.set('pending_ai_response', false)
        $app.saveNoValidate(msg)
        continue
      }

      var msgDate = new Date(msgTs * 1000)
      var msgBrazilMs = msgDate.getTime() - 3 * 60 * 60 * 1000
      var msgBrazilTime = new Date(msgBrazilMs)
      var msgDayOfWeek = msgBrazilTime.getUTCDay()
      var msgHour = msgBrazilTime.getUTCHours()
      var msgIsWeekend = msgDayOfWeek === 0 || msgDayOfWeek === 6
      var msgIsLunch = !msgIsWeekend && msgHour >= 11 && msgHour < 13
      var msgIsNightOrWeekend = msgIsWeekend || msgHour >= 17 || msgHour < 7

      if (msgIsLunch) {
        var outgoingMsgs = []
        try {
          outgoingMsgs = $app.findRecordsByFilter(
            'whatsapp_messages',
            'remote_jid = {:jid} && instance_name = {:inst} && from_me = true && timestamp > {:msgTs}',
            '-timestamp',
            5,
            0,
            { jid: remoteJid, inst: instanceName, msgTs: msgTs },
          )
        } catch (_) {}

        var humanReplied = false
        for (var j = 0; j < outgoingMsgs.length; j++) {
          if (outgoingMsgs[j].getString('push_name') !== 'Assistente') {
            humanReplied = true
            break
          }
        }

        if (humanReplied) {
          msg.set('pending_ai_response', false)
          $app.saveNoValidate(msg)
          continue
        }

        var elapsed = nowTs - msgTs
        if (elapsed >= 30 * 60) {
          var contact = null
          try {
            contact = $app.findFirstRecordByFilter(
              'crm_contacts',
              'instance_name = {:inst} && jid = {:jid}',
              { inst: instanceName, jid: remoteJid },
            )
          } catch (_) {}

          if (contact && contact.getString('stage') === 'nao_respondido') {
            try {
              processAiResponse(msg)
            } catch (err) {
              msg.set('ai_response_error', String(err.message || err).substring(0, 1000))
            }
          } else {
            try {
              sendOrientation(msg)
            } catch (err) {
              $app.logger().error('cron_ai: orientation failed', 'error', String(err))
            }
          }
          msg.set('pending_ai_response', false)
          $app.saveNoValidate(msg)
        }
        continue
      }

      if (msgIsNightOrWeekend) {
        var attemptedAt = msg.getString('ai_response_attempted_at')
        var attemptedTs = 0
        if (attemptedAt) {
          try {
            attemptedTs = Math.floor(new Date(attemptedAt).getTime() / 1000)
          } catch (_) {}
        }
        if (attemptedTs === 0) attemptedTs = msgTs

        // Antes: 90s fixos. Era engessado e robótico. Agora a IA espera a
        // pessoa terminar de escrever (a Fabiana humana responde em ~30-60s),
        // mas se o paciente digitou mais, o relógio reinicia.
        var esperaSeg = 45
        if (nowTs - attemptedTs >= esperaSeg) {
          try {
            processAiResponse(msg)
          } catch (err) {
            msg.set('ai_response_error', String(err.message || err).substring(0, 1000))
          }
          msg.set('pending_ai_response', false)
          $app.saveNoValidate(msg)
        }
        continue
      }

      msg.set('pending_ai_response', false)
      $app.saveNoValidate(msg)
    }
  } catch (fatalErr) {
    $app.logger().error('cron_ai_delayed_fatal', 'error', String(fatalErr))
  }
})
