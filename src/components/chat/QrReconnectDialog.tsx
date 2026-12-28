import { useState, useEffect, useCallback, useRef } from 'react'
import {
  reconectarInstanciaQr,
  consultarQrReconnectStatus,
  consultarStatusInstancia,
} from '@/services/whatsapp_service'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Loader2, QrCode, CheckCircle2, RefreshCw, AlertTriangle } from 'lucide-react'

const INSTANCE_NAME = 'instance_1794858668780'

/** Estado do fluxo de reconexão. */
type FlowState = 'idle' | 'logoutConnect' | 'qr' | 'connecting' | 'open' | 'error'

function toDataUri(qr: string) {
  return qr.startsWith('data:') ? qr : `data:image/png;base64,${qr}`
}

/**
 * Dialog "Reconectar WhatsApp (QR)": logout da sessão morta + QR novo
 * (autorizado pelo Dr. Caio). Mostra contagens antes/depois (diff de
 * recebidas novas) e renova o QR a cada ~55s sem recarregar a página.
 * NÃO envia mensagens, NÃO liga automações, NÃO apaga a instância.
 */
export function QrReconnectDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
}) {
  const [flowState, setFlowState] = useState<FlowState>('idle')
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [qrDataUri, setQrDataUri] = useState<string | null>(null)
  const [qrBornAt, setQrBornAt] = useState<number | null>(null)
  const [countsBefore, setCountsBefore] = useState<{
    total: number
    enviadas: number
    recebidas: number
  } | null>(null)
  const [after, setAfter] = useState<{
    counts: { total: number; enviadas: number; recebidas: number }
    diff: { total: number | null; recebidas: number | null; enviadas: number | null }
    connectionState: string
  } | null>(null)
  const [isFinishing, setIsFinishing] = useState(false)
  const [secondsToRenew, setSecondsToRenew] = useState<number | null>(null)
  const openRef = useRef(open)
  openRef.current = open

  // Reinicia o fluxo a cada abertura do dialog.
  useEffect(() => {
    if (open) {
      setFlowState('idle')
      setErrorMsg(null)
      setQrDataUri(null)
      setQrBornAt(null)
      setCountsBefore(null)
      setAfter(null)
      setSecondsToRenew(null)
    }
  }, [open])

  // QR novo → reposição automática a cada ~55s (expira em ~60s no WhatsApp).
  useEffect(() => {
    if (!qrDataUri || !qrBornAt) return
    const elapsed = Date.now() - qrBornAt
    const remaining = Math.max(500, 55000 - elapsed)
    setSecondsToRenew(Math.ceil(remaining / 1000))
    const tick = setInterval(() => {
      setSecondsToRenew((s) => (s !== null && s > 1 ? s - 1 : 0))
    }, 1000)
    const timer = setTimeout(() => {
      if (openRef.current) {
        setFlowState((s) => (s === 'qr' ? 'logoutConnect' : s))
      }
    }, remaining)
    return () => {
      clearInterval(tick)
      clearTimeout(timer)
    }
  }, [qrDataUri, qrBornAt])

  // Depois do escaneio: mostra o estado da conexão e a prova final
  // (contagens depois + diff de recebidas novas).
  const finish = useCallback(async (instancia: string) => {
    try {
      const st = await consultarStatusInstancia(instancia)
      if (st.status === 'connected') {
        setFlowState('open')
        setIsFinishing(true)
        const prova = await consultarQrReconnectStatus(instancia)
        setAfter({
          counts: prova.counts,
          diff: prova.diff,
          connectionState: prova.connectionState,
        })
      } else if (st.status === 'qrcode' && st.qrcodeBase64) {
        setQrDataUri(toDataUri(st.qrcodeBase64))
        setQrBornAt(st.qrUpdatedAt ? new Date(st.qrUpdatedAt).getTime() : Date.now())
        setFlowState('qr')
      } else {
        setFlowState('connecting')
      }
    } catch (e: any) {
      setFlowState('error')
      setErrorMsg(e?.message || 'Falha ao verificar status da conexão.')
    } finally {
      setIsFinishing(false)
    }
  }, [])

  // Poll de status enquanto o QR está na tela: assim que abrir (state=open),
  // mostra a reconexão e busca a prova final.
  useEffect(() => {
    if (!open || (flowState !== 'qr' && flowState !== 'connecting')) return
    let cancelled = false
    const timer = setTimeout(async () => {
      try {
        const st = await consultarStatusInstancia(INSTANCE_NAME)
        if (cancelled) return
        if (st.status === 'connected') {
          setFlowState('open')
          setIsFinishing(true)
          const prova = await consultarQrReconnectStatus(INSTANCE_NAME)
          if (cancelled) return
          setAfter({
            counts: prova.counts,
            diff: prova.diff,
            connectionState: prova.connectionState,
          })
          setIsFinishing(false)
        } else if (st.status === 'qrcode' && st.qrcodeBase64) {
          setQrDataUri(toDataUri(st.qrcodeBase64))
          setQrBornAt(st.qrUpdatedAt ? new Date(st.qrUpdatedAt).getTime() : Date.now())
          setFlowState('qr')
        } else {
          setFlowState('connecting')
        }
      } catch {
        // Erro isolado do poll: mantém o estado atual, próximo ciclo tenta de novo.
      }
    }, 5000)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [open, flowState])

  /** Passo 1: logout + QR novo (com contagem antes gravada no servidor). */
  const handleReconnect = useCallback(async () => {
    setFlowState('logoutConnect')
    setErrorMsg(null)
    try {
      const res = await reconectarInstanciaQr(INSTANCE_NAME)
      if (res.qrGerado && res.qrBase64) {
        setCountsBefore(res.countsBefore)
        setQrDataUri(toDataUri(res.qrBase64))
        setQrBornAt(res.qrUpdatedAt ? new Date(res.qrUpdatedAt).getTime() : Date.now())
        setFlowState('qr')
        return
      }
      if (!res.qrGerado) {
        // Instância pode já estar 'open' (sem QR a gerar).
        setCountsBefore(res.countsBefore)
        await finish(INSTANCE_NAME)
        return
      }
      setFlowState('error')
      setErrorMsg('A Evolution não devolveu QR Code. Tente novamente.')
    } catch (e: unknown) {
      const msg =
        e && typeof e === 'object' && 'message' in e
          ? String((e as { message: unknown }).message)
          : 'Erro desconhecido'
      setFlowState('error')
      setErrorMsg(msg)
    }
  }, [finish])

  const diff = after?.diff
  const totalAfter = after?.counts.total ?? 0
  const recebidasAfter = after?.counts.recebidas ?? 0

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <QrCode className="w-5 h-5 text-primary" />
            Reconectar WhatsApp (QR)
          </DialogTitle>
          <DialogDescription>
            Desconecta a sessão morta e gera um QR novo para escanear. As mensagens do CRM ficam
            salvas no banco — nada é apagado. Após escanear, o CRM importa as mensagens dos últimos
            7 dias.
          </DialogDescription>
        </DialogHeader>

        {flowState === 'idle' && (
          <div className="space-y-4">
            <Button onClick={handleReconnect} className="w-full" size="lg">
              <QrCode className="w-4 h-4 mr-2" />
              Desconectar e gerar QR novo
              {/* Botão visível e claro para o Dr. Caio */}
            </Button>
            <p className="text-[11px] text-muted-foreground">
              Este passo executa logout da sessão atual e gera um QR Code novo. Nenhuma mensagem é
              enviada; nenhuma automação é ligada.
            </p>
          </div>
        )}

        {(flowState === 'logoutConnect' || flowState === 'qr' || flowState === 'connecting') && (
          <div className="flex flex-col items-center gap-3 py-2">
            <div className="w-64 h-64 bg-white rounded-xl border border-border flex items-center justify-center overflow-hidden">
              {flowState === 'logoutConnect' && (
                <div className="flex flex-col items-center gap-3">
                  <Loader2 className="w-10 h-10 animate-spin text-primary" />
                  <p className="text-sm font-medium text-primary">Desconectando...</p>
                </div>
              )}
              {flowState === 'qr' && qrDataUri && (
                <img
                  src={qrDataUri}
                  alt="QR Code para reconectar o WhatsApp"
                  width={224}
                  height={224}
                  className="w-56 h-56 object-contain mix-blend-multiply"
                />
              )}
              {flowState === 'connecting' && (
                <div className="flex flex-col items-center gap-3">
                  <Loader2 className="w-10 h-10 animate-spin text-primary" />
                  <p className="text-sm font-medium text-primary">Reconectando...</p>
                </div>
              )}
            </div>
            {flowState === 'qr' && (
              <p className="text-xs text-muted-foreground text-center">
                Abra o WhatsApp no celular → Aparelhos conectados → aponte a câmera.
                {secondsToRenew !== null && secondsToRenew > 0 && (
                  <span className="block mt-1">
                    QR novo em {secondsToRenew}s (o QR expira em ~60s e se renova sozinho).
                  </span>
                )}
              </p>
            )}
          </div>
        )}

        {flowState === 'open' && (
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-green-700">
              <CheckCircle2 className="w-5 h-5" />
              <span className="font-medium">
                {after?.connectionState
                  ? `Conectado (state: ${after.connectionState})`
                  : 'Reconectado com sucesso'}
              </span>
            </div>
            {countsBefore && (
              <div className="text-xs text-muted-foreground">
                <p>
                  Antes: {countsBefore.total} mensagens ({countsBefore.recebidas} recebidas)
                </p>
                {after && (
                  <p>
                    Depois: {totalAfter} mensagens ({recebidasAfter} recebidas)
                  </p>
                )}
              </div>
            )}
            {diff && (
              <div className="text-xs bg-green-50 border border-green-200 rounded-md p-2 text-green-800">
                <p>
                  Novas mensagens importadas no backfill de 7 dias:{' '}
                  <strong>{diff.total ?? 'calculando…'}</strong> (recebidas: {diff.recebidas ?? '—'}
                  )
                </p>
              </div>
            )}
            {isFinishing && (
              <p className="text-xs text-muted-foreground flex items-center gap-1">
                <Loader2 className="w-3 h-3 animate-spin" /> conferindo contagens…
              </p>
            )}
            <Button variant="outline" className="w-full" onClick={() => onOpenChange(false)}>
              Fechar
            </Button>
          </div>
        )}

        {flowState === 'error' && (
          <div className="space-y-3">
            <div className="flex items-start gap-2 text-destructive bg-destructive/10 border border-destructive/20 rounded-md p-3 text-sm">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{errorMsg || 'A Evolution recusou o logout ou o connect.'}</span>
            </div>
            <p className="text-[11px] text-muted-foreground">
              Conforme instruído: se a Evolution recusar o logout ou o connect, o fluxo para aqui —
              sem QR manual e sem reinício por conta própria.
            </p>
            <Button variant="outline" className="w-full" onClick={() => onOpenChange(false)}>
              Fechar
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
