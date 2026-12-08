import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  backfillExecutionItemLogs,
  isSlimExecutionItemLog,
  type ExecutionDetail,
  type ExecutionItemLog,
  type ExecutionItemLogPage,
  type ExecutionStreamEvent,
  type SlimExecutionItemLog,
  type WorkflowGraph,
  type WorkflowNode,
} from '@api-ops/shared';
import { buildApp } from './server.js';
import { DEMO_CONNECTION_ID } from './db/seed.js';
import { runRegistry } from './engine/executor.js';

function node(id: string, type: WorkflowNode['type'], config: Record<string, unknown>, label = id, x = 0): WorkflowNode {
  return { id, type, position: { x, y: 0 }, data: { label, config } } as WorkflowNode;
}

/** Fields a slim replayed item must not carry (payloads, headers, bodies, steps). */
const HEAVY_KEYS = [
  'originalRow',
  'mappedPayload',
  'originalMappedPayload',
  'requestUrl',
  'maskedHeaders',
  'requestBody',
  'responseBody',
  'steps',
  'extra',
  'patches',
];

type SseEntry = { id: number; ev: ExecutionStreamEvent };

/** Reads an SSE response over real HTTP while the run is still going (inject waits for the end). */
function openSse(url: string, headers: Record<string, string> = {}) {
  const ac = new AbortController();
  const entries: SseEntry[] = [];
  let ended = false;
  const done = (async () => {
    try {
      const res = await fetch(url, { signal: ac.signal, headers });
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done: eof } = await reader.read();
        if (eof) break;
        buf += decoder.decode(value, { stream: true });
        let cut: number;
        while ((cut = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, cut);
          buf = buf.slice(cut + 2);
          const lines = block.split('\n');
          const idLine = lines.find((l) => l.startsWith('id: '));
          const dataLine = lines.find((l) => l.startsWith('data: '));
          if (!dataLine) continue;
          entries.push({ id: Number(idLine?.slice(4)), ev: JSON.parse(dataLine.slice(6)) as ExecutionStreamEvent });
        }
      }
    } catch (err) {
      if (!ac.signal.aborted) throw err;
    } finally {
      ended = true;
    }
  })();
  const itemEvents = () =>
    entries.filter((e): e is SseEntry & { ev: Extract<ExecutionStreamEvent, { type: 'item:logged' }> } => e.ev.type === 'item:logged');
  const until = async (pred: () => boolean, label: string, ms = 15_000) => {
    const t0 = Date.now();
    while (!pred()) {
      if (Date.now() - t0 > ms) throw new Error(`SSE wait timed out: ${label}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  return { entries, itemEvents, until, isEnded: () => ended, close: () => ac.abort(), done };
}

describe('Issue #8 Stage 3 — slim item:logged in the SSE replay buffer', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-issue8s3-'));
  const mockServer = Fastify({ logger: false });
  let backend: Awaited<ReturnType<typeof buildApp>>;
  let baseUrl = '';

  beforeAll(async () => {
    mockServer.post('/api/v1/bulk-items', async (req, reply) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      await new Promise((r) => setTimeout(r, 2));
      if (body.shouldFail === true || body.shouldFail === 'true') {
        return reply.code(400).send({ error: `Rejected ${String(body.code ?? '')}` });
      }
      return { ok: true, serverRef: `SRV-${String(body.code ?? 'X')}` };
    });
    await mockServer.listen({ port: 0, host: '127.0.0.1' });
    const mockAddr = mockServer.server.address();
    process.env.DEMO_API_BASE_URL = `http://127.0.0.1:${typeof mockAddr === 'object' && mockAddr ? mockAddr.port : 0}`;
    backend = await buildApp({ dataDir: tempDir });
    await backend.app.listen({ port: 0, host: '127.0.0.1' });
    const addr = backend.app.server.address();
    baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  });

  afterAll(async () => {
    await backend.app.close();
    await mockServer.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const makeRows = (count: number, failIndex: number) =>
    Array.from({ length: count }, (_, i) => ({
      code: `ROW-${String(i + 1).padStart(4, '0')}`,
      name: `User ${i + 1}`,
      shouldFail: i === failIndex,
    }));

  function buildGraph(rows: Array<Record<string, unknown>>): WorkflowGraph {
    return {
      nodes: [
        node('excel_1', 'excel_input', { fileName: 'bulk.xlsx', columns: Object.keys(rows[0]), rows }, 'Bulk Excel', 0),
        node('loop_1', 'loop', { concurrency: 1, delayMs: 0, stopOnConsecutiveErrors: 0, continueOnError: true }, 'Main Loop', 200),
        node('http_1', 'http_request', { connectionId: DEMO_CONNECTION_ID, method: 'POST', path: '/api/v1/bulk-items', bodyMode: 'mapped', bodyExpression: '{{loop.item}}' }, 'POST Item', 400),
      ],
      edges: [
        { id: 'e1', source: 'excel_1', target: 'loop_1' },
        { id: 'e2', source: 'loop_1', sourceHandle: 'item', target: 'http_1' },
      ],
    } as WorkflowGraph;
  }

  async function createWorkflow(name: string, graph: WorkflowGraph): Promise<string> {
    const res = await backend.app.inject({ method: 'POST', url: '/api/workflows', payload: { name, defaultEnv: 'DEV', graph } });
    expect(res.statusCode).toBe(201);
    return res.json().item.id as string;
  }

  async function startRun(payload: Record<string, unknown>): Promise<string> {
    const res = await backend.app.inject({ method: 'POST', url: '/api/executions/run', payload: { env: 'DEV', ...payload } });
    expect(res.statusCode).toBe(202);
    return res.json().execution.id as string;
  }

  async function waitFor(execId: string, until: (d: ExecutionDetail) => boolean): Promise<ExecutionDetail> {
    for (let i = 0; i < 600; i++) {
      const res = await backend.app.inject({ method: 'GET', url: `/api/executions/${execId}?items=none` });
      const item = res.json().item as ExecutionDetail;
      if (until(item)) return item;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`Execution ${execId} timed out`);
  }

  const fetchItemsPage = (execId: string) => async (offset: number, limit: number) => {
    const res = await backend.app.inject({ method: 'GET', url: `/api/executions/${execId}/items?offset=${offset}&limit=${limit}` });
    expect(res.statusCode).toBe(200);
    return res.json() as ExecutionItemLogPage;
  };

  const expectSlim = (item: ExecutionItemLog | SlimExecutionItemLog) => {
    expect(isSlimExecutionItemLog(item)).toBe(true);
    for (const key of HEAVY_KEYS) expect(item).not.toHaveProperty(key);
    expect(item).toMatchObject({ id: expect.any(String), status: expect.any(String), itemIndex: expect.any(Number) });
  };

  it('the buffer holds slim items while live listeners get full ones', async () => {
    const rows = makeRows(30, -1);
    const wfId = await createWorkflow('Slim buffer', buildGraph(rows));
    const execId = await startRun({ workflowId: wfId, mode: 'full' });
    const handle = runRegistry.get(execId)!;
    const live: ExecutionItemLog[] = [];
    handle.emitter.on('event', (ev: ExecutionStreamEvent) => {
      if (ev.type === 'item:logged') live.push(ev.item as ExecutionItemLog);
    });
    await waitFor(execId, (d) => d.status === 'completed');
    const buffered = handle.events.filter((e) => e.type === 'item:logged');
    expect(buffered.length).toBe(30);
    for (const ev of buffered) expectSlim(ev.item);
    // Whatever the listener saw live was full (the run may have logged a few rows before it attached).
    expect(live.length).toBeGreaterThan(0);
    for (const item of live) {
      expect(isSlimExecutionItemLog(item)).toBe(false);
      expect(item.mappedPayload).toMatchObject({ code: rows[item.itemIndex].code });
    }
  });

  it('connect mid-run (paused), stay connected through resume, then reconnect with ?after= / Last-Event-ID', async () => {
    const rows = makeRows(40, 10);
    const wfId = await createWorkflow('Reconnect mid-run', buildGraph(rows));
    const execId = await startRun({ workflowId: wfId, mode: 'full', pauseOnError: true });
    await waitFor(execId, (d) => d.status === 'paused');

    // 1. Connect while paused: every replayed item is slim.
    const first = openSse(`${baseUrl}/api/executions/${execId}/stream`);
    await first.until(() => first.itemEvents().length >= 11, 'replay of 11 rows');
    const replayed = first.itemEvents();
    expect(replayed).toHaveLength(11);
    for (const { ev } of replayed) expectSlim(ev.item);
    expect(replayed.map((e) => e.ev.item.itemIndex).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 11 }, (_, i) => i)
    );
    const replayedIds = new Set(replayed.map((e) => e.ev.item.id));
    const lastSeqBeforeResume = Math.max(...first.entries.map((e) => e.id));

    // The items endpoint gives a full item for every replayed id (what the UI backfills).
    const backfilled = await backfillExecutionItemLogs(fetchItemsPage(execId), replayedIds, { pageSize: 4 });
    const backfilledById = new Map(backfilled!.map((it) => [it.id, it]));
    for (const id of replayedIds) {
      const full = backfilledById.get(id)!;
      expect(full).toBeDefined();
      expect(full.mappedPayload).toMatchObject({ code: rows[full.itemIndex].code });
      expect(full.originalRow).toMatchObject({ code: rows[full.itemIndex].code });
    }
    const failedFull = [...backfilledById.values()].find((it) => it.status === 'failed')!;
    expect(failedFull.itemIndex).toBe(10);
    expect(failedFull.responseBody).toMatchObject({ error: 'Rejected ROW-0011' });

    // 2. Resume while connected: rows 11..39 arrive live, in full.
    const resumeRes = await backend.app.inject({
      method: 'POST',
      url: `/api/executions/${execId}/resume`,
      payload: { retryFailed: false },
    });
    expect(resumeRes.statusCode).toBe(200);
    await first.until(() => first.isEnded(), 'stream end after execution:finished');
    await first.done;
    const liveItems = first.itemEvents().filter((e) => e.id > lastSeqBeforeResume);
    expect(liveItems).toHaveLength(29);
    for (const { ev } of liveItems) {
      expect(isSlimExecutionItemLog(ev.item)).toBe(false);
      const full = ev.item as ExecutionItemLog;
      expect(full.mappedPayload).toMatchObject({ code: rows[full.itemIndex].code });
    }
    expect(first.entries.at(-1)?.ev.type).toBe('execution:finished');

    // 3. Reconnect from the last id seen before the resume (as EventSource would): the missed
    //    rows come back slim, with the same ids and nothing older.
    for (const opts of [
      { url: `${baseUrl}/api/executions/${execId}/stream?after=${lastSeqBeforeResume}`, headers: {} },
      { url: `${baseUrl}/api/executions/${execId}/stream`, headers: { 'last-event-id': String(lastSeqBeforeResume) } },
    ]) {
      const again = openSse(opts.url, opts.headers);
      await again.done;
      expect(again.entries.every((e) => e.id > lastSeqBeforeResume)).toBe(true);
      const missed = again.itemEvents();
      expect(missed.map((e) => e.id)).toEqual(liveItems.map((e) => e.id));
      expect(missed.map((e) => e.ev.item.id)).toEqual(liveItems.map((e) => e.ev.item.id));
      for (const { ev } of missed) expectSlim(ev.item);
      expect(again.entries.at(-1)?.ev.type).toBe('execution:finished');
    }

    // 4. Replayed + live ids cover every item log of the run, and each has a full item.
    const allIds = new Set([...replayedIds, ...liveItems.map((e) => e.ev.item.id)]);
    const everything = await backfillExecutionItemLogs(fetchItemsPage(execId), allIds, { pageSize: 7 });
    expect(new Set(everything!.map((it) => it.id))).toEqual(allIds);
    expect(allIds.size).toBe(40);
  });

  it('dry_run item logs are in SQLite, so the dry-run panel can backfill replayed rows', async () => {
    const rows = makeRows(12, -1);
    const wfId = await createWorkflow('Dry run backfill', buildGraph(rows));
    const execId = await startRun({ workflowId: wfId, mode: 'dry_run' });
    await waitFor(execId, (d) => d.status !== 'running');
    const buffered = runRegistry.get(execId)!.events.filter((e) => e.type === 'item:logged');
    expect(buffered).toHaveLength(12);
    const ids = new Set(buffered.map((e) => e.item.id));
    const full = await backfillExecutionItemLogs(fetchItemsPage(execId), ids);
    expect(new Set(full!.map((it) => it.id))).toEqual(ids);
    for (const it of full!) expect(it.mappedPayload).toMatchObject({ code: rows[it.itemIndex].code });
  });
});
