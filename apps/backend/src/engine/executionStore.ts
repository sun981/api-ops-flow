import { and, asc, desc, eq, getTableColumns, gt, gte, inArray, or, sql as drizzleSql } from 'drizzle-orm';
import {
  buildExecutionFailureSummary,
  capNodeOutputForHydration,
  isExternalizedLoopOutput,
  type EnvType,
  type ExecutionDetail,
  type ExecutionDetailViewOptions,
  type ExecutionFailureSummary,
  type ExecutionItemLog,
  type ExecutionItemLogPage,
  type ExecutionItemLogPageQuery,
  type ExecutionItemPatch,
  type ExecutionMode,
  type ExecutionNodeOutputResponse,
  type ExecutionNodeRun,
  type ExecutionStepLog,
  type ExecutionSummary,
  type ItemStatus,
  type TriggerType,
} from '@api-ops/shared';
import type { DbContext } from '../db/index.js';
import { executionItemLogs, executionNodeRuns, executions, workflows } from '../db/schema.js';
import { listPatchesByExecutionId } from '../services/executionPatchService.js';

export const ITEM_LOG_PAGE_DEFAULT_LIMIT = 200;
export const ITEM_LOG_PAGE_MAX_LIMIT = 1000;
/** Threshold above which `outputs=capped` skips reading raw `output_json` from SQLite and uses `output_preview_json`. */
export const CAPPED_SQL_INLINE_THRESHOLD_BYTES = 64 * 1024;

export interface ReconstructedLoopItem extends ExecutionItemLog {
  extra: Record<string, unknown>;
}

export type ExecutionNodeOutputResult = ExecutionNodeOutputResponse;

export interface SavedLoopSourceRef {
  executionId: string;
  loopNodeId: string;
}

export type ExecutionRow = typeof executions.$inferSelect;
export type ExecutionNodeRunRow = typeof executionNodeRuns.$inferSelect;
export type ExecutionItemLogRow = typeof executionItemLogs.$inferSelect;

export interface ListExecutionsQuery {
  workflowId?: string;
  projectId?: string;
  env?: string;
  status?: string;
  limit?: number;
}

export type UpdateExecutionPatch = Partial<
  Pick<
    ExecutionRow,
    | 'status'
    | 'totalItems'
    | 'successCount'
    | 'failedCount'
    | 'skippedCount'
    | 'exportFileName'
    | 'error'
    | 'finishedAt'
  >
>;

export interface InsertNodeRunInput {
  id: string;
  executionId: string;
  nodeId: string;
  nodeType: ExecutionNodeRun['nodeType'];
  nodeLabel: string;
  status: ExecutionNodeRun['status'];
  itemCount: number;
  outputPreview?: unknown;
  output?: unknown;
  logs?: string[] | null;
  error?: string | null;
  startedAt: string;
  finishedAt?: string | null;
}

export interface UpdateNodeRunPatch {
  status?: ExecutionNodeRun['status'];
  itemCount?: number;
  outputPreview?: unknown;
  output?: unknown;
  logs?: string[] | null;
  error?: string | null;
  finishedAt?: string | null;
}

