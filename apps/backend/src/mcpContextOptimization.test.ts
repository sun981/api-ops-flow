import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './server.js';
import { DEMO_CONNECTION_ID, DEMO_DB_CONNECTION_ID } from './db/seed.js';
import {
  capMcpPayload,
  compactOutputPreviewForMcp,
  MCP_DEFAULT_MAX_RESPONSE_CHARS,
} from './routes/mcpContextHelpers.js';

describe('MCP Context Window Optimization Suite', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-mcp-opt-'));
  const mockServer = Fastify({ logger: false });
  let mockPort = 0;
  let backend: Awaited<ReturnType<typeof buildApp>>;
  let mcpToken = '';

  async function callMcp(toolName: string, args: Record<string, unknown>) {
    const res = await backend.app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${mcpToken}` },
      payload: {
        jsonrpc: '2.0',
        id: `opt_${Date.now()}_${Math.random()}`,
        method: 'tools/call',
        params: { name: toolName, arguments: args },
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      result?: { isError?: boolean; content?: Array<{ type: string; text: string }> };
      error?: { message: string };
    };
    const text = body.result?.content?.[0]?.text ?? '';
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return {
      isError: Boolean(body.result?.isError || body.error),
      text,
      data,
    };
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

  beforeAll(async () => {
    // Endpoint returning a large schema sample (40 items, nested arrays, huge strings)
    mockServer.get('/api/v1/big-schema', async () => ({
      status: 'ok',
      meta: { total: 40, notes: 'S'.repeat(1_800) },
      data: {
        items: Array.from({ length: 40 }, (_, i) => ({
          id: `usr_${i + 1}`,
          email: `user${i + 1}@corp.local`,
          bio: `Biography #${i + 1}: ` + 'B'.repeat(2_500),
          tags: Array.from({ length: 15 }, (_, t) => `tag_${i}_${t}`),
          profile: {
            firstName: `First${i + 1}`,
            department: 'OPS',
          },
        })),
      },
    }));

    // Endpoint returning large HTTP response bodies (some succeed, some fail)
    mockServer.post('/api/v1/bulk-heavy', async (req, reply) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const shouldFail = body.shouldFail === true;
      if (shouldFail) {
        return reply.code(422).send({
          status: 'error',
          code: 'HEAVY_VALIDATION_ERR',
          field: 'payload',
          message: `Validation failed for row ${String(body.rowNo ?? '')}`,
          verboseTrace: 'E'.repeat(3_200),
        });
      }
      return reply.code(200).send({
        status: 'ok',
        rowNo: body.rowNo,
        echoedSummary: 'R'.repeat(3_500),
      });
    });

    await mockServer.listen({ port: 0, host: '127.0.0.1' });
    const addr = mockServer.server.address();
    mockPort = typeof addr === 'object' && addr ? addr.port : 0;
    process.env.DEMO_API_BASE_URL = `http://127.0.0.1:${mockPort}`;

    backend = await buildApp({ dataDir: tempDir, serveStatic: false });

    // Enable MCP and grab token
    await backend.app.inject({
      method: 'PUT',
      url: '/api/mcp/settings',
      payload: { enabled: true },
    });
    const rot = await backend.app.inject({ method: 'POST', url: '/api/mcp/settings/rotate-token' });
    mcpToken = rot.json().token as string;
  });

  afterAll(async () => {
    await backend.app.close();
    await mockServer.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('1. get_workflow omits excel rows & truncates large pinnedOutput/sampleResponse/strings without mutating DB, and supports nodeId + sampleRowLimit + includeDataRows', async () => {
    const bigRows = Array.from({ length: 250 }, (_, i) => ({
      rowId: `ROW-${String(i + 1).padStart(4, '0')}`,
      email: `person${i + 1}@example.com`,
      department: i % 2 === 0 ? 'FINANCE' : 'ENGINEERING',
      notes: i === 0 ? 'N'.repeat(1_200) : `Standard row note #${i + 1} with extra detail payload`,
    }));
    const bigPinnedOutput = {
      items: Array.from({ length: 80 }, (_, i) => ({
        id: i,
        blob: 'P'.repeat(200),
      })),
    };
    const bigSampleResponse = {
      status: 'ok',
      data: {
        items: Array.from({ length: 50 }, (_, i) => ({
          id: `s_${i}`,
          description: 'D'.repeat(400),
        })),
      },
    };
    const hugeNoteContent = 'M'.repeat(9_000);

    const wfId = await createWorkflow('Big Excel & Schema Flow', {
      nodes: [
        {
          id: 'ex_big',
          type: 'excel_input',
          position: { x: 0, y: 0 },
          data: {
            label: '250-Row Sheet',
            pinnedOutput: bigPinnedOutput,
            config: {
              fileName: 'employees_250.xlsx',
              sheetName: 'Staff',
              sheets: ['Staff', 'Archive'],
              columns: ['rowId', 'email', 'department', 'notes'],
              rows: bigRows,
              hasHeader: true,
            },
          },
        },
        {
          id: 'fm_big',
          type: 'field_mapper',
          position: { x: 260, y: 0 },
          data: {
            label: 'Map Staff',
            config: {
              schemaSource: {
                path: '/api/v1/big-schema',
                dataPath: 'data.items[0]',
                candidatePaths: ['data.items[0]'],
                sampleResponse: bigSampleResponse,
              },
              targetFields: [{ path: 'email', type: 'string', included: true }],
              mappings: [{ targetPath: 'email', sourceMode: 'column', sourceColumn: 'email' }],
            },
          },
        },
        {
          id: 'http_1',
          type: 'http_request',
          position: { x: 520, y: 0 },
          data: {
            label: 'POST Staff',
            note: 'Calls internal staff endpoint',
            config: {
              connectionId: DEMO_CONNECTION_ID,
              method: 'POST',
              path: '/api/v1/bulk-heavy',
              bodyMode: 'mapped',
              bodyExpression: '{{input}}',
            },
          },
        },
        {
          id: 'sn_big',
          type: 'sticky_note',
          position: { x: 0, y: 240 },
          data: {
            label: 'Docs',
            config: {
              content: hugeNoteContent,
              color: 'amber',
            },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'ex_big', target: 'fm_big' },
        { id: 'e2', source: 'fm_big', target: 'http_1' },
      ],
    });

    // Baseline: full raw REST workflow size (pretty-printed as old MCP did)
    const restRes = await backend.app.inject({ method: 'GET', url: `/api/workflows/${wfId}` });
    const rawPrettySize = JSON.stringify(restRes.json().item, null, 2).length;

    // Default get_workflow (includeDataRows: false, sampleRowLimit: 3)
    const defaultRes = await callMcp('get_workflow', { id: wfId });
    expect(defaultRes.isError).toBe(false);
    // Compact JSON (no pretty-printing indentation)
    expect(defaultRes.text).not.toContain('\n  ');
    expect(defaultRes.text.length).toBeLessThan(rawPrettySize * 0.15);

    const wfData = defaultRes.data as {
      graph: { nodes: Array<{ id: string; data: { pinnedOutput?: Record<string, unknown>; config: Record<string, unknown> } }> };
    };
    const exNode = wfData.graph.nodes.find((n) => n.id === 'ex_big')!;
    expect(exNode.data.config.rows).toEqual([]);
    expect(exNode.data.config._rowsOmitted).toBe(true);
    expect(exNode.data.config._rowCount).toBe(250);
    expect(Array.isArray(exNode.data.config._sampleRows)).toBe(true);
    expect(exNode.data.config._sampleRows).toHaveLength(3);
    expect(String((exNode.data.config._sampleRows as Array<{ notes: string }>)[0].notes)).toContain('[truncated:');
    expect(exNode.data.pinnedOutput?._truncated).toBe(true);

    const fmNode = wfData.graph.nodes.find((n) => n.id === 'fm_big')!;
    const sr = (fmNode.data.config.schemaSource as { sampleResponse: Record<string, unknown> }).sampleResponse;
    expect(sr._truncated).toBe(true);

    const snNode = wfData.graph.nodes.find((n) => n.id === 'sn_big')!;
    expect(String(snNode.data.config.content)).toContain('[truncated: 9000 chars total]');
    expect(String(snNode.data.config.content).length).toBeLessThan(4_200);

    // Custom sampleRowLimit (clamped at 20)
    const sample5Res = await callMcp('get_workflow', { id: wfId, sampleRowLimit: 5 });
    const sample5Ex = (sample5Res.data as typeof wfData).graph.nodes.find((n) => n.id === 'ex_big')!;
    expect(sample5Ex.data.config._sampleRows).toHaveLength(5);

    const sampleClampedRes = await callMcp('get_workflow', { id: wfId, sampleRowLimit: 99 });
    const sampleClampedEx = (sampleClampedRes.data as typeof wfData).graph.nodes.find((n) => n.id === 'ex_big')!;
    expect(sampleClampedEx.data.config._sampleRows).toHaveLength(20);

    // Single-node drill-down via nodeId
    const singleRes = await callMcp('get_workflow', { id: wfId, nodeId: 'fm_big' });
    expect(singleRes.isError).toBe(false);
    const singleData = singleRes.data as {
      nodeId: string;
      node: { id: string };
      incomingEdges: Array<{ id: string }>;
      outgoingEdges: Array<{ id: string }>;
      totalNodes: number;
      totalEdges: number;
      graph?: unknown;
    };
    expect(singleData.nodeId).toBe('fm_big');
    expect(singleData.node.id).toBe('fm_big');
    expect(singleData.graph).toBeUndefined();
    expect(singleData.incomingEdges.map((e) => e.id)).toEqual(['e1']);
    expect(singleData.outgoingEdges.map((e) => e.id)).toEqual(['e2']);
    expect(singleData.totalNodes).toBe(4);
    expect(singleData.totalEdges).toBe(2);
    expect(singleRes.text.length).toBeLessThan(defaultRes.text.length);

    // includeDataRows: true on a smaller workflow returns raw rows intact
    const smallWfId = await createWorkflow('Small Include Rows Flow', {
      nodes: [
        {
          id: 'ex_sm',
          type: 'excel_input',
          position: { x: 0, y: 0 },
          data: {
            label: 'Small',
            config: {
              columns: ['id'],
              rows: Array.from({ length: 10 }, (_, i) => ({ id: `SM-${i}` })),
            },
          },
        },
      ],
      edges: [],
    });
    const includeRowsRes = await callMcp('get_workflow', { id: smallWfId, includeDataRows: true });
    expect(includeRowsRes.isError).toBe(false);
    const smEx = (includeRowsRes.data as typeof wfData).graph.nodes[0];
    expect(smEx.data.config.rows).toHaveLength(10);
    expect(smEx.data.config._rowsOmitted).toBeUndefined();

    // DB MUST NEVER be mutated by get_workflow!
    const dbCheck = (await backend.app.inject({ method: 'GET', url: `/api/workflows/${wfId}` })).json().item;
    const dbEx = dbCheck.graph.nodes.find((n: { id: string }) => n.id === 'ex_big');
    expect(dbEx.data.config.rows).toHaveLength(250);
    expect(dbEx.data.config._rowsOmitted).toBeUndefined();
    expect(dbEx.data.pinnedOutput.items).toHaveLength(80);

    // CRITICAL ROW-PRESERVATION INVARIANT in create_or_update_workflow_draft:
    // Edit ONLY http_1.path on the sanitized graph returned by get_workflow -> submit draft
    const roundTripGraph = structuredClone(wfData.graph) as {
      nodes: Array<{ id: string; data: { config: Record<string, unknown> } }>;
      edges: Array<Record<string, unknown>>;
    };
    const httpEdit = roundTripGraph.nodes.find((n) => n.id === 'http_1')!;
    httpEdit.data.config.path = '/api/v1/bulk-heavy?v=2';

    const draftRes = await callMcp('create_or_update_workflow_draft', {
      id: wfId,
      name: 'Big Excel & Schema Flow',
      aiSummary: 'Update POST Staff path to v2',
      graph: roundTripGraph,
    });
    expect(draftRes.isError).toBe(false);
    const draftOut = draftRes.data as {
      draftId: string;
      activeWorkflowModified: boolean;
      preservedExcelRowCounts: Record<string, number>;
    };
    expect(draftOut.activeWorkflowModified).toBe(false);
    expect(draftOut.preservedExcelRowCounts).toEqual({ ex_big: 250 });

    // Inspect draft diff: untouched excel_input, field_mapper, sticky_note MUST have ZERO spurious diffs!
    const draftDetailRes = await backend.app.inject({
      method: 'GET',
      url: `/api/workflows/${wfId}/drafts/${draftOut.draftId}`,
    });
    expect(draftDetailRes.statusCode).toBe(200);
    const draftDetail = draftDetailRes.json().item as {
      draftSnapshot: { graph: { nodes: Array<{ id: string; data: { pinnedOutput?: Record<string, unknown>; config: Record<string, unknown> } }> } };
      diff: {
        dataScope: { baseTotalRows: number; draftTotalRows: number; changed: boolean };
        nodeDiffs: Array<{ id: string; status: string; fieldDiffs: Array<{ path: string }> }>;
      };
    };

    const savedEx = draftDetail.draftSnapshot.graph.nodes.find((n) => n.id === 'ex_big')!;
    expect(savedEx.data.config.rows).toHaveLength(250);
    expect(savedEx.data.config._rowsOmitted).toBeUndefined();
    expect(savedEx.data.config._rowCount).toBeUndefined();
    expect(savedEx.data.config._sampleRows).toBeUndefined();
    expect((savedEx.data.pinnedOutput as { items: unknown[] }).items).toHaveLength(80);

    const savedFm = draftDetail.draftSnapshot.graph.nodes.find((n) => n.id === 'fm_big')!;
    const savedSr = (savedFm.data.config.schemaSource as { sampleResponse: { data: { items: unknown[] } } }).sampleResponse;
    expect(savedSr.data.items).toHaveLength(50);

    const savedSn = draftDetail.draftSnapshot.graph.nodes.find((n) => n.id === 'sn_big')!;
    expect(savedSn.data.config.content).toBe(hugeNoteContent);

    expect(draftDetail.diff.dataScope).toMatchObject({
      baseTotalRows: 250,
      draftTotalRows: 250,
      changed: false,
    });
    expect(draftDetail.diff.nodeDiffs.find((n) => n.id === 'ex_big')?.status).toBe('unchanged');
    expect(draftDetail.diff.nodeDiffs.find((n) => n.id === 'ex_big')?.fieldDiffs).toEqual([]);
    expect(draftDetail.diff.nodeDiffs.find((n) => n.id === 'fm_big')?.status).toBe('unchanged');
    expect(draftDetail.diff.nodeDiffs.find((n) => n.id === 'sn_big')?.status).toBe('unchanged');
    expect(draftDetail.diff.nodeDiffs.find((n) => n.id === 'http_1')?.status).toBe('modified');

    // Second row-preservation trigger: empty rows WITHOUT _rowsOmitted and missing columns/fileName
    const minimalGraph = structuredClone(roundTripGraph);
    const minEx = minimalGraph.nodes.find((n) => n.id === 'ex_big')!;
    minEx.data.config = { rows: [] };
    const draftMinRes = await callMcp('create_or_update_workflow_draft', {
      id: wfId,
      draftId: draftOut.draftId,
      name: 'Big Excel & Schema Flow',
      graph: minimalGraph,
    });
    expect(draftMinRes.isError).toBe(false);
    const minDetail = (
      await backend.app.inject({ method: 'GET', url: `/api/workflows/${wfId}/drafts/${draftOut.draftId}` })
    ).json().item;
    const minSavedEx = minDetail.draftSnapshot.graph.nodes.find((n: { id: string }) => n.id === 'ex_big');
    expect(minSavedEx.data.config.rows).toHaveLength(250);
    expect(minSavedEx.data.config.fileName).toBe('employees_250.xlsx');
    expect(minSavedEx.data.config.columns).toEqual(['rowId', 'email', 'department', 'notes']);
    expect(minDetail.diff.nodeDiffs.find((n: { id: string }) => n.id === 'ex_big').status).toBe('unchanged');

    // Explicit clearRows: true SHOULD clear rows and strip clearRows flag
    const clearGraph = structuredClone(roundTripGraph);
    const clearEx = clearGraph.nodes.find((n) => n.id === 'ex_big')!;
    clearEx.data.config = {
      fileName: 'employees_250.xlsx',
      columns: ['rowId', 'email', 'department', 'notes'],
      rows: [],
      clearRows: true,
    };
    const clearDraftRes = await callMcp('create_or_update_workflow_draft', {
      id: wfId,
      draftId: draftOut.draftId,
      name: 'Big Excel & Schema Flow',
      graph: clearGraph,
    });
    expect(clearDraftRes.isError).toBe(false);
    const clearDetail = (
      await backend.app.inject({ method: 'GET', url: `/api/workflows/${wfId}/drafts/${draftOut.draftId}` })
    ).json().item;
    const clearSavedEx = clearDetail.draftSnapshot.graph.nodes.find((n: { id: string }) => n.id === 'ex_big');
    expect(clearSavedEx.data.config.rows).toEqual([]);
    expect(clearSavedEx.data.config.clearRows).toBeUndefined();
    expect(clearDetail.diff.dataScope.changed).toBe(true);
    expect(clearDetail.diff.dataScope.draftTotalRows).toBe(0);
  });

  it('2. run_workflow_dev & get_execution_detail return compact summaries, truncate huge item bodies, support nodeId drill-down & item pagination', async () => {
    const failRows = new Set([5, 11, 18, 24, 31, 39, 46, 55]); // 8 failing rows out of 60
    const rows = Array.from({ length: 60 }, (_, i) => ({
      rowNo: i + 1,
      shouldFail: failRows.has(i),
      payloadText: 'X'.repeat(2_200),
    }));

    const wfId = await createWorkflow('60-Row Heavy Bulk Run', {
      nodes: [
        {
          id: 'ex_60',
          type: 'excel_input',
          position: { x: 0, y: 0 },
          data: { label: '60 Heavy Rows', config: { columns: ['rowNo', 'shouldFail', 'payloadText'], rows } },
        },
        {
          id: 'lp_60',
          type: 'loop',
          position: { x: 240, y: 0 },
          data: { label: 'Loop Heavy', config: { concurrency: 5, delayMs: 0, stopOnConsecutiveErrors: 50 } },
        },
        {
          id: 'ht_60',
          type: 'http_request',
          position: { x: 480, y: 0 },
          data: {
            label: 'POST Heavy',
            config: {
              connectionId: DEMO_CONNECTION_ID,
              method: 'POST',
              path: '/api/v1/bulk-heavy',
              bodyMode: 'mapped',
              bodyExpression: '{{loop.item}}',
            },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'ex_60', target: 'lp_60' },
        { id: 'e2', source: 'lp_60', sourceHandle: 'item', target: 'ht_60' },
      ],
    });

    const runRes = await callMcp('run_workflow_dev', {
      workflowId: wfId,
      env: 'DEV',
      mode: 'full',
      waitForCompletion: true,
    });
    expect(runRes.isError).toBe(false);
    const runData = runRes.data as {
      execution: {
        id: string;
        status: string;
        totalItems: number;
        successCount: number;
        failedCount: number;
        nodeOutputsOmitted: boolean;
        itemLogsOmitted?: boolean;
        itemFilter: string;
        totalItemLogs: number;
        filteredItemLogs: number;
        returnedItemLogs: number;
        hasMoreItems: boolean;
        totalNodeRuns?: number;
        nodeRuns: Array<{ nodeId: string; output?: unknown; outputOmitted?: boolean; outputPreview?: unknown; durationMs: number | null }>;
        itemLogs: Array<{
          id: string;
          status: string;
          originalRow: Record<string, unknown>;
          mappedPayload: unknown;
          requestBody: unknown;
          responseBody: Record<string, unknown>;
          maskedHeaders: Record<string, string>;
          steps?: Array<Record<string, unknown>>;
        }>;
      };
      failureSummary?: { groupCount: number; totalFailedItems: number };
      hint?: string;
    };

    const execId = runData.execution.id;

    // Compare MCP response size against full REST detail (pretty-printed as old MCP did)
    const restDetail = (await backend.app.inject({ method: 'GET', url: `/api/executions/${execId}` })).json().item;
    const oldPrettySize = JSON.stringify({ execution: restDetail }, null, 2).length;
    expect(runRes.text.length).toBeLessThan(oldPrettySize * 0.05);
    expect(runRes.text.length).toBeLessThan(MCP_DEFAULT_MAX_RESPONSE_CHARS);

    expect(runData.execution.status).toBe('completed');
    expect(runData.execution.totalItems).toBe(60);
    expect(runData.execution.successCount).toBe(52);
    expect(runData.execution.failedCount).toBe(8);
    expect(runData.execution.nodeOutputsOmitted).toBe(true);
    // run_workflow_dev nodeRuns are ultra-lightweight: NO outputPreview, NO output
    expect(
      runData.execution.nodeRuns.every(
        (n) => n.outputOmitted === true && n.output === undefined && n.outputPreview === undefined
      )
    ).toBe(true);
    expect(runData.execution.itemFilter).toBe('none');
    expect(runData.execution.totalItemLogs).toBe(60);
    // When failureSummary already covers the failed items, run_workflow_dev omits duplicate execution.itemLogs!
    expect(runData.execution.itemLogs).toEqual([]);
    expect(runData.execution.itemLogsOmitted).toBe(true);
    expect(runData.execution.returnedItemLogs).toBe(0);
    expect(runData.execution.hasMoreItems).toBe(false);
    expect(runData.failureSummary?.totalFailedItems).toBe(8);
    expect(runRes.text).not.toContain('demo-secret-key-2026');

    // Drill into failed items via get_execution_detail (page 1: 5 items; huge payloads truncated & deduplicated)
    const page1Res = await callMcp('get_execution_detail', {
      executionId: execId,
      itemFilter: 'failed',
      itemLimit: 5,
      itemOffset: 0,
    });
    expect(page1Res.isError).toBe(false);
    const page1 = (page1Res.data as typeof runData).execution;
    expect(page1.totalItemLogs).toBe(60);
    expect(page1.filteredItemLogs).toBe(8);
    expect(page1.returnedItemLogs).toBe(5);
    expect(page1.itemLogs).toHaveLength(5);
    expect(page1.hasMoreItems).toBe(true);

    const firstItem = page1.itemLogs[0];
    expect(firstItem.status).toBe('failed');
    expect(firstItem.originalRow._truncated).toBe(true);
    expect(firstItem.mappedPayload).toBe('(same as originalRow)');
    expect(firstItem.requestBody).toBe('(same as originalRow)');
    expect(firstItem.responseBody._truncated).toBe(true);
    expect(firstItem.maskedHeaders['X-API-Key']).toContain('****');
    if (firstItem.steps && firstItem.steps.length > 0) {
      expect(firstItem.steps[0].requestBody).toBe('(same as item.requestBody)');
      expect(firstItem.steps[0].responseBody).toBe('(same as item.responseBody)');
      expect(firstItem.steps[0].maskedHeaders).toBeUndefined();
    }
    expect(page1Res.text).not.toContain('demo-secret-key-2026');

    // Paginate second page of failed items (offset=5, limit=5 -> remaining 3 items)
    const page2Res = await callMcp('get_execution_detail', {
      executionId: execId,
      itemFilter: 'failed',
      itemLimit: 5,
      itemOffset: 5,
    });
    expect(page2Res.isError).toBe(false);
    const page2 = (page2Res.data as typeof runData).execution;
    expect(page2.returnedItemLogs).toBe(3);
    expect(page2.itemLogs).toHaveLength(3);
    expect(page2.hasMoreItems).toBe(false);

    // itemFilter="none" skips items while keeping counts AND sets hasMoreItems=false
    const noneRes = await callMcp('get_execution_detail', {
      executionId: execId,
      itemFilter: 'none',
    });
    const noneExec = (noneRes.data as typeof runData).execution;
    expect(noneExec.itemLogs).toEqual([]);
    expect(noneExec.itemLogsOmitted).toBe(true);
    expect(noneExec.returnedItemLogs).toBe(0);
    expect(noneExec.totalItemLogs).toBe(60);
    expect(noneExec.hasMoreItems).toBe(false);

    // Single-node output drill-down via nodeId returns ONLY that single target node with output, NO outputPreview,
    // AND defaults itemFilter to "none" when itemFilter is omitted!
    const drillRes = await callMcp('get_execution_detail', {
      executionId: execId,
      nodeId: 'ex_60',
    });
    expect(drillRes.isError).toBe(false);
    const drillExec = (drillRes.data as typeof runData).execution;
    expect(drillExec.nodeRuns).toHaveLength(1);
    expect(drillExec.totalNodeRuns).toBeGreaterThanOrEqual(2);
    expect(drillExec.nodeRuns[0].nodeId).toBe('ex_60');
    expect(drillExec.nodeRuns[0].output).toBeDefined();
    expect(drillExec.nodeRuns[0].outputPreview).toBeUndefined();
    expect(drillExec.nodeRuns[0].outputOmitted).toBeUndefined();
    expect(drillExec.itemFilter).toBe('none');
    expect(drillExec.itemLogs).toEqual([]);
    expect(drillExec.itemLogsOmitted).toBe(true);

    // 0-failure execution: run_workflow_dev omits itemLogs & outputPreview; get_execution_detail falls back to sample items
    const okWfId = await createWorkflow('10-Row All Success', {
      nodes: [
        {
          id: 'ex_ok',
          type: 'excel_input',
          position: { x: 0, y: 0 },
          data: {
            label: 'OK Rows',
            config: {
              columns: ['rowNo', 'shouldFail'],
              rows: Array.from({ length: 10 }, (_, i) => ({ rowNo: i + 1, shouldFail: false })),
            },
          },
        },
        {
          id: 'lp_ok',
          type: 'loop',
          position: { x: 200, y: 0 },
          data: { label: 'Loop', config: { concurrency: 2, delayMs: 0, stopOnConsecutiveErrors: 5 } },
        },
        {
          id: 'ht_ok',
          type: 'http_request',
          position: { x: 400, y: 0 },
          data: {
            label: 'POST OK',
            config: {
              connectionId: DEMO_CONNECTION_ID,
              method: 'POST',
              path: '/api/v1/bulk-heavy',
              bodyMode: 'mapped',
              bodyExpression: '{{loop.item}}',
            },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'ex_ok', target: 'lp_ok' },
        { id: 'e2', source: 'lp_ok', sourceHandle: 'item', target: 'ht_ok' },
      ],
    });

    const okRunRes = await callMcp('run_workflow_dev', {
      workflowId: okWfId,
      env: 'DEV',
      mode: 'full',
      waitForCompletion: true,
    });
    expect(okRunRes.isError).toBe(false);
    const okData = okRunRes.data as typeof runData;
    expect(okData.execution.itemFilter).toBe('none');
    expect(okData.execution.itemLogs).toEqual([]);
    expect(okData.execution.itemLogsOmitted).toBe(true);
    expect(okData.execution.returnedItemLogs).toBe(0);
    expect(okData.execution.totalItemLogs).toBe(10);
    expect(okData.execution.hasMoreItems).toBe(false);
    expect(okData.execution.nodeRuns.every((n) => n.outputPreview === undefined && n.outputOmitted === true)).toBe(true);
    expect(okData.failureSummary).toBeUndefined();
    expect(okData.hint).toContain('get_execution_detail');
    // Ultra-compact: 10-row 0-fail run response is < 2 KB!
    expect(okRunRes.text.length).toBeLessThan(2_000);

    // get_execution_detail default on 0-failure run still returns up to 5 sample items (deduplicated)
    const okDetailRes = await callMcp('get_execution_detail', {
      executionId: okData.execution.id,
    });
    const okDetail = (okDetailRes.data as typeof runData).execution;
    expect(okDetail.itemFilter).toBe('sample');
    expect(okDetail.returnedItemLogs).toBe(5);
    expect(okDetail.totalItemLogs).toBe(10);
    expect(okDetail.hasMoreItems).toBe(true);

    // Explicit itemFilter="failed" on 0-failure run returns 0 items
    const explicitFailedRes = await callMcp('get_execution_detail', {
      executionId: okData.execution.id,
      itemFilter: 'failed',
    });
    expect((explicitFailedRes.data as typeof runData).execution.itemLogs).toEqual([]);

    // run_to_node includes capped output ONLY for targetNodeId (with NO duplicate outputPreview)
    const runToNodeRes = await callMcp('run_workflow_dev', {
      workflowId: okWfId,
      env: 'DEV',
      mode: 'run_to_node',
      targetNodeId: 'ex_ok',
      waitForCompletion: true,
    });
    expect(runToNodeRes.isError).toBe(false);
    const rtnExec = (runToNodeRes.data as typeof runData).execution;
    const rtnEx = rtnExec.nodeRuns.find((n) => n.nodeId === 'ex_ok')!;
    expect(rtnEx.output).toBeDefined();
    expect(rtnEx.outputPreview).toBeUndefined();
    expect(rtnEx.outputOmitted).toBeUndefined();
  });

  it('3. fetch_schema_sample trims nested arrays to 2 items with _originalLength and truncates huge strings', async () => {
    const res = await callMcp('fetch_schema_sample', {
      connectionId: DEMO_CONNECTION_ID,
      env: 'DEV',
      path: '/api/v1/big-schema',
    });
    expect(res.isError).toBe(false);
    const data = res.data as {
      dataPath: string;
      targetFields: Array<{ path: string }>;
      sampleResponseTruncated?: boolean;
      sampleResponse: {
        meta: { notes: string };
        data: { items: Array<Record<string, unknown>> };
      };
    };

    expect(data.dataPath).toBe('data.items[0]');
    expect(data.targetFields.some((f) => f.path === 'profile.firstName')).toBe(true);
    expect(data.sampleResponseTruncated).toBe(true);

    // Top-level items array trimmed to 2 real items + marker with _originalLength=40
    const items = data.sampleResponse.data.items;
    expect(items).toHaveLength(3);
    expect(items[0].id).toBe('usr_1');
    expect(items[1].id).toBe('usr_2');
    expect(items[2]).toMatchObject({ _truncated: true, _originalLength: 40, _omitted: 38 });

    // Nested tags array trimmed to 2 real items + marker with _originalLength=15
    const tags = items[0].tags as unknown[];
    expect(tags).toHaveLength(3);
    expect(tags[0]).toBe('tag_0_0');
    expect(tags[1]).toBe('tag_0_1');
    expect(tags[2]).toMatchObject({ _truncated: true, _originalLength: 15, _omitted: 13 });

    // Huge strings truncated
    expect(String(items[0].bio)).toContain('[truncated:');
    expect(String(data.sampleResponse.meta.notes)).toContain('[truncated: 1800 chars total]');
    // Much smaller than raw ~120 KB response
    expect(res.text.length).toBeLessThan(8_000);
  });

  it('4. list_custom_nodes returns slim metadata by default, supports includeDetails=true, and get_custom_node fetches one node in full', async () => {
    const bigCode = `// ${'C'.repeat(6_000)}\nreturn items.map((x) => ({ ...x, ok: true }));`;
    const createdCode = await callMcp('create_custom_node_draft', {
      name: 'Heavy Transform Script',
      description: 'Large script for slim list test',
      kind: 'code',
      language: 'javascript',
      mode: 'all_items',
      code: bigCode,
      sampleInput: Array.from({ length: 20 }, (_, i) => ({ idx: i, pad: 'S'.repeat(100) })),
    });
    expect(createdCode.isError).toBe(false);
    const codeNodeId = (createdCode.data as { created: { id: string } }).created.id;

    const createdComp = await callMcp('create_custom_node_draft', {
      name: 'Composite Multi-Step',
      description: 'Reusable composite component',
      kind: 'composite',
      inputPorts: [{ id: 'in', label: 'In' }],
      outputPorts: [{ id: 'out', label: 'Out' }],
      subGraph: {
        nodes: [
          { id: 'cin', type: 'component_input', position: { x: 0, y: 0 }, data: { label: 'In', config: {} } },
          { id: 'sf', type: 'set_fields', position: { x: 200, y: 0 }, data: { label: 'Tag', config: { fields: [] } } },
          { id: 'cout', type: 'component_output', position: { x: 400, y: 0 }, data: { label: 'Out', config: { portId: 'out' } } },
        ],
        edges: [
          { id: 'e1', source: 'cin', target: 'sf' },
          { id: 'e2', source: 'sf', target: 'cout' },
        ],
      },
    });
    expect(createdComp.isError).toBe(false);
    const compNodeId = (createdComp.data as { created: { id: string } }).created.id;

    // Default slim list
    const slimRes = await callMcp('list_custom_nodes', {});
    expect(slimRes.isError).toBe(false);
    const slimItems = (slimRes.data as { items: Array<Record<string, unknown>> }).items;
    const slimCode = slimItems.find((n) => n.id === codeNodeId)!;
    const slimComp = slimItems.find((n) => n.id === compNodeId)!;

    expect(slimCode.code).toBeUndefined();
    expect(slimCode.subGraph).toBeUndefined();
    expect(slimCode.sampleInput).toBeUndefined();
    expect(slimCode.codeLength).toBe(bigCode.length);
    expect(slimCode.subGraphNodeCount).toBe(0);
    expect(slimCode.reviewStatus).toBe('pending_review');

    expect(slimComp.subGraph).toBeUndefined();
    expect(slimComp.code).toBeUndefined();
    expect(slimComp.subGraphNodeCount).toBe(3);

    // Detailed list is much larger and includes raw code/subGraph
    const fullRes = await callMcp('list_custom_nodes', { includeDetails: true });
    expect(fullRes.isError).toBe(false);
    const fullItems = (fullRes.data as { items: Array<Record<string, unknown>> }).items;
    expect(fullItems.find((n) => n.id === codeNodeId)?.code).toBe(bigCode);
    expect(slimRes.text.length).toBeLessThan(fullRes.text.length * 0.4);

    // get_custom_node fetches a single node in full
    const singleRes = await callMcp('get_custom_node', { id: codeNodeId });
    expect(singleRes.isError).toBe(false);
    const singleItem = (singleRes.data as { item: { id: string; code: string; sampleInput: unknown[] } }).item;
    expect(singleItem.id).toBe(codeNodeId);
    expect(singleItem.code).toBe(bigCode);
    expect(singleItem.sampleInput).toHaveLength(20);
  });

  it('5. preview_field_mapper & preview_sql_query default to limit=5 and cap diagnostic arrays to 20 with total counts', async () => {
    // 60 parent rows: 25 unique keys + 25 duplicates + 10 empty keys, plus 30 orphan child rows
    const parentRows = [
      ...Array.from({ length: 25 }, (_, i) => ({
        ref_id: `REF-${String(i + 1).padStart(3, '0')}`,
        amount: 'not-a-number', // triggers per-row validationError on field_mapper number cast
      })),
      ...Array.from({ length: 25 }, (_, i) => ({
        ref_id: `REF-${String(i + 1).padStart(3, '0')}`, // duplicate keys!
        amount: 'not-a-number',
      })),
      ...Array.from({ length: 10 }, () => ({
        ref_id: '', // empty keys!
        amount: 'not-a-number',
      })),
    ];
    const childRows = [
      // 30 orphan rows that match NO parent
      ...Array.from({ length: 30 }, (_, i) => ({
        ref_id: `ORPHAN-${i + 1}`,
        item: `Item ${i + 1}`,
      })),
      // 1 matching child for REF-001
      { ref_id: 'REF-001', item: 'Matched Item' },
    ];

    const wfId = await createWorkflow('Diagnostics Cap Flow', {
      nodes: [
        {
          id: 'ex_p',
          type: 'excel_input',
          position: { x: 0, y: 0 },
          data: { label: 'Parents', config: { columns: ['ref_id', 'amount'], rows: parentRows } },
        },
        {
          id: 'ex_c',
          type: 'excel_input',
          position: { x: 0, y: 180 },
          data: { label: 'Children', config: { columns: ['ref_id', 'item'], rows: childRows } },
        },
        {
          id: 'fm_diag',
          type: 'field_mapper',
          position: { x: 280, y: 0 },
          data: {
            label: 'Multi Mapper',
            config: {
              inputPorts: [
                { id: 'parents', label: 'Parents' },
                { id: 'children', label: 'Children' },
              ],
              primaryPortId: 'parents',
              primaryKeyColumn: 'ref_id',
              targetFields: [
                { path: 'referenceId', type: 'string', included: true },
                { path: 'amount', type: 'number', included: true },
                {
                  path: 'children',
                  type: 'array',
                  included: true,
                  itemType: 'object',
                  itemFields: [{ path: 'item', type: 'string', included: true }],
                },
              ],
              mappings: [
                { targetPath: 'referenceId', sourceMode: 'column', sourceColumn: 'ref_id' },
                {
                  targetPath: 'amount',
                  sourceMode: 'column',
                  sourceColumn: 'amount',
                  transforms: { trim: true, caseMode: 'none', castType: 'number', lookupTable: [] },
                },
              ],
              arrayMappings: [
                {
                  targetPath: 'children',
                  childPortId: 'children',
                  parentKeyColumn: 'ref_id',
                  childKeyColumn: 'ref_id',
                  emptyBehavior: 'empty_array',
                  itemMode: 'object',
                  itemMappings: [{ targetPath: 'item', sourceMode: 'column', sourceColumn: 'item' }],
                },
              ],
            },
          },
        },
        {
          id: 'sql_diag',
          type: 'sql_query',
          position: { x: 280, y: 220 },
          data: {
            label: 'Multi SQL',
            config: {
              dialect: 'sqlite',
              inputPorts: [
                { id: 'parents', alias: 'parents', label: 'Parents', joinKeyColumn: 'ref_id' },
                { id: 'children', alias: 'children', label: 'Children', joinKeyColumn: 'ref_id' },
              ],
              primaryPortId: 'parents',
              primaryKeyColumn: 'ref_id',
              sql: `SELECT p.ref_id AS referenceId, COALESCE((SELECT json_group_array(json_object('item', c.item)) FROM children c WHERE c.ref_id = p.ref_id), '[]') AS children FROM parents p`,
            },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'ex_p', target: 'fm_diag', targetHandle: 'parents' },
        { id: 'e2', source: 'ex_c', target: 'fm_diag', targetHandle: 'children' },
        { id: 'e3', source: 'ex_p', target: 'sql_diag', targetHandle: 'parents' },
        { id: 'e4', source: 'ex_c', target: 'sql_diag', targetHandle: 'children' },
      ],
    });

    // preview_field_mapper default limit=5 + capped diagnostics
    const fmRes = await callMcp('preview_field_mapper', { workflowId: wfId });
    expect(fmRes.isError).toBe(false);
    const fmData = fmRes.data as {
      totalPayloads: number;
      returnedCount: number;
      items: unknown[];
      validationErrors: unknown[];
      validationErrorsTotal: number;
      validationErrorsTruncated?: boolean;
      diagnostics: {
        duplicatePrimaryKeys: unknown[];
        orphanChildRows: unknown[];
        parentsWithoutChildren: unknown[];
        counts: {
          duplicatePrimaryKeys: number;
          orphanChildRows: number;
          parentsWithoutChildren: number;
          emptyPrimaryKeys: number;
        };
        truncated?: boolean;
      };
    };
    expect(fmData.totalPayloads).toBe(60);
    expect(fmData.returnedCount).toBe(5);
    expect(fmData.items).toHaveLength(5);
    expect(fmData.diagnostics.duplicatePrimaryKeys).toHaveLength(20);
    expect(fmData.diagnostics.counts.duplicatePrimaryKeys).toBe(25);
    expect(fmData.diagnostics.orphanChildRows).toHaveLength(20);
    expect(fmData.diagnostics.counts.orphanChildRows).toBe(30);
    expect(fmData.diagnostics.parentsWithoutChildren).toHaveLength(20);
    expect(fmData.diagnostics.counts.parentsWithoutChildren).toBeGreaterThan(20);
    expect(fmData.diagnostics.counts.emptyPrimaryKeys).toBe(10);
    expect(fmData.diagnostics.truncated).toBe(true);
    expect(fmData.validationErrors).toHaveLength(20);
    expect(fmData.validationErrorsTotal).toBe(95);
    expect(fmData.validationErrorsTruncated).toBe(true);

    // preview_sql_query default limit=5 + capped availableReferenceIds & diagnostics
    const sqlRes = await callMcp('preview_sql_query', { workflowId: wfId });
    expect(sqlRes.isError).toBe(false);
    const sqlData = sqlRes.data as {
      totalPayloads: number;
      returnedCount: number;
      items: unknown[];
      availableReferenceIds: string[];
      availableReferenceIdsTotal: number;
      availableReferenceIdsTruncated?: boolean;
      diagnostics: {
        duplicatePrimaryKeys: unknown[];
        orphanChildRows: unknown[];
        parentsWithoutChildren: unknown[];
        counts: {
          duplicatePrimaryKeys: number;
          orphanChildRows: number;
          parentsWithoutChildren: number;
        };
        truncated?: boolean;
      };
    };
    expect(sqlData.totalPayloads).toBe(60);
    expect(sqlData.returnedCount).toBe(5);
    expect(sqlData.items).toHaveLength(5);
    expect(sqlData.availableReferenceIds).toHaveLength(20);
    expect(sqlData.availableReferenceIdsTotal).toBe(25);
    expect(sqlData.availableReferenceIdsTruncated).toBe(true);
    expect(sqlData.diagnostics.duplicatePrimaryKeys).toHaveLength(20);
    expect(sqlData.diagnostics.counts.duplicatePrimaryKeys).toBe(25);
    expect(sqlData.diagnostics.orphanChildRows).toHaveLength(20);
    expect(sqlData.diagnostics.counts.orphanChildRows).toBe(30);
    expect(sqlData.diagnostics.parentsWithoutChildren).toHaveLength(20);
    expect(sqlData.diagnostics.counts.parentsWithoutChildren).toBeGreaterThan(20);
    expect(sqlData.diagnostics.truncated).toBe(true);

    // Explicit limit up to 50 still works, and referenceId filter returns exact match(es)
    const refRes = await callMcp('preview_field_mapper', { workflowId: wfId, referenceId: 'REF-001' });
    expect((refRes.data as { returnedCount: number }).returnedCount).toBe(2);
    const limit12Res = await callMcp('preview_sql_query', { workflowId: wfId, limit: 12 });
    expect((limit12Res.data as { returnedCount: number }).returnedCount).toBe(12);
    const limitClampedRes = await callMcp('preview_sql_query', { workflowId: wfId, limit: 999 });
    expect((limitClampedRes.data as { returnedCount: number }).returnedCount).toBe(50);
  });

  it('6. inspect_db_schema returns compact table summaries when >20 tables and table is omitted, and full details when table is specified or <=20 tables', async () => {
    const manyTablesDbPath = path.join(tempDir, 'many-tables.sqlite');
    const rawDb = new DatabaseSync(manyTablesDbPath);
    for (let t = 1; t <= 25; t++) {
      const cols = Array.from({ length: 12 }, (_, c) => `col_${String(c + 1).padStart(2, '0')} TEXT`).join(', ');
      rawDb.exec(`CREATE TABLE tbl_${String(t).padStart(2, '0')} (id INTEGER PRIMARY KEY, ${cols});`);
    }
    rawDb.close();

    const connRes = await backend.app.inject({
      method: 'POST',
      url: '/api/connections',
      payload: {
        name: '25-Table SQLite Test DB',
        kind: 'database',
        envs: {
          DEV: {
            baseUrl: '',
            headers: [],
            dbConfig: { dialect: 'sqlite', database: manyTablesDbPath },
          },
          UAT: {
            baseUrl: '',
            headers: [],
            dbConfig: { dialect: 'sqlite', database: manyTablesDbPath },
          },
          PROD: {
            baseUrl: '',
            headers: [],
            dbConfig: { dialect: 'sqlite', database: manyTablesDbPath },
          },
        },
      },
    });
    expect(connRes.statusCode).toBe(201);
    const manyDbConnId = connRes.json().item.id as string;

    // Without table filter (>20 tables) -> compact mode
    const compactRes = await callMcp('inspect_db_schema', {
      connectionId: manyDbConnId,
      env: 'DEV',
    });
    expect(compactRes.isError).toBe(false);
    const compactData = compactRes.data as {
      compactMode?: boolean;
      tableCount: number;
      tables: Array<{
        name: string;
        schema: string | null;
        columnCount: number;
        sampleColumns: string[];
        moreColumns?: number;
        columns?: unknown;
      }>;
      hint: string;
    };
    expect(compactData.compactMode).toBe(true);
    expect(compactData.tableCount).toBe(25);
    expect(compactData.tables).toHaveLength(25);
    expect(compactData.tables[0].name).toBe('tbl_01');
    expect(compactData.tables[0].columnCount).toBe(13);
    expect(compactData.tables[0].sampleColumns).toHaveLength(8);
    expect(compactData.tables[0].moreColumns).toBe(5);
    expect(compactData.tables[0].columns).toBeUndefined();
    expect(compactData.hint).toContain('table=');

    // With explicit table filter -> full column details
    const singleTableRes = await callMcp('inspect_db_schema', {
      connectionId: manyDbConnId,
      env: 'DEV',
      table: 'tbl_01',
    });
    expect(singleTableRes.isError).toBe(false);
    const singleTableData = singleTableRes.data as {
      compactMode?: boolean;
      tables: Array<{ name: string; columns: Array<{ name: string; type: string; isPrimaryKey: boolean }> }>;
    };
    expect(singleTableData.compactMode).toBeUndefined();
    expect(singleTableData.tables).toHaveLength(1);
    expect(singleTableData.tables[0].columns).toHaveLength(13);
    expect(singleTableData.tables[0].columns[0]).toMatchObject({ name: 'id', isPrimaryKey: true });

    // Small DB (<= 20 tables) still returns full details directly
    const smallDbRes = await callMcp('inspect_db_schema', {
      connectionId: DEMO_DB_CONNECTION_ID,
      env: 'DEV',
    });
    expect(smallDbRes.isError).toBe(false);
    const smallDbData = smallDbRes.data as { compactMode?: boolean; tables: Array<{ columns: unknown[] }> };
    expect(smallDbData.compactMode).toBeUndefined();
    expect(smallDbData.tables.length).toBeGreaterThan(0);
    expect(Array.isArray(smallDbData.tables[0].columns)).toBe(true);

    // PROD guardrail stays enforced
    const prodBlocked = await callMcp('inspect_db_schema', {
      connectionId: manyDbConnId,
      env: 'PROD',
    });
    expect(prodBlocked.isError).toBe(true);
    expect(prodBlocked.text).toMatch(/PROD|guardrail/i);
  });

  it('7. Global compact serializer & capMcpPayload strictly enforce max response budget with valid JSON and helpful hints', async () => {
    // Direct unit checks on capMcpPayload
    const small = capMcpPayload({ ok: true, id: 'x' }, { maxChars: 1_000 });
    expect(small.truncated).toBe(false);
    expect(small.text).toBe('{"ok":true,"id":"x"}');

    const hugeObj = {
      id: 'wf_huge',
      items: Array.from({ length: 500 }, (_, i) => ({
        idx: i,
        data: `item_${i}_` + 'Q'.repeat(400),
      })),
    };
    const capped = capMcpPayload(hugeObj, { maxChars: 36_000, toolName: 'get_execution_detail' });
    expect(capped.truncated).toBe(true);
    expect(capped.originalChars).toBeGreaterThan(200_000);
    expect(capped.text.length).toBeLessThanOrEqual(36_000);
    const parsedCapped = JSON.parse(capped.text) as {
      _truncated: boolean;
      _originalChars: number;
      _truncationHint: string;
    };
    expect(parsedCapped._truncated).toBe(true);
    expect(parsedCapped._originalChars).toBe(capped.originalChars);
    expect(parsedCapped._truncationHint).toContain('get_execution_detail');

    // Pathological wide object with quote-heavy values -> hard fallback STILL <= maxChars & valid JSON
    const wideObj: Record<string, string> = {};
    for (let i = 0; i < 400; i++) {
      wideObj[`k_${i}`] = `"quoted"_"${'Z'.repeat(300)}"`;
    }
    const tightCapped = capMcpPayload(wideObj, { maxChars: 1_500, toolName: 'get_workflow' });
    expect(tightCapped.truncated).toBe(true);
    expect(tightCapped.text.length).toBeLessThanOrEqual(1_500);
    const parsedTight = JSON.parse(tightCapped.text) as { _truncated: boolean; _truncationHint: string };
    expect(parsedTight._truncated).toBe(true);
    expect(parsedTight._truncationHint).toContain('nodeId');

    // E2E via /mcp: even when caller explicitly requests includeDataRows=true on a huge >120 KB workflow,
    // the global MCP response guard caps output cleanly at <= 36,000 chars with valid JSON!
    const hugeWfId = await createWorkflow('Oversized Guardrail Workflow', {
      nodes: [
        {
          id: 'ex_huge',
          type: 'excel_input',
          position: { x: 0, y: 0 },
          data: {
            label: 'Huge Sheet',
            config: {
              columns: ['id', 'blob'],
              rows: Array.from({ length: 400 }, (_, i) => ({
                id: `H-${i}`,
                blob: 'W'.repeat(350),
              })),
            },
          },
        },
      ],
      edges: [],
    });

    const e2eCapped = await callMcp('get_workflow', { id: hugeWfId, includeDataRows: true });
    expect(e2eCapped.isError).toBe(false);
    expect(e2eCapped.text.length).toBeLessThanOrEqual(MCP_DEFAULT_MAX_RESPONSE_CHARS);
    expect(e2eCapped.text).not.toContain('\n  ');
    const e2eData = e2eCapped.data as { _truncated?: boolean; _truncationHint?: string; _originalChars?: number };
    expect(e2eData._truncated).toBe(true);
    expect(e2eData._originalChars).toBeGreaterThan(140_000);
    expect(e2eData._truncationHint).toContain('nodeId');
  });

  it('8. compactOutputPreviewForMcp avoids array double-truncation contradiction and deduplicates excel_input rows/items & loop item fields', () => {
    // Reproduces makePreview() pre-slicing a 7-element array to 5 elements alongside `_loopOutputKeysTotal: 7`
    const preSlicedLoopPreview = {
      loopOutputKeys: ['k1', 'k2', 'k3', 'k4', 'k5'],
      _loopOutputKeysTotal: 7,
      items: [
        {
          itemIndex: 0,
          originalRow: { id: '001', name: 'Ada' },
          mappedPayload: { id: '001', name: 'Ada' },
          requestBody: { id: '001', name: 'Ada' },
        },
      ],
      _itemsTotal: 1,
    };
    const compactedLoop = compactOutputPreviewForMcp(preSlicedLoopPreview, 'loop') as {
      loopOutputKeys: unknown[];
      _loopOutputKeysTotal: number;
      items: Array<Record<string, unknown>>;
    };
    expect(compactedLoop._loopOutputKeysTotal).toBe(7);
    expect(compactedLoop.loopOutputKeys).toHaveLength(4); // 3 items + 1 accurate truncation marker
    expect(compactedLoop.loopOutputKeys[3]).toEqual({
      _truncated: true,
      _originalLength: 7,
      _omitted: 4,
    });
    // Loop preview item deduplicates identical mappedPayload & requestBody
    expect(compactedLoop.items[0].mappedPayload).toBe('(same as originalRow)');
    expect(compactedLoop.items[0].requestBody).toBe('(same as originalRow)');

    // excel_input outputPreview deduplicates identical rows & items
    const excelPreview = {
      columns: ['id', 'email'],
      rows: [
        { id: '1', email: 'a@x.com' },
        { id: '2', email: 'b@x.com' },
        { id: '3', email: 'c@x.com' },
        { id: '4', email: 'd@x.com' },
        { id: '5', email: 'e@x.com' },
      ],
      _rowsTotal: 120,
      items: [
        { id: '1', email: 'a@x.com' },
        { id: '2', email: 'b@x.com' },
        { id: '3', email: 'c@x.com' },
        { id: '4', email: 'd@x.com' },
        { id: '5', email: 'e@x.com' },
      ],
      _itemsTotal: 120,
      rowCount: 120,
    };
    const compactedExcel = compactOutputPreviewForMcp(excelPreview, 'excel_input') as {
      rows: unknown[];
      _rowsTotal: number;
      items: unknown;
      _itemsTotal?: unknown;
    };
    expect(compactedExcel.items).toBe('(same as rows)');
    expect(compactedExcel._itemsTotal).toBeUndefined();
    expect(compactedExcel.rows[3]).toEqual({
      _truncated: true,
      _originalLength: 120,
      _omitted: 117,
    });
  });

  it('9. get_workflow supports summaryOnly (zero config blobs) and draftId (active vs revised draft inspection + ownership check)', async () => {
    const heavyTargetFields = Array.from({ length: 40 }, (_, i) => ({
      path: `nested.field_${i}`,
      type: 'string',
      included: true,
    }));
    const heavyMappings = heavyTargetFields.map((f, i) => ({
      targetPath: f.path,
      sourceMode: 'column',
      sourceColumn: `col_${i}`,
    }));

    const wfId = await createWorkflow('Large Mapper Survey Flow', {
      nodes: [
        {
          id: 'ex_s',
          type: 'excel_input',
          position: { x: 0, y: 0 },
          data: {
            label: 'Input Sheet',
            note: 'Primary batch source',
            config: {
              columns: ['col_0'],
              rows: Array.from({ length: 20 }, (_, i) => ({ col_0: `val_${i}` })),
            },
          },
        },
        {
          id: 'fm_s',
          type: 'field_mapper',
          position: { x: 260, y: 0 },
          data: {
            label: 'Huge Mapper',
            note: 'Maps 40 target fields',
            config: {
              targetFields: heavyTargetFields,
              mappings: heavyMappings,
            },
          },
        },
        {
          id: 'http_s',
          type: 'http_request',
          position: { x: 520, y: 0 },
          data: {
            label: 'POST Target',
            disabled: true,
            config: {
              connectionId: DEMO_CONNECTION_ID,
              method: 'POST',
              path: '/api/v1/active-path',
            },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'ex_s', target: 'fm_s' },
        { id: 'e2', source: 'fm_s', target: 'http_s' },
      ],
    });

    // Attach 2 comments to fm_s
    await callMcp('add_node_comment', { workflowId: wfId, nodeId: 'fm_s', body: 'Comment 1' });
    await callMcp('add_node_comment', { workflowId: wfId, nodeId: 'fm_s', body: 'Comment 2' });

    const fullWfRes = await callMcp('get_workflow', { id: wfId });
    const summaryRes = await callMcp('get_workflow', { id: wfId, summaryOnly: true });
    expect(summaryRes.isError).toBe(false);
    expect(summaryRes.text.length).toBeLessThan(fullWfRes.text.length * 0.25);
    expect(summaryRes.text.length).toBeLessThan(1_500);

    const summaryData = summaryRes.data as {
      summaryOnly: boolean;
      nodes: Array<{ id: string; type: string; label: string; note: string; disabled: boolean; config?: unknown; data?: unknown }>;
      edges: Array<{ id: string }>;
      nodeCommentCounts: Record<string, number>;
      graph?: unknown;
    };
    expect(summaryData.summaryOnly).toBe(true);
    expect(summaryData.graph).toBeUndefined();
    expect(summaryData.nodes).toHaveLength(3);
    expect(summaryData.nodes.every((n) => n.config === undefined && n.data === undefined)).toBe(true);
    expect(summaryData.nodes.find((n) => n.id === 'fm_s')).toEqual({
      id: 'fm_s',
      type: 'field_mapper',
      label: 'Huge Mapper',
      note: 'Maps 40 target fields',
      disabled: false,
    });
    expect(summaryData.nodes.find((n) => n.id === 'http_s')?.disabled).toBe(true);
    expect(summaryData.edges).toHaveLength(2);
    expect(summaryData.nodeCommentCounts).toEqual({ fm_s: 2 });

    // Create a change draft modifying http_s path and adding a new wait node
    const fullGraph = (fullWfRes.data as { graph: { nodes: Array<Record<string, unknown>>; edges: Array<Record<string, unknown>> } }).graph;
    const draftGraph = structuredClone(fullGraph);
    const draftHttp = draftGraph.nodes.find((n) => n.id === 'http_s') as { data: { config: Record<string, unknown> } };
    draftHttp.data.config.path = '/api/v1/draft-revised-path';
    draftGraph.nodes.push({
      id: 'wait_draft',
      type: 'wait',
      position: { x: 760, y: 0 },
      data: { label: 'Draft Wait', note: 'Added in draft', config: { delayMs: 100 } },
    });
    draftGraph.edges.push({ id: 'e3', source: 'http_s', target: 'wait_draft' });

    const draftSubmit = await callMcp('create_or_update_workflow_draft', {
      id: wfId,
      name: 'Large Mapper Survey Flow (Draft)',
      aiSummary: 'Updated path and added Draft Wait node',
      graph: draftGraph,
    });
    expect(draftSubmit.isError).toBe(false);
    const draftId = (draftSubmit.data as { draftId: string }).draftId;

    // 1. get_workflow with draftId + summaryOnly sees the draft's 4 nodes + draft metadata
    const draftSummaryRes = await callMcp('get_workflow', { id: wfId, draftId, summaryOnly: true });
    expect(draftSummaryRes.isError).toBe(false);
    const draftSummary = draftSummaryRes.data as {
      draftId: string;
      draftRevision: number;
      draftStatus: string;
      aiSummary: string;
      nodes: Array<{ id: string }>;
    };
    expect(draftSummary.draftId).toBe(draftId);
    expect(draftSummary.draftRevision).toBe(1);
    expect(draftSummary.draftStatus).toBe('pending_review');
    expect(draftSummary.aiSummary).toContain('Draft Wait');
    expect(draftSummary.nodes.map((n) => n.id)).toContain('wait_draft');

    // 2. get_workflow with draftId + nodeId drills into the revised node inside the draft
    const draftNodeRes = await callMcp('get_workflow', { id: wfId, draftId, nodeId: 'http_s' });
    expect(draftNodeRes.isError).toBe(false);
    const draftNodeData = draftNodeRes.data as {
      draftId: string;
      node: { data: { config: { path: string } } };
      outgoingEdges: Array<{ id: string; target: string }>;
    };
    expect(draftNodeData.draftId).toBe(draftId);
    expect(draftNodeData.node.data.config.path).toBe('/api/v1/draft-revised-path');
    expect(draftNodeData.outgoingEdges).toEqual([expect.objectContaining({ id: 'e3', target: 'wait_draft' })]);

    // 3. Cross-workflow draftId MUST be rejected!
    const otherWfId = await createWorkflow('Unrelated Flow', { nodes: [], edges: [] });
    const crossDraftRes = await callMcp('get_workflow', { id: otherWfId, draftId });
    expect(crossDraftRes.isError).toBe(true);
    expect(crossDraftRes.text).toMatch(/not found for workflow/i);
  });

  it('10. tools/list documents loop sourceHandle ("item"/"done") and merge collect/extraFields guidance on create_or_update_workflow_draft', async () => {
    const res = await backend.app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${mcpToken}` },
      payload: { jsonrpc: '2.0', id: 'list_1', method: 'tools/list' },
    });
    expect(res.statusCode).toBe(200);
    const tools = res.json().result.tools as Array<{ name: string; description: string; inputSchema: { properties?: Record<string, unknown> } }>;
    const draftTool = tools.find((t) => t.name === 'create_or_update_workflow_draft')!;
    expect(draftTool.description).toContain('sourceHandle="item"');
    expect(draftTool.description).toContain('sourceHandle="done"');
    expect(draftTool.description).toContain('mode: "collect"');
    expect(draftTool.description).toContain('extraFields');
    expect(draftTool.description).toContain('{{loop_id.items}}');
    expect(draftTool.description).toContain('.extra');

    const getWfTool = tools.find((t) => t.name === 'get_workflow')!;
    expect(getWfTool.inputSchema.properties?.summaryOnly).toBeDefined();
    expect(getWfTool.inputSchema.properties?.draftId).toBeDefined();
  });
});
