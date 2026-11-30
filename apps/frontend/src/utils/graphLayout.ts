import type { Edge, Node } from '@xyflow/react';
import { analyzeLoopScopes, type LoopScopeInfo, type StickyNoteConfig } from '@api-ops/shared';
import type { CanvasNodeData } from '../components/WorkflowNodeCard';

const DEFAULT_NODE_W = 264;
const DEFAULT_NODE_H = 128;
const COL_GAP_X = 90;
const NODE_GAP_Y = 44;
const LOOP_ENTRY_EXTRA_X = 54;
const NESTED_LOOP_EXTRA_X = 48;
const INLINE_DONE_MAX_NODES = 4;
const INLINE_DONE_MAX_COLS = 2;

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function snap(v: number): number {
  return Math.round(v / 10) * 10;
}

function getNodeSize(n: Node<CanvasNodeData> | undefined): { w: number; h: number } {
  if (!n) return { w: DEFAULT_NODE_W, h: DEFAULT_NODE_H };
  if (n.data.nodeType === 'sticky_note') {
    const cfg = (n.data.config ?? {}) as Partial<StickyNoteConfig>;
    const isSec = cfg.variant === 'section';
    const w =
      n.measured?.width ??
      Math.max(180, Math.min(2400, Number(cfg.width ?? (isSec ? 520 : 280))));
    const h = cfg.collapsed
      ? (n.measured?.height ?? 44)
      : (n.measured?.height ??
        Math.max(90, Math.min(1800, Number(cfg.height ?? (isSec ? 340 : 160)))));
    return { w, h };
  }
  const fallbackW =
    n.data.nodeType === 'field_mapper' || n.data.nodeType === 'sql_query' ? 280 : DEFAULT_NODE_W;
  const w = n.measured?.width ?? fallbackW;
  const h = n.measured?.height ?? DEFAULT_NODE_H;
  return { w, h };
}

function rectsOverlap(a: Rect, b: Rect, pad = 18): boolean {
  return (
    a.x < b.x + b.w + pad &&
    a.x + a.w + pad > b.x &&
    a.y < b.y + b.h + pad &&
    a.y + a.h + pad > b.y
  );
}

/**
 * Returns the top-to-bottom target handle index on a multi-input node (e.g. Field Mapper or Composite)
 * so fan-in source nodes automatically sort in matching order with zero crossing wires.
 */
function getTargetPortIndex(
  edge: Edge,
  targetNode: Node<CanvasNodeData> | undefined
): number | null {
  if (!targetNode) return null;
  const tType = targetNode.data.nodeType;
  if (tType === 'field_mapper' || tType === 'sql_query') {
    const ports = Array.isArray((targetNode.data.config as { inputPorts?: unknown })?.inputPorts)
      ? ((targetNode.data.config as { inputPorts: Array<{ id: string }> }).inputPorts)
      : [];
    if (ports.length === 0) return null;
    if (!edge.targetHandle || edge.targetHandle === 'in' || edge.targetHandle === ports[0]?.id) {
      return 0;
    }
    const idx = ports.findIndex((p) => p.id === edge.targetHandle);
    return idx >= 0 ? idx : ports.length;
  }
  return null;
}

/**
 * Returns vertical center offset bias based on the source handle's top-to-bottom order
 * on branching nodes (`if_condition`, `switch`, `loop`, `component_input`).
 */
function getSourceHandleBias(
  edge: Edge,
  sourceNode: Node<CanvasNodeData> | undefined,
  hasInlineDoneForLoop: boolean
): number {
  const handle = edge.sourceHandle;
  const sType = sourceNode?.data.nodeType;
  if (sType === 'if_condition') {
    if (handle === 'true') return -84;
    if (handle === 'false') return 84;
  }
  if (sType === 'loop') {
    if (handle === 'item' && hasInlineDoneForLoop) return -52;
    return 0;
  }
  if (sType === 'switch') {
    const cases = Array.isArray((sourceNode?.data.config as { cases?: unknown })?.cases)
      ? ((sourceNode?.data.config as { cases: Array<{ id: string }> }).cases)
      : [];
    const total = cases.length + 1; // cases + default
    const idx = handle === 'default' ? cases.length : cases.findIndex((c) => c.id === handle);
    if (idx >= 0 && total > 1) {
      const centerIdx = (total - 1) / 2;
      return (idx - centerIdx) * 140;
    }
  }
  if (sType === 'component_input') {
    const ports = Array.isArray((sourceNode?.data.config as { ports?: unknown })?.ports)
      ? ((sourceNode?.data.config as { ports: Array<{ id: string }> }).ports)
      : [];
    const idx = ports.findIndex((p) => p.id === handle);
    if (idx >= 0 && ports.length > 1) {
      const centerIdx = (ports.length - 1) / 2;
      return (idx - centerIdx) * 140;
    }
  }
  return 0;
}

