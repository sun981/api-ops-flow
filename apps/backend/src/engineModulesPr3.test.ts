import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDefaultNodeConfig,
  LOOP_INLINE_ITEMS_LIMIT,
  LOOP_INLINE_MAX_BYTES,
  type CustomNodeDefinition,
  type NodeType,
  type SetFieldsConfig,
  type WorkflowEdge,
  type WorkflowGraph,
  type WorkflowNode,
} from '@api-ops/shared';
import type { DbContext } from './db/index.js';

vi.mock('./services/customNodeService.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./services/customNodeService.js')>();
  return { ...actual, getCustomNodeById: vi.fn() };
});

import { getCustomNodeById } from './services/customNodeService.js';
import {
  assertCustomNodesApprovedRecursive,
  inspectProdRisk,
  inspectProdRiskDeep,
} from './engine/prodGuardrails.js';
import {
  applySetFields,
  buildNodeCompletedSseOutput,
  getLoopCompactionOptionsFromEnv,
  makePreview,
  sleep,
  summarizeDataPreview,
} from './engine/engineUtils.js';
import {
  getLoopCompactionOptionsFromEnv as executorGetLoopCompactionOptionsFromEnv,
  inspectProdRisk as executorInspectProdRisk,
  inspectProdRiskDeep as executorInspectProdRiskDeep,
} from './engine/executor.js';

const fakeCtx = {} as DbContext;
const mockedGetCustomNodeById = vi.mocked(getCustomNodeById);

function node(
  id: string,
  type: NodeType,
  config: Record<string, unknown> = {},
  extra: Partial<WorkflowNode['data']> = {}
): WorkflowNode {
  return {
    id,
    type,
    position: { x: 0, y: 0 },
    data: { label: id, config: { ...createDefaultNodeConfig(type), ...config }, ...extra },
  };
}

function edge(source: string, target: string): WorkflowEdge {
  return { id: `${source}->${target}`, source, target };
}

function compositeDef(
  id: string,
  subGraph: WorkflowGraph,
  reviewStatus: CustomNodeDefinition['reviewStatus'] = 'approved'
): CustomNodeDefinition {
  return { id, name: id, kind: 'composite', subGraph, reviewStatus } as CustomNodeDefinition;
}

