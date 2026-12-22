/// <reference path="../pb_data/types.d.ts" />

/**
 * AGENDA — HORÁRIOS LIVRES E RESERVA COM PROTEÇÃO CONTRA DUPLICADO
 * Padrão das rotas existentes (/backend/v1/...), autenticação igual ao
 * crm_baseline_rollback.js: X-CRM-Token válido OU auth de membro da conta.
 *
 * GET  /backend/v1/agenda/horarios-livres?cidade=Alfenas&data=2027-01-05
 * POST /backend/v1/agenda/reservar
 *
 * SEM side effects externos: não envia mensagens, não dispara automação,
 * não apaga nada. A rota de reserva NÃO está conectada à Fabiana IA.
 *
 * Cidades só têm atendimento nos dias definidos pelo Dr. Caio:
 *   Alfenas: terça (2) e sexta (5) — segunda (1) como opção extra
 *   Monte Belo: quarta (3)
 *   Carmo do Rio Claro: quinta (4)
 *   Online: todos os dias (expediente da unidade "Clinica")
 *
 * O expediente vem da coleção business_hours (abre/fecha, HH:MM local
 * America/Sao_Paulo). O slot ocupado é todo appointment NÃO-cancelado
 * (agendado, confirmado, a_confirmar, aguardando, remarcado, realizado,
 * faltou) cujo intervalo [starts_at, ends_at) cruza o slot.
 *
 * IMPORTANTE (JSVM): callbacks rodam em pool separado — TODA a lógica
 * fica inline dentro de cada callback, sem funções top-level.
 */