/**
 * Waterfall + Nested-Loop-Aware Layered DAG Auto-Layout:
 * 1. Compact terminal Loop `done` branches (e.g., Export / Code -> Export with <= 4 nodes and
 *    no chained Loop) stay cleanly inline to the RIGHT of the Loop, directly below its Loop
 *    Boundary box — zero backward crossing wires!
 * 2. Full multi-stage Loop `done` chains (containing another Loop or > 4 nodes / > 3 columns)
 *    start a clean left-aligned Waterfall Tier strictly below the previous tier.
 * 3. Aligns connected nodes center-to-center (respecting real measured node heights/widths),
 *    sorts multi-input fan-in sources by target port order to prevent crossed wires, and uses
 *    compact adaptive vertical spacing.
 * 4. Preserves Sticky Note placement near its anchor node (or floats it neatly into a top
 *    documentation band if colliding) — never banishes Sticky Notes to the bottom as orphans.
 */
export function autoLayoutNodes(
  nodes: Node<CanvasNodeData>[],
  edges: Edge[]
): Node<CanvasNodeData>[] {
  if (nodes.length === 0) return nodes;

  const stickyNodes = nodes.filter((n) => n.data.nodeType === 'sticky_note');
  const flowNodes = nodes.filter((n) => n.data.nodeType !== 'sticky_note');

  if (flowNodes.length === 0) return nodes;

  const flowNodeMap = new Map(flowNodes.map((n) => [n.id, n]));
  const scopes = analyzeLoopScopes(
    flowNodes.map((n) => ({
      id: n.id,
      type: n.data.nodeType,
      label: n.data.label,
      config: n.data.config,
    })),
    edges.map((e) => ({
      source: e.source,
      target: e.target,
      sourceHandle: e.sourceHandle ?? null,
    }))
  );
  const scopeMap = new Map<string, LoopScopeInfo>(scopes.map((s) => [s.loopNodeId, s]));
  const allLoopIds = new Set(scopes.map((s) => s.loopNodeId));

  const validEdges = edges.filter(
    (e) => flowNodeMap.has(e.source) && flowNodeMap.has(e.target) && e.source !== e.target
  );

  // Adjacency lists (workflow nodes only — Sticky Notes never participate in flow edges)
  const outEdges = new Map<string, Edge[]>();
  const inEdges = new Map<string, Edge[]>();
  for (const n of flowNodes) {
    outEdges.set(n.id, []);
    inEdges.set(n.id, []);
  }
  for (const e of validEdges) {
    outEdges.get(e.source)!.push(e);
    inEdges.get(e.target)!.push(e);
  }

  // Isolate truly disconnected non-sticky orphan nodes
  const isolatedIds = new Set(
    flowNodes
      .filter((n) => (inEdges.get(n.id)?.length ?? 0) === 0 && (outEdges.get(n.id)?.length ?? 0) === 0)
      .map((n) => n.id)
  );
  const hasConnected = flowNodes.length > isolatedIds.size;
  const connectedNodes = flowNodes.filter((n) => !(hasConnected && isolatedIds.has(n.id)));

  // Decide which top-level Loops keep a compact `done` branch inline (right below the Loop box)
  // vs starting a new horizontal Waterfall Tier below.
  const isCompactDoneBranch = (s: LoopScopeInfo): boolean => {
    if (s.doneNodeIds.length === 0) return false;
    if (s.doneNodeIds.length > INLINE_DONE_MAX_NODES) return false;
    if (s.doneNodeIds.some((id) => allLoopIds.has(id))) return false;

    // Measure longest path depth inside the `done` subgraph
    const doneSet = new Set(s.doneNodeIds);
    const depth = new Map<string, number>();
    const visit = (id: string, stack = new Set<string>()): number => {
      if (depth.has(id)) return depth.get(id)!;
      if (stack.has(id)) return 0;
      stack.add(id);
      let maxChild = 0;
      for (const e of outEdges.get(id) ?? []) {
        if (doneSet.has(e.target)) {
          maxChild = Math.max(maxChild, 1 + visit(e.target, stack));
        }
      }
      stack.delete(id);
      depth.set(id, maxChild);
      return maxChild;
    };
    let span = 0;
    for (const id of s.doneNodeIds) {
      span = Math.max(span, visit(id));
    }
    return span <= INLINE_DONE_MAX_COLS;
  };

  const topLoops = scopes.filter((s) => s.parentLoopId === null);
  const inlineTopLoopIds = new Set(
    topLoops.filter((s) => isCompactDoneBranch(s)).map((s) => s.loopNodeId)
  );

  // Step 1: Assign Waterfall Tier (0, 1, 2...) ONLY for multi-stage top-level Loop `done` exits
  const tier = new Map<string, number>();
  for (const n of connectedNodes) tier.set(n.id, 0);

  let changed = true;
  let guard = 0;
  while (changed && guard < 12) {
    changed = false;
    guard++;
    for (const s of topLoops) {
      if (inlineTopLoopIds.has(s.loopNodeId)) continue;
      const loopTier = tier.get(s.loopNodeId) ?? 0;
      for (const dId of s.doneNodeIds) {
        if ((tier.get(dId) ?? 0) < loopTier + 1) {
          tier.set(dId, loopTier + 1);
          changed = true;
        }
      }
    }
    // Keep every node inside a Loop's body on the exact same tier as its Loop node
    for (const s of scopes) {
      const lt = tier.get(s.loopNodeId) ?? 0;
      for (const bId of s.bodyNodeIds) {
        if ((tier.get(bId) ?? 0) !== lt) {
          tier.set(bId, lt);
          changed = true;
        }
      }
    }
    // Keep inline `done` nodes on the exact same tier as their Loop node
    for (const s of topLoops) {
      if (!inlineTopLoopIds.has(s.loopNodeId)) continue;
      const lt = tier.get(s.loopNodeId) ?? 0;
      for (const dId of s.doneNodeIds) {
        if ((tier.get(dId) ?? 0) !== lt) {
          tier.set(dId, lt);
          changed = true;
        }
      }
    }
  }

  // Helper to compute max descendant nesting depth under a scope
  const getMaxDescDepth = (id: string, seen = new Set<string>()): number => {
    const sc = scopeMap.get(id);
    if (!sc || seen.has(id)) return 0;
    seen.add(id);
    let m = sc.depth;
    for (const cid of sc.childLoopIds) m = Math.max(m, getMaxDescDepth(cid, seen));
    return m;
  };

  // Helper to compute exact visual bounding box of a Loop Boundary (matching LoopBoundaryLayer.tsx)
  const computeLoopBoundaryRect = (
    s: LoopScopeInfo,
    pX: Map<string, number>,
    pY: Map<string, number>
  ): Rect | null => {
    const loopNode = flowNodeMap.get(s.loopNodeId);
    const lx = pX.get(s.loopNodeId);
    const ly = pY.get(s.loopNodeId);
    if (!loopNode || lx === undefined || ly === undefined) return null;

    const placedBodies = s.bodyNodeIds.filter((id) => pX.has(id) && pY.has(id));
    if (placedBodies.length === 0) {
      const lw = getNodeSize(loopNode).w;
      return { x: lx + lw + 46, y: ly - 16, w: 280, h: 150 };
    }

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const bId of placedBodies) {
      const bx = pX.get(bId)!;
      const by = pY.get(bId)!;
      const { w: bw, h: bh } = getNodeSize(flowNodeMap.get(bId));
      minX = Math.min(minX, bx);
      minY = Math.min(minY, by);
      maxX = Math.max(maxX, bx + bw);
      maxY = Math.max(maxY, by + bh);
    }

    const depthSpan = Math.max(0, getMaxDescDepth(s.loopNodeId) - s.depth);
    const padX = 32 + depthSpan * 38;
    const padTop = 54 + depthSpan * 54;
    const padBottom = 44 + depthSpan * 44;

    return {
      x: minX - padX,
      y: minY - padTop,
      w: Math.max(330, maxX - minX + padX * 2),
      h: Math.max(210, maxY - minY + padTop + padBottom),
    };
  };

  // Group connected nodes by tier
  const maxTier = Math.max(0, ...Array.from(tier.values()));
  const posX = new Map<string, number>();
  const posY = new Map<string, number>();

  let currentTierTopY = 90;

  for (let t = 0; t <= maxTier; t++) {
    const tierNodes = connectedNodes.filter((n) => (tier.get(n.id) ?? 0) === t);
    if (tierNodes.length === 0) continue;
    const tierSet = new Set(tierNodes.map((n) => n.id));
    const tierEdges = validEdges.filter((e) => tierSet.has(e.source) && tierSet.has(e.target));

    // Topological order inside this tier
    const inDeg = new Map<string, number>();
    const tOut = new Map<string, Edge[]>();
    const tIn = new Map<string, Edge[]>();
    for (const n of tierNodes) {
      inDeg.set(n.id, 0);
      tOut.set(n.id, []);
      tIn.set(n.id, []);
    }
    for (const e of tierEdges) {
      tOut.get(e.source)!.push(e);
      tIn.get(e.target)!.push(e);
      inDeg.set(e.target, (inDeg.get(e.target) ?? 0) + 1);
    }

    const q: string[] = [];
    for (const n of tierNodes) {
      if ((inDeg.get(n.id) ?? 0) === 0) q.push(n.id);
    }
    const topo: string[] = [];
    const vis = new Set<string>();
    while (q.length > 0) {
      const id = q.shift()!;
      if (vis.has(id)) continue;
      vis.add(id);
      topo.push(id);
      for (const e of tOut.get(id) ?? []) {
        const next = (inDeg.get(e.target) ?? 1) - 1;
        inDeg.set(e.target, next);
        if (next <= 0 && !vis.has(e.target)) q.push(e.target);
      }
    }
    for (const n of tierNodes) {
      if (!vis.has(n.id)) topo.push(n.id);
    }

    // Longest-path local column inside this tier
    const col = new Map<string, number>();
    for (const id of topo) col.set(id, 0);
    for (const id of topo) {
      const c = col.get(id) ?? 0;
      for (const e of tOut.get(id) ?? []) {
        const nextCol = c + 1;
        if (nextCol > (col.get(e.target) ?? 0)) col.set(e.target, nextCol);
      }
    }

    // Identify BOTH nested-loop inner `done` nodes AND compact top-level inline `done` nodes
    // Sorted deepest first so inner loops place their `done` nodes before outer loop bounds are measured!
    const loopsWithInlineDone = scopes
      .filter(
        (s) =>
          tierSet.has(s.loopNodeId) &&
          s.doneNodeIds.some((dId) => tierSet.has(dId)) &&
          (s.parentLoopId !== null || inlineTopLoopIds.has(s.loopNodeId))
      )
      .sort((a, b) => b.depth - a.depth);

    const inlineDoneOwner = new Map<string, LoopScopeInfo>();
    const hasInlineDoneLoopIds = new Set<string>();
    for (const ls of loopsWithInlineDone) {
      let claimedAny = false;
      for (const dId of ls.doneNodeIds) {
        if (tierSet.has(dId) && !inlineDoneOwner.has(dId)) {
          inlineDoneOwner.set(dId, ls);
          claimedAny = true;
        }
      }
      if (claimedAny) hasInlineDoneLoopIds.add(ls.loopNodeId);
    }

    // True multi-stage Waterfall tiers align cleanly at left margin (baseX = 60)
    const baseX = 60;

    // Compute adaptive column widths + Loop entry extra padding
    const maxCol = Math.max(0, ...Array.from(col.values()));
    const colMaxW = new Map<number, number>();
    for (const n of tierNodes) {
      const c = col.get(n.id) ?? 0;
      const w = getNodeSize(n).w;
      colMaxW.set(c, Math.max(colMaxW.get(c) ?? DEFAULT_NODE_W, w));
    }

    const loopCols = new Map<number, number>();
    for (const s of scopes) {
      if (tierSet.has(s.loopNodeId) && s.bodyNodeIds.length > 0) {
        const lc = col.get(s.loopNodeId) ?? 0;
        const depthSpan = Math.max(0, getMaxDescDepth(s.loopNodeId) - s.depth);
        const extra = LOOP_ENTRY_EXTRA_X + depthSpan * NESTED_LOOP_EXTRA_X;
        loopCols.set(lc, Math.max(loopCols.get(lc) ?? 0, extra));
      }
    }

    const colX = new Map<number, number>();
    let curX = baseX;
    for (let c = 0; c <= maxCol + 2; c++) {
      colX.set(c, curX);
      curX += (colMaxW.get(c) ?? DEFAULT_NODE_W) + COL_GAP_X + (loopCols.get(c) ?? 0);
    }

    // Helper: trace a root node down to the first multi-port target (e.g. Multi-CSV Field Mapper)
    // so fan-in sources automatically sort top-to-bottom in exact port order (zero wire crossing!).
    const findFanInPortKey = (rootId: string): { targetId: string; portIdx: number } | null => {
      const visited = new Set<string>([rootId]);
      const queue: Array<{ id: string; hops: number }> = [{ id: rootId, hops: 0 }];
      while (queue.length > 0) {
        const { id, hops } = queue.shift()!;
        if (hops > 2) continue;
        for (const e of tOut.get(id) ?? []) {
          const idx = getTargetPortIndex(e, flowNodeMap.get(e.target));
          if (idx !== null) {
            return { targetId: e.target, portIdx: idx };
          }
          if (!visited.has(e.target)) {
            visited.add(e.target);
            queue.push({ id: e.target, hops: hops + 1 });
          }
        }
      }
      return null;
    };

    // Helper for collision-free, center-balanced vertical column placement
    const placeColumn = (
      ids: string[],
      desiredTopMap: Map<string, number>,
      sortKeyMap?: Map<string, number>,
      minTopY?: number
    ) => {
      const sorted = [...ids].sort((a, b) => {
        if (sortKeyMap) {
          const sa = sortKeyMap.get(a);
          const sb = sortKeyMap.get(b);
          if (sa !== undefined && sb !== undefined && sa !== sb) return sa - sb;
        }
        const da = desiredTopMap.get(a) ?? 0;
        const db = desiredTopMap.get(b) ?? 0;
        if (Math.abs(da - db) > 1) return da - db;
        return (flowNodeMap.get(a)?.position.y ?? 0) - (flowNodeMap.get(b)?.position.y ?? 0);
      });

      const placed: number[] = [];
      for (let i = 0; i < sorted.length; i++) {
        const desired = desiredTopMap.get(sorted[i]) ?? currentTierTopY;
        if (i === 0) {
          placed.push(minTopY !== undefined ? Math.max(desired, minTopY) : desired);
        } else {
          const prevH = getNodeSize(flowNodeMap.get(sorted[i - 1])).h;
          const minGap = prevH + NODE_GAP_Y;
          placed.push(Math.max(desired, placed[i - 1] + minGap));
        }
      }

      if (sorted.length > 1) {
        const desiredCenterAvg =
          sorted.reduce((acc, id) => {
            const h = getNodeSize(flowNodeMap.get(id)).h;
            return acc + (desiredTopMap.get(id) ?? 0) + h / 2;
          }, 0) / sorted.length;
        const lastH = getNodeSize(flowNodeMap.get(sorted[sorted.length - 1])).h;
        const placedVisualCenter = (placed[0] + placed[placed.length - 1] + lastH) / 2;
        const shift = desiredCenterAvg - placedVisualCenter;
        for (let i = 0; i < placed.length; i++) placed[i] += shift;
      }

      if (minTopY !== undefined && placed.length > 0 && placed[0] < minTopY) {
        const pushDown = minTopY - placed[0];
        for (let i = 0; i < placed.length; i++) placed[i] += pushDown;
      }

      for (let i = 0; i < sorted.length; i++) {
        posY.set(sorted[i], placed[i]);
      }
    };

    // Layout main nodes of this tier (excluding inline `done` nodes until their Loop box is placed)
    const mainTierIds = topo.filter((id) => !inlineDoneOwner.has(id));
    const colsMap = new Map<number, string[]>();
    for (const id of mainTierIds) {
      const c = col.get(id) ?? 0;
      const arr = colsMap.get(c) ?? [];
      arr.push(id);
      colsMap.set(c, arr);
    }

    for (let c = 0; c <= maxCol; c++) {
      const ids = colsMap.get(c);
      if (!ids || ids.length === 0) continue;

      const desiredTop = new Map<string, number>();
      const rootSortKey = new Map<string, number>();

      // Detect if multiple root nodes in this column feed the same multi-port target
      const rootIds = ids.filter((id) => (tIn.get(id) ?? []).filter((e) => posY.has(e.source)).length === 0);
      if (rootIds.length > 1) {
        const targetGroups = new Map<string, Array<{ id: string; portIdx: number }>>();
        for (const id of rootIds) {
          const hit = findFanInPortKey(id);
          if (hit) {
            const arr = targetGroups.get(hit.targetId) ?? [];
            arr.push({ id, portIdx: hit.portIdx });
            targetGroups.set(hit.targetId, arr);
          }
        }
        for (const group of targetGroups.values()) {
          if (group.length >= 2) {
            for (const g of group) rootSortKey.set(g.id, g.portIdx);
          }
        }
      }

      // Pre-sort roots cleanly so stacked root Y positions use actual node heights
      const orderedRoots = [...rootIds].sort((a, b) => {
        const sa = rootSortKey.get(a);
        const sb = rootSortKey.get(b);
        if (sa !== undefined && sb !== undefined && sa !== sb) return sa - sb;
        return (flowNodeMap.get(a)?.position.y ?? 0) - (flowNodeMap.get(b)?.position.y ?? 0);
      });
      let rootCursorY = currentTierTopY;
      for (const id of orderedRoots) {
        desiredTop.set(id, rootCursorY);
        rootCursorY += getNodeSize(flowNodeMap.get(id)).h + NODE_GAP_Y;
      }

      // Center-align every node with parents to the average visual center of its parents
      for (const id of ids) {
        const parents = (tIn.get(id) ?? []).filter((e) => posY.has(e.source));
        if (parents.length === 0) continue;
        let sumCenterY = 0;
        for (const e of parents) {
          const pNode = flowNodeMap.get(e.source);
          const pCenterY = (posY.get(e.source) ?? currentTierTopY) + getNodeSize(pNode).h / 2;
          const bias = getSourceHandleBias(e, pNode, hasInlineDoneLoopIds.has(e.source));
          sumCenterY += pCenterY + bias;
        }
        const selfH = getNodeSize(flowNodeMap.get(id)).h;
        desiredTop.set(id, sumCenterY / parents.length - selfH / 2);
      }

      placeColumn(ids, desiredTop, rootSortKey.size > 0 ? rootSortKey : undefined);
      for (const id of ids) posX.set(id, colX.get(c) ?? baseX + c * (DEFAULT_NODE_W + COL_GAP_X));
    }

    // Now layout inline `done` branches cleanly BELOW their Loop Boundary box (deepest nested first!)
    for (const ls of loopsWithInlineDone) {
      const dIds = ls.doneNodeIds.filter((id) => inlineDoneOwner.get(id)?.loopNodeId === ls.loopNodeId);
      if (dIds.length === 0) continue;

      const loopBox = computeLoopBoundaryRect(ls, posX, posY);
      const loopY = posY.get(ls.loopNodeId) ?? currentTierTopY;
      const loopH = getNodeSize(flowNodeMap.get(ls.loopNodeId)).h;
      let doneStartY = loopBox
        ? Math.max(loopBox.y + loopBox.h + 36, loopY + loopH + 24)
        : loopY + loopH + 48;

      const loopCol = col.get(ls.loopNodeId) ?? 0;
      const dCols = new Map<number, string[]>();
      for (const id of dIds) {
        const c = Math.max(loopCol + 1, col.get(id) ?? loopCol + 1);
        const arr = dCols.get(c) ?? [];
        arr.push(id);
        dCols.set(c, arr);
      }

      const sortedCols = Array.from(dCols.entries()).sort((a, b) => a[0] - b[0]);
      const minDoneColX = colX.get(sortedCols[0][0]) ?? baseX;
      const lastColIdx = sortedCols[sortedCols.length - 1][0];
      const maxDoneColRight =
        (colX.get(lastColIdx) ?? baseX) + (colMaxW.get(lastColIdx) ?? DEFAULT_NODE_W);

      // Guard against collision with any already-placed node in the exact X span of this inline `done` block
      const dSet = new Set(dIds);
      for (const n of tierNodes) {
        if (dSet.has(n.id) || !posX.has(n.id) || !posY.has(n.id)) continue;
        const nx = posX.get(n.id)!;
        const ny = posY.get(n.id)!;
        const { w: nw, h: nh } = getNodeSize(n);
        const xOverlaps = nx < maxDoneColRight + 24 && nx + nw + 24 > minDoneColX;
        if (xOverlaps && ny + nh + 36 > doneStartY && ny < doneStartY + 320) {
          doneStartY = Math.max(doneStartY, ny + nh + 40);
        }
      }

      sortedCols.forEach(([c, ids], colIdx) => {
        const desiredTop = new Map<string, number>();
        if (colIdx === 0) {
          let cursorY = doneStartY;
          const ordered = [...ids].sort(
            (a, b) => (flowNodeMap.get(a)?.position.y ?? 0) - (flowNodeMap.get(b)?.position.y ?? 0)
          );
          for (const id of ordered) {
            desiredTop.set(id, cursorY);
            cursorY += getNodeSize(flowNodeMap.get(id)).h + NODE_GAP_Y;
          }
        } else {
          let fallbackY = doneStartY;
          for (const id of ids) {
            const parents = (tIn.get(id) ?? []).filter((e) => dSet.has(e.source) && posY.has(e.source));
            if (parents.length === 0) {
              desiredTop.set(id, fallbackY);
              fallbackY += getNodeSize(flowNodeMap.get(id)).h + NODE_GAP_Y;
            } else {
              let sumCenterY = 0;
              for (const e of parents) {
                const pNode = flowNodeMap.get(e.source);
                const pCenterY = (posY.get(e.source) ?? doneStartY) + getNodeSize(pNode).h / 2;
                const bias = getSourceHandleBias(e, pNode, false);
                sumCenterY += pCenterY + bias;
              }
              desiredTop.set(id, sumCenterY / parents.length - getNodeSize(flowNodeMap.get(id)).h / 2);
            }
          }
        }
        placeColumn(ids, desiredTop, undefined, doneStartY);
        for (const id of ids) posX.set(id, colX.get(c) ?? baseX + c * (DEFAULT_NODE_W + COL_GAP_X));
      });
    }

    // Compute true visual vertical bounds of this tier (including all Loop Boundary boxes!)
    let tierMinVisualY = Infinity;
    let tierMaxVisualY = -Infinity;
    for (const n of tierNodes) {
      const y = posY.get(n.id) ?? currentTierTopY;
      const h = getNodeSize(n).h;
      tierMinVisualY = Math.min(tierMinVisualY, y);
      tierMaxVisualY = Math.max(tierMaxVisualY, y + h);
    }
    for (const s of scopes) {
      if (tierSet.has(s.loopNodeId)) {
        const box = computeLoopBoundaryRect(s, posX, posY);
        if (box) {
          tierMinVisualY = Math.min(tierMinVisualY, box.y);
          tierMaxVisualY = Math.max(tierMaxVisualY, box.y + box.h);
        }
      }
    }

    const shiftDown = tierMinVisualY < currentTierTopY ? currentTierTopY - tierMinVisualY : 0;
    if (shiftDown !== 0) {
      for (const n of tierNodes) {
        posY.set(n.id, (posY.get(n.id) ?? currentTierTopY) + shiftDown);
      }
      tierMaxVisualY += shiftDown;
    }

    // Advance next Waterfall Tier cleanly below this tier's true visual bottom
    currentTierTopY = tierMaxVisualY + 84;
  }

  // Place isolated non-sticky orphan nodes neatly below all connected tiers
  if (hasConnected && isolatedIds.size > 0) {
    let cursorX = 60;
    for (const id of isolatedIds) {
      const w = getNodeSize(flowNodeMap.get(id)).w;
      posX.set(id, cursorX);
      posY.set(id, currentTierTopY + 24);
      cursorX += w + 56;
    }
  }

  // Smart Sticky Note & Section Frame placement:
  // - Section Frames automatically resize & reposition to wrap their enclosed workflow nodes after layout!
  // - Pinned Sticky Notes keep their exact coordinates.
  // - Floating Sticky Notes preserve their anchor-relative position if collision-free,
  //   otherwise float neatly in a top documentation band above their anchor (never kicked to the bottom!).
  const resizedSectionDims = new Map<string, { width: number; height: number }>();

  if (stickyNodes.length > 0) {
    const occupied: Rect[] = [];
    let minFlowTopY = Infinity;

    for (const n of flowNodes) {
      const x = posX.get(n.id) ?? n.position.x;
      const y = posY.get(n.id) ?? n.position.y;
      const { w, h } = getNodeSize(n);
      occupied.push({ x, y, w, h });
      minFlowTopY = Math.min(minFlowTopY, y);
    }
    const loopBoxByLoopId = new Map<string, Rect>();
    for (const s of scopes) {
      const box = computeLoopBoundaryRect(s, posX, posY);
      if (box) {
        loopBoxByLoopId.set(s.loopNodeId, box);
        occupied.push(box);
        minFlowTopY = Math.min(minFlowTopY, box.y);
      }
    }
    if (!Number.isFinite(minFlowTopY)) minFlowTopY = 90;

    const sectionFrames = stickyNodes.filter(
      (n) => (n.data.config as Partial<StickyNoteConfig>)?.variant === 'section'
    );
    const floatingNotes = stickyNodes.filter(
      (n) => (n.data.config as Partial<StickyNoteConfig>)?.variant !== 'section'
    );

    // 1) Refit Section Frames around the exact workflow nodes they enclosed BEFORE layout
    for (const sec of sectionFrames) {
      const scfg = (sec.data.config ?? {}) as Partial<StickyNoteConfig>;
      if (scfg.pinned) {
        posX.set(sec.id, sec.position.x);
        posY.set(sec.id, sec.position.y);
        continue;
      }
      const { w: oldW, h: oldH } = getNodeSize(sec);
      const enclosedFlowNodes = !scfg.collapsed
        ? flowNodes.filter((fn) => {
            const { w: fw, h: fh } = getNodeSize(fn);
            const fcx = fn.position.x + fw / 2;
            const fcy = fn.position.y + fh / 2;
            return (
              fcx >= sec.position.x &&
              fcx <= sec.position.x + oldW &&
              fcy >= sec.position.y &&
              fcy <= sec.position.y + oldH
            );
          })
        : [];

      if (enclosedFlowNodes.length > 0) {
        let sMinX = Infinity;
        let sMinY = Infinity;
        let sMaxX = -Infinity;
        let sMaxY = -Infinity;
        for (const fn of enclosedFlowNodes) {
          const nx = posX.get(fn.id) ?? fn.position.x;
          const ny = posY.get(fn.id) ?? fn.position.y;
          const { w: fw, h: fh } = getNodeSize(fn);
          sMinX = Math.min(sMinX, nx);
          sMinY = Math.min(sMinY, ny);
          sMaxX = Math.max(sMaxX, nx + fw);
          sMaxY = Math.max(sMaxY, ny + fh);
          // If a Loop node is inside this section AND any of its body nodes are too, include its boundary box
          const lBox = loopBoxByLoopId.get(fn.id);
          if (lBox) {
            const sc = scopeMap.get(fn.id);
            const hasEnclosedBody = sc?.bodyNodeIds.some((bid) =>
              enclosedFlowNodes.some((ef) => ef.id === bid)
            );
            if (hasEnclosedBody) {
              sMinX = Math.min(sMinX, lBox.x);
              sMinY = Math.min(sMinY, lBox.y);
              sMaxX = Math.max(sMaxX, lBox.x + lBox.w);
              sMaxY = Math.max(sMaxY, lBox.y + lBox.h);
            }
          }
        }
        const hasDesc = Boolean((scfg.text ?? '').trim());
        const padX = 36;
        const padTop = hasDesc ? 112 : 66;
        const padBottom = 36;
        const nextX = sMinX - padX;
        const nextY = sMinY - padTop;
        const nextW = Math.max(260, Math.min(2400, snap(sMaxX - sMinX + padX * 2)));
        const nextH = Math.max(160, Math.min(1800, snap(sMaxY - sMinY + padTop + padBottom)));
        posX.set(sec.id, nextX);
        posY.set(sec.id, nextY);
        resizedSectionDims.set(sec.id, { width: nextW, height: nextH });
        // Protect section header bar from floating notes overlapping it
        occupied.push({ x: nextX, y: nextY, w: nextW, h: padTop });
        minFlowTopY = Math.min(minFlowTopY, nextY);
      } else {
        // Empty or collapsed section frame: preserve position
        posX.set(sec.id, sec.position.x);
        posY.set(sec.id, sec.position.y);
      }
    }

    // 2) Place Floating Sticky Notes cleanly
    const orderedStickies = [...floatingNotes].sort(
      (a, b) => a.position.x - b.position.x || a.position.y - b.position.y
    );

    for (const sn of orderedStickies) {
      const scfg = (sn.data.config ?? {}) as Partial<StickyNoteConfig>;
      const { w: sw, h: sh } = getNodeSize(sn);
      if (scfg.pinned) {
        posX.set(sn.id, sn.position.x);
        posY.set(sn.id, sn.position.y);
        occupied.push({ x: sn.position.x, y: sn.position.y, w: sw, h: sh });
        continue;
      }

      const oldCenterX = sn.position.x + sw / 2;
      const oldCenterY = sn.position.y + sh / 2;

      // Find nearest workflow node before layout to act as visual anchor
      let anchor: Node<CanvasNodeData> | null = null;
      let bestDistSq = Infinity;
      for (const fn of flowNodes) {
        const { w: fw, h: fh } = getNodeSize(fn);
        const fcx = fn.position.x + fw / 2;
        const fcy = fn.position.y + fh / 2;
        const dSq = (oldCenterX - fcx) ** 2 + (oldCenterY - fcy) ** 2;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          anchor = fn;
        }
      }

      let targetX = sn.position.x;
      let targetY = sn.position.y;
      if (anchor) {
        const { w: aw, h: ah } = getNodeSize(anchor);
        const oldAnchorCX = anchor.position.x + aw / 2;
        const oldAnchorCY = anchor.position.y + ah / 2;
        const newAnchorCX = (posX.get(anchor.id) ?? anchor.position.x) + aw / 2;
        const newAnchorCY = (posY.get(anchor.id) ?? anchor.position.y) + ah / 2;
        targetX = newAnchorCX + (oldCenterX - oldAnchorCX) - sw / 2;
        targetY = newAnchorCY + (oldCenterY - oldAnchorCY) - sh / 2;
      }

      const candidate: Rect = { x: targetX, y: targetY, w: sw, h: sh };
      const collides = occupied.some((r) => rectsOverlap(candidate, r, 16));

      if (!collides) {
        posX.set(sn.id, candidate.x);
        posY.set(sn.id, candidate.y);
        occupied.push(candidate);
      } else {
        // Float cleanly in the top documentation band aligned near its anchor's X
        const bandY = minFlowTopY - sh - 44;
        let bandX = anchor ? (posX.get(anchor.id) ?? 60) : 60;
        let guardLoop = 0;
        while (
          guardLoop < 20 &&
          occupied.some((r) => rectsOverlap({ x: bandX, y: bandY, w: sw, h: sh }, r, 16))
        ) {
          bandX += sw + 32;
          guardLoop++;
        }
        posX.set(sn.id, bandX);
        posY.set(sn.id, bandY);
        occupied.push({ x: bandX, y: bandY, w: sw, h: sh });
      }
    }
  }

  // Normalize X and Y so everything starts cleanly in positive canvas coordinates (>= 60)
  let minX = Infinity;
  let minY = Infinity;
  for (const n of nodes) {
    const x = posX.get(n.id) ?? n.position.x;
    const y = posY.get(n.id) ?? n.position.y;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
  }
  const offsetX = Number.isFinite(minX) ? 60 - minX : 0;
  const offsetY = Number.isFinite(minY) && minY < 60 ? 60 - minY : 0;

  return nodes.map((n) => {
    const resized = resizedSectionDims.get(n.id);
    return {
      ...n,
      position: {
        x: snap((posX.get(n.id) ?? n.position.x) + offsetX),
        y: snap((posY.get(n.id) ?? n.position.y) + offsetY),
      },
      ...(resized
        ? {
            data: {
              ...n.data,
              config: {
                ...n.data.config,
                width: resized.width,
                height: resized.height,
              },
            },
          }
        : {}),
    };
  });
}
