export interface LoopGraphNodeLike {
  id: string;
  type: string;
  label?: string;
  config?: Record<string, unknown>;
}

export interface LoopGraphEdgeLike {
  source: string;
  target: string;
  sourceHandle?: string | null;
}

export interface LoopScopeInfo {
  loopNodeId: string;
  loopLabel: string;
  concurrency: number;
  /** Nesting level: 0 = top-level loop, 1 = loop nested inside L0, etc. */
  depth: number;
  /** Parent loop ID if this loop sits inside another loop's body, else null */
  parentLoopId: string | null;
  /** Direct child loop IDs nested inside this loop */
  childLoopIds: string[];
  /** Deterministic color palette index (guaranteed distinct from parent loop) */
  colorIndex: number;
  /** All descendant nodes inside this loop's visual boundary (including nested child loops & their bodies) */
  bodyNodeIds: string[];
  /** Only nodes executed directly by this loop (excluding nodes owned by nested child loops' bodies) */
  directBodyNodeIds: string[];
  /** Direct entry node(s) connected to Loop's `item` output */
  startNodeIds: string[];
  /** Terminal node(s) where each iteration finishes before looping back */
  endNodeIds: string[];
  /** Downstream node(s) reachable from this Loop's `done` handle */
  doneNodeIds: string[];
}

/**
 * Computes all node IDs reachable from a Loop's `done` handle,
 * stopping if an edge loops back to the Loop itself.
 */
export function findLoopDoneNodeIds(
  edges: readonly LoopGraphEdgeLike[],
  loopNodeId: string
): Set<string> {
  const doneNodes = new Set<string>();
  const queue: string[] = [];
  for (const edge of edges) {
    if (edge.source === loopNodeId && edge.sourceHandle === 'done') {
      if (edge.target !== loopNodeId && !doneNodes.has(edge.target)) {
        doneNodes.add(edge.target);
        queue.push(edge.target);
      }
    }
  }
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const edge of edges) {
      if (edge.source === cur && edge.target !== loopNodeId && !doneNodes.has(edge.target)) {
        doneNodes.add(edge.target);
        queue.push(edge.target);
      }
    }
  }
  return doneNodes;
}

/**
 * Computes the exact set of node IDs executed inside a Loop's `item` body,
 * excluding any node reachable from the Loop's `done` branch.
 * For nested loops, this includes child Loop nodes, their bodies, and their
 * inner `done` chains that remain inside the outer loop.
 */
export function findLoopBodyNodeIds(
  edges: readonly LoopGraphEdgeLike[],
  loopNodeId: string
): Set<string> {
  const doneNodes = findLoopDoneNodeIds(edges, loopNodeId);

  const bodyNodes = new Set<string>();
  const queue: string[] = [];
  for (const edge of edges) {
    if (edge.source === loopNodeId && edge.sourceHandle !== 'done') {
      if (edge.target !== loopNodeId && !doneNodes.has(edge.target) && !bodyNodes.has(edge.target)) {
        bodyNodes.add(edge.target);
        queue.push(edge.target);
      }
    }
  }

  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const edge of edges) {
      if (
        edge.source === cur &&
        edge.target !== loopNodeId &&
        !doneNodes.has(edge.target) &&
        !bodyNodes.has(edge.target)
      ) {
        bodyNodes.add(edge.target);
        queue.push(edge.target);
      }
    }
  }

  return bodyNodes;
}

/**
 * Analyzes every Loop node in the graph, resolving nesting hierarchy (L0 -> L1 -> L2...),
 * direct body ownership (excluding nested child loop bodies), start/end nodes, done branches,
 * and distinct color palette indices so sibling and nested loops never collide visually.
 */
