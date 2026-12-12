import { useCallback, useEffect, useRef, useState } from 'react'
import pb from '@/lib/pocketbase/client'
import { getErrorMessage } from '@/lib/pocketbase/errorsSafe'
import type { RecordSubscription } from 'pocketbase'
import type { WhatsappInstance } from '@/types/models'

/**
 * Consulta blindada da /home para whatsapp_instances + realtime.
 *
 * Objetivo: NENHUMA exceção desta consulta (rede, parse, dado inesperado ou
 * callback do realtime) chega ao ErrorBoundary global. Em falha:
 *  - retry automático progressivo 1s → 3s → 8s;
 *  - enquanto isso, mantém o último dado bom carregado (nunca tela em branco);
 *  - esgotadas as 3 tentativas, sinaliza falha para a tela mostrar o aviso
 *    local com botão "Tentar novamente" (retry manual reinicia a escada).
 *
 * O realtime é refeito em cada tentativa: em queda de SSE, o PB_CONNECT
 * reconecta o stream e o re-subscribe restaura o fluxo de eventos.
 */

// Esperas progressivas exigidas: 1s, 3s e 8s (tentativas 1, 2 e 3).
export const HOME_RETRY_DELAYS_MS = [1000, 3000, 8000] as const

// Cache local da última instância connected por conta ("últimos dados bons"
// sobrevivem a reload e falha de rede — a Home nunca abre em branco).
const LAST_CONNECTED_KEY = 'crm:last_connected_instance'

function readCachedConnectedInstance(accountId: string | null): WhatsappInstance | null {
  if (!accountId || typeof window === 'undefined' || !window.localStorage) return null
  try {
    const raw = window.localStorage.getItem(`${LAST_CONNECTED_KEY}:${accountId}`)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { record?: WhatsappInstance; cachedAt?: number }
    const rec = parsed?.record
    if (!rec || typeof rec !== 'object' || rec.status !== 'connected' || !rec.id) return null
    const cachedAt = typeof parsed.cachedAt === 'number' ? parsed.cachedAt : 0
    if (cachedAt <= 0 || Date.now() - cachedAt > 7 * 24 * 60 * 60 * 1000) return null
    return rec
  } catch {
    return null
  }
}

function writeCachedConnectedInstance(accountId: string | null, rec: WhatsappInstance | null) {
  if (!accountId || typeof window === 'undefined' || !window.localStorage) return
  try {
    if (rec && rec.status === 'connected') {
      window.localStorage.setItem(
        `${LAST_CONNECTED_KEY}:${accountId}`,
        JSON.stringify({ record: rec, cachedAt: Date.now() }),
      )
    } else {
      window.localStorage.removeItem(`${LAST_CONNECTED_KEY}:${accountId}`)
    }
  } catch {
    // storage cheio/indisponível — silencioso, nunca quebra o hook
  }
}

export type HomeFeedStatus = 'loading' | 'retrying' | 'failed' | 'ok'

interface UseHomeInstanceFeedResult {
  instance: WhatsappInstance | null
  status: HomeFeedStatus
  /** true durante loading ou retry automático (esqueleto/últimos dados, sem aviso) */
  working: boolean
  /** índice da próxima tentativa automática (1, 2 ou 3) */
  retryAttempt: number
  /** mensagem de falha para exibir no aviso local */
  errorMessage: string | null
  /** retry manual: zera a escada 1s/3s/8s e recarrega */
  retry: () => void
}

function isAbort(err: unknown): boolean {
  return (
    !!err &&
    typeof err === 'object' &&
    ((err as { isAbort?: boolean }).isAbort === true ||
      (err as { name?: string }).name === 'AbortError')
  )
}

