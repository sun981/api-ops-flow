import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { createDatabase, seedStarterData, type DbContext } from './db/index.js';
import { registerConnectionRoutes } from './routes/connections.js';
import { registerWorkflowRoutes } from './routes/workflows.js';
import { registerPresetRoutes } from './routes/presets.js';
import { registerExcelRoutes } from './routes/excel.js';
import { registerExecutionRoutes } from './routes/executions.js';
import { registerCodeRoutes } from './routes/code.js';
import { registerCustomNodeRoutes } from './routes/customNodes.js';
import { registerMcpRoutes } from './routes/mcp.js';

export async function buildApp(options?: { dataDir?: string; serveStatic?: boolean }) {
  const app = Fastify({ logger: false, bodyLimit: 25 * 1024 * 1024 });

  await app.register(cors, { origin: true, credentials: true });
  await app.register(multipart, { limits: { fileSize: 20 * 1024 * 1024 } });

  const dbCtx: DbContext = createDatabase(options?.dataDir);
  await seedStarterData(dbCtx);

  app.get('/api/health', async () => ({
    ok: true,
    service: 'api-ops-flow-backend',
    timestamp: new Date().toISOString(),
  }));

  registerConnectionRoutes(app, dbCtx);
  registerWorkflowRoutes(app, dbCtx);
  registerPresetRoutes(app, dbCtx);
  registerExcelRoutes(app);
  registerExecutionRoutes(app, dbCtx);
  registerCodeRoutes(app);
  registerCustomNodeRoutes(app, dbCtx);
  registerMcpRoutes(app, dbCtx);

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
    dbCtx.sqlite.close();
  });

  return { app, dbCtx };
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
