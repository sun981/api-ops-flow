import { describe, expect, it } from 'vitest';
import {
  applyWorkflowGraphPatch,
  autoLayoutWorkflowGraph,
  generateUniqueEdgeId,
  normalizeFlexibleWorkflowGraph,
  type WorkflowGraph,
  type WorkflowNode,
} from './index.js';

function boxesOverlap(a: WorkflowNode, b: WorkflowNode): boolean {
  const aw = a.type === 'field_mapper' || a.type === 'sql_query' ? 280 : 264;
  const ah = 128;
  const bw = b.type === 'field_mapper' || b.type === 'sql_query' ? 280 : 264;
  const bh = 128;
  return (
    a.position.x < b.position.x + bw &&
    a.position.x + aw > b.position.x &&
    a.position.y < b.position.y + bh &&
    a.position.y + ah > b.position.y
  );
}

function assertNoOverlaps(nodes: WorkflowNode[]) {
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      expect(
        boxesOverlap(nodes[i], nodes[j]),
        `Nodes "${nodes[i].id}" (${JSON.stringify(nodes[i].position)}) and "${nodes[j].id}" (${JSON.stringify(nodes[j].position)}) overlap`
      ).toBe(false);
    }
  }
}

describe('Shared Graph Auto-Layout, Normalization & Patch Helpers', () => {
  it('generateUniqueEdgeId creates deterministic unique IDs and resolves collisions', () => {
    const used = new Set<string>();
    const e1 = generateUniqueEdgeId({ source: 'loop_1', sourceHandle: 'item', target: 'http_1' }, used);
    const e2 = generateUniqueEdgeId({ source: 'loop_1', sourceHandle: 'item', target: 'http_1' }, used);
    const e3 = generateUniqueEdgeId({ source: 'loop_1', sourceHandle: 'done', target: 'code_end' }, used);
    expect(e1).toBe('e_loop_1_item_http_1');
    expect(e2).toBe('e_loop_1_item_http_1_2');
    expect(e3).toBe('e_loop_1_done_code_end');
  });

  it('normalizeFlexibleWorkflowGraph lays out nodes with omitted positions & generates edge IDs without overlaps (including loop scopes)', () => {
    const graph = normalizeFlexibleWorkflowGraph({
      nodes: [
        { id: 'ex_1', type: 'excel_input', data: { label: 'Input', config: { columns: ['id'], rows: [] } } },
        { id: 'code_clean', type: 'code', data: { label: 'Clean', config: { language: 'javascript', inputs: [], code: 'return [];' } } },
        { id: 'loop_1', type: 'loop', data: { label: 'Loop Rows', config: {} } },
        { id: 'if_1', type: 'if_condition', data: { label: 'Exists?', config: {} } },
        { id: 'http_create', type: 'http_request', data: { label: 'POST User', config: { method: 'POST', path: '/users' } } },
        { id: 'http_update', type: 'http_request', data: { label: 'PUT User', config: { method: 'PUT', path: '/users/1' } } },
        { id: 'merge_1', type: 'merge', data: { label: 'Collect', config: { mode: 'collect' } } },
        { id: 'code_summary', type: 'code', data: { label: 'Summary', config: { language: 'javascript', inputs: [], code: 'return {};' } } },
      ],
      edges: [
        { source: 'ex_1', target: 'code_clean' },
        { source: 'code_clean', target: 'loop_1' },
        { source: 'loop_1', sourceHandle: 'item', target: 'if_1' },
        { source: 'if_1', sourceHandle: 'true', target: 'http_update' },
        { source: 'if_1', sourceHandle: 'false', target: 'http_create' },
        { source: 'http_update', target: 'merge_1' },
        { source: 'http_create', target: 'merge_1' },
        { source: 'loop_1', sourceHandle: 'done', target: 'code_summary' },
      ],
    });

    expect(graph.edges.every((e) => e.id && e.id.startsWith('e_'))).toBe(true);
    expect(new Set(graph.edges.map((e) => e.id)).size).toBe(graph.edges.length);
    assertNoOverlaps(graph.nodes);

    // Left-to-right flow sanity: ex_1 < code_clean < loop_1 < if_1 < http_create/http_update < merge_1
    const pos = new Map(graph.nodes.map((n) => [n.id, n.position]));
    expect(pos.get('ex_1')!.x).toBeLessThan(pos.get('code_clean')!.x);
    expect(pos.get('code_clean')!.x).toBeLessThan(pos.get('loop_1')!.x);
    expect(pos.get('loop_1')!.x).toBeLessThan(pos.get('if_1')!.x);
    expect(pos.get('if_1')!.x).toBeLessThan(pos.get('http_create')!.x);
    expect(pos.get('http_update')!.y).not.toBe(pos.get('http_create')!.y);
  });

  it('normalizeFlexibleWorkflowGraph preserves explicit positions & edge IDs when all provided (backward compat)', () => {
    const graph = normalizeFlexibleWorkflowGraph({
      nodes: [
        { id: 'a', type: 'manual_form', position: { x: 123, y: 456 }, data: { label: 'A', config: {} } },
        { id: 'b', type: 'wait', position: { x: 789, y: 321 }, data: { label: 'B', config: { delayMs: 10 } } },
      ],
      edges: [{ id: 'custom_edge_id', source: 'a', target: 'b' }],
    });
    expect(graph.nodes[0].position).toEqual({ x: 123, y: 456 });
    expect(graph.nodes[1].position).toEqual({ x: 789, y: 321 });
    expect(graph.edges[0].id).toBe('custom_edge_id');

    // autoLayout: true overrides explicit positions
    const relaid = autoLayoutWorkflowGraph(graph);
    expect(relaid.nodes[0].position.x).toBeLessThan(relaid.nodes[1].position.x);
    assertNoOverlaps(relaid.nodes);
  });

  it('applyWorkflowGraphPatch upserts/removes nodes & edges, cleans dangling edges, preserves existing positions, and places new nodes collision-free', () => {
    const base: WorkflowGraph = {
      nodes: [
        { id: 'n1', type: 'excel_input', position: { x: 60, y: 90 }, data: { label: 'Rows', config: { columns: ['a'], rows: [{ a: 1 }] } } },
        { id: 'n2', type: 'http_request', position: { x: 420, y: 90 }, data: { label: 'Call API', config: { connectionId: 'conn_1', method: 'POST', path: '/old' } } },
        { id: 'n3', type: 'wait', position: { x: 780, y: 90 }, data: { label: 'Old Wait', config: { delayMs: 500 } } },
      ],
      edges: [
        { id: 'e_1_2', source: 'n1', target: 'n2' },
        { id: 'e_2_3', source: 'n2', target: 'n3' },
      ],
    };

    const res = applyWorkflowGraphPatch(base, {
      removeNodeIds: ['n3'],
      upsertNodes: [
        // Surgical update on n2: only change path, keep connectionId/method/label/position
        { id: 'n2', data: { config: { path: '/new' } } },
        // Add new node n4 without position
        { id: 'n4', type: 'code', data: { label: 'Summarize', config: { language: 'javascript', inputs: [], code: 'return {};' } } },
      ],
      upsertEdges: [{ source: 'n2', target: 'n4' }],
    });

    expect(res.removedNodeIds).toEqual(['n3']);
    expect(res.removedDanglingEdgeIds).toEqual(['e_2_3']);
    expect(res.updatedNodeIds).toEqual(['n2']);
    expect(res.addedNodeIds).toEqual(['n4']);
    expect(res.addedEdgeIds).toEqual(['e_n2_n4']);

    const n1 = res.graph.nodes.find((n) => n.id === 'n1')!;
    const n2 = res.graph.nodes.find((n) => n.id === 'n2')!;
    const n4 = res.graph.nodes.find((n) => n.id === 'n4')!;

    expect(n1.position).toEqual({ x: 60, y: 90 });
    expect(n2.position).toEqual({ x: 420, y: 90 });
    expect(n2.data.label).toBe('Call API');
    expect(n2.data.config).toEqual({ connectionId: 'conn_1', method: 'POST', path: '/new' });
    expect(n4.position.x).toBeGreaterThan(n2.position.x);
    assertNoOverlaps(res.graph.nodes);
  });
});
