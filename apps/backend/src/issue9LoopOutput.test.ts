import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import Fastify from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  isExternalizedLoopOutput,
  LOOP_INLINE_ITEMS_LIMIT,
  LOOP_PREVIEW_ITEMS_LIMIT,
  type ExecutionDetail,
  type ExecutionNodeOutputResponse,
  type ExecutionStreamEvent,
} from '@api-ops/shared';
import { buildApp } from './server.js';
import { createDatabase } from './db/index.js';
import { DEMO_CONNECTION_ID } from './db/seed.js';
import {
  getExecutionDetail,
  getExecutionNodeOutput,
  loadResumeAncestorContext,
  loadRetryParentContext,
  runRegistry,
} from './engine/executor.js';

describe('Issue #9 — Externalized loop output_json, Merge extra_json, capped hydration & lazy node output', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-issue9-'));
  const mockServer = Fastify({ logger: false });
  let mockPort = 0;
  let backend: Awaited<ReturnType<typeof buildApp>>;
  let apiCalls: Array<Record<string, unknown>> = [];

  beforeAll(async () => {
    mockServer.post('/api/v1/bulk-items', async (req, reply) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      apiCalls.push(body);
      if (body.shouldFail === true || body.shouldFail === 'true') {
        return reply.code(400).send({ error: `Rejected ${String(body.code ?? '')}` });
      }
      return {
        ok: true,
        serverRef: `SRV-${String(body.code ?? 'X')}`,
        echoedAmount: Number(body.amount ?? 0),
      };
    });

    await mockServer.listen({ port: 0, host: '127.0.0.1' });
    const addr = mockServer.server.address();
    mockPort = typeof addr === 'object' && addr ? addr.port : 0;

    process.env.DEMO_API_BASE_URL = `http://127.0.0.1:${mockPort}`;
    backend = await buildApp({ dataDir: tempDir });
  });

  beforeEach(() => {
    apiCalls = [];
  });

  afterAll(async () => {
    await backend.app.close();
    await mockServer.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  async function createWorkflow(name: string, graph: Record<string, unknown>): Promise<string> {
    const res = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: { name, defaultEnv: 'DEV', graph },
    });
    expect(res.statusCode).toBe(201);
    return res.json().item.id as string;
  }

  async function waitForExecutionDone(execId: string): Promise<ExecutionDetail> {
    for (let i = 0; i < 120; i++) {
      const res = await backend.app.inject({
        method: 'GET',
        url: `/api/executions/${execId}`,
      });
      expect(res.statusCode).toBe(200);
      const item = res.json().item as ExecutionDetail;
      if (item.status !== 'running' && item.status !== 'paused') {
        return item;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`Execution ${execId} timed out`);
  }

  function makeBulkRows(count: number, failIndices: Set<number> = new Set(), padNoteChars = 0) {
    const pad = padNoteChars > 0 ? 'X'.repeat(padNoteChars) : '';
    return Array.from({ length: count }, (_, i) => ({
      code: `ROW-${String(i + 1).padStart(4, '0')}`,
      name: `User ${i + 1}`,
      amount: (i + 1) * 10,
      shouldFail: failIndices.has(i),
      ...(pad ? { notes: `${pad}_${i}` } : {}),
    }));
  }

  function buildLoopMergeExportGraph(
    rows: Array<Record<string, unknown>>,
    exportDataSource: 'auto' | 'upstream_items' | 'execution_logs' = 'upstream_items'
  ) {
    return {
      nodes: [
        {
          id: 'excel_1',
          type: 'excel_input',
          position: { x: 0, y: 0 },
          data: {
            label: 'Bulk Excel',
            config: {
              fileName: 'bulk.xlsx',
              columns: Object.keys(rows[0] ?? { code: '', name: '', amount: 0, shouldFail: false }),
              rows,
            },
          },
        },
        {
          id: 'mapper_1',
          type: 'field_mapper',
          position: { x: 200, y: 0 },
          data: {
            label: 'Map Payload',
            config: {
              targetFields: [
                { path: 'code', type: 'string', included: true },
                { path: 'name', type: 'string', included: true },
                { path: 'amount', type: 'number', included: true },
                { path: 'shouldFail', type: 'boolean', included: true },
                ...(rows[0] && 'notes' in rows[0]
                  ? [{ path: 'notes', type: 'string', included: true }]
                  : []),
              ],
              mappings: [
                { targetPath: 'code', sourceMode: 'column', sourceColumn: 'code' },
                { targetPath: 'name', sourceMode: 'column', sourceColumn: 'name' },
                {
                  targetPath: 'amount',
                  sourceMode: 'column',
                  sourceColumn: 'amount',
                  transforms: { trim: true, caseMode: 'none', castType: 'number', lookupTable: [] },
                },
                {
                  targetPath: 'shouldFail',
                  sourceMode: 'column',
                  sourceColumn: 'shouldFail',
                  transforms: { trim: true, caseMode: 'none', castType: 'boolean', lookupTable: [] },
                },
                ...(rows[0] && 'notes' in rows[0]
                  ? [{ targetPath: 'notes', sourceMode: 'column', sourceColumn: 'notes' }]
                  : []),
              ],
            },
          },
        },
        {
          id: 'loop_1',
          type: 'loop',
          position: { x: 400, y: 0 },
          data: {
            label: 'Main Loop',
            config: {
              concurrency: 5,
              delayMs: 0,
              stopOnConsecutiveErrors: 0,
              continueOnError: true,
            },
          },
        },
        {
          id: 'http_1',
          type: 'http_request',
          position: { x: 600, y: -60 },
          data: {
            label: 'POST Item',
            config: {
              connectionId: DEMO_CONNECTION_ID,
              method: 'POST',
              path: '/api/v1/bulk-items',
              bodyMode: 'mapped',
              bodyExpression: '{{loop.item}}',
            },
          },
        },
        {
          id: 'merge_1',
          type: 'merge',
          position: { x: 800, y: -60 },
          data: {
            label: 'Collect Extra',
            config: {
              mode: 'collect',
              includeOriginalRow: true,
              extraFields: [
                { key: 'mergedTag', expression: 'TAG-{{loop.item.code}}' },
                { key: 'serverRef', expression: '{{http_1.body.serverRef}}' },
              ],
            },
          },
        },
        {
          id: 'export_1',
          type: 'export_excel',
          position: { x: 620, y: 120 },
          data: {
            label: 'Export CSV',
            config: {
              format: 'csv',
              fileName: 'loop-export',
              dataSource: exportDataSource,
              includeOriginalFields: true,
              includeMetaColumns: true,
            },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'excel_1', target: 'mapper_1' },
        { id: 'e2', source: 'mapper_1', target: 'loop_1' },
        { id: 'e3', source: 'loop_1', sourceHandle: 'item', target: 'http_1' },
        { id: 'e4', source: 'http_1', target: 'merge_1' },
        { id: 'e5', source: 'loop_1', sourceHandle: 'done', target: 'export_1' },
      ],
    };
  }

  it('1. Externalizes large loop output_json, persists extra_json on item logs, and reconstructs full items via lazy endpoint', async () => {
    const rowCount = LOOP_INLINE_ITEMS_LIMIT + 25; // 75 rows (> 50 inline threshold)
    const wfId = await createWorkflow(
      'Bulk Loop Externalization',
      buildLoopMergeExportGraph(makeBulkRows(rowCount), 'upstream_items')
    );

    const runRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: wfId, env: 'DEV', mode: 'full' },
    });
    expect(runRes.statusCode).toBe(202);
    const execId = runRes.json().execution.id as string;
    const detail = await waitForExecutionDone(execId);

    expect(detail.status).toBe('completed');
    expect(detail.totalItems).toBe(rowCount);
    expect(detail.successCount).toBe(rowCount);
    expect(detail.failedCount).toBe(0);

    // Raw SQLite execution_node_runs.output_json for loop_1 MUST be compact & externalized
    const rawNodeRun = backend.dbCtx.sqlite
      .prepare('SELECT output_json FROM execution_node_runs WHERE execution_id = ? AND node_id = ?')
      .get(execId, 'loop_1') as { output_json: string };
    expect(rawNodeRun).toBeDefined();
    const rawLoopBytes = Buffer.byteLength(rawNodeRun.output_json, 'utf8');
    expect(rawLoopBytes).toBeLessThan(26 * 1024);

    const parsedLoopOut = JSON.parse(rawNodeRun.output_json) as Record<string, unknown>;
    expect(isExternalizedLoopOutput(parsedLoopOut)).toBe(true);
    if (isExternalizedLoopOutput(parsedLoopOut)) {
      expect(parsedLoopOut._executionId).toBe(execId);
      expect(parsedLoopOut._loopNodeId).toBe('loop_1');
      expect(parsedLoopOut._totalItems).toBe(rowCount);
      expect(parsedLoopOut.items.length).toBeLessThanOrEqual(LOOP_PREVIEW_ITEMS_LIMIT);
      expect(parsedLoopOut.total).toBe(rowCount);
      expect(parsedLoopOut.completed).toBe(rowCount);
      expect(parsedLoopOut.successCount).toBe(rowCount);
      expect(parsedLoopOut.failedCount).toBe(0);
    }

    // execution_item_logs MUST persist extra_json for every row
    const extraCountRow = backend.dbCtx.sqlite
      .prepare(
        'SELECT count(*) AS n FROM execution_item_logs WHERE execution_id = ? AND loop_node_id = ? AND extra_json IS NOT NULL'
      )
      .get(execId, 'loop_1') as { n: number };
    expect(extraCountRow.n).toBe(rowCount);

    // Paged items endpoint parses extra_json back onto item.extra
    const pagedRes = await backend.app.inject({
      method: 'GET',
      url: `/api/executions/${execId}/items?limit=10`,
    });
    expect(pagedRes.statusCode).toBe(200);
    expect(pagedRes.json().items[0].extra).toEqual({
      mergedTag: 'TAG-ROW-0001',
      serverRef: 'SRV-ROW-0001',
    });

    // Lazy single-node endpoint reconstructs ALL 75 items in exact order with extra intact
    const lazyRes = await backend.app.inject({
      method: 'GET',
      url: `/api/executions/${execId}/node-runs/loop_1/output`,
    });
    expect(lazyRes.statusCode).toBe(200);
    const lazyBody = lazyRes.json() as ExecutionNodeOutputResponse;
    expect(lazyBody.executionId).toBe(execId);
    expect(lazyBody.nodeId).toBe('loop_1');
    expect(lazyBody.outputFullBytes).toBeGreaterThan(rawLoopBytes);
    const fullLoop = lazyBody.output as {
      _itemsExternalized?: boolean;
      items: Array<{ itemIndex: number; extra: Record<string, unknown> }>;
      total: number;
      successCount: number;
    };
    expect(fullLoop._itemsExternalized).toBeUndefined();
    expect(fullLoop.total).toBe(rowCount);
    expect(fullLoop.successCount).toBe(rowCount);
    expect(fullLoop.items).toHaveLength(rowCount);
    expect(fullLoop.items[0].itemIndex).toBe(0);
    expect(fullLoop.items[0].extra).toEqual({
      mergedTag: 'TAG-ROW-0001',
      serverRef: 'SRV-ROW-0001',
    });
    expect(fullLoop.items[rowCount - 1].itemIndex).toBe(rowCount - 1);
    expect(fullLoop.items[rowCount - 1].extra).toEqual({
      mergedTag: `TAG-ROW-${String(rowCount).padStart(4, '0')}`,
      serverRef: `SRV-ROW-${String(rowCount).padStart(4, '0')}`,
    });
  });

  it('2. retry_failed & resume_incomplete (including replayed externalized loop -> export_excel fallback) preserve identical export rows and Merge extra fields', async () => {
    const rowCount = 60;
    const wfId = await createWorkflow(
      'Replay Loop + Merge Extra + Export',
      buildLoopMergeExportGraph(makeBulkRows(rowCount, new Set([5, 42])), 'auto')
    );

    // Run 1 (full): 58 succeed, 2 fail (indices 5 & 42)
    const run1Res = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: wfId, env: 'DEV', mode: 'full' },
    });
    const run1Id = run1Res.json().execution.id as string;
    const run1 = await waitForExecutionDone(run1Id);
    expect(run1.successCount).toBe(58);
    expect(run1.failedCount).toBe(2);

    // Verify loadRetryParentContext hydrates externalized loop_1 with all 60 items + extra
    const retryCtx = await loadRetryParentContext(backend.dbCtx, run1Id);
    const hydratedParentLoop = retryCtx.savedParentNodeOutputs.get('loop_1') as {
      items: Array<{ itemIndex: number; extra: Record<string, unknown> }>;
    };
    expect(hydratedParentLoop.items).toHaveLength(rowCount);
    expect(hydratedParentLoop.items[0].extra).toEqual({
      mergedTag: 'TAG-ROW-0001',
      serverRef: 'SRV-ROW-0001',
    });

    // Patch failed rows 5 & 42 so retry_failed succeeds
    const failedItems = run1.itemLogs.filter((it) => it.status === 'failed');
    expect(failedItems).toHaveLength(2);
    for (const fi of failedItems) {
      const patchRes = await backend.app.inject({
        method: 'PATCH',
        url: `/api/executions/${run1Id}/items/${fi.id}`,
        payload: { setFields: { shouldFail: false }, reason: 'Fix failure flag' },
      });
      expect(patchRes.statusCode).toBe(200);
    }

    // Run 2 (retry_failed): runs ONLY the 2 failed rows
    apiCalls = [];
    const retryRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: wfId, env: 'DEV', mode: 'retry_failed', parentExecutionId: run1Id },
    });
    const retryId = retryRes.json().execution.id as string;
    const retryDetail = await waitForExecutionDone(retryId);
    expect(retryDetail.status).toBe('completed');
    expect(retryDetail.totalItems).toBe(2);
    expect(retryDetail.successCount).toBe(2);
    expect(retryDetail.failedCount).toBe(0);
    expect(apiCalls).toHaveLength(2);
    expect(retryDetail.itemLogs.map((i) => i.extra)).toEqual([
      { mergedTag: 'TAG-ROW-0006', serverRef: 'SRV-ROW-0006' },
      { mergedTag: 'TAG-ROW-0043', serverRef: 'SRV-ROW-0043' },
    ]);

    // Now test ALL-SUCCEEDED Run A -> Replayed Loop on resume_incomplete & retry_failed -> Export Excel fallback!
    const cleanWfId = await createWorkflow(
      'Clean 60-Row Replay Export',
      buildLoopMergeExportGraph(makeBulkRows(rowCount), 'auto')
    );
    const cleanRunRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: cleanWfId, env: 'DEV', mode: 'full' },
    });
    const cleanRunId = cleanRunRes.json().execution.id as string;
    const cleanRun = await waitForExecutionDone(cleanRunId);
    expect(cleanRun.status).toBe('completed');
    expect(cleanRun.successCount).toBe(rowCount);

    // Run resume_incomplete on cleanRunId -> all 60 rows skipped (0 HTTP calls, allItemLogs empty!),
    // loop_1 replays hydrated items from cleanRunId, export_excel falls back to primarySourceOutput.items!
    apiCalls = [];
    const resumeReplayRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: {
        workflowId: cleanWfId,
        env: 'DEV',
        mode: 'resume_incomplete',
        parentExecutionId: cleanRunId,
      },
    });
    const resumeReplayId = resumeReplayRes.json().execution.id as string;
    const resumeReplay = await waitForExecutionDone(resumeReplayId);
    expect(resumeReplay.status).toBe('completed');
    expect(resumeReplay.skippedCount).toBe(rowCount);
    expect(resumeReplay.itemLogs).toHaveLength(0);
    expect(apiCalls).toHaveLength(0);

    // Exported CSV from replayed loop MUST contain all 60 rows AND Merge extra fields!
    expect(resumeReplay.exportFileName).toBeTruthy();
    const exportedCsv = fs.readFileSync(
      path.join(tempDir, 'exports', resumeReplay.exportFileName!),
      'utf8'
    );
    const csvLines = exportedCsv.trim().split(/\r?\n/);
    expect(csvLines).toHaveLength(rowCount + 1); // header + 60 data rows
    expect(csvLines[0]).toContain('extra.mergedTag');
    expect(csvLines[0]).toContain('extra.serverRef');
    expect(exportedCsv).toContain('TAG-ROW-0001');
    expect(exportedCsv).toContain('SRV-ROW-0060');

    // Replayed execution's loop_1 output_json stays compact AND lazy fetch follows pointer back to cleanRunId!
    const replayedLazy = await getExecutionNodeOutput(backend.dbCtx, resumeReplayId, 'loop_1');
    expect(replayedLazy).not.toBeNull();
    const replayedLoopOut = replayedLazy!.output as {
      items: Array<{ itemIndex: number; extra: Record<string, unknown> }>;
    };
    expect(replayedLoopOut.items).toHaveLength(rowCount);
    expect(replayedLoopOut.items[59].extra).toEqual({
      mergedTag: 'TAG-ROW-0060',
      serverRef: 'SRV-ROW-0060',
    });

    // Also verify retry_failed on cleanRunId (0 failed items -> replayed loop -> identical 60-row export!)
    apiCalls = [];
    const retryReplayRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: {
        workflowId: cleanWfId,
        env: 'DEV',
        mode: 'retry_failed',
        parentExecutionId: cleanRunId,
      },
    });
    const retryReplayId = retryReplayRes.json().execution.id as string;
    const retryReplay = await waitForExecutionDone(retryReplayId);
    expect(retryReplay.status).toBe('completed');
    expect(apiCalls).toHaveLength(0);
    const retryExportCsv = fs.readFileSync(
      path.join(tempDir, 'exports', retryReplay.exportFileName!),
      'utf8'
    );
    expect(retryExportCsv.trim().split(/\r?\n/)).toHaveLength(rowCount + 1);
    expect(retryExportCsv).toContain('TAG-ROW-0060');
  });

  it('3. Backward compatibility: legacy execution with full inline loop output_json and NULL extra_json still hydrates, replays, and serves lazy output', async () => {
    const legacyWfId = await createWorkflow(
      'Legacy Compatible Workflow',
      buildLoopMergeExportGraph(makeBulkRows(3), 'auto')
    );
    const legacyExecId = 'exec_legacy_compat_1';
    const now = new Date().toISOString();

    const legacyItems = [0, 1, 2].map((idx) => ({
      id: `item_legacy_${idx}`,
      executionId: legacyExecId,
      loopNodeId: 'loop_1',
      itemIndex: idx,
      status: 'success',
      originalRow: { code: `OLD-${idx + 1}` },
      mappedPayload: { code: `OLD-${idx + 1}` },
      httpMethod: 'POST',
      requestUrl: 'http://legacy.test/api',
      maskedHeaders: null,
      requestBody: { code: `OLD-${idx + 1}` },
      httpStatus: 200,
      responseBody: { ok: true },
      errorMessage: null,
      durationMs: 5,
      createdAt: now,
      extra: { legacyTag: `LEGACY-EXTRA-${idx + 1}` },
    }));

    const legacyLoopOutput = {
      items: legacyItems,
      total: 3,
      completed: 3,
      successCount: 3,
      failedCount: 0,
      autoStoppedReason: null,
      aborted: false,
    };

    backend.dbCtx.sqlite
      .prepare(
        `INSERT INTO executions (id, workflow_id, workflow_name, env, mode, status, total_items, success_count, failed_count, skipped_count, started_at, finished_at)
         VALUES (?, ?, ?, 'DEV', 'full', 'completed', 3, 3, 0, 0, ?, ?)`
      )
      .run(legacyExecId, legacyWfId, 'Legacy Compatible Workflow', now, now);

    backend.dbCtx.sqlite
      .prepare(
        `INSERT INTO execution_node_runs (id, execution_id, node_id, node_type, node_label, status, item_count, output_preview_json, output_json, started_at, finished_at)
         VALUES (?, ?, 'loop_1', 'loop', 'Main Loop', 'success', 3, ?, ?, ?, ?)`
      )
      .run(
        'nr_legacy_loop',
        legacyExecId,
        JSON.stringify({ ...legacyLoopOutput, items: legacyItems.slice(0, 2), _itemsTotal: 3 }),
        JSON.stringify(legacyLoopOutput),
        now,
        now
      );

    for (const it of legacyItems) {
      backend.dbCtx.sqlite
        .prepare(
          `INSERT INTO execution_item_logs (id, execution_id, loop_node_id, item_index, status, original_row_json, mapped_payload_json, http_method, request_url, http_status, response_body_json, duration_ms, extra_json, created_at)
           VALUES (?, ?, 'loop_1', ?, 'success', ?, ?, 'POST', 'http://legacy.test/api', 200, '{"ok":true}', 5, NULL, ?)`
        )
        .run(
          it.id,
          legacyExecId,
          it.itemIndex,
          JSON.stringify(it.originalRow),
          JSON.stringify(it.mappedPayload),
          now
        );
    }

    // Full detail reads legacy output cleanly and returns extra === undefined on NULL extra_json item logs
    const detail = await getExecutionDetail(backend.dbCtx, legacyExecId);
    expect(detail).not.toBeNull();
    expect(detail!.itemLogs[0].extra).toBeUndefined();
    const legacyNodeRun = detail!.nodeRuns.find((n) => n.nodeId === 'loop_1')!;
    expect(legacyNodeRun.outputCapped).toBeUndefined();
    expect((legacyNodeRun.output as typeof legacyLoopOutput).items[2].extra).toEqual({
      legacyTag: 'LEGACY-EXTRA-3',
    });

    // Lazy endpoint returns exact legacy inline output with extra preserved
    const lazyRes = await backend.app.inject({
      method: 'GET',
      url: `/api/executions/${legacyExecId}/node-runs/loop_1/output`,
    });
    expect(lazyRes.statusCode).toBe(200);
    expect(lazyRes.json().output.items[1].extra).toEqual({ legacyTag: 'LEGACY-EXTRA-2' });

    // Ancestor loader & resume_incomplete replay preserve legacy extra without requiring extra_json!
    const resumeAnc = await loadResumeAncestorContext(backend.dbCtx, [legacyExecId]);
    expect(
      (resumeAnc.savedParentNodeOutputs.get('loop_1') as typeof legacyLoopOutput).items[0].extra
    ).toEqual({ legacyTag: 'LEGACY-EXTRA-1' });

    apiCalls = [];
    const resumeLegacyRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: {
        workflowId: legacyWfId,
        env: 'DEV',
        mode: 'resume_incomplete',
        parentExecutionId: legacyExecId,
      },
    });
    const resumeLegacy = await waitForExecutionDone(resumeLegacyRes.json().execution.id as string);
    expect(resumeLegacy.status).toBe('completed');
    expect(apiCalls).toHaveLength(0);
    const legacyExportCsv = fs.readFileSync(
      path.join(tempDir, 'exports', resumeLegacy.exportFileName!),
      'utf8'
    );
    expect(legacyExportCsv).toContain('LEGACY-EXTRA-1');
    expect(legacyExportCsv).toContain('LEGACY-EXTRA-3');
  });

  it('4. GET /api/executions/:id?items=none&outputs=capped caps excel_input, field_mapper & loop outputs, while /node-runs/:nodeId/output serves full data and 404s invalid ids', async () => {
    // 120 rows with 400-char notes -> excel_input & field_mapper output_json each exceed 64 KB!
    const rowCount = 120;
    const wfId = await createWorkflow(
      'Capped Hydration Test',
      buildLoopMergeExportGraph(makeBulkRows(rowCount, new Set(), 400), 'upstream_items')
    );

    const runRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: wfId, env: 'DEV', mode: 'full' },
    });
    const execId = runRes.json().execution.id as string;
    const fullDone = await waitForExecutionDone(execId);
    expect(fullDone.status).toBe('completed');

    const cappedRes = await backend.app.inject({
      method: 'GET',
      url: `/api/executions/${execId}?items=none&outputs=capped`,
    });
    expect(cappedRes.statusCode).toBe(200);
    const cappedDetail = cappedRes.json().item as ExecutionDetail;
    expect(cappedDetail.itemLogsOmitted).toBe(true);
    expect(cappedDetail.itemLogs).toHaveLength(0);
    expect(cappedDetail.nodeOutputsCapped).toBe(true);

    const excelRun = cappedDetail.nodeRuns.find((n) => n.nodeId === 'excel_1')!;
    const mapperRun = cappedDetail.nodeRuns.find((n) => n.nodeId === 'mapper_1')!;
    const loopRun = cappedDetail.nodeRuns.find((n) => n.nodeId === 'loop_1')!;
    const exportRun = cappedDetail.nodeRuns.find((n) => n.nodeId === 'export_1')!;

    expect(excelRun.outputCapped).toBe(true);
    expect(excelRun.outputFullBytes).toBeGreaterThan(64 * 1024);
    expect((excelRun.output as { rows: unknown[]; _rowsTotal?: unknown }).rows.length).toBeLessThanOrEqual(25);
    expect((excelRun.output as { _rowsTotal?: unknown })._rowsTotal).toBeUndefined();

    expect(mapperRun.outputCapped).toBe(true);
    expect(mapperRun.outputFullBytes).toBeGreaterThan(64 * 1024);
    expect((mapperRun.output as { items: unknown[] }).items.length).toBeLessThanOrEqual(25);

    expect(loopRun.outputCapped).toBe(true);
    expect(isExternalizedLoopOutput(loopRun.output)).toBe(true);

    // Small export_excel node stays uncapped
    expect(exportRun.outputCapped).toBeUndefined();

    // Total capped HTTP response must be tiny (tens of KB, not hundreds of KB/MB)
    expect(Buffer.byteLength(cappedRes.body, 'utf8')).toBeLessThan(64 * 1024);

    // Full lazy fetch returns complete rows/items for each capped node
    const [fullExcelRes, fullMapperRes, fullLoopRes] = await Promise.all([
      backend.app.inject({ method: 'GET', url: `/api/executions/${execId}/node-runs/excel_1/output` }),
      backend.app.inject({ method: 'GET', url: `/api/executions/${execId}/node-runs/mapper_1/output` }),
      backend.app.inject({ method: 'GET', url: `/api/executions/${execId}/node-runs/loop_1/output` }),
    ]);
    expect(fullExcelRes.statusCode).toBe(200);
    expect(fullExcelRes.json().output.rows).toHaveLength(rowCount);
    expect(fullMapperRes.statusCode).toBe(200);
    expect(fullMapperRes.json().output.items).toHaveLength(rowCount);
    expect(fullLoopRes.statusCode).toBe(200);
    expect(fullLoopRes.json().output.items).toHaveLength(rowCount);
    expect(fullLoopRes.json().output.items[rowCount - 1].extra.mergedTag).toBe('TAG-ROW-0120');

    // Invalid executionId or nodeId returns 404
    const notFoundExec = await backend.app.inject({
      method: 'GET',
      url: `/api/executions/exec_does_not_exist/node-runs/loop_1/output`,
    });
    expect(notFoundExec.statusCode).toBe(404);
    const notFoundNode = await backend.app.inject({
      method: 'GET',
      url: `/api/executions/${execId}/node-runs/node_does_not_exist/output`,
    });
    expect(notFoundNode.statusCode).toBe(404);
  });

  it('5. SSE node:completed events cap huge outputs and set outputCapped: true', async () => {
    const rowCount = 70;
    const wfId = await createWorkflow(
      'SSE Capping Test',
      buildLoopMergeExportGraph(makeBulkRows(rowCount, new Set(), 200), 'upstream_items')
    );

    const runRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: wfId, env: 'DEV', mode: 'full' },
    });
    const execId = runRes.json().execution.id as string;
    await waitForExecutionDone(execId);

    const handle = runRegistry.get(execId);
    expect(handle).toBeDefined();
    const completedEvents = handle!.events.filter(
      (ev): ev is Extract<ExecutionStreamEvent, { type: 'node:completed' }> =>
        ev.type === 'node:completed'
    );

    const excelEv = completedEvents.find((e) => e.nodeId === 'excel_1')!;
    const mapperEv = completedEvents.find((e) => e.nodeId === 'mapper_1')!;
    const loopEv = completedEvents.find((e) => e.nodeId === 'loop_1')!;

    expect(excelEv.outputCapped).toBe(true);
    expect(excelEv.outputFullBytes).toBeGreaterThan(24 * 1024);
    expect((excelEv.output as { rows: unknown[] }).rows.length).toBeLessThanOrEqual(25);
    expect(Buffer.byteLength(JSON.stringify(excelEv), 'utf8')).toBeLessThan(36 * 1024);

    expect(mapperEv.outputCapped).toBe(true);
    expect((mapperEv.output as { items: unknown[] }).items.length).toBeLessThanOrEqual(25);
    expect(Buffer.byteLength(JSON.stringify(mapperEv), 'utf8')).toBeLessThan(36 * 1024);

    expect(loopEv.outputCapped).toBe(true);
    expect(isExternalizedLoopOutput(loopEv.output)).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(loopEv), 'utf8')).toBeLessThan(36 * 1024);
  });

  it('6. Boot migration for execution_item_logs.extra_json and idx_item_logs_exec_loop is idempotent on pre-Issue-#9 DBs', async () => {
    const migDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-issue9-mig-'));
    try {
      const dbPath = path.join(migDir, 'api-ops.db');
      // Create a legacy SQLite DB missing extra_json column and idx_item_logs_exec_loop index
      const raw = new DatabaseSync(dbPath);
      raw.exec(`
        CREATE TABLE executions (
          id TEXT PRIMARY KEY,
          workflow_id TEXT NOT NULL,
          workflow_name TEXT NOT NULL,
          env TEXT NOT NULL,
          mode TEXT NOT NULL,
          target_node_id TEXT,
          parent_execution_id TEXT,
          status TEXT NOT NULL,
          total_items INTEGER NOT NULL DEFAULT 0,
          success_count INTEGER NOT NULL DEFAULT 0,
          failed_count INTEGER NOT NULL DEFAULT 0,
          skipped_count INTEGER NOT NULL DEFAULT 0,
          export_file_name TEXT,
          error TEXT,
          started_at TEXT NOT NULL,
          finished_at TEXT
        );
        CREATE TABLE execution_item_logs (
          id TEXT PRIMARY KEY,
          execution_id TEXT NOT NULL REFERENCES executions(id) ON DELETE CASCADE,
          loop_node_id TEXT NOT NULL,
          item_index INTEGER NOT NULL,
          status TEXT NOT NULL,
          original_row_json TEXT,
          mapped_payload_json TEXT,
          http_method TEXT,
          request_url TEXT,
          masked_headers_json TEXT,
          request_body_json TEXT,
          http_status INTEGER,
          response_body_json TEXT,
          error_message TEXT,
          duration_ms INTEGER NOT NULL DEFAULT 0,
          steps_json TEXT,
          created_at TEXT NOT NULL
        );
        INSERT INTO executions (id, workflow_id, workflow_name, env, mode, status, started_at)
        VALUES ('exec_old_1', 'wf_old', 'Old WF', 'DEV', 'full', 'completed', '2026-01-01T00:00:00.000Z');
        INSERT INTO execution_item_logs (id, execution_id, loop_node_id, item_index, status, created_at)
        VALUES ('item_old_1', 'exec_old_1', 'loop_1', 0, 'success', '2026-01-01T00:00:01.000Z');
      `);
      raw.close();

      // First boot migration
      const ctx1 = createDatabase(migDir);
      const cols1 = ctx1.sqlite
        .prepare('PRAGMA table_info(execution_item_logs)')
        .all() as Array<{ name: string }>;
      expect(cols1.some((c) => c.name === 'extra_json')).toBe(true);
      const idx1 = ctx1.sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_item_logs_exec_loop'")
        .get() as { name: string } | undefined;
      expect(idx1?.name).toBe('idx_item_logs_exec_loop');

      const detail1 = await getExecutionDetail(ctx1, 'exec_old_1');
      expect(detail1?.itemLogs).toHaveLength(1);
      expect(detail1?.itemLogs[0].extra).toBeUndefined();
      ctx1.sqlite.close();

      // Second boot migration must be completely idempotent (no error)
      const ctx2 = createDatabase(migDir);
      const detail2 = await getExecutionDetail(ctx2, 'exec_old_1');
      expect(detail2?.itemLogs).toHaveLength(1);
      expect(detail2?.itemLogs[0].extra).toBeUndefined();
      ctx2.sqlite.close();
    } finally {
      fs.rmSync(migDir, { recursive: true, force: true });
    }
  });

  it('7. MCP get_execution_detail(nodeId="loop_1") preserves contract cleanly on externalized bulk loop', async () => {
    await backend.app.inject({
      method: 'PUT',
      url: '/api/mcp/settings',
      payload: { enabled: true },
    });
    const rot = await backend.app.inject({ method: 'POST', url: '/api/mcp/settings/rotate-token' });
    const mcpToken = rot.json().token as string;

    const rowCount = 75;
    const wfId = await createWorkflow(
      'MCP Externalized Loop Inspect',
      buildLoopMergeExportGraph(makeBulkRows(rowCount), 'upstream_items')
    );
    const runRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: wfId, env: 'DEV', mode: 'full' },
    });
    const execId = runRes.json().execution.id as string;
    await waitForExecutionDone(execId);

    const mcpRes = await backend.app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${mcpToken}` },
      payload: {
        jsonrpc: '2.0',
        id: 901,
        method: 'tools/call',
        params: {
          name: 'get_execution_detail',
          arguments: { executionId: execId, nodeId: 'loop_1', itemFilter: 'none' },
        },
      },
    });
    expect(mcpRes.statusCode).toBe(200);
    const rpcBody = mcpRes.json();
    expect(rpcBody.result?.isError).not.toBe(true);
    const parsed = JSON.parse(rpcBody.result.content[0].text) as {
      execution: {
        nodeRuns: Array<{
          nodeId: string;
          output: {
            _itemsExternalized?: boolean;
            _totalItems?: number;
            total: number;
            successCount: number;
            items: unknown[];
          };
        }>;
      };
    };
    expect(parsed.execution.nodeRuns).toHaveLength(1);
    const loopNr = parsed.execution.nodeRuns[0];
    expect(loopNr.nodeId).toBe('loop_1');
    expect(loopNr.output._itemsExternalized).toBe(true);
    expect(loopNr.output._totalItems).toBe(rowCount);
    expect(loopNr.output.total).toBe(rowCount);
    expect(loopNr.output.successCount).toBe(rowCount);
    expect(loopNr.output.items.length).toBeGreaterThan(0);
    expect(loopNr.output.items.length).toBeLessThanOrEqual(LOOP_PREVIEW_ITEMS_LIMIT);
  });
});
