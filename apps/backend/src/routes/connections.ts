import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { EnvTypeSchema, HeaderEntrySchema } from '@api-ops/shared';
import type { DbContext } from '../db/index.js';
import {
  deleteConnection,
  fetchSchemaSampleViaGet,
  getConnectionById,
  listConnections,
  saveConnection,
} from '../services/connectionService.js';

const SaveConnectionBodySchema = z.object({
  id: z.string().optional(),
  name: z.string().min(1),
  description: z.string().optional().default(''),
  envs: z.object({
    DEV: z.object({ baseUrl: z.string().default(''), headers: z.array(HeaderEntrySchema).default([]) }),
    UAT: z.object({ baseUrl: z.string().default(''), headers: z.array(HeaderEntrySchema).default([]) }),
    PROD: z.object({ baseUrl: z.string().default(''), headers: z.array(HeaderEntrySchema).default([]) }),
  }),
});

const FetchSampleBodySchema = z.object({
  connectionId: z.string().optional(),
  env: EnvTypeSchema.default('DEV'),
  path: z.string().min(1),
  dataPath: z.string().optional(),
});

export function registerConnectionRoutes(app: FastifyInstance, ctx: DbContext) {
  app.get('/api/connections', async () => {
    const items = await listConnections(ctx, false);
    return { items };
  });

  app.get('/api/connections/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const item = await getConnectionById(ctx, id, false);
    if (!item) return reply.code(404).send({ error: 'Connection not found' });
    return { item };
  });

  app.post('/api/connections', async (req, reply) => {
    const parsed = SaveConnectionBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    const saved = await saveConnection(ctx, parsed.data);
    return reply.code(201).send({ item: saved });
  });

  app.put('/api/connections/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = SaveConnectionBodySchema.safeParse({ ...(req.body as object), id });
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    const saved = await saveConnection(ctx, parsed.data);
    return { item: saved };
  });

  app.delete('/api/connections/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const ok = await deleteConnection(ctx, id);
    if (!ok) return reply.code(404).send({ error: 'Connection not found' });
    return { ok: true };
  });

  // Schema Discovery via GET (proxied via backend to avoid CORS & inject encrypted headers)
  app.post('/api/schema/fetch-sample', async (req, reply) => {
    const parsed = FetchSampleBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    try {
      const result = await fetchSchemaSampleViaGet(ctx, parsed.data);
      return result;
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}
