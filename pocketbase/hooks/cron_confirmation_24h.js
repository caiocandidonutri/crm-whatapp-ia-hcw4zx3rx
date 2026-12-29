// CRON DE CONFIRMAÇÃO 24H (Executa 1x por hora no minuto 39)
// Restaurado da emergência com kill-switch, night shield e timeout de 5s
cronAdd('confirmation_24h', '39 * * * *', () => {
  // TRAVA ÚNICA DE ENVIO: interruptor 'enviar_automatico' + kill-switch.
  // Lida inline: dentro de cronAdd o require() de outro arquivo do projeto não
  // funciona ("Invalid module") e era isso que derrubava a rotina a cada hora.
  // 1. Interruptor mestre: sync_state 'enviar_automatico' precisa estar LIGADO.
  //    Sem registro ou desligado = NADA sai. (Antes isto era um require() do
  //    envio_gate.js, que dentro de cronAdd lança "Invalid module" e derrubava
  //    a rotina inteira a cada hora.)
  var ligado = false
  try {
    var estadoRec = $app.findFirstRecordByFilter('sync_state', "key = 'enviar_automatico'")
    var bruto = estadoRec.get('details')
    var obj = null
    if (bruto && typeof bruto === 'object') {
      obj = bruto
    } else {
      var texto = String(bruto || '')
      if (texto) {
        try {
          obj = JSON.parse(texto)
        } catch (_) {
          obj = null
        }
      }
    }
    ligado = !!(obj && obj.enabled === true)
  } catch (_) {
    ligado = false // sem registro = travado
  }
  if (!ligado) return

  function isNightShieldActive() {
    var nMs = Date.now()
    var spD = new Date(nMs - 3 * 3600 * 1000)
    var hSp = spD.getUTCHours()
    return hSp >= 21 || hSp < 7
  }

  try {
    // Kill switch global na PRIMEIRA instrução
    try {
      var pausedRec = $app.findFirstRecordByFilter(
        'care_alert_settings',
        'global_automations_paused = true',
      )
      if (pausedRec) {
        return
      }
    } catch (_) {}

    if (isNightShieldActive()) {
      $app
        .logger()
        .info('cron_confirmation_24h: skip devido ao Night Shield ativo (21h-07h de Brasília)')
      return
    }

    var nowTs = Math.floor(Date.now() / 1000)

    var allSettings = []
    try {
      allSettings = $app.findRecordsByFilter(
        'care_alert_settings',
        'confirmation_alert_enabled = true',
        '-created',
        500,
        0,
      )
    } catch (err) {
      $app.logger().error('cron_confirmation_24h: query settings failed', 'error', String(err))
      return
    }

    if (!allSettings || allSettings.length === 0) return

    for (var s = 0; s < allSettings.length; s++) {
      try {
        var settings = allSettings[s]
        var accountId = settings.getString('account_id')

        // KILL SWITCH GLOBAL: interrompe envio e não marca alertas
        if (settings.getBool('global_automations_paused')) {
          $app
            .logger()
            .info(
              'Envio cancelado: automações globais pausadas',
              'cron',
              'confirmation_24h',
              'account_id',
              accountId,
            )
          continue
        }

        var hoursBefore = settings.getInt('confirmation_hours_before') || 48
        var alertPhone = settings.getString('whatsapp_alert_phone') || ''

        var isSilenced = false
        try {
          var silencePeriods = $app.findRecordsByFilter(
            'care_silence_periods',
            'account_id = {:aid} && enabled = true',
            '-created',
            50,
            0,
            { aid: accountId },
          )
          if (silencePeriods && silencePeriods.length > 0) {
            var silNow = new Date()
            var silHHMM =
              ('0' + silNow.getHours()).slice(-2) + ':' + ('0' + silNow.getMinutes()).slice(-2)
            var silDay = silNow.getDay()
            for (var sp = 0; sp < silencePeriods.length; sp++) {
              var spStart = silencePeriods[sp].getString('start_time')
              var spEnd = silencePeriods[sp].getString('end_time')
              if (!spStart || !spEnd) continue
              var spWdRaw = silencePeriods[sp].get('weekdays')
              var spWd = []
              if (spWdRaw) {
                try {
                  var spParsed = typeof spWdRaw === 'string' ? JSON.parse(spWdRaw) : spWdRaw
                  if (Array.isArray(spParsed)) spWd = spParsed
                } catch (_) {}
              }
              if (spWd.length > 0 && spWd.indexOf(silDay) === -1) continue
              if (spStart <= spEnd) {
                if (silHHMM >= spStart && silHHMM < spEnd) {
                  isSilenced = true
                  break
                }
              } else {
                if (silHHMM >= spStart || silHHMM < spEnd) {
                  isSilenced = true
                  break
                }
              }
            }
          }
        } catch (_) {}
        if (isSilenced) continue

        var targetTs = nowTs + hoursBefore * 3600
        var targetDate = new Date(targetTs * 1000).toISOString().split('T')[0]

        var patients = []
        try {
          patients = $app.findRecordsByFilter(
            'crm_contacts',
            'account_id = {:accId} && is_patient = true && converted_at = {:date}',
            '-created',
            100,
            0,
            { accId: accountId, date: targetDate },
          )
        } catch (err) {
          continue
        }

        if (!patients || patients.length === 0) continue

        for (var i = 0; i < patients.length; i++) {
          var contact = patients[i]
          var contactId = contact.id
          var userId = contact.getString('user_id')
          var contactName =
            contact.getString('contact_name') || contact.getString('push_name') || 'Paciente'
          var convertedAt = contact.getString('converted_at') || targetDate
          var instanceName = contact.getString('instance_name')

          // Se Night Shield ativo, pula envio sem registrar care_alert nem marcar como enviado
          if (isNightShieldActive()) {
            $app
              .logger()
              .info(
                'cron_confirmation_24h: skip contato por Night Shield (21h-07h de Brasília)',
                'contact_id',
                contactId,
              )
            continue
          }

          var isDuplicate = false
          try {
            // Anti-duplicidade na janela de confirmação (pelo menos hoursBefore + 12h)
            var dupCutoff = new Date(
              Date.now() - Math.max(hoursBefore, 48) * 3600 * 1000,
            ).toISOString()
            $app.findFirstRecordByFilter(
              'care_alerts',
              'crm_contact_id = {:cid} && type = {:t} && created >= {:c}',
              { cid: contactId, t: 'confirmacao_24h', c: dupCutoff },
            )
            isDuplicate = true
          } catch (_) {}

          if (isDuplicate) continue

          var dateStr = convertedAt || targetDate
          var datePart = dateStr.split('T')[0].split(' ')[0]
          var timePart = ''
          if (dateStr.indexOf('T') > -1) {
            var tStr = dateStr.split('T')[1]
            if (tStr) timePart = tStr.substring(0, 5)
          }
          var dp = datePart.split('-')
          var formattedDate = dp.length === 3 ? dp[2] + '/' + dp[1] + '/' + dp[0] : datePart

          var confirmText = ''
          var customReminderText = ''
          var followupRuleId = contact.getString('followup_rule_id')

          if (followupRuleId) {
            try {
              var rule = $app.findRecordById('care_followup_rules', followupRuleId)
              customReminderText = rule.getString('reminder_text') || ''
            } catch (_) {}
          }

          if (customReminderText) {
            confirmText = customReminderText
              .replace(/{nome}/g, contactName)
              .replace(/{data}/g, formattedDate)
              .replace(/{horario}/g, timePart || 'horário combinado')
          } else {
            var agentMessage =
              'Gere uma mensagem de confirmacao de consulta para a paciente ' +
              contactName +
              ' que tem consulta agendada para ' +
              formattedDate +
              (timePart ? ' as ' + timePart : '') +
              '. A mensagem deve ser acolhedora, confirmar a data, e ser curta (max 200 chars). ' +
              'NUNCA inclua diagnostico ou prescricao medica.'

            try {
              var result = $ai.agent('crm-care-agent').chat({
                user_id: userId,
                conversation_id: null,
                message: agentMessage,
              })
              confirmText = result.content || ''
            } catch (agentErr) {
              $app
                .logger()
                .error(
                  'cron_confirmation_24h: agent chat failed',
                  'contact',
                  contactId,
                  'error',
                  String(agentErr),
                )
            }

            if (!confirmText) {
              var cFirstName = contactName.trim().split(' ')[0]
              confirmText =
                'Olá, ' +
                cFirstName +
                ', tudo bem? Aqui é da equipe do Dr. Caio!\n\n' +
                'Passando para confirmar sua consulta amanhã (' +
                formattedDate +
                (timePart ? ' às ' + timePart : '') +
                '). Podemos confirmar sua presença? É só responder com *SIM* por aqui. Tenha um ótimo dia! 🙏'
            }
          }

          try {
            var alertCol = $app.findCollectionByNameOrId('care_alerts')
            var alertRec = new Record(alertCol)
            alertRec.set('account_id', accountId)
            alertRec.set('type', 'confirmacao_24h')
            alertRec.set('crm_contact_id', contactId)
            alertRec.set('message', confirmText)
            alertRec.set('status', 'pending')
            $app.save(alertRec)

            var alertStatus = 'failed'
            if (alertPhone) {
              var phone = alertPhone.replace(/\D/g, '')
              var apiUrl =
                $secrets.get('EVOLUTION_API_URL') || $os.getenv('EVOLUTION_API_URL') || ''
              var apiKey =
                $secrets.get('EVOLUTION_API_KEY') || $os.getenv('EVOLUTION_API_KEY') || ''
              var targetInst = 'instance_1786021758855'
              var sendInstName = targetInst

              try {
                var chk = $app.findFirstRecordByFilter(
                  'whatsapp_instances',
                  'instance_name = {:name} && status = "connected"',
                  { name: targetInst },
                )
                if (!chk && instanceName) {
                  sendInstName = instanceName
                }
              } catch (_) {
                if (instanceName) sendInstName = instanceName
              }

              if (apiUrl && apiKey && sendInstName && phone) {
                var url = apiUrl.endsWith('/') ? apiUrl.slice(0, -1) : apiUrl
                try {
                  var res = $http.send({
                    url: url + '/message/sendText/' + sendInstName,
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', apikey: apiKey },
                    body: JSON.stringify({ number: phone, text: confirmText }),
                    timeout: 5,
                  })
                  alertStatus = res.statusCode === 200 || res.statusCode === 201 ? 'sent' : 'failed'
                  if (alertStatus === 'sent') {
                    try {
                      var resKeyId = res.json && res.json.key && res.json.key.id
                      if (resKeyId) {
                        // Marca de saída gravada inline (sem require: em cronAdd não funciona)
                        try {
                          var outboxCol1 = $app.findCollectionByNameOrId('outbox_marks')
                          var markRec1 = new Record(outboxCol1)
                          markRec1.set('message_id', String(resKeyId).trim())
                          markRec1.set('origin', 'automacao')
                          $app.save(markRec1)
                        } catch (_) {}
                      }
                    } catch (_) {}
                  }
                } catch (_) {}
              }
            }

            alertRec.set('status', alertStatus)
            alertRec.set('sent_at', new Date().toISOString())
            $app.save(alertRec)
          } catch (alertErr) {
            $app
              .logger()
              .error(
                'cron_confirmation_24h: create alert failed',
                'contact',
                contactId,
                'error',
                String(alertErr),
              )
          }
        }
      } catch (err) {
        $app
          .logger()
          .error('cron_confirmation_24h: error processing settings', 'error', String(err))
      }
    }
  } catch (fatalErr) {
    $app.logger().error('cron_confirmation_24h_fatal', 'error', String(fatalErr))
  }
})
