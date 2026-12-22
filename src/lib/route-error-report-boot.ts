/*
 * Boot do handler de erros de rota: DEVE ser o primeiro import de main.tsx,
 * ANTES de qualquer import de página. Os imports de App.tsx são hoisted e
 * avaliam todos os módulos das rotas antes de qualquer código rodar — e o
 * installRouteErrorHandler() no corpo do App.tsx só executava depois. Um erro
 * no mount inicial (ou no boot de um módulo de rota) escapava sem handler e
 * sem POST /backend/v1/ops/error-report. Side-effect import puro: nada é
 * exportado e nada é executado aqui além da instalação (idempotente).
 */
import { installRouteErrorHandler } from './route-error-report'

installRouteErrorHandler()
