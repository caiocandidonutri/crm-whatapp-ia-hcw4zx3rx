/**
 * Relógio do SERVIDOR para cálculos de janela de tempo no frontend.
 *
 * O problema: o aviso de recuperação da /conversas era calculado com o relógio
 * LOCAL do dispositivo (Date.now() vs last_webhook_reconfigured_at). Com o
 * relógio do dispositivo atrasado, "agora − regravação" fica negativo e o aviso
 * nunca sai da tela.
 *
 * A solução: derivar o offset do servidor a partir de um campo de timestamp que
 * a app já busca — `updated` do registro da instância (autodate, escrito pelo
 * servidor do PocketBase a cada save). Offset = hora do servidor − hora local.
 * Se não houver amostra confiável (registro recém-salvo, relógio local adiantado
 * mas dentro da tolerância), usa o relógio local. O desvio NEGATIVO é sempre
 * tratado como 0, nunca como tempo decorrido negativo.
 */

let cachedServerOffsetMs: number | null = null

const MAX_PLAUSIBLE_AGE_MS = 2 * 60 * 1000 // amostra com mais de 2min não serve
const LOCAL_TOLERANCE_MS = 2 * 60 * 1000 // desvio dentro disso → usar relógio local

function parseDateToMs(dateStr?: string | null): number {
  if (!dateStr) return 0
  try {
    const normalized = dateStr.includes(' ') ? dateStr.replace(' ', 'T') : dateStr
    const d = new Date(normalized)
    const ms = d.getTime()
    return isNaN(ms) ? 0 : ms
  } catch {
    return 0
  }
}

/**
 * Registra o offset do servidor a partir de um timestamp de servidor que a app
 * acabou de buscar (ex.: `updated` do registro da instância, autodate do
 * PocketBase). Guarda apenas se a amostra for plausível (não muito antiga).
 */
export function noteServerTimestamp(serverDateStr?: string | null): void {
  if (!serverDateStr) return
  const serverMs = parseDateToMs(serverDateStr)
  if (serverMs <= 0) return
  const localMs = Date.now()
  const sampleAge = localMs - serverMs
  // Amostra velha (registro não foi salvo agora): não serve como relógio.
  if (sampleAge > MAX_PLAUSIBLE_AGE_MS) return
  cachedServerOffsetMs = serverMs - localMs
}

/**
 * "Agora" em epoch ms. Se há amostra de servidor, é a hora do servidor
 * (local + offset). Senão, o relógio local — com o clamp de desvio negativo
 * aplicado depois por quem usa este valor.
 */
export function serverNowMs(): number {
  const local = Date.now()
  if (cachedServerOffsetMs === null) return local
  return local + cachedServerOffsetMs
}

/**
 * Tempo decorrido em ms desde `sinceMs`, com a fonte do relógio já decidida
 * (serverNowMs). DESVIO NEGATIVO é sempre 0: se o relógio local atrasou em
 * relação ao servidor, "agora" fica antes do evento e o decorrido não pode ser
 * negativo — senão a janela de 6min nunca fecha (aviso eterno).
 */
export function elapsedSinceMs(sinceMs: number): number {
  if (!sinceMs || sinceMs <= 0) return 0
  const elapsed = serverNowMs() - sinceMs
  return elapsed > 0 ? elapsed : 0
}

export { parseDateToMs }
