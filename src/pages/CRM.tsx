import React, { useState, useEffect, useMemo, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Search,
  MoreVertical,
  MessageSquare,
  Trash2,
  Users,
  Clock,
  Building2,
  Tag,
  User,
  ChevronDown,
  Check,
  X,
  SlidersHorizontal,
  Settings2,
  List,
  Columns3,
  BarChart3,
  Workflow,
  Sparkles,
  Loader2,
  UserCheck,
  RefreshCw,
  AlertTriangle,
  Bot,
} from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  DropdownMenuLabel,
} from '@/components/ui/dropdown-menu'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { useSearchParams } from 'react-router-dom'

import pb from '@/lib/pocketbase/client'
import { searchMessageContent } from '@/services/message-search'
import { useInstanciaAtiva } from '@/hooks/use-whatsapp'
import { useRealtime } from '@/hooks/use-realtime'
import { useCrmContatosPaginated, formatPhoneBR } from '@/hooks/use-crm'
import { useInfiniteScroll } from '@/hooks/use-infinite-scroll'
import {
  updateCrmContactStage,
  deleteCrmContact,
  importarConversasCRM,
  refreshAiSuggestions,
  getDailySummary,
} from '@/services/crm_service'
import type { ImportConversasResult } from '@/services/crm_service'
import { getDisplayName, isInvalidContactName } from '@/lib/whatsapp-mappers'
import { getErrorMessage } from '@/lib/pocketbase/errorsSafe'
import { parseToDate } from '@/lib/datetime'
import { CrmContact } from '@/types/models'
import { CrmContactDetail } from '@/components/crm/CrmContactDetail'
import { CrmCompaniesList } from '@/components/crm/CrmCompaniesList'
import { CrmPipelineBoard } from '@/components/crm/CrmPipelineBoard'
import { CrmDashboard } from '@/components/crm/CrmDashboard'
import { SecretaryDashboard } from '@/components/crm/SecretaryDashboard'
import { CrmImportProgress } from '@/components/crm/CrmImportProgress'
import { CrmMonthlyReport } from '@/components/crm/CrmMonthlyReport'
import { CrmAiReport } from '@/components/crm/CrmAiReport'
import { LeadsIaAtivosPanel } from '@/components/crm/LeadsIaAtivosPanel'
import { DailySummaryBanner } from '@/components/crm/DailySummaryBanner'
import { PipelineEditorSheet } from '@/components/crm/PipelineEditorSheet'
import { CrmBatchActionBar } from '@/components/crm/CrmBatchActionBar'
import { CrmClubBatchModal } from '@/components/crm/CrmClubBatchModal'
import { executeCrmBatchAction } from '@/services/crm_batch_service'
import { Checkbox } from '@/components/ui/checkbox'
import { CategoriesSheet } from '@/components/categories/CategoriesSheet'
import { useCategories } from '@/hooks/use-categories'
import { useCrmStages } from '@/hooks/use-crm-stages'
import { stageStyle } from '@/lib/stage-colors'
import { CATEGORY_COLOR_MAP } from '@/lib/colors'
import { useCurrentAccount } from '@/hooks/use-current-account'

const COMPANIES_TAB_ID = 'companies'

type ViewMode = 'lista' | 'pipeline' | 'relatorio' | 'ia_report' | 'leads_ia'

