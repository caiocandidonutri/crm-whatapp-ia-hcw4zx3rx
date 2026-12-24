/// <reference path="../pb_data/types.d.ts" />
// EFÊMERO — backfill das mensagens recebidas (fromMe=false) pós 23/12 20:59 UTC.
// Usa a MESMA chamada do whatsapp_mirror_conciliacao.js (chat/findMessages,
// mesmos segredos). Dedupe por message_id+instance. Atualiza last_message,
// last_message_timestamp e unread_count das conversas. @lid → remoteJidAlt/
// senderPn. Cada descarte logado com motivo. Log prefixado [backfill_2059].
// Roda em 2 ticks: tick 1 = prova (connectionState + contagem recebidas);
// tick 2+ = backfill em lotes e estado 'done' no sync_state key 'backfill_2059'.

cronAdd('zz_backfill_2059', '* * * * *', () => {
  var INST = 'instance_1794858668780'
  var KEY = 'backfill_2059'
  var CUTOFF = 0
  try {
    CUTOFF = Math.floor(new Date('2026-12-23T20:59:09Z').getTime() / 1000)
  } catch (_) {}

  function _log(nome, detalhe) {
    console.log('[backfill_2059] ' + nome + ' ' + detalhe)
  }
  function _col() {
    return $app.findCollectionByNameOrId('sync_state')
  }
  function _loadRec() {
    try {
      return $app.findFirstRecordByFilter(_col(), "key = '" + KEY + "'")
    } catch (_) {
      return null
    }
  }
  function _saveDetails(rec, patch) {
    var det = {}
    try {
      det = JSON.parse(rec.getString('details') || '{}') || {}
    } catch (_) {
      det = {}
    }
    if (typeof det !== 'object' || Array.isArray(det)) det = {}
    for (var k in patch) det[k] = patch[k]
    rec.set('details', JSON.stringify(det))
    rec.set('last_sync', new Date().toISOString())
    $app.saveNoValidate(rec)
  }

  var rec = _loadRec()
  var det = {}
  if (rec) {
    try {
      det = JSON.parse(rec.getString('details') || '{}') || {}
    } catch (_) {
      det = {}
    }
  }
  var phase = det.phase || 'probe'
  if (phase === 'done') return
  if (phase === 'aborted') phase = 'probe' // abort legado da versão que não aceitava state 'open'

  var urlStr = ($secrets.get('EVOLUTION_API_URL') || '').trim()
  var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
  var baseUrl = urlStr.endsWith('/') ? urlStr.slice(0, -1) : urlStr
  if (!baseUrl || !apiKey) {
    _log('erro', 'config_ausente')
    return
  }
  var headers = { apikey: apiKey, 'Content-Type': 'application/json' }

  function tsToUnix(ts) {
    if (ts == null) return 0
    if (typeof ts === 'number') {
      if (!isFinite(ts) || ts <= 0) return 0
      return ts > 1e12 ? Math.floor(ts / 1000) : Math.floor(ts)
    }
    if (typeof ts === 'string') {
      var n = parseInt(ts, 10)
      if (!isFinite(n) || n <= 0) return 0
      return n > 1e12 ? Math.floor(n / 1000) : n
    }
    if (typeof ts === 'object' && typeof ts.low === 'number') {
      var big = ts.high * 4294967296 + (ts.low >>> 0)
      if (!isFinite(big) || big <= 0) return 0
      return big > 1e12 ? Math.floor(big / 1000) : big
    }
    return 0
  }
  function jidCanonico(key) {
    var raw = (key && key.remoteJid) || ''
    if (!raw) return { jid: '', origem: 'sem_jid' }
    if (raw.indexOf('@lid') < 0) return { jid: raw, origem: 'direto' }
    var alt = (key.remoteJidAlt || key.senderPn || '').trim()
    if (alt && alt.indexOf('@') > 0 && alt.indexOf('@lid') < 0) {
      return { jid: alt, origem: 'lid_para_alt' }
    }
    return { jid: raw, origem: 'lid_sem_alt' }
  }
  function previewFor(msgType, content) {
    if (content && content.trim()) return content
    if (!msgType) return ''
    if (msgType.indexOf('image') >= 0) return '[Imagem]'
    if (msgType.indexOf('audio') >= 0) return '[Áudio]'
    if (msgType.indexOf('video') >= 0) return '[Vídeo]'
    if (msgType.indexOf('document') >= 0) return '[Documento]'
    if (msgType.indexOf('sticker') >= 0) return '[Sticker]'
    return ''
  }

  // ---------- FASE PROBE: connectionState + contagem de recebidas ----------
  if (phase === 'probe') {
    var stHttp = 0
    var stState = ''
    try {
      var rSt = $http.send({
        url: baseUrl + '/instance/connectionState/' + INST,
        method: 'GET',
        headers: headers,
        timeout: 15,
      })
      stHttp = rSt.statusCode
      var sj = rSt.json || {}
      stState = String((sj.instance && sj.instance.state) || sj.state || '')
    } catch (eSt) {
      _log('probe_erro', 'connectionState ' + String(eSt))
      return
    }
    _log('probe', 'connectionState http=' + stHttp + ' state=' + stState)
    if (stState !== 'connected' && stState !== 'open') {
      if (!rec) {
        rec = new Record(_col())
        rec.set('key', KEY)
      }
      _saveDetails(rec, {
        phase: 'aborted',
        state: stState,
        abort_motivo: 'instancia_nao_connected_sem_QR_sem_retry',
        at: new Date().toISOString(),
      })
      return
    }

    // contagem de recebidas pós-cutoff (até 10 páginas de 100)
    var recebidas = 0
    var total = 0
    var maisRecente = null
    var vistos = {}
    var paginas = 0
    for (var pg = 1; pg <= 10; pg++) {
      var r = null
      try {
        r = $http.send({
          url: baseUrl + '/chat/findMessages/' + encodeURIComponent(INST),
          method: 'POST',
          headers: headers,
          body: JSON.stringify({ where: {}, limit: 100, page: pg }),
          timeout: 20,
        })
      } catch (eF) {
        _log('probe_erro', 'findMessages pg' + pg + ' ' + String(eF))
        break
      }
      paginas++
      var all = []
      if (Array.isArray(r.json)) all = r.json
      else if (r.json && Array.isArray(r.json.records)) all = r.json.records
      else if (r.json && r.json.messages && Array.isArray(r.json.messages.records))
        all = r.json.messages.records
      else if (r.json && Array.isArray(r.json.messages)) all = r.json.messages
      if (all.length === 0) break
      var maisAntigaPg = Infinity
      for (var i = 0; i < all.length; i++) {
        var m = all[i]
        if (!m || !m.key) continue
        var mid = m.key.id || ''
        if (!mid || vistos[mid]) continue
        vistos[mid] = true
        var ts = tsToUnix(m.messageTimestamp)
        if (ts > 0 && ts < maisAntigaPg) maisAntigaPg = ts
        total++
        if (ts > CUTOFF && m.key.fromMe !== true) {
          recebidas++
          if (!maisRecente || ts > maisRecente.ts) {
            maisRecente = {
              ts: ts,
              iso: new Date(ts * 1000).toISOString(),
              jid: (m.key.remoteJid || '').substring(0, 40),
            }
          }
        }
      }
      if (isFinite(maisAntigaPg) && maisAntigaPg > 0 && maisAntigaPg < CUTOFF) break
    }
    _log(
      'probe_resultado',
      'paginas=' +
        paginas +
        ' total=' +
        total +
        ' recebidas_pos_2059=' +
        recebidas +
        ' mais_recente=' +
        (maisRecente ? maisRecente.iso + ' jid=' + maisRecente.jid : 'nenhuma'),
    )
    if (!rec) {
      rec = new Record(_col())
      rec.set('key', KEY)
    }
    _saveDetails(rec, {
      phase: recebidas > 0 ? 'backfill' : 'done',
      state: stState,
      probe_paginas: paginas,
      probe_total: total,
      recebidas_pos_2059: recebidas,
      mais_recente: maisRecente,
      probe_at: new Date().toISOString(),
    })
    return
  }

  // ---------- FASE BACKFILL: grava em lotes de 1 página por tick ----------
  if (phase === 'backfill') {
    var startMs = Date.now()
    var instUserId = ''
    var accountId = ''
    try {
      var target = $app.findFirstRecordByFilter('whatsapp_instances', 'instance_name = {:n}', {
        n: INST,
      })
      instUserId = target.getString('user_id')
      accountId = target.getString('account_id')
    } catch (_) {}
    var msgCol = $app.findCollectionByNameOrId('whatsapp_messages')
    var convCol = $app.findCollectionByNameOrId('conversations')

    var pagina = (det.proxima_pagina || 1) || 1
    var inseridas = 0
    var skipped = 0
    var descartadas = 0
    var convAgg = {}
    var msgsPg = []
    try {
      var rB = $http.send({
        url: baseUrl + '/chat/findMessages/' + encodeURIComponent(INST),
        method: 'POST',
        headers: headers,
        body: JSON.stringify({ where: {}, limit: 100, page: pagina }),
        timeout: 20,
      })
      if (Array.isArray(rB.json)) msgsPg = rB.json
      else if (rB.json && Array.isArray(rB.json.records)) msgsPg = rB.json.records
      else if (rB.json && rB.json.messages && Array.isArray(rB.json.messages.records))
        msgsPg = rB.json.messages.records
      else if (rB.json && Array.isArray(rB.json.messages)) msgsPg = rB.json.messages
    } catch (eB) {
      _log('backfill_erro', 'findMessages pg' + pagina + ' ' + String(eB))
      return
    }
    _log('pagina', 'pg=' + pagina + ' msgs=' + msgsPg.length)
    if (msgsPg.length === 0) {
      _saveDetails(rec, { phase: 'done', finished_at: new Date().toISOString() })
      _log('done', 'sem_mais_paginas inseridas_total=' + (det.inseridas_total || 0))
      return
    }
    var maisAntigaPg2 = Infinity
    for (var j = 0; j < msgsPg.length; j++) {
      var mm = msgsPg[j]
      if (!mm || !mm.key) {
        descartadas++
        _log('descarte', 'motivo=sem_key pg=' + pagina + ' idx=' + j)
        continue
      }
      var tsB = tsToUnix(mm.messageTimestamp)
      if (tsB > 0 && tsB < maisAntigaPg2) maisAntigaPg2 = tsB
      if (tsB <= CUTOFF) continue // antiga — fora do escopo do backfill
      var rawJid = mm.key.remoteJid || ''
      if (!rawJid || rawJid === 'status@broadcast') {
        descartadas++
        _log('descarte', 'motivo=status_broadcast pg=' + pagina)
        continue
      }
      if (rawJid.indexOf('@g.us') >= 0) {
        descartadas++
        _log('descarte', 'motivo=grupo pg=' + pagina)
        continue
      }
      if (!mm.message) {
        descartadas++
        _log('descarte', 'motivo=sem_message jid=' + rawJid.substring(0, 40))
        continue
      }
      var jcB = jidCanonico(mm.key)
      var jidB = jcB.jid || rawJid
      var midB = mm.key.id
      if (!midB) {
        descartadas++
        _log('descarte', 'motivo=sem_message_id jid=' + jidB.substring(0, 40))
        continue
      }
      if (jcB.origem === 'lid_para_alt') {
        _log('lid_mapeado', 'de=' + rawJid.substring(0, 40) + ' para=' + jidB + ' msg=' + midB)
      }
      try {
        $app.findFirstRecordByFilter(
          'whatsapp_messages',
          'message_id = {:mid} && instance_name = {:inst}',
          { mid: midB, inst: INST },
        )
        skipped++
        continue
      } catch (_) {}
      var typeKey = Object.keys(mm.message).find(
        (kt) => kt !== 'messageContextInfo' && kt !== 'base64',
      )
      if (!typeKey) {
        descartadas++
        _log('descarte', 'motivo=sem_typekey msg=' + midB)
        continue
      }
      if (
        ['protocolMessage', 'senderKeyDistributionMessage', 'secretEncryptedMessage'].indexOf(
          typeKey,
        ) >= 0
      ) {
        descartadas++
        _log('descarte', 'motivo=tipo_protegido tipo=' + typeKey + ' msg=' + midB)
        continue
      }
      var contentB = ''
      var msgTypeB = ''
      var isMediaB = false
      if (typeKey === 'conversation') {
        contentB = mm.message.conversation || ''
        msgTypeB = 'conversation'
      } else if (typeKey === 'extendedTextMessage') {
        var etmB = mm.message.extendedTextMessage || {}
        contentB = etmB.text || ''
        msgTypeB = 'extendedTextMessage'
      } else if (
        ['imageMessage', 'videoMessage', 'audioMessage', 'documentMessage', 'stickerMessage'].indexOf(
          typeKey,
        ) >= 0
      ) {
        msgTypeB = typeKey
        contentB = (mm.message[typeKey] || {}).caption || ''
        isMediaB = true
      } else if (typeKey === 'pollCreationMessage' || typeKey === 'pollUpdateMessage') {
        msgTypeB = 'pollMessage'
        contentB = '[Enquete]'
      } else if (typeKey === 'locationMessage') {
        msgTypeB = 'locationMessage'
        contentB = '[Localização compartilhada]'
      } else if (
        typeKey === 'contactMessage' ||
        typeKey === 'contactsMessage' ||
        typeKey === 'contactsArrayMessage'
      ) {
        msgTypeB = 'contactMessage'
        contentB = '[Contato compartilhado]'
      } else if (typeKey === 'ephemeralMessage') {
        msgTypeB = 'ephemeralMessage'
        contentB = '[Mensagem temporária]'
      } else {
        msgTypeB = typeKey || 'unknown'
        contentB = '[Mensagem não suportada]'
      }
      var fromMeB = mm.key.fromMe === true
      var pushNameB = mm.pushName || ''
      try {
        var nrec = new Record(msgCol)
        nrec.set('user_id', instUserId)
        if (accountId) nrec.set('account_id', accountId)
        nrec.set('instance_name', INST)
        nrec.set('remote_jid', jidB)
        nrec.set('from_me', fromMeB)
        nrec.set('message_id', midB)
        nrec.set('push_name', fromMeB ? '' : pushNameB)
        nrec.set('content', contentB)
        nrec.set('message_type', msgTypeB)
        nrec.set('status', isMediaB ? 'media_failed' : fromMeB ? 'pending' : 'received')
        nrec.set('timestamp', tsB || Math.floor(startMs / 1000))
        try {
          if (msgCol.fields.getByName('participant_jid')) {
            nrec.set('participant_jid', mm.key.participant || '')
          }
          if (msgCol.fields.getByName('participant_pushname')) {
            nrec.set('participant_pushname', pushNameB)
          }
        } catch (_) {}
        $app.save(nrec)
        inseridas++
        var agB = convAgg[jidB]
        if (!agB) {
          agB = { newestTs: 0, preview: '', fromMe: false, pushName: '' }
          convAgg[jidB] = agB
        }
        if ((tsB || Math.floor(startMs / 1000)) > agB.newestTs) {
          agB.newestTs = tsB || Math.floor(startMs / 1000)
          agB.preview = previewFor(msgTypeB, contentB)
          agB.fromMe = fromMeB
          agB.pushName = fromMeB ? '' : pushNameB
        }
      } catch (svErr) {
        descartadas++
        _log('descarte', 'motivo=erro_gravacao msg=' + midB + ' err=' + String(svErr))
      }
    }
    _log(
      'pagina_concluida',
      'pg=' +
        pagina +
        ' inseridas=' +
        inseridas +
        ' skipped=' +
        skipped +
        ' descartadas=' +
        descartadas +
        ' dur_ms=' +
        (Date.now() - startMs),
    )

    // flush das conversas tocadas nesta página
    var convsTocadas = 0
    for (var jidC2 in convAgg) {
      var agC2 = convAgg[jidC2]
      var convRec = null
      try {
        convRec = $app.findFirstRecordByFilter(
          'conversations',
          'remote_jid = {:jid} && instance_name = {:inst}',
          { jid: jidC2, inst: INST },
        )
      } catch (_) {
        convRec = null
      }
      try {
        if (!convRec) {
          convRec = new Record(convCol)
          convRec.set('user_id', instUserId)
          if (accountId) convRec.set('account_id', accountId)
          convRec.set('instance_name', INST)
          convRec.set('remote_jid', jidC2)
          convRec.set('is_group', false)
          convRec.set('type', 'individual')
          convRec.set('unread_count', 0)
          _log('conversa_criada', 'jid=' + jidC2.substring(0, 40))
        }
        var curLast = convRec.getInt('last_message_timestamp') || 0
        if (agC2.newestTs > curLast) {
          convRec.set('last_message_timestamp', agC2.newestTs)
          if (agC2.preview) convRec.set('last_message', agC2.preview)
          if (!agC2.fromMe) {
            convRec.set('unread_count', (convRec.getInt('unread_count') || 0) + 1)
          }
          if (agC2.pushName) {
            var curName = (convRec.getString('contact_name') || '').trim()
            if (!curName) convRec.set('contact_name', agC2.pushName)
          }
          $app.saveNoValidate(convRec)
          convsTocadas++
        }
      } catch (cuErr) {
        _log('conversa_erro', 'jid=' + jidC2.substring(0, 40) + ' err=' + String(cuErr))
      }
    }

    var inseridasTotal = (det.inseridas_total || 0) + inseridas
    var patch = {
      inseridas_total: inseridasTotal,
      ultima_pagina: pagina,
      conversas_tocadas_total: (det.conversas_tocadas_total || 0) + convsTocadas,
      descartadas_total: (det.descartadas_total || 0) + descartadas,
    }
    var terminou =
      msgsPg.length === 0 ||
      (isFinite(maisAntigaPg2) && maisAntigaPg2 > 0 && maisAntigaPg2 < CUTOFF) ||
      pagina >= 10
    if (terminou) {
      patch.phase = 'done'
      patch.finished_at = new Date().toISOString()
      _log('done', 'inseridas_total=' + inseridasTotal + ' paginas=' + pagina)
    } else {
      patch.proxima_pagina = pagina + 1
    }
    _saveDetails(rec, patch)
    return
  }
})
