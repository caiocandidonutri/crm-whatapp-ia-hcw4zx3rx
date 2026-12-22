// Tolerância a falha no BOOT do chunk da rota e a erros fora da árvore React —
// sem dependências. Dois caminhos são cobertos:
//
// 1) unhandledrejection: o lazy import do React Router lança a promise
//    rejeitada em window ("Uncaught (in promise)"), que o ErrorBoundary de
//    componente NUNCA vê (não há render do componente). Chunk-error reporta ao
//    servidor e recarrega UMA vez; outros erros só reportam.
//
// 2) window.onerror: erros síncronos que escapam de qualquer boundary
//    (top-level do módulo da rota, handlers de evento, timers). Reporta ao
//    servidor SEM recarregar (reload aqui apagaria o rastro e poderia criar
//    loop em erro determinístico de boot).
//
// Falha do próprio POST nunca é engolida em silêncio total: cai em
// console.error visível com prefixo [error-report].
//
// Idempotente entre HMR: guarda no window para não duplicar os listeners.
//
// PRIVACIDADE: só texto técnico do erro (rota, message, stack), nunca dados de
// paciente/conversa — mesma política da rota do backend.

interface WindowRouteErrorHandlers {
  __crmRouteErrorHandlerInstalled?: boolean
  __crmRouteErrorReloaded?: boolean
}

const w = window as unknown as WindowRouteErrorHandlers

const RELOADED_KEY = 'crm:route-error-reload'

function reportRouteError(kind: string, message: string, stack: string): void {
  try {
    // Mesma base do cliente PocketBase (env pública VITE_POCKETBASE_URL).
    const base = import.meta.env.VITE_POCKETBASE_URL
    if (!base || typeof base !== 'string') {
      // Sem base configurada não há para onde reportar: deixa o rastro no console.
      console.error(
        '[error-report] VITE_POCKETBASE_URL ausente — erro não reportado:',
        kind,
        message,
      )
      return
    }
    const payload = JSON.stringify({
      error_id: 'route-' + Date.now().toString(36),
      message: ('[' + kind + '] ' + (message || '')).slice(0, 500),
      stack: (stack || '').slice(0, 4000),
      component_stack: '',
      route: window.location.pathname,
    })
    fetch(base + '/backend/v1/ops/error-report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true,
    }).catch((err) => {
      // Falha de rede no report NÃO engole o log: console.error visível.
      console.error('[error-report] falha ao enviar relatório (' + kind + '):', err)
    })
  } catch (err) {
    // nunca deixa o relatório quebrar o carregamento, mas registra o porquê
    console.error('[error-report] exceção ao montar relatório (' + kind + '):', err)
  }
}

function isChunkError(message: string, stack: string): boolean {
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|dynamically imported module/i.test(
    message + ' ' + stack,
  )
}

function reloadOnceForChunk(): void {
  // Evita loop de recarga: só um reload automático por sessão.
  let alreadyReloaded = false
  try {
    alreadyReloaded = window.sessionStorage.getItem(RELOADED_KEY) === '1'
    window.sessionStorage.setItem(RELOADED_KEY, '1')
  } catch {
    // sessionStorage indisponível — segue sem flag (o reload é único pelo
    // __crmRouteErrorReloaded abaixo)
  }
  if (alreadyReloaded || w.__crmRouteErrorReloaded) return
  w.__crmRouteErrorReloaded = true
  window.location.reload()
}

export function installRouteErrorHandler(): void {
  if (w.__crmRouteErrorHandlerInstalled) return
  w.__crmRouteErrorHandlerInstalled = true

  window.addEventListener('unhandledrejection', (event) => {
    const reason: unknown = event?.reason
    const msg = reason instanceof Error ? reason.message : String(reason ?? '')
    const stack = reason instanceof Error && reason.stack ? reason.stack : ''

    if (isChunkError(msg, stack)) {
      reportRouteError('chunk-load', msg, stack)
      reloadOnceForChunk()
      return
    }
    // Erros de promise fora da árvore React (boot de módulo, timers, handlers
    // assíncronos): reporta sem recarregar — reload em erro determinístico
    // viraria loop e apagaria o rastro.
    reportRouteError('unhandled-rejection', msg, stack)
  })

  window.addEventListener('error', (event) => {
    const err = event?.error
    const msg = err instanceof Error ? err.message : String(event?.message ?? '')
    const stack = err instanceof Error && err.stack ? err.stack : ''
    // Recursos externos (img/script) quebrados não são erros de app: ignora.
    if (event?.target && event.target !== window && (event.target as HTMLElement)?.tagName) return
    if (isChunkError(msg, stack)) {
      reportRouteError('chunk-load', msg, stack)
      reloadOnceForChunk()
      return
    }
    reportRouteError('window-error', msg, stack)
  })
}
