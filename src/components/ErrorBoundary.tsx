import React, { Component, type ReactNode } from 'react'
import { AlertTriangle, RefreshCw, Home } from 'lucide-react'
import { Button } from '@/components/ui/button'
import pbClient from '@/lib/pocketbase/client'

interface ErrorBoundaryProps {
  children: ReactNode
  fallback?: ReactNode
  onReset?: () => void
}

interface ErrorBoundaryState {
  hasError: boolean
  error: Error | null
  errorId: string
}

// Erro de chunk (deploy novo com bundle antigo em cache no navegador): a rota
// lazy falha ao importar e cai AQUI dentro do boundary em vez do
// unhandledrejection. Nesse caso a recuperação é um reload com cache-busting
// — UMA vez por sessão (guard em sessionStorage) para não criar loop em erro
// determinístico. Sem isso o usuário fica preso no fallback mesmo após
// publicar a versão nova.
const CHUNK_ERROR_RE =
  /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|dynamically imported module|Unable to preload CSS/i

const CHUNK_RELOAD_KEY = 'crm:chunk-reload'

function reloadForChunkError(): void {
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

// Gera um identificador curto e correlacionável entre o console e o fallback.
// Combina um hash simples do stack (quando disponível) com um sufixo aleatório,
// garantindo unicidade mesmo em erros idênticos repetidos.
function generateErrorId(error: Error): string {
  const source = error.stack || error.message || String(error)
  let hash = 0
  for (let i = 0; i < source.length; i++) {
    hash = (hash * 31 + source.charCodeAt(i)) >>> 0
  }
  const random = Math.floor(Math.random() * 0xffff)
    .toString(16)
    .toUpperCase()
    .padStart(4, '0')
  return `${hash.toString(16).toUpperCase().padStart(6, '0').slice(0, 6)}${random}`
}

// Relatório de erro ao backend: POST /backend/v1/ops/error-report.
// Fire-and-forget: falha de rede cai em console.error (a app já está caída,
// mas o rastro fica). Resposta HTTP recusada (404/405/500) também é logada —
// não checar res.ok engoliria recusa do servidor em silêncio.
// PRIVACIDADE: NUNCA incluir dados de paciente/conversa aqui — apenas os
// campos técnicos (id, rota, message, stack, component_stack), todos truncados.
function reportErrorToBackend(errorId: string, error: Error, componentStack: string): void {
  try {
    const route = typeof window !== 'undefined' ? window.location.pathname : ''
    const payload = JSON.stringify({
      error_id: errorId,
      message: (error.message || '').slice(0, 500),
      stack: (error.stack || '').slice(0, 4000),
      component_stack: componentStack.slice(0, 4000),
      route,
    })
    // Mesma base do cliente PocketBase (já carregado quando o boundary dispara).
    const base = pbClient?.baseUrl
    if (!base) return
    fetch(`${base}/backend/v1/ops/error-report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true,
    })
      .then((res) => {
        if (!res.ok) {
          console.error(
            `[ErrorBoundary] report recusado pelo servidor (${res.status}) — erro #${errorId}`,
          )
        }
      })
      .catch((err) => {
        // falha de rede: o console.error local acima já registrou o erro,
        // mas aqui deixa o rastro explícito também
        console.error(`[ErrorBoundary] report não enviado (rede) — erro #${errorId}:`, err)
      })
  } catch {
    // nunca deixa o relatório quebrar o fallback visual
  }
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props)
    this.state = {
      hasError: false,
      error: null,
      errorId: '',
    }
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      error,
      errorId: generateErrorId(error),
    }
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    // Log estruturado do erro de renderização: message + stack + componentStack,
    // com o mesmo id exibido no fallback para correlação.
    const stack = error.stack || '(sem stack)'
    const componentStack = errorInfo.componentStack || '(sem componentStack)'
    console.error(
      [
        `[ErrorBoundary] Erro #${this.state.errorId} capturado na árvore de componentes`,
        `message: ${error.message}`,
        `stack: ${stack}`,
        'componentStack:',
        componentStack,
      ].join('\n'),
      error,
      errorInfo,
    )

    // Relatório ao backend (log do servidor), fire-and-forget e silencioso:
    // a app já está caída, a rota é pública por design.
    reportErrorToBackend(this.state.errorId, error, componentStack)

    // Chunk desatualizado: recupera sozinho em vez de deixar o usuário preso
    // no fallback (o reload busca o bundle novo; guard impede loop).
    if (CHUNK_ERROR_RE.test(`${error.message || ''} ${error.stack || ''}`)) {
      reloadForChunkError()
    }
  }

  handleReload = () => {
    if (this.props.onReset) {
      this.props.onReset()
    }
    window.location.reload()
  }

  handleGoHome = () => {
    this.setState({ hasError: false, error: null })
    window.location.href = '/home'
  }

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback
      }

      return (
        <div className="min-h-screen w-full flex items-center justify-center p-4 bg-muted/20 font-sans">
          <div className="max-w-md w-full bg-card rounded-2xl border border-border/80 shadow-elevation p-6 sm:p-8 text-center flex flex-col items-center gap-4 animate-fade-in">
            <div className="w-16 h-16 rounded-2xl bg-rose-50 text-rose-600 border border-rose-200/60 flex items-center justify-center shadow-sm">
              <AlertTriangle className="w-8 h-8" />
            </div>

            <div className="space-y-2">
              <h1 className="font-serif text-2xl sm:text-3xl font-bold text-primary tracking-tight">
                Algo deu errado
              </h1>
              <p className="text-sm text-muted-foreground text-balance">
                Ocorreu uma instabilidade inesperada na exibição desta tela. Seus dados estão
                seguros no sistema.
              </p>
            </div>

            {this.state.error?.message && (
              <div className="w-full text-left bg-muted/50 p-3 rounded-xl border border-border/50 text-[11px] font-mono text-muted-foreground break-words overflow-auto max-h-32">
                {this.state.error.message}
                {this.state.error.stack && (
                  <pre className="mt-2 text-[10px] text-muted-foreground/80 whitespace-pre-wrap font-mono">
                    {this.state.error.stack.split('\n').slice(0, 5).join('\n')}
                  </pre>
                )}
              </div>
            )}

            {this.state.errorId && (
              <p className="text-[11px] text-muted-foreground/70 font-mono tracking-tight">
                Erro #{this.state.errorId} — informe este código ao suporte
              </p>
            )}

            <div className="flex flex-col sm:flex-row gap-2.5 w-full mt-2">
              <Button
                onClick={this.handleReload}
                className="w-full sm:flex-1 rounded-xl min-h-[44px] gap-2 shadow-sm"
              >
                <RefreshCw className="w-4 h-4" />
                Recarregar
              </Button>
              <Button
                variant="outline"
                onClick={this.handleGoHome}
                className="w-full sm:flex-1 rounded-xl min-h-[44px] gap-2 border-border/60"
              >
                <Home className="w-4 h-4" />
                Ir para o Início
              </Button>
            </div>
          </div>
        </div>
      )
    }

    return this.props.children
  }
}

export default ErrorBoundary
