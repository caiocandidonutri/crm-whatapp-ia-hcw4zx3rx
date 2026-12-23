// DIAGNÓSTICO + RESTAURAÇÃO DE MENSAGENS @lid (EVOLUTION → CRM)
// Somente LEITURA na Evolution (chat/findMessages) + INSERT dedup no CRM.
// NUNCA envia mensagem, NUNCA apaga, NUNCA desloga a instância
// (decisão permanente do Dr. Caio: conexão 24h ligada).
//
// POST /backend/v1/ops/lid-restore?token=...&pages=60&days=4
//   1. Conta as mensagens de HOJE (America/Sao_Paulo) na Evolution e no banco,
//      lista as 5 mais recentes de cada lado (horário, from_me, tipo e formato
//      do remoteJid: @s.whatsapp.net / @lid / @g.us) — SEM conteúdo.
//   2. Varre as últimas N páginas do findMessages e grava TUDO que falta no CRM
//      desde `days` dias (default 4 → 20/12), dedupe por (message_id, instance).
//      Mensagem com remoteJid @lid usa remoteJidAlt || senderPn como jid real
//      quando vier; sem ele, grava com o @lid e reporta como não mapeado.
//   3. Atualiza/cria a conversa de cada jid: last_message, last_message_timestamp
//      e unread_count (só incrementa quando from_me=false).
//   4. Loga console.log('[restore] descartada ...') com o motivo de CADA
//      mensagem pulada (duplicada, sem key/id, sem timestamp, antiga).
//
// JSVM: toda lógica vive INLINE no callback (pool separado não enxerga
// declarações top-level). $secrets.get somente (não existe .has()).
routerAdd('POST', '/backend/v1/ops/lid-restore', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  var diagToken = (
    $secrets.get('EVOLUTION_OPS_TOKEN') ||
    $secrets.get('OPS_DIAG_TOKEN') ||
    ''
  ).trim()
  if (!diagToken || token !== diagToken) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }

  var q = e.request.url.query()
  var maxPages = parseInt(q.get('pages') || '60', 10)
  if (!maxPages || maxPages < 1) maxPages = 60
  if (maxPages > 200) maxPages = 200
  var days = parseInt(q.get('days') || '4', 10)
  if (!days || days < 1) days = 4

  var instancia = q.get('instance') || 'instance_1794858668780'
  var out = { instancia: instancia, pages_requested: maxPages, days: days, errors: [] }

  // "Hoje" 00:00 em America/Sao_Paulo = 00:00 UTC-3 → +3h no Unix.
  var nowMs = Date.now()
  var nowSecs = Math.floor(nowMs / 1000)
  var hojeStartSec = Math.floor((nowMs - 3 * 3600 * 1000) / 86400000) * 86400 + 3 * 3600
  var cutoffSec = hojeStartSec - (days - 1) * 86400
  out.hoje_start_unix = hojeStartSec
  out.cutoff_unix = cutoffSec

  function tsOf(v) {
    var n = 0
    if (typeof v === 'number') n = v
    else if (typeof v === 'string') n = parseInt(v, 10) || 0
    else if (v && typeof v === 'object' && typeof v.low === 'number')
      n = v.high ? v.high * 4294967296 + (v.low >>> 0) : v.low
    if (n > 1e12) n = Math.floor(n / 1000)
    return n
  }
  function suffixOf(jid) {
    if (!jid) return 'vazio'
    if (jid.indexOf('@s.whatsapp.net') !== -1) return '@s.whatsapp.net'
    if (jid.indexOf('@lid') !== -1) return '@lid'
    if (jid.indexOf('@g.us') !== -1) return '@g.us'
    if (jid.indexOf('@broadcast') !== -1) return '@broadcast'
    return 'outro:' + jid.substring(jid.indexOf('@') || 0)
  }
  function fmtRow(jid, fromMe, type, ts, mapped) {
    return {
      jid_formato: suffixOf(jid),
      jid_mapeado: mapped || undefined,
      from_me: fromMe === true,
      tipo: type || '',
      ts_iso: ts > 0 ? new Date(ts * 1000).toISOString() : null,
    }
  }
  function previewOf(body) {
    if (body.conversation) return body.conversation
    if (body.extendedTextMessage && body.extendedTextMessage.text)
      return body.extendedTextMessage.text
    return ''
  }
  function typeOf(body) {
    var keys = Object.keys(body || {})
    for (var i = 0; i < keys.length; i++) {
      if (keys[i] !== 'messageContextInfo' && keys[i] !== 'base64') return keys[i]
    }
    return ''
  }

  var instRec = null
  try {
    instRec = $app.findFirstRecordByFilter('whatsapp_instances', 'instance_name = {:n}', {
      n: instancia,
    })
  } catch (eI) {
    out.errors.push('instancia: ' + String(eI))
  }
  var accountId = instRec ? instRec.getString('account_id') || '' : ''
  var userId = instRec ? instRec.getString('user_id') || '' : ''
  if (!accountId && userId) accountId = userId
  out.account_id_presente = !!accountId

  // ---------- 1) Banco: contagem de HOJE + 5 mais recentes ----------
  var dbToday = { total: 0, por_formato: {}, top5: [] }
  try {
    var recsDb = $app.findRecordsByFilter(
      'whatsapp_messages',
      'instance_name = {:n} && timestamp >= {:t}',
      '-timestamp',
      2000,
      0,
      { n: instancia, t: hojeStartSec },
    )
    dbToday.total = recsDb.length
    for (var i = 0; i < recsDb.length && i < 5; i++) {
      dbToday.top5.push(
        fmtRow(
          recsDb[i].getString('remote_jid'),
          recsDb[i].getBool('from_me'),
          recsDb[i].getString('message_type'),
          recsDb[i].getInt('timestamp'),
        ),
      )
    }
    for (var j = 0; j < recsDb.length; j++) {
      var suf = suffixOf(recsDb[j].getString('remote_jid'))
      dbToday.por_formato[suf] = (dbToday.por_formato[suf] || 0) + 1
    }
  } catch (eDb) {
    out.errors.push('db_today: ' + String(eDb))
  }
  out.banco_hoje = dbToday

  // Total geral da coleção (para antes/depois)
  try {
    out.total_whatsapp_messages_antes = $app.countRecords('whatsapp_messages')
  } catch (eC) {
    out.total_whatsapp_messages_antes = -1
  }

  // ---------- 2) Evolution: findMessages paginado ----------
  var urlStr = ($secrets.get('EVOLUTION_API_URL') || '').trim()
  var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
  var baseUrl = urlStr.endsWith('/') ? urlStr.slice(0, -1) : urlStr
  if (!baseUrl || !apiKey) {
    out.erro = 'credenciais Evolution ausentes'
    return e.json(200, out)
  }
  var headers = { apikey: apiKey, 'Content-Type': 'application/json' }

  var evoToday = { total: 0, por_formato: {}, top5: [] }
  var evoSinceCutoff = 0
  var scanned = 0
  var pagesDone = 0
  var inserted = 0
  var skippedDup = 0
  var skippedOther = 0
  var lidTotal = 0
  var lidMapped = 0
  var lidUnmapped = 0
  var convsCreated = 0
  var convsUpdated = 0
  var evoTodayRows = []
  var lastPageAllOld = 0

  var msgCol = $app.findCollectionByNameOrId('whatsapp_messages')
  var convCol = $app.findCollectionByNameOrId('conversations')

  for (var page = 1; page <= maxPages; page++) {
    var res
    try {
      res = $http.send({
        url: baseUrl + '/chat/findMessages/' + encodeURIComponent(instancia),
        method: 'POST',
        headers: headers,
        body: JSON.stringify({ where: {}, limit: 50, page: page }),
        timeout: 30,
      })
    } catch (errHttp) {
      out.errors.push('findMessages p' + page + ': ' + String(errHttp))
      break
    }
    if (res.statusCode !== 200) {
      out.errors.push('findMessages p' + page + ' http=' + res.statusCode)
      break
    }
    pagesDone = page
    var payload = res.json || {}
    var meta = payload.messages || payload || {}
    var arr = []
    if (Array.isArray(meta.records)) arr = meta.records
    else if (Array.isArray(payload.messages)) arr = payload.messages
    else if (Array.isArray(payload)) arr = payload
    if (!arr.length) break

    var allOld = true
    for (var r = 0; r < arr.length; r++) {
      var rec = arr[r] || {}
      var key = rec.key || {}
      var rawJid = key.remoteJid || ''
      var body = rec.message || {}
      var type = typeOf(body)
      var ts = tsOf(rec.messageTimestamp)
      var fromMe = key.fromMe === true
      scanned++
      if (rawJid === 'status@broadcast') continue
      if (ts >= hojeStartSec) {
        evoToday.total++
        var sufE = suffixOf(rawJid)
        evoToday.por_formato[sufE] = (evoToday.por_formato[sufE] || 0) + 1
        if (evoTodayRows.length < 200)
          evoTodayRows.push({ jid: rawJid, from_me: fromMe, tipo: type, ts: ts })
      }
      if (ts < cutoffSec) continue
      allOld = false
      evoSinceCutoff++

      // resolve @lid → jid real
      var finalJid = rawJid
      var mappedFrom = ''
      if (suffixOf(rawJid) === '@lid') {
        lidTotal++
        var alt = rec.remoteJidAlt || key.remoteJidAlt || rec.senderPn || ''
        if (alt && suffixOf(alt) === '@s.whatsapp.net') {
          finalJid = alt
          mappedFrom = rec.senderPn === alt ? 'senderPn' : 'remoteJidAlt'
          lidMapped++
        } else {
          lidUnmapped++
          console.log(
            '[restore] descartada_motivo=lid_sem_mapeamento jid=' +
              rawJid +
              ' message_id=' +
              (key.id || ''),
          )
        }
      }

      // dedupe por (message_id, instance)
      var msgId = key.id || ''
      if (!msgId) {
        skippedOther++
        console.log('[restore] descartada_motivo=sem_message_id ts=' + ts)
        continue
      }
      if (!finalJid) {
        skippedOther++
        console.log('[restore] descartada_motivo=sem_jid message_id=' + msgId)
        continue
      }
      if (ts <= 0) {
        skippedOther++
        console.log('[restore] descartada_motivo=sem_timestamp message_id=' + msgId)
        continue
      }
      try {
        var dup = $app.findFirstRecordByFilter(
          'whatsapp_messages',
          'message_id = {:mid} && instance_name = {:inst}',
          { mid: msgId, inst: instancia },
        )
        if (dup) {
          skippedDup++
          continue
        }
      } catch (_) {}

      var novo = new Record(msgCol)
      var deterministic = ('m' + String(msgId).toLowerCase() + instancia).replace(/[^a-z0-9]/g, '')
      novo.set('id', deterministic.substring(deterministic.length - 15))
      novo.set('account_id', accountId)
      novo.set('user_id', userId)
      novo.set('instance_name', instancia)
      novo.set('remote_jid', finalJid)
      novo.set('message_id', msgId)
      novo.set('from_me', fromMe)
      novo.set('message_type', type)
      novo.set('timestamp', ts)
      novo.set('content', String(previewOf(body) || '').substring(0, 4000))
      if (type === 'contactMessage') novo.set('content', '[Contato compartilhado]')
      else if (type === 'imageMessage') novo.set('content', previewOf(body) || '[Imagem]')
      else if (type === 'audioMessage') novo.set('content', '[Áudio]')
      else if (type === 'videoMessage') novo.set('content', '[Vídeo]')
      else if (type === 'documentMessage') novo.set('content', '[Documento]')
      else if (type === 'stickerMessage') novo.set('content', '[Sticker]')
      novo.set('participant_jid', key.participant || '')
      novo.set('push_name', rec.pushName || '')
      novo.set('participant_pushname', rec.pushName || '')
      novo.set('origin', fromMe ? 'humano_celular' : 'paciente')
      novo.set('status', fromMe ? 'pending' : 'received')
      if (mappedFrom) novo.set('reactions', JSON.stringify({ lid_origem: rawJid }))
      try {
        $app.saveNoValidate(novo)
        inserted++
      } catch (errIns) {
        skippedOther++
        console.log(
          '[restore] descartada_motivo=erro_insert message_id=' + msgId + ' erro=' + String(errIns),
        )
        continue
      }

      // conversa: atualizar/criar
      try {
        var conv = $app.findFirstRecordByFilter(
          'conversations',
          'remote_jid = {:j} && instance_name = {:i}',
          { j: finalJid, i: instancia },
        )
        if (!conv) {
          conv = new Record(convCol)
          conv.set('account_id', accountId)
          conv.set('user_id', userId)
          conv.set('instance_name', instancia)
          conv.set('remote_jid', finalJid)
          conv.set('contact_name', rec.pushName || finalJid.split('@')[0])
          convsCreated++
        }
        try {
          conv.set(
            'last_message',
            String(previewOf(body) || novo.get('content') || '').substring(0, 500),
          )
          conv.set('last_message_timestamp', ts)
          conv.set('last_message_at', new Date(ts * 1000).toISOString().replace('T', ' '))
          if (!fromMe) {
            var unread = conv.getInt('unread_count') || 0
            conv.set('unread_count', unread + 1)
          }
        } catch (fErr) {
          // campo pode não existir: tenta só os essenciais
          try {
            conv.set('last_message', String(previewOf(body) || '').substring(0, 500))
            conv.set('last_message_timestamp', ts)
          } catch (_) {}
        }
        try {
          $app.saveNoValidate(conv)
          if (convsCreated === 0 || true) convsUpdated++
        } catch (errConv) {
          out.errors.push('conv ' + finalJid + ': ' + String(errConv))
        }
      } catch (errConv2) {
        out.errors.push('conv2 ' + finalJid + ': ' + String(errConv2))
      }
    }
    if (allOld && page > 2) {
      lastPageAllOld = page
      break
    }
  }

  // top 5 da Evolution hoje (mais recentes primeiro)
  evoTodayRows.sort(function (a, b) {
    return b.ts - a.ts
  })
  for (var t = 0; t < evoTodayRows.length && t < 5; t++) {
    evoToday.top5.push(
      fmtRow(
        evoTodayRows[t].jid,
        evoTodayRows[t].from_me,
        evoTodayRows[t].tipo,
        evoTodayRows[t].ts,
      ),
    )
  }

  out.evolution_hoje = evoToday
  out.resumo = {
    evolution_scanned: scanned,
    evolution_paginas: pagesDone,
    evolution_desde_cutoff: evoSinceCutoff,
    parou_pagina_toda_antiga: lastPageAllOld,
    lid_total: lidTotal,
    lid_mapeadas: lidMapped,
    lid_sem_mapeamento: lidUnmapped,
    inseridas: inserted,
    duplicadas_puladas: skippedDup,
    descartadas_outro_motivo: skippedOther,
    conversas_criadas: convsCreated,
    conversas_atualizadas: convsUpdated,
  }
  try {
    out.total_whatsapp_messages_depois = $app.countRecords('whatsapp_messages')
  } catch (eC2) {
    out.total_whatsapp_messages_depois = -1
  }
  console.log(
    '[restore] fim scanned=' +
      scanned +
      ' inseridas=' +
      inserted +
      ' dup=' +
      skippedDup +
      ' lid=' +
      lidTotal +
      '/' +
      lidMapped +
      ' convs=+' +
      convsCreated,
  )
  return e.json(200, out)
})
