/**
 * Teste: "Crie um teste que simule o arquivo com apenas 2 das 5 exportações
 * e confirme que a aplicação inicializa fora do ErrorBoundary."
 *
 * Estratégia: simular o errors.ts TRUNCADO (só 2 das 5 exportações) e
 * verificar que o resolveErrorsExports + resilient (imports de boot) NÃO
 * lançam no boot do módulo — ou seja, a aplicação inicializa em vez de cair
 * no ErrorBoundary global. Com o errors.ts íntegro, o contrato atual de
 * errors.test.ts continua intacto (arquivo não alterado).
 */

import { describe, it, expect, vi, afterEach } from 'vitest'

describe('errorsFallback — boot resiliente quando errors.ts está truncado', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('imports de boot (resilient) NÃO lançam com o errors.ts truncado (2/5 exports)', async () => {
    // Simula o arquivo truncado: mantém só 2 das 5 exportações exigidas pelo
    // contrato (as 3 que resilient.ts importa no boot — justamente as que
    // historicamente derrubam a /home no ErrorBoundary global).
    vi.resetModules()
    vi.doMock('./errors', async () => {
      const actual = await vi.importActual<typeof import('./errors')>('./errors')
      return {
        parseRetryAfterMs: actual.parseRetryAfterMs,
        extractFieldErrors: actual.extractFieldErrors,
      }
    })

    // Estes imports são os mesmos executados no boot do bundle —
    // se errors.ts truncado derruba a app, é AQUI que lançaria.
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { safePbQuery, safePbFullList } = await import('./resilient')
    expect(typeof safePbQuery).toBe('function')
    expect(typeof safePbFullList).toBe('function')

    // Nenhum throw no boot: a importação acima concluiu. O alerta interno
    // deve ter sido registrado (console.warn), não uma exceção.
    expect(warnSpy).toHaveBeenCalled()
    const warned = warnSpy.mock.calls.map((c) => String(c[0])).join(' ')
    expect(warned).toContain('errors.ts incompleto')
  })

  it('com errors.ts truncado, safePbQuery ainda funciona (fallback 429 ativo)', async () => {
    vi.resetModules()
    vi.doMock('./errors', async () => {
      const actual = await vi.importActual<typeof import('./errors')>('./errors')
      return {
        parseRetryAfterMs: actual.parseRetryAfterMs,
        extractFieldErrors: actual.extractFieldErrors,
      }
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { safePbQuery } = await import('./resilient')
    // 429 (não reconhecido pelo errors.ts truncado, mas pelo fallback local)
    // não deve derrubar: safePbQuery retorna o fallback silenciosamente.
    let calls = 0
    const fn429 = vi.fn().mockImplementation(async () => {
      calls++
      const err = new Error('Too Many Requests (429)')
      ;(err as any).status = 429
      throw err
    })
    const res = await safePbQuery(fn429, { fallback: ['ok'], maxRetries: 1, timeoutMs: 500 })
    expect(res).toEqual(['ok'])
    expect(calls).toBeGreaterThanOrEqual(1)
  })

  it('fallback local identifica rede/abort/429 exatamente como o errors.ts íntegro', async () => {
    const fb = await import('./errorsFallback')
    const real = await import('./errors')

    // rede / status 0 / abort — mesma semântica do contrato
    expect(fb.isNetworkError(new Error('Failed to fetch'))).toBe(true)
    expect(fb.isNetworkError(new Error('AbortError: signal is aborted without reason'))).toBe(true)
    expect(fb.isNetworkError({ status: 0 })).toBe(true)
    expect(fb.isNetworkError(null)).toBe(false)
    expect(fb.isNetworkError(new Error('Normal validation error'))).toBe(false)

    // 429
    expect(fb.isRateLimitError({ status: 429 })).toBe(true)
    expect(fb.isRateLimitError(new Error('Too Many Requests (429)'))).toBe(true)
    expect(fb.isRateLimitError(new Error('Validation error'))).toBe(false)

    // clamp 500–30000ms, fallback 1500
    expect(fb.parseRetryAfterMs({ response: { headers: { 'retry-after': '2' } } })).toBe(2000)
    expect(fb.parseRetryAfterMs({ response: { headers: { 'retry-after': '0.1' } } })).toBe(500)
    expect(fb.parseRetryAfterMs({ response: { headers: { 'retry-after': '60' } } })).toBe(30000)
    expect(fb.parseRetryAfterMs({}, 1500)).toBe(1500)

    // parity com errors.ts real (importações de boot e componentes)
    for (const input of [
      new Error('Failed to fetch'),
      new Error('AbortError: signal is aborted without reason'),
      { status: 503 },
      { status: 401 },
      null,
      undefined,
    ] as unknown[]) {
      expect(fb.isNetworkError(input)).toBe(real.isNetworkError(input))
    }

    // extractFieldErrors / getErrorMessage — caminho estrutural equivalente
    const structured = { response: { data: { name: { message: 'campo obrigatório' } } } }
    expect(fb.extractFieldErrors(structured)).toEqual({ name: 'campo obrigatório' })
    expect(fb.getErrorMessage(structured)).toBe('campo obrigatório')
    expect(fb.getErrorMessage(new Error('falha genérica'))).toBe('falha genérica')
  })

  it('resolveErrorsExports usa o módulo íntegro sem avisar, e o truncado com aviso', async () => {
    const fb = await import('./errorsFallback')
    const real = await import('./errors')

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    // íntegro: nenhuma exportação faltando — sem aviso
    const resolvedIntact = fb.resolveErrorsExports(real)
    expect(resolvedIntact.isNetworkError).toBe(real.isNetworkError)
    expect(resolvedIntact.getErrorMessage).toBe(real.getErrorMessage)
    expect(warnSpy).not.toHaveBeenCalled()

    // truncado (2/5): aviso + fallback local preenche as 3 faltantes
    const truncated = {
      parseRetryAfterMs: real.parseRetryAfterMs,
      extractFieldErrors: real.extractFieldErrors,
    }
    const resolvedTruncated = fb.resolveErrorsExports(truncated)
    expect(warnSpy).toHaveBeenCalled()
    expect(resolvedTruncated.isNetworkError).toBe(fb.isNetworkError)
    expect(resolvedTruncated.isRateLimitError).toBe(fb.isRateLimitError)
    expect(resolvedTruncated.getErrorMessage).toBe(fb.getErrorMessage)
    expect(resolvedTruncated.parseRetryAfterMs).toBe(real.parseRetryAfterMs)
  })
})
