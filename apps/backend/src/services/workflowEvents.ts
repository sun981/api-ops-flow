import { EventEmitter } from 'node:events';
import type { WorkflowLiveEvent } from '@api-ops/shared';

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

export function subscribeWorkflowEvents(fn: (ev: WorkflowLiveEvent) => void): () => void {
  bus.on(EVENT, fn);
  return () => {
    bus.off(EVENT, fn);
  };
}
