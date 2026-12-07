import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq, getTableColumns, sql } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import {
  EnvTypeSchema,
  NotifyOnSchema,
  ReviewStatusSchema,
  WorkflowExportBundleSchema,
  WorkflowGraphSchema,
  type ConnectionRef,
  type CustomNodeDefinition,
  type EnvType,
  type NotifyOn,
  type ReviewStatus,
  type Workflow,
  type WorkflowListItem,
  type WorkflowExportBundle,
  type WorkflowGraph,
} from '@api-ops/shared';
import type { DbContext } from '../db/index.js';
import { projects, workflows } from '../db/schema.js';
import { decryptText, encryptText } from '../security/crypto.js';
import { listConnections } from '../services/connectionService.js';
import {
  createCustomNode,
  getCustomNodeById,
  listCustomNodes,
} from '../services/customNodeService.js';
import {
  createWorkflowVersion,
  diffWorkflowVersions,
  getWorkflowVersionById,
  isLayoutOnlyChange,
  listWorkflowVersions,
  toVersionSummary,
  rollbackWorkflowToVersion,
} from '../services/versionService.js';
import { isValidCronExpression } from '../services/schedulerService.js';
import {
  emitWorkflowEvent,
  emitWorkflowEventById,
  emitWorkflowRowEvent,
  nowIso,
} from '../services/workflowEvents.js';
import { startWorkflowExecution } from '../engine/executor.js';
import {
  buildNodeCommentSummaryMap,
  createWorkflowNodeComment,
  deleteWorkflowNodeComment,
  listWorkflowNodeComments,
  updateWorkflowNodeComment,
} from '../services/nodeCommentService.js';
import {
  computeApprovalFingerprint,
  decideWorkflowChangeDraft,
  getWorkflowChangeDraftById,
  listWorkflowChangeDrafts,
  runDraftTracePreview,
  submitWorkflowChangeDraft,
} from '../services/draftReviewService.js';

const CreateWorkflowSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional().default(''),
  projectId: z.string().nullable().optional().default(null),
  defaultEnv: EnvTypeSchema.optional().default('DEV'),
  isLocked: z.boolean().optional().default(false),
  reviewStatus: ReviewStatusSchema.optional().default('approved'),
  reviewNote: z.string().optional().default(''),
  graph: WorkflowGraphSchema.optional().default({ nodes: [], edges: [] }),
});

const UpdateWorkflowSchema = z.object({
  name: z.string().min(1).optional(),
  description: z.string().optional(),
  projectId: z.string().nullable().optional(),
  defaultEnv: EnvTypeSchema.optional(),
  isLocked: z.boolean().optional(),
  reviewStatus: ReviewStatusSchema.optional(),
  reviewNote: z.string().optional(),
  changeSummary: z.string().optional(),
  graph: WorkflowGraphSchema.optional(),
  /** Optimistic-concurrency guard: reject with 409 when the stored revision differs. */
  expectedRevision: z.number().int().positive().optional(),
  /** Explicit human overwrite of a newer server revision. */
  force: z.boolean().optional(),
});

const AutomationSettingsSchema = z.object({
  scheduleEnabled: z.boolean().optional(),
  scheduleCron: z.string().optional(),
  webhookEnabled: z.boolean().optional(),
  notifyWebhookUrl: z.string().optional(),
  notifyOn: NotifyOnSchema.optional(),
});

const ImportWorkflowRequestSchema = z.object({
  bundle: WorkflowExportBundleSchema,
  nameOverride: z.string().optional(),
  projectId: z.string().nullable().optional().default(null),
  connectionMap: z.record(z.string()).optional().default({}),
  importCustomNodesAsApproved: z.boolean().optional().default(false),
});

type WorkflowMetaRow = Omit<typeof workflows.$inferSelect, 'graphJson'>;

