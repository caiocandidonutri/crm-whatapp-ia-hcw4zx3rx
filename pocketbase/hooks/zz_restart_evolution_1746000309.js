/// <reference path="../pb_data/types.d.ts" />
/**
 * zz_restart_evolution_1746000309.js — [TEMPORÁRIO, rodada v0.0.446]
 *
 * Prova de vida da instância WhatsApp SEM enviar mensagem a paciente:
 * 1) GET /instance/connectionState/{name} — estado ANTES
 * 2) POST /instance/restart/{name} — reinicia a sessão (mantém pareamento;
 *    NÃO faz logout, NÃO gera QR novo, NÃO apaga instância)
 * 3) GET /instance/connectionState/{name} — estado DEPOIS
 * Tudo vai para console.log com prefixo [evolution-restart]. Autenticação
 * idêntica ao padrão do conciliador/ops_restart_instance (EVOLUTION_API_URL +
 * EVOLUTION_API_KEY no header apikey). Nenhuma mensagem é enviada.
 *
 * Convenção: rodada única — o arquivo será apagado na próxima rodada depois
 * que os logs provarem o resultado do restart.
 */
onBootstrap((e) => {
  e.next()

  try {
    var nomeInstancia = 'instance_1794858668780'

    var urlStr = ($secrets.get('EVOLUTION_API_URL') || '').trim()
    var apiKey = ($secrets.get('EVOLUTION_API_KEY') || '').trim()
    if (!urlStr || !apiKey) {
      console.log('[evolution-restart] PULADO: EVOLUTION_API_URL/EVOLUTION_API_KEY ausentes')
      return
    }
    var baseUrl = urlStr.endsWith('/') ? urlStr.slice(0, -1) : urlStr
    var headers = { apikey: apiKey, 'Content-Type': 'application/json' }

    var connectionState = function (etapa) {
      try {
        var r = $http.send({
          url: baseUrl + '/instance/connectionState/' + nomeInstancia,
          method: 'GET',
          headers: headers,
          timeout: 15,
        })
        var body = ''
        try {
          body = JSON.stringify(r.json || {})
        } catch (j) {
          body = String(r.raw || '').slice(0, 300)
        }
        console.log(
          '[evolution-restart] connectionState ' +
            etapa +
            ' http=' +
            r.statusCode +
            ' body=' +
            body,
        )
        return body
      } catch (err) {
        console.log('[evolution-restart] connectionState ' + etapa + ' FALHOU: ' + String(err))
        return ''
      }
    }

    var antes = connectionState('ANTES')

    try {
      var r2 = $http.send({
        url: baseUrl + '/instance/restart/' + nomeInstancia,
        method: 'POST',
        headers: headers,
        body: JSON.stringify({}),
        timeout: 45,
      })
      console.log(
        '[evolution-restart] restart http=' +
          r2.statusCode +
          ' body=' +
          String(JSON.stringify(r2.json || {})).slice(0, 300),
      )
    } catch (err2) {
      console.log('[evolution-restart] restart FALHOU: ' + String(err2))
    }

    connectionState('DEPOIS')

    // Marca auditoria local (sem validar regras, só registro)
    try {
      var rec = $app.findFirstRecordByFilter('whatsapp_instances', 'instance_name = {:n}', {
        n: nomeInstancia,
      })
      if (rec) {
        rec.set('last_instance_restart_at', new Date().toISOString().replace('T', ' '))
        $app.saveNoValidate(rec)
        console.log(
          '[evolution-restart] last_instance_restart_at atualizado (' + nomeInstancia + ')',
        )
      }
    } catch (err3) {
      console.log('[evolution-restart] falha ao marcar last_instance_restart_at: ' + String(err3))
    }

    console.log(
      '[evolution-restart] antes=' + antes + ' (restart de sessão Baileys pode levar minutos)',
    )
  } catch (err0) {
    console.log('[evolution-restart] erro inesperado: ' + String(err0))
  }
})
