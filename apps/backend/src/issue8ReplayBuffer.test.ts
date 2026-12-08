import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { toSlimExecutionItemLog, type ExecutionItemLog, type ExecutionStreamEvent, type ExecutionSummary } from '@api-ops/shared';
import { buildApp } from './server.js';
import {
  compactReplayBuffer,
  REPLAY_COMPACT_BATCH,
  REPLAY_NODE_STEP_LIMIT,
  RunRegistry,
  runRegistry,
} from './engine/runRegistry.js';

function makeSummary(id: string): ExecutionSummary {
  return {
    id,
    workflowId: 'wf_issue8',
    workflowName: 'Issue 8',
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
    startedAt: '2026-12-08T00:00:00.000Z',
    finishedAt: null,
  };
}

function itemLog(executionId: string, itemIndex: number): ExecutionItemLog {
  return {
    id: `item_${itemIndex}`,
    executionId,
    loopNodeId: 'loop_outer',
    itemIndex,
    status: 'success',
    originalRow: { i: itemIndex },
    mappedPayload: { i: itemIndex },
    httpMethod: 'POST',
    requestUrl: 'http://example.test',
    maskedHeaders: null,
    requestBody: null,
    httpStatus: 200,
    responseBody: { ok: true },
    errorMessage: null,
    durationMs: 1,
    createdAt: '2026-12-08T00:00:00.000Z',
  };
}

/** A bulk-run-like event stream: per row 2 node steps + 1 progress per loop + 1 item:logged. */
function bulkEvents(executionId: string, rows: number): ExecutionStreamEvent[] {
  const out: ExecutionStreamEvent[] = [
    { type: 'execution:started', execution: makeSummary(executionId) },
    { type: 'node:started', nodeId: 'loop_outer', nodeType: 'loop', nodeLabel: 'Outer' },
  ];
  for (let i = 0; i < rows; i++) {
    for (const phase of ['started', 'completed'] as const) {
      out.push({
        type: 'loop:node_step',
        loopNodeId: 'loop_outer',
        loopDepth: 0,
        itemIndex: i,
        total: rows,
        nodeId: 'http_1',
        nodeLabel: 'POST',
        nodeType: 'http_request',
        phase,
      } as ExecutionStreamEvent);
    }
    for (const loopNodeId of ['loop_inner', 'loop_outer']) {
      out.push({
        type: 'loop:progress',
        loopNodeId,
        loopDepth: loopNodeId === 'loop_inner' ? 1 : 0,
        completed: i + 1,
        total: rows,
        successCount: i + 1,
        failedCount: 0,
      });
    }
    out.push({ type: 'item:logged', item: itemLog(executionId, i), loopDepth: 0 });
  }
  out.push({
    type: 'node:completed',
    nodeId: 'loop_outer',
    status: 'success',
    itemCount: rows,
    outputPreview: null,
    dataPreview: `${rows} item(s)`,
  });
  return out;
}

