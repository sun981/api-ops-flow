import { describe, expect, it } from 'vitest';
import {
  buildDiffOverlayGraph,
  changedNodeIdsBetween,
  computeWorkflowChangeDiff,
  type WorkflowDraftSnapshot,
  type WorkflowGraph,
} from './index.js';

function excel(id: string, label: string, x: number, y = 100) {
  return {
    id,
    type: 'excel_input' as const,
    position: { x, y },
    data: { label, config: { columns: [], rows: [], sheets: [], hasHeader: true } },
  };
}

function snapshot(graph: WorkflowGraph): WorkflowDraftSnapshot {
  return { name: 'WF', description: '', defaultEnv: 'DEV', graph };
}

const base: WorkflowGraph = {
  nodes: [excel('A', 'Node A', 0), excel('B', 'Node B', 300), excel('C', 'Node C', 600)],
  edges: [
    { id: 'eAB', source: 'A', target: 'B' },
    { id: 'eBC', source: 'B', target: 'C' },
  ],
} as unknown as WorkflowGraph;

const draft: WorkflowGraph = {
  nodes: [excel('A', 'Node A', 0), excel('B', 'Node B (renamed)', 300), excel('D', 'Node D', 900)],
  edges: [
    { id: 'eAB', source: 'A', target: 'B' },
    { id: 'eBD', source: 'B', target: 'D' },
  ],
} as unknown as WorkflowGraph;

describe('diffOverlay', () => {
  it('statuses map from node diffs', () => {
    const overlay = buildDiffOverlayGraph(computeWorkflowChangeDiff(snapshot(base), snapshot(draft)));
    expect(overlay.nodeStatus).toEqual({ A: 'unchanged', B: 'modified', C: 'removed', D: 'added' });
    expect(overlay.graph.nodes.map((n) => n.id).sort()).toEqual(['A', 'B', 'C', 'D']);
  });

  it('removed nodes use base position, others draft position', () => {
    const moved = {
      ...draft,
      nodes: draft.nodes.map((n) => (n.id === 'A' ? { ...n, position: { x: 42, y: 77 } } : n)),
    } as WorkflowGraph;
    const overlay = buildDiffOverlayGraph(computeWorkflowChangeDiff(snapshot(base), snapshot(moved)));
    const byId = Object.fromEntries(overlay.graph.nodes.map((n) => [n.id, n]));
    expect(byId.A.position).toEqual({ x: 42, y: 77 });
    expect(byId.C.position).toEqual({ x: 600, y: 100 });
    expect(byId.D.position).toEqual({ x: 900, y: 100 });
  });

  it('edges carry statuses', () => {
    const overlay = buildDiffOverlayGraph(computeWorkflowChangeDiff(snapshot(base), snapshot(draft)));
    const statusBySourceTarget = Object.fromEntries(
      overlay.graph.edges.map((e) => [`${e.source}->${e.target}`, overlay.edgeStatus[e.id]])
    );
    expect(statusBySourceTarget).toEqual({
      'A->B': 'unchanged',
      'B->C': 'removed',
      'B->D': 'added',
    });
  });

  it('overlay never contains raw secret header values', () => {
    const SECRET = 'Bearer TOP_SECRET_VALUE_987';
    const withSecret = {
      ...base,
      nodes: [
        ...base.nodes,
        {
          id: 'H',
          type: 'http_request',
          position: { x: 0, y: 400 },
          data: {
            label: 'HTTP',
            config: {
              method: 'POST',
              url: 'https://example.invalid',
              headers: [{ key: 'Authorization', value: SECRET, enabled: true }],
            },
          },
        },
      ],
    } as unknown as WorkflowGraph;
    const overlay = buildDiffOverlayGraph(
      computeWorkflowChangeDiff(snapshot(withSecret), snapshot(draft), { extraSecrets: [SECRET] })
    );
    expect(overlay.nodeStatus.H).toBe('removed');
    expect(JSON.stringify(overlay)).not.toContain('TOP_SECRET_VALUE_987');
  });

  it('changedNodeIdsBetween returns only nodes changed since previous revision', () => {
    const rev1 = buildDiffOverlayGraph(computeWorkflowChangeDiff(snapshot(base), snapshot(draft)));
    expect(changedNodeIdsBetween(null, rev1).sort()).toEqual(['B', 'C', 'D']);

    const draft2 = {
      ...draft,
      nodes: draft.nodes.map((n) =>
        n.id === 'D' ? { ...n, data: { ...n.data, label: 'Node D v2' } } : n
      ),
    } as WorkflowGraph;
    const rev2 = buildDiffOverlayGraph(computeWorkflowChangeDiff(snapshot(base), snapshot(draft2)));
    expect(changedNodeIdsBetween(rev1, rev2)).toEqual(['D']);
  });
});
