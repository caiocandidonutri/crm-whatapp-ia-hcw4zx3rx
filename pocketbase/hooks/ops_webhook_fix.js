// RECONFIGURAR O WEBHOOK DA EVOLUTION — POST /backend/v1/ops/webhook-fix?token=...[&instance=...][&confirm=1]
//
// O que estava errado: a rota apontava o webhook para a instância
// `instance_1794858668780` (que está em 'connecting' e não é a que recebe) e
// gravava o host `shrd04` fixo no código. Quando a instância mudou de host, o
// endereço gravado virou `shrd00` — host que não existe mais — e todo evento
// passou a bater numa porta fechada: a mensagem chegava no WhatsApp e não no CRM.
//
// Agora:
//   · a instância é resolvida pela que está de fato conectada (com número);
//   · o host sai da própria requisição (`e.request.host`), então acompanha a
//     instância quando ela muda de host — foi a causa raiz da última quebra;
//   · sem `confirm=1` é só simulação, nada é alterado;
//   · a lista de eventos passa a incluir CHATS_UPDATE, que é o que traz o
//     "lido" do celular para o CRM.
routerAdd('POST', '/backend/v1/ops/webhook-fix', (e) => {
  var token = e.request.header.get('X-CRM-Token') || e.request.url.query().get('token') || ''
  if (!$secrets.get('OPS_DIAG_TOKEN') || token !== $secrets.get('OPS_DIAG_TOKEN')) {
    return e.json(401, { success: false, error: 'unauthorized' })
  }
  var q = e.request.url.query()
  var aplicar = q.get('confirm') === '1'
  var pedida = q.get('instance') || ''

  var apiUrl = ($secrets.get('EVOLUTION_API_URL') || '').replace(/\/$/, '')
  var apiKey = $secrets.get('EVOLUTION_API_KEY') || ''
  if (!apiUrl || !apiKey) return e.json(200, { erro: 'credenciais Evolution ausentes' })

  // ---- 1. Qual instância é a de verdade ----
  var inst = null
  try {
    if (pedida) {
      inst = $app.findFirstRecordByFilter('whatsapp_instances', 'instance_name = {:n}', {
        n: pedida,
      })
    }
  } catch (_) {}
  if (!inst) {
    try {
      var conectadas = $app.findRecordsByFilter(
        'whatsapp_instances',
        'status = "connected"',
        '-updated',
        5,
        0,
      )
      for (var i = 0; i < conectadas.length; i++) {
        // a que tem número real é a que recebe mensagem
        if (conectadas[i].getString('phone_number')) {
          inst = conectadas[i]
          break
        }
      }
      if (!inst && conectadas.length > 0) inst = conectadas[0]
    } catch (_) {}
  }
  if (!inst) return e.json(200, { erro: 'nenhuma instância conectada encontrada' })

  var instancia = inst.getString('instance_name')
  var hostAtual = e.request.host
  var alvo = 'https://' + hostAtual + '/backend/v1/whatsapp/webhook'

  var out = {
    modo: aplicar ? 'APLICADO' : 'SIMULACAO',
    instancia: instancia,
    telefone: inst.getString('phone_number'),
    host_atual: hostAtual,
    url_alvo: alvo,
  }

  // ---- 2. Estado atual ----
  try {
    var r1 = $http.send({
      url: apiUrl + '/webhook/find/' + instancia,
      method: 'GET',
      headers: { apikey: apiKey },
      timeout: 20,
    })
    var atual = r1.json || {}
    var dentro = atual.webhook && typeof atual.webhook === 'object' ? atual.webhook : atual
    out.webhook_atual = {
      url: dentro.url || '',
      enabled: dentro.enabled,
      eventos: (dentro.events || []).length,
      tem_upsert: (dentro.events || []).indexOf('MESSAGES_UPSERT') >= 0,
      tem_chats_update: (dentro.events || []).indexOf('CHATS_UPDATE') >= 0,
      mesmo_host: String(dentro.url || '').indexOf('//' + hostAtual + '/') >= 0,
    }
  } catch (e1) {
    out.erro_ler = String(e1)
  }

  if (!aplicar) return e.json(200, out)

  // ---- 3. Aplicar ----
  var eventos = [
    'APPLICATION_STARTUP',
    'QRCODE_UPDATED',
    'MESSAGES_SET',
    'MESSAGES_UPSERT',
    'MESSAGES_UPDATE',
    'MESSAGES_DELETE',
    'SEND_MESSAGE',
    'CONTACTS_SET',
    'CONTACTS_UPSERT',
    'CONTACTS_UPDATE',
    'PRESENCE_UPDATE',
    'CHATS_SET',
    'CHATS_UPSERT',
    'CHATS_UPDATE',
    'CHATS_DELETE',
    'GROUPS_UPSERT',
    'GROUP_UPDATE',
    'GROUP_PARTICIPANTS_UPDATE',
    'CONNECTION_UPDATE',
    'CALL',
  ]

  try {
    var r2 = $http.send({
      url: apiUrl + '/webhook/set/' + instancia,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: apiKey },
      body: JSON.stringify({
        webhook: { enabled: true, url: alvo, byEvents: false, base64: false, events: eventos },
      }),
      timeout: 30,
    })
    out.set_status = r2.statusCode
    out.set_resposta = (r2.json && JSON.stringify(r2.json).substring(0, 300)) || ''
  } catch (e2) {
    out.erro_set = String(e2)
    return e.json(200, out)
  }

  // ---- 4. Confirmar ----
  try {
    var r3 = $http.send({
      url: apiUrl + '/webhook/find/' + instancia,
      method: 'GET',
      headers: { apikey: apiKey },
      timeout: 20,
    })
    var depois = r3.json || {}
    var d2 = depois.webhook && typeof depois.webhook === 'object' ? depois.webhook : depois
    out.webhook_depois = {
      url: d2.url || '',
      enabled: d2.enabled,
      eventos: (d2.events || []).length,
      mesmo_host: String(d2.url || '').indexOf('//' + hostAtual + '/') >= 0,
    }
    // Marca a regravação no banco (auditoria). NÃO toca em last_webhook_event_at:
    // esse campo é a prova de silêncio usada pelo monitor.
    try {
      inst.set('last_webhook_reconfigured_at', new Date().toISOString())
      inst.set('webhook_events', String(eventos.length))
      $app.saveNoValidate(inst)
    } catch (_) {}
  } catch (e3) {
    out.erro_confirmar = String(e3)
  }

  return e.json(200, out)
})