describe('Issue #8 — compacted SSE replay buffer with stable event ids', () => {
  it('keeps every event except old node steps and superseded progress, with permanent seqs', () => {
    const registry = new RunRegistry();
    const summary = makeSummary('exec_issue8_unit');
    const handle = registry.create(summary);
    const live: Array<{ type: string; seq: number }> = [];
    handle.emitter.on('event', (ev: ExecutionStreamEvent, seq: number) =>
      live.push({ type: ev.type, seq })
    );

    const rows = 2000;
    const events = bulkEvents(summary.id, rows);
    for (const ev of events) registry.emit(summary.id, ev);

    // Live listeners see every event, numbered 0..n-1 in emit order.
    expect(live.map((l) => l.seq)).toEqual(events.map((_, i) => i));
    expect(handle.nextEventSeq).toBe(events.length);

    // Compaction runs in batches while the run is live, so the buffer stays bounded.
    const steps = handle.events.filter((e) => e.type === 'loop:node_step').length;
    expect(steps).toBeLessThan(REPLAY_NODE_STEP_LIMIT + REPLAY_COMPACT_BATCH);

    compactReplayBuffer(handle);

    const keptSteps = handle.events
      .map((e, i) => ({ e, seq: handle.eventSeqs[i] }))
      .filter(({ e }) => e.type === 'loop:node_step');
    expect(keptSteps).toHaveLength(REPLAY_NODE_STEP_LIMIT);
    // ...and they are the newest ones, with their original ids.
    const allStepSeqs = events
      .map((e, i) => (e.type === 'loop:node_step' ? i : -1))
      .filter((i) => i >= 0);
    expect(keptSteps.map((s) => s.seq)).toEqual(allStepSeqs.slice(-REPLAY_NODE_STEP_LIMIT));

    const keptProgress = handle.events.filter(
      (e): e is Extract<ExecutionStreamEvent, { type: 'loop:progress' }> => e.type === 'loop:progress'
    );
    expect(keptProgress.map((p) => [p.loopNodeId, p.completed])).toEqual([
      ['loop_inner', rows],
      ['loop_outer', rows],
    ]);

    // Every other event is kept, in order, with its original id.
    const others = events
      .map((e, i) => ({ type: e.type, seq: i }))
      .filter((x) => x.type !== 'loop:node_step' && x.type !== 'loop:progress');
    const keptOthers = handle.events
      .map((e, i) => ({ type: e.type, seq: handle.eventSeqs[i] }))
      .filter((x) => x.type !== 'loop:node_step' && x.type !== 'loop:progress');
    expect(keptOthers).toEqual(others);
    expect(others.filter((o) => o.type === 'item:logged')).toHaveLength(rows);

    // Seqs stay strictly increasing and parallel to the events array.
    expect(handle.eventSeqs).toHaveLength(handle.events.length);
    for (let i = 1; i < handle.eventSeqs.length; i++) {
      expect(handle.eventSeqs[i]).toBeGreaterThan(handle.eventSeqs[i - 1]);
    }
  });

  it('leaves short runs untouched and clears seqs when the buffer is released', () => {
    vi.useFakeTimers();
    try {
      const registry = new RunRegistry({ eventsReleaseAfterFinishMs: 1000 });
      const summary = makeSummary('exec_issue8_short');
      const handle = registry.create(summary);
      const events = bulkEvents(summary.id, 50);
      for (const ev of events) registry.emit(summary.id, ev);
      // Nothing is compacted; item:logged events are kept with a slim item (Issue #8 Stage 3).
      expect(handle.events).toEqual(
        events.map((ev) => (ev.type === 'item:logged' ? { ...ev, item: toSlimExecutionItemLog(ev.item as ExecutionItemLog) } : ev))
      );
      expect(handle.eventSeqs).toEqual(events.map((_, i) => i));

      registry.emit(summary.id, {
        type: 'execution:finished',
        execution: { ...summary, status: 'completed', finishedAt: '2026-12-08T00:00:01.000Z' },
      });
      vi.advanceTimersByTime(1000);
      expect(handle.eventsReleased).toBe(true);
      expect(handle.events).toEqual([]);
      expect(handle.eventSeqs).toEqual([]);
      // Ids keep counting after release, so they never repeat.
      expect(handle.nextEventSeq).toBe(events.length + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('GET /api/executions/:id/stream', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-issue8-'));
    let backend: Awaited<ReturnType<typeof buildApp>>;

    beforeAll(async () => {
      backend = await buildApp({ dataDir: tempDir, enableScheduler: false });
    });

    afterAll(async () => {
      await backend.app.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    function parseSse(body: string): Array<{ id: number; type: string }> {
      return body
        .split('\n\n')
        .filter((block) => block.includes('data: '))
        .map((block) => {
          const idLine = block.split('\n').find((l) => l.startsWith('id: '));
          const dataLine = block.split('\n').find((l) => l.startsWith('data: '));
          return {
            id: Number(idLine?.slice(4)),
            type: (JSON.parse(dataLine!.slice(6)) as ExecutionStreamEvent).type,
          };
        });
    }

    it('replays compacted events with their permanent ids and honours ?after=', async () => {
      const summary = makeSummary('exec_issue8_route');
      const handle = runRegistry.create(summary);
      const events = bulkEvents(summary.id, 1500);
      for (const ev of events) runRegistry.emit(summary.id, ev);
      // Mark finished (without the release timer) so the stream ends after replay.
      handle.finished = true;

      const full = await backend.app.inject({
        method: 'GET',
        url: `/api/executions/${summary.id}/stream`,
      });
      const replayed = parseSse(full.body);
      expect(replayed.map((r) => r.id)).toEqual(handle.eventSeqs);
      expect(replayed.map((r) => r.type)).toEqual(handle.events.map((e) => e.type));
      expect(replayed.filter((r) => r.type === 'item:logged')).toHaveLength(1500);
      expect(replayed.length).toBeLessThan(events.length);

      // Resume from an id that compaction already dropped: everything newer is sent, nothing older.
      const droppedSeq = events.findIndex((e) => e.type === 'loop:progress');
      expect(handle.eventSeqs).not.toContain(droppedSeq);
      const resumed = await backend.app.inject({
        method: 'GET',
        url: `/api/executions/${summary.id}/stream?after=${droppedSeq}`,
      });
      const resumedIds = parseSse(resumed.body).map((r) => r.id);
      expect(resumedIds).toEqual(handle.eventSeqs.filter((s) => s > droppedSeq));

      // Last-Event-ID header works the same way.
      const lastSeq = handle.eventSeqs[handle.eventSeqs.length - 2];
      const viaHeader = await backend.app.inject({
        method: 'GET',
        url: `/api/executions/${summary.id}/stream`,
        headers: { 'last-event-id': String(lastSeq) },
      });
      expect(parseSse(viaHeader.body).map((r) => r.id)).toEqual([
        handle.eventSeqs[handle.eventSeqs.length - 1],
      ]);
    });
  });
});
