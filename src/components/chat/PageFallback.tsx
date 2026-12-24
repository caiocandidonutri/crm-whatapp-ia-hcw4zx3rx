import { Component, type ReactNode } from 'react'
import { AlertTriangle, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'

type PageErrorBoundaryProps = {
  children: ReactNode
}

type PageErrorBoundaryState = {
  hasError: boolean
  message: string
}

/**
 * Última linha de defesa DENTRO da página de conversas.
 *
 * Qualquer erro de render na árvore da /conversas (dado malformado do backend,
 * campo inesperado, edge de mapper) cai AQUI — fallback local com mensagem
 * discreta e botão de recarregar — em vez de escalar para o ErrorBoundary
 * global da rota (App.tsx), que esconde a tela inteira do usuário.
 *
 * Uso: <PageErrorBoundary><Conversas/></PageErrorBoundary> na rota.
 */
export class PageErrorBoundary extends Component<PageErrorBoundaryProps, PageErrorBoundaryState> {
  state: PageErrorBoundaryState = { hasError: false, message: '' }

  static getDerivedStateFromError(error: Error): PageErrorBoundaryState {
    return { hasError: true, message: error?.message || 'Erro inesperado' }
  }

  componentDidCatch(error: Error) {
    // Rastro no console; o relator global (route-error-report) ainda cobre
    // erros fora da árvore — aqui basta não derrubar a tela.
    console.error('[PageErrorBoundary:/conversas]', error)
  }

  handleReset = () => {
    this.setState({ hasError: false, message: '' })
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="h-[calc(100vh-10.5rem)] flex items-center justify-center p-4">
          <div className="glass-card max-w-md w-full mx-4 p-8 flex flex-col items-center justify-center text-center rounded-2xl border border-border">
            <div className="w-16 h-16 rounded-full bg-amber-100 flex items-center justify-center text-amber-700 mb-6">
              <AlertTriangle className="w-8 h-8" />
            </div>
            <h2 className="font-serif text-2xl font-semibold text-primary mb-4">
              Não foi possível exibir as conversas
            </h2>
            <p className="text-sm text-muted-foreground text-balance mb-2">
              Ocorreu um erro inesperado ao montar esta tela. Suas mensagens estão seguras — tente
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
