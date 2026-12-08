import { EventEmitter } from 'node:events';
import {
  isSlimExecutionItemLog,
  toSlimExecutionItemLog,
  type ActiveExecutionSnapshot,
  type ActiveTasksStreamEvent,
  type ExecutionStreamEvent,
  type ExecutionSummary,
} from '@api-ops/shared';

export type PauseResumeDecision =
  | { action: 'resume'; retryFailed: boolean }
  | { action: 'stop' };

export interface ActiveRunHandle {
  emitter: EventEmitter;
  abortController: AbortController;
  /**
   * SSE replay buffer. Per-row `loop:node_step` / `loop:progress` events are compacted (see
   * `compactReplayBuffer`), so a position here is NOT the SSE id: use `eventSeqs`.
   * `item:logged` events are stored with a slim item (Issue #8 Stage 3).
   * Emptied EVENTS_RELEASE_AFTER_FINISH_MS after finish.
   */
  events: ExecutionStreamEvent[];
  /** Permanent sequence number (= SSE `id`) of each entry in `events`, strictly increasing. */
  eventSeqs: number[];
  /** Sequence number the next emitted event gets. Never reset, so ids stay stable after compaction. */
  nextEventSeq: number;
  /** `loop:node_step` + `loop:progress` entries currently in `events`. */
  compactableEventCount: number;
  /** `compactableEventCount` right after the last compaction. */
  compactableEventsKept: number;
  /** True once `events` was dropped after finish; late subscribers get only the terminal summary. */
  eventsReleased: boolean;
  finished: boolean;
  paused: boolean;
  pauseReason: string | null;
  pauseResolve: ((decision: PauseResumeDecision) => void) | null;
  pauseTimer: ReturnType<typeof setTimeout> | null;
  snapshot: ActiveExecutionSnapshot;
  itemLoggedCount: number;
  itemSuccessCount: number;
  itemFailedCount: number;
  lastBroadcastMs: number;
  throttleTimer: ReturnType<typeof setTimeout> | null;
  cleanupTimer: ReturnType<typeof setTimeout> | null;
  releaseEventsTimer: ReturnType<typeof setTimeout> | null;
}

/**
 * How long a finished run keeps its full SSE replay buffer. The buffer holds every item:logged event
 * (full request/response bodies) plus full node outputs, i.e. ~5 KB per bulk row. Clients reconnect
 * with exponential backoff capped at 10s, so 30s covers a reconnect around finish; after that a
 * subscriber gets only `execution:finished` and loads details from the DB like any past run.
 */
export const EVENTS_RELEASE_AFTER_FINISH_MS = 30 * 1000;
/** How long a finished run stays in the Current Tasks "recent" list (snapshot only). */
export const FINISHED_TASK_RETENTION_MS = 5 * 60 * 1000;
/**
 * Most recent `loop:node_step` events kept for SSE replay (Issue #8). A bulk run emits ~4 per row
 * (80,000 at 20k rows, ~20 MB of JSON), but the Live Node Trace keeps only its latest 500 entries
 * (`pushTrace` in `apps/frontend/src/App.tsx`), so older ones change nothing on replay.
 */
export const REPLAY_NODE_STEP_LIMIT = 500;
/** Compact once this many compactable events have arrived since the last compaction. */
export const REPLAY_COMPACT_BATCH = 1000;

export interface RunRegistryOptions {
  eventsReleaseAfterFinishMs?: number;
  finishedTaskRetentionMs?: number;
}

function isCompactableEvent(event: ExecutionStreamEvent): boolean {
  return event.type === 'loop:node_step' || event.type === 'loop:progress';
}

function releaseReplayBuffer(handle: ActiveRunHandle): void {
  handle.events = [];
  handle.eventSeqs = [];
  handle.compactableEventCount = 0;
  handle.compactableEventsKept = 0;
  handle.eventsReleased = true;
}

/**
 * Drops replay entries that no client needs (Issue #8): keeps every event except
 * `loop:node_step` beyond the newest REPLAY_NODE_STEP_LIMIT and `loop:progress` other than
 * the newest one per loop node. Order and sequence numbers of kept events are unchanged.
 */
