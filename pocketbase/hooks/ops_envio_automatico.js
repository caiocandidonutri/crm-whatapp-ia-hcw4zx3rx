// INTERRUPTOR MESTRE DO ENVIO AUTOMÁTICO — POST /backend/v1/ops/envio-automatico
//
// O botão do painel existia, mas não salvava: a coleção `sync_state` tem
// createRule e updateRule nulos, então o navegador recebia 403. Resultado: o
// Dr. Caio mudava o interruptor e nada acontecia.
//
// Esta rota é o caminho oficial do botão:
//   · exige sessão de usuário (o painel é de gente da clínica);
//   · exige que o usuário pertença à conta;
//   · grava o estado em `sync_state` key='enviar_automatico';
//   · devolve como ficou, para a tela confirmar o que está valendo.
//
// Desligado = NADA automático sai. O que o Dr. Caio digita no chat continua
// saindo, porque não passa por aqui.

routerAdd(
  'POST',
  '/backend/v1/ops/envio-automatico',
  (e) => {
    var userId = ''
    try {
      userId = e.auth.getString('id')
    } catch (_) {
      userId = ''
    }
    if (!userId) return e.unauthorizedError('entre no sistema para usar o interruptor')

    var body = e.requestInfo().body || {}
    if (typeof body.ligado !== 'boolean') {
      return e.badRequestError('informe ligado: true ou false')
    }
    var ligar = body.ligado === true

    // De qual conta é este usuário
    var accountId = ''
    try {
      var member = $app.findFirstRecordByFilter('account_members', 'user_id = {:uid}', {
        uid: userId,
      })
      accountId = member.getString('account_id')
    } catch (_) {}
    if (!accountId) return e.forbiddenError('usuário sem conta vinculada')

    // Ao LIGAR, o kill-switch da conta precisa sair também: sem isso nada sairia
    // e o botão mentiria dizendo que está ligado.
    if (ligar) {
      var pausadas = []
      try {
        pausadas = $app.findRecordsByFilter(
          'care_alert_settings',
          'account_id = {:aid} && global_automations_paused = true',
          '-created',
          5,
          0,
          { aid: accountId },
        )
      } catch (_) {}
      for (var i = 0; i < pausadas.length; i++) {
        pausadas[i].set('global_automations_paused', false)
        pausadas[i].set('global_automations_paused_at', null)
        pausadas[i].set('global_automations_paused_by', '')
        try {
          $app.save(pausadas[i])
        } catch (_) {}
      }
    }

    // Estado do interruptor
    var col = $app.findCollectionByNameOrId('sync_state')
    var rec = null
    try {
      rec = $app.findFirstRecordByFilter('sync_state', "key = 'enviar_automatico'")
    } catch (_) {}
    if (!rec) {
      rec = new Record(col)
      rec.set('key', 'enviar_automatico')
    }

    var agora = new Date().toISOString()
    rec.set(
      'details',
      JSON.stringify({
        enabled: ligar,
        motivo: ligar ? 'ligado manualmente no painel' : 'desligado manualmente no painel',
        desde: agora,
      }),
    )
    rec.set('last_status', ligar ? 'on' : 'off')
    rec.set('last_sync', agora.replace('T', ' '))

    try {
      $app.saveNoValidate(rec)
    } catch (err) {
      return e.json(500, { success: false, error: 'não foi possível salvar o interruptor' })
    }

    // Quantas mensagens estão paradas na fila, para a tela avisar o que vai sair
    var filaParada = 0
    try {
      var fila = $app.findRecordsByFilter(
        'whatsapp_send_queue',
        "status = 'queued' || status = 'pending'",
        '-created',
        2000,
        0,
      )
      filaParada = fila.length
    } catch (_) {}

    var pausadaAgora = false
    try {
      var aindaPausada = $app.findFirstRecordByFilter(
        'care_alert_settings',
        'account_id = {:aid} && global_automations_paused = true',
        { aid: accountId },
      )
      pausadaAgora = !!aindaPausada
    } catch (_) {}

    return e.json(200, {
      success: true,
      ligado: ligar,
      desde: agora,
      account_id: accountId,
      fila_parada: filaParada,
      kill_switch_ativo: pausadaAgora,
    })
  },
  $apis.requireAuth(),
)
