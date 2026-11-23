import type { FastifyInstance } from 'fastify';
import { desc, eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import {
  EnvTypeSchema,
  ReviewStatusSchema,
  WorkflowExportBundleSchema,
  WorkflowGraphSchema,
  type ConnectionRef,
  type CustomNodeDefinition,
  type EnvType,
  type ReviewStatus,
  type Workflow,
  type WorkflowExportBundle,
  type WorkflowGraph,
} from '@api-ops/shared';
import type { DbContext } from '../db/index.js';
import { workflows } from '../db/schema.js';
import { listConnections } from '../services/connectionService.js';
import {
  createCustomNode,
  getCustomNodeById,
  listCustomNodes,
} from '../services/customNodeService.js';

const CreateWorkflowSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional().default(''),
  defaultEnv: EnvTypeSchema.optional().default('DEV'),
  isLocked: z.boolean().optional().default(false),
  reviewStatus: ReviewStatusSchema.optional().default('approved'),
  reviewNote: z.string().optional().default(''),
  graph: WorkflowGraphSchema.optional().default({ nodes: [], edges: [] }),
});

const UpdateWorkflowSchema = z.object({
  name: z.string().min(1).optional(),
  description: z.string().optional(),
  defaultEnv: EnvTypeSchema.optional(),
  isLocked: z.boolean().optional(),
  reviewStatus: ReviewStatusSchema.optional(),
  reviewNote: z.string().optional(),
  graph: WorkflowGraphSchema.optional(),
});

const ImportWorkflowRequestSchema = z.object({
  bundle: WorkflowExportBundleSchema,
  nameOverride: z.string().optional(),
  connectionMap: z.record(z.string()).optional().default({}),
  importCustomNodesAsApproved: z.boolean().optional().default(false),
});

