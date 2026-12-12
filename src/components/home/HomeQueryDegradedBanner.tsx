import { AlertTriangle, RefreshCw } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'

interface HomeQueryDegradedBannerProps {
  /** true quando a consulta está em loading ou retry automático (1s/3s/8s) */
  working: boolean
  /** índice da próxima tentativa automática (1, 2 ou 3) */
  retryAttempt: number
  /** mensagem da falha capturada localmente */
  errorMessage: string | null
  /** retry manual (botão "Tentar novamente") */
  onRetry: () => void
}

/**
 * Aviso LOCAL de degradação da /home (whatsapp_instances + realtime).
 * Nunca propaga exceção ao ErrorBoundary global: é apenas apresentação
 * defensiva de um estado de falha já absorvido pelo hook.
 *
 * Visual: segue o padrão dos banners amarelos já usados na tela
 * (Alert border-amber, RefreshCw girando, botão outline "Tentar agora").
 */
export function HomeQueryDegradedBanner({
  working,
  retryAttempt,
  errorMessage,
  onRetry,
}: HomeQueryDegradedBannerProps) {
  // Sem falha ativa (ou durante loading/retry com dado ainda bom) não mostra nada.
  if (working || !errorMessage) return null

  return (
    <Alert className="border-amber-300 bg-amber-50/90 text-amber-900 shadow-sm animate-fade-in">
      <div className="flex items-start justify-between gap-3 w-full">
        <div className="flex items-start gap-3">
          <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <AlertTitle className="text-amber-950 text-sm font-semibold flex items-center gap-2">
              <span>Parte do painel está com dados desatualizados</span>
              <Badge
                variant="outline"
                className="border-amber-300 bg-amber-100 text-[10px] text-amber-800"
              >
                Exibindo últimos dados válidos
              </Badge>
            </AlertTitle>
            <AlertDescription className="text-amber-800 text-xs mt-0.5">
              Não foi possível atualizar o status do WhatsApp agora. O painel segue com os últimos
              dados carregados com sucesso.
            </AlertDescription>
          </div>
        </div>
        <Button
          size="sm"
          variant="outline"
          className="h-8 text-xs border-amber-300 text-amber-900 hover:bg-amber-100/80 shrink-0"
          onClick={onRetry}
        >
          <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
          Tentar novamente
        </Button>
      </div>
    </Alert>
  )
}

export default HomeQueryDegradedBanner
