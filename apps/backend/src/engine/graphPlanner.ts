import {
  analyzeLoopScopes,
  resolveNodeNumbers,
  type ExecutionMode,
  type LoopScopeInfo,
  type WorkflowGraph,
  type WorkflowNode,
} from '@api-ops/shared';

export interface DuplicateLabelHelper {
  duplicateLabels: Set<string>;
  scopeDollarNode: (
    targetNodeId: string,
    baseDollarNode: Record<string, unknown>,
    outputsByNodeId: Record<string, unknown>
  ) => Record<string, unknown>;
}

export interface CompositeSubGraphPlan {
  subNodes: WorkflowNode[];
  subEdges: WorkflowGraph['edges'];
  dupHelper: DuplicateLabelHelper;
  nodeNumberById: Record<string, number>;
  orderedNodes: WorkflowNode[];
}

export interface WorkflowExecutionPlan {
  executableNodes: WorkflowNode[];
  executableEdges: WorkflowGraph['edges'];
  execGraph: WorkflowGraph;
  nodeById: Map<string, WorkflowNode>;
  dupHelper: DuplicateLabelHelper;
  nodeNumberById: Record<string, number>;
  loopScopes: LoopScopeInfo[];
  loopScopeMap: Map<string, LoopScopeInfo>;
  allLoopBodyNodeIds: Set<string>;
  allowedNodeIds: Set<string>;
  topLevelNodes: WorkflowNode[];
  topLevelEdges: WorkflowGraph['edges'];
  orderedTopNodes: WorkflowNode[];
}

export interface LoopBodyPlan {
  directBodyIds: Set<string>;
  bodyNodes: WorkflowNode[];
  bodyEdges: WorkflowGraph['edges'];
  orderedBodyNodes: WorkflowNode[];
}

/**
 * Strips non-executable nodes (`sticky_note`) and filters edges so both endpoints exist
 * in the executable node set.
 */
export function extractExecutableGraph(graph: WorkflowGraph): WorkflowGraph {
  const nodes = graph.nodes.filter((n) => n.type !== 'sticky_note');
  const nodeIds = new Set(nodes.map((n) => n.id));
  const edges = graph.edges.filter((e) => nodeIds.has(e.source) && nodeIds.has(e.target));
  return { nodes, edges };
}

/**
 * Collects `targetNodeId` and every transitive upstream ancestor reachable via incoming edges.
 */
export function getUpstreamAncestors(graph: WorkflowGraph, targetNodeId: string): Set<string> {
  const included = new Set<string>([targetNodeId]);
  const queue = [targetNodeId];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    for (const edge of graph.edges) {
      if (edge.target === curr && !included.has(edge.source)) {
        included.add(edge.source);
        queue.push(edge.source);
      }
    }
  }
  return included;
}

/**
 * Deterministic Kahn's topological sort over `nodes` and `edges`.
 * Preserves exact input `nodes` order for initially ready (in-degree 0) nodes,
 * `edges` order when enqueuing newly ready downstream nodes, and appends any
 * disconnected/cyclic remnants in input `nodes` order.
 */
export function topologicalOrder(
  nodes: WorkflowNode[],
  edges: WorkflowGraph['edges']
): WorkflowNode[] {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();

  for (const n of nodes) {
    inDegree.set(n.id, 0);
    adj.set(n.id, []);
  }

  for (const e of edges) {
    if (nodeMap.has(e.source) && nodeMap.has(e.target) && e.source !== e.target) {
      adj.get(e.source)!.push(e.target);
      inDegree.set(e.target, (inDegree.get(e.target) ?? 0) + 1);
    }
  }

  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }

  const ordered: WorkflowNode[] = [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    const node = nodeMap.get(id);
    if (node) ordered.push(node);
    for (const next of adj.get(id) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) queue.push(next);
    }
  }

  // Fallback for any disconnected/cyclic remnants
  for (const n of nodes) {
    if (!ordered.some((o) => o.id === n.id)) ordered.push(n);
  }
  return ordered;
}

/**
 * Resolves `{{$("Node Label")}}` ambiguity when multiple nodes share the same label
 * by scoping duplicate labels to the nearest upstream node (BFS distance) for each consumer.
 */
