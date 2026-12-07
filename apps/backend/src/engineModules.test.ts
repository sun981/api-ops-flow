import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExecutionItemLog, ExecutionStreamEvent, ExecutionSummary } from '@api-ops/shared';
import {
  EVENTS_RELEASE_AFTER_FINISH_MS,
  FINISHED_TASK_RETENTION_MS,
  RunRegistry,
  runRegistry as directRunRegistry,
} from './engine/runRegistry.js';
import { runRegistry as executorRunRegistry } from './engine/executor.js';

function makeSummary(id: string, overrides: Partial<ExecutionSummary> = {}): ExecutionSummary {
  return {
    id,
    workflowId: 'wf_test',
    workflowName: 'Test Workflow',
    env: 'DEV',
    mode: 'full',
    targetNodeId: null,
    parentExecutionId: null,
    triggeredBy: 'tester',
    triggerType: 'manual',
    status: 'running',
    totalItems: 0,
    successCount: 0,
    failedCount: 0,
    skippedCount: 0,
    exportFileName: null,
    error: null,
    startedAt: '2026-12-07T00:00:00.000Z',
    finishedAt: null,
    ...overrides,
  };
}

function makeItemLog(
  executionId: string,
  itemIndex: number,
  status: ExecutionItemLog['status']
): ExecutionItemLog {
  return {
    id: `item_${executionId}_${itemIndex}`,
    executionId,
    loopNodeId: 'loop_1',
    itemIndex,
    status,
    originalRow: { idx: itemIndex },
    mappedPayload: { idx: itemIndex },
    httpMethod: 'POST',
    requestUrl: 'http://example.test/api',
    maskedHeaders: { Authorization: 'Be****en' },
    requestBody: { idx: itemIndex },
    httpStatus: status === 'success' ? 200 : 500,
    responseBody: status === 'success' ? { ok: true } : { error: 'boom' },
    errorMessage: status === 'success' ? null : 'boom',
    durationMs: 12,
    createdAt: '2026-12-07T00:00:01.000Z',
  };
}