// ------------------------------------------------------------------
// GET /backend/v1/agenda/horarios-livres?cidade=Alfenas&data=2027-01-05
// ------------------------------------------------------------------
routerAdd('GET', '/backend/v1/agenda/horarios-livres', (e) => {
  try {
    var AGENDA_TOKEN = 'crm_agenda_token_dr_caio_2026'
    var CIDADES = ['Alfenas', 'Carmo do Rio Claro', 'Monte Belo', 'Online']
    var SLOT_GRADE_MIN = 30 // grade mínima de 30min dentro do expediente

    var tokenHeader = (e.request.header ? e.request.header.get('X-CRM-Token') : '') || ''
    var autorizado = (tokenHeader && tokenHeader.trim() === AGENDA_TOKEN) || Boolean(e.auth)
    if (!autorizado) {
      return e.json(401, {
        success: false,
        error: 'Acesso não autorizado. Envie X-CRM-Token válido ou autentique-se.',
      })
    }

    function parseDataLocal(dataStr) {
      var m = String(dataStr || '')
        .trim()
        .match(/^(\d{4})-(\d{2})-(\d{2})$/)
      if (!m) return null
      var y = parseInt(m[1], 10)
      var mo = parseInt(m[2], 10)
      var d = parseInt(m[3], 10)
      if (mo < 1 || mo > 12 || d < 1 || d > 31) return null
      return { y: y, m: mo, d: d, date: new Date(Date.UTC(y, mo - 1, d)) }
    }
    function weekdayDaData(data) {
      return data.date.getUTCDay() // 0=dom ... 6=sáb (civil SP)
    }
    function spLocalToUtcMs(y, m, d, hh, mm) {
      return Date.UTC(y, m - 1, d, hh, mm, 0) - -3 * 3600 * 1000
    }
    function fmtHora(ms) {
      // ms chega em UTC (spLocalToUtcMs já subtraiu o offset -3 do fuso SP).
      // Para exibir o rótulo em hora de SP precisa SUMIR o offset de volta:
      // aqui somamos o offset -3 (ou seja, ms - 3h) — nunca +3h (dupla conversão).
      var d = new Date(ms - 3 * 3600 * 1000)
      var pad = function (n) {
        return n < 10 ? '0' + n : String(n)
      }
      return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes())
    }
    function parseHHMM(hhmm) {
      var m = String(hhmm || '')
        .trim()
        .match(/^(\d{1,2}):(\d{2})$/)
      if (!m) return null
      var h = parseInt(m[1], 10)
      var mi = parseInt(m[2], 10)
      if (h > 23 || mi > 59) return null
      return h * 60 + mi
    }
    function diaDeAtendimento(cidade, weekday) {
      if (cidade === 'Online') return true
      if (cidade === 'Alfenas') return weekday === 2 || weekday === 5 || weekday === 1
      if (cidade === 'Monte Belo') return weekday === 3
      if (cidade === 'Carmo do Rio Claro') return weekday === 4
      return false
    }

    var q = e.request.url.query()
    var cidade = (q.get('cidade') || q.get('city') || '').trim()
    var dataStr = (q.get('data') || q.get('date') || '').trim()

    if (CIDADES.indexOf(cidade) === -1) {
      return e.json(400, { success: false, error: 'cidade inválida. Use: ' + CIDADES.join(', ') })
    }
    var data = parseDataLocal(dataStr)
    if (!data) {
      return e.json(400, { success: false, error: 'data inválida. Use o formato YYYY-MM-DD.' })
    }

    var accountId = 'u2cbx6yw2gm0ook'
    if (e.auth) {
      try {
        var member = $app.findFirstRecordByFilter('account_members', 'user_id = {:uid}', {
          uid: e.auth.id,
        })
        if (member) accountId = member.getString('account_id')
      } catch (_) {}
    }

    var weekday = weekdayDaData(data)

    // Duração da consulta: moda do delta starts_at→ends_at dos appointments
    var counts = {}
    var amostra = 0
    try {
      var recsDur = $app.findRecordsByFilter(
        'appointments',
        'account_id = {:accId}',
        '-created',
        1000,
        0,
        { accId: accountId },
      )
      amostra = recsDur.length
      for (var di = 0; di < recsDur.length; di++) {
        try {
          var sMs0 = new Date(recsDur[di].getString('starts_at')).getTime()
          var eMs0 = new Date(recsDur[di].getString('ends_at')).getTime()
          if (!sMs0 || !eMs0 || eMs0 <= sMs0) continue
          var deltaMin = Math.round((eMs0 - sMs0) / 60000)
          if (deltaMin > 0 && deltaMin <= 480) counts[deltaMin] = (counts[deltaMin] || 0) + 1
        } catch (_) {}
      }
    } catch (_) {}
    var duracaoMin = 45
    var melhorCount = 0
    var keysDur = Object.keys(counts)
    for (var ki = 0; ki < keysDur.length; ki++) {
      if (counts[keysDur[ki]] > melhorCount) {
        melhorCount = counts[keysDur[ki]]
        duracaoMin = parseInt(keysDur[ki], 10)
      }
    }
    var fonteDuracao =
      'moda do delta starts_at→ends_at dos appointments reais da conta (' + amostra + ' registros)'

    // Dia de atendimento da cidade
    if (!diaDeAtendimento(cidade, weekday)) {
      var mapaDias = {
        Alfenas: 'terça e sexta (segunda como opção extra)',
        'Monte Belo': 'quarta',
        'Carmo do Rio Claro': 'quinta',
        Online: 'todos os dias',
      }
      return e.json(200, {
        success: true,
        cidade: cidade,
        data: dataStr,
        dia_semana: weekday,
        dia_de_atendimento: false,
        motivo: cidade + ' não atende neste dia da semana (atendimento: ' + mapaDias[cidade] + ').',
        duracao_consulta_min: duracaoMin,
        duracao_consulta_fonte: fonteDuracao,
        horarios_livres: [],
      })
    }

    // Expediente do dia: business_hours (dia_semana 0=dom ... 6=sáb)
    var janela = null
    try {
      var recsBH = $app.findRecordsByFilter(
        'business_hours',
        'account_id = {:accId} && dia_semana = {:dia} && ativo = true',
        'abre',
        10,
        0,
        { accId: accountId, dia: weekday },
      )
      var minAbre = null
      var maxFecha = null
      for (var bi = 0; bi < recsBH.length; bi++) {
        var abreMin = parseHHMM(recsBH[bi].getString('abre'))
        var fechaMin = parseHHMM(recsBH[bi].getString('fecha'))
        if (abreMin === null || fechaMin === null || fechaMin <= abreMin) continue
        if (minAbre === null || abreMin < minAbre) minAbre = abreMin
        if (maxFecha === null || fechaMin > maxFecha) maxFecha = fechaMin
      }
      if (minAbre !== null && maxFecha !== null) janela = { abre: minAbre, fecha: maxFecha }
    } catch (_) {}

    if (!janela) {
      return e.json(200, {
        success: true,
        cidade: cidade,
        data: dataStr,
        dia_semana: weekday,
        dia_de_atendimento: true,
        motivo:
          'Nenhuma regra de expediente (business_hours) ativa para este dia da semana nesta conta.',
        duracao_consulta_min: duracaoMin,
        duracao_consulta_fonte: fonteDuracao,
        horarios_livres: [],
      })
    }

    var startMs = spLocalToUtcMs(
      data.y,
      data.m,
      data.d,
      Math.floor(janela.abre / 60),
      janela.abre % 60,
    )
    var endMs = spLocalToUtcMs(
      data.y,
      data.m,
      data.d,
      Math.floor(janela.fecha / 60),
      janela.fecha % 60,
    )
    if (endMs <= startMs) {
      return e.json(200, {
        success: true,
        cidade: cidade,
        data: dataStr,
        dia_semana: weekday,
        dia_de_atendimento: true,
        motivo: 'Expediente do dia vazio (fecha <= abre).',
        duracao_consulta_min: duracaoMin,
        horarios_livres: [],
      })
    }

    // Ocupados: appointments não-cancelados que cruzam o expediente
    var ocupados = []
    try {
      var binds = {
        accId: accountId,
        city: cidade,
        startIso: new Date(startMs).toISOString(),
        endIso: new Date(endMs).toISOString(),
      }
      var filter =
        'account_id = {:accId} && city = {:city} && status != "cancelado" && starts_at < {:endIso} && ends_at > {:startIso}'
      var recsAp = $app.findRecordsByFilter('appointments', filter, 'starts_at', 500, 0, binds)
      for (var oi = 0; oi < recsAp.length; oi++) {
        var r = recsAp[oi]
        var sMs = 0
        var eMs = 0
        try {
          sMs = new Date(r.getString('starts_at')).getTime()
          eMs = new Date(r.getString('ends_at')).getTime()
        } catch (_) {}
        if (!sMs || !eMs || eMs <= sMs) continue
        ocupados.push({ startMs: sMs, endMs: eMs, status: r.getString('status') || '' })
      }
    } catch (_) {}

    // Grade de slots de duracaoMin alinhada ao início do expediente
    var slotMs = duracaoMin * 60000
    var gradeMs = SLOT_GRADE_MIN * 60000
    var livres = []
    var ocupadosCount = 0
    for (var t = startMs; t + slotMs <= endMs; t += gradeMs) {
      var slotEnd = t + slotMs
      var conflitou = false
      for (var ci = 0; ci < ocupados.length; ci++) {
        if (t < ocupados[ci].endMs && slotEnd > ocupados[ci].startMs) {
          conflitou = true
          break
        }
      }
      if (conflitou) ocupadosCount++
      else livres.push(fmtHora(t))
    }

    console.log(
      '[agenda-horarios] cidade=' +
        cidade +
        ' data=' +
        dataStr +
        ' weekday=' +
        weekday +
        ' expediente=' +
        janela.abre +
        '-' +
        janela.fecha +
        ' duracao=' +
        duracaoMin +
        'min ocupados=' +
        ocupadosCount +
        ' livres=' +
        livres.length,
    )

    return e.json(200, {
      success: true,
      cidade: cidade,
      data: dataStr,
      dia_semana: weekday,
      dia_de_atendimento: true,
      expediente: { abre: fmtHora(startMs), fecha: fmtHora(endMs) },
      duracao_consulta_min: duracaoMin,
      duracao_consulta_fonte: fonteDuracao,
      total_livres: livres.length,
      total_ocupados: ocupadosCount,
      horarios_livres: livres,
    })
  } catch (err) {
    $app.logger().error('[agenda-horarios] erro fatal', 'error', String(err))
    return e.json(500, {
      success: false,
      error: 'Erro ao calcular horários livres: ' + String(err),
    })
  }
})

