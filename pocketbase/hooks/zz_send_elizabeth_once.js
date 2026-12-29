// zz_ TEMPORÁRIO — APAGAR depois da prova (convenção zz_* do projeto).
//
// One-shot: processa AGORA os 3 itens queued do chat 553197455649 (Elizabeth)
// no whatsapp_send_queue — liberação expressa autorizada pelo Dr. Caio
// (mensagens manuais do médico esperando há +24h, paciente foi a última a
// mandar; sem risco de colisão). O worker regular (whatsapp_send_queue)
// deveria fazer isso, mas o job não tem execução registrada ainda — este
// one-shot não depende dele.
//
//  1. Busca os 3 itens queued com bypass_shield=true do chat;
//  2. Confere sessão connected;
//  3. POST /message/sendText/{instance} (mesma payload do worker);
//  4. Em sucesso: item → sent (sent_at/evolution_key_id) e mensagem do chat
//     correspondente (mesma chave tripla message_id/instance/remote_jid)
//     promovida queued → sent. Em falha: retry_count+1 e next_retry_at +5min
//     (o worker assume depois).
//  5. sync_state 'zz_send_elizabeth_once' marca 'done' (idempotente).
//
// NÃO apaga nada, NÃO toca em kill-switch, prompt de IA, ai_agents nem infra
// do Mentor.
cronAdd('zz_send_elizabeth_once', '* * * * *', () => {
  const KEY = 'zz_send_elizabeth_once'
  const CHAT = '553197455649@s.whatsapp.net'
  const QUEUE = 'whatsapp_send_queue'
  const MESSAGES = 'whatsapp_messages'

  // Guard idempotente: já executou? sai.
  var guard = null
  try {
    guard = $app.findFirstRecordByFilter('sync_state', 'key = {:k}', { k: KEY })
  } catch (_) {}
  if (guard && guard.getString('last_status') === 'done') return

  var urlStr = ($secrets.get('EVOLUTION_API_URL') || '').trim()
  var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
  var baseUrl = urlStr.endsWith('/') ? urlStr.slice(0, -1) : urlStr
  if (!baseUrl || !apiKey) {
    $app.logger().warn('[zz-elizabeth] config ausente — abortando')
    return
  }

  // 1. Sessão precisa estar connected.
  var instName = ''
  try {
    var inst = $app.findFirstRecordByFilter('whatsapp_instances', "status = 'connected'")
    instName = inst.getString('instance_name')
  } catch (_) {}
  if (!instName) {
    $app
      .logger()
      .warn('[zz-elizabeth] nenhuma instância connected — sai sem marcar done (tenta de novo)')
    return
  }

  // 2. Itens alvo: queued + bypass_shield do chat da Elizabeth.
  var itens = []
  try {
    itens = $app.findRecordsByFilter(
      QUEUE,
      "remote_jid = {:rj} && status = 'queued' && bypass_shield = true",
      'created',
      10,
      0,
      { rj: CHAT },
    )
  } catch (err) {
    $app.logger().warn('[zz-elizabeth] falha ao buscar itens', 'err', String(err))
    return
  }
  if (!itens || itens.length === 0) {
    // Nada a fazer — marca done para não rodar forever.
    try {
      var col0 = $app.findCollectionByNameOrId('sync_state')
      if (!guard) {
        guard = new Record(col0)
        guard.set('key', KEY)
      }
      guard.set('last_status', 'done')
      guard.set('last_sync', new Date().toISOString().replace('T', ' '))
      guard.set('details', JSON.stringify({ nota: 'nenhum item queued bypass_shield do chat' }))
      $app.saveNoValidate(guard)
    } catch (errG) {
      $app.logger().warn('[zz-elizabeth] falha ao gravar guard vazio', 'err', String(errG))
    }
    return
  }

  var enviadas = 0
  var falhas = 0
  var detalhes = []
  for (var i = 0; i < itens.length; i++) {
    var q = itens[i]
    var text = q.getString('content') || ''
    try {
      var res = $http.send({
        url: baseUrl + '/message/sendText/' + instName,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: apiKey },
        body: JSON.stringify({ number: CHAT, text: text, delay: 1200, linkPreview: true }),
        timeout: 15,
      })
      var ok = res.statusCode === 200 || res.statusCode === 201
      var keyId = ok && res.json && res.json.key && res.json.key.id ? res.json.key.id : ''
      detalhes.push({
        id: q.id,
        msg_id: q.getString('message_id'),
        http: res.statusCode,
        ok: ok,
      })
      if (ok) {
        enviadas++
        q.set('status', 'sent')
        q.set('sent_at', new Date().toISOString())
        q.set('last_error', '')
        if (keyId) q.set('evolution_key_id', keyId)
        try {
          $app.saveNoValidate(q)
        } catch (_) {}

        // Promove a mensagem do chat queued → sent (mesma chave tripla).
        try {
          var mid = q.getString('message_id')
          if (mid) {
            var msgs = $app.findRecordsByFilter(
              MESSAGES,
              'message_id = {:mid} && instance_name = {:in} && remote_jid = {:rj}',
              '-created',
              1,
              0,
              { mid: mid, in: instName, rj: CHAT },
            )
            if (msgs && msgs.length > 0) {
              msgs[0].set('status', 'sent')
              $app.saveNoValidate(msgs[0])
            }
          }
        } catch (ePromo) {
          $app.logger().warn('[zz-elizabeth] falha ao promover msg', 'err', String(ePromo))
        }
      } else {
        falhas++
        var rc = (q.getInt('retry_count') || 0) + 1
        q.set('retry_count', rc)
        q.set('last_error', 'zz one-shot HTTP ' + res.statusCode)
        q.set('next_retry_at', new Date(Date.now() + 5 * 60 * 1000).toISOString())
        $app.saveNoValidate(q)
      }
    } catch (errSend) {
      falhas++
      var rc2 = (q.getInt('retry_count') || 0) + 1
      q.set('retry_count', rc2)
      q.set('last_error', 'zz one-shot exceção: ' + String(errSend))
      q.set('next_retry_at', new Date(Date.now() + 5 * 60 * 1000).toISOString())
      try {
        $app.saveNoValidate(q)
      } catch (_) {}
      detalhes.push({ id: q.id, ok: false, err: String(errSend).substring(0, 200) })
    }
  }

  // 3. Guard done (só quando TODOS os itens tiveram desfecho).
  if (falhas === 0) {
    try {
      var col = $app.findCollectionByNameOrId('sync_state')
      if (!guard) {
        guard = new Record(col)
        guard.set('key', KEY)
      }
      guard.set('last_status', 'done')
      guard.set('last_sync', new Date().toISOString().replace('T', ' '))
      guard.set('details', JSON.stringify({ enviadas: enviadas, itens: detalhes }))
      $app.saveNoValidate(guard)
    } catch (errG2) {
      $app.logger().warn('[zz-elizabeth] falha ao gravar sync_state', 'err', String(errG2))
    }
  }

  $app.logger().info('[zz-elizabeth] concluído enviadas=' + enviadas + ' falhas=' + falhas)
})
