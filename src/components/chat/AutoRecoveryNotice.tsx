import { useState, useEffect } from 'react'
import { RefreshCw, Wrench } from 'lucide-react'
import { cn } from '@/lib/utils'
import { WhatsappInstance } from '@/types/models'
import { elapsedSinceMs, noteServerTimestamp, parseDateToMs } from '@/lib/server-clock'

const RECOVERY_WINDOW_MS = 6 * 60 * 1000

export function AutoRecoveryNotice({ instance }: { instance: WhatsappInstance | null }) {
  const [, setTick] = useState(0)

  useEffect(() => {
    const interval = setInterval(() => setTick((t) => t + 1), 60_000)
    return () => clearInterval(interval)
  }, [])

  if (!instance || instance.status !== 'connected') return null

  // Fonte do relógio: SERVIDOR (via `updated` autodate do registro, escrito
  // pelo PocketBase) — nunca o relógio local do dispositivo. Se o relógio do
  // dispositivo está atrasado, agora − regravação ficava negativo e o aviso
  // ficava eterno. elapsedSinceMs já clampa desvio negativo para 0.
  noteServerTimestamp(instance.updated)

  const restartMs = parseDateToMs(instance.last_instance_restart_at)
  const webhookMs = parseDateToMs(instance.last_webhook_reconfigured_at)

  const sinceRestart = restartMs > 0 ? elapsedSinceMs(restartMs) : Infinity
  const sinceWebhook = webhookMs > 0 ? elapsedSinceMs(webhookMs) : Infinity

  const isRestarting = sinceRestart < RECOVERY_WINDOW_MS
  const isReconfiguring = !isRestarting && sinceWebhook < RECOVERY_WINDOW_MS

  if (!isRestarting && !isReconfiguring) return null

  return (
    <div className="shrink-0 px-4 py-1.5 bg-blue-50 border-b border-blue-100 flex items-center gap-2 text-xs text-blue-800 animate-fade-in">
      {isRestarting ? (
        <span className="inline-flex items-center gap-2">
          <RefreshCw className="w-3 h-3 animate-spin shrink-0" />
          <span>Reiniciando instância automaticamente para restaurar a sincronização…</span>
        </span>
      ) : (
        <span className="inline-flex items-center gap-2">
          <Wrench className="w-3 h-3 shrink-0" />
          <span>Reconfigurando webhook automaticamente para restaurar a sincronização…</span>
        </span>
      )}
    </div>
  )
}