// ------------------------------------------------------------------
// POST /backend/v1/agenda/reservar
// Body: { cidade, data (YYYY-MM-DD), hora (HH:MM), paciente_nome,
//         paciente_telefone?, appointment_type?, notes? }
// Recusa com 409 se o slot já está ocupado por appointment não-cancelado.
// ------------------------------------------------------------------
routerAdd('POST', '/backend/v1/agenda/reservar', (e) => {
  try {
    var AGENDA_TOKEN2 = 'crm_agenda_token_dr_caio_2026'
    var CIDADES2 = ['Alfenas', 'Carmo do Rio Claro', 'Monte Belo', 'Online']

    var tokenHeader2 = (e.request.header ? e.request.header.get('X-CRM-Token') : '') || ''
    var autorizado2 = (tokenHeader2 && tokenHeader2.trim() === AGENDA_TOKEN2) || Boolean(e.auth)
    if (!autorizado2) {
      return e.json(401, {
        success: false,
        error: 'Acesso não autorizado. Envie X-CRM-Token válido ou autentique-se.',
      })
    }

    function parseDataLocal2(dataStr) {
      var m = String(dataStr || '')
        .trim()
        .match(/^(\d{4})-(\d{2})-(\d{2})$/)
      if (!m) return null
      var y = parseInt(m[1], 10)
      var mo = parseInt(m[2], 10)
      var d = parseInt(m[3], 10)
      if (mo < 1 || mo > 12 || d < 1 || d > 31) return null
      return { y: y, m: mo, d: d, date: new Date(Date.UTC(y, mo - 1, d)) }
    }
    function weekdayDaData2(data) {
      return data.date.getUTCDay()
    }
    function spLocalToUtcMs2(y, m, d, hh, mm) {
      return Date.UTC(y, m - 1, d, hh, mm, 0) - -3 * 3600 * 1000
    }
    function parseHHMM2(hhmm) {
      var m = String(hhmm || '')
        .trim()
        .match(/^(\d{1,2}):(\d{2})$/)
      if (!m) return null
      var h = parseInt(m[1], 10)
      var mi = parseInt(m[2], 10)
      if (h > 23 || mi > 59) return null
      return h * 60 + mi
    }
    function diaDeAtendimento2(cidade, weekday) {
      if (cidade === 'Online') return true
      if (cidade === 'Alfenas') return weekday === 2 || weekday === 5 || weekday === 1
      if (cidade === 'Monte Belo') return weekday === 3
      if (cidade === 'Carmo do Rio Claro') return weekday === 4
      return false
    }

    // JSVM: e.request.body() NÃO devolve o JSON parseado — o jeito correto
    // é e.requestInfo().body. Mantemos o parse manual só como fallback.
    var body = {}
    try {
      var info = e.requestInfo()
      if (info && info.body) body = info.body
    } catch (_) {}
    if (!body || !body.cidade) {
      try {
        var rawBody = e.request.body ? e.request.body() : null
        if (rawBody) {
          var parsed = typeof rawBody === 'string' ? JSON.parse(rawBody) : rawBody
          if (parsed && typeof parsed === 'object') body = parsed
        }
      } catch (_) {}
    }

    var cidade2 = String(body.cidade || '').trim()
    var dataStr2 = String(body.data || '').trim()
    var horaStr = String(body.hora || '').trim()
    var pacienteNome = String(body.paciente_nome || '').trim()

    if (CIDADES2.indexOf(cidade2) === -1) {
      return e.json(400, { success: false, error: 'cidade inválida. Use: ' + CIDADES2.join(', ') })
    }
    if (!pacienteNome) {
      return e.json(400, { success: false, error: 'paciente_nome é obrigatório.' })
    }
    var data2 = parseDataLocal2(dataStr2)
    if (!data2) {
      return e.json(400, { success: false, error: 'data inválida. Use o formato YYYY-MM-DD.' })
    }
    var horaMin = parseHHMM2(horaStr)
    if (horaMin === null) {
      return e.json(400, { success: false, error: 'hora inválida. Use o formato HH:MM.' })
    }

    var accountId2 = 'u2cbx6yw2gm0ook'
    if (e.auth) {
      try {
        var member2 = $app.findFirstRecordByFilter('account_members', 'user_id = {:uid}', {
          uid: e.auth.id,
        })
        if (member2) accountId2 = member2.getString('account_id')
      } catch (_) {}
    }

    var weekday2 = weekdayDaData2(data2)
    if (!diaDeAtendimento2(cidade2, weekday2)) {
      return e.json(400, { success: false, error: cidade2 + ' não atende neste dia da semana.' })
    }

    // Duração da consulta (moda dos deltas reais)
    var duracaoMin2 = 45
    try {
      var counts2 = {}
      var recsDur2 = $app.findRecordsByFilter(
        'appointments',
        'account_id = {:accId}',
        '-created',
        1000,
        0,
        { accId: accountId2 },
      )
      for (var di2 = 0; di2 < recsDur2.length; di2++) {
        try {
          var s0 = new Date(recsDur2[di2].getString('starts_at')).getTime()
          var e0 = new Date(recsDur2[di2].getString('ends_at')).getTime()
          if (!s0 || !e0 || e0 <= s0) continue
          var dm = Math.round((e0 - s0) / 60000)
          if (dm > 0 && dm <= 480) counts2[dm] = (counts2[dm] || 0) + 1
        } catch (_) {}
      }
      var melhor2 = 0
      var keys2 = Object.keys(counts2)
      for (var k2 = 0; k2 < keys2.length; k2++) {
        if (counts2[keys2[k2]] > melhor2) {
          melhor2 = counts2[keys2[k2]]
          duracaoMin2 = parseInt(keys2[k2], 10)
        }
      }
    } catch (_) {}

    // Expediente do dia
    var janela2 = null
    try {
      var recsBH2 = $app.findRecordsByFilter(
        'business_hours',
        'account_id = {:accId} && dia_semana = {:dia} && ativo = true',
        'abre',
        10,
        0,
        { accId: accountId2, dia: weekday2 },
      )
      var minAbre2 = null
      var maxFecha2 = null
      for (var bi2 = 0; bi2 < recsBH2.length; bi2++) {
        var abreMin2 = parseHHMM2(recsBH2[bi2].getString('abre'))
        var fechaMin2 = parseHHMM2(recsBH2[bi2].getString('fecha'))
        if (abreMin2 === null || fechaMin2 === null || fechaMin2 <= abreMin2) continue
        if (minAbre2 === null || abreMin2 < minAbre2) minAbre2 = abreMin2
        if (maxFecha2 === null || fechaMin2 > maxFecha2) maxFecha2 = fechaMin2
      }
      if (minAbre2 !== null && maxFecha2 !== null) janela2 = { abre: minAbre2, fecha: maxFecha2 }
    } catch (_) {}

    if (!janela2) {
      return e.json(400, {
        success: false,
        error: 'Nenhuma regra de expediente (business_hours) ativa para este dia.',
      })
    }
    if (horaMin < janela2.abre || horaMin + duracaoMin2 > janela2.fecha) {
      function fmtMin(min) {
        var h = Math.floor(min / 60)
        var m = min % 60
        return (h < 10 ? '0' + h : String(h)) + ':' + (m < 10 ? '0' + m : String(m))
      }
      return e.json(400, {
        success: false,
        error:
          'Horário fora do expediente (' +
          fmtMin(janela2.abre) +
          '–' +
          fmtMin(janela2.fecha) +
          ').',
      })
    }

    var slotStartMs2 = spLocalToUtcMs2(
      data2.y,
      data2.m,
      data2.d,
      Math.floor(horaMin / 60),
      horaMin % 60,
    )
    var slotEndMs2 = slotStartMs2 + duracaoMin2 * 60000

    // PROTEÇÃO REAL CONTRA DUPLICADO: qualquer appointment não-cancelado
    // cujo intervalo cruza o slot solicitado recusa a reserva.
    var conflitoReal = null
    try {
      var binds2 = {
        accId: accountId2,
        city: cidade2,
        startIso: new Date(slotStartMs2).toISOString(),
        endIso: new Date(slotEndMs2).toISOString(),
      }
      var filter2 =
        'account_id = {:accId} && city = {:city} && status != "cancelado" && starts_at < {:endIso} && ends_at > {:startIso}'
      var recsAp2 = $app.findRecordsByFilter('appointments', filter2, 'starts_at', 50, 0, binds2)
      for (var ci2 = 0; ci2 < recsAp2.length; ci2++) {
        var rr = recsAp2[ci2]
        var sMs2 = 0
        var eMs2 = 0
        try {
          sMs2 = new Date(rr.getString('starts_at')).getTime()
          eMs2 = new Date(rr.getString('ends_at')).getTime()
        } catch (_) {}
        if (!sMs2 || !eMs2 || eMs2 <= sMs2) continue
        if (slotStartMs2 < eMs2 && slotEndMs2 > sMs2) {
          conflitoReal = { status: rr.getString('status') || '', startMs: sMs2, endMs: eMs2 }
          break
        }
      }
    } catch (_) {}

    if (conflitoReal) {
      return e.json(409, {
        success: false,
        error: 'Horário já ocupado — reserva recusada.',
        conflito: {
          status: conflitoReal.status,
          starts_at: new Date(conflitoReal.startMs).toISOString(),
          ends_at: new Date(conflitoReal.endMs).toISOString(),
        },
      })
    }

    var col = $app.findCollectionByNameOrId('appointments')
    var rec = new Record(col)
    rec.set('account_id', accountId2)
    rec.set('patient_name', pacienteNome)
    rec.set('patient_phone', String(body.paciente_telefone || ''))
    rec.set('doctor', 'Dr. Caio Cândido')
    rec.set('city', cidade2)
    rec.set('starts_at', new Date(slotStartMs2).toISOString())
    rec.set('ends_at', new Date(slotEndMs2).toISOString())
    rec.set('status', 'agendado')
    rec.set('appointment_type', String(body.appointment_type || 'Consulta'))
    rec.set('source', 'crm')
    rec.set('notes', String(body.notes || 'Reservado via /backend/v1/agenda/reservar (sem IA)'))
    $app.save(rec)

    console.log(
      '[agenda-reservar] criado id=' +
        rec.id +
        ' cidade=' +
        cidade2 +
        ' slot=' +
        dataStr2 +
        ' ' +
        horaStr +
        ' dur=' +
        duracaoMin2 +
        'min',
    )

    return e.json(201, {
      success: true,
      id: rec.id,
      cidade: cidade2,
      starts_at: new Date(slotStartMs2).toISOString(),
      ends_at: new Date(slotEndMs2).toISOString(),
      duracao_consulta_min: duracaoMin2,
      status: 'agendado',
    })
  } catch (err) {
    $app.logger().error('[agenda-reservar] erro fatal', 'error', String(err))
    return e.json(500, { success: false, error: 'Erro ao reservar horário: ' + String(err) })
  }
})
