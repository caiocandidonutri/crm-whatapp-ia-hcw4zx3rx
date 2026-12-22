// Relatório de erro do ErrorBoundary global (público, sem auth).
// POST /backend/v1/ops/error-report
//
// Por design NÃO tem requireAuth: é acionado quando a app cai no ErrorBoundary,
// possivelmente antes de qualquer sessão estar utilizável.
//
// PRIVACIDADE (crítica): o payload é só texto técnico do erro — error_id, route,
// message, stack e component_stack. O frontend NUNCA inclui dados de
// paciente/conversa, e o backend não grava em coleção nenhuma: só registra no
// log do servidor (stream "hooks" dos logs do Skip) e responde 204.
//
// Truncamento de segurança: message ~500 chars, stack/component_stack ~4000
// chars, body máximo aceito ~16KB (acima disso responde 204 sem processar nada).

routerAdd('POST', '/backend/v1/ops/error-report', (e) => {
  try {
    // JSVM: e.request.body() NÃO parseia o JSON em rotas de hook (bug
    // conhecido deste runtime) — usar e.requestInfo().body, que devolve o
    // objeto já parseado. Antes, rawBody era o ReadableStream cru → length
    // indefinido (0) e JSON.parse falhava → TODO relatório era descartado
    // ("JSON inválido") e o stack do ErrorBoundary nunca chegava ao log.
    const reqInfo = e.requestInfo ? e.requestInfo() : null
    const rawBody = reqInfo && reqInfo.body ? JSON.stringify(reqInfo.body) : null
    const bodySize = rawBody ? rawBody.length : 0

    // Limite de payload: body maior que 16KB é descartado sem processamento.
    if (bodySize > 16 * 1024) {
      console.log('[error-report] payload descartado (body > 16KB): ' + bodySize + ' bytes')
      return e.noContent(204)
    }

    let data = {}
    try {
      data = rawBody ? JSON.parse(rawBody) : {}
    } catch (_) {
      console.log('[error-report] payload descartado (JSON inválido)')
      return e.noContent(204)
    }

    // Trunca campos longos para não estourar o log.
    const trunc = (v, max) => {
      const s = v == null ? '' : String(v)
      return s.length > max ? s.slice(0, max) + '…(truncado)' : s
    }

    const errorId = trunc(data.error_id, 64)
    const route = trunc(data.route, 200)
    const message = trunc(data.message, 500)
    const stack = trunc(data.stack, 4000)
    const componentStack = trunc(data.component_stack, 4000)

    // Nada de dados de paciente/conversa passa por aqui — o frontend só envia
    // esses cinco campos técnicos.
    console.error(
      [
        '[error-report] relatório de erro do ErrorBoundary',
        'error_id: ' + errorId,
        'route: ' + route,
        'message: ' + message,
        'stack: ' + stack,
        'componentStack: ' + componentStack,
      ].join('\n'),
    )

    return e.noContent(204)
  } catch (err) {
    // Nunca derruba a rota: falha de parse/leitura vira só um log.
    console.error('[error-report] falha ao processar relatório: ' + String(err))
    return e.noContent(204)
  }
})
