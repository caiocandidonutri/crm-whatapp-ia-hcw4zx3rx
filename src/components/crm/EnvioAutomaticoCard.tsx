import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Switch } from '@/components/ui/switch'
import { Badge } from '@/components/ui/badge'
import { Label } from '@/components/ui/label'
import { useEnvioAutomatico } from '@/hooks/use-envio-automatico'
import { ShieldCheck, ShieldAlert, Loader2, AlertTriangle } from 'lucide-react'
import { toast } from 'sonner'

interface EnvioAutomaticoCardProps {
  className?: string
  compact?: boolean
}

/**
 * Interruptor mestre de segurança dos envios automáticos.
 *
 * Desligado (padrão após o incidente de 29/12): nenhuma automação envia nada.
 * O WhatsApp reconecta, as mensagens chegam e aparecem no CRM, a IA não responde
 * sozinha e a fila de reenvio NÃO é reprocessada. Só o que o Dr. Caio digita sai.
 */
export function EnvioAutomaticoCard({ className = '', compact = false }: EnvioAutomaticoCardProps) {
  const { ligado, motivo, desde, limites, filaParada, loading, toggling, alternar } =
    useEnvioAutomatico()

  const handleToggle = async (novo: boolean) => {
    if (novo) {
      const confirmar = window.confirm(
        'Ligar o envio automático?\n\n' +
          'A partir de agora a fila de reenvio volta a sair, a IA pode responder sozinha e ' +
          'lembretes/recall são disparados — sempre dentro dos limites:\n' +
          '· no máximo 10 mensagens por contato por hora\n' +
          '· no máximo 60 mensagens por hora no total\n' +
          '· mesma mensagem para o mesmo contato só a cada 6 horas\n' +
          '· 5 minutos de espera após reconectar\n' +
          '· teto de 3 tentativas por mensagem (nunca reenvia sem fim)',
      )
      if (!confirmar) return
    }
    try {
      const res = await alternar(novo)
      if (novo) {
        toast.success(
          res?.fila_parada
            ? `Envio automático LIGADO. ${res.fila_parada} mensagem(ns) parada(s) na fila vão sair dentro dos limites.`
            : 'Envio automático LIGADO.',
          { duration: 7000 },
        )
      } else {
        toast.success('Envio automático DESLIGADO. Nada sai sozinho a partir de agora.')
      }
    } catch {
      toast.error(
        'Não foi possível alterar o interruptor. Nada foi mudado — confira se a sua conta está com acesso ativo.',
        { duration: 7000 },
      )
    }
  }

  if (loading) {
    return (
      <Card className={`border-border/50 rounded-2xl ${className}`}>
        <CardContent className="p-4 flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="w-4 h-4 animate-spin" />
          Verificando a trava de envio...
        </CardContent>
      </Card>
    )
  }

  return (
    <Card
      className={`rounded-2xl overflow-hidden ${
        ligado ? 'border-emerald-200 bg-emerald-50/40' : 'border-amber-300 bg-amber-50/50'
      } ${className}`}
    >
      <CardHeader className={compact ? 'p-3 pb-2' : 'p-4 pb-2'}>
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            {ligado ? (
              <ShieldCheck className="w-5 h-5 text-emerald-600" />
            ) : (
              <ShieldAlert className="w-5 h-5 text-amber-600" />
            )}
            <div>
              <CardTitle className={`font-bold ${compact ? 'text-sm' : 'text-base'}`}>
                Envio automático
              </CardTitle>
              <CardDescription className="text-xs mt-0.5">
                {ligado
                  ? 'Ligado: automações enviam dentro dos limites de segurança.'
                  : 'Desligado: nada sai sozinho. Só o que você digitar no chat é enviado.'}
              </CardDescription>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <Badge
              className={
                ligado
                  ? 'bg-emerald-100 text-emerald-700 border-emerald-200 text-[11px]'
                  : 'bg-amber-100 text-amber-800 border-amber-300 text-[11px]'
              }
            >
              {ligado ? 'LIGADO' : 'DESLIGADO'}
            </Badge>
            <Switch
              id="envio-automatico-switch"
              checked={ligado}
              disabled={toggling}
              onCheckedChange={handleToggle}
            />
          </div>
        </div>
      </CardHeader>

      {!compact && (
        <CardContent className="px-4 pb-4 pt-1">
          <div className="text-[11px] text-muted-foreground space-y-1.5 border-t border-border/40 pt-2">
            <div className="flex items-start gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-amber-600" />
              <span>
                Uma mensagem que falha <strong>não é reenviada sozinha</strong>. Ela aparece como
                não entregue e espera sua decisão — foi o reenvio sem fim que repetiu mensagens para
                os mesmos pacientes.
              </span>
            </div>
            {limites && (
              <div className="flex flex-wrap gap-x-3 gap-y-1 pt-1">
                <span>Máx. {limites.max_por_jid_hora}/contato por hora</span>
                <span>· Máx. {limites.max_total_hora}/hora no total</span>
                <span>· Repetição só após {limites.dedupe_horas}h</span>
                <span>· Espera de {limites.carencia_pos_conexao_min}min após reconectar</span>
              </div>
            )}
            {motivo && (
              <div className="text-[10px] text-muted-foreground/80 pt-1">
                {motivo}
                {desde ? ` · ${new Date(desde).toLocaleString('pt-BR')}` : ''}
              </div>
            )}
          </div>
        </CardContent>
      )}
      {compact && (
        <div className="px-3 pb-2 pt-0">
          <Label
            htmlFor="envio-automatico-switch"
            className="text-[10px] text-muted-foreground cursor-pointer"
          >
            {ligado ? 'Desligue para parar todo envio automático.' : 'Nada sai sem você ligar.'}
          </Label>
        </div>
      )}
    </Card>
  )
}
