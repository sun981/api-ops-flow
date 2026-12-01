import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  EnvTypeSchema,
  WorkflowGraphSchema,
  type ActiveTasksStreamEvent,
  type EnvType,
  type ExecutionMode,
  type ExecutionStreamEvent,
  type ExecutionSummary,
  type TriggerType,
} from '@api-ops/shared';
import type { DbContext } from '../db/index.js';
import { executionItemLogs, executions, workflows } from '../db/schema.js';
import {
  getExecutionDetail,
  getExecutionFailureSummary,
  inspectProdRiskDeep,
  ITEM_LOG_PAGE_MAX_LIMIT,
  listExecutionItemLogs,
  resumePausedExecution,
  runRegistry,
  startWorkflowExecution,
} from '../engine/executor.js';
import { patchExecutionItems } from '../services/executionPatchService.js';
import { generateExportReport } from '../services/excelService.js';

const ExecutionModeEnum = z.enum([
  'full',
  'run_to_node',
  'test_first_row',
  'retry_failed',
  'dry_run',
  'resume_incomplete',
]);

const ExecutionDetailQuerySchema = z.object({
  items: z.enum(['all', 'none']).optional(),
  outputs: z.enum(['full', 'none']).optional(),
});

const ItemLogPageQuerySchema = z.object({
  offset: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(ITEM_LOG_PAGE_MAX_LIMIT).optional(),
  status: z.enum(['pending', 'running', 'success', 'failed', 'skipped', 'stopped']).optional(),
});

const RunExecutionBodySchema = z
  .object({
    workflowId: z.string().min(1),
    env: EnvTypeSchema.default('DEV'),
    mode: ExecutionModeEnum.default('full'),
    targetNodeId: z.string().optional(),
    parentExecutionId: z.string().optional(),
    confirmProd: z.boolean().optional().default(false),
    graphOverride: WorkflowGraphSchema.optional(),
    draftId: z.string().optional(),
    requireApprovedDraft: z.boolean().optional().default(false),
    pauseOnError: z.boolean().optional().default(false),
    pauseAfterFailures: z.number().int().min(1).max(1000).optional(),
  })
  .superRefine((data, ctx) => {
    if (
      (data.mode === 'retry_failed' || data.mode === 'resume_incomplete') &&
      (!data.parentExecutionId || !data.parentExecutionId.trim())
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['parentExecutionId'],
        message: `parentExecutionId is required when mode is "${data.mode}"`,
      });
    }
  });

const PatchItemBodySchema = z.object({
  mappedPayload: z.unknown().optional(),
  setFields: z.record(z.unknown()).optional(),
  originalRow: z.record(z.unknown()).optional(),
  reason: z.string().optional(),
});

const BatchPatchItemsBodySchema = z.object({
  reason: z.string().optional(),
  patches: z
    .array(
      z.object({
        itemId: z.string().min(1),
        mappedPayload: z.unknown().optional(),
        setFields: z.record(z.unknown()).optional(),
        originalRow: z.record(z.unknown()).optional(),
        reason: z.string().optional(),
      })
    )
    .min(1)
    .max(500),
});

function rowToSummary(
  row: typeof executions.$inferSelect,
  projectIdByWorkflowId?: Map<string, string | null>
): ExecutionSummary {
  return {
    id: row.id,
    workflowId: row.workflowId,
    workflowName: row.workflowName,
    projectId: projectIdByWorkflowId ? (projectIdByWorkflowId.get(row.workflowId) ?? null) : null,
    env: row.env as EnvType,
    mode: row.mode as ExecutionMode,
    targetNodeId: row.targetNodeId,
    parentExecutionId: row.parentExecutionId,
    triggeredBy: row.triggeredBy,
    triggerType: (row.triggerType || 'manual') as TriggerType,
    status: row.status as ExecutionSummary['status'],
    totalItems: row.totalItems,
    successCount: row.successCount,
    failedCount: row.failedCount,
    skippedCount: row.skippedCount,
    exportFileName: row.exportFileName,
    error: row.error,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
  };
}

