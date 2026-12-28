import { Component, type ErrorInfo, type ReactNode } from 'react'
import { AlertTriangle, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { isChunkErrorText, reloadForChunkError } from '@/lib/chunk-recovery'

type PageErrorBoundaryProps = {
  children: ReactNode
  /** Nome da tela, para logs e mensagens (ex.: '/memoria', '/conversas'). */
  tela: string
  /** Altura do contêiner do fallback (as telas usam calc(100vh-…)). */
  alturaClassName?: string
}

type PageErrorBoundaryState = {
  hasError: boolean
  message: string
}

/**
 * Última linha de defesa DENTRO de uma tela (memória, conversas…).
 *
 * Qualquer erro de render na árvore da tela cai AQUI — fallback local com
 * mensagem discreta e botão de recarregar — em vez de escalar para o
 * ErrorBoundary global da rota (App.tsx), que esconde a tela inteira.
 *
 * Se o erro for de chunk desatualizado (deploy novo com bundle antigo em
 * cache), recarrega sozinho com cache-busting, UMA vez por sessão (mesma
 * proteção da /conversas, generalizada na v0.0.441).
 *
 * IMPORTANTE: envolver a tela INTEIRA na rota (App.tsx), nunca apenas parte
 * da árvore dentro dela — erros nos retornos antecipados e nos hooks da tela
 * só são capturados se o boundary estiver ACIMA dela.
 *
 * Uso: <PageErrorBoundary tela="/memoria"><Memoria/></PageErrorBoundary>.
 */
export class PageErrorBoundary extends Component<PageErrorBoundaryProps, PageErrorBoundaryState> {
  state: PageErrorBoundaryState = { hasError: false, message: '' }

  static getDerivedStateFromError(error: Error): PageErrorBoundaryState {
    return { hasError: true, message: error?.message || 'Erro inesperado' }
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error(`[PageErrorBoundary:${this.props.tela}]`, error, errorInfo?.componentStack)
    // Chunk desatualizado: recupera sozinho antes de mostrar o fallback
    // (mesmo caminho do ErrorBoundary global; guard único evita loop duplo).
    if (isChunkErrorText(error?.message, error?.stack)) {
      reloadForChunkError()
    }
  }

  handleReset = () => {
    this.setState({ hasError: false, message: '' })
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          className={
            this.props.alturaClassName ||
            'h-[calc(100vh-10.5rem)] flex items-center justify-center p-4'
          }
        >
          <div className="glass-card max-w-md w-full mx-4 p-8 flex flex-col items-center justify-center text-center rounded-2xl border border-border">
            <div className="w-16 h-16 rounded-full bg-amber-100 flex items-center justify-center text-amber-700 mb-6">
              <AlertTriangle className="w-8 h-8" />
            </div>
            <h2 className="font-serif text-2xl font-semibold text-primary mb-4">
              Não foi possível exibir esta tela
            </h2>
            <p className="text-sm text-muted-foreground text-balance mb-2">
              Ocorreu um erro inesperado ao montar esta tela. Seus dados estão seguros — tente
              recarregar.
            </p>
            <p className="text-[11px] font-mono text-muted-foreground/70 break-words max-w-full mb-6">
              {this.state.message.slice(0, 200)}
            </p>
            <div className="flex flex-col sm:flex-row gap-2 w-full">
              <Button onClick={this.handleReset} className="flex-1 gap-2">
                <RefreshCw className="w-4 h-4" />
                Tentar novamente
              </Button>
              <Button
                variant="outline"
                onClick={() => window.location.reload()}
                className="flex-1 gap-2"
              >
                Recarregar página
              </Button>
            </div>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}

export default PageErrorBoundary