export function compactReplayBuffer(handle: ActiveRunHandle): void {
  const keep = new Array<boolean>(handle.events.length).fill(true);
  let nodeStepsSeen = 0;
  const progressLoopsSeen = new Set<string>();
  let kept = 0;
  for (let i = handle.events.length - 1; i >= 0; i--) {
    const ev = handle.events[i];
    if (ev.type === 'loop:node_step') {
      nodeStepsSeen += 1;
      keep[i] = nodeStepsSeen <= REPLAY_NODE_STEP_LIMIT;
    } else if (ev.type === 'loop:progress') {
      keep[i] = !progressLoopsSeen.has(ev.loopNodeId);
      progressLoopsSeen.add(ev.loopNodeId);
    } else {
      continue;
    }
    if (keep[i]) kept += 1;
  }
  handle.events = handle.events.filter((_, i) => keep[i]);
  handle.eventSeqs = handle.eventSeqs.filter((_, i) => keep[i]);
  handle.compactableEventCount = kept;
  handle.compactableEventsKept = kept;
}

function cloneSnapshot(s: ActiveExecutionSnapshot): ActiveExecutionSnapshot {
  return {
    ...s,
    execution: { ...s.execution },
  };
}

export class RunRegistry {
  private runs = new Map<string, ActiveRunHandle>();
  private globalEmitter = new EventEmitter();
  private readonly eventsReleaseAfterFinishMs: number;
  private readonly finishedTaskRetentionMs: number;

  constructor(options: RunRegistryOptions = {}) {
    this.eventsReleaseAfterFinishMs =
      options.eventsReleaseAfterFinishMs ?? EVENTS_RELEASE_AFTER_FINISH_MS;
    this.finishedTaskRetentionMs =
      options.finishedTaskRetentionMs ?? FINISHED_TASK_RETENTION_MS;
    this.globalEmitter.setMaxListeners(100);
  }

  create(summary: ExecutionSummary): ActiveRunHandle {
    const now = new Date().toISOString();
    const handle: ActiveRunHandle = {
      emitter: new EventEmitter(),
      abortController: new AbortController(),
      events: [],
      eventSeqs: [],
      nextEventSeq: 0,
      compactableEventCount: 0,
      compactableEventsKept: 0,
      eventsReleased: false,
      finished: false,
      paused: false,
      pauseReason: null,
      pauseResolve: null,
      pauseTimer: null,
      snapshot: {
        execution: { ...summary },
        currentNodeId: null,
        currentNodeLabel: null,
        currentRowText: null,
        currentDataPreview: null,
        completedItems: 0,
        totalItems: summary.totalItems,
        successCount: summary.successCount,
        failedCount: summary.failedCount,
        updatedAt: now,
      },
      itemLoggedCount: 0,
      itemSuccessCount: 0,
      itemFailedCount: 0,
      lastBroadcastMs: 0,
      throttleTimer: null,
      cleanupTimer: null,
      releaseEventsTimer: null,
    };
    handle.emitter.setMaxListeners(50);
    this.runs.set(summary.id, handle);
    return handle;
  }

  private broadcastUpsert(handle: ActiveRunHandle, immediate: boolean): void {
    const nowMs = Date.now();
    const minIntervalMs = 100;

    if (immediate || nowMs - handle.lastBroadcastMs >= minIntervalMs) {
      if (handle.throttleTimer) {
        clearTimeout(handle.throttleTimer);
        handle.throttleTimer = null;
      }
      handle.lastBroadcastMs = nowMs;
      this.globalEmitter.emit('global', {
        type: 'active:upsert',
        task: cloneSnapshot(handle.snapshot),
      } satisfies ActiveTasksStreamEvent);
      return;
    }

    if (!handle.throttleTimer) {
      const waitMs = Math.max(10, minIntervalMs - (nowMs - handle.lastBroadcastMs));
      handle.throttleTimer = setTimeout(() => {
        handle.throttleTimer = null;
        handle.lastBroadcastMs = Date.now();
        this.globalEmitter.emit('global', {
          type: 'active:upsert',
          task: cloneSnapshot(handle.snapshot),
        } satisfies ActiveTasksStreamEvent);
      }, waitMs);
      handle.throttleTimer.unref?.();
    }
  }

  private scheduleBufferRelease(handle: ActiveRunHandle): void {
    if (handle.releaseEventsTimer) clearTimeout(handle.releaseEventsTimer);
    handle.releaseEventsTimer = setTimeout(() => {
      handle.releaseEventsTimer = null;
      releaseReplayBuffer(handle);
    }, this.eventsReleaseAfterFinishMs);
    handle.releaseEventsTimer.unref?.();
  }

