import { BrowserRouter, Routes, Route } from 'react-router-dom'
import { Toaster } from '@/components/ui/toaster'
import { Toaster as Sonner } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AppProvider } from '@/stores/useAppStore'
import { AuthProvider, useAuth } from '@/hooks/use-auth'
import { usePushNotifications } from '@/hooks/use-push-notifications'
import { PushPermissionBanner } from '@/components/PushPermissionBanner'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { PageErrorBoundary } from '@/components/chat/PageFallback'
import { installRouteErrorHandler } from '@/lib/route-error-report'
import { Navigate, Outlet } from 'react-router-dom'

// Chunk da rota falhou ao carregar (deploy novo com bundle antigo em cache):
// reporta ao servidor e recarrega UMA vez em vez de cair sem rastro.
installRouteErrorHandler()

import Layout from './components/Layout'
import Index from './pages/Index'
import Home from './pages/Home'
import Conversas from './pages/Conversas'
import CRM from './pages/CRM'
import Agentes from './pages/Agentes'
import Chat from './pages/Chat'
import Tarefas from './pages/Tarefas'
import Equipe from './pages/Equipe'
import Integracoes from './pages/Integracoes'
import Agenda from './pages/Agenda'
import FilaDoDia from './pages/FilaDoDia'
import Revenda from './pages/Revenda'
import Recepcao from './pages/Recepcao'
import Repertorio from './pages/Repertorio'
import Memoria from './pages/Memoria'
import { Financeiro } from './pages/Financeiro'
import { PainelExecutivo } from './pages/PainelExecutivo'
import NotFound from './pages/NotFound'

const ProtectedRoute = () => {
  const { user, loading } = useAuth()
  if (loading) return null
  if (!user) return <Navigate to="/" replace />
  return <Outlet />
}

function AppRoutes() {
  const { isAuthenticated } = useAuth()
  const { showBanner, requestPermission, dismissBanner } = usePushNotifications(isAuthenticated)

  return (
    <>
      <Routes>
        <Route
          path="/"
          element={
            <ErrorBoundary>
              <Index />
            </ErrorBoundary>
          }
        />
        <Route element={<ProtectedRoute />}>
          <Route element={<Layout />}>
            <Route
              path="/home"
              element={
                <PageErrorBoundary tela="/home">
                  <ErrorBoundary>
                    <Home />
                  </ErrorBoundary>
                </PageErrorBoundary>
              }
            />
            <Route
              path="/conversas"
              element={
                <PageErrorBoundary tela="/conversas">
                  <ErrorBoundary>
                    <Conversas />
                  </ErrorBoundary>
                </PageErrorBoundary>
              }
            />
            <Route
              path="/crm"
              element={
                <ErrorBoundary>
                  <CRM />
                </ErrorBoundary>
              }
            />
            <Route
              path="/agenda"
              element={
                <ErrorBoundary>
                  <Agenda />
                </ErrorBoundary>
              }
            />
            <Route
              path="/painel"
              element={
                <ErrorBoundary>
                  <PainelExecutivo />
                </ErrorBoundary>
              }
            />
            <Route
              path="/financeiro"
              element={
                <ErrorBoundary>
                  <Financeiro />
                </ErrorBoundary>
              }
            />
            <Route
              path="/fila"
              element={
                <PageErrorBoundary tela="/fila">
                  <ErrorBoundary>
                    <FilaDoDia />
                  </ErrorBoundary>
                </PageErrorBoundary>
              }
            />
            <Route
              path="/fila-do-dia"
              element={
                <PageErrorBoundary tela="/fila">
                  <ErrorBoundary>
                    <FilaDoDia />
                  </ErrorBoundary>
                </PageErrorBoundary>
              }
            />
            <Route
              path="/revenda"
              element={
                <ErrorBoundary>
                  <Revenda />
                </ErrorBoundary>
              }
            />
            <Route
              path="/recepcao"
              element={
                <ErrorBoundary>
                  <Recepcao />
                </ErrorBoundary>
              }
            />
            <Route
              path="/memoria"
              element={
                <ErrorBoundary>
                  <PageErrorBoundary tela="/memoria">
                    <Memoria />
                  </PageErrorBoundary>
                </ErrorBoundary>
              }
            />
            <Route
              path="/repertorio"
              element={
                <ErrorBoundary>
                  <Repertorio />
                </ErrorBoundary>
              }
            />
            <Route
              path="/agentes"
              element={
                <ErrorBoundary>
                  <Agentes />
                </ErrorBoundary>
              }
            />
            <Route
              path="/chat"
              element={
                <ErrorBoundary>
                  <Chat />
                </ErrorBoundary>
              }
            />
            <Route
              path="/tarefas"
              element={
                <ErrorBoundary>
                  <Tarefas />
                </ErrorBoundary>
              }
            />
            <Route
              path="/equipe"
              element={
                <ErrorBoundary>
                  <Equipe />
                </ErrorBoundary>
              }
            />
            <Route
              path="/integracoes"
              element={
                <ErrorBoundary>
                  <Integracoes />
                </ErrorBoundary>
              }
            />{' '}
          </Route>
        </Route>
        <Route path="*" element={<NotFound />} />
      </Routes>
      {isAuthenticated && (
        <PushPermissionBanner
          show={showBanner}
          onAccept={requestPermission}
          onDismiss={dismissBanner}
        />
      )}
    </>
  )
}

const App = () => (
  <ErrorBoundary>
    <AuthProvider>
      <AppProvider>
        <BrowserRouter>
          <TooltipProvider>
            <Toaster />
            <Sonner />
            <AppRoutes />
          </TooltipProvider>
        </BrowserRouter>
      </AppProvider>
    </AuthProvider>
  </ErrorBoundary>
)

export default App
