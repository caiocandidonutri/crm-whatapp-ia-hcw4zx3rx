/// <reference path="../pb_data/types.d.ts" />

/**
 * TEMPORÁRIO (remover após o teste): roda via cron, chama as rotas
 * /backend/v1/agenda/horarios-livres e /backend/v1/agenda/reservar via $http
 * contra o próprio PocketBase e GRAVA o resultado em sync_state (key
 * 'agenda_teste_horarios_resultado') para leitura posterior.
 * NÃO cria agendamento real: o POST de reserva é chamado contra um slot
 * que JÁ está ocupado (recusa esperada 409, nada é criado).
 */

cronAdd('agenda_teste_unico', '* * * * *', () => {
  try {
    var base = $os.getenv('PB_INSTANCE_URL') || ''
    if (!base) {
      console.error('[agenda-teste] PB_INSTANCE_URL ausente')
      return
    }
    var token = 'crm_agenda_token_dr_caio_2026'
    var resultado = {}

    // 1) GET horários-livres: terça 05/01/2027 em Alfenas
    var res1 = $http.send({
      url: base + '/backend/v1/agenda/horarios-livres?cidade=Alfenas&data=2027-01-05',
      method: 'GET',
      headers: { 'X-CRM-Token': token },
      timeout: 10,
    })
    resultado.get_alfenas = { http: res1.statusCode, body: res1.json }
    console.log(
      '[agenda-teste] GET Alfenas 2027-01-05 => HTTP ' +
        res1.statusCode +
        ' livres=' +
        (res1.json.total_livres !== undefined ? res1.json.total_livres : '?') +
        ' dur=' +
        (res1.json.duracao_consulta_min || '?'),
    )

    // 2) GET Monte Belo na terça — deve devolver dia_de_atendimento=false
    var res2 = $http.send({
      url: base + '/backend/v1/agenda/horarios-livres?cidade=Monte%20Belo&data=2027-01-05',
      method: 'GET',
      headers: { 'X-CRM-Token': token },
      timeout: 10,
    })
    resultado.get_monte_belo_terca = { http: res2.statusCode, body: res2.json }
    console.log(
      '[agenda-teste] GET Monte Belo terça => HTTP ' +
        res2.statusCode +
        ' dia_atendimento=' +
        res2.json.dia_de_atendimento,
    )

    // 3) POST reservar em slot que já está ocupado (deve recusar 409, nada cria)
    var res3 = $http.send({
      url: base + '/backend/v1/agenda/reservar',
      method: 'POST',
      headers: { 'X-CRM-Token': token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cidade: 'Carmo do Rio Claro',
        data: '2026-10-01',
        hora: '10:10',
        paciente_nome: 'TESTE NAO CRIAR REGISTRO',
      }),
      timeout: 10,
    })
    resultado.post_slot_ocupado = { http: res3.statusCode, body: res3.json }
    console.log(
      '[agenda-teste] POST slot ocupado => HTTP ' +
        res3.statusCode +
        ' erro=' +
        (res3.json.error || '(sem erro)'),
    )

    // 4) POST reservar duplicado no MESMO slot do teste 3 — deve recusar também
    var res4 = $http.send({
      url: base + '/backend/v1/agenda/reservar',
      method: 'POST',
      headers: { 'X-CRM-Token': token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cidade: 'Carmo do Rio Claro',
        data: '2026-10-01',
        hora: '10:10',
        paciente_nome: 'TESTE DUPLICADO NAO CRIAR REGISTRO',
      }),
      timeout: 10,
    })
    resultado.post_duplicado = { http: res4.statusCode, body: res4.json }
    console.log(
      '[agenda-teste] POST duplicado => HTTP ' +
        res4.statusCode +
        ' erro=' +
        (res4.json.error || '(sem erro)'),
    )

    // Grava resultado em sync_state (upsert por key; nada é apagado)
    var col = $app.findCollectionByNameOrId('sync_state')
    var stateRec = null
    try {
      stateRec = $app.findFirstRecordByFilter(
        'sync_state',
        'id = "pz4v2n6tk35m4xj" || key = "agenda_teste_horarios_resultado"',
      )
    } catch (_) {
      stateRec = null
    }
    if (!stateRec) {
      try {
        stateRec = $app.findRecordById('sync_state', 'pz4v2n6tk35m4xj')
      } catch (_) {
        stateRec = null
      }
    }
    if (!stateRec) {
      stateRec = new Record(col)
      stateRec.set('id', 'pz4v2n6tk35m4xj')
      stateRec.set('key', 'agenda_teste_horarios_resultado')
    }
    stateRec.set('last_status', 'ok')
    stateRec.set('last_sync', new Date().toISOString())
    stateRec.set('details', JSON.stringify(resultado))
    $app.save(stateRec)
    console.log('[agenda-teste] FIM — resultado gravado em sync_state')
  } catch (err) {
    $app.logger().error('[agenda-teste] falha', 'error', String(err))
  }
})