  private scheduleCleanup(executionId: string, handle: ActiveRunHandle): void {
    if (handle.cleanupTimer) clearTimeout(handle.cleanupTimer);
    handle.cleanupTimer = setTimeout(() => {
      if (handle.throttleTimer) {
        clearTimeout(handle.throttleTimer);
        handle.throttleTimer = null;
      }
      if (handle.releaseEventsTimer) {
        clearTimeout(handle.releaseEventsTimer);
        handle.releaseEventsTimer = null;
      }
      releaseReplayBuffer(handle);
      this.runs.delete(executionId);
      this.globalEmitter.emit('global', {
        type: 'active:removed',
        executionId,
      } satisfies ActiveTasksStreamEvent);
    }, this.finishedTaskRetentionMs);
    handle.cleanupTimer.unref?.();
  }

  emit(executionId: string, event: ExecutionStreamEvent): void {
    const handle = this.runs.get(executionId);
    if (!handle) return;
    const seq = handle.nextEventSeq;
    handle.nextEventSeq += 1;
    if (!handle.eventsReleased) {
      // Issue #8 Stage 3: the buffer keeps a slim `item:logged` (no payloads or bodies), so it
      // does not keep every row's item alive for the whole run. Live listeners below still get
      // the full item; a client replaying the buffer loads full items from the items endpoint.
      handle.events.push(
        event.type === 'item:logged' && !isSlimExecutionItemLog(event.item)
          ? { ...event, item: toSlimExecutionItemLog(event.item) }
          : event
      );
      handle.eventSeqs.push(seq);
      if (isCompactableEvent(event)) {
        handle.compactableEventCount += 1;
        if (handle.compactableEventCount >= handle.compactableEventsKept + REPLAY_COMPACT_BATCH) {
          compactReplayBuffer(handle);
        }
      }
    }
    // Listeners get the SSE id as the second argument.
    handle.emitter.emit('event', event, seq);

    const now = new Date().toISOString();
    const snap = handle.snapshot;
    let immediate = false;

    switch (event.type) {
      case 'execution:started':
        snap.execution = { ...event.execution };
        snap.totalItems = event.execution.totalItems;
        snap.successCount = event.execution.successCount;
        snap.failedCount = event.execution.failedCount;
        snap.updatedAt = now;
        immediate = true;
        break;
      case 'node:started':
        snap.currentNodeId = event.nodeId;
        snap.currentNodeLabel = event.nodeLabel;
        snap.currentRowText = null;
        snap.currentDataPreview = null;
        snap.updatedAt = now;
        immediate = true;
        break;
      case 'node:completed':
        if (snap.currentNodeId === event.nodeId) {
          snap.currentDataPreview = event.dataPreview ?? `${event.itemCount} item(s)`;
        }
        snap.updatedAt = now;
        immediate = true;
        break;
      case 'loop:node_step':
        snap.currentNodeId = event.nodeId;
        snap.currentNodeLabel = event.nodeLabel;
        snap.currentRowText = event.iterationPath || `Row ${event.itemIndex + 1}/${event.total}`;
        snap.currentDataPreview = event.dataPreview ?? null;
        if ((event.loopDepth ?? 0) === 0) {
          snap.totalItems = Math.max(snap.totalItems, event.total);
          snap.execution.totalItems = snap.totalItems;
        }
        snap.updatedAt = now;
        break;
      case 'loop:progress':
        if ((event.loopDepth ?? 0) === 0) {
          handle.itemSuccessCount = event.successCount;
          handle.itemFailedCount = event.failedCount;
          snap.completedItems = Math.max(snap.completedItems, event.completed);
          snap.totalItems = Math.max(
            snap.totalItems,
            event.total,
            event.successCount + event.failedCount
          );
          snap.successCount = event.successCount;
          snap.failedCount = event.failedCount;
          snap.execution.totalItems = snap.totalItems;
          snap.execution.successCount = snap.successCount;
          snap.execution.failedCount = snap.failedCount;
        }
        snap.updatedAt = now;
        break;
      case 'item:logged':
        if (
          (event.loopDepth ?? 0) === 0 &&
          (event.item.status === 'success' || event.item.status === 'failed')
        ) {
          handle.itemLoggedCount += 1;
          if (event.item.status === 'success') handle.itemSuccessCount += 1;
          else if (event.item.status === 'failed') handle.itemFailedCount += 1;
          snap.completedItems = Math.max(snap.completedItems, handle.itemLoggedCount);
          snap.totalItems = Math.max(snap.totalItems, handle.itemLoggedCount);
          snap.successCount = Math.max(snap.successCount, handle.itemSuccessCount);
          snap.failedCount = Math.max(snap.failedCount, handle.itemFailedCount);
          snap.execution.totalItems = snap.totalItems;
          snap.execution.successCount = snap.successCount;
          snap.execution.failedCount = snap.failedCount;
        }
        snap.updatedAt = now;
        break;
      case 'execution:paused':
        handle.paused = true;
        handle.pauseReason = event.reason;
        snap.execution = { ...event.execution };
        snap.totalItems = event.execution.totalItems;
        snap.successCount = event.execution.successCount;
        snap.failedCount = event.execution.failedCount;
        snap.currentDataPreview = event.reason;
        snap.updatedAt = now;
        immediate = true;
        break;
      case 'execution:resumed':
        handle.paused = false;
        handle.pauseReason = null;
        snap.execution = { ...event.execution };
        snap.currentDataPreview = event.retryFailed
          ? 'Resumed (retrying failed rows)'
          : 'Resumed (continuing remaining rows)';
        snap.updatedAt = now;
        immediate = true;
        break;
      case 'execution:finished':
        handle.finished = true;
        handle.paused = false;
        handle.pauseReason = null;
        if (handle.pauseTimer) {
          clearTimeout(handle.pauseTimer);
          handle.pauseTimer = null;
        }
        snap.execution = { ...event.execution };
        snap.totalItems = event.execution.totalItems;
        snap.successCount = event.execution.successCount;
        snap.failedCount = event.execution.failedCount;
        snap.completedItems = Math.max(
          snap.completedItems,
          event.execution.successCount + event.execution.failedCount
        );
        snap.updatedAt = now;
        immediate = true;
        break;
    }

    this.broadcastUpsert(handle, immediate);

    if (event.type === 'execution:finished') {
      this.scheduleBufferRelease(handle);
      this.scheduleCleanup(executionId, handle);
    }
  }