export function analyzeLoopScopes(
  nodes: readonly LoopGraphNodeLike[],
  edges: readonly LoopGraphEdgeLike[]
): LoopScopeInfo[] {
  const loopNodes = nodes.filter((n) => n.type === 'loop');
  if (loopNodes.length === 0) return [];

  // Precompute raw body sets and done sets for every loop
  const bodyMap = new Map<string, Set<string>>();
  const doneMap = new Map<string, Set<string>>();
  for (const ln of loopNodes) {
    bodyMap.set(ln.id, findLoopBodyNodeIds(edges, ln.id));
    doneMap.set(ln.id, findLoopDoneNodeIds(edges, ln.id));
  }

  // Determine immediate parent loop (smallest enclosing bodySet containing this loop node)
  const parentMap = new Map<string, string | null>();
  const childrenMap = new Map<string, string[]>();
  for (const ln of loopNodes) childrenMap.set(ln.id, []);

  for (const ln of loopNodes) {
    let bestParent: string | null = null;
    let bestSize = Infinity;
    for (const candidate of loopNodes) {
      if (candidate.id === ln.id) continue;
      const cBody = bodyMap.get(candidate.id)!;
      if (cBody.has(ln.id) && cBody.size < bestSize) {
        bestParent = candidate.id;
        bestSize = cBody.size;
      }
    }
    parentMap.set(ln.id, bestParent);
    if (bestParent) {
      childrenMap.get(bestParent)!.push(ln.id);
    }
  }

  // Compute depth (guard against accidental mutual cycles)
  const depthMap = new Map<string, number>();
  const getDepth = (id: string, seen = new Set<string>()): number => {
    if (depthMap.has(id)) return depthMap.get(id)!;
    const p = parentMap.get(id) ?? null;
    if (!p || seen.has(p)) {
      depthMap.set(id, 0);
      return 0;
    }
    seen.add(id);
    const d = getDepth(p, seen) + 1;
    depthMap.set(id, d);
    return d;
  };
  for (const ln of loopNodes) getDepth(ln.id);

  // Assign distinct color indices (top-level loops rotate 0,1,2,3; nested children always offset from parent)
  const PALETTE_COUNT = 4;
  const colorMap = new Map<string, number>();
  const orderedByDepth = [...loopNodes].sort(
    (a, b) => (depthMap.get(a.id) ?? 0) - (depthMap.get(b.id) ?? 0)
  );
  let topSeq = 0;
  for (const ln of orderedByDepth) {
    const parentId = parentMap.get(ln.id) ?? null;
    if (!parentId) {
      colorMap.set(ln.id, topSeq % PALETTE_COUNT);
      topSeq += 1;
    } else {
      const parentColor = colorMap.get(parentId) ?? 0;
      const siblings = childrenMap.get(parentId) ?? [];
      const siblingOffset = Math.max(0, siblings.indexOf(ln.id));
      colorMap.set(ln.id, (parentColor + 1 + siblingOffset) % PALETTE_COUNT);
    }
  }

  const scopes: LoopScopeInfo[] = [];
  for (const node of loopNodes) {
    const bodySet = bodyMap.get(node.id)!;
    const parentId = parentMap.get(node.id) ?? null;
    const childIds = childrenMap.get(node.id) ?? [];

    // Restrict `done` set for nested loops so it stays strictly inside its parent loop's body
    const rawDone = doneMap.get(node.id)!;
    const parentBody = parentId ? bodyMap.get(parentId) : null;
    const scopedDoneIds = parentBody
      ? Array.from(rawDone).filter((id) => parentBody.has(id))
      : Array.from(rawDone);

    // Direct body nodes exclude any node inside a direct child loop's body
    const childBodyUnion = new Set<string>();
    for (const cid of childIds) {
      for (const nid of bodyMap.get(cid) ?? []) {
        childBodyUnion.add(nid);
      }
    }
    const directBodyNodeIds = Array.from(bodySet).filter((id) => !childBodyUnion.has(id));
    const directBodySet = new Set(directBodyNodeIds);

    // Direct entry nodes from this Loop's `item` output
    const startNodeIds: string[] = [];
    for (const edge of edges) {
      if (
        edge.source === node.id &&
        edge.sourceHandle !== 'done' &&
        directBodySet.has(edge.target) &&
        !startNodeIds.includes(edge.target)
      ) {
        startNodeIds.push(edge.target);
      }
    }

    // Terminal nodes inside direct body (no outgoing edge to another direct body node)
    const endNodeIds = directBodyNodeIds.filter(
      (id) => !edges.some((e) => e.source === id && directBodySet.has(e.target) && e.target !== id)
    );
    if (endNodeIds.length === 0 && directBodyNodeIds.length > 0) {
      endNodeIds.push(directBodyNodeIds[directBodyNodeIds.length - 1]);
    }

    const concurrency = Number(node.config?.concurrency ?? 1);
    scopes.push({
      loopNodeId: node.id,
      loopLabel: node.label?.trim() || 'Loop',
      concurrency: Number.isFinite(concurrency) && concurrency > 0 ? concurrency : 1,
      depth: depthMap.get(node.id) ?? 0,
      parentLoopId: parentId,
      childLoopIds: childIds,
      colorIndex: colorMap.get(node.id) ?? 0,
      bodyNodeIds: Array.from(bodySet),
      directBodyNodeIds,
      startNodeIds,
      endNodeIds,
      doneNodeIds: scopedDoneIds,
    });
  }

  return scopes;
}