export function buildDuplicateLabelHelper(
  nodes: WorkflowNode[],
  edges: WorkflowGraph['edges']
): DuplicateLabelHelper {
  const labelCounts = new Map<string, number>();
  const labelById = new Map<string, string>();
  for (const n of nodes) {
    labelById.set(n.id, n.data.label);
    labelCounts.set(n.data.label, (labelCounts.get(n.data.label) ?? 0) + 1);
  }
  const duplicateLabels = new Set<string>();
  for (const [lbl, cnt] of labelCounts.entries()) {
    if (cnt > 1) duplicateLabels.add(lbl);
  }
  const upstreamCache = new Map<string, string[]>();
  const getNearestUpstreamIds = (targetId: string): string[] => {
    const cached = upstreamCache.get(targetId);
    if (cached) return cached;
    const ordered: string[] = [];
    const visited = new Set<string>([targetId]);
    const queue: string[] = [targetId];
    while (queue.length > 0) {
      const curr = queue.shift()!;
      for (const e of edges) {
        if (e.target === curr && !visited.has(e.source)) {
          visited.add(e.source);
          ordered.push(e.source);
          queue.push(e.source);
        }
      }
    }
    upstreamCache.set(targetId, ordered);
    return ordered;
  };
  const scopeDollarNode = (
    targetNodeId: string,
    baseDollarNode: Record<string, unknown>,
    outputsByNodeId: Record<string, unknown>
  ): Record<string, unknown> => {
    if (duplicateLabels.size === 0) return baseDollarNode;
    const scoped: Record<string, unknown> = { ...baseDollarNode };
    const nearestUpstream = getNearestUpstreamIds(targetNodeId);
    for (const dupLabel of duplicateLabels) {
      let resolved: unknown = undefined;
      for (const uid of nearestUpstream) {
        if (labelById.get(uid) === dupLabel && uid in outputsByNodeId) {
          resolved = outputsByNodeId[uid];
          break;
        }
      }
      if (resolved !== undefined) {
        scoped[dupLabel] = resolved;
      } else {
        delete scoped[dupLabel];
      }
    }
    return scoped;
  };
  return { duplicateLabels, scopeDollarNode };
}

/**
 * Computes the active node IDs inspected by PROD risk checks (excluding sticky notes and muted nodes,
 * and pruned to upstream ancestors when `mode === 'run_to_node'`).
 */
export function getActiveRiskNodeIds(
  graph: WorkflowGraph,
  mode: ExecutionMode,
  targetNodeId?: string
): Set<string> {
  const activeIds = new Set(
    graph.nodes.filter((n) => n.type !== 'sticky_note' && !n.data.disabled).map((n) => n.id)
  );
  if (mode === 'run_to_node' && targetNodeId) {
    const ancestors = getUpstreamAncestors(graph, targetNodeId);
    return new Set(Array.from(ancestors).filter((id) => activeIds.has(id)));
  }
  return activeIds;
}

/**
 * Partitions incoming edges for `targetNodeId` into all incoming edges and currently active
 * (non-skipped source, non-disabled edge) edges for transitive branch pruning.
 */
export function partitionIncomingEdges(
  edges: WorkflowGraph['edges'],
  targetNodeId: string,
  skippedNodeIds: ReadonlySet<string>,
  disabledEdgeIds: ReadonlySet<string>
): {
  incoming: WorkflowGraph['edges'];
  activeIncoming: WorkflowGraph['edges'];
} {
  const incoming = edges.filter((e) => e.target === targetNodeId);
  const activeIncoming = incoming.filter(
    (e) => !skippedNodeIds.has(e.source) && !disabledEdgeIds.has(e.id)
  );
  return { incoming, activeIncoming };
}

/**
 * Plans topological execution order, node numbering, and duplicate-label scoping for a
 * Composite Component's subgraph.
 */