function rowToWorkflow(row: typeof workflows.$inferSelect): Workflow {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    graph: JSON.parse(row.graphJson),
    isLocked: Boolean(row.isLocked),
    defaultEnv: row.defaultEnv as EnvType,
    reviewStatus: (row.reviewStatus || 'approved') as ReviewStatus,
    reviewNote: row.reviewNote || '',
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function registerWorkflowRoutes(app: FastifyInstance, ctx: DbContext) {
  app.get('/api/workflows', async () => {
    const rows = await ctx.db
      .select()
      .from(workflows)
      .orderBy(desc(workflows.updatedAt))
      .all();
    return { items: rows.map(rowToWorkflow) };
  });

  app.get('/api/workflows/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = await ctx.db.select().from(workflows).where(eq(workflows.id, id)).get();
    if (!row) return reply.code(404).send({ error: 'Workflow not found' });
    return { item: rowToWorkflow(row) };
  });

  app.post('/api/workflows', async (req, reply) => {
    const parsed = CreateWorkflowSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    const now = new Date().toISOString();
    const id = `wf_${nanoid(10)}`;
    await ctx.db
      .insert(workflows)
      .values({
        id,
        name: parsed.data.name,
        description: parsed.data.description,
        graphJson: JSON.stringify(parsed.data.graph),
        isLocked: parsed.data.isLocked,
        defaultEnv: parsed.data.defaultEnv,
        reviewStatus: parsed.data.reviewStatus,
        reviewNote: parsed.data.reviewNote,
        createdBy: 'human',
        createdAt: now,
        updatedAt: now,
      })
      .run();

    const created = await ctx.db.select().from(workflows).where(eq(workflows.id, id)).get();
    return reply.code(201).send({ item: rowToWorkflow(created!) });
  });

  app.put('/api/workflows/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = await ctx.db.select().from(workflows).where(eq(workflows.id, id)).get();
    if (!existing) return reply.code(404).send({ error: 'Workflow not found' });

    const parsed = UpdateWorkflowSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }

    const now = new Date().toISOString();
    await ctx.db
      .update(workflows)
      .set({
        name: parsed.data.name ?? existing.name,
        description: parsed.data.description ?? existing.description,
        defaultEnv: parsed.data.defaultEnv ?? existing.defaultEnv,
        isLocked: parsed.data.isLocked !== undefined ? parsed.data.isLocked : existing.isLocked,
        reviewStatus: parsed.data.reviewStatus ?? existing.reviewStatus,
        reviewNote: parsed.data.reviewNote !== undefined ? parsed.data.reviewNote : existing.reviewNote,
        graphJson: parsed.data.graph ? JSON.stringify(parsed.data.graph) : existing.graphJson,
        updatedAt: now,
      })
      .where(eq(workflows.id, id))
      .run();

    const updated = await ctx.db.select().from(workflows).where(eq(workflows.id, id)).get();
    return { item: rowToWorkflow(updated!) };
  });

  app.post('/api/workflows/:id/review', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = await ctx.db.select().from(workflows).where(eq(workflows.id, id)).get();
    if (!existing) return reply.code(404).send({ error: 'Workflow not found' });

    const parsed = z
      .object({
        status: ReviewStatusSchema,
        reviewNote: z.string().optional().default(''),
      })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    await ctx.db
      .update(workflows)
      .set({
        reviewStatus: parsed.data.status,
        reviewNote: parsed.data.reviewNote,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(workflows.id, id))
      .run();

    const updated = await ctx.db.select().from(workflows).where(eq(workflows.id, id)).get();
    return { item: rowToWorkflow(updated!) };
  });

  // Portable JSON Export (secret-safe + optional strip Excel PII rows + bundled Custom Nodes)
  app.get('/api/workflows/:id/export', async (req, reply) => {
    const { id } = req.params as { id: string };
    const q = req.query as { stripRows?: string };
    const stripRows = q.stripRows === 'true' || q.stripRows === '1';

    const row = await ctx.db.select().from(workflows).where(eq(workflows.id, id)).get();
    if (!row) return reply.code(404).send({ error: 'Workflow not found' });

    const graph: WorkflowGraph = JSON.parse(row.graphJson);
    const referencedConnIds = new Set<string>();
    const referencedCustomNodeIds = new Set<string>();

    const sanitizedGraph: WorkflowGraph = {
      nodes: graph.nodes.map((n) => {
        const cfg = structuredClone(n.data.config);
        if (n.type === 'http_request' && typeof cfg.connectionId === 'string' && cfg.connectionId) {
          referencedConnIds.add(cfg.connectionId);
        }
        if (n.type === 'field_mapper') {
          const src = cfg.schemaSource as { connectionId?: string } | undefined;
          if (src?.connectionId) referencedConnIds.add(src.connectionId);
        }
        if (n.type === 'custom_node' && typeof cfg.customNodeId === 'string' && cfg.customNodeId) {
          referencedCustomNodeIds.add(cfg.customNodeId);
        }
        if (stripRows && n.type === 'excel_input') {
          cfg.rows = [];
        }
        return {
          ...n,
          data: { ...n.data, config: cfg },
        };
      }),
      edges: graph.edges,
    };

    const allConns = await listConnections(ctx, true);
    const connectionRefs: ConnectionRef[] = allConns
      .filter((c) => referencedConnIds.has(c.id))
      .map((c) => ({
        id: c.id,
        name: c.name,
        description: c.description,
        // Export ONLY header key names — NEVER secret values!
        headerKeys: Array.from(
          new Set([
            ...c.envs.DEV.headers.map((h) => h.key),
            ...c.envs.UAT.headers.map((h) => h.key),
            ...c.envs.PROD.headers.map((h) => h.key),
          ])
        ).filter(Boolean),
      }));

    const bundledCustomNodes: CustomNodeDefinition[] = [];
    for (const cnId of referencedCustomNodeIds) {
      const def = await getCustomNodeById(ctx, cnId);
      if (def) bundledCustomNodes.push(def);
    }

    const bundle: WorkflowExportBundle = {
      schemaVersion: '1.0',
      exportedAt: new Date().toISOString(),
      strippedExcelRows: stripRows,
      workflow: {
        name: row.name,
        description: row.description,
        defaultEnv: row.defaultEnv as EnvType,
        graph: sanitizedGraph,
      },
      customNodes: bundledCustomNodes,
      connectionRefs,
    };

    return bundle;
  });

  // Portable JSON Import (auto-remaps Connections by name or explicit map + imports bundled Custom Nodes)
  app.post('/api/workflows/import', async (req, reply) => {
    const parsed = ImportWorkflowRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }

    const { bundle, nameOverride, connectionMap, importCustomNodesAsApproved } = parsed.data;
    const localConns = await listConnections(ctx, true);

    // Build effective oldConnId -> localConnId mapping
    const effectiveConnMap = new Map<string, string>();
    for (const ref of bundle.connectionRefs) {
      if (connectionMap[ref.id]) {
        effectiveConnMap.set(ref.id, connectionMap[ref.id]);
      } else {
        const byId = localConns.find((c) => c.id === ref.id);
        const byName = localConns.find(
          (c) => c.name.trim().toLowerCase() === ref.name.trim().toLowerCase()
        );
        const match = byId ?? byName;
        if (match) effectiveConnMap.set(ref.id, match.id);
      }
    }

    // Import bundled Custom Nodes if missing on this machine
    const existingCustomNodes = await listCustomNodes(ctx);
    const customNodeIdMap = new Map<string, string>();
    const importedCustomNodes: CustomNodeDefinition[] = [];

    for (const cn of bundle.customNodes) {
      const existing = existingCustomNodes.find((e) => e.id === cn.id);
      if (existing) {
        customNodeIdMap.set(cn.id, existing.id);
      } else {
        const createdCn = await createCustomNode(ctx, {
          id: cn.id,
          name: cn.name,
          description: cn.description,
          category: cn.category,
          color: cn.color,
          language: cn.language,
          mode: cn.mode,
          timeoutMs: cn.timeoutMs,
          paramsSchema: cn.paramsSchema,
          code: cn.code,
          sampleInput: cn.sampleInput,
          reviewStatus: importCustomNodesAsApproved ? 'approved' : 'pending_review',
          createdBy: 'imported',
          reviewNote: importCustomNodesAsApproved
            ? 'Imported & approved'
            : 'Imported from workflow JSON — please review code before PROD use',
        });
        customNodeIdMap.set(cn.id, createdCn.id);
        importedCustomNodes.push(createdCn);
      }
    }

    // Remap connectionIds and customNodeIds inside graph
    const remappedGraph: WorkflowGraph = {
      nodes: bundle.workflow.graph.nodes.map((n) => {
        const cfg = structuredClone(n.data.config);
        if (n.type === 'http_request' && typeof cfg.connectionId === 'string') {
          const mapped = effectiveConnMap.get(cfg.connectionId);
          if (mapped) cfg.connectionId = mapped;
        }
        if (n.type === 'field_mapper' && cfg.schemaSource && typeof cfg.schemaSource === 'object') {
          const src = cfg.schemaSource as { connectionId?: string };
          if (src.connectionId && effectiveConnMap.has(src.connectionId)) {
            src.connectionId = effectiveConnMap.get(src.connectionId);
          }
        }
        if (n.type === 'custom_node' && typeof cfg.customNodeId === 'string') {
          const mapped = customNodeIdMap.get(cfg.customNodeId);
          if (mapped) cfg.customNodeId = mapped;
        }
        return { ...n, data: { ...n.data, config: cfg } };
      }),
      edges: bundle.workflow.graph.edges,
    };

    const now = new Date().toISOString();
    const id = `wf_${nanoid(10)}`;
    const hasPendingCustomNodes = importedCustomNodes.some((c) => c.reviewStatus !== 'approved');

    await ctx.db
      .insert(workflows)
      .values({
        id,
        name: (nameOverride?.trim() || bundle.workflow.name).slice(0, 120),
        description: bundle.workflow.description,
        graphJson: JSON.stringify(remappedGraph),
        isLocked: false,
        defaultEnv: bundle.workflow.defaultEnv ?? 'DEV',
        reviewStatus: hasPendingCustomNodes ? 'pending_review' : 'approved',
        reviewNote: hasPendingCustomNodes
          ? 'Imported with bundled custom nodes awaiting review'
          : '',
        createdBy: 'imported',
        createdAt: now,
        updatedAt: now,
      })
      .run();

    const created = await ctx.db.select().from(workflows).where(eq(workflows.id, id)).get();
    return reply.code(201).send({
      item: rowToWorkflow(created!),
      importedCustomNodesCount: importedCustomNodes.length,
      remappedConnectionsCount: effectiveConnMap.size,
    });
  });

  app.post('/api/workflows/:id/duplicate', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = await ctx.db.select().from(workflows).where(eq(workflows.id, id)).get();
    if (!existing) return reply.code(404).send({ error: 'Workflow not found' });

    const now = new Date().toISOString();
    const newId = `wf_${nanoid(10)}`;
    await ctx.db
      .insert(workflows)
      .values({
        id: newId,
        name: `${existing.name} (Copy)`,
        description: existing.description,
        graphJson: existing.graphJson,
        isLocked: false,
        defaultEnv: existing.defaultEnv,
        reviewStatus: existing.reviewStatus,
        reviewNote: existing.reviewNote,
        createdBy: existing.createdBy,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    const created = await ctx.db.select().from(workflows).where(eq(workflows.id, newId)).get();
    return reply.code(201).send({ item: rowToWorkflow(created!) });
  });

  app.delete('/api/workflows/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = await ctx.db.select().from(workflows).where(eq(workflows.id, id)).get();
    if (!existing) return reply.code(404).send({ error: 'Workflow not found' });
    await ctx.db.delete(workflows).where(eq(workflows.id, id)).run();
    return { ok: true };
  });
}