export default function CRM() {
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const { instance } = useInstanciaAtiva()
  const [searchTerm, setSearchTerm] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const {
    contacts,
    loading,
    reload,
    recentlyChangedIds,
    markRecentlyChanged,
    loadMore,
    loadingMore,
    hasMore,
  } = useCrmContatosPaginated(instance?.instance_name, debouncedSearch)
  const { accountId } = useCurrentAccount()
  const { categories } = useCategories(accountId || undefined)
  // O CRM é a tela "dona" das etapas → faz o lazy seed das 4 padrão se a
  // conta ainda não tem pipeline.
  const { stages, loading: stagesLoading } = useCrmStages(accountId || undefined, { seed: true })
  const [isCategoriesOpen, setIsCategoriesOpen] = useState(false)
  const [isPipelineEditorOpen, setIsPipelineEditorOpen] = useState(false)
  const [isClubBatchOpen, setIsClubBatchOpen] = useState(false)

  const [viewMode, setViewMode] = useState<ViewMode>('lista')
  const [activeTab, setActiveTab] = useState('all')
  const [ownerFilter, setOwnerFilter] = useState<'todos' | 'meus'>('todos')
  const [selectedCategoryIds, setSelectedCategoryIds] = useState<string[]>([])
  const [selectedBatchIds, setSelectedBatchIds] = useState<Set<string>>(new Set())
  const [batchLoading, setBatchLoading] = useState(false)
  const selectedContactId = searchParams.get('contact')
  const [contactToDelete, setContactToDelete] = useState<CrmContact | null>(null)
  const [importing, setImporting] = useState(false)
  const [importResult, setImportResult] = useState<ImportConversasResult | null>(null)
  const [importError, setImportError] = useState(false)
  const [importErrorDismissed, setImportErrorDismissed] = useState(false)
  const [roleFilter, setRoleFilter] = useState<'todos' | 'paciente' | 'nao_paciente'>('todos')
  const [dailySummary, setDailySummary] = useState<string | null>(null)
  const [summaryLoading, setSummaryLoading] = useState(true)
  const [refreshingSuggestions, setRefreshingSuggestions] = useState(false)
  const [messageMatchJids, setMessageMatchJids] = useState<Set<string>>(new Set())
  const sentinelRef = useInfiniteScroll(loadMore, hasMore, loadingMore || loading)

  useEffect(() => {
    if (viewMode === 'pipeline' && hasMore && !loadingMore) {
      loadMore()
    }
  }, [viewMode, hasMore, loadingMore, loadMore])

  const importingRef = useRef(false)

  useEffect(() => {
    importingRef.current = instance?.is_importing_history || false
  }, [instance?.id])

  useRealtime(
    'whatsapp_instances',
    (e) => {
      if (e.record.id !== instance?.id) return
      const isImporting = (e.record as any).is_importing_history
      if (importingRef.current && !isImporting) {
        reload()
        toast.info('Sincronização automática concluída', {
          description: 'Seus contatos foram atualizados.',
        })
      }
      importingRef.current = isImporting
    },
    !!instance?.id,
  )

  const isCompanies = activeTab === COMPANIES_TAB_ID

  const stageByKey = useMemo(() => {
    const map = new Map<string, (typeof stages)[number]>()
    for (const s of stages) map.set(s.key, s)
    return map
  }, [stages])

  // Abas: "Todos" + uma por etapa (na ordem do pipeline).
  const tabs = useMemo(
    () => [{ id: 'all', label: 'Todos' }, ...stages.map((s) => ({ id: s.key, label: s.label }))],
    [stages],
  )

  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedSearch(searchTerm)
    }, 300)
    return () => clearTimeout(handler)
  }, [searchTerm])

  useEffect(() => {
    if (!debouncedSearch.trim() || !instance?.instance_name || !accountId) {
      setMessageMatchJids(new Set())
      return
    }
    const timer = setTimeout(async () => {
      try {
        const result = await searchMessageContent(
          instance.instance_name,
          accountId,
          debouncedSearch,
        )
        setMessageMatchJids(result.jids)
      } catch {
        // ignore
      }
    }, 400)
    return () => clearTimeout(timer)
  }, [debouncedSearch, instance?.instance_name, accountId])

  useEffect(() => {
    setSummaryLoading(true)
    getDailySummary()
      .then((res: any) => setDailySummary(res.summary))
      .catch(() => {
        const leads = contacts.filter((c) => c.stage === 'lead').length
        const naoResp = contacts.filter((c) => c.stage === 'nao_respondido').length
        const pacNaoResp = contacts.filter(
          (c) => c.stage === 'nao_respondido' && c.role === 'paciente',
        ).length
        setDailySummary(
          `Você tem ${leads} leads${naoResp > 0 ? `, ${naoResp} contatos não respondidos` : ''}${pacNaoResp > 0 ? `, ${pacNaoResp} pacientes precisam de retorno` : ''}.`,
        )
      })
      .finally(() => setSummaryLoading(false))
  }, [])

  // Filtros comuns (busca + responsável + categorias), sem o filtro de
  // etapa — reutilizado tanto pela lista quanto pelo board.
  const commonFiltered = useMemo(() => {
    return contacts.filter((c) => {
      let matchSearch = true
      if (debouncedSearch) {
        const s = debouncedSearch.toLowerCase()
        const display = getDisplayName(c.contact_name, c.jid).toLowerCase()
        const name = (c.contact_name || c.push_name || '').toLowerCase()
        const phone = c.phone || ''
        matchSearch = display.includes(s) || name.includes(s) || phone.includes(s)
      }

      const matchMine = ownerFilter === 'todos' || c.assigned_to === pb.authStore.record?.id

      const matchCategories =
        selectedCategoryIds.length === 0 ||
        (Array.isArray(c.category_ids) &&
          selectedCategoryIds.every((catId) => c.category_ids?.includes(catId)))

      const matchRole = roleFilter === 'todos' || c.role === roleFilter

      return matchSearch && matchMine && matchCategories && matchRole
    })
  }, [contacts, debouncedSearch, ownerFilter, selectedCategoryIds, roleFilter])

  const filteredContacts = useMemo(() => {
    const base =
      activeTab === 'all' || isCompanies
        ? commonFiltered
        : commonFiltered.filter((c) => c.stage === activeTab)
    return [...base].sort((a, b) => (b.ai_priority || 0) - (a.ai_priority || 0))
  }, [commonFiltered, activeTab, isCompanies])

  const getStageCount = (stageId: string) => {
    if (stageId === 'all') return contacts.length
    return contacts.filter((c) => c.stage === stageId).length
  }

  const handleStageChange = async (id: string, newStage: string) => {
    try {
      await updateCrmContactStage(id, newStage)
      toast.success('Fase atualizada com sucesso')
    } catch (err) {
      toast.error('Erro ao atualizar fase')
    }
  }

  const handleDelete = async () => {
    if (!contactToDelete) return
    try {
      await deleteCrmContact(contactToDelete.id)
      toast.success('Contato removido do CRM')
      setContactToDelete(null)
    } catch (err) {
      toast.error('Erro ao remover contato')
    }
  }

  const handleImportConversas = async () => {
    setImporting(true)
    setImportResult(null)
    setImportError(false)
    setImportErrorDismissed(false)
    const result = await importarConversasCRM()
    setImporting(false)
    if (result.error) {
      setImportError(true)
      return
    }
    setImportResult(result)
    reload()
    if (result.createdIds) markRecentlyChanged(result.createdIds)
    if (result.updatedIds) markRecentlyChanged(result.updatedIds)
    const newCount = result.createdIds?.length ?? result.created
    const updatedCount = result.updatedIds?.length ?? 0
    if (newCount === 0 && updatedCount === 0) {
      toast.info('Nenhuma novidade', { description: 'Nenhum contato novo ou atualizado.' })
    } else {
      toast.success(`Importação concluída — ${newCount} novos, ${updatedCount} atualizados`)
    }
  }

  const handleRefreshSuggestions = async () => {
    setRefreshingSuggestions(true)
    try {
      const result = await refreshAiSuggestions()
      await reload()
      setSummaryLoading(true)
      getDailySummary()
        .then((res: any) => setDailySummary(res.summary))
        .catch(() => {})
        .finally(() => setSummaryLoading(false))
      if (result.errors > 0 && result.updated === 0) {
        toast.error('Não foi possível atualizar as sugestões. Tente novamente.')
      } else if (result.errors > 0) {
        toast.warning(`Sugestões atualizadas parcialmente (${result.updated} de ${result.total})`)
      } else {
        toast.success(`Sugestões atualizadas com IA (${result.updated} contatos)`)
      }
    } catch (err) {
      toast.error(getErrorMessage(err) || 'Erro ao atualizar sugestões. Tente novamente.')
    } finally {
      setRefreshingSuggestions(false)
    }
  }

  const toggleSelectBatch = (id: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation()
    setSelectedBatchIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const handleBatchAction = async (
    actionType: 'stage' | 'care_status' | 'archive' | 'unarchive',
    targetValue?: string,
  ) => {
    if (selectedBatchIds.size === 0) return
    setBatchLoading(true)
    try {
      const res = await executeCrmBatchAction({
        contact_ids: Array.from(selectedBatchIds),
        action_type: actionType,
        target_value: targetValue,
      })
      toast.success(`Ação concluída: ${res.updated_count} contatos atualizados`)
      setSelectedBatchIds(new Set())
      await reload()
    } catch (err: any) {
      toast.error(err?.message || 'Erro ao executar ação em lote')
    } finally {
      setBatchLoading(false)
    }
  }

  const openContact = (id: string) => {
    setSearchParams((prev) => {
      prev.set('contact', id)
      return prev
    })
  }

  const getContactTitle = (c: CrmContact) => {
    if (!c) return 'Contato'
    try {
      if (c.contact_name && !isInvalidContactName(c.contact_name)) {
        return c.contact_name
      }
      if (c.push_name && !isInvalidContactName(c.push_name)) {
        return c.push_name
      }
      return getDisplayName(undefined, c.jid) || formatPhoneBR(c.phone) || 'Contato'
    } catch {
      return c.contact_name || c.push_name || formatPhoneBR(c.phone) || 'Contato'
    }
  }

  const formatRelativeTime = (dateStr: string | null | undefined) => {
    if (!dateStr) return '—'
    const d = parseToDate(dateStr)
    if (!d || isNaN(d.getTime())) return '—'
    const diff = Math.floor((Date.now() - d.getTime()) / 1000)
    if (diff < 0) return 'em breve'
    if (diff < 60) return 'agora'
    if (diff < 3600) return `Há ${Math.floor(diff / 60)}m`
    if (diff < 86400) return `Há ${Math.floor(diff / 3600)}h`
    if (diff < 604800) return `Há ${Math.floor(diff / 86400)}d`
    return d.toLocaleDateString('pt-BR')
  }

  if (!instance?.instance_name) {
    return (
      <div className="h-full flex items-center justify-center">
        <div className="text-center text-muted-foreground">Selecione uma instância primeiro.</div>
      </div>
    )
  }

  return (
    <div className="max-w-7xl mx-auto flex flex-col gap-6 animate-fade-in pb-12">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
        <div className="flex flex-col gap-1 md:gap-2">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="font-serif text-3xl font-bold text-primary">CRM</h1>
            <Badge
              variant="outline"
              className="bg-primary/5 text-primary border-primary/20 text-xs font-semibold"
            >
              O histórico completo de cada paciente
            </Badge>
          </div>
          <p className="text-muted-foreground font-sans text-sm md:text-base max-w-2xl">
            <strong>CRM — o histórico completo de cada paciente.</strong> Funil de atendimento,
            histórico de conversas, orçamentos e tarefas em um só lugar ({contacts.length}{' '}
            contatos).
          </p>
        </div>

        {!isCompanies && viewMode !== 'relatorio' && viewMode !== 'ia_report' && (
          <div className="relative w-full md:w-80 shrink-0">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <Input
              placeholder="Buscar contatos..."
              className="pl-9 rounded-full bg-white/50 backdrop-blur-sm border-border/40 focus-visible:ring-primary/20 h-10 text-sm w-full shadow-sm"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>
        )}
      </div>

      <CrmImportProgress instance={instance} />

      {/* Dashboard */}
      {!isCompanies && viewMode !== 'relatorio' && viewMode !== 'ia_report' && (
        <CrmDashboard
          contacts={contacts}
          onStageClick={(stage) => {
            setViewMode('lista')
            setActiveTab(stage)
          }}
          onRoleClick={(role) => setRoleFilter(role)}
        />
      )}

      {/* Secretary Dashboard */}
      {!isCompanies && viewMode === 'lista' && (
        <SecretaryDashboard accountId={accountId || undefined} />
      )}

      {/* Daily Summary Banner */}
      {!isCompanies && viewMode !== 'relatorio' && viewMode !== 'ia_report' && (
        <DailySummaryBanner
          summary={dailySummary}
          loading={summaryLoading}
          onRefresh={handleRefreshSuggestions}
          refreshing={refreshingSuggestions}
        />
      )}

      {/* Import Error Warning */}
      {!isCompanies &&
        viewMode !== 'relatorio' &&
        importError &&
        !importErrorDismissed &&
        !importing && (
          <Alert className="border-amber-200 bg-amber-50 animate-fade-in">
            <div className="flex items-start gap-3">
              <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
              <div className="flex-1">
                <AlertTitle className="text-amber-900 text-sm font-semibold">
                  Não foi possível importar as conversas
                </AlertTitle>
                <AlertDescription className="text-amber-700 text-xs mt-0.5">
                  Verifique sua conexão com a internet ou tente novamente em instantes.
                </AlertDescription>
                <div className="flex gap-2 mt-2.5">
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs border-amber-300 text-amber-800 hover:bg-amber-100"
                    onClick={() => handleImportConversas()}
                  >
                    <RefreshCw className="w-3 h-3 mr-1.5" />
                    Tentar novamente
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 text-xs text-amber-700 hover:bg-amber-100"
                    onClick={() => setImportErrorDismissed(true)}
                  >
                    Dispensar
                  </Button>
                </div>
              </div>
            </div>
          </Alert>
        )}

      {/* Controls */}
      <div className="flex flex-col gap-4 mt-2">
        <div className="flex overflow-x-auto gap-2 items-center pb-2 -mx-4 px-4 sm:mx-0 sm:px-0 [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none]">
          {/* Alternador Lista / Pipeline */}
          <div className="flex items-center gap-1 bg-muted/50 p-1 rounded-full border border-border/40 shrink-0">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setViewMode('lista')
                if (isCompanies) setActiveTab('all')
              }}
              className={cn(
                'h-7 px-3 rounded-full text-sm font-medium gap-1.5',
                viewMode === 'lista' && !isCompanies
                  ? 'bg-background shadow-sm text-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <List className="w-3.5 h-3.5" />
              Lista
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setViewMode('pipeline')
                setActiveTab('all')
              }}
              className={cn(
                'h-7 px-3 rounded-full text-sm font-medium gap-1.5',
                viewMode === 'pipeline' && !isCompanies
                  ? 'bg-background shadow-sm text-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Columns3 className="w-3.5 h-3.5" />
              Pipeline
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setViewMode('relatorio')
                setActiveTab('all')
              }}
              className={cn(
                'h-7 px-3 rounded-full text-sm font-medium gap-1.5',
                viewMode === 'relatorio' && !isCompanies
                  ? 'bg-background shadow-sm text-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <BarChart3 className="w-3.5 h-3.5" />
              Relatório
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setViewMode('ia_report')
                setActiveTab('all')
              }}
              className={cn(
                'h-7 px-3 rounded-full text-sm font-medium gap-1.5',
                viewMode === 'ia_report' && !isCompanies
                  ? 'bg-background shadow-sm text-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Sparkles className="w-3.5 h-3.5" />
              IA
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setViewMode('leads_ia')
                setActiveTab('all')
              }}
              className={cn(
                'h-7 px-3 rounded-full text-sm font-medium gap-1.5',
                viewMode === 'leads_ia' && !isCompanies
                  ? 'bg-background shadow-sm text-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Bot className="w-3.5 h-3.5" />
              Leads IA
            </Button>
          </div>

          {/* Lote do Clube */}
          {!isCompanies && viewMode !== 'relatorio' && (
            <Button
              variant="outline"
              className="rounded-full h-9 px-4 font-sans font-medium whitespace-nowrap shrink-0 bg-purple-50 hover:bg-purple-100 text-purple-700 border-purple-200"
              onClick={() => setIsClubBatchOpen(true)}
              title="Cadastro em lote de membros do Clube"
            >
              <Sparkles className="w-3.5 h-3.5 mr-1.5 text-purple-600" />
              Lote Clube
            </Button>
          )}

          {/* Editar pipeline */}
          {!isCompanies && viewMode !== 'relatorio' && (
            <Button
              variant="outline"
              className="rounded-full h-9 px-4 font-sans font-medium whitespace-nowrap shrink-0 bg-white/50 backdrop-blur-sm hover:bg-white/80 border-border/40"
              onClick={() => setIsPipelineEditorOpen(true)}
            >
              <Workflow className="w-3.5 h-3.5 mr-1.5" />
              Editar pipeline
            </Button>
          )}

          {/* Importar conversas */}
          {!isCompanies && viewMode !== 'relatorio' && (
            <Button
              variant="outline"
              className={cn(
                'rounded-full h-9 px-4 font-sans font-medium whitespace-nowrap shrink-0 bg-primary/5 backdrop-blur-sm hover:bg-primary/10 border-primary/30 text-primary',
              )}
              onClick={handleImportConversas}
              disabled={importing}
            >
              {importing ? (
                <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5 mr-1.5" />
              )}
              {importing ? 'Importando...' : 'Importar conversas'}
            </Button>
          )}

          <div className="w-px h-5 bg-border/50 mx-1 shrink-0" />

          {/* Abas de etapa — só na visão Lista (no Pipeline as colunas já
              representam as etapas) */}
          {viewMode === 'lista' &&
            !isCompanies &&
            tabs.map((tab) => (
              <Button
                key={tab.id}
                variant={activeTab === tab.id ? 'default' : 'outline'}
                className={cn(
                  'rounded-full h-9 px-4 font-sans font-medium whitespace-nowrap shrink-0',
                  activeTab === tab.id
                    ? 'shadow-sm'
                    : 'bg-white/50 backdrop-blur-sm hover:bg-white/80 border-border/40',
                )}
                onClick={() => setActiveTab(tab.id)}
              >
                {tab.label}
                <span
                  className={cn(
                    'ml-2 text-[10px] px-1.5 py-0.5 rounded-full',
                    activeTab === tab.id
                      ? 'bg-white/20 text-white'
                      : 'bg-black/5 text-muted-foreground',
                  )}
                >
                  {getStageCount(tab.id)}
                </span>
              </Button>
            ))}

          {viewMode === 'lista' && !isCompanies && (
            <div className="w-px h-5 bg-border/50 mx-1 shrink-0" />
          )}

          {/* Empresas */}
          <Button
            variant={isCompanies ? 'default' : 'outline'}
            className={cn(
              'rounded-full h-9 px-4 font-sans font-medium whitespace-nowrap shrink-0',
              isCompanies
                ? 'shadow-sm'
                : 'bg-white/50 backdrop-blur-sm hover:bg-white/80 border-border/40',
            )}
            onClick={() => setActiveTab(COMPANIES_TAB_ID)}
          >
            <Building2 className="w-3.5 h-3.5 mr-1.5" />
            Empresas
          </Button>

          {!isCompanies && viewMode !== 'relatorio' && (
            <>
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    variant="outline"
                    className={cn(
                      'rounded-full h-9 px-4 font-sans font-medium whitespace-nowrap shrink-0 bg-white/50 backdrop-blur-sm hover:bg-white/80 border-border/40',
                      ownerFilter === 'meus' && 'border-primary text-primary bg-primary/5',
                    )}
                  >
                    <User className="w-3.5 h-3.5 mr-1.5" />
                    Responsável
                    <ChevronDown className="w-3 h-3 ml-1.5 opacity-50" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-48 p-1 rounded-xl" align="start">
                  <div className="flex flex-col">
                    <button
                      className="flex items-center w-full px-2 py-1.5 text-sm rounded-md hover:bg-muted text-left font-medium"
                      onClick={() => setOwnerFilter('todos')}
                    >
                      Todos
                      {ownerFilter === 'todos' && <Check className="w-4 h-4 ml-auto" />}
                    </button>
                    <button
                      className="flex items-center w-full px-2 py-1.5 text-sm rounded-md hover:bg-muted text-left font-medium"
                      onClick={() => setOwnerFilter('meus')}
                    >
                      Meus contatos
                      {ownerFilter === 'meus' && <Check className="w-4 h-4 ml-auto" />}
                    </button>
                  </div>
                </PopoverContent>
              </Popover>

              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    variant="outline"
                    className={cn(
                      'rounded-full h-9 px-4 font-sans font-medium whitespace-nowrap shrink-0 bg-white/50 backdrop-blur-sm hover:bg-white/80 border-border/40',
                      selectedCategoryIds.length > 0 && 'border-primary text-primary bg-primary/5',
                    )}
                  >
                    <Tag className="w-3.5 h-3.5 mr-1.5" />
                    Categorias
                    {selectedCategoryIds.length > 0 && (
                      <Badge
                        variant="secondary"
                        className="ml-1.5 rounded-full px-1.5 text-[10px] h-4 leading-none bg-primary text-primary-foreground hover:bg-primary"
                      >
                        {selectedCategoryIds.length}
                      </Badge>
                    )}
                    <ChevronDown className="w-3 h-3 ml-1.5 opacity-50" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-56 p-1 rounded-xl" align="start">
                  <div className="flex flex-col max-h-[300px] overflow-y-auto p-1 gap-0.5">
                    {categories.length === 0 ? (
                      <div className="p-3 text-center text-sm text-muted-foreground">
                        Nenhuma categoria
                      </div>
                    ) : (
                      categories.map((cat) => (
                        <button
                          key={cat.id}
                          className="flex items-center w-full px-2 py-1.5 text-sm rounded-md hover:bg-muted text-left"
                          onClick={() => {
                            setSelectedCategoryIds((prev) =>
                              prev.includes(cat.id)
                                ? prev.filter((id) => id !== cat.id)
                                : [...prev, cat.id],
                            )
                          }}
                        >
                          <div
                            className={cn(
                              'w-2 h-2 rounded-full mr-2 shrink-0',
                              cat.color ? CATEGORY_COLOR_MAP[cat.color] : 'bg-slate-400',
                            )}
                          />
                          <span className="flex-1 truncate">{cat.name}</span>
                          {selectedCategoryIds.includes(cat.id) && (
                            <Check className="w-4 h-4 ml-2 shrink-0" />
                          )}
                        </button>
                      ))
                    )}
                  </div>
                  <div className="p-1 border-t mt-1">
                    <button
                      className="flex items-center w-full px-2 py-1.5 text-sm rounded-md hover:bg-muted text-left text-muted-foreground font-medium"
                      onClick={() => setIsCategoriesOpen(true)}
                    >
                      <Settings2 className="w-4 h-4 mr-2" />
                      Gerenciar categorias
                    </button>
                  </div>
                </PopoverContent>
              </Popover>

              <div className="flex items-center gap-1 bg-muted/50 p-1 rounded-full border border-border/40 shrink-0">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setRoleFilter('todos')}
                  className={cn(
                    'h-7 px-3 rounded-full text-xs font-medium',
                    roleFilter === 'todos'
                      ? 'bg-background shadow-sm text-foreground'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  Todos
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setRoleFilter('paciente')}
                  className={cn(
                    'h-7 px-3 rounded-full text-xs font-medium gap-1',
                    roleFilter === 'paciente'
                      ? 'bg-background shadow-sm text-foreground'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  <UserCheck className="w-3 h-3" />
                  Pacientes
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setRoleFilter('nao_paciente')}
                  className={cn(
                    'h-7 px-3 rounded-full text-xs font-medium',
                    roleFilter === 'nao_paciente'
                      ? 'bg-background shadow-sm text-foreground'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  Não pacientes
                </Button>
              </div>
            </>
          )}
        </div>

        {!isCompanies &&
          viewMode !== 'relatorio' &&
          (ownerFilter !== 'todos' || selectedCategoryIds.length > 0 || roleFilter !== 'todos') && (
            <div className="flex items-center gap-2 flex-wrap text-sm animate-in fade-in slide-in-from-top-1">
              <span className="text-muted-foreground flex items-center gap-1.5 font-medium">
                <SlidersHorizontal className="w-3.5 h-3.5" />
                Filtros ativos:
              </span>

              {ownerFilter === 'meus' && (
                <Badge
                  variant="secondary"
                  className="rounded-md font-normal pr-1.5 bg-white border border-border/40 text-foreground flex items-center gap-1 h-7"
                >
                  <User className="w-3 h-3 text-muted-foreground" />
                  Meus contatos
                  <button
                    onClick={() => setOwnerFilter('todos')}
                    className="ml-0.5 hover:bg-muted rounded-full p-0.5 text-muted-foreground hover:text-foreground transition-colors"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </Badge>
              )}

              {roleFilter !== 'todos' && (
                <Badge
                  variant="secondary"
                  className="rounded-md font-normal pr-1.5 bg-white border border-border/40 text-foreground flex items-center gap-1 h-7"
                >
                  <UserCheck className="w-3 h-3 text-muted-foreground" />
                  {roleFilter === 'paciente' ? 'Pacientes' : 'Não pacientes'}
                  <button
                    onClick={() => setRoleFilter('todos')}
                    className="ml-0.5 hover:bg-muted rounded-full p-0.5 text-muted-foreground hover:text-foreground transition-colors"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </Badge>
              )}

              {selectedCategoryIds.map((catId) => {
                const cat = categories.find((c) => c.id === catId)
                if (!cat) return null
                return (
                  <Badge
                    key={catId}
                    variant="secondary"
                    className="rounded-md font-normal pr-1.5 bg-white border border-border/40 text-foreground flex items-center gap-1.5 h-7"
                  >
                    <div
                      className={cn(
                        'w-2 h-2 rounded-full shrink-0',
                        cat.color ? CATEGORY_COLOR_MAP[cat.color] : 'bg-slate-400',
                      )}
                    />
                    <span className="truncate max-w-[150px]">{cat.name}</span>
                    <button
                      onClick={() =>
                        setSelectedCategoryIds((prev) => prev.filter((id) => id !== catId))
                      }
                      className="ml-0.5 hover:bg-muted rounded-full p-0.5 text-muted-foreground hover:text-foreground transition-colors shrink-0"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </Badge>
                )
              })}

              <button
                className="text-xs text-muted-foreground hover:text-primary transition-colors ml-1 font-medium"
                onClick={() => {
                  setOwnerFilter('todos')
                  setSelectedCategoryIds([])
                  setRoleFilter('todos')
                }}
              >
                Limpar tudo
              </button>
            </div>
          )}
      </div>

      {isCompanies && <CrmCompaniesList />}

      {/* Visão Pipeline (Kanban) */}
      {!isCompanies &&
        viewMode === 'pipeline' &&
        (contacts.length === 0 && !loading ? (
          <Card className="border-border/40 shadow-sm bg-white/50 backdrop-blur-sm rounded-2xl overflow-hidden">
            <div className="h-[400px] flex flex-col items-center justify-center text-center p-6">
              <div className="w-16 h-16 bg-primary/5 rounded-full flex items-center justify-center mb-4">
                <Users className="w-8 h-8 text-primary/40" />
              </div>
              <h3 className="font-serif text-xl font-bold text-primary mb-2">Seu CRM está vazio</h3>
              <p className="text-muted-foreground font-sans max-w-md text-sm mb-6">
                Vá para as suas conversas e clique em "Adicionar ao CRM" para começar a construir
                seu funil de vendas.
              </p>
              <Button onClick={() => navigate('/conversas')}>
                <MessageSquare className="w-4 h-4 mr-2" />
                Ir para Conversas
              </Button>
            </div>
          </Card>
        ) : (
          <div className="min-w-0 w-full">
            <CrmPipelineBoard
              contacts={commonFiltered}
              stages={stages}
              categories={categories}
              loading={loading || stagesLoading}
              getContactTitle={getContactTitle}
              onOpenContact={openContact}
              onAskDelete={setContactToDelete}
              selectedIds={selectedBatchIds}
              onToggleSelect={toggleSelectBatch}
            />
          </div>
        ))}

      {/* Relatório Mensal */}
      {!isCompanies && viewMode === 'relatorio' && (
        <CrmMonthlyReport contacts={contacts} stages={stages} />
      )}

      {/* Relatórios de IA */}
      {!isCompanies && viewMode === 'ia_report' && <CrmAiReport stages={stages} />}

      {/* Leads IA ativos (Loop do Lead de Tráfego Pago) */}
      {!isCompanies && viewMode === 'leads_ia' && <LeadsIaAtivosPanel />}

      {/* Visão Lista */}
      {!isCompanies && viewMode === 'lista' && (
        <Card className="border-border/40 shadow-sm bg-white/50 backdrop-blur-sm rounded-2xl overflow-hidden min-h-[400px]">
          {loading ? (
            <div className="flex flex-col gap-0 divide-y divide-border/30">
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="p-4 flex items-center gap-4">
                  <Skeleton className="h-10 w-10 rounded-full" />
                  <div className="flex-1 space-y-2">
                    <Skeleton className="h-4 w-40" />
                    <Skeleton className="h-3 w-24" />
                  </div>
                  <Skeleton className="h-8 w-24 rounded-full" />
                </div>
              ))}
            </div>
          ) : contacts.length === 0 ? (
            <div className="h-[400px] flex flex-col items-center justify-center text-center p-6">
              <div className="w-16 h-16 bg-primary/5 rounded-full flex items-center justify-center mb-4">
                <Users className="w-8 h-8 text-primary/40" />
              </div>
              <h3 className="font-serif text-xl font-bold text-primary mb-2">Seu CRM está vazio</h3>
              <p className="text-muted-foreground font-sans max-w-md text-sm mb-6">
                Vá para as suas conversas e clique em "Adicionar ao CRM" para começar a construir
                seu funil de vendas.
              </p>
              <Button onClick={() => navigate('/conversas')}>
                <MessageSquare className="w-4 h-4 mr-2" />
                Ir para Conversas
              </Button>
            </div>
          ) : filteredContacts.length === 0 ? (
            <div className="h-[400px] flex flex-col items-center justify-center text-center p-6">
              <div className="w-12 h-12 bg-muted rounded-full flex items-center justify-center mb-4">
                <Search className="w-5 h-5 text-muted-foreground" />
              </div>
              <h3 className="font-serif text-lg font-bold text-primary mb-1">Nenhum resultado</h3>
              <p className="text-muted-foreground font-sans text-sm">
                Não encontramos contatos com os filtros atuais.
              </p>
            </div>
          ) : (
            <div className="flex flex-col p-4 space-y-2">
              {filteredContacts.map((contact) => {
                const st = stageByKey.get(contact.stage)
                const stLabel = st?.label || contact.stage
                const stBadge = stageStyle(st?.color || 'slate').badge

                return (
                  <div
                    key={contact.id}
                    className={cn(
                      'bg-white border border-border/60 rounded-xl px-4 py-3 hover:border-primary/40 hover:shadow-sm transition-all group cursor-pointer flex flex-col sm:flex-row sm:items-center gap-4',
                      recentlyChangedIds.has(contact.id) && 'ring-2 ring-primary/40 bg-primary/5',
                      contact.care_status &&
                        contact.care_status !== 'em_dia' &&
                        !recentlyChangedIds.has(contact.id) &&
                        'ring-2 ring-amber-400/30 bg-amber-50/20',
                    )}
                    onClick={() => openContact(contact.id)}
                  >
                    <div
                      className="shrink-0 flex items-center pr-1"
                      onClick={(e) => toggleSelectBatch(contact.id, e)}
                    >
                      <Checkbox
                        checked={selectedBatchIds.has(contact.id)}
                        className="h-4 w-4 rounded data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground border-muted-foreground/40 bg-white"
                      />
                    </div>

                    <div className="flex items-center gap-4 flex-1 min-w-0">
                      <div className="shrink-0">
                        <Avatar className="h-11 w-11 ring-2 ring-background">
                          <AvatarImage src={contact.avatar_url} />
                          <AvatarFallback className="bg-primary/10 text-primary font-serif font-bold">
                            {getContactTitle(contact).charAt(0).toUpperCase()}
                          </AvatarFallback>
                        </Avatar>
                      </div>

                      <div className="flex-1 min-w-0 flex flex-col justify-center">
                        <div className="flex items-center gap-2">
                          <h4 className="font-serif font-bold text-primary text-base truncate">
                            {getContactTitle(contact)}
                          </h4>
                          {contact.role === 'paciente' && (
                            <Badge
                              variant="secondary"
                              className="text-[10px] bg-emerald-50 text-emerald-700 border-0 shrink-0"
                            >
                              <UserCheck className="w-2.5 h-2.5 mr-0.5" />
                              Paciente
                            </Badge>
                          )}
                          {contact.role === 'nao_paciente' && (
                            <Badge
                              variant="secondary"
                              className="text-[10px] bg-slate-100 text-slate-600 border-0 shrink-0"
                            >
                              Não paciente
                            </Badge>
                          )}
                          {contact.care_status && contact.care_status !== 'em_dia' && (
                            <Badge
                              variant="secondary"
                              className="text-[10px] bg-amber-100 text-amber-700 border-0 shrink-0"
                            >
                              <AlertTriangle className="w-2.5 h-2.5 mr-0.5" />
                              {contact.care_status === 'precisa_retorno'
                                ? 'Precisa retorno'
                                : 'Sem contato'}
                            </Badge>
                          )}
                          {Array.isArray(contact.category_ids) &&
                            contact.category_ids.length > 0 && (
                              <div className="flex items-center gap-1 shrink-0">
                                {contact.category_ids.slice(0, 3).map((id) => {
                                  const cat = categories.find((c) => c.id === id)
                                  if (!cat) return null
                                  return (
                                    <Badge
                                      key={cat.id}
                                      variant="secondary"
                                      className={cn(
                                        'text-[10px] px-1.5 py-0 border-0 text-white font-medium leading-tight h-4',
                                        cat.color ? CATEGORY_COLOR_MAP[cat.color] : undefined,
                                      )}
                                    >
                                      {cat.name}
                                    </Badge>
                                  )
                                })}
                                {contact.category_ids.length > 3 && (
                                  <span className="text-[10px] text-muted-foreground font-medium">
                                    +{contact.category_ids.length - 3}
                                  </span>
                                )}
                              </div>
                            )}
                        </div>
                        <div className="flex items-center gap-1.5 text-sm text-muted-foreground mt-0.5">
                          <span className="font-mono text-xs">{formatPhoneBR(contact.phone)}</span>
                          {contact.email && (
                            <>
                              <span className="text-muted-foreground/40">·</span>
                              <span className="truncate">{contact.email}</span>
                            </>
                          )}
                        </div>
                        {contact.ai_suggested_action && (
                          <div className="flex items-center gap-1 text-xs text-primary mt-1">
                            <Sparkles className="w-3 h-3 shrink-0" />
                            <span className="truncate">{contact.ai_suggested_action}</span>
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between sm:justify-end gap-4 w-full sm:w-auto mt-2 sm:mt-0">
                      <div className="flex flex-col sm:items-end gap-1.5 shrink-0">
                        <Badge
                          variant="secondary"
                          className={cn('text-xs font-medium border-0 w-fit sm:ml-auto', stBadge)}
                        >
                          {stLabel}
                        </Badge>
                        {contact.stage === 'nao_respondido' && (
                          <Badge
                            variant="secondary"
                            className="text-[10px] bg-amber-100 text-amber-700 border-0 w-fit sm:ml-auto"
                          >
                            <AlertTriangle className="w-2.5 h-2.5 mr-0.5" />
                            Precisa de atenção
                          </Badge>
                        )}
                        <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                          {contact.expand?.assigned_to && (
                            <div
                              className="flex items-center gap-1.5 bg-black/5 rounded-full pl-1 pr-2 py-0.5"
                              title={`Responsável: ${contact.expand.assigned_to.name || contact.expand.assigned_to.email}`}
                            >
                              <Avatar className="w-4 h-4">
                                <AvatarImage
                                  src={
                                    contact.expand?.assigned_to?.avatar
                                      ? pb.files.getUrl(
                                          contact.expand.assigned_to,
                                          contact.expand.assigned_to.avatar,
                                          { thumb: '100x100' },
                                        )
                                      : undefined
                                  }
                                />
                                <AvatarFallback className="text-[8px] bg-primary/10 text-primary">
                                  {(
                                    contact.expand?.assigned_to?.name?.charAt(0) ||
                                    contact.expand?.assigned_to?.email?.charAt(0) ||
                                    'U'
                                  ).toUpperCase()}
                                </AvatarFallback>
                              </Avatar>
                              <span className="hidden sm:inline font-medium">
                                {contact.expand?.assigned_to?.name
                                  ? contact.expand.assigned_to.name.split(' ')[0]
                                  : contact.expand?.assigned_to?.email
                                    ? contact.expand.assigned_to.email.split('@')[0]
                                    : 'Usuário'}
                              </span>
                            </div>
                          )}
                          <div
                            className="flex items-center gap-1"
                            title={
                              parseToDate(contact.updated)
                                ? parseToDate(contact.updated)!.toLocaleString('pt-BR')
                                : '—'
                            }
                          >
                            <Clock className="w-3 h-3" />
                            {formatRelativeTime(contact.updated)}
                          </div>
                        </div>
                      </div>

                      <Button
                        variant="ghost"
                        size="icon"
                        className="shrink-0 rounded-full w-8 h-8 text-emerald-600 hover:bg-emerald-50 hover:text-emerald-700"
                        onClick={(e) => {
                          e.stopPropagation()
                          navigate(`/conversas?chat=${contact.jid}`)
                        }}
                        title="Abrir conversa no WhatsApp"
                      >
                        <MessageSquare className="w-4 h-4" />
                      </Button>
                      <div
                        className="shrink-0 sm:opacity-0 group-hover:opacity-100 transition-opacity"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="icon" className="rounded-full w-8 h-8">
                              <MoreVertical className="w-4 h-4 text-muted-foreground" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-48 rounded-xl p-1.5">
                            <DropdownMenuLabel className="text-xs font-semibold text-muted-foreground uppercase tracking-wider px-2 pt-1.5">
                              Ações
                            </DropdownMenuLabel>
                            <DropdownMenuItem
                              onClick={() => navigate(`/conversas?chat=${contact.jid}`)}
                              className="text-sm px-3 py-2 cursor-pointer font-medium"
                            >
                              <MessageSquare className="w-4 h-4 mr-2 text-muted-foreground" />
                              Abrir conversa
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onClick={() => openContact(contact.id)}
                              className="text-sm px-3 py-2 cursor-pointer font-medium"
                            >
                              Editar
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuLabel className="text-xs font-semibold text-muted-foreground uppercase tracking-wider px-2 pt-1.5">
                              Alterar fase
                            </DropdownMenuLabel>
                            {stages.map((s) => (
                              <DropdownMenuItem
                                key={s.id}
                                onClick={() => handleStageChange(contact.id, s.key)}
                                className="text-sm px-3 py-2 cursor-pointer font-medium"
                              >
                                <span
                                  className={cn(
                                    'w-2 h-2 rounded-full mr-2',
                                    stageStyle(s.color || 'slate').dot,
                                  )}
                                />
                                {s.label}
                                {contact.stage === s.key && (
                                  <div className="ml-auto w-2 h-2 rounded-full bg-primary" />
                                )}
                              </DropdownMenuItem>
                            ))}
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              onClick={() => setContactToDelete(contact)}
                              className="text-sm px-3 py-2 cursor-pointer font-medium text-destructive focus:bg-destructive/10 focus:text-destructive"
                            >
                              <Trash2 className="w-4 h-4 mr-2" />
                              Excluir
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </div>
                  </div>
                )
              })}
              {hasMore && !loading && filteredContacts.length > 0 && (
                <div ref={sentinelRef} className="flex justify-center py-4">
                  {loadingMore ? (
                    <Loader2 className="w-5 h-5 animate-spin text-primary" />
                  ) : (
                    <Button variant="ghost" size="sm" onClick={loadMore}>
                      Carregar mais contatos
                    </Button>
                  )}
                </div>
              )}
            </div>
          )}
        </Card>
      )}

      {/* Delete Confirmation */}
      <Dialog open={!!contactToDelete} onOpenChange={(o) => !o && setContactToDelete(null)}>
        <DialogContent className="sm:max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle>Remover do CRM?</DialogTitle>
            <DialogDescription>
              Você está prestes a remover{' '}
              <strong>{contactToDelete && getContactTitle(contactToDelete)}</strong> do CRM. Esta
              ação não apaga a conversa no WhatsApp, mas remove o registro do funil de vendas.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:justify-end mt-4">
            <Button variant="ghost" onClick={() => setContactToDelete(null)} className="rounded-xl">
              Cancelar
            </Button>
            <Button variant="destructive" onClick={handleDelete} className="rounded-xl">
              Remover
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Import Progress / Result Dialog */}
      <Dialog open={importing || !!importResult} onOpenChange={(o) => !o && setImportResult(null)}>
        <DialogContent className="sm:max-w-md rounded-2xl">
          {importing ? (
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Loader2 className="w-5 h-5 animate-spin text-primary" />
                Importando conversas
              </DialogTitle>
              <DialogDescription>
                Analisando até 70 conversas e classificando contatos com IA. Isso pode levar de 1 a
                2 minutos...
              </DialogDescription>
            </DialogHeader>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <Sparkles className="w-5 h-5 text-primary" />
                  Importação concluída!
                </DialogTitle>
                <div className="text-sm text-muted-foreground">
                  {importResult && (
                    <div className="space-y-2 mt-3">
                      <div className="flex justify-between text-sm">
                        <span className="text-muted-foreground">
                          Total de conversas analisadas:
                        </span>
                        <span className="font-semibold text-foreground">{importResult.total}</span>
                      </div>
                      <div className="flex justify-between text-sm">
                        <span className="text-muted-foreground">Novos contatos criados:</span>
                        <span className="font-semibold text-green-600">{importResult.created}</span>
                      </div>
                      <div className="flex justify-between text-sm">
                        <span className="text-muted-foreground">Classificados pela IA:</span>
                        <span className="font-semibold text-blue-600">
                          {importResult.classified}
                        </span>
                      </div>
                      {importResult.skipped > 0 && (
                        <div className="flex justify-between text-sm">
                          <span className="text-muted-foreground">
                            Sem mensagens para analisar:
                          </span>
                          <span className="font-medium text-muted-foreground">
                            {importResult.skipped}
                          </span>
                        </div>
                      )}
                      {importResult.errors > 0 && (
                        <div className="flex justify-between text-sm">
                          <span className="text-muted-foreground">Erros:</span>
                          <span className="font-medium text-destructive">
                            {importResult.errors}
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </DialogHeader>
              <DialogFooter className="mt-4">
                <Button onClick={() => setImportResult(null)} className="rounded-xl">
                  Fechar
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <CrmContactDetail
        contactId={selectedContactId}
        onClose={() => {
          setSearchParams((prev) => {
            prev.delete('contact')
            return prev
          })
        }}
        onUpdate={reload}
        onDelete={reload}
      />
      {accountId && (
        <CategoriesSheet
          open={isCategoriesOpen}
          onOpenChange={setIsCategoriesOpen}
          accountId={accountId}
        />
      )}
      <PipelineEditorSheet
        open={isPipelineEditorOpen}
        onOpenChange={setIsPipelineEditorOpen}
        stages={stages}
      />

      <CrmBatchActionBar
        selectedCount={selectedBatchIds.size}
        stages={stages}
        onClearSelection={() => setSelectedBatchIds(new Set())}
        onAction={handleBatchAction}
        loading={batchLoading}
      />

      <CrmClubBatchModal
        open={isClubBatchOpen}
        onClose={() => setIsClubBatchOpen(false)}
        onSuccess={reload}
      />
    </div>
  )
}
