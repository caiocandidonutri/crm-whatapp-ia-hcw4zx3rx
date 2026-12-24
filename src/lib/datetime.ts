/**
 * Helpers compartilhados de data/hora no fuso America/Sao_Paulo (UTC-3)
 * Usados em toda a aplicação para garantir consistência no CRM WhatsApp.
 */

import { format, parseISO } from 'date-fns'
import { serverNowMs } from '@/lib/server-clock'

export const CLINIC_TIMEZONE = 'America/Sao_Paulo'
export const TIMEZONE_OFFSET_HOURS = -3

/**
 * Converte qualquer entrada de timestamp/data para um objeto Date válido.
 * Aceita segundos (WhatsApp), millisegundos, strings ISO ou Date.
 */
export function parseToDate(input: number | string | Date | null | undefined): Date | null {
  if (input === null || input === undefined || input === '') return null
  if (input instanceof Date) {
    return isNaN(input.getTime()) ? null : input
  }

  if (typeof input === 'number') {
    if (isNaN(input) || input <= 0) return null
    // Se menor que 1e11 (~nov 1973), está em segundos (epoch do WhatsApp)
    return new Date(input < 1e11 ? input * 1000 : input)
  }

  // Tenta converter se for string numérica
  const num = Number(input)
  if (!isNaN(num) && num > 0) {
    return new Date(num < 1e11 ? num * 1000 : num)
  }

  // String de data (ex.: ISO "2026-09-08 22:07:25" ou "2026-09-08T22:07:25Z")
  const normalized =
    typeof input === 'string' && input.includes(' ') && !input.includes('T')
      ? input.replace(' ', 'T') + (input.endsWith('Z') ? '' : 'Z')
      : input

  const d = new Date(normalized)
  return isNaN(d.getTime()) ? null : d
}

/**
 * Retorna as partes de ano, mês (1-12), dia (1-31), horas, minutos, dia da semana (0-6)
 * calculadas deterministamente no fuso America/Sao_Paulo.
 */