function rowToWorkflowMeta(row: WorkflowMetaRow): Omit<Workflow, 'graph'> {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    projectId: row.projectId ?? null,
    isLocked: Boolean(row.isLocked),
    defaultEnv: row.defaultEnv as EnvType,
    reviewStatus: (row.reviewStatus || 'approved') as ReviewStatus,
    reviewNote: row.reviewNote || '',
    approvedFingerprint: row.approvedFingerprint ?? null,
    approvedBy: row.approvedBy ?? null,
    approvedAt: row.approvedAt ?? null,
    createdBy: row.createdBy,
    revision: row.revision ?? 1,
    scheduleEnabled: Boolean(row.scheduleEnabled),
    scheduleCron: row.scheduleCron || '',
    webhookEnabled: Boolean(row.webhookEnabled),
    notifyWebhookUrl: row.notifyWebhookUrl || '',
    notifyOn: (row.notifyOn || 'never') as NotifyOn,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function rowToWorkflow(row: typeof workflows.$inferSelect): Workflow {
  return { ...rowToWorkflowMeta(row), graph: JSON.parse(row.graphJson) };
}

function rowToWorkflowListItem(
  row: WorkflowMetaRow,
  nodeCount: number,
  edgeCount: number
): WorkflowListItem {
  return { ...rowToWorkflowMeta(row), nodeCount, edgeCount };
}

/** `?graph=none` opt-in; any other value is a 400. */
function parseGraphView(value: unknown): 'full' | 'none' | null {
  if (value === undefined) return 'full';
  if (value === 'none') return 'none';
  return null;
}

async function resolveValidProjectId(
  ctx: DbContext,
  projectId: string | null | undefined
): Promise<{ ok: true; value: string | null } | { ok: false; error: string }> {
  if (!projectId) return { ok: true, value: null };
  const found = await ctx.db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.id, projectId))
    .get();
  if (!found) {
    return { ok: false, error: `Project "${projectId}" not found` };
  }
  return { ok: true, value: found.id };
}

function generateWebhookToken(): string {
  return `whk_${crypto.randomBytes(24).toString('hex')}`;
}