describe('Engine Module: runRegistry', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('re-exports the exact same runRegistry singleton from executor.ts', () => {
    expect(executorRunRegistry).toBe(directRunRegistry);
    expect(directRunRegistry).toBeInstanceOf(RunRegistry);
  });

  it('preserves SSE event replay ordering, live subscription, and snapshot counts', () => {
    const registry = new RunRegistry();
    const summary = makeSummary('exec_order_1');
    const handle = registry.create(summary);

    const liveEvents: ExecutionStreamEvent[] = [];
    handle.emitter.on('event', (ev: ExecutionStreamEvent) => liveEvents.push(ev));

    const events: ExecutionStreamEvent[] = [
      { type: 'execution:started', execution: summary },
      { type: 'node:started', nodeId: 'n1', nodeType: 'http_request', nodeLabel: 'Call API' },
      { type: 'item:logged', item: makeItemLog(summary.id, 0, 'success'), loopDepth: 0 },
      { type: 'item:logged', item: makeItemLog(summary.id, 1, 'failed'), loopDepth: 0 },
      {
        type: 'loop:progress',
        loopNodeId: 'loop_1',
        loopDepth: 0,
        completed: 2,
        total: 2,
        successCount: 1,
        failedCount: 1,
      },
      {
        type: 'node:completed',
        nodeId: 'n1',
        status: 'success',
        itemCount: 2,
        outputPreview: { ok: true },
        dataPreview: '2 item(s)',
      },
    ];

    for (const ev of events) {
      registry.emit(summary.id, ev);
    }

    expect(handle.events.map((e) => e.type)).toEqual(events.map((e) => e.type));
    expect(liveEvents).toEqual(events);

    const snap = registry.getSnapshot(summary.id)!;
    expect(snap.completedItems).toBe(2);
    expect(snap.totalItems).toBe(2);
    expect(snap.successCount).toBe(1);
    expect(snap.failedCount).toBe(1);
    expect(snap.currentNodeId).toBe('n1');
    expect(snap.currentNodeLabel).toBe('Call API');
    expect(snap.currentDataPreview).toBe('2 item(s)');

    // Snapshot returns a clone so external mutations do not corrupt registry state
    snap.execution.status = 'failed';
    expect(registry.getSnapshot(summary.id)!.execution.status).toBe('running');
  });

  it('handles pause, resume, and stop decisions deterministically', async () => {
    const registry = new RunRegistry();

    // Case 1: pause -> resume(retryFailed: false)
    const s1 = makeSummary('exec_pause_resume');
    const h1 = registry.create(s1);
    registry.emit(s1.id, {
      type: 'execution:paused',
      execution: { ...s1, status: 'paused' },
      reason: 'Paused on error at row #1',
    });
    expect(h1.paused).toBe(true);
    expect(h1.pauseReason).toBe('Paused on error at row #1');

    const wait1 = registry.waitForPauseDecision(s1.id, 60_000);
    expect(registry.resume(s1.id, { retryFailed: false })).toBe(true);
    await expect(wait1).resolves.toEqual({ action: 'resume', retryFailed: false });
    expect(h1.paused).toBe(false);
    expect(registry.resume(s1.id)).toBe(false);

    // Case 2: pause -> stop aborts signal and resolves with stop
    const s2 = makeSummary('exec_pause_stop');
    const h2 = registry.create(s2);
    registry.emit(s2.id, {
      type: 'execution:paused',
      execution: { ...s2, status: 'paused' },
      reason: 'Paused on error at row #2',
    });
    const wait2 = registry.waitForPauseDecision(s2.id, 60_000);
    expect(registry.stop(s2.id)).toBe(true);
    expect(h2.abortController.signal.aborted).toBe(true);
    await expect(wait2).resolves.toEqual({ action: 'stop' });
  });

  it('releases SSE replay buffer after 30s and removes finished task snapshot after 5m', () => {
    vi.useFakeTimers();
    const registry = new RunRegistry();
    const removedIds: string[] = [];
    const unsub = registry.subscribeGlobal((ev) => {
      if (ev.type === 'active:removed') removedIds.push(ev.executionId);
    });

    const summary = makeSummary('exec_retention_1');
    const handle = registry.create(summary);
    registry.emit(summary.id, { type: 'execution:started', execution: summary });
    registry.emit(summary.id, {
      type: 'item:logged',
      item: makeItemLog(summary.id, 0, 'success'),
      loopDepth: 0,
    });
    registry.emit(summary.id, {
      type: 'execution:finished',
      execution: {
        ...summary,
        status: 'completed',
        totalItems: 1,
        successCount: 1,
        finishedAt: '2026-12-07T00:00:02.000Z',
      },
    });

    expect(handle.finished).toBe(true);
    expect(handle.eventsReleased).toBe(false);
    expect(handle.events.length).toBe(3);
    expect(registry.listTasks().recent.map((t) => t.execution.id)).toContain(summary.id);

    // Just before 30s grace window expires, replay buffer is still intact
    vi.advanceTimersByTime(EVENTS_RELEASE_AFTER_FINISH_MS - 1);
    expect(handle.eventsReleased).toBe(false);
    expect(handle.events.length).toBe(3);

    // At 30s, replay buffer is cleared while snapshot remains in recent tasks
    vi.advanceTimersByTime(1);
    expect(handle.eventsReleased).toBe(true);
    expect(handle.events).toEqual([]);
    expect(registry.get(summary.id)).toBe(handle);
    expect(registry.listTasks().recent.map((t) => t.execution.id)).toContain(summary.id);

    // After 5m total, the task is removed and active:removed is broadcast
    vi.advanceTimersByTime(FINISHED_TASK_RETENTION_MS - EVENTS_RELEASE_AFTER_FINISH_MS);
    expect(registry.get(summary.id)).toBeUndefined();
    expect(removedIds).toEqual([summary.id]);

    unsub();
  });
});