export function registerExecutionRoutes(app: FastifyInstance, ctx: DbContext) {
  app.post('/api/executions/inspect-risk', async (req, reply) => {
    const parsed = z
      .object({
        graph: WorkflowGraphSchema,
        mode: ExecutionModeEnum.default('full'),
        targetNodeId: z.string().optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    return await inspectProdRiskDeep(ctx, parsed.data.graph, parsed.data.mode, parsed.data.targetNodeId);
  });

  app.post('/api/executions/run', async (req, reply) => {
    const parsed = RunExecutionBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    try {
      const execution = await startWorkflowExecution(ctx, {
        ...parsed.data,
        triggeredBy: req.currentUser?.username ?? 'human',
        triggerType: 'manual',
      });
      return reply.code(202).send({ execution });
    } catch (err) {
      const typedErr = err as Error & { statusCode?: number; prodRisk?: unknown };
      if (typedErr.statusCode === 409) {
        return reply.code(409).send({
          error: typedErr.message,
          requiresProdConfirmation: true,
          prodRisk: typedErr.prodRisk,
        });
      }
      return reply.code(400).send({ error: typedErr.message });
    }
  });

  app.post('/api/executions/:id/stop', async (req) => {
    const { id } = req.params as { id: string };
    const stopped = runRegistry.stop(id);
    return { ok: true, stopped };
  });

  app.post('/api/executions/:id/resume', async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = z
      .object({
        retryFailed: z.boolean().optional().default(true),
      })
      .safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    try {
      const res = await resumePausedExecution(ctx, id, {
        retryFailed: parsed.data.retryFailed,
        forbidProd: false,
      });
      return res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return reply.code(msg.includes('not found') ? 404 : 409).send({ error: msg });
    }
  });

  app.get('/api/executions/:id/failure-summary', async (req, reply) => {
    const { id } = req.params as { id: string };
    const q = (req.query ?? {}) as { sampleSize?: string; maxItemIdsPerGroup?: string };
    try {
      const summary = await getExecutionFailureSummary(ctx, id, {
        forbidProd: false,
        sampleSize: q.sampleSize ? Number(q.sampleSize) : undefined,
        maxItemIdsPerGroup: q.maxItemIdsPerGroup ? Number(q.maxItemIdsPerGroup) : undefined,
      });
      return { summary };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return reply.code(msg.includes('not found') ? 404 : 400).send({ error: msg });
    }
  });

  app.get('/api/executions/:id/stream', async (req, reply) => {
    const { id } = req.params as { id: string };
    const query = (req.query ?? {}) as { after?: string };
    const lastEventHeader = req.headers['last-event-id'];
    const rawAfter =
      typeof query.after === 'string' && query.after.trim() !== ''
        ? query.after
        : typeof lastEventHeader === 'string'
          ? lastEventHeader
          : '';
    const parsedAfter = rawAfter !== '' ? Number(rawAfter) : -1;
    const afterIndex = Number.isInteger(parsedAfter) && parsedAfter >= 0 ? parsedAfter : -1;

    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    const writeEvent = (ev: ExecutionStreamEvent, eventIndex?: number) => {
      if (reply.raw.writableEnded) return;
      const idLine = eventIndex !== undefined ? `id: ${eventIndex}\n` : '';
      reply.raw.write(`${idLine}data: ${JSON.stringify(ev)}\n\n`);
    };

    const handle = runRegistry.get(id);
    if (!handle || handle.eventsReleased) {
      // Finished run whose replay buffer is gone: send only the terminal summary.
      // (The event type carries an ExecutionSummary, never the full detail with item logs.)
      let finishedSummary: ExecutionSummary | null = handle ? { ...handle.snapshot.execution } : null;
      if (!finishedSummary) {
        const row = await ctx.db.select().from(executions).where(eq(executions.id, id)).get();
        finishedSummary = row ? rowToSummary(row) : null;
      }
      if (finishedSummary) {
        writeEvent({ type: 'execution:finished', execution: finishedSummary });
      }
      if (!reply.raw.writableEnded) reply.raw.end();
      return reply;
    }

    let sentUpTo = -1;
    for (let idx = 0; idx < handle.events.length; idx++) {
      sentUpTo = idx;
      if (idx <= afterIndex) continue;
      writeEvent(handle.events[idx], idx);
    }

    if (handle.finished) {
      if (!reply.raw.writableEnded) reply.raw.end();
      return reply;
    }

    const heartbeat = setInterval(() => {
      if (reply.raw.writableEnded) return;
      reply.raw.write(': keep-alive\n\n');
    }, 25_000);
    heartbeat.unref?.();

    const cleanup = () => {
      clearInterval(heartbeat);
      handle.emitter.off('event', onEvent);
    };

    const onEvent = (ev: ExecutionStreamEvent) => {
      sentUpTo += 1;
      writeEvent(ev, sentUpTo);
      if (ev.type === 'execution:finished') {
        cleanup();
        if (!reply.raw.writableEnded) reply.raw.end();
      }
    };

    handle.emitter.on('event', onEvent);
    req.raw.on('close', cleanup);

    return reply;
  });

  app.get('/api/executions/active', async () => {
    return runRegistry.listTasks();
  });

  app.get('/api/executions/active/stream', async (req, reply) => {
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    const writeEvent = (ev: ActiveTasksStreamEvent) => {
      if (reply.raw.writableEnded) return;
      reply.raw.write(`data: ${JSON.stringify(ev)}\n\n`);
    };

    const initial = runRegistry.listTasks();
    writeEvent({
      type: 'active:snapshot',
      active: initial.active,
      recent: initial.recent,
    });

    const unsubscribe = runRegistry.subscribeGlobal(writeEvent);
    const heartbeat = setInterval(() => {
      if (reply.raw.writableEnded) return;
      reply.raw.write(': keep-alive\n\n');
    }, 25_000);
    heartbeat.unref?.();

    req.raw.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });

    return reply;
  });

  app.get('/api/executions', async (req) => {
    const q = req.query as {
      workflowId?: string;
      projectId?: string;
      env?: string;
      status?: string;
      limit?: string;
    };
    const limit = Math.min(200, Math.max(1, Number(q.limit ?? 50)));
    const [rows, wfRows] = await Promise.all([
      ctx.db.select().from(executions).orderBy(desc(executions.startedAt)).all(),
      ctx.db.select({ id: workflows.id, projectId: workflows.projectId }).from(workflows).all(),
    ]);

    const projectIdByWorkflowId = new Map<string, string | null>(
      wfRows.map((w) => [w.id, w.projectId ?? null])
    );

    const filtered = rows
      .filter((r) => !q.workflowId || r.workflowId === q.workflowId)
      .filter((r) => {
        if (!q.projectId || q.projectId === '__all__') return true;
        const projId = projectIdByWorkflowId.get(r.workflowId) ?? null;
        if (q.projectId === '__unassigned__') return !projId;
        return projId === q.projectId;
      })
      .filter((r) => !q.env || r.env === q.env)
      .filter((r) => !q.status || r.status === q.status)
      .slice(0, limit);

    return { items: filtered.map((r) => rowToSummary(r, projectIdByWorkflowId)) };
  });

  app.get('/api/executions/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const view = ExecutionDetailQuerySchema.safeParse(req.query ?? {});
    if (!view.success) {
      return reply.code(400).send({ error: view.error.flatten() });
    }
    const detail = await getExecutionDetail(ctx, id, view.data);
    if (!detail) return reply.code(404).send({ error: 'Execution not found' });
    return { item: detail };
  });

  app.get('/api/executions/:id/items', async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = ItemLogPageQuerySchema.safeParse(req.query ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    const page = await listExecutionItemLogs(ctx, id, parsed.data);
    if (!page) return reply.code(404).send({ error: 'Execution not found' });
    return page;
  });

  app.patch('/api/executions/:id/items/:itemId', async (req, reply) => {
    const { id, itemId } = req.params as { id: string; itemId: string };
    const parsed = PatchItemBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }

    const existing = await ctx.db
      .select()
      .from(executionItemLogs)
      .where(eq(executionItemLogs.id, itemId))
      .get();

    if (!existing || existing.executionId !== id) {
      return reply.code(404).send({ error: 'Item log not found' });
    }

    try {
      const patched = await patchExecutionItems(ctx, {
        executionId: id,
        patches: [
          {
            itemId,
            mappedPayload: parsed.data.mappedPayload,
            setFields: parsed.data.setFields,
            originalRow: parsed.data.originalRow,
            reason: parsed.data.reason,
          },
        ],
        defaultReason: 'Edited in UI',
        requireReason: false,
        forbidProd: false,
        forbidSucceededItems: false,
        patchedBy: req.currentUser?.username ?? 'human',
        actorType: 'human',
      });

      const updated = await ctx.db
        .select()
        .from(executionItemLogs)
        .where(eq(executionItemLogs.id, itemId))
        .get();

      return {
        item: {
          id: updated!.id,
          executionId: updated!.executionId,
          itemIndex: updated!.itemIndex,
          status: updated!.status,
          mappedPayload: updated!.mappedPayloadJson ? JSON.parse(updated!.mappedPayloadJson) : null,
          originalRow: updated!.originalRowJson ? JSON.parse(updated!.originalRowJson) : null,
          patch: patched.items[0] ?? null,
        },
      };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.patch('/api/executions/:id/items', async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = BatchPatchItemsBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    try {
      const res = await patchExecutionItems(ctx, {
        executionId: id,
        patches: parsed.data.patches,
        defaultReason: parsed.data.reason ?? 'Batch edited in UI',
        requireReason: false,
        forbidProd: false,
        forbidSucceededItems: false,
        patchedBy: req.currentUser?.username ?? 'human',
        actorType: 'human',
      });
      return { ok: true, ...res };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return reply.code(msg.includes('not found') ? 404 : 400).send({ error: msg });
    }
  });

  app.get('/api/executions/:id/export', async (req, reply) => {
    const { id } = req.params as { id: string };
    const q = req.query as { format?: 'xlsx' | 'csv'; file?: string };
    const detail = await getExecutionDetail(ctx, id);
    if (!detail) return reply.code(404).send({ error: 'Execution not found' });

    const exportDir = path.join(ctx.dataDir, 'exports');
    let filePath: string | null = null;
    let fileName: string | null = null;

    // Collect every export file produced by this execution (supports multiple export_excel nodes safely)
    const allowedFiles = new Set<string>();
    if (detail.exportFileName) allowedFiles.add(path.basename(detail.exportFileName));
    for (const nr of detail.nodeRuns) {
      if (nr.nodeType === 'export_excel' && nr.output && typeof nr.output === 'object') {
        const fn = (nr.output as { fileName?: unknown }).fileName;
        if (typeof fn === 'string' && fn.trim()) allowedFiles.add(path.basename(fn));
      }
    }

    if (q.file) {
      const requested = path.basename(q.file);
      if (!allowedFiles.has(requested)) {
        return reply.code(404).send({ error: 'Export file not found for this execution' });
      }
      const candidate = path.join(exportDir, requested);
      if (!fs.existsSync(candidate)) {
        return reply.code(404).send({ error: 'Export file is no longer available on disk' });
      }
      fileName = requested;
      filePath = candidate;
    } else if (detail.exportFileName && !q.format) {
      const candidateName = path.basename(detail.exportFileName);
      const candidate = path.join(exportDir, candidateName);
      if (fs.existsSync(candidate)) {
        fileName = candidateName;
        filePath = candidate;
      }
    }

    if (!filePath) {
      const generated = await generateExportReport(
        detail.itemLogs,
        {
          format: q.format ?? 'xlsx',
          fileName: detail.workflowName || 'audit-report',
          includeOriginalFields: true,
          includeMetaColumns: true,
        },
        exportDir,
        id
      );
      fileName = generated.fileName;
      filePath = generated.filePath;
    }

    const ext = path.extname(fileName!).toLowerCase();
    const mime =
      ext === '.csv'
        ? 'text/csv; charset=utf-8'
        : ext === '.zip'
          ? 'application/zip'
          : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

    reply.header('Content-Type', mime);
    reply.header('Content-Disposition', `attachment; filename="${encodeURIComponent(fileName!)}"`);
    return reply.send(fs.readFileSync(filePath));
  });

  // Reveal exported file in the local OS File Explorer / Finder (loopback desktop only)
  app.post('/api/executions/:id/export/reveal', async (req, reply) => {
    const ip = (req.ip || '').trim();
    const isLoopback =
      ip === '127.0.0.1' ||
      ip === '::1' ||
      ip === '::ffff:127.0.0.1' ||
      ip === 'localhost';
    if (!isLoopback) {
      return reply.code(403).send({
        error: 'Open Folder is only available when accessing API Ops Flow locally (localhost). Use Download instead.',
      });
    }
    if (fs.existsSync('/.dockerenv')) {
      return reply.code(400).send({
        error: 'Running inside Docker container — cannot open host File Explorer. Use Download instead.',
      });
    }

    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { file?: string };
    // Only needs export file names from node outputs — skip the (potentially huge) item logs.
    const detail = await getExecutionDetail(ctx, id, { items: 'none' });
    if (!detail) return reply.code(404).send({ error: 'Execution not found' });

    const exportDir = path.resolve(ctx.dataDir, 'exports');
    const allowedFiles = new Set<string>();
    if (detail.exportFileName) allowedFiles.add(path.basename(detail.exportFileName));
    for (const nr of detail.nodeRuns) {
      if (nr.nodeType === 'export_excel' && nr.output && typeof nr.output === 'object') {
        const fn = (nr.output as { fileName?: unknown }).fileName;
        if (typeof fn === 'string' && fn.trim()) allowedFiles.add(path.basename(fn));
      }
    }

    let targetPath: string = exportDir;
    const requested = typeof body.file === 'string' && body.file.trim()
      ? path.basename(body.file.trim())
      : detail.exportFileName
        ? path.basename(detail.exportFileName)
        : null;

    if (requested) {
      if (!allowedFiles.has(requested)) {
        return reply.code(404).send({ error: 'Export file not found for this execution' });
      }
      const candidate = path.resolve(exportDir, requested);
      const rel = path.relative(exportDir, candidate);
      if (rel.startsWith('..') || path.isAbsolute(rel) || !fs.existsSync(candidate)) {
        return reply.code(404).send({ error: 'Export file is no longer available on disk' });
      }
      targetPath = candidate;
    } else if (!fs.existsSync(exportDir)) {
      return reply.code(404).send({ error: 'Exports folder does not exist yet' });
    }

    if (targetPath.includes('"') || targetPath.includes('\0')) {
      return reply.code(400).send({ error: 'Invalid export path' });
    }

    try {
      const isFile = fs.statSync(targetPath).isFile();
      if (process.platform === 'win32') {
        const args = isFile ? [`/select,"${targetPath}"`] : [`"${targetPath}"`];
        const child = spawn('explorer.exe', args, {
          detached: true,
          stdio: 'ignore',
          shell: false,
          windowsVerbatimArguments: true,
        });
        child.unref();
      } else if (process.platform === 'darwin') {
        const args = isFile ? ['-R', targetPath] : [targetPath];
        const child = spawn('open', args, { detached: true, stdio: 'ignore', shell: false });
        child.unref();
      } else {
        const dirToOpen = isFile ? path.dirname(targetPath) : targetPath;
        const child = spawn('xdg-open', [dirToOpen], {
          detached: true,
          stdio: 'ignore',
          shell: false,
        });
        child.unref();
      }
      return { ok: true, path: targetPath, folder: isFile ? path.dirname(targetPath) : targetPath };
    } catch (err) {
      return reply.code(500).send({
        error: err instanceof Error ? err.message : 'Failed to open local folder',
      });
    }
  });
}