/** Leitura defensiva de string (dado inesperado nunca derruba a Home). */
function safeString(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

/**
 * Extrai a instância ativa (status='connected' mais recente) com try/catch
 * total: dado malformado vira fallback seguro, nunca exceção.
 */
function pickActiveInstance(records: unknown): WhatsappInstance | null {
  try {
    if (!Array.isArray(records)) return null
    const connected = records.find(
      (r) =>
        r &&
        typeof r === 'object' &&
        safeString((r as WhatsappInstance).status) === 'connected' &&
        !!(r as WhatsappInstance).id,
    ) as WhatsappInstance | undefined
    return connected || null
  } catch {
    return null
  }
}

export function useHomeInstanceFeed(userSignedIn: boolean, accountId: string | null) {
  const [instance, setInstance] = useState<WhatsappInstance | null>(null)
  const [status, setStatus] = useState<HomeFeedStatus>('loading')
  const [retryAttempt, setRetryAttempt] = useState(1)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  // Guarda o último dado bom: em falha, a tela continua renderizando com ele.
  const lastGoodRef = useRef<WhatsappInstance | null>(null)

  // Hidratação instantânea ANTES da rede: cache local da última instância
  // connected desta conta (mesma chave do useInstanciaAtiva, sem conflito).
  const hydratedAccountRef = useRef<string | null>(null)
  useEffect(() => {
    if (!accountId || hydratedAccountRef.current === accountId) return
    hydratedAccountRef.current = accountId
    const cached = readCachedConnectedInstance(accountId)
    if (cached) {
      lastGoodRef.current = cached
      setInstance((prev) => (prev && prev.status === 'connected' ? prev : cached))
    }
  }, [accountId])

  const runIdRef = useRef(0)
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mountedRef = useRef(true)
  // A escada de retry vive em ref: attemptLoad não depende de state, então
  // cada falha agenda UMA recarga (sem efeito colateral de re-run do efeito).
  const retryAttemptRef = useRef(1)

  const clearRetryTimer = useCallback(() => {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current)
      retryTimerRef.current = null
    }
  }, [])

  const attemptLoad = useCallback(async () => {
    if (!userSignedIn || !accountId) {
      lastGoodRef.current = null
      setInstance(null)
      setStatus('ok')
      setErrorMessage(null)
      return
    }
    const runId = ++runIdRef.current
    setStatus((prev) => (prev === 'loading' ? 'loading' : 'retrying'))
    try {
      const records = await pb.collection('whatsapp_instances').getFullList<WhatsappInstance>({
        batch: 200,
        filter: `account_id = "${accountId}"`,
        sort: '-created',
        requestKey: null,
      })
      if (runId !== runIdRef.current || !mountedRef.current) return

      // Parse protegido: dado inesperado vira fallback, nunca exceção de render.
      const active = pickActiveInstance(records)
      lastGoodRef.current = active
      setInstance(active)
      writeCachedConnectedInstance(accountId, active)
      setStatus('ok')
      setErrorMessage(null)
    } catch (e) {
      if (runId !== runIdRef.current || !mountedRef.current) return
      if (isAbort(e)) return
      console.warn('[useHomeInstanceFeed] Falha na consulta de whatsapp_instances:', e)
      // Últimos dados bons continuam no estado (nunca tela em branco).
      setErrorMessage(getErrorMessage(e) || 'Falha ao carregar o status do WhatsApp.')
      if (retryAttemptRef.current <= HOME_RETRY_DELAYS_MS.length) {
        setStatus('retrying')
        const attempt = Math.min(retryAttemptRef.current, HOME_RETRY_DELAYS_MS.length)
        const delay = HOME_RETRY_DELAYS_MS[attempt - 1]
        clearRetryTimer()
        retryTimerRef.current = setTimeout(() => {
          retryTimerRef.current = null
          retryAttemptRef.current = attempt + 1
          setRetryAttempt(attempt + 1)
          void attemptLoad()
        }, delay)
      } else {
        setStatus('failed')
      }
    }
  }, [userSignedIn, accountId, clearRetryTimer])

  // Retry manual (botão "Tentar novamente"): zera a escada e recarrega.
  const retry = useCallback(() => {
    clearRetryTimer()
    retryAttemptRef.current = 1
    setRetryAttempt(1)
    setStatus('loading')
    void attemptLoad()
  }, [attemptLoad, clearRetryTimer])

  // Recarga quando conta/usuário muda (sem loop: dispara só no efeito).
  useEffect(() => {
    mountedRef.current = true
    clearRetryTimer()
    retryAttemptRef.current = 1
    setRetryAttempt(1)
    setStatus('loading')
    void attemptLoad()
    return () => {
      mountedRef.current = false
      clearRetryTimer()
    }
  }, [userSignedIn, accountId, attemptLoad])

  // Realtime: patcheia a instância ativa ao vivo. Toda exceção aqui é
  // absorvida localmente (dado inesperado não derruba a Home).
  useEffect(() => {
    if (!userSignedIn || !accountId) return
    let cancelled = false
    let unsubFn: (() => Promise<void>) | undefined

    const writeGood = (rec: WhatsappInstance | null) => {
      lastGoodRef.current = rec
      writeCachedConnectedInstance(accountId, rec)
    }

    try {
      pb.collection<WhatsappInstance>('whatsapp_instances')
        .subscribe('*', (e: RecordSubscription<WhatsappInstance>) => {
          try {
            if (cancelled || !e || !e.record) return
            if (safeString(e.record.account_id) !== safeString(accountId)) return
            const rec = e.record
            if (e.action === 'delete') {
              setInstance((prev) => {
                const next = prev && prev.id === rec.id ? null : prev
                writeGood(next)
                return next
              })
              return
            }
            setInstance((prev) => {
              try {
                let next = prev
                if (prev && prev.id === rec.id) next = rec
                else if (!prev || prev.status !== 'connected') {
                  if (safeString(rec.status) === 'connected') next = rec
                }
                if (next !== prev) writeGood(next)
                return next
              } catch {
                return prev
              }
            })
          } catch (cbErr) {
            console.warn('[useHomeInstanceFeed] Erro absorvido no evento realtime:', cbErr)
          }
        })
        .then((fn) => {
          if (cancelled) {
            fn().catch(() => {})
          } else {
            unsubFn = fn
          }
        })
        .catch((subErr) => {
          console.warn('[useHomeInstanceFeed] Falha ao assinar realtime (não crítica):', subErr)
        })
    } catch (subErr) {
      console.warn('[useHomeInstanceFeed] Exceção ao criar subscription realtime:', subErr)
    }

    return () => {
      cancelled = true
      if (unsubFn) {
        unsubFn().catch(() => {})
      }
    }
  }, [userSignedIn, accountId])

  return {
    instance,
    status,
    working: status === 'loading' || status === 'retrying',
    retryAttempt: Math.min(retryAttempt, HOME_RETRY_DELAYS_MS.length),
    errorMessage,
    retry,
  }
}