export function planCompositeSubGraph(subGraph: WorkflowGraph): CompositeSubGraphPlan {
  const { nodes: subNodes, edges: subEdges } = extractExecutableGraph(subGraph);
  const dupHelper = buildDuplicateLabelHelper(subNodes, subEdges);
  const nodeNumberById = resolveNodeNumbers(
    subNodes.map((n) => ({
      id: n.id,
      type: n.type,
      position: n.position,
      nodeNumber: n.data.nodeNumber,
    })),
    subEdges
  );
  const orderedNodes = topologicalOrder(subNodes, subEdges);
  return {
    subNodes,
    subEdges,
    dupHelper,
    nodeNumberById,
    orderedNodes,
  };
}

/**
 * Plans top-level DAG execution order, loop scope hierarchy, and `run_to_node` ancestor filtering
 * for a workflow graph.
 */
export function planWorkflowExecutionGraph(
  graph: WorkflowGraph,
  options: {
    mode?: ExecutionMode;
    targetNodeId?: string | null;
  } = {}
): WorkflowExecutionPlan {
  const execGraph = extractExecutableGraph(graph);
  const executableNodes = execGraph.nodes;
  const executableEdges = execGraph.edges;
  const nodeById = new Map(executableNodes.map((n) => [n.id, n]));
  const dupHelper = buildDuplicateLabelHelper(executableNodes, executableEdges);
  const nodeNumberById = resolveNodeNumbers(
    executableNodes.map((n) => ({
      id: n.id,
      type: n.type,
      position: n.position,
      nodeNumber: n.data.nodeNumber,
    })),
    executableEdges
  );

  // Analyze Loop scope hierarchy (supports both sequential and nested loops L0 -> L1 -> L2...)
  const loopScopes = analyzeLoopScopes(
    executableNodes.map((n) => ({
      id: n.id,
      type: n.type,
      label: n.data.label,
      config: n.data.config,
    })),
    executableEdges
  );
  const loopScopeMap = new Map(loopScopes.map((s) => [s.loopNodeId, s]));
  const allLoopBodyNodeIds = new Set<string>();
  for (const s of loopScopes) {
    for (const id of s.bodyNodeIds) {
      allLoopBodyNodeIds.add(id);
    }
  }

  // If run_to_node, compute allowed node set (works both top-level and inside loops!)
  const allowedNodeIds =
    options.mode === 'run_to_node' && options.targetNodeId
      ? getUpstreamAncestors(execGraph, options.targetNodeId)
      : new Set(executableNodes.map((n) => n.id));

  const topLevelNodes = executableNodes.filter(
    (n) => !allLoopBodyNodeIds.has(n.id) && allowedNodeIds.has(n.id)
  );
  const topLevelEdges = executableEdges.filter(
    (e) =>
      !allLoopBodyNodeIds.has(e.source) &&
      !allLoopBodyNodeIds.has(e.target) &&
      allowedNodeIds.has(e.source) &&
      allowedNodeIds.has(e.target)
  );
  const orderedTopNodes = topologicalOrder(topLevelNodes, topLevelEdges);

  return {
    executableNodes,
    executableEdges,
    execGraph,
    nodeById,
    dupHelper,
    nodeNumberById,
    loopScopes,
    loopScopeMap,
    allLoopBodyNodeIds,
    allowedNodeIds,
    topLevelNodes,
    topLevelEdges,
    orderedTopNodes,
  };
}

/**
 * Plans the direct body nodes, edges, and deterministic topological execution order
 * for a single loop scope, honoring `allowedNodeIds` (e.g. `run_to_node` pruning).
 */
export function planLoopBodyGraph(
  execGraph: WorkflowGraph,
  scope: LoopScopeInfo | undefined,
  allowedNodeIds: ReadonlySet<string>
): LoopBodyPlan {
  const directBodyIds = new Set(scope?.directBodyNodeIds ?? []);
  const bodyNodes = execGraph.nodes.filter(
    (n) => directBodyIds.has(n.id) && allowedNodeIds.has(n.id)
  );
  const bodyEdges = execGraph.edges.filter(
    (e) =>
      directBodyIds.has(e.source) &&
      directBodyIds.has(e.target) &&
      allowedNodeIds.has(e.source) &&
      allowedNodeIds.has(e.target)
  );
  const orderedBodyNodes = topologicalOrder(bodyNodes, bodyEdges);
  return {
    directBodyIds,
    bodyNodes,
    bodyEdges,
    orderedBodyNodes,
  };
}

