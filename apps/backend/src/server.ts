import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { createDatabase, seedStarterData, type DbContext } from './db/index.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerConnectionRoutes } from './routes/connections.js';
import { registerProjectRoutes } from './routes/projects.js';
import { registerWorkflowRoutes } from './routes/workflows.js';
import { registerPresetRoutes } from './routes/presets.js';
import { registerExcelRoutes } from './routes/excel.js';
import { registerFileRoutes } from './routes/files.js';
import { registerExecutionRoutes } from './routes/executions.js';
import { registerEventRoutes } from './routes/events.js';
import { registerCodeRoutes } from './routes/code.js';
import { registerSqlRoutes } from './routes/sql.js';
import { registerCustomNodeRoutes } from './routes/customNodes.js';
import { registerWikiRoutes } from './routes/wiki.js';
import { registerHandbookRoutes } from './routes/handbook.js';
import { registerMcpRoutes } from './routes/mcp.js';
import {
  checkRbacPermission,
  isAuthEnabled,
  resolveSessionUser,
} from './services/authService.js';
import { startSchedulerLoop } from './services/schedulerService.js';
import { startWorkflowExecution } from './engine/executor.js';

export async function buildApp(options?: {
  dataDir?: string;
  serveStatic?: boolean;
  enableScheduler?: boolean;
}) {
  const app = Fastify({ logger: false, bodyLimit: 35 * 1024 * 1024 });

  // Gracefully accept empty JSON bodies (e.g., DELETE or bodyless POST with Content-Type: application/json)
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    const raw = typeof body === 'string' ? body.trim() : '';
    if (!raw) {
      done(null, undefined);
      return;
    }
    try {
      done(null, JSON.parse(raw));
    } catch (err) {
      const parseErr = err instanceof Error ? err : new Error('Invalid JSON payload');
      (parseErr as Error & { statusCode?: number }).statusCode = 400;
      done(parseErr, undefined);
    }
  });

  await app.register(cors, { origin: true, credentials: true });
  await app.register(multipart, { limits: { fileSize: 50 * 1024 * 1024 } });

  const dbCtx: DbContext = createDatabase(options?.dataDir);
  await seedStarterData(dbCtx);

  // Attach currentUser and enforce RBAC on /api/* when auth_enabled === true
  app.addHook('onRequest', async (req, reply) => {
    const cleanPath = req.url.split('?')[0];
    if (!cleanPath.startsWith('/api/')) return;

    req.currentUser = await resolveSessionUser(dbCtx, req);

    // Public API endpoints that never require session auth
    if (
      cleanPath === '/api/health' ||
      cleanPath === '/api/auth/status' ||
      cleanPath === '/api/auth/login' ||
      cleanPath === '/api/auth/logout' ||
      cleanPath.startsWith('/api/hooks/')
    ) {
      return;
    }

    const authEnabled = await isAuthEnabled(dbCtx);
    if (!authEnabled) return;

    if (!req.currentUser) {
      return reply.code(401).send({ error: 'Authentication required' });
    }

    const deniedReason = checkRbacPermission(req.currentUser.role, req.method, cleanPath);
    if (deniedReason) {
      return reply.code(403).send({ error: deniedReason });
    }
  });

  app.get('/api/health', async () => ({
    ok: true,
    service: 'api-ops-flow-backend',
    timestamp: new Date().toISOString(),
  }));

  registerAuthRoutes(app, dbCtx);
  registerConnectionRoutes(app, dbCtx);
  registerProjectRoutes(app, dbCtx);
  registerWorkflowRoutes(app, dbCtx);
  registerPresetRoutes(app, dbCtx);
  registerExcelRoutes(app);
  registerFileRoutes(app, dbCtx);
  registerExecutionRoutes(app, dbCtx);
  registerEventRoutes(app);
  registerCodeRoutes(app);
  registerSqlRoutes(app);
  registerCustomNodeRoutes(app, dbCtx);
  registerWikiRoutes(app, dbCtx);
  registerHandbookRoutes(app);
  registerMcpRoutes(app, dbCtx);

  const scheduler = startSchedulerLoop(
    dbCtx,
    async (params) =>
      startWorkflowExecution(dbCtx, {
        workflowId: params.workflowId,
        env: params.env,
        mode: 'full',
        confirmProd: params.env === 'PROD',
        triggeredBy: params.triggeredBy,
        triggerType: params.triggerType,
      }),
    { autoStart: options?.enableScheduler !== false }
  );

  // In production / Docker, serve the built React SPA from ../frontend/dist
  if (options?.serveStatic !== false) {
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const candidates = [
      process.env.FRONTEND_DIST_DIR,
      path.resolve(__dirname, '../../frontend/dist'),
      path.resolve(process.cwd(), 'apps/frontend/dist'),
    ].filter(Boolean) as string[];

    const distDir = candidates.find((dir) => fs.existsSync(path.join(dir, 'index.html')));
    if (distDir) {
      await app.register(fastifyStatic, {
        root: distDir,
        prefix: '/',
      });
      app.setNotFoundHandler((req, reply) => {
        if (req.url.startsWith('/api/')) {
          return reply.code(404).send({ error: 'API route not found' });
        }
        return reply.sendFile('index.html');
      });
    }
  }

  app.addHook('onClose', async () => {
    scheduler.stop();
    dbCtx.sqlite.close();
  });

  return { app, dbCtx, scheduler };
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  const port = Number(process.env.PORT ?? 4000);
  const host = process.env.HOST ?? '0.0.0.0';
  const { app } = await buildApp();
  await app.listen({ port, host });
  console.log(`[API Ops Flow] Server listening on http://${host}:${port}`);
}