  get(executionId: string): ActiveRunHandle | undefined {
    return this.runs.get(executionId);
  }

  getSnapshot(executionId: string): ActiveExecutionSnapshot | undefined {
    const handle = this.runs.get(executionId);
    return handle ? cloneSnapshot(handle.snapshot) : undefined;
  }

  listTasks(): { active: ActiveExecutionSnapshot[]; recent: ActiveExecutionSnapshot[] } {
    const active: ActiveExecutionSnapshot[] = [];
    const recent: ActiveExecutionSnapshot[] = [];
    for (const handle of this.runs.values()) {
      const snap = cloneSnapshot(handle.snapshot);
      if (handle.finished) recent.push(snap);
      else active.push(snap);
    }
    active.sort((a, b) => b.execution.startedAt.localeCompare(a.execution.startedAt));
    recent.sort((a, b) =>
      (b.execution.finishedAt ?? b.updatedAt).localeCompare(a.execution.finishedAt ?? a.updatedAt)
    );
    return { active, recent: recent.slice(0, 20) };
  }

  subscribeGlobal(listener: (event: ActiveTasksStreamEvent) => void): () => void {
    this.globalEmitter.on('global', listener);
    return () => {
      this.globalEmitter.off('global', listener);
    };
  }

  waitForPauseDecision(executionId: string, timeoutMs = 30 * 60 * 1000): Promise<PauseResumeDecision> {
    const handle = this.runs.get(executionId);
    if (!handle || handle.finished || handle.abortController.signal.aborted) {
      return Promise.resolve({ action: 'stop' });
    }
    return new Promise<PauseResumeDecision>((resolve) => {
      let settled = false;
      const finish = (decision: PauseResumeDecision) => {
        if (settled) return;
        settled = true;
        if (handle.pauseTimer) {
          clearTimeout(handle.pauseTimer);
          handle.pauseTimer = null;
        }
        handle.pauseResolve = null;
        resolve(decision);
      };
      handle.pauseResolve = finish;
      const safeTimeout = Math.max(100, Math.min(24 * 60 * 60 * 1000, timeoutMs));
      handle.pauseTimer = setTimeout(() => {
        handle.abortController.abort();
        finish({ action: 'stop' });
      }, safeTimeout);
      handle.pauseTimer.unref?.();
    });
  }

  resume(executionId: string, options?: { retryFailed?: boolean }): boolean {
    const handle = this.runs.get(executionId);
    if (!handle || handle.finished || !handle.paused || !handle.pauseResolve) {
      return false;
    }
    const resolve = handle.pauseResolve;
    handle.paused = false;
    handle.pauseReason = null;
    resolve({ action: 'resume', retryFailed: options?.retryFailed !== false });
    return true;
  }

  stop(executionId: string): boolean {
    const handle = this.runs.get(executionId);
    if (!handle || handle.finished) return false;
    handle.abortController.abort();
    if (handle.pauseResolve) {
      const resolve = handle.pauseResolve;
      handle.paused = false;
      handle.pauseReason = null;
      resolve({ action: 'stop' });
    }
    return true;
  }
}

export const runRegistry = new RunRegistry();
