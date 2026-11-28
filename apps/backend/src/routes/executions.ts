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
import { executionItemLogs, executions } from '../db/schema.js';
import {
  getExecutionDetail,
  inspectProdRiskDeep,
  runRegistry,
  startWorkflowExecution,
} from '../engine/executor.js';
import { generateExportReport } from '../services/excelService.js';

const ExecutionModeEnum = z.enum([
  'full',
  'run_to_node',
  'test_first_row',
  'retry_failed',
  'dry_run',
  'resume_incomplete',
]);

const RunExecutionBodySchema = z.object({
  workflowId: z.string().min(1),
  env: EnvTypeSchema.default('DEV'),
  mode: ExecutionModeEnum.default('full'),
  targetNodeId: z.string().optional(),
  parentExecutionId: z.string().optional(),
  confirmProd: z.boolean().optional().default(false),
  graphOverride: WorkflowGraphSchema.optional(),
});

const PatchItemBodySchema = z.object({
  mappedPayload: z.unknown().optional(),
  originalRow: z.record(z.unknown()).optional(),
});

function rowToSummary(row: typeof executions.$inferSelect): ExecutionSummary {
  return {
    id: row.id,
    workflowId: row.workflowId,
    workflowName: row.workflowName,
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

  app.get('/api/executions/:id/stream', async (req, reply) => {
    const { id } = req.params as { id: string };
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    const writeEvent = (ev: ExecutionStreamEvent) => {
      reply.raw.write(`data: ${JSON.stringify(ev)}\n\n`);
    };

    const handle = runRegistry.get(id);
    if (!handle) {
      const detail = await getExecutionDetail(ctx, id);
      if (detail) {
        writeEvent({ type: 'execution:finished', execution: detail });
      }
      reply.raw.end();
      return reply;
    }

    for (const ev of handle.events) {
      writeEvent(ev);
    }

    if (handle.finished) {
      reply.raw.end();
      return reply;
    }

    const onEvent = (ev: ExecutionStreamEvent) => {
      writeEvent(ev);
      if (ev.type === 'execution:finished') {
        handle.emitter.off('event', onEvent);
        reply.raw.end();
      }
    };

    handle.emitter.on('event', onEvent);
    req.raw.on('close', () => {
      handle.emitter.off('event', onEvent);
    });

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
    const q = req.query as { workflowId?: string; env?: string; status?: string; limit?: string };
    const limit = Math.min(200, Math.max(1, Number(q.limit ?? 50)));
    const rows = await ctx.db
      .select()
      .from(executions)
      .orderBy(desc(executions.startedAt))
      .all();

    const filtered = rows
      .filter((r) => !q.workflowId || r.workflowId === q.workflowId)
      .filter((r) => !q.env || r.env === q.env)
      .filter((r) => !q.status || r.status === q.status)
      .slice(0, limit);

    return { items: filtered.map(rowToSummary) };
  });

  app.get('/api/executions/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const detail = await getExecutionDetail(ctx, id);
    if (!detail) return reply.code(404).send({ error: 'Execution not found' });
    return { item: detail };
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

    await ctx.db
      .update(executionItemLogs)
      .set({
        mappedPayloadJson:
          parsed.data.mappedPayload !== undefined
            ? JSON.stringify(parsed.data.mappedPayload)
            : existing.mappedPayloadJson,
        originalRowJson:
          parsed.data.originalRow !== undefined
            ? JSON.stringify(parsed.data.originalRow)
            : existing.originalRowJson,
      })
      .where(eq(executionItemLogs.id, itemId))
      .run();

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
      },
    };
  });

  app.get('/api/executions/:id/export', async (req, reply) => {
    const { id } = req.params as { id: string };
    const q = req.query as { format?: 'xlsx' | 'csv' };
    const detail = await getExecutionDetail(ctx, id);
    if (!detail) return reply.code(404).send({ error: 'Execution not found' });

    const exportDir = path.join(ctx.dataDir, 'exports');
    let filePath: string | null = null;
    let fileName: string | null = detail.exportFileName;

    if (fileName && !q.format) {
      const candidate = path.join(exportDir, fileName);
      if (fs.existsSync(candidate)) filePath = candidate;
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
        : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

    reply.header('Content-Type', mime);
    reply.header('Content-Disposition', `attachment; filename="${encodeURIComponent(fileName!)}"`);
    return reply.send(fs.readFileSync(filePath));
  });
}