export function registerWorkflowRoutes(app: FastifyInstance, ctx: DbContext) {
  app.get('/api/workflows', async (req, reply) => {
    const q = req.query as { projectId?: string; graph?: string };
    const view = parseGraphView(q.graph);
    if (!view) return reply.code(400).send({ error: 'Invalid graph value. Expected "none".' });
    const matchesProject = (projectId: string | null) => {
      if (!q.projectId || q.projectId === '__all__') return true;
      if (q.projectId === '__unassigned__') return !projectId;
      return projectId === q.projectId;
    };
    if (view === 'none') {
      const { graphJson: _graphJson, ...metaColumns } = getTableColumns(workflows);
      const rows = await ctx.db
        .select({
          ...metaColumns,
          nodeCount: sql<number>`coalesce(json_array_length(${workflows.graphJson}, '$.nodes'), 0)`,
          edgeCount: sql<number>`coalesce(json_array_length(${workflows.graphJson}, '$.edges'), 0)`,
        })
        .from(workflows)
        .orderBy(desc(workflows.updatedAt))
        .all();
      return {
        items: rows
          .filter((r) => matchesProject(r.projectId ?? null))
          .map(({ nodeCount, edgeCount, ...row }) => rowToWorkflowListItem(row, nodeCount, edgeCount)),
      };
    }
    const rows = await ctx.db
      .select()
      .from(workflows)
      .orderBy(desc(workflows.updatedAt))
      .all();
    return { items: rows.filter((r) => matchesProject(r.projectId ?? null)).map(rowToWorkflow) };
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
    const projCheck = await resolveValidProjectId(ctx, parsed.data.projectId);
    if (!projCheck.ok) {
      return reply.code(400).send({ error: projCheck.error });
    }
    const now = new Date().toISOString();
    const id = `wf_${nanoid(10)}`;
    const actor = req.currentUser?.username ?? 'human';
    await ctx.db
      .insert(workflows)
      .values({
        id,
        name: parsed.data.name,
        description: parsed.data.description,
        projectId: projCheck.value,
        graphJson: JSON.stringify(parsed.data.graph),
        isLocked: parsed.data.isLocked,
        defaultEnv: parsed.data.defaultEnv,
        reviewStatus: parsed.data.reviewStatus,
        reviewNote: parsed.data.reviewNote,
        createdBy: actor,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    await createWorkflowVersion(ctx, {
      workflowId: id,
      name: parsed.data.name,
      graph: parsed.data.graph,
      changeSummary: 'Initial version',
      createdBy: actor,
    });

    const created = await ctx.db.select().from(workflows).where(eq(workflows.id, id)).get();
    if (created) emitWorkflowRowEvent('workflow.created', created, 'human');
    return reply.code(201).send({ item: rowToWorkflow(created!) });
  });

  app.put('/api/workflows/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const view = parseGraphView((req.query as { graph?: string }).graph);
    if (!view) return reply.code(400).send({ error: 'Invalid graph value. Expected "none".' });
    const existing = await ctx.db.select().from(workflows).where(eq(workflows.id, id)).get();
    if (!existing) return reply.code(404).send({ error: 'Workflow not found' });

    const parsed = UpdateWorkflowSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }

    let nextProjectId = existing.projectId ?? null;
    if (parsed.data.projectId !== undefined) {
      const projCheck = await resolveValidProjectId(ctx, parsed.data.projectId);
      if (!projCheck.ok) {
        return reply.code(400).send({ error: projCheck.error });
      }
      nextProjectId = projCheck.value;
    }

    const now = new Date().toISOString();
    const nextName = parsed.data.name ?? existing.name;
    const nextGraphJson = parsed.data.graph ? JSON.stringify(parsed.data.graph) : existing.graphJson;
    const graphOrNameChanged = nextGraphJson !== existing.graphJson || nextName !== existing.name;
    const nextDescription = parsed.data.description ?? existing.description;
    const nextDefaultEnv = parsed.data.defaultEnv ?? existing.defaultEnv;
    const nextIsLocked = parsed.data.isLocked !== undefined ? parsed.data.isLocked : existing.isLocked;
    // Canvas-content change → bump the optimistic-concurrency revision
    const contentChanged =
      graphOrNameChanged ||
      nextDescription !== existing.description ||
      nextDefaultEnv !== existing.defaultEnv ||
      Boolean(nextIsLocked) !== Boolean(existing.isLocked);

    const expectedRevision = parsed.data.expectedRevision;
    const guarded = expectedRevision !== undefined && parsed.data.force !== true;
    const sendConflict = async () => {
      const current = await ctx.db.select().from(workflows).where(eq(workflows.id, id)).get();
      return reply.code(409).send({
        error: 'workflow_conflict',
        current: {
          revision: current?.revision ?? existing.revision,
          updatedAt: current?.updatedAt ?? existing.updatedAt,
          reviewStatus: current?.reviewStatus ?? existing.reviewStatus,
        },
      });
    };
    if (guarded && expectedRevision !== existing.revision) {
      return sendConflict();
    }

    // Atomic compare-and-set: when guarded, only update if the stored revision still matches,
    // so two concurrent saves with the same expectedRevision cannot both succeed.
    const updatedRows = await ctx.db
      .update(workflows)
      .set({
        name: nextName,
        description: nextDescription,
        projectId: nextProjectId,
        defaultEnv: nextDefaultEnv,
        isLocked: nextIsLocked,
        reviewStatus: parsed.data.reviewStatus ?? existing.reviewStatus,
        reviewNote: parsed.data.reviewNote !== undefined ? parsed.data.reviewNote : existing.reviewNote,
        graphJson: nextGraphJson,
        revision: contentChanged ? sql`${workflows.revision} + 1` : workflows.revision,
        updatedAt: now,
      })
      .where(
        guarded
          ? and(eq(workflows.id, id), eq(workflows.revision, expectedRevision))
          : eq(workflows.id, id)
      )
      .returning({ id: workflows.id });
    if (updatedRows.length === 0) {
      return sendConflict();
    }

    const nameChanged = nextName !== existing.name;
    let nextGraphCache: WorkflowGraph | undefined = parsed.data.graph;
    const getNextGraph = (): WorkflowGraph =>
      (nextGraphCache ??= JSON.parse(nextGraphJson) as WorkflowGraph);
    // Layout-only saves (node drags) still bump the revision above but never create a version.
    if (
      nameChanged ||
      (nextGraphJson !== existing.graphJson &&
        !isLayoutOnlyChange(JSON.parse(existing.graphJson) as WorkflowGraph, getNextGraph()))
    ) {
      await createWorkflowVersion(ctx, {
        workflowId: id,
        name: nextName,
        graph: getNextGraph(),
        changeSummary: parsed.data.changeSummary?.trim() || 'Saved workflow update',
        createdBy: req.currentUser?.username ?? 'human',
      });
    }

    const updated = await ctx.db.select().from(workflows).where(eq(workflows.id, id)).get();
    if (updated) emitWorkflowRowEvent('workflow.updated', updated, 'human');
    if (view === 'none') {
      const { graphJson: _graphJson, ...meta } = updated!;
      return { item: rowToWorkflowListItem(meta, getNextGraph().nodes.length, getNextGraph().edges.length) };
    }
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

    const now = new Date().toISOString();
    const actor = req.currentUser?.username ?? 'human';
    let approvedFingerprint: string | null = existing.approvedFingerprint ?? null;
    let approvedBy: string | null = existing.approvedBy ?? null;
    let approvedAt: string | null = existing.approvedAt ?? null;

    if (parsed.data.status === 'approved') {
      const fp = await computeApprovalFingerprint(ctx, {
        name: existing.name,
        description: existing.description,
        defaultEnv: (existing.defaultEnv || 'DEV') as EnvType,
        graph: JSON.parse(existing.graphJson) as WorkflowGraph,
      });
      approvedFingerprint = fp.combined;
      approvedBy = actor;
      approvedAt = now;
    }

    await ctx.db
      .update(workflows)
      .set({
        reviewStatus: parsed.data.status,
        reviewNote: parsed.data.reviewNote,
        approvedFingerprint,
        approvedBy,
        approvedAt,
        updatedAt: now,
      })
      .where(eq(workflows.id, id))
      .run();

    await createWorkflowVersion(ctx, {
      workflowId: id,
      name: existing.name,
      graph: JSON.parse(existing.graphJson) as WorkflowGraph,
      changeSummary: `Review status → ${parsed.data.status}${parsed.data.reviewNote ? `: ${parsed.data.reviewNote}` : ''}`,
      createdBy: actor,
    });

    const updated = await ctx.db.select().from(workflows).where(eq(workflows.id, id)).get();
    if (updated) emitWorkflowRowEvent('workflow.updated', updated, 'human');
    return { item: rowToWorkflow(updated!) };
  });

  // =========================================================================
  // Workflow Versioning, Diff & Rollback
  // =========================================================================
  app.get('/api/workflows/:id/versions', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = await ctx.db.select().from(workflows).where(eq(workflows.id, id)).get();
    if (!existing) return reply.code(404).send({ error: 'Workflow not found' });

    let versions = await listWorkflowVersions(ctx, id);
    if (versions.length === 0) {
      // Backfill v1 lazily for pre-existing workflows
      const v1 = await createWorkflowVersion(ctx, {
        workflowId: id,
        name: existing.name,
        graph: JSON.parse(existing.graphJson) as WorkflowGraph,
        changeSummary: 'Baseline snapshot',
        createdBy: existing.createdBy ?? 'system',
      });
      versions = [toVersionSummary(v1)];
    }
    return { items: versions };
  });

  app.get('/api/workflows/:id/versions/diff', async (req, reply) => {
    const { id } = req.params as { id: string };
    const q = req.query as { from?: string; to?: string };
    if (!q.from || !q.to) {
      return reply.code(400).send({ error: 'Query params "from" and "to" version IDs are required' });
    }
    const fromVer = await getWorkflowVersionById(ctx, id, q.from);
    const toVer = await getWorkflowVersionById(ctx, id, q.to);
    if (!fromVer || !toVer) {
      return reply.code(404).send({ error: 'One or both versions not found' });
    }
    return { diff: diffWorkflowVersions(fromVer, toVer) };
  });

  app.post('/api/workflows/:id/versions/:versionId/rollback', async (req, reply) => {
    const { id, versionId } = req.params as { id: string; versionId: string };
    const rolled = await rollbackWorkflowToVersion(
      ctx,
      id,
      versionId,
      req.currentUser?.username ?? 'human'
    );
    if (!rolled) return reply.code(404).send({ error: 'Workflow or version not found' });
    const updated = await ctx.db.select().from(workflows).where(eq(workflows.id, id)).get();
    if (updated) emitWorkflowRowEvent('workflow.updated', updated, 'human');
    return {
      item: rowToWorkflow(updated!),
      version: rolled.version,
    };
  });

  // =========================================================================
  // Workflow Automation: Cron Schedule, Incoming Webhook & Notifications
  // =========================================================================
  app.get('/api/workflows/:id/automation', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = await ctx.db.select().from(workflows).where(eq(workflows.id, id)).get();
    if (!row) return reply.code(404).send({ error: 'Workflow not found' });

    let webhookToken = row.webhookTokenEncrypted
      ? decryptText(row.webhookTokenEncrypted, ctx.dataDir)
      : '';
    if (!webhookToken) {
      webhookToken = generateWebhookToken();
      await ctx.db
        .update(workflows)
        .set({ webhookTokenEncrypted: encryptText(webhookToken, ctx.dataDir) })
        .where(eq(workflows.id, id))
        .run();
    }

    const host = req.headers.host || `localhost:${process.env.PORT ?? 4000}`;
    const proto = (req.headers['x-forwarded-proto'] as string) || 'http';
    const webhookUrl = `${proto}://${host}/api/hooks/${id}`;

    return {
      settings: {
        scheduleEnabled: Boolean(row.scheduleEnabled),
        scheduleCron: row.scheduleCron || '',
        webhookEnabled: Boolean(row.webhookEnabled),
        webhookToken,
        notifyWebhookUrl: row.notifyWebhookUrl || '',
        notifyOn: (row.notifyOn || 'never') as NotifyOn,
      },
      webhookUrl,
    };
  });

  app.put('/api/workflows/:id/automation', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = await ctx.db.select().from(workflows).where(eq(workflows.id, id)).get();
    if (!row) return reply.code(404).send({ error: 'Workflow not found' });

    const parsed = AutomationSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }

    const nextScheduleEnabled =
      parsed.data.scheduleEnabled !== undefined
        ? parsed.data.scheduleEnabled
        : Boolean(row.scheduleEnabled);
    const nextScheduleCron =
      parsed.data.scheduleCron !== undefined ? parsed.data.scheduleCron.trim() : row.scheduleCron;

    if (nextScheduleEnabled && !isValidCronExpression(nextScheduleCron)) {
      return reply.code(400).send({
        error: 'Invalid 5-field cron expression (expected e.g. "0 8 * * *" or "*/15 * * * *")',
      });
    }

    let webhookTokenEnc = row.webhookTokenEncrypted;
    if (!webhookTokenEnc) {
      webhookTokenEnc = encryptText(generateWebhookToken(), ctx.dataDir);
    }

    await ctx.db
      .update(workflows)
      .set({
        scheduleEnabled: nextScheduleEnabled,
        scheduleCron: nextScheduleCron,
        webhookEnabled:
          parsed.data.webhookEnabled !== undefined
            ? parsed.data.webhookEnabled
            : Boolean(row.webhookEnabled),
        webhookTokenEncrypted: webhookTokenEnc,
        notifyWebhookUrl:
          parsed.data.notifyWebhookUrl !== undefined
            ? parsed.data.notifyWebhookUrl.trim()
            : row.notifyWebhookUrl,
        notifyOn: parsed.data.notifyOn ?? row.notifyOn,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(workflows.id, id))
      .run();

    const updated = await ctx.db.select().from(workflows).where(eq(workflows.id, id)).get();
    if (updated) emitWorkflowRowEvent('workflow.updated', updated, 'human');
    return {
      settings: {
        scheduleEnabled: Boolean(updated!.scheduleEnabled),
        scheduleCron: updated!.scheduleCron,
        webhookEnabled: Boolean(updated!.webhookEnabled),
        webhookToken: updated!.webhookTokenEncrypted
          ? decryptText(updated!.webhookTokenEncrypted, ctx.dataDir)
          : '',
        notifyWebhookUrl: updated!.notifyWebhookUrl,
        notifyOn: updated!.notifyOn as NotifyOn,
      },
    };
  });

  app.post('/api/workflows/:id/automation/rotate-webhook-token', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = await ctx.db.select().from(workflows).where(eq(workflows.id, id)).get();
    if (!row) return reply.code(404).send({ error: 'Workflow not found' });

    const newToken = generateWebhookToken();
    await ctx.db
      .update(workflows)
      .set({
        webhookTokenEncrypted: encryptText(newToken, ctx.dataDir),
        updatedAt: new Date().toISOString(),
      })
      .where(eq(workflows.id, id))
      .run();

    await emitWorkflowEventById(ctx, 'workflow.updated', id, 'human');
    return { webhookToken: newToken };
  });

  // Public Incoming Webhook Trigger Endpoint (authenticated via workflow's encrypted webhook token)
  app.post('/api/hooks/:workflowId', async (req, reply) => {
    const { workflowId } = req.params as { workflowId: string };
    const row = await ctx.db.select().from(workflows).where(eq(workflows.id, workflowId)).get();
    if (!row) return reply.code(404).send({ error: 'Workflow not found' });
    if (!row.webhookEnabled) {
      return reply.code(403).send({ error: 'Webhook trigger is disabled for this workflow' });
    }

    const expectedToken = row.webhookTokenEncrypted
      ? decryptText(row.webhookTokenEncrypted, ctx.dataDir)
      : '';
    const q = req.query as { token?: string; env?: string };
    const authHeader = String(req.headers.authorization ?? '');
    const providedToken =
      String(req.headers['x-webhook-token'] ?? '').trim() ||
      (authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '') ||
      String(q.token ?? '').trim();

    if (!expectedToken || !providedToken || providedToken !== expectedToken) {
      return reply.code(401).send({ error: 'Invalid or missing webhook token' });
    }

    const requestedEnv = (q.env?.toUpperCase() || row.defaultEnv || 'DEV') as EnvType;
    const validEnv: EnvType = ['DEV', 'UAT', 'PROD'].includes(requestedEnv)
      ? requestedEnv
      : 'DEV';

    try {
      const execution = await startWorkflowExecution(ctx, {
        workflowId,
        env: validEnv,
        mode: 'full',
        confirmProd: validEnv === 'PROD' && row.reviewStatus === 'approved',
        triggeredBy: 'webhook',
        triggerType: 'webhook',
        webhookPayload: req.body,
      });
      return reply.code(202).send({ ok: true, execution });
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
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

    const collectGraphRefs = (g: WorkflowGraph) => {
      for (const n of g.nodes) {
        const cfg = n.data.config;
        if (
          (n.type === 'http_request' || n.type === 'db_operation') &&
          typeof cfg.connectionId === 'string' &&
          cfg.connectionId
        ) {
          referencedConnIds.add(cfg.connectionId);
        }
        if (n.type === 'field_mapper') {
          const src = cfg.schemaSource as { connectionId?: string } | undefined;
          if (src?.connectionId) referencedConnIds.add(src.connectionId);
        }
        if (n.type === 'custom_node' && typeof cfg.customNodeId === 'string' && cfg.customNodeId) {
          referencedCustomNodeIds.add(cfg.customNodeId);
        }
      }
    };

    const sanitizedGraph: WorkflowGraph = {
      nodes: graph.nodes.map((n) => {
        const cfg = structuredClone(n.data.config);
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
    collectGraphRefs(sanitizedGraph);

    // Recursively resolve bundled Custom Nodes (including nested Composite Components & their DB/HTTP connections)
    const bundledCustomNodes: CustomNodeDefinition[] = [];
    const visitedCustomIds = new Set<string>();
    const queue = Array.from(referencedCustomNodeIds);
    while (queue.length > 0) {
      const cnId = queue.shift()!;
      if (visitedCustomIds.has(cnId)) continue;
      visitedCustomIds.add(cnId);
      const def = await getCustomNodeById(ctx, cnId);
      if (!def) continue;
      bundledCustomNodes.push(def);
      if (def.kind === 'composite' && def.subGraph) {
        const prevCount = referencedCustomNodeIds.size;
        collectGraphRefs(def.subGraph);
        if (referencedCustomNodeIds.size > prevCount) {
          for (const nextId of referencedCustomNodeIds) {
            if (!visitedCustomIds.has(nextId)) queue.push(nextId);
          }
        }
      }
    }

    const allConns = await listConnections(ctx, true);
    const connectionRefs: ConnectionRef[] = allConns
      .filter((c) => referencedConnIds.has(c.id))
      .map((c) => ({
        id: c.id,
        name: c.name,
        description: c.description,
        kind: c.kind ?? 'http',
        dialect:
          c.kind === 'database'
            ? c.envs.DEV.dbConfig?.dialect ?? c.envs.UAT.dbConfig?.dialect ?? c.envs.PROD.dbConfig?.dialect
            : undefined,
        // Export ONLY header key names — NEVER secret values or DB passwords!
        headerKeys: Array.from(
          new Set([
            ...c.envs.DEV.headers.map((h) => h.key),
            ...c.envs.UAT.headers.map((h) => h.key),
            ...c.envs.PROD.headers.map((h) => h.key),
          ])
        ).filter(Boolean),
      }));

    let projectName: string | null = null;
    if (row.projectId) {
      const proj = await ctx.db
        .select({ name: projects.name })
        .from(projects)
        .where(eq(projects.id, row.projectId))
        .get();
      projectName = proj?.name ?? null;
    }

    const existingComments = await listWorkflowNodeComments(ctx, row.id);

    const bundle: WorkflowExportBundle = {
      schemaVersion: '1.0',
      exportedAt: new Date().toISOString(),
      strippedExcelRows: stripRows,
      workflow: {
        name: row.name,
        description: row.description,
        projectName,
        defaultEnv: row.defaultEnv as EnvType,
        graph: sanitizedGraph,
      },
      customNodes: bundledCustomNodes,
      connectionRefs,
      nodeComments: existingComments.map((c) => ({
        nodeId: c.nodeId,
        author: c.author,
        authorType: c.authorType,
        body: c.body,
        pinned: c.pinned,
        resolved: c.resolved,
        createdAt: c.createdAt,
      })),
    };

    return bundle;
  });

  // Portable JSON Import (auto-remaps Connections by name or explicit map + imports bundled Custom Nodes)
  app.post('/api/workflows/import', async (req, reply) => {
    const parsed = ImportWorkflowRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }

    const { bundle, nameOverride, projectId, connectionMap, importCustomNodesAsApproved } =
      parsed.data;
    const projCheck = await resolveValidProjectId(ctx, projectId);
    if (!projCheck.ok) {
      return reply.code(400).send({ error: projCheck.error });
    }
    const localConns = await listConnections(ctx, true);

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

    const existingCustomNodes = await listCustomNodes(ctx);
    const customNodeIdMap = new Map<string, string>();
    const importedCustomNodes: CustomNodeDefinition[] = [];

    const remapGraphRefs = (g: WorkflowGraph): WorkflowGraph => ({
      nodes: g.nodes.map((n) => {
        const cfg = structuredClone(n.data.config);
        if (
          (n.type === 'http_request' || n.type === 'db_operation') &&
          typeof cfg.connectionId === 'string'
        ) {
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
      edges: g.edges,
    });

    for (const cn of bundle.customNodes) {
      const existing = existingCustomNodes.find((e) => e.id === cn.id);
      if (existing) {
        customNodeIdMap.set(cn.id, existing.id);
      } else {
        const createdCn = await createCustomNode(ctx, {
          id: cn.id,
          name: cn.name,
          description: cn.description,
          kind: cn.kind ?? 'code',
          category: cn.category,
          color: cn.color,
          language: cn.language,
          mode: cn.mode,
          timeoutMs: cn.timeoutMs,
          paramsSchema: cn.paramsSchema,
          code: cn.code,
          inputPorts: cn.inputPorts,
          outputPorts: cn.outputPorts,
          subGraph: cn.subGraph ? remapGraphRefs(cn.subGraph) : undefined,
          sampleInput: cn.sampleInput,
          reviewStatus: importCustomNodesAsApproved ? 'approved' : 'pending_review',
          createdBy: 'imported',
          reviewNote: importCustomNodesAsApproved
            ? 'Imported & approved'
            : 'Imported from workflow JSON — please review before PROD use',
        });
        customNodeIdMap.set(cn.id, createdCn.id);
        importedCustomNodes.push(createdCn);
      }
    }

    const remappedGraph = remapGraphRefs(bundle.workflow.graph);

    const now = new Date().toISOString();
    const id = `wf_${nanoid(10)}`;
    const hasPendingCustomNodes = importedCustomNodes.some((c) => c.reviewStatus !== 'approved');

    await ctx.db
      .insert(workflows)
      .values({
        id,
        name: (nameOverride?.trim() || bundle.workflow.name).slice(0, 120),
        description: bundle.workflow.description,
        projectId: projCheck.value,
        graphJson: JSON.stringify(remappedGraph),
        isLocked: false,
        defaultEnv: bundle.workflow.defaultEnv ?? 'DEV',
        reviewStatus: hasPendingCustomNodes ? 'pending_review' : 'approved',
        reviewNote: hasPendingCustomNodes
          ? 'Imported with bundled custom nodes awaiting review'
          : '',
        createdBy: req.currentUser?.username ?? 'imported',
        createdAt: now,
        updatedAt: now,
      })
      .run();

    await createWorkflowVersion(ctx, {
      workflowId: id,
      name: (nameOverride?.trim() || bundle.workflow.name).slice(0, 120),
      graph: remappedGraph,
      changeSummary: 'Imported from JSON bundle',
      createdBy: req.currentUser?.username ?? 'imported',
    });

    for (const c of bundle.nodeComments ?? []) {
      const createdComment = await createWorkflowNodeComment(ctx, {
        workflowId: id,
        nodeId: c.nodeId,
        body: c.body,
        author: c.author,
        authorType: c.authorType,
        pinned: c.pinned,
      });
      if (c.resolved) {
        await updateWorkflowNodeComment(ctx, id, createdComment.id, {
          resolved: true,
          actor: c.author,
        });
      }
    }

    const created = await ctx.db.select().from(workflows).where(eq(workflows.id, id)).get();
    if (created) emitWorkflowRowEvent('workflow.created', created, 'human');
    return reply.code(201).send({
      item: rowToWorkflow(created!),
      importedCustomNodesCount: importedCustomNodes.length,
      remappedConnectionsCount: effectiveConnMap.size,
      importedCommentsCount: (bundle.nodeComments ?? []).length,
    });
  });

  // ---- Node Comments (separate table — works even on Locked / PROD Approved workflows) ----
  const CreateNodeCommentSchema = z.object({
    nodeId: z.string().min(1),
    body: z.string().trim().min(1).max(10000),
    author: z.string().max(80).optional(),
    pinned: z.boolean().optional().default(false),
  });

  const UpdateNodeCommentSchema = z.object({
    body: z.string().trim().min(1).max(10000).optional(),
    pinned: z.boolean().optional(),
    resolved: z.boolean().optional(),
  });

  app.get('/api/workflows/:id/comments', async (req, reply) => {
    const { id } = req.params as { id: string };
    const q = (req.query ?? {}) as { nodeId?: string };
    const wf = await ctx.db.select({ id: workflows.id }).from(workflows).where(eq(workflows.id, id)).get();
    if (!wf) return reply.code(404).send({ error: 'Workflow not found' });

    const items = await listWorkflowNodeComments(ctx, id, q.nodeId || undefined);
    const allItems = q.nodeId ? await listWorkflowNodeComments(ctx, id) : items;
    return {
      items,
      summaryByNode: buildNodeCommentSummaryMap(allItems),
    };
  });

  app.post('/api/workflows/:id/comments', async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = CreateNodeCommentSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    try {
      const item = await createWorkflowNodeComment(ctx, {
        workflowId: id,
        nodeId: parsed.data.nodeId,
        body: parsed.data.body,
        author: req.currentUser?.displayName || req.currentUser?.username || parsed.data.author || 'human',
        authorType: 'human',
        pinned: parsed.data.pinned,
      });
      return reply.code(201).send({ item });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return reply.code(msg.includes('not found') ? 404 : 400).send({ error: msg });
    }
  });

  app.patch('/api/workflows/:id/comments/:commentId', async (req, reply) => {
    const { id, commentId } = req.params as { id: string; commentId: string };
    const parsed = UpdateNodeCommentSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    try {
      const item = await updateWorkflowNodeComment(ctx, id, commentId, {
        ...parsed.data,
        actor: req.currentUser?.displayName || req.currentUser?.username || 'human',
      });
      if (!item) return reply.code(404).send({ error: 'Comment not found' });
      return { item };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete('/api/workflows/:id/comments/:commentId', async (req, reply) => {
    const { id, commentId } = req.params as { id: string; commentId: string };
    const ok = await deleteWorkflowNodeComment(ctx, id, commentId);
    if (!ok) return reply.code(404).send({ error: 'Comment not found' });
    return { ok: true };
  });

  // =========================================================================
  // Review AI Changes: Separate Drafts, Secret-Safe Diff, Trace Preview & Decisions
  // =========================================================================
  app.get('/api/workflows/:id/drafts', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = await ctx.db.select().from(workflows).where(eq(workflows.id, id)).get();
    if (!existing) return reply.code(404).send({ error: 'Workflow not found' });
    const items = await listWorkflowChangeDrafts(ctx, id);
    return { items };
  });

  app.post('/api/workflows/:id/drafts', async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = z
      .object({
        draftId: z.string().optional(),
        name: z.string().min(1).optional(),
        description: z.string().optional(),
        defaultEnv: EnvTypeSchema.optional(),
        graph: WorkflowGraphSchema,
        aiSummary: z.string().optional().default(''),
        createdBy: z.string().optional(),
        actorType: z.enum(['human', 'agent']).optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    try {
      const draft = await submitWorkflowChangeDraft(ctx, {
        workflowId: id,
        ...parsed.data,
        createdBy: parsed.data.createdBy ?? req.currentUser?.username ?? 'human',
        actorType: parsed.data.actorType ?? 'human',
      });
      return reply.code(201).send({ item: draft });
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/workflows/:id/drafts/:draftId', async (req, reply) => {
    const { id, draftId } = req.params as { id: string; draftId: string };
    const draft = await getWorkflowChangeDraftById(ctx, id, draftId);
    if (!draft) return reply.code(404).send({ error: 'Draft not found' });
    return { item: draft };
  });

  app.post('/api/workflows/:id/drafts/:draftId/preview', async (req, reply) => {
    const { id, draftId } = req.params as { id: string; draftId: string };
    const parsed = z
      .object({
        referenceId: z.string().nullable().optional(),
        env: EnvTypeSchema.optional(),
      })
      .safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    try {
      const preview = await runDraftTracePreview(ctx, {
        workflowId: id,
        draftId,
        referenceId: parsed.data.referenceId ?? null,
        env: parsed.data.env,
      });
      return preview;
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/workflows/:id/drafts/:draftId/decision', async (req, reply) => {
    const { id, draftId } = req.params as { id: string; draftId: string };
    const parsed = z
      .object({
        decision: z.enum(['approved', 'changes_requested']),
        note: z.string().optional().default(''),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    try {
      const res = await decideWorkflowChangeDraft(ctx, {
        workflowId: id,
        draftId,
        decision: parsed.data.decision,
        note: parsed.data.note,
        actor: req.currentUser?.username ?? 'human',
      });
      const updatedWf = await ctx.db.select().from(workflows).where(eq(workflows.id, id)).get();
      return {
        item: res.draft,
        workflow: updatedWf ? rowToWorkflow(updatedWf) : undefined,
        appliedVersionNumber: res.appliedVersionNumber,
      };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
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
        projectId: existing.projectId ?? null,
        graphJson: existing.graphJson,
        isLocked: false,
        defaultEnv: existing.defaultEnv,
        reviewStatus: existing.reviewStatus,
        reviewNote: existing.reviewNote,
        createdBy: req.currentUser?.username ?? existing.createdBy,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    await createWorkflowVersion(ctx, {
      workflowId: newId,
      name: `${existing.name} (Copy)`,
      graph: JSON.parse(existing.graphJson) as WorkflowGraph,
      changeSummary: `Duplicated from "${existing.name}"`,
      createdBy: req.currentUser?.username ?? 'human',
    });

    const created = await ctx.db.select().from(workflows).where(eq(workflows.id, newId)).get();
    if (created) emitWorkflowRowEvent('workflow.created', created, 'human');
    return reply.code(201).send({ item: rowToWorkflow(created!) });
  });

  app.delete('/api/workflows/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = await ctx.db.select().from(workflows).where(eq(workflows.id, id)).get();
    if (!existing) return reply.code(404).send({ error: 'Workflow not found' });
    await ctx.db.delete(workflows).where(eq(workflows.id, id)).run();
    emitWorkflowEvent({ type: 'workflow.deleted', workflowId: id, at: nowIso(), actorType: 'human' });
    return { ok: true };
  });
}