/**
 * Issue #8 Stage 2: decides whether a depth-0 loop must keep its full `items` list in memory
 * after it finishes. When it returns false the loop keeps only a bounded head and hands
 * downstream an externalized output that `export_excel` hydrates from `execution_item_logs`.
 *
 * Returns true (keep items) when any of these holds:
 * - a top-level node other than `export_excel` is reachable from the loop;
 * - a `code` or `custom_node` runs after the loop (they receive every node output);
 * - any node that runs after the loop (top-level, or in a later loop's body) has config that
 *   mentions the loop's id, label or `#N` number (expressions such as `{{loop_1.items}}`).
 * When unsure it returns true: holding items only costs memory.
 */
export function loopNeedsInMemoryItems(
  plan: Pick<
    WorkflowExecutionPlan,
    'executableNodes' | 'topLevelEdges' | 'loopScopes' | 'nodeNumberById' | 'orderedTopNodes'
  >,
  loopNodeId: string
): boolean {
  const loopNode = plan.executableNodes.find((n) => n.id === loopNodeId);
  const loopOrder = plan.orderedTopNodes.findIndex((n) => n.id === loopNodeId);
  if (!loopNode || loopOrder < 0) return true;

  const scope = plan.loopScopes.find((s) => s.loopNodeId === loopNodeId);
  const ownBody = new Set(scope?.bodyNodeIds ?? []);

  // 1. Top-level nodes reachable from the loop (any handle).
  const reachable = new Set<string>();
  const queue = [loopNodeId];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    for (const e of plan.topLevelEdges) {
      if (e.source !== curr || reachable.has(e.target) || e.target === loopNodeId) continue;
      reachable.add(e.target);
      queue.push(e.target);
    }
  }
  const nodeById = new Map(plan.executableNodes.map((n) => [n.id, n]));
  for (const id of reachable) {
    const type = nodeById.get(id)?.type;
    if (type !== 'export_excel' && type !== 'sticky_note') return true;
  }

  // 2 & 3. Nodes that run after the loop: later top-level nodes and the bodies of later loops.
  const topOrder = new Map(plan.orderedTopNodes.map((n, i) => [n.id, i]));
  const depth0Scopes = plan.loopScopes.filter((s) => s.depth === 0 || !s.parentLoopId);
  const runsAfterLoop = (n: WorkflowNode): boolean => {
    if (n.id === loopNodeId || ownBody.has(n.id)) return false;
    const own = topOrder.get(n.id);
    if (own !== undefined) return own > loopOrder;
    const owner = depth0Scopes.find((s) => s.bodyNodeIds.includes(n.id));
    const ownerOrder = owner ? topOrder.get(owner.loopNodeId) : undefined;
    // Unknown placement: assume it may run later.
    return ownerOrder === undefined || ownerOrder > loopOrder;
  };

  const label = loopNode.data.label?.trim() ?? '';
  const nodeNumber = plan.nodeNumberById[loopNodeId];
  // Config is searched as JSON text, so also match the JSON-escaped form of the label and id
  // (a label with `"` or `\` appears escaped there).
  const rawTokens = [loopNodeId, ...(label ? [label] : []), ...(nodeNumber ? [`#${nodeNumber}`] : [])];
  const tokens = Array.from(
    new Set(rawTokens.flatMap((t) => [t, JSON.stringify(t).slice(1, -1)]))
  );

  for (const n of plan.executableNodes) {
    if (!runsAfterLoop(n)) continue;
    if (n.type === 'code' || n.type === 'custom_node') return true;
    let configText: string;
    try {
      // Excel rows are data, not expressions: skip them so cell text cannot cause a false match.
      configText = JSON.stringify(n.data.config ?? {}, (key, val) =>
        n.type === 'excel_input' && key === 'rows' ? undefined : val
      );
    } catch {
      return true;
    }
    if (tokens.some((t) => configText.includes(t))) return true;
  }
  return false;
}
