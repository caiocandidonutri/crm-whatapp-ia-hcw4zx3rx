/**
 * Ponto de entrada SEGURO para os utilitários de erro do PocketBase.
 *
 * Substitui o import nomeado direto de errors.ts em QUALQUER módulo que é
 * carregado no boot do bundle (resilient.ts, use-auth, App.tsx e páginas).
 * errors.ts já truncou 9x neste projeto e, quando isso acontece, o named
 * import quebra a avaliação do módulo ANTES de qualquer ErrorBoundary pegar —
 * a /home inteira cai na tela "Algo deu errado".
 *
 * Como funciona: importa o módulo errors.ts como namespace (nada quebra na
 * avaliação) e resolve as 5 exportações do contrato em runtime. Se alguma
 * faltar, usa a implementação local equivalente de errorsFallback.ts e
 * registra um alerta interno (console.warn) — a aplicação inicializa.
 *
 * API idêntica à do errors.ts íntegro: só trocar a origem do import.
 */

import * as errorsModule from './errors'
import { resolveErrorsExports } from './errorsFallback'

const { isNetworkError, isRateLimitError, parseRetryAfterMs, extractFieldErrors, getErrorMessage } =
  resolveErrorsExports(errorsModule)

export type { FieldErrors } from './errorsFallback'
export { isNetworkError, isRateLimitError, parseRetryAfterMs, extractFieldErrors, getErrorMessage }