export function getSaoPauloDateParts(date: Date) {
  const formatter = new Intl.DateTimeFormat('pt-BR', {
    timeZone: CLINIC_TIMEZONE,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
    weekday: 'narrow',
    hour12: false,
  })

  const parts = formatter.formatToParts(date)
  const map: Record<string, string> = {}
  for (const p of parts) {
    map[p.type] = p.value
  }

  const year = parseInt(map.year, 10)
  const month = parseInt(map.month, 10) // 1 a 12
  const day = parseInt(map.day, 10)
  const hour = parseInt(map.hour || '0', 10)
  const minute = parseInt(map.minute || '0', 10)

  // Chave de dia estrita YYYY-MM-DD no fuso de São Paulo
  const dayKey = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`

  return { year, month, day, hour, minute, dayKey }
}

/**
 * Retorna a chave do dia "YYYY-MM-DD" no fuso da clínica
 */
export function getDayKeySaoPaulo(input: number | string | Date | null | undefined): string {
  const d = parseToDate(input)
  if (!d) return ''
  return getSaoPauloDateParts(d).dayKey
}

/**
 * Retorna a diferença em dias civis (no fuso America/Sao_Paulo) entre uma data e "hoje".
 * 0 = Hoje
 * 1 = Ontem
 * > 1 = Há N dias
 *
 * "Agora" vem do relógio do SERVIDOR (serverNowMs, offset derivado do campo
 * `updated` da instância), nunca do relógio do dispositivo: um relógio
 * atrasado fazia uma conversa de HOJE cair no rótulo "Ontem" da /conversas.
 */
export function getDayDiffFromTodaySaoPaulo(
  date: Date,
  now: Date = new Date(serverNowMs()),
): number {
  const pTarget = getSaoPauloDateParts(date)
  const pNow = getSaoPauloDateParts(now)

  const utcTarget = Date.UTC(pTarget.year, pTarget.month - 1, pTarget.day)
  const utcNow = Date.UTC(pNow.year, pNow.month - 1, pNow.day)

  const diffMs = utcNow - utcTarget
  return Math.round(diffMs / 86400000)
}

/**
 * Formata apenas a hora no fuso de Brasília ("17:28")
 */
export function formatTimeSaoPaulo(input: number | string | Date | null | undefined): string {
  const d = parseToDate(input)
  if (!d) return ''

  return d.toLocaleTimeString('pt-BR', {
    timeZone: CLINIC_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
  })
}

/**
 * Formata a data no padrão brasileiro ("08/09/2026")
 */
export function formatBrazilianDate(
  input: number | string | Date | null | undefined,
  includeYear = true,
): string {
  const d = parseToDate(input)
  if (!d) return ''

  return d.toLocaleDateString('pt-BR', {
    timeZone: CLINIC_TIMEZONE,
    day: '2-digit',
    month: '2-digit',
    ...(includeYear ? { year: 'numeric' } : {}),
  })
}

/**
 * Nome do dia da semana por extenso em português no fuso de Brasília.
 * Ex.: "segunda-feira", "terça-feira"
 */
export function getWeekdayLongSaoPaulo(input: number | string | Date | null | undefined): string {
  const d = parseToDate(input)
  if (!d) return ''

  return d.toLocaleDateString('pt-BR', {
    timeZone: CLINIC_TIMEZONE,
    weekday: 'long',
  })
}

/**
 * Formata data por extenso para tooltips ou cabeçalhos.
 * Ex.: "segunda-feira, 8 de setembro de 2026" ou "segunda-feira, 8 de setembro"
 */
export function formatLongDateSaoPaulo(
  input: number | string | Date | null | undefined,
  includeYear = false,
): string {
  const d = parseToDate(input)
  if (!d) return ''

  const weekday = getWeekdayLongSaoPaulo(d)
  const day = d.toLocaleDateString('pt-BR', { timeZone: CLINIC_TIMEZONE, day: 'numeric' })
  const month = d.toLocaleDateString('pt-BR', { timeZone: CLINIC_TIMEZONE, month: 'long' })
  const year = d.toLocaleDateString('pt-BR', { timeZone: CLINIC_TIMEZONE, year: 'numeric' })

  if (includeYear) {
    return `${weekday}, ${day} de ${month} de ${year}`
  }
  return `${weekday}, ${day} de ${month}`
}

/**
 * Formata data relativa para o card "Atividade Recente" no /home e notificações:
 * - "Hoje 17:28"
 * - "Ontem 09:15"
 * - "seg 08/09 14:30" (se na semana corrente) ou "seg 08/09"
 * - "08/09/2026" para mais antigo
 */
export function formatRecentActivityDate(
  input: number | string | Date | null | undefined,
  includeTimeOnOlder = false,
): string {
  const d = parseToDate(input)
  if (!d) return ''

  const diff = getDayDiffFromTodaySaoPaulo(d)
  const timeStr = formatTimeSaoPaulo(d)

  if (diff === 0) {
    return `Hoje ${timeStr}`
  }

  if (diff === 1) {
    return `Ontem ${timeStr}`
  }

  if (diff > 1 && diff < 7) {
    const weekdayShort = d
      .toLocaleDateString('pt-BR', {
        timeZone: CLINIC_TIMEZONE,
        weekday: 'short',
      })
      .replace('.', '')
    const dayMonth = d.toLocaleDateString('pt-BR', {
      timeZone: CLINIC_TIMEZONE,
      day: '2-digit',
      month: '2-digit',
    })
    return includeTimeOnOlder
      ? `${weekdayShort} ${dayMonth} ${timeStr}`
      : `${weekdayShort} ${dayMonth}`
  }

  // Mais antigo: DD/MM/AAAA
  const fullDate = d.toLocaleDateString('pt-BR', {
    timeZone: CLINIC_TIMEZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  })
  return includeTimeOnOlder ? `${fullDate} ${timeStr}` : fullDate
}

/**
 * Formato do separador de data estilo WhatsApp para conversas (ChatArea):
 * Quando o dia da mensagem muda em relação à anterior:
 * - "HOJE" (se for hoje)
 * - "ONTEM" (se for ontem)
 * - "SEGUNDA-FEIRA", "TERÇA-FEIRA", etc. (se dentro dos últimos 7 dias)
 * - "DD/MM/AAAA" (para datas anteriores a 7 dias)
 */
export function getChatDateSeparatorLabel(
  input: number | string | Date | null | undefined,
): string {
  const d = parseToDate(input)
  if (!d) return ''

  const diff = getDayDiffFromTodaySaoPaulo(d)

  if (diff === 0) {
    return 'HOJE'
  }

  if (diff === 1) {
    return 'ONTEM'
  }

  if (diff > 1 && diff < 7) {
    const weekday = d.toLocaleDateString('pt-BR', {
      timeZone: CLINIC_TIMEZONE,
      weekday: 'long',
    })
    return weekday.toUpperCase()
  }

  // Mais antigo: DD/MM/AAAA
  return d.toLocaleDateString('pt-BR', {
    timeZone: CLINIC_TIMEZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  })
}

/**
 * Valida com segurança se uma entrada de data/hora é válida.
 */
export function isValidDate(input: number | string | Date | null | undefined): boolean {
  const d = parseToDate(input)
  return d !== null && !isNaN(d.getTime())
}

/**
 * Converte com segurança strings ISO ou Date para Date válido.
 * Retorna null se for inválida ou vazia.
 */
export function safeParseISO(input: string | null | undefined): Date | null {
  if (!input || typeof input !== 'string') return null
  try {
    const d = parseISO(input)
    return isNaN(d.getTime()) ? null : d
  } catch {
    return null
  }
}

/**
 * Formata com date-fns `format` de forma 100% segura.
 * Nunca lança "RangeError: Invalid time value".
 * Retorna o `fallback` caso a data seja nula, indefinida ou inválida.
 */
export function safeFormatDate(
  input: number | string | Date | null | undefined,
  formatStr: string,
  options?: Parameters<typeof format>[2],
  fallback = '—',
): string {
  const d = parseToDate(input)
  if (!d || isNaN(d.getTime())) return fallback
  try {
    return options ? format(d, formatStr, options) : format(d, formatStr)
  } catch {
    return fallback
  }
}

export function formatChatListTimestampSaoPaulo(
  input: number | string | Date | null | undefined,
): string {
  // "Agora" do relógio do servidor; sem amostra, serverNowMs cai no relógio local.
  return formatChatListTimestampSaoPauloWithNow(input, new Date(serverNowMs()))
}

/**
 * Versão com relógio configurável, para quem já tem uma amostra de servidor
 * em mãos e quer regridar/fixar o "agora" antes de formatar (injeção de
 * dependência; evita dependência circular server-clock → datetime).
 */
export function formatChatListTimestampSaoPauloWithNow(
  input: number | string | Date | null | undefined,
  now: Date,
): string {
  const d = parseToDate(input)
  if (!d) return ''
  const diff = getDayDiffFromTodaySaoPaulo(d, now)

  if (diff === 0) {
    // "Hoje" + hora (ex.: "Hoje 14:45") — pedido do Dr. Caio para a lista de
    // conversas diferenciar explicitamente a conversa de hoje.
    return 'Hoje ' + formatTimeSaoPaulo(d)
  }

  if (diff === 1) {
    return 'Ontem'
  }

  if (diff > 1 && diff < 7) {
    const wd = d
      .toLocaleDateString('pt-BR', {
        timeZone: CLINIC_TIMEZONE,
        weekday: 'short',
      })
      .replace('.', '')
    return wd.charAt(0).toUpperCase() + wd.slice(1)
  }

  return d.toLocaleDateString('pt-BR', {
    timeZone: CLINIC_TIMEZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  })
}
