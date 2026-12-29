import { useState, useEffect, useCallback } from 'react'
import pb from '@/lib/pocketbase/client'

/**
 * Interruptor mestre do envio automático.
 *
 * Vive em sync_state key='enviar_automatico'. Desligado = NADA automático sai:
 * fila de reenvio, resposta da IA, lembretes, confirmações, recall, pesquisa de
 * satisfação. O envio que o Dr. Caio digita no chat continua funcionando.
 *
 * Entrega: NÃO reenvia sozinho quando um envio falha (isso é o que causou as
 * 692 mensagens repetidas de 29/12) — fica registrado e espera decisão humana.
 */

export interface EnvioAutomaticoEstado {
  ligado: boolean
  motivo: string
  desde: string
  limites: {
    max_por_jid_hora: number
    max_total_hora: number
    dedupe_horas: number
    carencia_pos_conexao_min: number
  } | null
}

const KEY = 'enviar_automatico'

function parseDetalhes(raw: unknown): EnvioAutomaticoEstado {
  const vazio: EnvioAutomaticoEstado = { ligado: false, motivo: '', desde: '', limites: null }
  const texto = String(raw || '')
  if (!texto) return vazio
  try {
    const obj = JSON.parse(texto)
    return {
      ligado: obj?.enabled === true,
      motivo: String(obj?.motivo || ''),
      desde: String(obj?.desde || ''),
      limites: null,
    }
  } catch {
    return vazio
  }
}

export function useEnvioAutomatico() {
  const [estado, setEstado] = useState<EnvioAutomaticoEstado>({
    ligado: false,
    motivo: '',
    desde: '',
    limites: null,
  })
  const [loading, setLoading] = useState(true)
  const [toggling, setToggling] = useState(false)

  const carregar = useCallback(async () => {
    try {
      const rec = await pb
        .collection('sync_state')
        .getFirstListItem(`key = "${KEY}"`)
        .catch(() => null)
      if (rec) {
        setEstado(parseDetalhes((rec as any).details))
      } else {
        setEstado({
          ligado: false,
          motivo: 'sem registro — envio travado',
          desde: '',
          limites: null,
        })
      }
    } catch (err) {
      console.warn('[useEnvioAutomatico] falha ao carregar:', err)
      setEstado((prev) => ({ ...prev, ligado: false }))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    carregar()
  }, [carregar])

  const alternar = useCallback(async (ligar: boolean) => {
    setToggling(true)
    try {
      const detalhes = JSON.stringify({
        enabled: ligar,
        motivo: ligar
          ? 'liberado manualmente no painel do CRM'
          : 'desligado manualmente no painel do CRM',
        desde: new Date().toISOString(),
      })
      const rec = await pb
        .collection('sync_state')
        .getFirstListItem(`key = "${KEY}"`)
        .catch(() => null)
      if (rec) {
        await pb.collection('sync_state').update((rec as any).id, {
          details: detalhes,
          last_status: ligar ? 'on' : 'off',
          last_sync: new Date().toISOString().replace('T', ' '),
        })
      } else {
        await pb.collection('sync_state').create({
          key: KEY,
          details: detalhes,
          last_status: ligar ? 'on' : 'off',
          last_sync: new Date().toISOString().replace('T', ' '),
        })
      }
      setEstado((prev) => ({ ...prev, ligado: ligar }))
      return true
    } catch (err: any) {
      console.error('[useEnvioAutomatico] falha ao alternar:', err)
      throw err
    } finally {
      setToggling(false)
    }
  }, [])

  return { ...estado, loading, toggling, alternar, recarregar: carregar }
}
