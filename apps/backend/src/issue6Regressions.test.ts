import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { DbDialect, DbOperationConfig, ExecutionItemLog } from '@api-ops/shared';
import { buildApp } from './server.js';
import { DEMO_CONNECTION_ID, DEMO_DB_CONNECTION_ID } from './db/seed.js';
import { buildParameterizedSql } from './services/dbDriverService.js';
import {
  formatSheetToCsvString,
  generateDataExport,
  generateExportReport,
  parseSpreadsheetBuffer,
} from './services/excelService.js';

describe('Issue #6 regressions — @api-ops/backend E2E & services', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-issue6-'));
  const mockServer = Fastify({ logger: false });
  let mockPort = 0;
  let backend: Awaited<ReturnType<typeof buildApp>>;

  // Per-test request counters on mock server
  let topBeforeCount = 0;
  let topAfterCount = 0;
  let loopARequests: Array<Record<string, unknown>> = [];
  let loopBRequests: Array<Record<string, unknown>> = [];
  let recordRequests: Array<Record<string, unknown>> = [];
  let subRequests: Array<Record<string, unknown>> = [];
  let slowPostCount = 0;
  let cleanBodyReceived: Array<Record<string, unknown>> = [];

  beforeAll(async () => {
    mockServer.post('/api/v1/top-before', async () => {
      topBeforeCount += 1;
      return { ok: true, token: `tok_${topBeforeCount}` };
    });

    mockServer.post('/api/v1/top-after', async () => {
      topAfterCount += 1;
      return { ok: true, done: true };
    });

    mockServer.post('/api/v1/loop-a', async (req) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      loopARequests.push(body);
      return { ok: true, loop: 'A', body };
    });

    mockServer.post('/api/v1/loop-b', async (req, reply) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      loopBRequests.push(body);
      if (body.failMe === true || body.email === 'bad') {
        return reply.code(400).send({ message: 'Forced failure in Loop B' });
      }
      return { ok: true, loop: 'B', body };
    });

    mockServer.post('/api/v1/records', async (req, reply) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      recordRequests.push(body);
      if (body.shouldFail === true) {
        return reply.code(400).send({ message: `Rejected record ${String(body.id ?? '')}` });
      }
      return { ok: true, received: body };
    });

    mockServer.post('/api/v1/sub', async (req, reply) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      subRequests.push(body);
      if (body.failSub === true) {
        return reply.code(400).send({ message: 'Sub-item failed' });
      }
      return { ok: true, sub: body };
    });

    mockServer.post('/api/v1/slow', async (req) => {
      slowPostCount += 1;
      await new Promise((r) => setTimeout(r, 400));
      return { ok: true, body: req.body };
    });

    mockServer.post('/api/v1/echo-clean', async (req) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      cleanBodyReceived.push(body);
      return { ok: true, echoed: body };
    });

    mockServer.get('/api/v1/branch-val', async (req) => {
      const q = req.query as { v?: string };
      return { val: q.v ?? '' };
    });

    await mockServer.listen({ port: 0, host: '127.0.0.1' });
    const addr = mockServer.server.address();
    mockPort = typeof addr === 'object' && addr ? addr.port : 0;
    process.env.DEMO_API_BASE_URL = `http://127.0.0.1:${mockPort}`;

    backend = await buildApp({ dataDir: tempDir, serveStatic: false });
  });

  afterAll(async () => {
    await backend.app.close();
    await mockServer.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    topBeforeCount = 0;
    topAfterCount = 0;
    loopARequests = [];
    loopBRequests = [];
    recordRequests = [];
    subRequests = [];
    slowPostCount = 0;
    cleanBodyReceived = [];
  });

  async function waitForExecutionDone(execId: string) {
    for (let i = 0; i < 100; i++) {
      const res = await backend.app.inject({ method: 'GET', url: `/api/executions/${execId}` });
      const data = res.json() as {
        item: {
          id: string;
          status: string;
          totalItems: number;
          successCount: number;
          failedCount: number;
          skippedCount: number;
          error: string | null;
          itemLogs: ExecutionItemLog[];
          nodeRuns: Array<{ nodeId: string; status: string; output: Record<string, unknown> }>;
        };
      };
      if (data.item.status !== 'running') return data.item;
      await new Promise((r) => setTimeout(r, 40));
    }
    throw new Error(`Execution ${execId} timed out`);
  }

  async function createWorkflow(name: string, graph: Record<string, unknown>) {
    const res = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: { name, defaultEnv: 'DEV', graph },
    });
    expect(res.statusCode).toBe(201);
    return res.json().item.id as string;
  }

  it('Item 1: Stop during Wait never logs success and resume_incomplete re-runs that row; mid-flight HTTP abort never logs failed', async () => {
    // Part A: Wait -> HTTP POST stopped during Wait
    const wfId = await createWorkflow('Stop During Wait', {
      nodes: [
        {
          id: 'ex1',
          type: 'excel_input',
          position: { x: 0, y: 0 },
          data: {
            label: 'Rows',
            config: {
              columns: ['id'],
              rows: [{ id: 'R1' }, { id: 'R2' }, { id: 'R3' }],
            },
          },
        },
        {
          id: 'lp1',
          type: 'loop',
          position: { x: 200, y: 0 },
          data: { label: 'Loop', config: { concurrency: 1, delayMs: 0, stopOnConsecutiveErrors: 5 } },
        },
        {
          id: 'w1',
          type: 'wait',
          position: { x: 400, y: 0 },
          data: { label: 'Wait', config: { delayMs: 350, note: 'pause' } },
        },
        {
          id: 'ht1',
          type: 'http_request',
          position: { x: 600, y: 0 },
          data: {
            label: 'POST Record',
            config: {
              connectionId: DEMO_CONNECTION_ID,
              method: 'POST',
              path: '/api/v1/records',
              bodyMode: 'mapped',
              bodyExpression: '{{loop.item}}',
            },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'ex1', target: 'lp1' },
        { id: 'e2', source: 'lp1', sourceHandle: 'item', target: 'w1' },
        { id: 'e3', source: 'w1', target: 'ht1' },
      ],
    });

    const startRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: wfId, env: 'DEV', mode: 'full' },
    });
    expect(startRes.statusCode).toBe(202);
    const execId = startRes.json().execution.id as string;

    // Wait briefly so Row 1 is inside Wait (350ms), then press Stop!
    await new Promise((r) => setTimeout(r, 90));
    const stopRes = await backend.app.inject({
      method: 'POST',
      url: `/api/executions/${execId}/stop`,
    });
    expect(stopRes.statusCode).toBe(200);
    expect(stopRes.json().stopped).toBe(true);

    const stoppedDetail = await waitForExecutionDone(execId);
    expect(stoppedDetail.status).toBe('stopped');
    expect(recordRequests).toHaveLength(0);
    expect(stoppedDetail.successCount).toBe(0);
    expect(stoppedDetail.failedCount).toBe(0);
    expect(stoppedDetail.itemLogs.length).toBeGreaterThanOrEqual(1);
    expect(stoppedDetail.itemLogs[0].status).toBe('stopped');

    // Resume with shorter wait (10ms) -> Row 1 MUST run (not skipped!) along with R2 and R3
    const wfGet = await backend.app.inject({ method: 'GET', url: `/api/workflows/${wfId}` });
    const fastGraph = structuredClone(wfGet.json().item.graph);
    fastGraph.nodes[2].data.config.delayMs = 5;

    const resumeRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: {
        workflowId: wfId,
        env: 'DEV',
        mode: 'resume_incomplete',
        parentExecutionId: execId,
        graphOverride: fastGraph,
      },
    });
    expect(resumeRes.statusCode).toBe(202);
    const resumeDetail = await waitForExecutionDone(resumeRes.json().execution.id);
    expect(resumeDetail.status).toBe('completed');
    expect(resumeDetail.skippedCount).toBe(0);
    expect(resumeDetail.successCount).toBe(3);
    expect(recordRequests.map((r) => r.id)).toEqual(['R1', 'R2', 'R3']);

    // Part B (reverse case): Stop mid-flight during HTTP POST must log `stopped`, NOT `failed`
    const slowWfId = await createWorkflow('Stop Mid-Flight HTTP', {
      nodes: [
        {
          id: 'ex_s',
          type: 'excel_input',
          position: { x: 0, y: 0 },
          data: { label: 'Rows', config: { columns: ['id'], rows: [{ id: 'S1' }, { id: 'S2' }] } },
        },
        {
          id: 'lp_s',
          type: 'loop',
          position: { x: 200, y: 0 },
          data: { label: 'Loop', config: { concurrency: 1, delayMs: 0, stopOnConsecutiveErrors: 5 } },
        },
        {
          id: 'ht_s',
          type: 'http_request',
          position: { x: 400, y: 0 },
          data: {
            label: 'Slow POST',
            config: {
              connectionId: DEMO_CONNECTION_ID,
              method: 'POST',
              path: '/api/v1/slow',
              bodyMode: 'mapped',
              bodyExpression: '{{loop.item}}',
            },
          },
        },
      ],
      edges: [
        { id: 'es1', source: 'ex_s', target: 'lp_s' },
        { id: 'es2', source: 'lp_s', sourceHandle: 'item', target: 'ht_s' },
      ],
    });
    const slowStart = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: slowWfId, env: 'DEV', mode: 'full' },
    });
    const slowExecId = slowStart.json().execution.id as string;
    await new Promise((r) => setTimeout(r, 80));
    await backend.app.inject({ method: 'POST', url: `/api/executions/${slowExecId}/stop` });
    const slowDetail = await waitForExecutionDone(slowExecId);
    expect(slowDetail.status).toBe('stopped');
    expect(slowDetail.failedCount).toBe(0);
    expect(slowDetail.successCount).toBe(0);
    expect(slowDetail.itemLogs.every((it) => it.status === 'stopped')).toBe(true);
    expect(slowPostCount).toBeLessThanOrEqual(1);
  });

  it('Item 2: retry_failed / resume_incomplete validate parentExecutionId, isolate loops, skip top-level POSTs, and walk ancestor chain on resume-on-resume', async () => {
    const wfId = await createWorkflow('Two Loops + Top-Level POSTs', {
      nodes: [
        {
          id: 'ht_before',
          type: 'http_request',
          position: { x: 0, y: 0 },
          data: {
            label: 'Top Before POST',
            config: {
              connectionId: DEMO_CONNECTION_ID,
              method: 'POST',
              path: '/api/v1/top-before',
              bodyMode: 'none',
            },
          },
        },
        {
          id: 'ex_a',
          type: 'excel_input',
          position: { x: 180, y: 0 },
          data: { label: 'Rows A', config: { columns: ['id'], rows: [{ id: 'A1' }, { id: 'A2' }] } },
        },
        {
          id: 'lp_a',
          type: 'loop',
          position: { x: 360, y: 0 },
          data: { label: 'Loop A', config: { concurrency: 1, delayMs: 0, stopOnConsecutiveErrors: 5 } },
        },
        {
          id: 'ht_a',
          type: 'http_request',
          position: { x: 540, y: 0 },
          data: {
            label: 'POST A',
            config: {
              connectionId: DEMO_CONNECTION_ID,
              method: 'POST',
              path: '/api/v1/loop-a',
              bodyMode: 'mapped',
              bodyExpression: '{{loop.item}}',
            },
          },
        },
        {
          id: 'ex_b',
          type: 'excel_input',
          position: { x: 180, y: 200 },
          data: {
            label: 'Rows B',
            config: {
              columns: ['id', 'failMe'],
              rows: [
                { id: 'B1', failMe: false },
                { id: 'B2', failMe: true },
              ],
            },
          },
        },
        {
          id: 'lp_b',
          type: 'loop',
          position: { x: 360, y: 200 },
          data: { label: 'Loop B', config: { concurrency: 1, delayMs: 0, stopOnConsecutiveErrors: 5 } },
        },
        {
          id: 'ht_b',
          type: 'http_request',
          position: { x: 540, y: 200 },
          data: {
            label: 'POST B',
            config: {
              connectionId: DEMO_CONNECTION_ID,
              method: 'POST',
              path: '/api/v1/loop-b',
              bodyMode: 'mapped',
              bodyExpression: '{{loop.item}}',
            },
          },
        },
        {
          id: 'ht_after',
          type: 'http_request',
          position: { x: 740, y: 200 },
          data: {
            label: 'Top After POST',
            config: {
              connectionId: DEMO_CONNECTION_ID,
              method: 'POST',
              path: '/api/v1/top-after',
              bodyMode: 'none',
            },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'ht_before', target: 'ex_a' },
        { id: 'e2', source: 'ex_a', target: 'lp_a' },
        { id: 'e3', source: 'lp_a', sourceHandle: 'item', target: 'ht_a' },
        { id: 'e4', source: 'lp_a', sourceHandle: 'done', target: 'ex_b' },
        { id: 'e5', source: 'ex_b', target: 'lp_b' },
        { id: 'e6', source: 'lp_b', sourceHandle: 'item', target: 'ht_b' },
        { id: 'e7', source: 'lp_b', sourceHandle: 'done', target: 'ht_after' },
      ],
    });

    // 2a. Missing parentExecutionId MUST be rejected with 400 (never silently run all rows)
    const missingParent = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: wfId, env: 'DEV', mode: 'retry_failed' },
    });
    expect(missingParent.statusCode).toBe(400);

    // 2b. Run full execution
    const fullStart = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: wfId, env: 'DEV', mode: 'full' },
    });
    expect(fullStart.statusCode).toBe(202);
    const fullExecId = fullStart.json().execution.id as string;
    const fullDetail = await waitForExecutionDone(fullExecId);
    expect(fullDetail.status).toBe('completed');
    expect(topBeforeCount).toBe(1);
    expect(topAfterCount).toBe(1);
    expect(loopARequests).toHaveLength(2);
    expect(loopBRequests).toHaveLength(2);

    // 2c. Cross-workflow parentExecutionId MUST be rejected with 400
    const otherWfId = await createWorkflow('Other Workflow', { nodes: [], edges: [] });
    const wrongParent = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: {
        workflowId: otherWfId,
        env: 'DEV',
        mode: 'retry_failed',
        parentExecutionId: fullExecId,
      },
    });
    expect(wrongParent.statusCode).toBe(400);

    // 2d. Patch failed B2 item and run retry_failed:
    // MUST NOT re-fire Top Before POST, Top After POST, or Loop A (with Loop B's payload)!
    const failedB = fullDetail.itemLogs.find((it) => it.status === 'failed' && it.loopNodeId === 'lp_b')!;
    expect(failedB).toBeDefined();
    await backend.app.inject({
      method: 'PATCH',
      url: `/api/executions/${fullExecId}/items/${failedB.id}`,
      payload: { mappedPayload: { id: 'B2', failMe: false } },
    });

    const retryStart = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: {
        workflowId: wfId,
        env: 'DEV',
        mode: 'retry_failed',
        parentExecutionId: fullExecId,
      },
    });
    expect(retryStart.statusCode).toBe(202);
    const retryDetail = await waitForExecutionDone(retryStart.json().execution.id);
    expect(retryDetail.status).toBe('completed');
    expect(retryDetail.totalItems).toBe(1);
    expect(retryDetail.successCount).toBe(1);
    expect(retryDetail.failedCount).toBe(0);
    // Exact request counts prove zero duplicate side effects!
    expect(topBeforeCount).toBe(1);
    expect(topAfterCount).toBe(1);
    expect(loopARequests).toHaveLength(2);
    expect(loopBRequests).toHaveLength(3);

    // 2e. Resume-on-resume (3 generations): grandparent successes MUST NOT be re-run!
    const chainWfId = await createWorkflow('Multi-Hop Resume', {
      nodes: [
        {
          id: 'ex_c',
          type: 'excel_input',
          position: { x: 0, y: 0 },
          data: {
            label: 'Rows',
            config: {
              columns: ['id', 'shouldFail'],
              rows: [
                { id: 'G0', shouldFail: false },
                { id: 'G1', shouldFail: true },
                { id: 'G2', shouldFail: true },
              ],
            },
          },
        },
        {
          id: 'lp_c',
          type: 'loop',
          position: { x: 200, y: 0 },
          data: { label: 'Loop', config: { concurrency: 1, delayMs: 0, stopOnConsecutiveErrors: 5 } },
        },
        {
          id: 'ht_c',
          type: 'http_request',
          position: { x: 400, y: 0 },
          data: {
            label: 'POST',
            config: {
              connectionId: DEMO_CONNECTION_ID,
              method: 'POST',
              path: '/api/v1/records',
              bodyMode: 'mapped',
              bodyExpression: '{{loop.item}}',
            },
          },
        },
      ],
      edges: [
        { id: 'ec1', source: 'ex_c', target: 'lp_c' },
        { id: 'ec2', source: 'lp_c', sourceHandle: 'item', target: 'ht_c' },
      ],
    });

    // Gen 1: G0 succeeds, G1 & G2 fail
    const gen1Start = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: chainWfId, env: 'DEV', mode: 'full' },
    });
    const gen1Id = gen1Start.json().execution.id as string;
    const gen1 = await waitForExecutionDone(gen1Id);
    expect(gen1.successCount).toBe(1);
    expect(gen1.failedCount).toBe(2);

    // Gen 2 (resume of Gen 1): fix G1 only -> skips G0, runs G1 (OK) & G2 (fail)
    const wfDoc = (await backend.app.inject({ method: 'GET', url: `/api/workflows/${chainWfId}` })).json().item;
    const g2Graph = structuredClone(wfDoc.graph);
    g2Graph.nodes[0].data.config.rows[1].shouldFail = false;

    const gen2Start = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: {
        workflowId: chainWfId,
        env: 'DEV',
        mode: 'resume_incomplete',
        parentExecutionId: gen1Id,
        graphOverride: g2Graph,
      },
    });
    const gen2Id = gen2Start.json().execution.id as string;
    const gen2 = await waitForExecutionDone(gen2Id);
    expect(gen2.skippedCount).toBe(1);
    expect(gen2.successCount).toBe(1);
    expect(gen2.failedCount).toBe(1);

    // Gen 3 (resume of Gen 2): fix G2 -> MUST skip BOTH G0 (from grandparent!) and G1 (from parent!)
    const g3Graph = structuredClone(g2Graph);
    g3Graph.nodes[0].data.config.rows[2].shouldFail = false;

    const beforeGen3Count = recordRequests.length;
    const gen3Start = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: {
        workflowId: chainWfId,
        env: 'DEV',
        mode: 'resume_incomplete',
        parentExecutionId: gen2Id,
        graphOverride: g3Graph,
      },
    });
    const gen3 = await waitForExecutionDone(gen3Start.json().execution.id);
    expect(gen3.status).toBe('completed');
    expect(gen3.skippedCount).toBe(2);
    expect(gen3.totalItems).toBe(1);
    expect(gen3.successCount).toBe(1);
    expect(recordRequests.slice(beforeGen3Count).map((r) => r.id)).toEqual(['G2']);
  });

  it('Item 3: uncaught body errors (bad URL / bad JSON) are captured per-row as failed item logs even with concurrency > 1', async () => {
    const wfId = await createWorkflow('Per-Row Body Error Capture', {
      nodes: [
        {
          id: 'ex_err',
          type: 'excel_input',
          position: { x: 0, y: 0 },
          data: {
            label: 'Rows',
            config: {
              columns: ['id', 'targetUrl'],
              rows: [
                { id: 'OK1', targetUrl: `http://127.0.0.1:${mockPort}/api/v1/records` },
                { id: 'BAD_URL', targetUrl: 'http://[::1:bad-url' },
                { id: 'OK2', targetUrl: `http://127.0.0.1:${mockPort}/api/v1/records` },
              ],
            },
          },
        },
        {
          id: 'lp_err',
          type: 'loop',
          position: { x: 200, y: 0 },
          data: { label: 'Loop', config: { concurrency: 2, delayMs: 0, stopOnConsecutiveErrors: 5 } },
        },
        {
          id: 'ht_err',
          type: 'http_request',
          position: { x: 400, y: 0 },
          data: {
            label: 'POST Dynamic URL',
            config: {
              method: 'POST',
              path: '{{loop.item.targetUrl}}',
              queryParams: [{ key: 'row', value: '{{loop.item.id}}', enabled: true }],
              bodyMode: 'mapped',
              bodyExpression: '{{loop.item}}',
            },
          },
        },
      ],
      edges: [
        { id: 'ee1', source: 'ex_err', target: 'lp_err' },
        { id: 'ee2', source: 'lp_err', sourceHandle: 'item', target: 'ht_err' },
      ],
    });

    const startRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: wfId, env: 'DEV', mode: 'full' },
    });
    const detail = await waitForExecutionDone(startRes.json().execution.id);
    expect(detail.status).toBe('completed');
    expect(detail.totalItems).toBe(3);
    expect(detail.successCount).toBe(2);
    expect(detail.failedCount).toBe(1);
    expect(recordRequests.map((r) => r.id).sort()).toEqual(['OK1', 'OK2']);

    const badLog = detail.itemLogs.find((it) => it.itemIndex === 1)!;
    expect(badLog).toBeDefined();
    expect(badLog.status).toBe('failed');
    expect(badLog.errorMessage).toBeTruthy();
  });

  it('Item 4: Raw SQL binds {{...}} as parameters on all 4 dialects and executes O\'Brien safely on SQLite', async () => {
    const malicious = "O'Brien'; DROP TABLE demo_customers; --";
    const ctx = { input: { name: malicious, q: "O'Brien", role: 'OPS' } };

    const cfgQuoted: DbOperationConfig = {
      operation: 'raw_sql',
      table: '',
      selectColumns: '*',
      columns: [],
      where: [],
      orderBy: '',
      limit: 100,
      returning: true,
      allowBulkWithoutWhere: false,
      rawSql:
        "SELECT * FROM demo_customers WHERE full_name = '{{input.name}}' AND role = :r AND bio LIKE '%{{input.q}}%'",
      rawParams: [{ name: 'r', value: '{{input.role}}', valueType: 'string' }],
      timeoutMs: 15000,
    };

    const dialects: Array<{ dialect: DbDialect; expectedPlaceholders: string[] }> = [
      { dialect: 'sqlite', expectedPlaceholders: ['?', '?', '?'] },
      { dialect: 'mysql', expectedPlaceholders: ['?', '?', '?'] },
      { dialect: 'postgres', expectedPlaceholders: ['$1', '$2', '$3'] },
      { dialect: 'mssql', expectedPlaceholders: ['@p0', '@p1', '@p2'] },
    ];

    for (const { dialect, expectedPlaceholders } of dialects) {
      const built = buildParameterizedSql(cfgQuoted, dialect, ctx);
      expect(built.sql).not.toContain("O'Brien");
      expect(built.sql).not.toContain('DROP TABLE');
      expect(built.sql).toBe(
        `SELECT * FROM demo_customers WHERE full_name = ${expectedPlaceholders[0]} AND role = ${expectedPlaceholders[1]} AND bio LIKE ${expectedPlaceholders[2]}`
      );
      expect(built.params).toEqual([malicious, 'OPS', "%O'Brien%"]);
    }

    // Also test unquoted {{input.name}}
    const builtUnquoted = buildParameterizedSql(
      { ...cfgQuoted, rawSql: 'SELECT * FROM demo_customers WHERE full_name = {{input.name}}' },
      'postgres',
      ctx
    );
    expect(builtUnquoted.sql).toBe('SELECT * FROM demo_customers WHERE full_name = $1');
    expect(builtUnquoted.params).toEqual([malicious]);

    // Live SQLite execution: INSERT then SELECT O'Brien using inline {{input.*}} Raw SQL!
    const sqlWfId = await createWorkflow("Raw SQL O'Brien Live", {
      nodes: [
        {
          id: 'mf_ob',
          type: 'manual_form',
          position: { x: 0, y: 0 },
          data: {
            label: 'Input',
            config: {
              mode: 'json',
              rawJson: JSON.stringify({
                email: 'obrien@corp.th',
                fullName: "Connor O'Brien",
                role: 'USER',
              }),
            },
          },
        },
        {
          id: 'db_ins',
          type: 'db_operation',
          position: { x: 220, y: 0 },
          data: {
            label: 'Insert Raw',
            config: {
              connectionId: DEMO_DB_CONNECTION_ID,
              operation: 'raw_sql',
              rawSql:
                "INSERT INTO demo_customers (email, full_name, role) VALUES ('{{input.email}}', '{{input.fullName}}', {{input.role}})",
            },
          },
        },
        {
          id: 'db_sel',
          type: 'db_operation',
          position: { x: 440, y: 0 },
          data: {
            label: 'Select Raw',
            config: {
              connectionId: DEMO_DB_CONNECTION_ID,
              operation: 'raw_sql',
              rawSql: "SELECT email, full_name, role FROM demo_customers WHERE full_name = '{{mf_ob.fullName}}'",
            },
          },
        },
      ],
      edges: [
        { id: 'eo1', source: 'mf_ob', target: 'db_ins' },
        { id: 'eo2', source: 'db_ins', target: 'db_sel' },
      ],
    });

    const sqlStart = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: sqlWfId, env: 'DEV', mode: 'full' },
    });
    const sqlDetail = await waitForExecutionDone(sqlStart.json().execution.id);
    expect(sqlDetail.status).toBe('completed');
    const selRun = sqlDetail.nodeRuns.find((r) => r.nodeId === 'db_sel')!;
    expect(selRun.output.ok).toBe(true);
    expect((selRun.output.rows as Array<{ full_name: string }>)[0].full_name).toBe("Connor O'Brien");
  });

  it('Item 5 & Tier 3 #11: Excel -> If -> Wait -> Loop delivers all rows, and nested loop counters do not double-count', async () => {
    // 5a. Excel -> If (true) -> Wait -> Loop -> HTTP POST
    const wfId = await createWorkflow('Excel -> If -> Wait -> Loop', {
      nodes: [
        {
          id: 'ex5',
          type: 'excel_input',
          position: { x: 0, y: 0 },
          data: {
            label: 'Excel',
            config: {
              columns: ['id', 'enabled'],
              rows: [
                { id: 'Row1', enabled: 'yes' },
                { id: 'Row2', enabled: 'yes' },
                { id: 'Row3', enabled: 'yes' },
              ],
            },
          },
        },
        {
          id: 'if5',
          type: 'if_condition',
          position: { x: 200, y: 0 },
          data: {
            label: 'If Ready',
            config: {
              combinator: 'AND',
              conditions: [{ left: '{{input.enabled}}', operator: 'eq', right: 'yes' }],
            },
          },
        },
        {
          id: 'w5',
          type: 'wait',
          position: { x: 400, y: 0 },
          data: { label: 'Short Wait', config: { delayMs: 5, note: '' } },
        },
        {
          id: 'lp5',
          type: 'loop',
          position: { x: 600, y: 0 },
          data: { label: 'Loop', config: { concurrency: 1, delayMs: 0, stopOnConsecutiveErrors: 5 } },
        },
        {
          id: 'ht5',
          type: 'http_request',
          position: { x: 800, y: 0 },
          data: {
            label: 'POST',
            config: {
              connectionId: DEMO_CONNECTION_ID,
              method: 'POST',
              path: '/api/v1/records',
              bodyMode: 'mapped',
              bodyExpression: '{{loop.item}}',
            },
          },
        },
      ],
      edges: [
        { id: 'e5_1', source: 'ex5', target: 'if5' },
        { id: 'e5_2', source: 'if5', sourceHandle: 'true', target: 'w5' },
        { id: 'e5_3', source: 'w5', target: 'lp5' },
        { id: 'e5_4', source: 'lp5', sourceHandle: 'item', target: 'ht5' },
      ],
    });

    const start5 = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: wfId, env: 'DEV', mode: 'full' },
    });
    const detail5 = await waitForExecutionDone(start5.json().execution.id);
    expect(detail5.status).toBe('completed');
    expect(detail5.totalItems).toBe(3);
    expect(detail5.successCount).toBe(3);
    expect(recordRequests.map((r) => r.id)).toEqual(['Row1', 'Row2', 'Row3']);

    // 5b + Tier 3 #11: Nested loop (Outer -> If -> Inner Loop) with 1 failing sub-item & continueOnError=false
    const nestedWfId = await createWorkflow('Nested Loop Counters & If Passthrough', {
      nodes: [
        {
          id: 'ex_n',
          type: 'excel_input',
          position: { x: 0, y: 0 },
          data: {
            label: 'Groups',
            config: {
              columns: ['group', 'items'],
              rows: [
                { group: 'G1', items: [{ code: 'S1', failSub: false }, { code: 'S2', failSub: false }] },
                { group: 'G2', items: [{ code: 'S3', failSub: true }, { code: 'S4', failSub: false }] },
              ],
            },
          },
        },
        {
          id: 'lp_outer',
          type: 'loop',
          position: { x: 200, y: 0 },
          data: { label: 'Outer Loop', config: { concurrency: 1, delayMs: 0, stopOnConsecutiveErrors: 5 } },
        },
        {
          id: 'if_in',
          type: 'if_condition',
          position: { x: 380, y: 0 },
          data: {
            label: 'Check Group',
            config: {
              combinator: 'AND',
              conditions: [{ left: '{{loop.item.group}}', operator: 'is_not_empty', right: '' }],
            },
          },
        },
        {
          id: 'lp_inner',
          type: 'loop',
          position: { x: 560, y: 0 },
          data: {
            label: 'Inner Loop',
            config: {
              concurrency: 1,
              delayMs: 0,
              stopOnConsecutiveErrors: 5,
              continueOnError: false,
            },
          },
        },
        {
          id: 'ht_sub',
          type: 'http_request',
          position: { x: 740, y: 0 },
          data: {
            label: 'POST Sub',
            config: {
              connectionId: DEMO_CONNECTION_ID,
              method: 'POST',
              path: '/api/v1/sub',
              bodyMode: 'mapped',
              bodyExpression: '{{loop.item}}',
            },
          },
        },
      ],
      edges: [
        { id: 'en1', source: 'ex_n', target: 'lp_outer' },
        { id: 'en2', source: 'lp_outer', sourceHandle: 'item', target: 'if_in' },
        { id: 'en3', source: 'if_in', sourceHandle: 'true', target: 'lp_inner' },
        { id: 'en4', source: 'lp_inner', sourceHandle: 'item', target: 'ht_sub' },
      ],
    });

    const startN = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: nestedWfId, env: 'DEV', mode: 'full' },
    });
    const detailN = await waitForExecutionDone(startN.json().execution.id);
    expect(detailN.status).toBe('completed');
    // All 4 sub-items ran through If -> Inner Loop!
    expect(subRequests.map((s) => s.code)).toEqual(['S1', 'S2', 'S3', 'S4']);
    // Execution-level counters track ONLY depth-0 outer items (2 total: 1 OK, 1 Failed — NOT 6 total / 2 Failed!)
    expect(detailN.totalItems).toBe(2);
    expect(detailN.successCount).toBe(1);
    expect(detailN.failedCount).toBe(1);
  });

  it('Items 7, 8, 10, 11: mixed JSON body, clean top-level set_fields, duplicate label scoping, and loud errors on unsupported loop/composite nodes', async () => {
    // Items 7 & 8: Manual Form -> Set Fields -> HTTP POST (mapped {{input}}) AND HTTP POST (mixed JSON body)
    const wfCleanId = await createWorkflow('Clean Set Fields + Mixed JSON Body', {
      nodes: [
        {
          id: 'mf_c',
          type: 'manual_form',
          position: { x: 0, y: 0 },
          data: {
            label: 'Form',
            config: {
              mode: 'json',
              rawJson: JSON.stringify({ email: 'clean@corp.th', age: 29 }),
            },
          },
        },
        {
          id: 'sf_c',
          type: 'set_fields',
          position: { x: 200, y: 0 },
          data: {
            label: 'Enrich',
            config: {
              keepExisting: true,
              fields: [{ key: 'tag', value: 'VIP', valueType: 'string' }],
            },
          },
        },
        {
          id: 'ht_mapped',
          type: 'http_request',
          position: { x: 400, y: 0 },
          data: {
            label: 'POST Clean Mapped',
            config: {
              connectionId: DEMO_CONNECTION_ID,
              method: 'POST',
              path: '/api/v1/echo-clean',
              bodyMode: 'mapped',
              bodyExpression: '{{input}}',
            },
          },
        },
        {
          id: 'ht_mixed_json',
          type: 'http_request',
          position: { x: 620, y: 0 },
          data: {
            label: 'POST Mixed JSON',
            config: {
              connectionId: DEMO_CONNECTION_ID,
              method: 'POST',
              path: '/api/v1/echo-clean',
              bodyMode: 'json',
              rawBody: '{"email": "{{sf_c.email}}", "age": {{sf_c.age}}, "tag": "{{sf_c.tag}}"}',
            },
          },
        },
      ],
      edges: [
        { id: 'ec_1', source: 'mf_c', target: 'sf_c' },
        { id: 'ec_2', source: 'sf_c', target: 'ht_mapped' },
        { id: 'ec_3', source: 'ht_mapped', target: 'ht_mixed_json' },
      ],
    });

    const cleanStart = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: wfCleanId, env: 'DEV', mode: 'full' },
    });
    const cleanDetail = await waitForExecutionDone(cleanStart.json().execution.id);
    expect(cleanDetail.status).toBe('completed');
    expect(cleanBodyReceived).toHaveLength(2);
    // Item 8: NO junk item/items/rows keys on body sent from top-level set_fields!
    expect(cleanBodyReceived[0]).toEqual({ email: 'clean@corp.th', age: 29, tag: 'VIP' });
    expect('item' in cleanBodyReceived[0]).toBe(false);
    expect('items' in cleanBodyReceived[0]).toBe(false);
    expect('rows' in cleanBodyReceived[0]).toBe(false);
    // Item 7: Mixed quoted + unquoted JSON body parsed & delivered cleanly!
    expect(cleanBodyReceived[1]).toEqual({ email: 'clean@corp.th', age: 29, tag: 'VIP' });

    // Item 10: Duplicate labels on parallel branches resolve to upstream ancestor, NOT later-executed sibling!
    const dupWfId = await createWorkflow('Duplicate Label Branch Isolation', {
      nodes: [
        {
          id: 'h_branch_a',
          type: 'http_request',
          position: { x: 0, y: 0 },
          data: {
            label: 'Shared Fetch',
            config: {
              connectionId: DEMO_CONNECTION_ID,
              method: 'GET',
              path: '/api/v1/branch-val?v=FROM_A',
              bodyMode: 'none',
            },
          },
        },
        {
          id: 'h_branch_b',
          type: 'http_request',
          position: { x: 0, y: 200 },
          data: {
            label: 'Shared Fetch',
            config: {
              connectionId: DEMO_CONNECTION_ID,
              method: 'GET',
              path: '/api/v1/branch-val?v=FROM_B',
              bodyMode: 'none',
            },
          },
        },
        {
          id: 'h_use_a',
          type: 'http_request',
          position: { x: 300, y: 0 },
          data: {
            label: 'Use Branch A',
            config: {
              connectionId: DEMO_CONNECTION_ID,
              method: 'POST',
              path: '/api/v1/echo-clean',
              bodyMode: 'json',
              rawBody: '{"picked": "{{$(\\"Shared Fetch\\").body.val}}"}',
            },
          },
        },
      ],
      edges: [{ id: 'ed1', source: 'h_branch_a', target: 'h_use_a' }],
    });

    const dupStart = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: dupWfId, env: 'DEV', mode: 'full' },
    });
    const dupDetail = await waitForExecutionDone(dupStart.json().execution.id);
    expect(dupDetail.status).toBe('completed');
    expect(cleanBodyReceived[cleanBodyReceived.length - 1]).toEqual({ picked: 'FROM_A' });

    // Item 11a: Unsupported node (`export_excel`) inside Loop body fails loudly (not silent success!)
    const badLoopWfId = await createWorkflow('Unsupported Node In Loop Body', {
      nodes: [
        {
          id: 'ex_u',
          type: 'excel_input',
          position: { x: 0, y: 0 },
          data: { label: 'Rows', config: { columns: ['id'], rows: [{ id: '1' }] } },
        },
        {
          id: 'lp_u',
          type: 'loop',
          position: { x: 200, y: 0 },
          data: { label: 'Loop', config: { concurrency: 1, delayMs: 0, stopOnConsecutiveErrors: 5 } },
        },
        {
          id: 'exp_u',
          type: 'export_excel',
          position: { x: 400, y: 0 },
          data: { label: 'Bad Export', config: { format: 'csv', fileName: 'bad' } },
        },
      ],
      edges: [
        { id: 'eu1', source: 'ex_u', target: 'lp_u' },
        { id: 'eu2', source: 'lp_u', sourceHandle: 'item', target: 'exp_u' },
      ],
    });
    const badLoopStart = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: badLoopWfId, env: 'DEV', mode: 'full' },
    });
    const badLoopDetail = await waitForExecutionDone(badLoopStart.json().execution.id);
    expect(badLoopDetail.failedCount).toBe(1);
    expect(badLoopDetail.successCount).toBe(0);
    expect(badLoopDetail.itemLogs[0].errorMessage).toContain('not supported inside a Loop body');

    // Item 11b: Unsupported node (`loop`) inside Composite Component throws explicit error!
    const badCompRes = await backend.app.inject({
      method: 'POST',
      url: '/api/custom-nodes',
      payload: {
        name: 'Bad Composite With Loop',
        kind: 'composite',
        subGraph: {
          nodes: [
            { id: 'cin', type: 'component_input', position: { x: 0, y: 0 }, data: { label: 'In', config: {} } },
            { id: 'lp_in', type: 'loop', position: { x: 200, y: 0 }, data: { label: 'Inner Loop', config: {} } },
            { id: 'cout', type: 'component_output', position: { x: 400, y: 0 }, data: { label: 'Out', config: {} } },
          ],
          edges: [
            { id: 'ce1', source: 'cin', target: 'lp_in' },
            { id: 'ce2', source: 'lp_in', sourceHandle: 'done', target: 'cout' },
          ],
        },
      },
    });
    expect(badCompRes.statusCode).toBe(201);
    const badCompId = badCompRes.json().item.id as string;
    const testBadComp = await backend.app.inject({
      method: 'POST',
      url: `/api/custom-nodes/${badCompId}/test`,
      payload: { sampleInput: [{ a: 1 }], env: 'DEV' },
    });
    expect(testBadComp.statusCode).toBe(400);
    expect(testBadComp.json().error).toContain('not supported inside a Composite Component');
  });

  it('Item 6 & Tier 3 #9/#10: SSE stream emits event IDs + supports ?after= resume, xlsx preserves __proto__, and CSV/XLSX neutralize formula injection', async () => {
    // Item 6: SSE stream emits id: lines and honors ?after= cursor
    const simpleWfId = await createWorkflow('SSE Resume Cursor', {
      nodes: [
        {
          id: 'mf_sse',
          type: 'manual_form',
          position: { x: 0, y: 0 },
          data: { label: 'Form', config: { mode: 'json', rawJson: '{"k":"v"}' } },
        },
      ],
      edges: [],
    });
    const sseRun = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: simpleWfId, env: 'DEV', mode: 'full' },
    });
    const sseExecId = sseRun.json().execution.id as string;
    await waitForExecutionDone(sseExecId);

    const fullStream = await backend.app.inject({
      method: 'GET',
      url: `/api/executions/${sseExecId}/stream`,
    });
    expect(fullStream.statusCode).toBe(200);
    expect(fullStream.body).toContain('id: 0\n');
    const allFrames = fullStream.body.split('\n\n').filter((f) => f.includes('data: '));
    expect(allFrames.length).toBeGreaterThanOrEqual(2);

    const resumedStream = await backend.app.inject({
      method: 'GET',
      url: `/api/executions/${sseExecId}/stream?after=0`,
    });
    expect(resumedStream.body).not.toContain('id: 0\n');
    const resumedFrames = resumedStream.body.split('\n\n').filter((f) => f.includes('data: '));
    expect(resumedFrames.length).toBe(allFrames.length - 1);

    // Tier 3 #9: .xlsx __proto__ column preserved as own property
    const wbIn = new ExcelJS.Workbook();
    const wsIn = wbIn.addWorksheet('Sheet1');
    wsIn.addRow(['__proto__', 'name']);
    wsIn.addRow(['bar', 'Bob']);
    const xlsxBuf = Buffer.from(await wbIn.xlsx.writeBuffer());
    const parsedXlsx = await parseSpreadsheetBuffer(xlsxBuf, 'proto.xlsx');
    expect(parsedXlsx.columns).toEqual(['__proto__', 'name']);
    expect(Object.prototype.hasOwnProperty.call(parsedXlsx.rows[0], '__proto__')).toBe(true);
    expect(parsedXlsx.rows[0]['__proto__']).toBe('bar');
    expect(Object.getPrototypeOf(parsedXlsx.rows[0])).toBe(Object.prototype);

    // Tier 3 #10: CSV & XLSX formula injection neutralization + { formula } object coercion
    const csvStr = formatSheetToCsvString(
      ['=BAD_HDR', 'formula', 'plus', 'minus', 'at', 'num'],
      [
        {
          '=BAD_HDR': 'ok',
          formula: '=SUM(A1:A10)',
          plus: '+1+1',
          minus: '-cmd|calc',
          at: '@SUM(1,2)',
          num: -42,
        },
      ]
    );
    expect(csvStr).toContain("'=BAD_HDR");
    expect(csvStr).toContain("'=SUM(A1:A10)");
    expect(csvStr).toContain("'+1+1");
    expect(csvStr).toContain("'-cmd|calc");
    expect(csvStr).toContain("'@SUM(1,2)");
    expect(csvStr).toContain(',-42'); // numeric -42 stays numeric

    const exportDir = path.join(tempDir, 'formula-exports');
    const fakeItems: ExecutionItemLog[] = [
      {
        id: 'item_f1',
        executionId: 'exec_formula_1',
        loopNodeId: 'lp_1',
        itemIndex: 0,
        status: 'success',
        originalRow: {
          name: '=HYPERLINK("http://evil")',
          objFormula: { formula: 'SUM(1,2)' } as unknown,
        },
        mappedPayload: {},
        httpMethod: 'POST',
        requestUrl: 'http://example.test',
        maskedHeaders: null,
        requestBody: null,
        httpStatus: 200,
        responseBody: { msg: '+EVIL()' },
        errorMessage: null,
        durationMs: 10,
        createdAt: new Date().toISOString(),
      },
    ];

    const repXlsx = await generateExportReport(
      fakeItems,
      {
        format: 'xlsx',
        fileName: 'report',
        extractResponseFields: [{ columnName: 'respMsg', path: 'body.msg' }],
      },
      exportDir,
      'exec_formula_1'
    );
    const wbOut = new ExcelJS.Workbook();
    await wbOut.xlsx.readFile(repXlsx.filePath);
    const wsOut = wbOut.getWorksheet(1)!;
    const row2 = wsOut.getRow(2);
    expect(row2.getCell(1).value).toBe('\'=HYPERLINK("http://evil")');
    // Object `{ formula: 'SUM(1,2)' }` MUST be stringified, NOT written as an ExcelJS Formula cell!
    expect(row2.getCell(2).type).not.toBe(ExcelJS.ValueType.Formula);
    expect(String(row2.getCell(2).value)).toBe('{"formula":"SUM(1,2)"}');
    expect(row2.getCell(8).value).toBe("'+EVIL()");

    const dataXlsx = await generateDataExport(
      [{ note: '=1+1', phone: '0812345678', count: -5 }],
      { format: 'xlsx', fileName: 'data-export', preserveLeadingZeros: true },
      exportDir,
      'exec_formula_2'
    );
    const wbData = new ExcelJS.Workbook();
    await wbData.xlsx.readFile(dataXlsx.filePath);
    const wsData = wbData.getWorksheet(1)!;
    expect(wsData.getRow(2).getCell(1).value).toBe("'=1+1");
    expect(wsData.getRow(2).getCell(2).value).toBe('0812345678');
    expect(wsData.getRow(2).getCell(3).value).toBe(-5);
  });
});