export function safeJsonStringify(val: unknown): string {
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

export function rowToExecutionSummary(
  row: ExecutionRow,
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

export function rowToExecutionNodeRun(n: ExecutionNodeRunRow): ExecutionNodeRun {
  const output = n.outputJson ? JSON.parse(n.outputJson) : null;
  const externalized = isExternalizedLoopOutput(output);
  return {
    id: n.id,
    executionId: n.executionId,
    nodeId: n.nodeId,
    nodeType: n.nodeType as ExecutionNodeRun['nodeType'],
    nodeLabel: n.nodeLabel,
    status: n.status as ExecutionNodeRun['status'],
    itemCount: n.itemCount,
    outputPreview: n.outputPreviewJson ? JSON.parse(n.outputPreviewJson) : null,
    output,
    ...(externalized ? { outputCapped: true } : {}),
    ...(n.logsJson ? { logs: JSON.parse(n.logsJson) as string[] } : {}),
    error: n.error,
    startedAt: n.startedAt,
    finishedAt: n.finishedAt,
  };
}

export function rowToExecutionItemLog(
  r: ExecutionItemLogRow,
  patches: ExecutionItemPatch[] | undefined
): ExecutionItemLog {
  return {
    id: r.id,
    executionId: r.executionId,
    loopNodeId: r.loopNodeId,
    itemIndex: r.itemIndex,
    status: r.status as ExecutionItemLog['status'],
    originalRow: r.originalRowJson ? JSON.parse(r.originalRowJson) : null,
    mappedPayload: r.mappedPayloadJson ? JSON.parse(r.mappedPayloadJson) : null,
    ...(patches && patches.length > 0
      ? {
          originalMappedPayload: patches[0].previousPayload,
          patches,
        }
      : {}),
    httpMethod: r.httpMethod,
    requestUrl: r.requestUrl,
    maskedHeaders: r.maskedHeadersJson ? JSON.parse(r.maskedHeadersJson) : null,
    requestBody: r.requestBodyJson ? JSON.parse(r.requestBodyJson) : null,
    httpStatus: r.httpStatus,
    responseBody: r.responseBodyJson ? JSON.parse(r.responseBodyJson) : null,
    errorMessage: r.errorMessage,
    durationMs: r.durationMs,
    steps: r.stepsJson ? (JSON.parse(r.stepsJson) as ExecutionStepLog[]) : undefined,
    ...(r.extraJson ? { extra: JSON.parse(r.extraJson) as Record<string, unknown> } : {}),
    createdAt: r.createdAt,
  };
}

export async function getExecutionRow(
  ctx: DbContext,
  executionId: string
): Promise<ExecutionRow | undefined> {
  return ctx.db.select().from(executions).where(eq(executions.id, executionId)).get();
}

export async function getExecutionSummary(
  ctx: DbContext,
  executionId: string
): Promise<ExecutionSummary | null> {
  const row = await getExecutionRow(ctx, executionId);
  return row ? rowToExecutionSummary(row) : null;
}

export async function listExecutions(
  ctx: DbContext,
  query: ListExecutionsQuery = {}
): Promise<ExecutionSummary[]> {
  const limit = Math.min(200, Math.max(1, Number(query.limit ?? 50)));
  const [rows, wfRows] = await Promise.all([
    ctx.db.select().from(executions).orderBy(desc(executions.startedAt)).all(),
    ctx.db.select({ id: workflows.id, projectId: workflows.projectId }).from(workflows).all(),
  ]);

  const projectIdByWorkflowId = new Map<string, string | null>(
    wfRows.map((w) => [w.id, w.projectId ?? null])
  );

  const filtered = rows
    .filter((r) => !query.workflowId || r.workflowId === query.workflowId)
    .filter((r) => {
      if (!query.projectId || query.projectId === '__all__') return true;
      const projId = projectIdByWorkflowId.get(r.workflowId) ?? null;
      if (query.projectId === '__unassigned__') return !projId;
      return projId === query.projectId;
    })
    .filter((r) => !query.env || r.env === query.env)
    .filter((r) => !query.status || r.status === query.status)
    .slice(0, limit);

  return filtered.map((r) => rowToExecutionSummary(r, projectIdByWorkflowId));
}

export async function insertExecutionRecord(
  ctx: DbContext,
  summary: ExecutionSummary
): Promise<void> {
  await ctx.db
    .insert(executions)
    .values({
      id: summary.id,
      workflowId: summary.workflowId,
      workflowName: summary.workflowName,
      env: summary.env,
      mode: summary.mode,
      targetNodeId: summary.targetNodeId,
      parentExecutionId: summary.parentExecutionId,
      triggeredBy: summary.triggeredBy ?? 'human',
      triggerType: summary.triggerType ?? 'manual',
      status: summary.status,
      totalItems: summary.totalItems,
      successCount: summary.successCount,
      failedCount: summary.failedCount,
      skippedCount: summary.skippedCount,
      exportFileName: summary.exportFileName,
      error: summary.error,
      startedAt: summary.startedAt,
      finishedAt: summary.finishedAt,
    })
    .run();
}

export async function updateExecutionRecord(
  ctx: DbContext,
  executionId: string,
  patch: UpdateExecutionPatch
): Promise<void> {
  await ctx.db.update(executions).set(patch).where(eq(executions.id, executionId)).run();
}

export async function insertNodeRun(
  ctx: DbContext,
  input: InsertNodeRunInput
): Promise<{ outputBytes: number | null }> {
  const values: typeof executionNodeRuns.$inferInsert = {
    id: input.id,
    executionId: input.executionId,
    nodeId: input.nodeId,
    nodeType: input.nodeType,
    nodeLabel: input.nodeLabel,
    status: input.status,
    itemCount: input.itemCount,
    startedAt: input.startedAt,
  };
  let outputBytes: number | null = null;
  if ('outputPreview' in input) {
    values.outputPreviewJson = safeJsonStringify(input.outputPreview);
  }
  if ('output' in input) {
    const serialized = safeJsonStringify(input.output);
    values.outputJson = serialized;
    outputBytes = Buffer.byteLength(serialized, 'utf8');
  }
  if ('logs' in input) {
    values.logsJson = input.logs ? safeJsonStringify(input.logs) : null;
  }
  if ('error' in input) {
    values.error = input.error ?? null;
  }
  if ('finishedAt' in input) {
    values.finishedAt = input.finishedAt ?? null;
  }
  await ctx.db.insert(executionNodeRuns).values(values).run();
  return { outputBytes };
}

export async function updateNodeRun(
  ctx: DbContext,
  nodeRunId: string,
  patch: UpdateNodeRunPatch
): Promise<{ outputBytes: number | null }> {
  const values: Partial<typeof executionNodeRuns.$inferInsert> = {};
  let outputBytes: number | null = null;
  if ('status' in patch && patch.status !== undefined) values.status = patch.status;
  if ('itemCount' in patch && patch.itemCount !== undefined) values.itemCount = patch.itemCount;
  if ('outputPreview' in patch) values.outputPreviewJson = safeJsonStringify(patch.outputPreview);
  if ('output' in patch) {
    const serialized = safeJsonStringify(patch.output);
    values.outputJson = serialized;
    outputBytes = Buffer.byteLength(serialized, 'utf8');
  }
  if ('logs' in patch) values.logsJson = patch.logs ? safeJsonStringify(patch.logs) : null;
  if ('error' in patch) values.error = patch.error ?? null;
  if ('finishedAt' in patch) values.finishedAt = patch.finishedAt ?? null;
  await ctx.db.update(executionNodeRuns).set(values).where(eq(executionNodeRuns.id, nodeRunId)).run();
  return { outputBytes };
}

export type ExecutionNodeRunRowWithBytes = ExecutionNodeRunRow & {
  outputFullBytes?: number | null;
};

export async function listExecutionNodeRunRows(
  ctx: DbContext,
  executionId: string,
  options: { includeOutputs?: boolean; outputMode?: 'full' | 'capped' | 'none' } = {}
): Promise<ExecutionNodeRunRowWithBytes[]> {
  const mode = options.outputMode ?? (options.includeOutputs === false ? 'none' : 'full');
  if (mode === 'full') {
    return ctx.db
      .select()
      .from(executionNodeRuns)
      .where(eq(executionNodeRuns.executionId, executionId))
      .all();
  }
  if (mode === 'capped') {
    return ctx.db
      .select({
        id: executionNodeRuns.id,
        executionId: executionNodeRuns.executionId,
        nodeId: executionNodeRuns.nodeId,
        nodeType: executionNodeRuns.nodeType,
        nodeLabel: executionNodeRuns.nodeLabel,
        status: executionNodeRuns.status,
        itemCount: executionNodeRuns.itemCount,
        outputPreviewJson: executionNodeRuns.outputPreviewJson,
        outputJson: drizzleSql<string | null>`CASE WHEN length(CAST(${executionNodeRuns.outputJson} AS BLOB)) <= ${CAPPED_SQL_INLINE_THRESHOLD_BYTES} THEN ${executionNodeRuns.outputJson} ELSE NULL END`,
        outputFullBytes: drizzleSql<number | null>`length(CAST(${executionNodeRuns.outputJson} AS BLOB))`,
        logsJson: executionNodeRuns.logsJson,
        error: executionNodeRuns.error,
        startedAt: executionNodeRuns.startedAt,
        finishedAt: executionNodeRuns.finishedAt,
      })
      .from(executionNodeRuns)
      .where(eq(executionNodeRuns.executionId, executionId))
      .all();
  }
  return ctx.db
    .select({
      id: executionNodeRuns.id,
      executionId: executionNodeRuns.executionId,
      nodeId: executionNodeRuns.nodeId,
      nodeType: executionNodeRuns.nodeType,
      nodeLabel: executionNodeRuns.nodeLabel,
      status: executionNodeRuns.status,
      itemCount: executionNodeRuns.itemCount,
      outputPreviewJson: executionNodeRuns.outputPreviewJson,
      outputJson: drizzleSql<string | null>`NULL`,
      logsJson: executionNodeRuns.logsJson,
      error: executionNodeRuns.error,
      startedAt: executionNodeRuns.startedAt,
      finishedAt: executionNodeRuns.finishedAt,
    })
    .from(executionNodeRuns)
    .where(eq(executionNodeRuns.executionId, executionId))
    .all();
}

export async function insertItemLog(ctx: DbContext, item: ExecutionItemLog): Promise<void> {
  await ctx.db
    .insert(executionItemLogs)
    .values({
      id: item.id,
      executionId: item.executionId,
      loopNodeId: item.loopNodeId,
      itemIndex: item.itemIndex,
      status: item.status,
      originalRowJson: item.originalRow ? safeJsonStringify(item.originalRow) : null,
      mappedPayloadJson:
        item.mappedPayload !== undefined ? safeJsonStringify(item.mappedPayload) : null,
      httpMethod: item.httpMethod,
      requestUrl: item.requestUrl,
      maskedHeadersJson: item.maskedHeaders ? safeJsonStringify(item.maskedHeaders) : null,
      requestBodyJson: item.requestBody !== undefined ? safeJsonStringify(item.requestBody) : null,
      httpStatus: item.httpStatus,
      responseBodyJson:
        item.responseBody !== undefined ? safeJsonStringify(item.responseBody) : null,
      errorMessage: item.errorMessage,
      durationMs: item.durationMs,
      stepsJson: item.steps && item.steps.length > 0 ? safeJsonStringify(item.steps) : null,
      extraJson:
        item.extra && Object.keys(item.extra).length > 0 ? safeJsonStringify(item.extra) : null,
      createdAt: item.createdAt,
    })
    .run();
}

/**
 * Pure helper that converts raw `execution_item_logs` rows for a loop into the exact
 * `collectedResults` item shape (`{ ...itemLog, extra }`), ordered deterministically by
 * `(itemIndex, createdAt)` with in-place retry deduplication (latest attempt per `itemIndex`).
 */
export function buildReconstructedLoopItemsFromRows(
  rows: ExecutionItemLogRow[],
  patchesByItemId?: Map<string, ExecutionItemPatch[]>
): ReconstructedLoopItem[] {
  const indexed = rows.map((row, order) => ({ row, order }));
  indexed.sort(
    (a, b) =>
      a.row.itemIndex - b.row.itemIndex ||
      a.row.createdAt.localeCompare(b.row.createdAt) ||
      a.order - b.order
  );
  const latestByIndex = new Map<number, ExecutionItemLogRow>();
  for (const { row } of indexed) {
    latestByIndex.set(row.itemIndex, row);
  }
  const result: ReconstructedLoopItem[] = [];
  for (const row of latestByIndex.values()) {
    const item = rowToExecutionItemLog(row, patchesByItemId?.get(row.id));
    result.push({
      ...item,
      extra: item.extra ?? {},
    });
  }
  return result;
}

/**
 * Reconstructs a depth-0 loop node's full `items` array (including Merge `extra` from `extra_json`)
 * directly from `execution_item_logs` in deterministic `(item_index, created_at)` order.
 */
export async function reconstructLoopItemsFromItemLogs(
  ctx: DbContext,
  executionId: string,
  loopNodeId: string,
  options: {
    includePatches?: boolean;
    preloadedRows?: ExecutionItemLogRow[];
    patchesByItemId?: Map<string, ExecutionItemPatch[]>;
  } = {}
): Promise<ReconstructedLoopItem[]> {
  const rows = options.preloadedRows
    ? options.preloadedRows.filter(
        (r) => r.executionId === executionId && r.loopNodeId === loopNodeId
      )
    : await ctx.db
        .select()
        .from(executionItemLogs)
        .where(
          and(
            eq(executionItemLogs.executionId, executionId),
            eq(executionItemLogs.loopNodeId, loopNodeId)
          )
        )
        .orderBy(
          asc(executionItemLogs.itemIndex),
          asc(executionItemLogs.createdAt),
          asc(drizzleSql`rowid`)
        )
        .all();

  let patchesByItemId = options.patchesByItemId;
  if (!patchesByItemId && options.includePatches && rows.length > 0) {
    patchesByItemId = await listPatchesByExecutionId(ctx, executionId);
  }
  return buildReconstructedLoopItemsFromRows(rows, patchesByItemId);
}

/**
 * Transparently hydrates an externalized loop output (`_itemsExternalized: true`) back to its full
 * in-memory shape (`{ ...summary, items }`) using `execution_item_logs` (+ `extra_json`).
 * Non-externalized / legacy outputs are returned untouched.
 */
export async function hydrateLoopOutputIfExternalized(
  ctx: DbContext,
  output: unknown,
  options: {
    fallbackExecutionId?: string;
    fallbackLoopNodeId?: string;
    includePatches?: boolean;
    preloadedRows?: ExecutionItemLogRow[];
    preloadedExecutionIds?: ReadonlySet<string>;
    patchesByItemId?: Map<string, ExecutionItemPatch[]>;
  } = {}
): Promise<unknown> {
  if (!isExternalizedLoopOutput(output)) return output;
  const targetExecutionId = output._executionId || options.fallbackExecutionId;
  const targetLoopNodeId = output._loopNodeId || options.fallbackLoopNodeId;
  if (!targetExecutionId || !targetLoopNodeId) return output;

  const canUsePreloaded =
    Boolean(options.preloadedRows) &&
    (options.preloadedExecutionIds
      ? options.preloadedExecutionIds.has(targetExecutionId)
      : options.preloadedRows!.some((r) => r.executionId === targetExecutionId));

  const items = await reconstructLoopItemsFromItemLogs(ctx, targetExecutionId, targetLoopNodeId, {
    includePatches: options.includePatches,
    preloadedRows: canUsePreloaded ? options.preloadedRows : undefined,
    patchesByItemId: canUsePreloaded ? options.patchesByItemId : undefined,
  });

  const {
    _itemsExternalized: _ext,
    _executionId: _exec,
    _loopNodeId: _loop,
    _totalItems: _tot,
    _previewCount: _prev,
    ...rest
  } = output;

  return {
    ...rest,
    items,
  };
}

/**
 * Returns the full output for a single node run (reconstructing full `items` + `extra` from
 * `execution_item_logs` when the stored loop `output_json` is externalized).
 * Returns `null` if the execution or node run does not exist.
 */
export async function getExecutionNodeOutput(
  ctx: DbContext,
  executionId: string,
  nodeId: string
): Promise<ExecutionNodeOutputResult | null> {
  const row = await ctx.db
    .select()
    .from(executionNodeRuns)
    .where(and(eq(executionNodeRuns.executionId, executionId), eq(executionNodeRuns.nodeId, nodeId)))
    .orderBy(desc(executionNodeRuns.startedAt))
    .get();
  if (!row) return null;

  if (!row.outputJson) {
    return {
      nodeId: row.nodeId,
      executionId: row.executionId,
      output: null,
      outputFullBytes: 0,
    };
  }

  const parsed = JSON.parse(row.outputJson) as unknown;
  if (isExternalizedLoopOutput(parsed)) {
    const hydrated = await hydrateLoopOutputIfExternalized(ctx, parsed, {
      fallbackExecutionId: row.executionId,
      fallbackLoopNodeId: row.nodeId,
      includePatches: true,
    });
    const outputFullBytes = Buffer.byteLength(safeJsonStringify(hydrated), 'utf8');
    return {
      nodeId: row.nodeId,
      executionId: row.executionId,
      output: hydrated,
      outputFullBytes,
    };
  }

  return {
    nodeId: row.nodeId,
    executionId: row.executionId,
    output: parsed,
    outputFullBytes: Buffer.byteLength(row.outputJson, 'utf8'),
  };
}

export async function getExecutionItemLogRowById(
  ctx: DbContext,
  itemId: string
): Promise<ExecutionItemLogRow | undefined> {
  return ctx.db
    .select()
    .from(executionItemLogs)
    .where(eq(executionItemLogs.id, itemId))
    .get();
}

/** Default page size for {@link iterateExecutionItemLogPages}. */
export const ITEM_LOG_EXPORT_PAGE_SIZE = 1000;

/**
 * Issue #8 Stage 2: reads one execution's item logs page by page in export order, `item_index`
 * then insertion order (`rowid`). Every attempt is returned (in-place retries are not
 * deduplicated), across every loop and top-level HTTP/DB/custom node, with the values as stored,
 * so items patched mid-run come back patched. Each page is a keyset range scan on
 * `idx_item_logs_execution (execution_id, item_index)`, whose entries carry the rowid.
 */
export async function* iterateExecutionItemLogPages(
  ctx: DbContext,
  executionId: string,
  pageSize: number = ITEM_LOG_EXPORT_PAGE_SIZE
): AsyncGenerator<ExecutionItemLog[]> {
  const limit = Math.max(1, Math.floor(pageSize));
  let cursor: { itemIndex: number; rowid: number } | null = null;
  for (;;) {
    const rows: Array<ExecutionItemLogRow & { rowid: number }> = await ctx.db
      .select({ ...getTableColumns(executionItemLogs), rowid: drizzleSql<number>`rowid` })
      .from(executionItemLogs)
      .where(
        cursor
          ? // Written as `item_index >= c AND (item_index > c OR rowid > r)` so SQLite seeks the
            // index range instead of rescanning the execution's entries on every page.
            and(
              eq(executionItemLogs.executionId, executionId),
              gte(executionItemLogs.itemIndex, cursor.itemIndex),
              or(
                gt(executionItemLogs.itemIndex, cursor.itemIndex),
                gt(drizzleSql`rowid`, cursor.rowid)
              )
            )
          : eq(executionItemLogs.executionId, executionId)
      )
      .orderBy(asc(executionItemLogs.itemIndex), asc(drizzleSql`rowid`))
      .limit(limit)
      .all();
    if (rows.length === 0) return;
    const last = rows[rows.length - 1];
    cursor = { itemIndex: last.itemIndex, rowid: Number(last.rowid) };
    yield rows.map(({ rowid: _rowid, ...row }) => rowToExecutionItemLog(row, undefined));
    if (rows.length < limit) return;
  }
}

/**
 * Issue #8 step 5: a depth-0 loop's full `items` (as {@link reconstructLoopItemsFromItemLogs}
 * builds them: latest attempt per `itemIndex`, `extra` defaulted to `{}`, in `itemIndex` order)
 * read page by page, so a bulk `upstream_items` export never holds them all. Pages follow
 * `idx_item_logs_exec_loop` (`item_index`, `created_at`, then `rowid`); the last row of each
 * `itemIndex` group is carried across page boundaries until the group ends.
 */
export async function* iterateLoopItemPages(
  ctx: DbContext,
  executionId: string,
  loopNodeId: string,
  pageSize: number = ITEM_LOG_EXPORT_PAGE_SIZE
): AsyncGenerator<ReconstructedLoopItem[]> {
  const limit = Math.max(1, Math.floor(pageSize));
  const toItem = (row: ExecutionItemLogRow): ReconstructedLoopItem => {
    const item = rowToExecutionItemLog(row, undefined);
    return { ...item, extra: item.extra ?? {} };
  };
  let cursor: { itemIndex: number; createdAt: string; rowid: number } | null = null;
  let carry: ExecutionItemLogRow | null = null;
  for (;;) {
    const rows: Array<ExecutionItemLogRow & { rowid: number }> = await ctx.db
      .select({ ...getTableColumns(executionItemLogs), rowid: drizzleSql<number>`rowid` })
      .from(executionItemLogs)
      .where(
        cursor
          ? and(
              eq(executionItemLogs.executionId, executionId),
              eq(executionItemLogs.loopNodeId, loopNodeId),
              gte(executionItemLogs.itemIndex, cursor.itemIndex),
              or(
                gt(executionItemLogs.itemIndex, cursor.itemIndex),
                gt(executionItemLogs.createdAt, cursor.createdAt),
                and(
                  eq(executionItemLogs.createdAt, cursor.createdAt),
                  gt(drizzleSql`rowid`, cursor.rowid)
                )
              )
            )
          : and(
              eq(executionItemLogs.executionId, executionId),
              eq(executionItemLogs.loopNodeId, loopNodeId)
            )
      )
      .orderBy(
        asc(executionItemLogs.itemIndex),
        asc(executionItemLogs.createdAt),
        asc(drizzleSql`rowid`)
      )
      .limit(limit)
      .all();
    const out: ReconstructedLoopItem[] = [];
    for (const { rowid: _rowid, ...row } of rows) {
      if (carry && carry.itemIndex !== row.itemIndex) out.push(toItem(carry));
      carry = row;
    }
    if (rows.length > 0) {
      const last = rows[rows.length - 1];
      cursor = { itemIndex: last.itemIndex, createdAt: last.createdAt, rowid: Number(last.rowid) };
    }
    if (rows.length < limit) {
      if (carry) out.push(toItem(carry));
      if (out.length > 0) yield out;
      return;
    }
    if (out.length > 0) yield out;
  }
}

export async function listExecutionItemLogRowsByExecutionIds(
  ctx: DbContext,
  executionIds: string[]
): Promise<ExecutionItemLogRow[]> {
  if (executionIds.length === 0) return [];
  if (executionIds.length === 1) {
    return ctx.db
      .select()
      .from(executionItemLogs)
      .where(eq(executionItemLogs.executionId, executionIds[0]))
      .all();
  }
  return ctx.db
    .select()
    .from(executionItemLogs)
    .where(inArray(executionItemLogs.executionId, executionIds))
    .all();
}

export async function collectAncestorExecutionIds(
  ctx: DbContext,
  startParentId: string,
  workflowId: string
): Promise<string[]> {
  const result: string[] = [];
  const visited = new Set<string>();
  let currId: string | null = startParentId;
  while (currId && !visited.has(currId) && result.length < 50) {
    visited.add(currId);
    const row = await ctx.db
      .select({
        id: executions.id,
        workflowId: executions.workflowId,
        parentExecutionId: executions.parentExecutionId,
      })
      .from(executions)
      .where(eq(executions.id, currId))
      .get();
    if (!row || row.workflowId !== workflowId) break;
    result.push(row.id);
    currId = row.parentExecutionId;
  }
  return result;
}

export async function loadRetryParentContext(
  ctx: DbContext,
  parentExecutionId: string
): Promise<{
  parentFailedTopNodeIds: Set<string>;
  savedParentNodeOutputs: Map<string, unknown>;
  savedParentLoopSources: Map<string, SavedLoopSourceRef>;
}> {
  const parentFailedTopNodeIds = new Set<string>();
  const savedParentNodeOutputs = new Map<string, unknown>();
  const savedParentLoopSources = new Map<string, SavedLoopSourceRef>();

  const [parentNodeRuns, parentItems] = await Promise.all([
    ctx.db
      .select()
      .from(executionNodeRuns)
      .where(eq(executionNodeRuns.executionId, parentExecutionId))
      .all(),
    ctx.db
      .select()
      .from(executionItemLogs)
      .where(eq(executionItemLogs.executionId, parentExecutionId))
      .all(),
  ]);

  const preloadedExecIds = new Set<string>([parentExecutionId]);

  for (const nr of parentNodeRuns) {
    if (nr.status === 'failed') parentFailedTopNodeIds.add(nr.nodeId);
    if (nr.outputJson) {
      try {
        const parsed = JSON.parse(nr.outputJson) as unknown;
        if (isExternalizedLoopOutput(parsed)) {
          const sourceExecId = parsed._executionId || nr.executionId;
          const sourceLoopId = parsed._loopNodeId || nr.nodeId;
          savedParentLoopSources.set(nr.nodeId, {
            executionId: sourceExecId,
            loopNodeId: sourceLoopId,
          });
          const hydrated = await hydrateLoopOutputIfExternalized(ctx, parsed, {
            fallbackExecutionId: nr.executionId,
            fallbackLoopNodeId: nr.nodeId,
            preloadedRows: parentItems,
            preloadedExecutionIds: preloadedExecIds,
          });
          savedParentNodeOutputs.set(nr.nodeId, hydrated);
        } else {
          savedParentNodeOutputs.set(nr.nodeId, parsed);
        }
      } catch {
        // ignore malformed JSON
      }
    }
  }
  for (const it of parentItems) {
    if (it.status === 'failed') parentFailedTopNodeIds.add(it.loopNodeId);
  }

  return { parentFailedTopNodeIds, savedParentNodeOutputs, savedParentLoopSources };
}

export async function loadResumeAncestorContext(
  ctx: DbContext,
  ancestorExecutionIds: string[]
): Promise<{
  ancestorSucceededTopNodeIds: Set<string>;
  savedParentNodeOutputs: Map<string, unknown>;
  savedParentLoopSources: Map<string, SavedLoopSourceRef>;
}> {
  const ancestorSucceededTopNodeIds = new Set<string>();
  const savedParentNodeOutputs = new Map<string, unknown>();
  const savedParentLoopSources = new Map<string, SavedLoopSourceRef>();
  if (ancestorExecutionIds.length === 0) {
    return { ancestorSucceededTopNodeIds, savedParentNodeOutputs, savedParentLoopSources };
  }

  const [ancNodeRuns, ancItems] = await Promise.all([
    ctx.db
      .select()
      .from(executionNodeRuns)
      .where(inArray(executionNodeRuns.executionId, ancestorExecutionIds))
      .all(),
    ctx.db
      .select()
      .from(executionItemLogs)
      .where(inArray(executionItemLogs.executionId, ancestorExecutionIds))
      .all(),
  ]);

  const preloadedExecIds = new Set<string>(ancestorExecutionIds);
  const itemStatusesByExecNode = new Map<string, Set<string>>();
  for (const it of ancItems) {
    const key = `${it.executionId}::${it.loopNodeId}`;
    const set = itemStatusesByExecNode.get(key) ?? new Set<string>();
    set.add(it.status);
    itemStatusesByExecNode.set(key, set);
  }

  // Process ancestors newest-first (ancestorExecutionIds[0] is direct parent)
  for (const ancId of ancestorExecutionIds) {
    for (const nr of ancNodeRuns) {
      if (nr.executionId !== ancId) continue;
      let parsedOut: unknown = undefined;
      let loopSourceRef: SavedLoopSourceRef | undefined = undefined;
      if (nr.outputJson) {
        try {
          const rawParsed = JSON.parse(nr.outputJson) as unknown;
          if (isExternalizedLoopOutput(rawParsed)) {
            loopSourceRef = {
              executionId: rawParsed._executionId || nr.executionId,
              loopNodeId: rawParsed._loopNodeId || nr.nodeId,
            };
            parsedOut = await hydrateLoopOutputIfExternalized(ctx, rawParsed, {
              fallbackExecutionId: nr.executionId,
              fallbackLoopNodeId: nr.nodeId,
              preloadedRows: ancItems,
              preloadedExecutionIds: preloadedExecIds,
            });
          } else {
            parsedOut = rawParsed;
          }
        } catch {
          // ignore
        }
      }
      if (!savedParentNodeOutputs.has(nr.nodeId) && parsedOut !== undefined) {
        savedParentNodeOutputs.set(nr.nodeId, parsedOut);
        if (loopSourceRef) savedParentLoopSources.set(nr.nodeId, loopSourceRef);
      }
      const itemStatuses = itemStatusesByExecNode.get(`${ancId}::${nr.nodeId}`);
      const hasSuccessItem = Boolean(itemStatuses?.has('success'));
      const hasBadItem = Boolean(itemStatuses?.has('failed') || itemStatuses?.has('stopped'));
      const outNotFailed =
        !parsedOut ||
        typeof parsedOut !== 'object' ||
        (parsedOut as { ok?: unknown }).ok !== false;
      if (hasSuccessItem || (nr.status === 'success' && !hasBadItem && outNotFailed)) {
        ancestorSucceededTopNodeIds.add(nr.nodeId);
        if (parsedOut !== undefined) {
          savedParentNodeOutputs.set(nr.nodeId, parsedOut);
          if (loopSourceRef) savedParentLoopSources.set(nr.nodeId, loopSourceRef);
        }
      }
    }
  }

  return { ancestorSucceededTopNodeIds, savedParentNodeOutputs, savedParentLoopSources };
}

/**
 * One page of an execution's item logs (same ordering as `getExecutionDetail`: itemIndex, then createdAt),
 * optionally filtered by status, plus per-status counts over ALL item logs of the execution.
 * Lets the Drawer / Audit Logs show bulk runs without loading every row (20k rows ≈ 60 MB of JSON).
 * Returns null when the execution does not exist.
 */
export async function listExecutionItemLogs(
  ctx: DbContext,
  executionId: string,
  query: ExecutionItemLogPageQuery = {}
): Promise<ExecutionItemLogPage | null> {
  const execRow = await ctx.db
    .select({ id: executions.id })
    .from(executions)
    .where(eq(executions.id, executionId))
    .get();
  if (!execRow) return null;

  const offset = Math.max(0, Math.floor(query.offset ?? 0));
  const limit = Math.min(
    ITEM_LOG_PAGE_MAX_LIMIT,
    Math.max(1, Math.floor(query.limit ?? ITEM_LOG_PAGE_DEFAULT_LIMIT))
  );
  const where = query.status
    ? and(eq(executionItemLogs.executionId, executionId), eq(executionItemLogs.status, query.status))
    : eq(executionItemLogs.executionId, executionId);

  const [countRows, pageRows] = await Promise.all([
    ctx.db
      .select({ status: executionItemLogs.status, n: drizzleSql<number>`count(*)` })
      .from(executionItemLogs)
      .where(eq(executionItemLogs.executionId, executionId))
      .groupBy(executionItemLogs.status)
      .all(),
    ctx.db
      .select()
      .from(executionItemLogs)
      .where(where)
      .orderBy(asc(executionItemLogs.itemIndex), asc(executionItemLogs.createdAt))
      .limit(limit)
      .offset(offset)
      .all(),
  ]);

  const statusCounts: Partial<Record<ItemStatus, number>> = {};
  let totalAll = 0;
  for (const c of countRows) {
    const n = Number(c.n) || 0;
    statusCounts[c.status as ItemStatus] = n;
    totalAll += n;
  }
  const total = query.status ? (statusCounts[query.status] ?? 0) : totalAll;

  const patchesByItemId =
    pageRows.length > 0 ? await listPatchesByExecutionId(ctx, executionId) : new Map();

  return {
    items: pageRows.map((r) => rowToExecutionItemLog(r, patchesByItemId.get(r.id))),
    total,
    totalAll,
    offset,
    limit,
    statusCounts,
  };
}

async function buildCappedExecutionNodeRun(
  ctx: DbContext,
  n: ExecutionNodeRunRowWithBytes
): Promise<ExecutionNodeRun> {
  const rawPreview = n.outputPreviewJson ? JSON.parse(n.outputPreviewJson) : null;
  const cappedPreviewRes =
    rawPreview !== null ? capNodeOutputForHydration(rawPreview, { maxBytes: 16 * 1024 }) : null;
  const outputPreview = cappedPreviewRes ? cappedPreviewRes.output : null;
  const fullBytes = typeof n.outputFullBytes === 'number' ? n.outputFullBytes : null;

  let output: unknown = null;
  let outputCapped = false;
  let outputFullBytes: number | undefined = undefined;

  if (n.outputJson !== null) {
    // Small stored output_json (<= CAPPED_SQL_INLINE_THRESHOLD_BYTES)
    const parsed = JSON.parse(n.outputJson) as unknown;
    const isExt = isExternalizedLoopOutput(parsed);
    const cappedRes = capNodeOutputForHydration(parsed);
    output = cappedRes.output;
    outputCapped = cappedRes.capped || isExt;
    if (outputCapped && !isExt && fullBytes !== null) {
      outputFullBytes = fullBytes;
    }
  } else if (fullBytes !== null && fullBytes > 0) {
    // Huge output_json skipped in SQLite — derive bounded output from output_preview_json
    outputCapped = true;
    outputFullBytes = fullBytes;
    if (rawPreview !== null) {
      const fromPreview = capNodeOutputForHydration(rawPreview, { stripPreviewTotalKeys: true });
      output = fromPreview.output;
    } else {
      // Fallback for synthetic/legacy rows with output_json > 64KB and NULL output_preview_json
      const rawRow = await ctx.db
        .select({ outputJson: executionNodeRuns.outputJson })
        .from(executionNodeRuns)
        .where(eq(executionNodeRuns.id, n.id))
        .get();
      if (rawRow?.outputJson) {
        const parsed = JSON.parse(rawRow.outputJson) as unknown;
        const isExt = isExternalizedLoopOutput(parsed);
        output = capNodeOutputForHydration(parsed).output;
        if (isExt) outputFullBytes = undefined;
      }
    }
  }

  return {
    id: n.id,
    executionId: n.executionId,
    nodeId: n.nodeId,
    nodeType: n.nodeType as ExecutionNodeRun['nodeType'],
    nodeLabel: n.nodeLabel,
    status: n.status as ExecutionNodeRun['status'],
    itemCount: n.itemCount,
    outputPreview,
    output,
    ...(outputCapped ? { outputCapped: true } : {}),
    ...(outputFullBytes !== undefined ? { outputFullBytes } : {}),
    ...(n.logsJson ? { logs: JSON.parse(n.logsJson) as string[] } : {}),
    error: n.error,
    startedAt: n.startedAt,
    finishedAt: n.finishedAt,
  };
}

export async function getExecutionDetail(
  ctx: DbContext,
  executionId: string,
  view: ExecutionDetailViewOptions = {}
): Promise<ExecutionDetail | null> {
  const includeItems = view.items !== 'none';
  const outputMode: 'full' | 'capped' | 'none' = view.outputs ?? 'full';
  const execRow = await getExecutionRow(ctx, executionId);
  if (!execRow) return null;

  const [nodeRows, itemRows, patchesByItemId] = await Promise.all([
    listExecutionNodeRunRows(ctx, executionId, { outputMode }),
    includeItems
      ? ctx.db
          .select()
          .from(executionItemLogs)
          .where(eq(executionItemLogs.executionId, executionId))
          .all()
      : Promise.resolve([] as ExecutionItemLogRow[]),
    includeItems
      ? listPatchesByExecutionId(ctx, executionId)
      : Promise.resolve(new Map() as Awaited<ReturnType<typeof listPatchesByExecutionId>>),
  ]);

  const nodeRuns: ExecutionNodeRun[] =
    outputMode === 'capped'
      ? await Promise.all(nodeRows.map((nr) => buildCappedExecutionNodeRun(ctx, nr)))
      : nodeRows.map(rowToExecutionNodeRun);

  const itemLogs: ExecutionItemLog[] = itemRows
    .sort((a, b) => a.itemIndex - b.itemIndex || a.createdAt.localeCompare(b.createdAt))
    .map((r) => rowToExecutionItemLog(r, patchesByItemId.get(r.id)));

  return {
    id: execRow.id,
    workflowId: execRow.workflowId,
    workflowName: execRow.workflowName,
    env: execRow.env as EnvType,
    mode: execRow.mode as ExecutionMode,
    targetNodeId: execRow.targetNodeId,
    parentExecutionId: execRow.parentExecutionId,
    triggeredBy: execRow.triggeredBy,
    triggerType: (execRow.triggerType || 'manual') as TriggerType,
    status: execRow.status as ExecutionDetail['status'],
    totalItems: execRow.totalItems,
    successCount: execRow.successCount,
    failedCount: execRow.failedCount,
    skippedCount: execRow.skippedCount,
    exportFileName: execRow.exportFileName,
    error: execRow.error,
    startedAt: execRow.startedAt,
    finishedAt: execRow.finishedAt,
    nodeRuns,
    itemLogs,
    ...(includeItems ? {} : { itemLogsOmitted: true }),
    ...(outputMode === 'none' ? { nodeOutputsOmitted: true } : {}),
    ...(outputMode === 'capped' ? { nodeOutputsCapped: true } : {}),
  };
}

export async function getExecutionFailureSummary(
  ctx: DbContext,
  executionId: string,
  options: {
    forbidProd?: boolean;
    sampleSize?: number;
    maxItemIdsPerGroup?: number;
  } = {}
): Promise<ExecutionFailureSummary> {
  const detail = await getExecutionDetail(ctx, executionId);
  if (!detail) {
    throw new Error(`Execution "${executionId}" not found`);
  }
  if (options.forbidProd && detail.env === 'PROD') {
    throw new Error('MCP security guardrail: Cannot inspect PROD execution failures via MCP.');
  }
  return buildExecutionFailureSummary(detail, {
    sampleSize: options.sampleSize,
    maxItemIdsPerGroup: options.maxItemIdsPerGroup,
  });
}
