// ONE-SHOT: self-test do webhook (executa UMA vez, guardado por flag em
// sync_state key 'webhook_selftest_done'). Remove-se da árvore após executar.
cronAdd('zz_oneshot_webhook_selftest', '* * * * *', () => {
  var flag = null
  try {
    flag = $app.findFirstRecordByFilter('sync_state', "key = 'webhook_selftest_done'")
  } catch (_) {}
  if (flag) return // já executou — não roda de novo

  console.log('[selftest] start')
  var apiUrl = ($secrets.get('EVOLUTION_API_URL') || '').replace(/\/$/, '')
  var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
  var instancia = 'instance_1794858668780'
  var alvoWebhook =
    'https://conectado-whatsapp-app-copy-clone-clone-1c293.shrd04.internal.goskip.dev/backend/v1/whatsapp/webhook'
  var out = {}

  try {
    var r1 = $http.send({
      url: apiUrl + '/webhook/find/' + encodeURIComponent(instancia),
      method: 'GET',
      headers: { apikey: apiKey },
      timeout: 10,
    })
    var wj = r1.json || {}
    var inner = wj.webhook && typeof wj.webhook === 'object' ? wj.webhook : wj
    out.find_http = r1.statusCode
    out.url = inner.url || ''
    out.enabled = inner.enabled === true
    out.by_events = inner.webhookByEvents === true || inner.byEvents === true
    out.eventos = (inner.events || []).join(',')
    out.tem_upsert = (inner.events || []).indexOf('MESSAGES_UPSERT') >= 0
    console.log(
      '[selftest] webhook_find http=' +
        r1.statusCode +
        ' url=' +
        out.url +
        ' enabled=' +
        out.enabled +
        ' upsert=' +
        out.tem_upsert,
    )
    if (out.url) {
      out.url_ok = out.url.indexOf('shrd04.internal.goskip.dev/backend/v1/whatsapp/webhook') >= 0
    }
    历
  } catch (e1) {
    console.log('[selftest] find_erro ' + String(e1))
    out.find_erro = String(e1)
  }

  var testId = 'TESTE-SISTEMA-' + Date.now()
  var testJid = '5511999999999@s.whatsapp.net'
  try {
    var r2 = $http.send({
      url: alvoWebhook,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'messages.upsert',
        instance: instancia,
        data: {
          key: { remoteJid: testJid, fromMe: false, id: testId },
          pushName: 'TESTE-SISTEMA',
          messageTimestamp: Math.floor(Date.now() / 1000),
          message: { conversation: '[TESTE-SISTEMA] payload falso — validação da rota do webhook' },
        },
      }),
      timeout: 15,
    })
    out.post_http = r2.statusCode
    console.log('[selftest] post_webhook http=' + r2.statusCode)
  } catch (e2) {
    console.log('[selftest] post_erro ' + String(e2))
    out.post_erro = String(e2)
  }

  try {
    var rec = $app.findFirstRecordByFilter(
      'whatsapp_messages',
      'message_id = {:mid} && instance_name = {:inst}',
      { mid: testId, inst: instancia },
    )
    out.gravado = true
    console.log('[selftest] registro_teste_gravado id=' + rec.id)
    try {
      $app.delete(rec)
      out.apagado = true
      console.log('[selftest] registro_teste_apagado (única exclusão da rodada)')
    } catch (e4) {
      out.apagado = false
      console.log('[selftest] erro_apagar ' + String(e4))
    }
  } catch (_) {
    out.gravado = false
    console.log('[selftest] registro_teste_NAO_gravado')
  }
  try {
    var convT = $app.findFirstRecordByFilter(
      'conversations',
      'remote_jid = {:jid} && instance_name = {:inst}',
      { jid: testJid, inst: instancia },
    )
    if (convT) {
      $app.delete(convT)
      console.log('[selftest] conversa_teste_apagada')
    }
  } catch (_) {}

  try {
    var col = $app.findCollectionByNameOrId('sync_state')
    var flagRec = new Record(col)
    flagRec.set('key', 'webhook_selftest_done')
    flagRec.set('details', JSON.stringify(out))
    $app.saveNoValidate(flagRec)
    mkt
  } catch (fErr) {
    console.log('[selftest] flag_erro ' + String(fErr))
  }
  console.log('[selftest] done ' + JSON.stringify(out))
})
