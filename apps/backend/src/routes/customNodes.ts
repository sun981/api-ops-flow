import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  CodeExecutionModeSchema,
  CodeLanguageSchema,
  ComponentPortSchema,
  CustomNodeKindSchema,
  CustomNodeParamSchema,
  EnvTypeSchema,
  ReviewStatusSchema,
  WorkflowGraphSchema,
  type ReviewStatus,
} from '@api-ops/shared';
import type { DbContext } from '../db/index.js';
import {
  createCustomNode,
  deleteCustomNode,
  getCustomNodeById,
  listCustomNodes,
  reviewCustomNode,
  testCustomNode,
  updateCustomNode,
} from '../services/customNodeService.js';
import { testCompositeCustomNode } from '../engine/executor.js';

const SaveCustomNodeBodySchema = z.object({
  name: z.string().min(1),
  description: z.string().optional().default(''),
  kind: CustomNodeKindSchema.optional().default('code'),
  category: z.enum(['Input', 'Transform', 'Control', 'Action', 'Output']).optional().default('Transform'),
  color: z.string().optional().default('fuchsia'),
  language: CodeLanguageSchema.optional().default('javascript'),
  mode: CodeExecutionModeSchema.optional().default('all_items'),
  timeoutMs: z.number().int().min(500).max(60000).optional().default(15000),
  paramsSchema: z.array(CustomNodeParamSchema).optional().default([]),
  code: z.string().optional().default(''),
  inputPorts: z.array(ComponentPortSchema).optional(),
  outputPorts: z.array(ComponentPortSchema).optional(),
  subGraph: WorkflowGraphSchema.optional(),
  sampleInput: z.array(z.unknown()).optional().default([]),
  reviewStatus: ReviewStatusSchema.optional(),
  reviewNote: z.string().optional(),
});

const ReviewBodySchema = z.object({
  status: ReviewStatusSchema,
  reviewNote: z.string().optional().default(''),
});

const TestCustomNodeBodySchema = z.object({
  sampleInput: z.array(z.unknown()).optional(),
  params: z.record(z.unknown()).optional(),
  nodes: z.record(z.unknown()).optional(),
  env: EnvTypeSchema.optional().default('DEV'),
  dryRun: z.boolean().optional().default(false),
});

export function registerCustomNodeRoutes(app: FastifyInstance, ctx: DbContext) {
  app.get('/api/custom-nodes', async (req) => {
    const q = req.query as { status?: ReviewStatus };
    const items = await listCustomNodes(ctx, q.status);
    return { items };
  });

  app.get('/api/custom-nodes/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const item = await getCustomNodeById(ctx, id);
    if (!item) return reply.code(404).send({ error: 'Custom node not found' });
    return { item };
  });

  app.post('/api/custom-nodes', async (req, reply) => {
    const parsed = SaveCustomNodeBodySchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    if (parsed.data.kind === 'code' && !parsed.data.code.trim()) {
      return reply.code(400).send({ error: 'Code is required for code custom nodes' });
    }
    const item = await createCustomNode(ctx, {
      ...parsed.data,
      reviewStatus: parsed.data.reviewStatus ?? 'approved',
      createdBy: 'human',
    });
    return reply.code(201).send({ item });
  });

  app.put('/api/custom-nodes/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = SaveCustomNodeBodySchema.partial().safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const item = await updateCustomNode(ctx, id, parsed.data);
    if (!item) return reply.code(404).send({ error: 'Custom node not found' });
    return { item };
  });

  app.post('/api/custom-nodes/:id/review', async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = ReviewBodySchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const item = await reviewCustomNode(ctx, id, parsed.data.status, parsed.data.reviewNote);
    if (!item) return reply.code(404).send({ error: 'Custom node not found' });
    return { item };
  });

  app.post('/api/custom-nodes/:id/test', async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = TestCustomNodeBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    try {
      const def = await getCustomNodeById(ctx, id);
      if (!def) return reply.code(404).send({ error: 'Custom node not found' });

      if (def.kind === 'composite') {
        if (parsed.data.env === 'PROD' && !parsed.data.dryRun) {
          return reply.code(400).send({
            error: 'Standalone Component testing is restricted to DEV / UAT (or enable Dry-Run)',
          });
        }
        const res = await testCompositeCustomNode(ctx, def, {
          sampleInput: parsed.data.sampleInput,
          params: parsed.data.params,
          env: parsed.data.env,
          dryRun: parsed.data.dryRun,
        });
        const updated = await getCustomNodeById(ctx, id);
        return { ...res, customNode: updated };
      }

      const res = await testCustomNode(ctx, id, parsed.data);
      const updated = await getCustomNodeById(ctx, id);
      return { ...res, customNode: updated };
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.delete('/api/custom-nodes/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const ok = await deleteCustomNode(ctx, id);
    if (!ok) return reply.code(404).send({ error: 'Custom node not found' });
    return { ok: true };
  });
}
