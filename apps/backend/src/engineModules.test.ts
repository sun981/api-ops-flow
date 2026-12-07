import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  ExecutionItemLog,
  ExecutionStreamEvent,
  ExecutionSummary,
  WorkflowEdge,
  WorkflowGraph,
  WorkflowNode,
} from '@api-ops/shared';
import {
  EVENTS_RELEASE_AFTER_FINISH_MS,
  FINISHED_TASK_RETENTION_MS,
  RunRegistry,
  runRegistry as directRunRegistry,
} from './engine/runRegistry.js';
import {
  buildDuplicateLabelHelper,
  extractExecutableGraph,
  getActiveRiskNodeIds,
  getUpstreamAncestors,
  partitionIncomingEdges,
  planCompositeSubGraph,
  planLoopBodyGraph,
  planWorkflowExecutionGraph,
  topologicalOrder,
} from './engine/graphPlanner.js';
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

function makeNode(
  id: string,
  type: WorkflowNode['type'] = 'set_fields',
  label = id,
  extraData: Partial<WorkflowNode['data']> = {}
): WorkflowNode {
  return {
    id,
    type,
    position: { x: 0, y: 0 },
    data: {
      label,
      config: {},
      ...extraData,
    },
  };
}

function makeEdge(
  id: string,
  source: string,
  target: string,
  sourceHandle?: string | null
): WorkflowEdge {
  return {
    id,
    source,
    target,
    ...(sourceHandle !== undefined ? { sourceHandle } : {}),
  };
}

