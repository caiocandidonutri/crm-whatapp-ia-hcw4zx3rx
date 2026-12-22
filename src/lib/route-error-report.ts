// Tolerância a falha no BOOT do chunk da rota — sem dependências.
// O lazy import do React Router lança a promise rejeitada em window ("Uncaught
// (in promise)"), que o ErrorBoundary de componente NUNCA vê (não há render
// do componente). Este handler captura a rejeição, reporta ao servidor
// (POST /backend/v1/ops/error-report, mesma rota do ErrorBoundary global) e
// recarrega a página uma única vez: o chunk volta do cache do servidor após o
// deploy e a rota abre normalmente, sem cair no boundary global sem rastro.
//
// Idempotente entre HMR: guarda no window para não duplicar o listener.
//
// PRIVACIDADE: só texto técnico do erro (rota, message, stack), nunca dados de
// paciente/conversa — mesma política da rota do backend.

interface WindowRouteErrorHandlers {
  __crmRouteErrorHandlerInstalled?: boolean
  __crmRouteErrorReloaded?: boolean
}

const w = window as unknown as WindowRouteErrorHandlers

function reportRouteError(kind: string, message: string, stack: string): void {
  try {
    // Mesma base do cliente PocketBase (env pública VITE_POCKETBASE_URL).
    const base = import.meta.env.VITE_POCKETBASE_URL
    if (!base || typeof base !== 'string') return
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
    }).catch(() => {
      // silencioso — a app pode estar fora do ar
    })
  } catch {
    // nunca deixa o relatório quebrar o carregamento
  }
}

export function installRouteErrorHandler(): void {
  if (w.__crmRouteErrorHandlerInstalled) return
  w.__crmRouteErrorHandlerInstalled = true

  window.addEventListener('unhandledrejection', (event) => {
    const reason: unknown = event?.reason
    const msg = reason instanceof Error ? reason.message : String(reason ?? '')
    const stack = reason instanceof Error && reason.stack ? reason.stack : ''
    const isChunkError =
      /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|dynamically imported module/i.test(
        msg + ' ' + stack,
      )
    if (!isChunkError) return

    // Evita loop de recarga: só um reload automático por sessão.
    const reloadedKey = 'crm:route-error-reload'
    let alreadyReloaded = false
    try {
      alreadyReloaded = window.sessionStorage.getItem(reloadedKey) === '1'
      window.sessionStorage.setItem(reloadedKey, '1')
    } catch {
      // sessionStorage indisponível — segue sem flag (o reload é único pelo
      // __crmRouteErrorReloaded abaixo)
    }
    if (alreadyReloaded || w.__crmRouteErrorReloaded) return
    w.__crmRouteErrorReloaded = true

    reportRouteError('chunk-load', msg, stack)
    window.location.reload()
  })
}
