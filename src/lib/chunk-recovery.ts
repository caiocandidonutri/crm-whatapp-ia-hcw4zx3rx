// Recuperação de chunk desatualizado — fonte única usada pelo ErrorBoundary
// global e pelos PageErrorBoundary locais (padrão já provado na /conversas,
// extraído aqui na v0.0.441 para a /memoria e para as rotas em geral).
//
// Cenário: deploy novo com bundle antigo em cache no navegador. O lazy import
// da rota (ou o render de um módulo antigo) falha com erro de chunk e a tela
// cai no boundary. A recuperação é um reload com cache-busting — UMA vez por
// sessão (guard em sessionStorage) para não criar loop em erro determinístico.

export const CHUNK_ERROR_RE =
  /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|dynamically imported module|Unable to preload CSS/i

const CHUNK_RELOAD_KEY = 'crm:chunk-reload'

export function isChunkErrorText(...parts: Array<string | undefined | null>): boolean {
  return CHUNK_ERROR_RE.test(parts.filter(Boolean).join(' '))
}

export function reloadForChunkError(): void {
  try {
    if (window.sessionStorage.getItem(CHUNK_RELOAD_KEY) === '1') return
    window.sessionStorage.setItem(CHUNK_RELOAD_KEY, '1')
  } catch {
    // sessionStorage indisponível: não recarrega automático (sem guard seria loop)
    return
  }
  try {
    const url = new URL(window.location.href)
    // Cache-busting: força o CDN/browser a buscar o index.html novo.
    url.searchParams.set('r', Date.now().toString(36))
    window.location.replace(url.toString())
  } catch {
    window.location.reload()
  }
}
