import type { WorkflowChangeDiff, WorkflowEdge, WorkflowGraph, WorkflowNode } from './types.js';

export type DiffOverlayStatus = 'added' | 'modified' | 'removed' | 'unchanged';
export type DiffOverlayEdgeStatus = 'added' | 'removed' | 'unchanged';

export interface DiffOverlayGraph {
  /** Union graph: draft nodes/edges plus removed base nodes/edges (positions from base). */
  graph: WorkflowGraph;
  nodeStatus: Record<string, DiffOverlayStatus>;
  edgeStatus: Record<string, DiffOverlayEdgeStatus>;
}

/**
 * Builds the "Watch AI" canvas overlay from a system-computed draft diff.
 * Uses the diff's already secret-redacted `baseNode` / `draftNode` snapshots only.
 */
export function buildDiffOverlayGraph(diff: WorkflowChangeDiff): DiffOverlayGraph {
  const nodes: WorkflowNode[] = [];
  const nodeStatus: Record<string, DiffOverlayStatus> = {};
  for (const nd of diff.nodeDiffs) {
    const node = nd.status === 'removed' ? nd.baseNode : nd.draftNode ?? nd.baseNode;
    if (!node) continue;
    nodes.push(node);
    nodeStatus[nd.id] = nd.status;
  }

  const edges: WorkflowEdge[] = [];
  const edgeStatus: Record<string, DiffOverlayEdgeStatus> = {};
  for (const ed of diff.edgeDiffs) {
    edges.push({
      id: ed.id,
      source: ed.source,
      target: ed.target,
      ...(ed.sourceHandle ? { sourceHandle: ed.sourceHandle } : {}),
      ...(ed.targetHandle ? { targetHandle: ed.targetHandle } : {}),
      ...(ed.label ? { label: ed.label } : {}),
    } as WorkflowEdge);
    edgeStatus[ed.id] = ed.status;
  }

  return { graph: { nodes, edges } as WorkflowGraph, nodeStatus, edgeStatus };
}

/**
 * Node ids whose overlay status or content changed between two draft revisions
 * (all non-unchanged nodes when there is no previous overlay). Drives the "pulse" highlight.
 */
export function changedNodeIdsBetween(prev: DiffOverlayGraph | null, next: DiffOverlayGraph): string[] {
  if (!prev) {
    return Object.entries(next.nodeStatus)
      .filter(([, status]) => status !== 'unchanged')
      .map(([id]) => id);
  }
  const prevById = new Map(prev.graph.nodes.map((n) => [n.id, n]));
  const changed: string[] = [];
  for (const node of next.graph.nodes) {
    const before = prevById.get(node.id);
    if (
      !before ||
      prev.nodeStatus[node.id] !== next.nodeStatus[node.id] ||
      JSON.stringify(before.data) !== JSON.stringify(node.data)
    ) {
      changed.push(node.id);
    }
  }
  return changed;
}