describe('Engine Module: prodGuardrails', () => {
  beforeEach(() => {
    mockedGetCustomNodeById.mockReset();
  });

  it('is re-exported unchanged from executor.ts', () => {
    expect(executorInspectProdRisk).toBe(inspectProdRisk);
    expect(executorInspectProdRiskDeep).toBe(inspectProdRiskDeep);
  });

  const graph: WorkflowGraph = {
    nodes: [
      node('excel', 'excel_input', { rows: [{ a: 1 }, { a: 2 }, { a: 3 }] }),
      node('get', 'http_request', { method: 'GET', path: '/users' }),
      node('post', 'http_request', { method: 'POST', path: '/users' }),
      node('del_off', 'http_request', { method: 'DELETE', path: '/users/1' }, { disabled: true }),
      node('select', 'db_operation', { operation: 'select', table: 'users' }),
      node('insert', 'db_operation', { operation: 'insert', table: 'users' }),
    ],
    edges: [edge('excel', 'get'), edge('get', 'post'), edge('post', 'select'), edge('select', 'insert')],
  };

  it('reports nothing for dry_run', () => {
    expect(inspectProdRisk(graph, 'dry_run')).toEqual({
      hasMutatingRequests: false,
      mutatingActions: [],
      estimatedRows: 0,
    });
  });

  it('lists only active mutating HTTP and DB actions and estimates Excel rows', () => {
    const risk = inspectProdRisk(graph, 'full');
    expect(risk.hasMutatingRequests).toBe(true);
    expect(risk.mutatingActions).toEqual([
      { nodeId: 'post', label: 'post', method: 'POST', path: '/users' },
      { nodeId: 'insert', label: 'insert', method: 'DB INSERT', path: 'users' },
    ]);
    expect(risk.estimatedRows).toBe(3);
    expect(inspectProdRisk(graph, 'test_first_row').estimatedRows).toBe(1);
  });

  it('limits run_to_node inspection to the target and its ancestors', () => {
    const risk = inspectProdRisk(graph, 'run_to_node', 'get');
    expect(risk.hasMutatingRequests).toBe(false);
    expect(risk.mutatingActions).toEqual([]);
  });

  it('finds mutating actions hidden inside nested composites and survives cycles', async () => {
    const inner = compositeDef('cn_inner', {
      nodes: [
        node('inner_put', 'http_request', { method: 'PUT', path: '/ledger' }),
        node('loop_back', 'custom_node', { customNodeId: 'cn_outer' }),
      ],
      edges: [],
    });
    const outer = compositeDef('cn_outer', {
      nodes: [
        node('outer_get', 'http_request', { method: 'GET', path: '/x' }),
        node('nested', 'custom_node', { customNodeId: 'cn_inner' }),
      ],
      edges: [],
    });
    mockedGetCustomNodeById.mockImplementation(async (_ctx, id) =>
      id === 'cn_outer' ? outer : id === 'cn_inner' ? inner : null
    );

    const top: WorkflowGraph = {
      nodes: [node('Comp', 'custom_node', { customNodeId: 'cn_outer' })],
      edges: [],
    };
    const risk = await inspectProdRiskDeep(fakeCtx, top, 'full');
    expect(risk.hasMutatingRequests).toBe(true);
    expect(risk.mutatingActions).toEqual([
      {
        nodeId: 'Comp › nested:inner_put',
        label: 'Comp › nested › inner_put',
        method: 'PUT',
        path: '/ledger',
      },
    ]);
  });

  it('rejects unapproved or missing custom nodes, including nested ones', async () => {
    const pending = compositeDef('cn_pending', { nodes: [], edges: [] }, 'pending_review');
    const wrapper = compositeDef('cn_wrapper', {
      nodes: [node('inner', 'custom_node', { customNodeId: 'cn_pending' })],
      edges: [],
    });
    mockedGetCustomNodeById.mockImplementation(async (_ctx, id) =>
      id === 'cn_wrapper' ? wrapper : id === 'cn_pending' ? pending : null
    );

    const withNested: WorkflowGraph = {
      nodes: [node('c', 'custom_node', { customNodeId: 'cn_wrapper' })],
      edges: [],
    };
    await expect(assertCustomNodesApprovedRecursive(fakeCtx, withNested)).rejects.toThrow(
      /"cn_pending" is "pending_review"/
    );

    const missing: WorkflowGraph = {
      nodes: [node('m', 'custom_node', { customNodeId: 'cn_missing' })],
      edges: [],
    };
    await expect(assertCustomNodesApprovedRecursive(fakeCtx, missing)).rejects.toThrow(
      /"cn_missing" not found/
    );

    const disabledOnly: WorkflowGraph = {
      nodes: [node('d', 'custom_node', { customNodeId: 'cn_missing' }, { disabled: true })],
      edges: [],
    };
    await expect(assertCustomNodesApprovedRecursive(fakeCtx, disabledOnly)).resolves.toBeUndefined();
  });
});

