import { EventEmitter } from 'node:events';
import { eq } from 'drizzle-orm';
import type { LiveActorType, ReviewStatus, WorkflowLiveEvent } from '@api-ops/shared';
import type { DbContext } from '../db/index.js';
import { workflows } from '../db/schema.js';

/**
 * In-process live event bus for workflow/draft/comment changes (forwarded over SSE by
 * `GET /api/events/stream`). Events are THIN — ids, revisions, statuses, actor types —
 * and never carry graph, config, header values, summaries or comment bodies.
 * Emit only AFTER the DB write succeeded. Emitting never throws into the caller.
 */
const bus = new EventEmitter();
bus.setMaxListeners(0);

const EVENT = 'workflow-event';

export function nowIso(): string {
  return new Date().toISOString();
}

export function emitWorkflowEvent(ev: WorkflowLiveEvent): void {
  for (const listener of bus.listeners(EVENT)) {
    try {
      (listener as (e: WorkflowLiveEvent) => void)(ev);
    } catch {
      // A broken subscriber (e.g. a closed SSE socket) must never fail the originating write.
    }
  }
}

type WorkflowRow = typeof workflows.$inferSelect;

/** Emits `workflow.created` / `workflow.updated` built from a DB row (ids + revision + status only). */
export function emitWorkflowRowEvent(
  type: 'workflow.created' | 'workflow.updated',
  row: WorkflowRow,
  actorType: LiveActorType
): void {
  emitWorkflowEvent({
    type,
    workflowId: row.id,
    at: nowIso(),
    actorType,
    revision: row.revision ?? 1,
    reviewStatus: (row.reviewStatus || 'approved') as ReviewStatus,
    projectId: row.projectId ?? null,
  });
}

/** Re-reads the workflow row and emits; silently does nothing if it is gone or the read fails. */
export async function emitWorkflowEventById(
  ctx: DbContext,
  type: 'workflow.created' | 'workflow.updated',
  workflowId: string,
  actorType: LiveActorType
): Promise<void> {
  try {
    const row = await ctx.db.select().from(workflows).where(eq(workflows.id, workflowId)).get();
    if (row) emitWorkflowRowEvent(type, row, actorType);
  } catch {
    // Live sync is best-effort; never fail the originating write.
  }
}

export function subscribeWorkflowEvents(fn: (ev: WorkflowLiveEvent) => void): () => void {
  bus.on(EVENT, fn);
  return () => {
    bus.off(EVENT, fn);
  };
}
