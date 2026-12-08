import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  createDefaultNodeConfig,
  type ExecutionItemLog,
  type ExecutionSummary,
  type NodeType,
  type WorkflowEdge,
  type WorkflowGraph,
  type WorkflowNode,
} from '@api-ops/shared';
import type { DbContext } from './db/index.js';
import type { EngineRunContext, TopLevelNodeInput } from './engine/runtimeContext.js';
import {
  runTopLevelTransformNode,
  TOP_LEVEL_TRANSFORM_NODE_TYPES,
} from './engine/nodes/transformNodes.js';
import { runExportExcelNode } from './engine/nodes/exportExcelNode.js';
import { extractArrayFromOutput } from './engine/engineUtils.js';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-pr5-'));

afterAll(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

function node(id: string, type: NodeType, config: Record<string, unknown> = {}): WorkflowNode {
  return {
    id,
    type,
    position: { x: 0, y: 0 },
    data: { label: id, config: { ...createDefaultNodeConfig(type), ...config } },
  };
}

function edge(source: string, target: string, sourceHandle?: string): WorkflowEdge {
  return { id: `${source}->${target}:${sourceHandle ?? ''}`, source, target, sourceHandle };
}

function makeRunCtx(overrides: Partial<EngineRunContext> = {}): EngineRunContext {
  const graph: WorkflowGraph = overrides.graph ?? { nodes: [], edges: [] };
  const summary: ExecutionSummary = {
    id: 'exec_pr5',
    workflowId: 'wf_pr5',
    workflowName: 'PR5',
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
  return {
    ctx: { dataDir: tempDir } as DbContext,
    graph,
    summary,
    executionId: summary.id,
    signal: new AbortController().signal,
    webhookPayload: undefined,
    nodeOutputs: {},
    nodeOriginalRows: {},
    allItemLogs: [],
    nodeById: new Map(graph.nodes.map((n) => [n.id, n])),
    topLevelEdges: graph.edges,
    disabledTopEdgeIds: new Set(),
    ...overrides,
  };
}

function input(n: WorkflowNode, overrides: Partial<TopLevelNodeInput> = {}): TopLevelNodeInput {
  return {
    node: n,
    incomingEdges: [],
    primarySourceId: undefined,
    primarySourceOutput: undefined,
    primaryCollection: undefined,
    flowInput: undefined,
    nodeContext: {},
    ...overrides,
  };
}

describe('Engine Module: extractArrayFromOutput', () => {
  it('finds arrays in items, rows, item, body and body.data(.items)', () => {
    expect(extractArrayFromOutput([1, 2])).toEqual([1, 2]);
    expect(extractArrayFromOutput({ items: [1], rows: [2] })).toEqual([1]);
    expect(extractArrayFromOutput({ rows: [2] })).toEqual([2]);
    expect(extractArrayFromOutput({ body: [3] })).toEqual([3]);
    expect(extractArrayFromOutput({ body: { data: [4] } })).toEqual([4]);
    expect(extractArrayFromOutput({ body: { data: { items: [5] } } })).toEqual([5]);
    expect(extractArrayFromOutput({ a: 1 })).toEqual([]);
    expect(extractArrayFromOutput(null)).toEqual([]);
  });
});

describe('Engine Module: transformNodes', () => {
  it('covers the 12 top-level transform/control types and rejects others', async () => {
    expect([...TOP_LEVEL_TRANSFORM_NODE_TYPES].sort()).toEqual(
      [
        'code',
        'component_input',
        'component_output',
        'excel_input',
        'field_mapper',
        'if_condition',
        'manual_form',
        'merge',
        'set_fields',
        'sql_query',
        'switch',
        'wait',
      ].sort()
    );
    await expect(
      runTopLevelTransformNode(makeRunCtx(), input(node('h', 'http_request')))
    ).rejects.toThrow(/cannot run node type "http_request"/);
  });

  it('excel_input outputs rows/items and records original rows', async () => {
    const rc = makeRunCtx();
    const rows = [{ a: 1 }, { a: 2 }];
    const res = await runTopLevelTransformNode(
      rc,
      input(node('x', 'excel_input', { rows, columns: ['a'], fileName: 'f.xlsx' }))
    );
    expect(res).toEqual({
      output: { fileName: 'f.xlsx', sheetName: '', columns: ['a'], rows, items: rows },
      itemCount: 2,
      nodeLogs: null,
    });
    // Same array object as output.rows (the parsed config rows), exactly as the inline case did.
    expect(rc.nodeOriginalRows.x).toBe((res.output as { rows: unknown[] }).rows);
  });

  it('manual_form merges the webhook payload over form fields', async () => {
    const rc = makeRunCtx({ webhookPayload: { b: 'hook' } });
    const res = await runTopLevelTransformNode(
      rc,
      input(node('m', 'manual_form', { mode: 'json', rawJson: '{"a":1,"b":"form"}' }))
    );
    const record = { a: 1, b: 'hook' };
    expect(res.output).toEqual({ ...record, item: record, items: [record], rows: [record] });
    expect(rc.nodeOriginalRows.m).toEqual([record]);
  });

  it('if_condition and switch disable the edges of branches not taken', async () => {
    const graph: WorkflowGraph = {
      nodes: [],
      edges: [edge('if', 'yes', 'true'), edge('if', 'no', 'false'), edge('sw', 'a', 'case_a'), edge('sw', 'other')],
    };
    const rc = makeRunCtx({ graph, topLevelEdges: graph.edges });
    const ifRes = await runTopLevelTransformNode(
      rc,
      input(
        node('if', 'if_condition', {
          conditions: [{ left: '{{input.n}}', operator: 'gt', right: '1' }],
        }),
        { nodeContext: { input: { n: 5 } } }
      )
    );
    expect(ifRes.output).toEqual({ passed: true, branch: 'true' });

    const swRes = await runTopLevelTransformNode(
      rc,
      input(
        node('sw', 'switch', {
          valueExpression: '{{input.kind}}',
          cases: [{ id: 'case_a', label: 'A', operator: 'eq', value: 'a' }],
        }),
        { nodeContext: { input: { kind: 'zzz' } } }
      )
    );
    expect((swRes.output as { matchedHandle: string }).matchedHandle).toBe('default');
    expect([...rc.disabledTopEdgeIds].sort()).toEqual(['if->no:false', 'sw->a:case_a'].sort());
  });

  it('set_fields maps every upstream item, and merge collects items from all inputs', async () => {
    const rc = makeRunCtx();
    const setRes = await runTopLevelTransformNode(
      rc,
      input(
        node('sf', 'set_fields', {
          keepExisting: true,
          fields: [{ key: 'tag', valueType: 'string', value: 'row-{{input.id}}' }],
        }),
        {
          primaryCollection: { output: { items: [{ id: 1 }, { id: 2 }] }, sourceNodeId: 'src' },
        }
      )
    );
    const transformed = [
      { id: 1, tag: 'row-1' },
      { id: 2, tag: 'row-2' },
    ];
    expect(setRes).toEqual({
      output: { ...transformed[0], item: transformed[0], items: transformed, rows: transformed },
      itemCount: 2,
      nodeLogs: null,
    });

    rc.nodeOutputs.a = { items: [1, 2] };
    rc.nodeOutputs.b = { single: true };
    const mergeRes = await runTopLevelTransformNode(
      rc,
      input(node('mg', 'merge', { extraFields: [{ key: 'k', expression: 'v' }] }), {
        incomingEdges: [edge('a', 'mg'), edge('b', 'mg')],
      })
    );
    expect(mergeRes.output).toEqual({ k: 'v', items: [1, 2, { single: true }], count: 3, mode: 'collect' });
    expect(mergeRes.itemCount).toBe(3);
  });

  it('wait skips the delay in dry_run mode', async () => {
    const rc = makeRunCtx();
    rc.summary.mode = 'dry_run';
    const res = await runTopLevelTransformNode(
      rc,
      input(node('w', 'wait', { delayMs: 60_000, note: 'n' }))
    );
    expect(res.output).toEqual({ waitedMs: 0, note: 'n' });
  });

  it('code returns its result and captures console logs as nodeLogs', async () => {
    const rc = makeRunCtx();
    const res = await runTopLevelTransformNode(
      rc,
      input(
        node('c', 'code', {
          language: 'javascript',
          code: 'console.log("hello"); return items.map((x) => ({ ...x, seen: true }));',
        }),
        { primarySourceOutput: { items: [{ a: 1 }, { a: 2 }] } }
      )
    );
    expect(res.output).toEqual([
      { a: 1, seen: true },
      { a: 2, seen: true },
    ]);
    expect(res.itemCount).toBe(2);
    expect(res.nodeLogs?.some((l) => l.includes('hello'))).toBe(true);
  });
});

describe('Engine Module: exportExcelNode', () => {
  const itemLog = (itemIndex: number): ExecutionItemLog => ({
    id: `il_${itemIndex}`,
    executionId: 'exec_pr5',
    loopNodeId: 'loop_1',
    itemIndex,
    status: 'success',
    originalRow: { idx: itemIndex },
    mappedPayload: { idx: itemIndex },
    httpMethod: 'POST',
    requestUrl: 'http://example.test',
    maskedHeaders: null,
    requestBody: null,
    httpStatus: 200,
    responseBody: { ok: true },
    errorMessage: null,
    durationMs: 1,
    createdAt: '2026-12-08T00:00:00.000Z',
  });

  it('auto picks execution_logs when the run has item logs, else upstream items (dry_run)', async () => {
    const exportNode = node('ex', 'export_excel', { fileName: 'report', format: 'xlsx' });

    const withLogs = makeRunCtx({ allItemLogs: [itemLog(1), itemLog(0)] });
    withLogs.summary.mode = 'dry_run';
    const logsRes = await runExportExcelNode(withLogs, {
      node: exportNode,
      primarySourceId: 'loop_1',
      primarySourceOutput: { items: [{ a: 1 }] },
      flowInput: undefined,
    });
    expect(logsRes).toEqual({
      output: {
        _dryRun: true,
        dataSource: 'execution_logs',
        fileName: 'report.xlsx',
        rowCount: 2,
        format: 'xlsx',
      },
      itemCount: 2,
    });

    const noLogs = makeRunCtx();
    noLogs.summary.mode = 'dry_run';
    const upstreamRes = await runExportExcelNode(noLogs, {
      node: exportNode,
      primarySourceId: 'src',
      primarySourceOutput: { items: [{ a: 1 }, { a: 2 }, { a: 3 }] },
      flowInput: undefined,
    });
    expect(upstreamRes.output).toMatchObject({
      _dryRun: true,
      dataSource: 'upstream_items',
      fileName: 'report.xlsx',
      rowCount: 3,
    });
    expect(upstreamRes.itemCount).toBe(3);
  });

  it('writes the upstream-items file, sets summary.exportFileName and rejects other types', async () => {
    const exportNode = node('ex', 'export_excel', {
      fileName: 'people',
      format: 'csv',
      dataSource: 'upstream_items',
    });
    const rc = makeRunCtx({ graph: { nodes: [exportNode], edges: [] } });
    rc.summary.mode = 'test_first_row';
    const res = await runExportExcelNode(rc, {
      node: exportNode,
      primarySourceId: 'src',
      primarySourceOutput: [{ name: 'Ann' }, { name: 'Bob' }],
      flowInput: undefined,
    });
    const out = res.output as { fileName: string; downloadUrl: string; rowCount: number };
    expect(out.rowCount).toBe(1);
    expect(res.itemCount).toBe(1);
    expect(rc.summary.exportFileName).toBe(out.fileName);
    expect(out.downloadUrl).toBe(
      `/api/executions/exec_pr5/export?file=${encodeURIComponent(out.fileName)}`
    );
    expect(fs.existsSync(path.join(tempDir, 'exports', out.fileName))).toBe(true);

    await expect(
      runExportExcelNode(rc, {
        node: node('w', 'wait'),
        primarySourceId: undefined,
        primarySourceOutput: undefined,
        flowInput: undefined,
      })
    ).rejects.toThrow(/cannot run node type "wait"/);
  });
});
