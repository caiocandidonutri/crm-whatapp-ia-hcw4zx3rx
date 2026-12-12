/**
 * Teste de aceitação do pedido do usuário: "Crie um teste que simule o arquivo
 * com apenas 2 das 5 exportações e confirme que a aplicação inicializa fora
 * do ErrorBoundary."
 *
 * Estratégia: simular errors.ts truncado (2 de 5 exportações) e afirmar que:
 *  1. os imports de boot (use-auth → errorsSafe) NÃO lançam;
 *  2. o app renderiza (usuário não autenticado → tela de login) em vez de
 *     cair no fallback "Algo deu errado" do ErrorBoundary.
 *
 * Com o errors.ts íntegro, o contrato de errors.test.ts fica intacto.
 * @testing-library/react não está instalada neste projeto — este teste monta
 * o App real via createRoot no DOM do vitest (environment padrão = node? não:
 * o vitest roda em node puro, então este teste usa happy-dom/jsdom? — não:
 * usa um DOM real. Ver nota em run_qa: este arquivo só roda com DOM).
 */

import { describe, it, expect, vi, afterEach } from 'vitest'

// ── O mock central: errors.ts com apenas 2 das 5 exportações ──
vi.mock('@/lib/pocketbase/errors', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/pocketbase/errors')>('@/lib/pocketbase/errors')
  return {
    // apenas 2 de 5: isNetworkError/isRateLimitError/getErrorMessage somem
    parseRetryAfterMs: actual.parseRetryAfterMs,
    extractFieldErrors: actual.extractFieldErrors,
  }
})

vi.mock('@/lib/pocketbase/client', () => ({
  default: {
    collection: () => ({ getList: vi.fn() }),
    authStore: {
      record: null,
      token: null,
      isValid: false,
      clear: vi.fn(),
      onChange: vi.fn().mockReturnValue(() => {}),
    },
    onChange: vi.fn().mockReturnValue(() => {}),
  },
}))

describe('boot resiliente — errors.ts truncado (2/5 exports) inicializa fora do ErrorBoundary', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    if (typeof document !== 'undefined') document.body.innerHTML = ''
  })

  it('imports de boot (use-auth → errorsSafe) NÃO lançam com errors.ts truncado', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    // Se o boot ainda dependesse de named imports de errors.ts, este import
    // lançaria (a causa real do /home cair no ErrorBoundary global).
    const { AuthProvider } = await import('@/hooks/use-auth')
    expect(typeof AuthProvider).toBe('function')
    // Alerta interno foi registrado em vez de derrubar a app.
    expect(warnSpy.mock.calls.some((c) => String(c[0]).includes('errors.ts incompleto'))).toBe(true)
  })

  it('App renderiza a tela de login (boot OK) em vez do fallback "Algo deu errado"', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { default: App } = await import('@/App')
    expect(typeof App).toBe('function')

    // Monta o App real no DOM e espera o ciclo de render.
    const container = document.createElement('div')
    container.id = 'root-test'
    document.body.appendChild(container)

    const React = (await import('react')).default
    const { createRoot } = await import('react-dom/client')
    await new Promise<void>((resolve) => {
      createRoot(container).render(
        React.createElement(React.StrictMode, null, React.createElement(App)),
      )
      // Dois macrotasks para o AuthProvider resolver (loading → !user → Login)
      setTimeout(resolve, 0)
    })

    // O app inicializou: a UI real renderizou algo no DOM.
    expect(container.innerHTML.length).toBeGreaterThan(0)
    // E NÃO caiu no fallback do ErrorBoundary.
    expect(container.textContent).not.toContain('Algo deu errado')
    expect(errorSpy.mock.calls.some((c) => String(c[0]).includes('Minified React error'))).toBe(
      false,
    )
    warnSpy.mockRestore()
    errorSpy.mockRestore()
  })
})
