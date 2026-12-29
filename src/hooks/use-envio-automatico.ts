import { useState, useEffect, useCallback } from 'react'
import pb from '@/lib/pocketbase/client'

/**
 * Interruptor mestre do envio automático.
 *
 * Vive em sync_state key='enviar_automatico'. Desligado = NADA automático sai:
 * fila de reenvio, resposta da IA, lembretes, confirmações, recall, pesquisa de
 * satisfação. O envio que o Dr. Caio digita no chat continua funcionando.
 *
 * A gravação passa pela rota /backend/v1/ops/envio-automatico. Ir direto na
 * coleção não funciona: `sync_state` tem createRule e updateRule nulos, então o
 * navegador recebia 403 em silêncio — era por isso que o botão "não pegava".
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

function lerDetailsComoObjeto(raw: unknown): Record<string, unknown> | null {
  if (!raw) return null
  if (typeof raw === 'object') return raw as Record<string, unknown>
  const texto = String(raw)
  if (!texto) return null
  try {
    const obj = JSON.parse(texto)
    return obj && typeof obj === 'object' ? obj : null
  } catch {
    return null
  }
}

export function useEnvioAutomatico() {
  const [estado, setEstado] = useState<EnvioAutomaticoEstado>({
    ligado: false,
    motivo: '',
    desde: '',
    limites: null,
  })
  const [filaParada, setFilaParada] = useState(0)
  const [loading, setLoading] = useState(true)
  const [toggling, setToggling] = useState(false)

  const carregar = useCallback(async () => {
    try {
      const [rec, lim] = await Promise.all([
        pb
          .collection('sync_state')
          .getFirstListItem(`key = "${KEY}"`)
          .catch(() => null),
        pb
          .collection('sync_state')
          .getFirstListItem(`key = "enviar_limites"`)
          .catch(() => null),
      ])

      const detalhes = lerDetailsComoObjeto((rec as { details?: unknown } | null)?.details)
      const limDetalhes = lerDetailsComoObjeto((lim as { details?: unknown } | null)?.details)

      setEstado({
        ligado: detalhes?.enabled === true,
        motivo: String(detalhes?.motivo || (rec ? '' : 'sem registro — envio travado')),
        desde: String(detalhes?.desde || ''),
        limites: limDetalhes
          ? {
              max_por_jid_hora: Number(limDetalhes.max_por_jid_hora ?? 10),
              max_total_hora: Number(limDetalhes.max_total_hora ?? 60),
              dedupe_horas: Number(limDetalhes.dedupe_horas ?? 6),
              carencia_pos_conexao_min: Number(limDetalhes.carencia_pos_conexao_min ?? 5),
            }
          : null,
      })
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
      const resposta = await pb.send<{
        success: boolean
        ligado: boolean
        desde: string
        fila_parada: number
        kill_switch_ativo: boolean
      }>('/backend/v1/ops/envio-automatico', {
        method: 'POST',
        body: JSON.stringify({ ligado: ligar }),
        headers: { 'Content-Type': 'application/json' },
      })
      setFilaParada(resposta?.fila_parada ?? 0)
      setEstado((prev) => ({
        ...prev,
        ligado: resposta?.ligado === true,
        desde: resposta?.desde || new Date().toISOString(),
        motivo: ligar ? 'ligado manualmente no painel' : 'desligado manualmente no painel',
      }))
      return resposta
    } catch (err) {
      console.error('[useEnvioAutomatico] falha ao alternar:', err)
      throw err
    } finally {
      setToggling(false)
    }
  }, [])

  return { ...estado, filaParada, loading, toggling, alternar, recarregar: carregar }
}
