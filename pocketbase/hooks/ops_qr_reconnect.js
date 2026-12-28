// [qr_reconnect] Reconexão autorizada pelo Dr. Caio (24/12/2026):
// logout da sessão morta + QR novo + preparação do backfill de 7 dias.
// NÃO envia mensagens, NÃO liga automações, NÃO apaga a instância.
// Contagens antes/depois ficam em sync_state key='qr_reconnect'.
routerAdd(
  'POST',
  '/backend/v1/ops/qr-reconnect',
  (e) => {
    // Sanitização central (padrão v0.0.431): valores que entram em URL nunca
    // são concatenados raw — aspas embutidas em secrets já quebraram o mirror.
    function limparValor(v) {
      var s = String(v == null ? '' : v).trim()
      if (s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') {
        s = s.slice(1, -1)
      }
      if (s.length >= 2 && s.charAt(0) === "'" && s.charAt(s.length - 1) === "'") {
        s = s.slice(1, -1)
      }
      return s
    }

    function agoraIso() {
      return new Date().toISOString().replace('T', ' ')
    }

    function contarMensagens(instanceName) {
      // COUNT via SQL direto (61k+ registros — findRecordsByFilter paginado é lento demais).
      try {
        var rows = $app
          .db()
          .newQuery(
            'SELECT COUNT(*) AS total, COALESCE(SUM(from_me), 0) AS enviadas, COALESCE(MAX(timestamp), 0) AS last_ts FROM whatsapp_messages WHERE instance_name = {:name}',
          )
          .bind({ name: instanceName })
          .all()
        var r = rows && rows.length > 0 ? rows[0] : {}
        return {
          total: Number(r.total || 0),
          enviadas: Number(r.enviadas || 0),
          recebidas: Number(r.total || 0) - Number(r.enviadas || 0),
          last_message_timestamp: Number(r.last_ts || 0),
        }
      } catch (cntErr) {
        $app.logger().warn('[qr_reconnect] contagem via SQL falhou', 'err', String(cntErr))
        return { total: -1, enviadas: -1, recebidas: -1, last_message_timestamp: 0 }
      }
    }

    function salvarSyncState(key, payload) {
      try {
        var rec
        try {
          rec = $app.findFirstRecordByFilter('sync_state', 'key = {:key}', { key: key })
        } catch (_) {
          rec = null
        }
        if (!rec) {
          var col = $app.findCollectionByNameOrId('sync_state')
          rec = new Record(col)
          rec.set('key', key)
        }
        try {
          rec.set('value', JSON.stringify(payload))
        } catch (_) {
          rec.set('value', String(JSON.stringify(payload)))
        }
        $app.saveNoValidate(rec)
      } catch (ssErr) {
        $app.logger().warn('[qr_reconnect] sync_state falhou', 'err', String(ssErr))
      }
    }

    var body = {}
    try {
      body = e.requestInfo().body || {}
    } catch (_) {}

    var instanceName = limparValor(body.instanceName)
    if (!instanceName) {
      // Sem nome: usa a instância mais recente da conta do usuário.
      try {
        var latest = $app.findRecordsByFilter(
          'whatsapp_instances',
          'user_id = {:userId}',
          '-updated',
          1,
          0,
          { userId: e.auth.id },
        )
        if (latest.length > 0) instanceName = latest[0].getString('instance_name')
      } catch (_) {}
    }
    if (!instanceName) {
      return e.json(400, { success: false, error: 'instanceName ausente' })
    }

    var record
    try {
      record = $app.findFirstRecordByFilter(
        'whatsapp_instances',
        'user_id = {:userId} && instance_name = {:name}',
        { userId: e.auth.id, name: instanceName },
      )
    } catch (_) {
      record = null
    }
    if (!record) {
      return e.json(404, { success: false, error: 'instancia_nao_encontrada', instanceName })
    }

    // (1) CONTAGEM ANTES — gravada em sync_state ANTES de mexer em qualquer coisa.
    var countsBefore = contarMensagens(instanceName)
    var syncPayload = {
      iniciado_em: agoraIso(),
      instancia: instanceName,
      antes: countsBefore,
      logout: '',
      connect: '',
    }
    salvarSyncState('qr_reconnect', syncPayload)
    $app
      .logger()
      .info(
        '[qr_reconnect] contagem antes: total=' +
          countsBefore.total +
          ' enviadas=' +
          countsBefore.enviadas +
          ' recebidas=' +
          countsBefore.recebidas +
          ' last_ts=' +
          countsBefore.last_message_timestamp,
        'instancia',
        instanceName,
      )

    var urlStr = limparValor($secrets.get('EVOLUTION_API_URL') || '')
    var apiUrl = urlStr.endsWith('/') ? urlStr.slice(0, -1) : urlStr
    var apiKey = limparValor($secrets.get('EVOLUTION_API_KEY') || '')
    if (!apiUrl || !apiKey) {
      return e.json(502, {
        success: false,
        error: 'evolution_nao_configurada',
        countsBefore: countsBefore,
      })
    }

    // (2) LOGOUT — encerra a sessão morta no servidor Evolution. Não apaga a instância.
    var logoutStatus = 0
    try {
      var logoutRes = $http.send({
        url: apiUrl + '/instance/logout/' + instanceName,
        method: 'DELETE',
        headers: { apikey: apiKey },
        timeout: 10,
      })
      logoutStatus = logoutRes.statusCode
    } catch (logoutErr1) {
      // Algumas versões da Evolution usam POST para logout.
      try {
        var logoutRes2 = $http.send({
          url: apiUrl + '/instance/logout/' + instanceName,
          method: 'POST',
          headers: { apikey: apiKey, 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
          timeout: 10,
        })
        logoutStatus = logoutRes2.statusCode
      } catch (logoutErr2) {
        logoutStatus = 0
        $app
          .logger()
          .warn('[qr_reconnect] logout falhou nas duas formas', 'err', String(logoutErr2))
      }
    }
    $app.logger().info('[qr_reconnect] logout http status=' + logoutStatus)
    syncPayload.logout = String(logoutStatus)
    salvarSyncState('qr_reconnect', syncPayload)

    // (3) QR NOVO via /instance/connect.
    var qrBase64 = ''
    var connectStatus = 0
    try {
      var connectRes = $http.send({
        url: apiUrl + '/instance/connect/' + instanceName,
        method: 'GET',
        headers: { apikey: apiKey },
        timeout: 15,
      })
      connectStatus = connectRes.statusCode
      if (connectRes.statusCode === 200 && connectRes.json && connectRes.json.base64) {
        qrBase64 = connectRes.json.base64
      } else if (connectRes.statusCode === 200 && connectRes.json) {
        var inner = connectRes.json.instance || connectRes.json.qrcode || connectRes.json
        if (inner && inner.base64) qrBase64 = inner.base64
      }
    } catch (connectErr) {
      $app.logger().error('[qr_reconnect] connect falhou', 'err', String(connectErr))
      syncPayload.connect = 'erro:' + String(connectErr).slice(0, 200)
      salvarSyncState('qr_reconnect', syncPayload)
      return e.json(502, {
        success: false,
        error: 'connect_falhou',
        logoutStatus: logoutStatus,
        countsBefore: countsBefore,
      })
    }

    syncPayload.connect = String(connectStatus)
    syncPayload.qr_gerado = qrBase64 ? true : false
    salvarSyncState('qr_reconnect', syncPayload)

    if (!qrBase64) {
      // Instância pode já estar 'open' (sem QR a gerar) — informa estado real.
      var estado = ''
      try {
        var stRes = $http.send({
          url: apiUrl + '/instance/connectionState/' + instanceName,
          method: 'GET',
          headers: { apikey: apiKey },
          timeout: 10,
        })
        if (stRes.statusCode === 200 && stRes.json && stRes.json.instance) {
          estado = stRes.json.instance.state || ''
        }
      } catch (_) {}
      return e.json(200, {
        success: true,
        qrGerado: false,
        connectionState: estado,
        logoutStatus: logoutStatus,
        countsBefore: countsBefore,
        instanceName: instanceName,
      })
    }

    // Persiste o QR e prepara o backfill de 7 dias (campos blindados — podem não existir).
    try {
      record.set('status', 'qrcode')
    } catch (_) {}
    try {
      record.set('qrcode_base64', qrBase64)
    } catch (_) {}
    try {
      record.set('qr_updated_at', new Date())
    } catch (_) {}
    try {
      record.set('sync_period_days', 7)
    } catch (_) {}
    try {
      record.set('is_importing_history', true)
      record.set('import_messages_count', 0)
      record.set('import_total_count', 0)
      record.set('import_started_at', agoraIso())
      record.set('import_finished_at', '')
    } catch (_) {}
    try {
      record.set('last_message_error', '')
    } catch (_) {}
    $app.saveNoValidate(record)

    $app
      .logger()
      .info('[qr_reconnect] QR novo gravado no registro da instância — aguardando escaneio')

    return e.json(200, {
      success: true,
      qrGerado: true,
      qrBase64: qrBase64,
      qrUpdatedAt: new Date().toISOString(),
      logoutStatus: logoutStatus,
      connectStatus: connectStatus,
      countsBefore: countsBefore,
      instanceName: instanceName,
    })
  },
  $apis.requireAuth(),
)

// (5) PROVA FINAL: contagem depois + estado da conexão, registrada em sync_state.
routerAdd(
  'GET',
  '/backend/v1/ops/qr-reconnect-status',
  (e) => {
    function limparValor2(v) {
      var s = String(v == null ? '' : v).trim()
      if (s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') {
        s = s.slice(1, -1)
      }
      if (s.length >= 2 && s.charAt(0) === "'" && s.charAt(s.length - 1) === "'") {
        s = s.slice(1, -1)
      }
      return s
    }

    var instanceName = limparValor2(e.request.url.query().get('instanceName'))
    if (!instanceName) return e.badRequestError('instanceName is required')

    var record
    try {
      record = $app.findFirstRecordByFilter(
        'whatsapp_instances',
        'user_id = {:userId} && instance_name = {:name}',
        { userId: e.auth.id, name: instanceName },
      )
    } catch (_) {
      record = null
    }
    if (!record) return e.json(404, { error: 'instancia_nao_encontrada' })

    var counts = { total: -1, enviadas: -1, recebidas: -1, last_message_timestamp: 0 }
    try {
      var rows = $app
        .db()
        .newQuery(
          'SELECT COUNT(*) AS total, COALESCE(SUM(from_me), 0) AS enviadas, COALESCE(MAX(timestamp), 0) AS last_ts FROM whatsapp_messages WHERE instance_name = {:name}',
        )
        .bind({ name: instanceName })
        .all()
      var r = rows && rows.length > 0 ? rows[0] : {}
      counts = {
        total: Number(r.total || 0),
        enviadas: Number(r.enviadas || 0),
        recebidas: Number(r.total || 0) - Number(r.enviadas || 0),
        last_message_timestamp: Number(r.last_ts || 0),
      }
    } catch (_) {}

    var estado = ''
    var urlStr = limparValor2($secrets.get('EVOLUTION_API_URL') || '')
    var apiUrl = urlStr.endsWith('/') ? urlStr.slice(0, -1) : urlStr
    var apiKey = limparValor2($secrets.get('EVOLUTION_API_KEY') || '')
    if (apiUrl && apiKey) {
      try {
        var stRes = $http.send({
          url: apiUrl + '/instance/connectionState/' + instanceName,
          method: 'GET',
          headers: { apikey: apiKey },
          timeout: 10,
        })
        if (stRes.statusCode === 200 && stRes.json && stRes.json.instance) {
          estado = stRes.json.instance.state || ''
        }
      } catch (_) {}
    }

    var syncBefore = null
    try {
      var ss = $app.findFirstRecordByFilter('sync_state', 'key = {:key}', { key: 'qr_reconnect' })
      if (ss) {
        try {
          syncBefore = JSON.parse(ss.getString('value') || 'null')
        } catch (_) {
          syncBefore = null
        }
      }
    } catch (_) {}

    var diff = {
      total:
        counts.total >= 0 && syncBefore && syncBefore.antes && syncBefore.antes.total >= 0
          ? counts.total - syncBefore.antes.total
          : null,
      recebidas:
        counts.recebidas >= 0 && syncBefore && syncBefore.antes && syncBefore.antes.recebidas >= 0
          ? counts.recebidas - syncBefore.antes.recebidas
          : null,
      enviadas:
        counts.enviadas >= 0 && syncBefore && syncBefore.antes && syncBefore.antes.enviadas >= 0
          ? counts.enviadas - syncBefore.antes.enviadas
          : null,
    }

    $app
      .logger()
      .info(
        '[qr_reconnect] prova final: state=' +
          estado +
          ' total=' +
          counts.total +
          ' enviadas=' +
          counts.enviadas +
          ' recebidas=' +
          counts.recebidas +
          ' diff_total=' +
          diff.total,
      )

    // Registra a prova no sync_state (sem sobrescrever "antes").
    try {
      var rec3 = null
      try {
        rec3 = $app.findFirstRecordByFilter('sync_state', 'key = {:key}', { key: 'qr_reconnect' })
      } catch (_) {}
      if (rec3) {
        var payload = syncBefore || {}
        payload.depois = counts
        payload.diff = diff
        payload.connection_state = estado
        payload.prova_em = new Date().toISOString().replace('T', ' ')
        rec3.set('value', JSON.stringify(payload))
        $app.saveNoValidate(rec3)
      }
    } catch (_) {}

    return e.json(200, {
      instanceName: instanceName,
      connectionState: estado,
      statusLocal: record.getString('status'),
      counts: counts,
      before: syncBefore ? syncBefore.antes : null,
      diff: diff,
    })
  },
  $apis.requireAuth(),
)
