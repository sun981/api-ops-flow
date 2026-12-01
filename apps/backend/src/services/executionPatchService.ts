import { asc, eq, inArray } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import {
  applyPatchSetFields,
  computeChangedPayloadPaths,
  type EnvType,
  type ExecutionItemPatch,
} from '@api-ops/shared';
import type { DbContext } from '../db/index.js';
import { executionItemLogs, executionItemPatches, executions } from '../db/schema.js';

export interface SingleItemPatchInput {
  itemId: string;
  mappedPayload?: unknown;
  setFields?: Record<string, unknown>;
  originalRow?: Record<string, unknown>;
  reason?: string;
}

export interface BatchPatchExecutionItemsParams {
  executionId: string;
  patches: SingleItemPatchInput[];
  defaultReason?: string;
  requireReason: boolean;
  forbidProd: boolean;
  forbidSucceededItems?: boolean;
  patchedBy: string;
  actorType: 'mcp' | 'human';
}

export interface BatchPatchExecutionItemsResult {
  executionId: string;
  env: EnvType;
  patchedCount: number;
  items: ExecutionItemPatch[];
}

function safeJsonParse(raw: string | null | undefined, fallback: unknown = null): unknown {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export async function listPatchesByExecutionId(
  ctx: DbContext,
  executionId: string
): Promise<Map<string, ExecutionItemPatch[]>> {
  const rows = await ctx.db
    .select()
    .from(executionItemPatches)
    .where(eq(executionItemPatches.executionId, executionId))
    .orderBy(asc(executionItemPatches.createdAt))
    .all();

  const map = new Map<string, ExecutionItemPatch[]>();
  for (const r of rows) {
    const patch: ExecutionItemPatch = {
      id: r.id,
      executionId: r.executionId,
      itemLogId: r.itemLogId,
      itemIndex: r.itemIndex,
      previousPayload: safeJsonParse(r.previousPayloadJson, null),
      nextPayload: safeJsonParse(r.nextPayloadJson, null),
      changedPaths: (safeJsonParse(r.changedPathsJson, []) as string[]) ?? [],
      reason: r.reason,
      patchedBy: r.patchedBy,
      actorType: r.actorType === 'mcp' ? 'mcp' : 'human',
      createdAt: r.createdAt,
    };
    const list = map.get(r.itemLogId);
    if (list) list.push(patch);
    else map.set(r.itemLogId, [patch]);
  }
  return map;
}

export async function getPatchedItemLogIds(
  ctx: DbContext,
  executionIds: string[]
): Promise<Set<string>> {
  if (executionIds.length === 0) return new Set();
  const rows = await ctx.db
    .select({ itemLogId: executionItemPatches.itemLogId })
    .from(executionItemPatches)
    .where(inArray(executionItemPatches.executionId, executionIds))
    .all();
  return new Set(rows.map((r) => r.itemLogId));
}

export async function patchExecutionItems(
  ctx: DbContext,
  params: BatchPatchExecutionItemsParams
): Promise<BatchPatchExecutionItemsResult> {
  const executionId = params.executionId.trim();
  if (!executionId) {
    throw new Error('executionId is required');
  }
  if (!Array.isArray(params.patches) || params.patches.length === 0) {
    throw new Error('patches must contain at least 1 item');
  }
  if (params.patches.length > 500) {
    throw new Error('patches cannot exceed 500 items per batch');
  }

  const execRow = await ctx.db
    .select()
    .from(executions)
    .where(eq(executions.id, executionId))
    .get();
  if (!execRow) {
    throw new Error(`Execution "${executionId}" not found`);
  }
  if (params.forbidProd && execRow.env === 'PROD') {
    throw new Error('MCP security guardrail: Cannot mutate PROD execution items via MCP.');
  }

  const requestedIds = Array.from(new Set(params.patches.map((p) => String(p.itemId ?? '').trim())));
  if (requestedIds.some((id) => !id)) {
    throw new Error('Every patch entry must include a non-empty itemId');
  }

  const existingRows = await ctx.db
    .select()
    .from(executionItemLogs)
    .where(inArray(executionItemLogs.id, requestedIds))
    .all();
  const existingById = new Map(existingRows.map((r) => [r.id, r]));

  // Track latest in-batch payload per itemId in case caller patches the same item twice in one batch
  const workingPayloadById = new Map<string, unknown>();
  const workingOriginalRowJsonById = new Map<string, string | null>();
  for (const r of existingRows) {
    workingPayloadById.set(r.id, safeJsonParse(r.mappedPayloadJson, null));
    workingOriginalRowJsonById.set(r.id, r.originalRowJson);
  }

  interface PreparedWrite {
    patchRecord: ExecutionItemPatch;
    previousPayloadJson: string | null;
    nextPayloadJson: string;
    changedPathsJson: string;
    nextOriginalRowJson: string | null;
  }

  const prepared: PreparedWrite[] = [];
  const baseNowMs = Date.now();

  for (let i = 0; i < params.patches.length; i++) {
    const entry = params.patches[i];
    const itemId = String(entry.itemId ?? '').trim();
    const row = existingById.get(itemId);
    if (!row || row.executionId !== executionId) {
      throw new Error(`Item "${itemId}" not found in execution "${executionId}"`);
    }
    if (params.forbidSucceededItems && row.status === 'success') {
      throw new Error(
        `Item "${itemId}" (row #${row.itemIndex + 1}) already succeeded and cannot be patched.`
      );
    }

    const effectiveReason = String(entry.reason ?? params.defaultReason ?? '').trim();
    if (params.requireReason && !effectiveReason) {
      throw new Error(
        `A non-empty "reason" is required when patching item "${itemId}" (row #${row.itemIndex + 1}).`
      );
    }

    const hasMappedPayload = entry.mappedPayload !== undefined;
    const hasSetFields = entry.setFields !== undefined;
    const hasOriginalRow = entry.originalRow !== undefined;
    if (!hasMappedPayload && !hasSetFields && !hasOriginalRow) {
      throw new Error(
        `Patch for item "${itemId}" must specify "mappedPayload" or "setFields".`
      );
    }
    if (hasMappedPayload && hasSetFields) {
      throw new Error(
        `Patch for item "${itemId}" cannot specify both "mappedPayload" and "setFields"; choose one.`
      );
    }

    const prevPayload = workingPayloadById.get(itemId);
    let nextPayload: unknown;
    if (hasSetFields) {
      if (
        !entry.setFields ||
        typeof entry.setFields !== 'object' ||
        Array.isArray(entry.setFields)
      ) {
        throw new Error(`"setFields" for item "${itemId}" must be a plain key-value object.`);
      }
      nextPayload = applyPatchSetFields(prevPayload, entry.setFields);
    } else if (hasMappedPayload) {
      nextPayload = entry.mappedPayload;
    } else {
      nextPayload = prevPayload;
    }

    const nextOriginalRowJson = hasOriginalRow
      ? JSON.stringify(entry.originalRow)
      : (workingOriginalRowJsonById.get(itemId) ?? null);

    const changedPaths = computeChangedPayloadPaths(prevPayload, nextPayload);
    const createdAt = new Date(baseNowMs + i).toISOString();
    const patchId = `patch_${nanoid(12)}`;

    const patchRecord: ExecutionItemPatch = {
      id: patchId,
      executionId,
      itemLogId: itemId,
      itemIndex: row.itemIndex,
      previousPayload: prevPayload,
      nextPayload,
      changedPaths,
      reason: effectiveReason || 'Edited payload',
      patchedBy: params.patchedBy,
      actorType: params.actorType,
      createdAt,
    };

    prepared.push({
      patchRecord,
      previousPayloadJson: prevPayload !== undefined ? JSON.stringify(prevPayload) : null,
      nextPayloadJson: JSON.stringify(nextPayload ?? null),
      changedPathsJson: JSON.stringify(changedPaths),
      nextOriginalRowJson,
    });

    workingPayloadById.set(itemId, nextPayload);
    workingOriginalRowJsonById.set(itemId, nextOriginalRowJson);
  }

  // Apply all updates + permanent audit records atomically in a single SQLite transaction
  const insertPatchStmt = ctx.sqlite.prepare(`
    INSERT INTO execution_item_patches (
      id, execution_id, item_log_id, item_index,
      previous_payload_json, next_payload_json, changed_paths_json,
      reason, patched_by, actor_type, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const updateItemStmt = ctx.sqlite.prepare(`
    UPDATE execution_item_logs
    SET mapped_payload_json = ?, original_row_json = ?
    WHERE id = ? AND execution_id = ?
  `);

  ctx.sqlite.exec('BEGIN IMMEDIATE');
  try {
    for (const w of prepared) {
      const p = w.patchRecord;
      insertPatchStmt.run(
        p.id,
        p.executionId,
        p.itemLogId,
        p.itemIndex,
        w.previousPayloadJson,
        w.nextPayloadJson,
        w.changedPathsJson,
        p.reason,
        p.patchedBy,
        p.actorType,
        p.createdAt
      );
      updateItemStmt.run(w.nextPayloadJson, w.nextOriginalRowJson, p.itemLogId, p.executionId);
    }
    ctx.sqlite.exec('COMMIT');
  } catch (err) {
    try {
      ctx.sqlite.exec('ROLLBACK');
    } catch {
      // ignore rollback error
    }
    throw err;
  }

  return {
    executionId,
    env: execRow.env as EnvType,
    patchedCount: prepared.length,
    items: prepared.map((w) => w.patchRecord),
  };
}