describe('Engine Module: graphPlanner', () => {
  it('computes deterministic topological order across concurrent-ready branches and cycles', () => {
    // Two independent roots (root_b listed before root_a) fanning into a diamond + sink
    const nodes = [
      makeNode('root_b'),
      makeNode('root_a'),
      makeNode('branch_2'),
      makeNode('branch_1'),
      makeNode('join'),
    ];
    const edges = [
      makeEdge('e1', 'root_b', 'branch_2'),
      makeEdge('e2', 'root_b', 'branch_1'),
      makeEdge('e3', 'root_a', 'branch_1'),
      makeEdge('e4', 'branch_2', 'join'),
      makeEdge('e5', 'branch_1', 'join'),
      makeEdge('e_self', 'join', 'join'), // self-loop must be ignored
    ];

    const ordered = topologicalOrder(nodes, edges);
    // Initial queue preserves input nodes order: root_b then root_a.
    // Popping root_b frees branch_2 (in-degree 0); popping root_a frees branch_1; then join.
    expect(ordered.map((n) => n.id)).toEqual([
      'root_b',
      'root_a',
      'branch_2',
      'branch_1',
      'join',
    ]);

    // Cyclic remnants are deterministically appended in input order
    const cycNodes = [makeNode('entry'), makeNode('cyc_b'), makeNode('cyc_a')];
    const cycEdges = [
      makeEdge('c1', 'cyc_b', 'cyc_a'),
      makeEdge('c2', 'cyc_a', 'cyc_b'),
    ];
    expect(topologicalOrder(cycNodes, cycEdges).map((n) => n.id)).toEqual([
      'entry',
      'cyc_b',
      'cyc_a',
    ]);
  });

  it('computes upstream ancestors and excludes sibling/downstream branches', () => {
    const graph: WorkflowGraph = {
      nodes: [
        makeNode('n_src'),
        makeNode('n_mid'),
        makeNode('n_target'),
        makeNode('n_downstream'),
        makeNode('n_sibling'),
      ],
      edges: [
        makeEdge('e1', 'n_src', 'n_mid'),
        makeEdge('e2', 'n_mid', 'n_target'),
        makeEdge('e3', 'n_target', 'n_downstream'),
        makeEdge('e4', 'n_src', 'n_sibling'),
      ],
    };

    const ancestors = getUpstreamAncestors(graph, 'n_target');
    expect(Array.from(ancestors).sort()).toEqual(['n_mid', 'n_src', 'n_target']);
  });

  it('plans top-level, loop-body, and run_to_node subgraphs while stripping sticky notes', () => {
    const graph: WorkflowGraph = {
      nodes: [
        makeNode('note_1', 'sticky_note', 'Note'),
        makeNode('excel_1', 'excel_input', 'Input'),
        makeNode('loop_1', 'loop', 'Loop Rows'),
        makeNode('step_a', 'set_fields', 'Step A'),
        makeNode('step_b', 'http_request', 'Step B'),
        makeNode('step_c', 'http_request', 'Step C'),
        makeNode('export_1', 'export_excel', 'Export'),
      ],
      edges: [
        makeEdge('e_note', 'note_1', 'excel_1'),
        makeEdge('e1', 'excel_1', 'loop_1'),
        makeEdge('e2', 'loop_1', 'step_a', 'item'),
        makeEdge('e3', 'step_a', 'step_b'),
        makeEdge('e4', 'step_b', 'step_c'),
        makeEdge('e5', 'loop_1', 'export_1', 'done'),
      ],
    };

    const exec = extractExecutableGraph(graph);
    expect(exec.nodes.map((n) => n.id)).not.toContain('note_1');
    expect(exec.edges.map((e) => e.id)).not.toContain('e_note');

    const fullPlan = planWorkflowExecutionGraph(graph, { mode: 'full' });
    expect(fullPlan.orderedTopNodes.map((n) => n.id)).toEqual(['excel_1', 'loop_1', 'export_1']);
    expect(Array.from(fullPlan.allLoopBodyNodeIds).sort()).toEqual(['step_a', 'step_b', 'step_c']);

    const fullBody = planLoopBodyGraph(
      fullPlan.execGraph,
      fullPlan.loopScopeMap.get('loop_1'),
      fullPlan.allowedNodeIds
    );
    expect(fullBody.orderedBodyNodes.map((n) => n.id)).toEqual(['step_a', 'step_b', 'step_c']);

    // run_to_node inside loop prunes step_c and export_1 while keeping excel_1 -> loop_1 -> step_a -> step_b
    const debugPlan = planWorkflowExecutionGraph(graph, {
      mode: 'run_to_node',
      targetNodeId: 'step_b',
    });
    expect(debugPlan.orderedTopNodes.map((n) => n.id)).toEqual(['excel_1', 'loop_1']);
    const debugBody = planLoopBodyGraph(
      debugPlan.execGraph,
      debugPlan.loopScopeMap.get('loop_1'),
      debugPlan.allowedNodeIds
    );
    expect(debugBody.orderedBodyNodes.map((n) => n.id)).toEqual(['step_a', 'step_b']);

    // Risk active node filtering excludes sticky notes and disabled nodes
    const graphWithDisabled: WorkflowGraph = {
      nodes: [...graph.nodes, makeNode('muted_http', 'http_request', 'Muted', { disabled: true })],
      edges: [...graph.edges, makeEdge('e6', 'export_1', 'muted_http')],
    };
    const activeRisk = getActiveRiskNodeIds(graphWithDisabled, 'run_to_node', 'step_b');
    expect(activeRisk.has('step_b')).toBe(true);
    expect(activeRisk.has('step_c')).toBe(false);
    expect(activeRisk.has('note_1')).toBe(false);
    expect(activeRisk.has('muted_http')).toBe(false);
  });

  it('scopes duplicate node labels to nearest upstream node and plans composite subgraphs', () => {
    const graph: WorkflowGraph = {
      nodes: [
        makeNode('n1', 'set_fields', 'Transform'),
        makeNode('n2', 'set_fields', 'Transform'),
        makeNode('n3', 'http_request', 'Consumer'),
        makeNode('n_iso', 'http_request', 'Isolated'),
      ],
      edges: [makeEdge('e1', 'n1', 'n2'), makeEdge('e2', 'n2', 'n3')],
    };

    const dup = buildDuplicateLabelHelper(graph.nodes, graph.edges);
    expect(dup.duplicateLabels.has('Transform')).toBe(true);

    const baseDollar = { Transform: { from: 'last' }, n1: { v: 1 }, n2: { v: 2 } };
    const outputs = { n1: { v: 1 }, n2: { v: 2 } };

    // n3's nearest upstream "Transform" is n2
    expect(dup.scopeDollarNode('n3', baseDollar, outputs).Transform).toEqual({ v: 2 });
    // n2's nearest upstream "Transform" is n1
    expect(dup.scopeDollarNode('n2', baseDollar, outputs).Transform).toEqual({ v: 1 });
    // n_iso has no upstream "Transform", so duplicate label is omitted
    expect('Transform' in dup.scopeDollarNode('n_iso', baseDollar, outputs)).toBe(false);

    const subPlan = planCompositeSubGraph(graph);
    expect(subPlan.orderedNodes.map((n) => n.id)).toEqual(['n1', 'n_iso', 'n2', 'n3']);

    const part = partitionIncomingEdges(graph.edges, 'n3', new Set<string>(), new Set(['e2']));
    expect(part.incoming.length).toBe(1);
    expect(part.activeIncoming.length).toBe(0);
  });
});