describe('Engine Module: engineUtils', () => {
  const envKeys = ['API_OPS_LOOP_INLINE_ITEMS_LIMIT', 'API_OPS_LOOP_INLINE_MAX_BYTES'] as const;
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of envKeys) savedEnv[k] = process.env[k];
  });
  afterEach(() => {
    for (const k of envKeys) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  it('reads loop compaction limits from env with safe fallbacks', () => {
    expect(executorGetLoopCompactionOptionsFromEnv).toBe(getLoopCompactionOptionsFromEnv);

    delete process.env.API_OPS_LOOP_INLINE_ITEMS_LIMIT;
    delete process.env.API_OPS_LOOP_INLINE_MAX_BYTES;
    expect(getLoopCompactionOptionsFromEnv()).toEqual({
      inlineItemsLimit: LOOP_INLINE_ITEMS_LIMIT,
      inlineMaxBytes: LOOP_INLINE_MAX_BYTES,
    });

    process.env.API_OPS_LOOP_INLINE_ITEMS_LIMIT = '7.9';
    process.env.API_OPS_LOOP_INLINE_MAX_BYTES = '4096';
    expect(getLoopCompactionOptionsFromEnv()).toEqual({ inlineItemsLimit: 7, inlineMaxBytes: 4096 });

    process.env.API_OPS_LOOP_INLINE_ITEMS_LIMIT = '-1';
    process.env.API_OPS_LOOP_INLINE_MAX_BYTES = '100';
    expect(getLoopCompactionOptionsFromEnv()).toEqual({
      inlineItemsLimit: LOOP_INLINE_ITEMS_LIMIT,
      inlineMaxBytes: LOOP_INLINE_MAX_BYTES,
    });
  });

  it('applies Set Fields with typed values, nested keys and keepExisting', () => {
    const cfg = {
      keepExisting: true,
      fields: [
        { key: 'name', valueType: 'string', value: '{{input.first}} X' },
        { key: 'age', valueType: 'number', value: '{{input.age}}' },
        { key: 'bad', valueType: 'number', value: 'abc' },
        { key: 'active', valueType: 'boolean', value: 'Yes' },
        { key: 'meta.tags', valueType: 'json', value: '["a","b"]' },
        { key: '  ', valueType: 'string', value: 'ignored' },
      ],
    } as SetFieldsConfig;
    const input = { first: 'Ann', age: '42', keep: 1 };
    const out = applySetFields(cfg, input, { input });
    expect(out).toEqual({
      first: 'Ann',
      age: 42,
      keep: 1,
      name: 'Ann X',
      bad: null,
      active: true,
      meta: { tags: ['a', 'b'] },
    });
    expect(input).toEqual({ first: 'Ann', age: '42', keep: 1 });

    const fresh = applySetFields({ ...cfg, keepExisting: false }, input, { input });
    expect(fresh).not.toHaveProperty('keep');
  });

  it('summarizes common output shapes for previews', () => {
    expect(summarizeDataPreview(null)).toBe('');
    expect(summarizeDataPreview({ email: 'a@b.test', name: 'x' })).toBe('a@b.test');
    expect(summarizeDataPreview({ method: 'POST', status: 201 })).toBe('POST → HTTP 201');
    expect(
      summarizeDataPreview({ operation: 'update', dialect: 'postgres', table: 't', affectedRows: 3 })
    ).toBe('DB UPDATE t · 3 affected');
    expect(summarizeDataPreview({ items: [{ name: 'first' }, {}] })).toBe('2 item(s) · first');
  });

  it('truncates arrays in previews and records totals', () => {
    const items = Array.from({ length: 8 }, (_, i) => i);
    expect(makePreview(items)).toEqual([0, 1, 2, 3, 4]);
    expect(makePreview({ items, ok: true })).toEqual({
      items: [0, 1, 2, 3, 4],
      _itemsTotal: 8,
      ok: true,
    });
  });

  it('leaves small node:completed SSE output uncapped', () => {
    expect(buildNodeCompletedSseOutput({ a: 1 }, 7)).toEqual({ output: { a: 1 } });
  });

  it('resolves sleep early when aborted', async () => {
    const ac = new AbortController();
    const started = Date.now();
    const p = sleep(10_000, ac.signal);
    ac.abort();
    await p;
    expect(Date.now() - started).toBeLessThan(1_000);
    await expect(sleep(0)).resolves.toBeUndefined();
  });
});
