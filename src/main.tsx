/* Main entry point for the application - renders the root React component */
// Primeira linha: instala o handler de erros de rota ANTES de qualquer import
// de página (imports de App.tsx são hoisted e avaliam os módulos das rotas
// antes de qualquer código — o installRouteErrorHandler() no corpo do App.tsx
// rodava tarde demais; um erro no mount inicial escapava sem handler).
import './lib/route-error-report-boot'
import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import './main.css'

// @skip-protected: Do not remove. Required for React rendering.
createRoot(document.getElementById('root')!).render(<App />)
