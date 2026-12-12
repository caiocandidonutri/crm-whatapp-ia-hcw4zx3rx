/**
 * Fallbacks de boot para os utilitários de erro de rede.
 *
 * O arquivo src/lib/pocketbase/errors.ts já truncou 9 vezes no histórico deste
 * projeto. Quando isso acontece, TODO módulo que o importa via named import
 * quebra na avaliação do módulo (antes de qualquer ErrorBoundary pegar) e a
 * aplicação inteira cai na tela "Algo deu errado".
 *
 * Solução: os imports carregados no boot NÃO consomem errors.ts diretamente.
 * Eles consomem errorsSafe.ts, que resolve as 5 exportações do contrato
 * (errors.test.ts) em runtime via resolveErrorsExports(). Se qualquer uma
 * faltar, usa a implementação local equivalente abaixo e registra um alerta
 * interno (console.warn) — a aplicação inicializa normalmente.
 */

import { ClientResponseError } from 'pocketbase'

export type FieldErrors = Record<string, string>

const NETWORK_STATUS = new Set([0, 502, 503, 504])
const RATE_LIMIT_RE = /429|rate.?limit|too many requests/i

/* ── Implementações locais de fallback (equivalentes a errors.ts) ── */

export function isNetworkError(error: unknown): boolean {
  if (!error) return false
  if (error instanceof ClientResponseError) return NETWORK_STATUS.has(error.status)
  if (error instanceof Error) {
    if (error.name === 'AbortError' || error.name === 'TimeoutError') return true
    const msg = error.message || ''
    return (
      msg.includes('Failed to fetch') ||
      msg.includes('NetworkError') ||
      msg.includes('network') ||
      msg.includes('AbortError') ||
      msg.includes('signal is aborted without reason') ||
      msg.includes('load failed')
    )
  }
  if (typeof error === 'object') {
    const anyErr = error as { status?: unknown; name?: unknown; message?: unknown }
    if (typeof anyErr.status === 'number' && NETWORK_STATUS.has(anyErr.status)) return true
    if (anyErr.name === 'AbortError' || anyErr.name === 'TimeoutError') return true
    if (typeof anyErr.message === 'string' && anyErr.message.includes('Failed to fetch'))
      return true
  }
  return false
}

export function isRateLimitError(error: unknown): boolean {
  if (!error) return false
  if (error instanceof ClientResponseError) return error.status === 429
  if (error instanceof Error) {
    return RATE_LIMIT_RE.test(error.message || '')
  }
  if (typeof error === 'object') {
    const anyErr = error as { status?: unknown; message?: unknown }
    if (anyErr.status === 429) return true
    if (typeof anyErr.message === 'string' && RATE_LIMIT_RE.test(anyErr.message)) return true
  }
  return false
}

export function parseRetryAfterMs(error: unknown, fallbackMs = 1500): number {
  let seconds = NaN
  if (error && typeof error === 'object') {
    const anyErr = error as {
      response?: { headers?: Record<string, unknown> } | null
      headers?: Record<string, unknown> | null
    }
    const headers = anyErr.response?.headers || anyErr.headers || null
    if (headers) {
      const raw = headers['retry-after'] ?? headers['Retry-After']
      if (typeof raw === 'string' || typeof raw === 'number') {
        const n = Number(raw)
        if (isFinite(n)) seconds = n
      }
    }
  }
  if (!isFinite(seconds)) return fallbackMs
  // Header pode vir em segundos (padrão HTTP) — converte para ms.
  const ms = seconds <= 300 ? seconds * 1000 : seconds
  return Math.min(30000, Math.max(500, ms))
}

export function extractFieldErrors(error: unknown): FieldErrors {
  if (!(error instanceof ClientResponseError)) return {}
  const data = error.response?.data
  if (!data || typeof data !== 'object') return {}
  const errors: FieldErrors = {}
  for (const [field, detail] of Object.entries(data)) {
    if (
      detail &&
      typeof detail === 'object' &&
      'message' in detail &&
      typeof (detail as { message: unknown }).message === 'string'
    ) {
      errors[field] = (detail as { message: string }).message
    }
  }
  return errors
}

export function getErrorMessage(error: unknown): string {
  if (!(error instanceof ClientResponseError)) {
    return error instanceof Error ? error.message : 'An unexpected error occurred.'
  }
  const msgs = Object.values(extractFieldErrors(error))
  return msgs.length > 0 ? msgs.join(' ') : error.message || 'An unexpected error occurred.'
}

/* ── Resolução defensiva: errors.ts, se íntegro; fallback, se truncado ── */

const REQUIRED_EXPORTS = [
  'isNetworkError',
  'isRateLimitError',
  'parseRetryAfterMs',
  'extractFieldErrors',
  'getErrorMessage',
] as const

type ErrorExports = {
  isNetworkError: typeof isNetworkError
  isRateLimitError: typeof isRateLimitError
  parseRetryAfterMs: typeof parseRetryAfterMs
  extractFieldErrors: typeof extractFieldErrors
  getErrorMessage: typeof getErrorMessage
}

function warnMissingExports(missing: string[]): void {
  // Alerta interno — nunca derruba a aplicação.
  console.warn(
    `[errors-guard] src/lib/pocketbase/errors.ts incompleto — faltando: ${missing.join(', ')}. ` +
      'Usando implementações locais de fallback em errorsFallback.ts. ' +
      'RESTAURAR errors.ts o quanto antes (contrato: src/lib/pocketbase/errors.test.ts).',
  )
}

/**
 * Resolve os utilitários do errors.ts em runtime:
 * - usa a implementação de errors.ts quando TODAS as 5 exportações existem;
 * - caso contrário, usa o fallback local acima e registra alerta interno.
 */
export function resolveErrorsExports(module: unknown): ErrorExports {
  const m = (module ?? {}) as Partial<Record<(typeof REQUIRED_EXPORTS)[number], unknown>>
  const missing = REQUIRED_EXPORTS.filter((name) => typeof m[name] !== 'function')
  if (missing.length === 0) {
    return m as ErrorExports
  }
  warnMissingExports(missing)
  const fallback: ErrorExports = {
    isNetworkError,
    isRateLimitError,
    parseRetryAfterMs,
    extractFieldErrors,
    getErrorMessage,
  }
  const resolved: Partial<ErrorExports> = { ...fallback }
  for (const name of REQUIRED_EXPORTS) {
    if (typeof m[name] === 'function') {
      resolved[name] = m[name] as never
    }
  }
  return resolved as ErrorExports
}

export const requiredErrorsExports = REQUIRED_EXPORTS
