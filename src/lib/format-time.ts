/**
 * Rótulo de data da lista de conversas (ChatList / /conversas, NotificationCenter).
 *
 * Regra da v0.0.394 (idêntica ao datetime.ts):
 * - "Agora" de referência vem do RELÓGIO DO SERVIDOR (serverNowMs de
 *   src/lib/server-clock.ts, offset derivado do campo `updated` autodate da
 *   instância/conversa que o feed já busca — sem consulta nova ao backend).
 *   Um relógio de dispositivo atrasado fazia uma conversa de HOJE cair no
 *   rótulo "Ontem" da lista.
 * - Comparação de dia civil no fuso America/Sao_Paulo.
 * - Mensagem de hoje mostra "Hoje" + hora (ex.: "Hoje 14:45", pedido
 *   explícito do Dr. Caio na v0.0.420); ontem → "Ontem";
 *   últimos 7 dias → dia da semana; mais antigo → DD/MM/AAAA.
 *
 * Função pura de formatação: nunca lança (fallback seguro — a app não pode
 * cair no ErrorBoundary por causa de um rótulo).
 */
import { formatChatListTimestampSaoPaulo } from './datetime'

export function formatChatListTimestamp(ts: number | string | Date | null | undefined): string {
  try {
    return formatChatListTimestampSaoPaulo(ts) ?? ''
  } catch (err) {
    // Fallback defensivo: formatação de data nunca derruba a renderização.
    console.warn('[format-time] fallback seguro do rótulo da lista:', err)
    try {
      const d = ts instanceof Date ? ts : ts ? new Date(ts as any) : null
      if (!d || isNaN(d.getTime())) return ''
      return d.toLocaleDateString('pt-BR')
    } catch {
      return ''
    }
  }
}
