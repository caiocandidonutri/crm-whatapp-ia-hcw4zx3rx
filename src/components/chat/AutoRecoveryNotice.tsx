import { useEffect, useState } from 'react'
import { ShieldAlert } from 'lucide-react'
import pb from '@/lib/pocketbase/client'
import { WhatsappInstance } from '@/types/models'

/**
 * Aviso de saúde do espelhamento de mensagens (Evolution → CRM).
 *
 * Regra (decisão do Dr. Caio): o aviso aparece SOMENTE quando a busca a cada
 * 2 minutos (hook mirror_conciliacao) está de FATO falhando — ciclos com erro
 * relatado pelo próprio hook (diag.failing) ou sem ciclo novo há mais de 10
 * minutos. NUNCA por tempo decorrido desde a última regravação de webhook
 * (fonte antiga do falso aviso). Ciclo ok → nenhum aviso é exibido.
 */
const MAX_CYCLE_AGE_MS = 10 * 60 * 1000

type MirrorStatusResponse = {
  instances?: Array<{
    instance?: string
    checked_at_iso?: string
    failing?: boolean
    lag_secs?: number
  }>
  history?: Array<{ checked_at_iso?: string; lag_secs?: number; errors_count?: number | null }>
  errors?: string[]
}

function parseIsoMs(iso?: string | null): number {
  if (!iso) return 0
  try {
    const ms = Date.parse(iso)
    return isFinite(ms) ? ms : 0
  } catch {
    return 0
  }
}

export function MirrorHealthNotice({ instance }: { instance: WhatsappInstance | null }) {
  const [status, setStatus] = useState<MirrorStatusResponse | null>(null)
  const [fetchedAtMs, setFetchedAtMs] = useState(0)

  const instanceName = instance?.instance_name || ''

  useEffect(() => {
    if (!instanceName) return
    let cancelled = false
    const ctrl = new AbortController()

    const fetchStatus = async () => {
      try {
        // pb.send aponta para o VITE_POCKETBASE_URL real (o front-end é estático
        // e NÃO faz proxy de /backend — caminho relativo nunca chegava ao
        // backend) e leva o header Authorization do authStore, autorizado pela
        // rota via e.auth (mesmo padrão das outras rotas /ops do app).
        const json = (await pb.send('/backend/v1/ops/mirror-status', {
          method: 'GET',
          signal: ctrl.signal,
        })) as MirrorStatusResponse
        if (!cancelled) {
          setStatus(json)
          setFetchedAtMs(Date.now())
        }
      } catch {
        // rede: mantém o último estado conhecido, sem alarme falso
      }
    }

    fetchStatus()
    const interval = setInterval(fetchStatus, 60_000)
    return () => {
      cancelled = true
      ctrl.abort()
      clearInterval(interval)
    }
  }, [instanceName])

  if (!instance || instance.status !== 'connected') return null

  // Falha real da BUSCA (não de entrega): ciclos recentes com erro segundo o
  // próprio hook (failing = 2 últimos ciclos com erro) ou busca parada
  // (nenhum ciclo novo há mais de 10min). lag alto sozinho NÃO é falha.
  const diag = status?.instances?.[0]
  const cycleMs = parseIsoMs(diag?.checked_at_iso)
  const recentErrors =
    status?.history?.filter((h) => (h.errors_count ?? 0) > 0).slice(0, 2).length ?? 0
  const searchFailing = (diag?.failing === true || recentErrors >= 2) && cycleMs > 0
  // reavalia a idade do ciclo a cada minuto, junto do refetch
  const stale = fetchedAtMs > 0 && cycleMs > 0 && fetchedAtMs - cycleMs > MAX_CYCLE_AGE_MS
  const isFailing = searchFailing || stale

  if (!status || !isFailing) return null

  return (
    <div
      role="status"
      className="shrink-0 px-4 py-1.5 bg-amber-50 border-b border-amber-200 flex items-center gap-2 text-xs text-amber-900 animate-fade-in"
    >
      <ShieldAlert className="w-3 h-3 shrink-0" aria-hidden />
      <span>
        A busca de recuperação de mensagens (espelho) está falhando — as mensagens podem demorar
        mais que o normal. Tentaremos restaurar; nada foi perdido.
      </span>
    </div>
  )
}
