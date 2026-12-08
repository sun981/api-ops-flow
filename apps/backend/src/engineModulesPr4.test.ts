import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDefaultNodeConfig,
  type CustomNodeDefinition,
  type NodeType,
  type WorkflowEdge,
  type WorkflowGraph,
  type WorkflowNode,
} from '@api-ops/shared';
import { createDatabase, type DbContext } from './db/index.js';
import { customNodes } from './db/schema.js';
import { createCustomNode } from './services/customNodeService.js';
import {
  executeCompositeComponentNode,
  MAX_COMPONENT_DEPTH,
  testCompositeCustomNode,
} from './engine/compositeRunner.js';
import { testCompositeCustomNode as executorTestCompositeCustomNode } from './engine/executor.js';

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

function edge(source: string, target: string, sourceHandle?: string): WorkflowEdge {
  return { id: `${source}->${target}:${sourceHandle ?? ''}`, source, target, sourceHandle };
}

/** cin → set_fields(doubled) → if(score > 50) → true: out port "ok" / false: out port "low" */
const scoringGraph: WorkflowGraph = {
  nodes: [
    node('cin', 'component_input'),
    node('double', 'set_fields', {
      keepExisting: true,
      fields: [{ key: 'doubled', valueType: 'number', value: '{{input.score}}0' }],
    }),
    node('check', 'if_condition', {
      combinator: 'AND',
      conditions: [{ left: '{{input.score}}', operator: 'gt', right: '50' }],
    }),
    node('out_ok', 'component_output', { portId: 'ok', outputExpression: '{{input}}' }),
    node('out_low', 'component_output', {
      portId: 'low',
      outputExpression: '{{params.prefix}}-{{input.score}}',
    }),
  ],
  edges: [
    edge('cin', 'double'),
    edge('double', 'check'),
    edge('check', 'out_ok', 'true'),
    edge('check', 'out_low', 'false'),
  ],
};

function runOptions(
  inputValue: unknown,
  overrides: Partial<Parameters<typeof executeCompositeComponentNode>[2]> = {}
): Parameters<typeof executeCompositeComponentNode>[2] {
  return {
    env: 'DEV',
    dryRun: false,
    signal: new AbortController().signal,
    inputValue,
    portInputs: { in: inputValue },
    resolvedParams: { prefix: 'LOW' },
    originalRow: null,
    componentPath: 'Comp',
    visitedComponentIds: new Set(),
    depth: 0,
    ...overrides,
  };
}

describe('Engine Module: compositeRunner', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-composite-'));
  let ctx: DbContext;
  let scoring: CustomNodeDefinition;

  beforeAll(async () => {
    ctx = createDatabase(tempDir);
    scoring = await createCustomNode(ctx, {
      name: 'Scoring',
      kind: 'composite',
      inputPorts: [{ id: 'in', label: 'In', description: '', color: 'indigo' }],
      outputPorts: [
        { id: 'ok', label: 'OK', description: '', color: 'emerald' },
        { id: 'low', label: 'Low', description: '', color: 'rose' },
      ],
      subGraph: scoringGraph,
      sampleInput: [{ score: 80 }],
    });
  });

  afterAll(() => {
    ctx.sqlite.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('is re-exported unchanged from executor.ts', () => {
    expect(executorTestCompositeCustomNode).toBe(testCompositeCustomNode);
    expect(MAX_COMPONENT_DEPTH).toBe(6);
  });

  it('routes through the active output port and prunes the inactive branch', async () => {
    const high = await executeCompositeComponentNode(ctx, scoring, runOptions({ score: 80 }));
    expect(high.ok).toBe(true);
    expect(high.activePorts).toEqual(['ok']);
    expect(high.portOutputs.ok).toEqual({ score: 80, doubled: 800 });
    expect(high.primaryOutput).toEqual({ score: 80, doubled: 800 });
    expect(high.items).toEqual([{ score: 80, doubled: 800 }]);
    expect(high.innerNodeOutputs.check).toEqual({ passed: true, branch: 'true' });
    expect(high.innerNodeOutputs).not.toHaveProperty('out_low');

    const low = await executeCompositeComponentNode(ctx, scoring, runOptions({ score: 10 }));
    expect(low.activePorts).toEqual(['low']);
    expect(low.portOutputs.low).toBe('LOW-10');
  });

  it('passes input straight through an empty sub-graph on the first output port', async () => {
    const empty = { ...scoring, subGraph: { nodes: [], edges: [] } } as CustomNodeDefinition;
    const res = await executeCompositeComponentNode(ctx, empty, runOptions({ a: 1 }));
    expect(res).toMatchObject({
      ok: true,
      activePorts: ['ok'],
      portOutputs: { ok: { a: 1 } },
      items: [{ a: 1 }],
      steps: [],
      error: null,
    });
  });

  it('runs nested composites with port inputs and the outer component path', async () => {
    const outer = await createCustomNode(ctx, {
      name: 'Outer',
      kind: 'composite',
      subGraph: {
        nodes: [
          node('cin', 'component_input'),
          node('inner', 'custom_node', { customNodeId: scoring.id }, { label: 'Inner Scoring' }),
          node('out', 'component_output', {
            portId: 'out',
            outputExpression: '{{input.doubled}}',
          }),
        ],
        edges: [edge('cin', 'inner'), edge('inner', 'out', 'ok')],
      },
    });
    const res = await executeCompositeComponentNode(ctx, outer, runOptions({ score: 70 }));
    expect(res.ok).toBe(true);
    expect(res.activePorts).toEqual(['out']);
    expect(res.portOutputs.out).toBe(700);
    const innerRes = res.innerNodeOutputs.inner as { activePorts: string[]; componentName: string };
    expect(innerRes.componentName).toBe('Scoring');
    expect(innerRes.activePorts).toEqual(['ok']);
  });

  it('rejects circular references and nesting deeper than MAX_COMPONENT_DEPTH', async () => {
    await expect(
      executeCompositeComponentNode(
        ctx,
        scoring,
        runOptions({}, { visitedComponentIds: new Set([scoring.id]) })
      )
    ).rejects.toThrow(/Circular composite component reference/);

    await expect(
      executeCompositeComponentNode(
        ctx,
        scoring,
        runOptions({}, { depth: MAX_COMPONENT_DEPTH + 1 })
      )
    ).rejects.toThrow(/Maximum composite component nesting depth \(6\)/);
  });

  it('reports an aborted run as not ok', async () => {
    const ac = new AbortController();
    ac.abort();
    const res = await executeCompositeComponentNode(
      ctx,
      scoring,
      runOptions({ score: 80 }, { signal: ac.signal })
    );
    expect(res).toMatchObject({
      ok: false,
      aborted: true,
      activePorts: [],
      error: 'Execution stopped by user',
    });
  });

  it('testCompositeCustomNode runs the sample input and saves the test record', async () => {
    const res = await testCompositeCustomNode(ctx, scoring);
    expect(res.activePorts).toEqual(['ok']);
    expect(res.portOutputs.ok).toEqual({ score: 80, doubled: 800 });
    expect(res.logs).toContain('Active Output Port(s): ok');
    expect(res.language).toBe('javascript');

    const row = await ctx.db.select().from(customNodes).where(eq(customNodes.id, scoring.id)).get();
    const saved = JSON.parse(row?.lastTestOutputJson ?? '{}') as {
      logs: string[];
      result: { activePorts: string[] };
    };
    expect(saved.logs).toEqual(res.logs);
    expect(saved.result.activePorts).toEqual(['ok']);
  });
});
