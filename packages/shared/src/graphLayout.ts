import { analyzeLoopScopes, type LoopScopeInfo } from './loopScope.js';
import type {
  NodeType,
  StickyNoteConfig,
  WorkflowEdge,
  WorkflowGraph,
  WorkflowNode,
} from './types.js';

const DEFAULT_NODE_W = 264;
const DEFAULT_NODE_H = 128;
const COL_GAP_X = 90;
const NODE_GAP_Y = 44;
const LOOP_ENTRY_EXTRA_X = 54;
const NESTED_LOOP_EXTRA_X = 48;
const INLINE_DONE_MAX_NODES = 4;
const INLINE_DONE_MAX_COLS = 2;

export interface LayoutNodeInput {
  id: string;
  type: NodeType | string;
  label: string;
  position: { x: number; y: number };
  config?: Record<string, unknown>;
  measured?: { width?: number; height?: number };
}

export interface LayoutEdgeInput {
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
}

export interface LayoutNodeResult {
  position: { x: number; y: number };
  resizedSection?: { width: number; height: number };
}

export interface FlexibleWorkflowNodeInput {
  id: string;
  type: NodeType;
  position?: { x: number; y: number };
  data: {
    label: string;
    nodeNumber?: number;
    disabled?: boolean;
    pinnedOutput?: unknown;
    note?: string;
    showNoteOnCanvas?: boolean;
    config: Record<string, unknown>;
  };
}

export interface FlexibleWorkflowEdgeInput {
  id?: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
  label?: string;
}

export interface FlexibleWorkflowGraphInput {
  nodes: FlexibleWorkflowNodeInput[];
  edges: FlexibleWorkflowEdgeInput[];
}

export interface WorkflowPatchNodeInput {
  id: string;
  type?: NodeType;
  position?: { x: number; y: number };
  replaceConfig?: boolean;
  data?: {
    label?: string;
    nodeNumber?: number;
    disabled?: boolean;
    pinnedOutput?: unknown;
    note?: string;
    showNoteOnCanvas?: boolean;
    config?: Record<string, unknown>;
  };
}

export interface WorkflowGraphPatchInput {
  upsertNodes?: WorkflowPatchNodeInput[];
  removeNodeIds?: string[];
  upsertEdges?: FlexibleWorkflowEdgeInput[];
  removeEdgeIds?: string[];
  autoLayout?: boolean;
}

export interface WorkflowGraphPatchResult {
  graph: WorkflowGraph;
  addedNodeIds: string[];
  updatedNodeIds: string[];
  removedNodeIds: string[];
  addedEdgeIds: string[];
  updatedEdgeIds: string[];
  removedEdgeIds: string[];
  removedDanglingEdgeIds: string[];
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function snap(v: number): number {
  return Math.round(v / 10) * 10;
}

function hasValidPosition(pos: { x?: number; y?: number } | undefined): pos is { x: number; y: number } {
  return (
    Boolean(pos) &&
    typeof pos!.x === 'number' &&
    Number.isFinite(pos!.x) &&
    typeof pos!.y === 'number' &&
    Number.isFinite(pos!.y)
  );
}

function getLayoutNodeSize(n: LayoutNodeInput | undefined): { w: number; h: number } {
  if (!n) return { w: DEFAULT_NODE_W, h: DEFAULT_NODE_H };
  if (n.type === 'sticky_note') {
    const cfg = (n.config ?? {}) as Partial<StickyNoteConfig>;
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
  const fallbackW = n.type === 'field_mapper' || n.type === 'sql_query' ? 280 : DEFAULT_NODE_W;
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

function getTargetPortIndex(
  edge: LayoutEdgeInput,
  targetNode: LayoutNodeInput | undefined
): number | null {
  if (!targetNode) return null;
  const tType = targetNode.type;
  if (tType === 'field_mapper' || tType === 'sql_query') {
    const ports = Array.isArray((targetNode.config as { inputPorts?: unknown })?.inputPorts)
      ? ((targetNode.config as { inputPorts: Array<{ id: string }> }).inputPorts)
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

function getSourceHandleBias(
  edge: LayoutEdgeInput,
  sourceNode: LayoutNodeInput | undefined,
  hasInlineDoneForLoop: boolean
): number {
  const handle = edge.sourceHandle;
  const sType = sourceNode?.type;
  if (sType === 'if_condition') {
    if (handle === 'true') return -84;
    if (handle === 'false') return 84;
  }
  if (sType === 'loop') {
    if (handle === 'item' && hasInlineDoneForLoop) return -52;
    return 0;
  }
  if (sType === 'switch') {
    const cases = Array.isArray((sourceNode?.config as { cases?: unknown })?.cases)
      ? ((sourceNode?.config as { cases: Array<{ id: string }> }).cases)
      : [];
    const total = cases.length + 1;
    const idx = handle === 'default' ? cases.length : cases.findIndex((c) => c.id === handle);
    if (idx >= 0 && total > 1) {
      const centerIdx = (total - 1) / 2;
      return (idx - centerIdx) * 140;
    }
  }
  if (sType === 'component_input') {
    const ports = Array.isArray((sourceNode?.config as { ports?: unknown })?.ports)
      ? ((sourceNode?.config as { ports: Array<{ id: string }> }).ports)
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
 * Pure Waterfall + Nested-Loop-Aware Layered DAG Auto-Layout shared by Frontend Canvas and Backend MCP.
 * Computes non-overlapping, loop-scope-aware coordinates and resized Section Frame dimensions.
 */
export function computeWorkflowAutoLayout(
  nodes: readonly LayoutNodeInput[],
  edges: readonly LayoutEdgeInput[]
): Map<string, LayoutNodeResult> {
  const result = new Map<string, LayoutNodeResult>();
  if (nodes.length === 0) return result;

  const stickyNodes = nodes.filter((n) => n.type === 'sticky_note');
  const flowNodes = nodes.filter((n) => n.type !== 'sticky_note');

  if (flowNodes.length === 0) {
    for (const n of nodes) {
      result.set(n.id, { position: { x: n.position.x, y: n.position.y } });
    }
    return result;
  }

  const flowNodeMap = new Map(flowNodes.map((n) => [n.id, n]));
  const scopes = analyzeLoopScopes(
    flowNodes.map((n) => ({
      id: n.id,
      type: n.type,
      label: n.label,
      config: n.config,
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

  const outEdges = new Map<string, LayoutEdgeInput[]>();
  const inEdges = new Map<string, LayoutEdgeInput[]>();
  for (const n of flowNodes) {
    outEdges.set(n.id, []);
    inEdges.set(n.id, []);
  }
  for (const e of validEdges) {
    outEdges.get(e.source)!.push(e);
    inEdges.get(e.target)!.push(e);
  }

  const isolatedIds = new Set(
    flowNodes
      .filter((n) => (inEdges.get(n.id)?.length ?? 0) === 0 && (outEdges.get(n.id)?.length ?? 0) === 0)
      .map((n) => n.id)
  );
  const hasConnected = flowNodes.length > isolatedIds.size;
  const connectedNodes = flowNodes.filter((n) => !(hasConnected && isolatedIds.has(n.id)));

  const isCompactDoneBranch = (s: LoopScopeInfo): boolean => {
    if (s.doneNodeIds.length === 0) return false;
    if (s.doneNodeIds.length > INLINE_DONE_MAX_NODES) return false;
    if (s.doneNodeIds.some((id) => allLoopIds.has(id))) return false;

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

  // Step 1: Assign Waterfall Tier (0, 1, 2...) for multi-stage top-level Loop `done` exits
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
    for (const s of scopes) {
      const lt = tier.get(s.loopNodeId) ?? 0;
      for (const bId of s.bodyNodeIds) {
        if ((tier.get(bId) ?? 0) !== lt) {
          tier.set(bId, lt);
          changed = true;
        }
      }
    }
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

  const getMaxDescDepth = (id: string, seen = new Set<string>()): number => {
    const sc = scopeMap.get(id);
    if (!sc || seen.has(id)) return 0;
    seen.add(id);
    let m = sc.depth;
    for (const cid of sc.childLoopIds) m = Math.max(m, getMaxDescDepth(cid, seen));
    return m;
  };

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
      const lw = getLayoutNodeSize(loopNode).w;
      return { x: lx + lw + 46, y: ly - 16, w: 280, h: 150 };
    }

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const bId of placedBodies) {
      const bx = pX.get(bId)!;
      const by = pY.get(bId)!;
      const { w: bw, h: bh } = getLayoutNodeSize(flowNodeMap.get(bId));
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

  const maxTier = Math.max(0, ...Array.from(tier.values()));
  const posX = new Map<string, number>();
  const posY = new Map<string, number>();

  let currentTierTopY = 90;

  for (let t = 0; t <= maxTier; t++) {
    const tierNodes = connectedNodes.filter((n) => (tier.get(n.id) ?? 0) === t);
    if (tierNodes.length === 0) continue;
    const tierSet = new Set(tierNodes.map((n) => n.id));
    const tierEdges = validEdges.filter((e) => tierSet.has(e.source) && tierSet.has(e.target));

    const inDeg = new Map<string, number>();
    const tOut = new Map<string, LayoutEdgeInput[]>();
    const tIn = new Map<string, LayoutEdgeInput[]>();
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

    const col = new Map<string, number>();
    for (const id of topo) col.set(id, 0);
    for (const id of topo) {
      const c = col.get(id) ?? 0;
      for (const e of tOut.get(id) ?? []) {
        const nextCol = c + 1;
        if (nextCol > (col.get(e.target) ?? 0)) col.set(e.target, nextCol);
      }
    }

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

    const baseX = 60;
    const maxCol = Math.max(0, ...Array.from(col.values()));
    const colMaxW = new Map<number, number>();
    for (const n of tierNodes) {
      const c = col.get(n.id) ?? 0;
      const w = getLayoutNodeSize(n).w;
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
          const prevH = getLayoutNodeSize(flowNodeMap.get(sorted[i - 1])).h;
          const minGap = prevH + NODE_GAP_Y;
          placed.push(Math.max(desired, placed[i - 1] + minGap));
        }
      }

      if (sorted.length > 1) {
        const desiredCenterAvg =
          sorted.reduce((acc, id) => {
            const h = getLayoutNodeSize(flowNodeMap.get(id)).h;
            return acc + (desiredTopMap.get(id) ?? 0) + h / 2;
          }, 0) / sorted.length;
        const lastH = getLayoutNodeSize(flowNodeMap.get(sorted[sorted.length - 1])).h;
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

      const orderedRoots = [...rootIds].sort((a, b) => {
        const sa = rootSortKey.get(a);
        const sb = rootSortKey.get(b);
        if (sa !== undefined && sb !== undefined && sa !== sb) return sa - sb;
        return (flowNodeMap.get(a)?.position.y ?? 0) - (flowNodeMap.get(b)?.position.y ?? 0);
      });
      let rootCursorY = currentTierTopY;
      for (const id of orderedRoots) {
        desiredTop.set(id, rootCursorY);
        rootCursorY += getLayoutNodeSize(flowNodeMap.get(id)).h + NODE_GAP_Y;
      }

      for (const id of ids) {
        const parents = (tIn.get(id) ?? []).filter((e) => posY.has(e.source));
        if (parents.length === 0) continue;
        let sumCenterY = 0;
        for (const e of parents) {
          const pNode = flowNodeMap.get(e.source);
          const pCenterY = (posY.get(e.source) ?? currentTierTopY) + getLayoutNodeSize(pNode).h / 2;
          const bias = getSourceHandleBias(e, pNode, hasInlineDoneLoopIds.has(e.source));
          sumCenterY += pCenterY + bias;
        }
        const selfH = getLayoutNodeSize(flowNodeMap.get(id)).h;
        desiredTop.set(id, sumCenterY / parents.length - selfH / 2);
      }

      placeColumn(ids, desiredTop, rootSortKey.size > 0 ? rootSortKey : undefined);
      for (const id of ids) posX.set(id, colX.get(c) ?? baseX + c * (DEFAULT_NODE_W + COL_GAP_X));
    }

    for (const ls of loopsWithInlineDone) {
      const dIds = ls.doneNodeIds.filter((id) => inlineDoneOwner.get(id)?.loopNodeId === ls.loopNodeId);
      if (dIds.length === 0) continue;

      const loopBox = computeLoopBoundaryRect(ls, posX, posY);
      const loopY = posY.get(ls.loopNodeId) ?? currentTierTopY;
      const loopH = getLayoutNodeSize(flowNodeMap.get(ls.loopNodeId)).h;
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

      const dSet = new Set(dIds);
      for (const n of tierNodes) {
        if (dSet.has(n.id) || !posX.has(n.id) || !posY.has(n.id)) continue;
        const nx = posX.get(n.id)!;
        const ny = posY.get(n.id)!;
        const { w: nw, h: nh } = getLayoutNodeSize(n);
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
            cursorY += getLayoutNodeSize(flowNodeMap.get(id)).h + NODE_GAP_Y;
          }
        } else {
          let fallbackY = doneStartY;
          for (const id of ids) {
            const parents = (tIn.get(id) ?? []).filter((e) => dSet.has(e.source) && posY.has(e.source));
            if (parents.length === 0) {
              desiredTop.set(id, fallbackY);
              fallbackY += getLayoutNodeSize(flowNodeMap.get(id)).h + NODE_GAP_Y;
            } else {
              let sumCenterY = 0;
              for (const e of parents) {
                const pNode = flowNodeMap.get(e.source);
                const pCenterY = (posY.get(e.source) ?? doneStartY) + getLayoutNodeSize(pNode).h / 2;
                const bias = getSourceHandleBias(e, pNode, false);
                sumCenterY += pCenterY + bias;
              }
              desiredTop.set(id, sumCenterY / parents.length - getLayoutNodeSize(flowNodeMap.get(id)).h / 2);
            }
          }
        }
        placeColumn(ids, desiredTop, undefined, doneStartY);
        for (const id of ids) posX.set(id, colX.get(c) ?? baseX + c * (DEFAULT_NODE_W + COL_GAP_X));
      });
    }

    let tierMinVisualY = Infinity;
    let tierMaxVisualY = -Infinity;
    for (const n of tierNodes) {
      const y = posY.get(n.id) ?? currentTierTopY;
      const h = getLayoutNodeSize(n).h;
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

    currentTierTopY = tierMaxVisualY + 84;
  }

  if (hasConnected && isolatedIds.size > 0) {
    let cursorX = 60;
    for (const id of isolatedIds) {
      const w = getLayoutNodeSize(flowNodeMap.get(id)).w;
      posX.set(id, cursorX);
      posY.set(id, currentTierTopY + 24);
      cursorX += w + 56;
    }
  }

  const resizedSectionDims = new Map<string, { width: number; height: number }>();

  if (stickyNodes.length > 0) {
    const occupied: Rect[] = [];
    let minFlowTopY = Infinity;

    for (const n of flowNodes) {
      const x = posX.get(n.id) ?? n.position.x;
      const y = posY.get(n.id) ?? n.position.y;
      const { w, h } = getLayoutNodeSize(n);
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
      (n) => (n.config as Partial<StickyNoteConfig>)?.variant === 'section'
    );
    const floatingNotes = stickyNodes.filter(
      (n) => (n.config as Partial<StickyNoteConfig>)?.variant !== 'section'
    );

    for (const sec of sectionFrames) {
      const scfg = (sec.config ?? {}) as Partial<StickyNoteConfig>;
      if (scfg.pinned) {
        posX.set(sec.id, sec.position.x);
        posY.set(sec.id, sec.position.y);
        continue;
      }
      const { w: oldW, h: oldH } = getLayoutNodeSize(sec);
      const enclosedFlowNodes = !scfg.collapsed
        ? flowNodes.filter((fn) => {
            const { w: fw, h: fh } = getLayoutNodeSize(fn);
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
          const { w: fw, h: fh } = getLayoutNodeSize(fn);
          sMinX = Math.min(sMinX, nx);
          sMinY = Math.min(sMinY, ny);
          sMaxX = Math.max(sMaxX, nx + fw);
          sMaxY = Math.max(sMaxY, ny + fh);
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
        occupied.push({ x: nextX, y: nextY, w: nextW, h: padTop });
        minFlowTopY = Math.min(minFlowTopY, nextY);
      } else {
        posX.set(sec.id, sec.position.x);
        posY.set(sec.id, sec.position.y);
      }
    }

    const orderedStickies = [...floatingNotes].sort(
      (a, b) => a.position.x - b.position.x || a.position.y - b.position.y
    );

    for (const sn of orderedStickies) {
      const scfg = (sn.config ?? {}) as Partial<StickyNoteConfig>;
      const { w: sw, h: sh } = getLayoutNodeSize(sn);
      if (scfg.pinned) {
        posX.set(sn.id, sn.position.x);
        posY.set(sn.id, sn.position.y);
        occupied.push({ x: sn.position.x, y: sn.position.y, w: sw, h: sh });
        continue;
      }

      const oldCenterX = sn.position.x + sw / 2;
      const oldCenterY = sn.position.y + sh / 2;

      let anchor: LayoutNodeInput | null = null;
      let bestDistSq = Infinity;
      for (const fn of flowNodes) {
        const { w: fw, h: fh } = getLayoutNodeSize(fn);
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
        const { w: aw, h: ah } = getLayoutNodeSize(anchor);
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

  for (const n of nodes) {
    const resized = resizedSectionDims.get(n.id);
    result.set(n.id, {
      position: {
        x: snap((posX.get(n.id) ?? n.position.x) + offsetX),
        y: snap((posY.get(n.id) ?? n.position.y) + offsetY),
      },
      ...(resized ? { resizedSection: resized } : {}),
    });
  }

  return result;
}

/** Runs full Waterfall + Nested-Loop-Aware Auto-Layout on a WorkflowGraph. */
export function autoLayoutWorkflowGraph(graph: WorkflowGraph): WorkflowGraph {
  if (graph.nodes.length === 0) return structuredClone(graph);
  const layoutMap = computeWorkflowAutoLayout(
    graph.nodes.map((n) => ({
      id: n.id,
      type: n.type,
      label: n.data.label,
      position: n.position,
      config: n.data.config,
    })),
    graph.edges.map((e) => ({
      source: e.source,
      target: e.target,
      sourceHandle: e.sourceHandle ?? null,
      targetHandle: e.targetHandle ?? null,
    }))
  );

  return {
    nodes: graph.nodes.map((n) => {
      const laid = layoutMap.get(n.id);
      if (!laid) return structuredClone(n);
      return {
        ...structuredClone(n),
        position: laid.position,
        ...(laid.resizedSection
          ? {
              data: {
                ...structuredClone(n.data),
                config: {
                  ...structuredClone(n.data.config),
                  width: laid.resizedSection.width,
                  height: laid.resizedSection.height,
                },
              },
            }
          : {}),
      };
    }),
    edges: structuredClone(graph.edges),
  };
}

function sanitizeIdPart(raw: string): string {
  return raw.trim().replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'x';
}

/** Generates a deterministic unique edge ID when `edge.id` is omitted. */
export function generateUniqueEdgeId(
  edge: Pick<FlexibleWorkflowEdgeInput, 'source' | 'target' | 'sourceHandle' | 'targetHandle'>,
  usedIds: Set<string>
): string {
  const parts = ['e', sanitizeIdPart(edge.source)];
  if (edge.sourceHandle) parts.push(sanitizeIdPart(edge.sourceHandle));
  parts.push(sanitizeIdPart(edge.target));
  if (edge.targetHandle) parts.push(sanitizeIdPart(edge.targetHandle));
  const base = parts.join('_');
  let candidate = base;
  let seq = 2;
  while (usedIds.has(candidate)) {
    candidate = `${base}_${seq}`;
    seq += 1;
  }
  usedIds.add(candidate);
  return candidate;
}

/**
 * Normalizes a flexible WorkflowGraph where `node.position` and `edge.id` may be omitted:
 * - Preserves all explicit `edge.id` values and generates deterministic unique IDs for missing ones.
 * - If `autoLayout: true` or NO nodes have explicit positions, runs full `autoLayoutWorkflowGraph`.
 * - If ALL nodes have explicit positions (and `autoLayout` is not true), preserves them verbatim.
 * - If SOME nodes have explicit positions and some do not, keeps explicit ones intact and places
 *   missing nodes collision-free near their connected neighbors (or reference layout coordinates).
 */
export function normalizeFlexibleWorkflowGraph(
  input: FlexibleWorkflowGraphInput,
  options?: { autoLayout?: boolean }
): WorkflowGraph {
  const usedEdgeIds = new Set<string>();
  for (const e of input.edges) {
    if (typeof e.id === 'string' && e.id.trim().length > 0) {
      usedEdgeIds.add(e.id.trim());
    }
  }

  const normalizedEdges: WorkflowEdge[] = input.edges.map((e) => {
    const id =
      typeof e.id === 'string' && e.id.trim().length > 0
        ? e.id.trim()
        : generateUniqueEdgeId(e, usedEdgeIds);
    return {
      id,
      source: e.source,
      target: e.target,
      ...(e.sourceHandle !== undefined ? { sourceHandle: e.sourceHandle } : {}),
      ...(e.targetHandle !== undefined ? { targetHandle: e.targetHandle } : {}),
      ...(e.label !== undefined ? { label: e.label } : {}),
    };
  });

  const explicitPosIds = new Set<string>();
  const provisionalNodes: WorkflowNode[] = input.nodes.map((n, idx) => {
    const hasPos = hasValidPosition(n.position);
    if (hasPos) explicitPosIds.add(n.id);
    return {
      id: n.id,
      type: n.type,
      position: hasPos ? { x: n.position!.x, y: n.position!.y } : { x: 60 + idx * 10, y: 90 + idx * 10 },
      data: structuredClone(n.data),
    };
  });

  const baseGraph: WorkflowGraph = { nodes: provisionalNodes, edges: normalizedEdges };

  if (options?.autoLayout === true || (provisionalNodes.length > 0 && explicitPosIds.size === 0)) {
    return autoLayoutWorkflowGraph(baseGraph);
  }

  if (explicitPosIds.size === provisionalNodes.length) {
    return baseGraph;
  }

  // Mixed mode: keep explicitly-positioned nodes and place unpositioned nodes collision-free
  const idealLayout = computeWorkflowAutoLayout(
    provisionalNodes.map((n) => ({
      id: n.id,
      type: n.type,
      label: n.data.label,
      position: n.position,
      config: n.data.config,
    })),
    normalizedEdges.map((e) => ({
      source: e.source,
      target: e.target,
      sourceHandle: e.sourceHandle ?? null,
      targetHandle: e.targetHandle ?? null,
    }))
  );

  const nodeMap = new Map(provisionalNodes.map((n) => [n.id, n]));
  const placedPos = new Map<string, { x: number; y: number }>();
  const occupied: Rect[] = [];

  for (const n of provisionalNodes) {
    if (explicitPosIds.has(n.id)) {
      placedPos.set(n.id, { ...n.position });
      const { w, h } = getLayoutNodeSize({
        id: n.id,
        type: n.type,
        label: n.data.label,
        position: n.position,
        config: n.data.config,
      });
      occupied.push({ x: n.position.x, y: n.position.y, w, h });
    }
  }

  const findFreePosition = (startX: number, startY: number, w: number, h: number): { x: number; y: number } => {
    const sx = Math.max(60, snap(startX));
    const sy = Math.max(60, snap(startY));
    const check = (x: number, y: number) =>
      !occupied.some((r) => rectsOverlap({ x, y, w, h }, r, 24));
    if (check(sx, sy)) return { x: sx, y: sy };

    const stepY = h + NODE_GAP_Y;
    const stepX = w + COL_GAP_X;
    for (let ring = 1; ring <= 12; ring++) {
      // Try below, above, right, then grid offsets
      const candidates: Array<[number, number]> = [
        [sx, sy + ring * stepY],
        ...(sy - ring * stepY >= 60 ? ([[sx, sy - ring * stepY]] as Array<[number, number]>) : []),
        [sx + ring * stepX, sy],
        [sx + ring * stepX, sy + stepY],
        ...(sy - stepY >= 60 ? ([[sx + ring * stepX, sy - stepY]] as Array<[number, number]>) : []),
      ];
      for (const [cx, cy] of candidates) {
        const fx = Math.max(60, snap(cx));
        const fy = Math.max(60, snap(cy));
        if (check(fx, fy)) return { x: fx, y: fy };
      }
    }
    const maxBottom = occupied.reduce((m, r) => Math.max(m, r.y + r.h), 90);
    return { x: sx, y: snap(maxBottom + NODE_GAP_Y) };
  };

  for (const n of provisionalNodes) {
    if (placedPos.has(n.id)) continue;
    const { w, h } = getLayoutNodeSize({
      id: n.id,
      type: n.type,
      label: n.data.label,
      position: n.position,
      config: n.data.config,
    });

    const incoming = normalizedEdges.filter((e) => e.target === n.id && placedPos.has(e.source));
    const outgoing = normalizedEdges.filter((e) => e.source === n.id && placedPos.has(e.target));

    let candidateX: number;
    let candidateY: number;

    if (incoming.length > 0) {
      let maxRight = -Infinity;
      let sumCenterY = 0;
      for (const e of incoming) {
        const p = placedPos.get(e.source)!;
        const pNode = nodeMap.get(e.source);
        const pLayoutInput: LayoutNodeInput | undefined = pNode
          ? { id: pNode.id, type: pNode.type, label: pNode.data.label, position: p, config: pNode.data.config }
          : undefined;
        const pSize = getLayoutNodeSize(pLayoutInput);
        maxRight = Math.max(maxRight, p.x + pSize.w);
        const bias = getSourceHandleBias(e, pLayoutInput, false);
        sumCenterY += p.y + pSize.h / 2 + bias;
      }
      candidateX = maxRight + COL_GAP_X;
      candidateY = sumCenterY / incoming.length - h / 2;
    } else if (outgoing.length > 0) {
      let minLeft = Infinity;
      let sumCenterY = 0;
      for (const e of outgoing) {
        const c = placedPos.get(e.target)!;
        const cNode = nodeMap.get(e.target);
        const cSize = getLayoutNodeSize(
          cNode
            ? { id: cNode.id, type: cNode.type, label: cNode.data.label, position: c, config: cNode.data.config }
            : undefined
        );
        minLeft = Math.min(minLeft, c.x);
        sumCenterY += c.y + cSize.h / 2;
      }
      candidateX = minLeft - w - COL_GAP_X;
      candidateY = sumCenterY / outgoing.length - h / 2;
    } else {
      const refPos = idealLayout.get(n.id)?.position;
      candidateX = refPos?.x ?? 60;
      candidateY = refPos?.y ?? 90;
    }

    const pos = findFreePosition(candidateX, candidateY, w, h);
    placedPos.set(n.id, pos);
    occupied.push({ x: pos.x, y: pos.y, w, h });
  }

  return {
    nodes: provisionalNodes.map((n) => ({
      ...n,
      position: placedPos.get(n.id) ?? n.position,
    })),
    edges: normalizedEdges,
  };
}

/**
 * Applies surgical node/edge upserts and removals onto an existing WorkflowGraph.
 * - Automatically removes dangling edges attached to removed nodes.
 * - Existing untouched nodes keep their exact position and config.
 * - Existing updated nodes preserve position & unspecified data/config fields (shallow-merging config
 *   when node type is unchanged unless `replaceConfig: true`).
 * - New nodes missing `position` and edges missing `id` are normalized cleanly without overlaps.
 */
export function applyWorkflowGraphPatch(
  baseGraph: WorkflowGraph,
  patch: WorkflowGraphPatchInput
): WorkflowGraphPatchResult {
  const removeNodeSet = new Set(
    (patch.removeNodeIds ?? []).map((id) => String(id).trim()).filter(Boolean)
  );
  const removeEdgeSet = new Set(
    (patch.removeEdgeIds ?? []).map((id) => String(id).trim()).filter(Boolean)
  );

  const removedNodeIds: string[] = [];
  const remainingNodes: FlexibleWorkflowNodeInput[] = [];
  for (const n of baseGraph.nodes) {
    if (removeNodeSet.has(n.id)) {
      removedNodeIds.push(n.id);
    } else {
      remainingNodes.push(structuredClone(n));
    }
  }

  const removedEdgeIds: string[] = [];
  const removedDanglingEdgeIds: string[] = [];
  const remainingEdges: FlexibleWorkflowEdgeInput[] = [];
  for (const e of baseGraph.edges) {
    if (removeEdgeSet.has(e.id)) {
      removedEdgeIds.push(e.id);
    } else if (removeNodeSet.has(e.source) || removeNodeSet.has(e.target)) {
      removedDanglingEdgeIds.push(e.id);
    } else {
      remainingEdges.push(structuredClone(e));
    }
  }

  const nodeIdxById = new Map<string, number>(remainingNodes.map((n, i) => [n.id, i]));
  const addedNodeIds: string[] = [];
  const updatedNodeIds: string[] = [];

  for (const incoming of patch.upsertNodes ?? []) {
    const id = String(incoming.id ?? '').trim();
    if (!id) throw new Error('upsertNodes: each node must have a non-empty id');
    const existingIdx = nodeIdxById.get(id);

    if (existingIdx !== undefined) {
      const existing = remainingNodes[existingIdx];
      const nextType = incoming.type ?? existing.type;
      const incomingData = incoming.data ?? {};
      const nextConfig =
        incomingData.config !== undefined
          ? nextType === existing.type && incoming.replaceConfig !== true
            ? { ...existing.data.config, ...structuredClone(incomingData.config) }
            : structuredClone(incomingData.config)
          : existing.data.config;

      remainingNodes[existingIdx] = {
        id,
        type: nextType,
        position: hasValidPosition(incoming.position) ? { ...incoming.position } : existing.position,
        data: {
          ...existing.data,
          ...(incomingData.label !== undefined ? { label: incomingData.label } : {}),
          ...(incomingData.nodeNumber !== undefined ? { nodeNumber: incomingData.nodeNumber } : {}),
          ...(incomingData.disabled !== undefined ? { disabled: incomingData.disabled } : {}),
          ...(incomingData.pinnedOutput !== undefined
            ? { pinnedOutput: structuredClone(incomingData.pinnedOutput) }
            : {}),
          ...(incomingData.note !== undefined ? { note: incomingData.note } : {}),
          ...(incomingData.showNoteOnCanvas !== undefined
            ? { showNoteOnCanvas: incomingData.showNoteOnCanvas }
            : {}),
          config: nextConfig,
        },
      };
      updatedNodeIds.push(id);
    } else {
      if (!incoming.type) {
        throw new Error(`upsertNodes: new node "${id}" requires a valid "type"`);
      }
      const incomingData = incoming.data ?? {};
      const newNode: FlexibleWorkflowNodeInput = {
        id,
        type: incoming.type,
        ...(hasValidPosition(incoming.position) ? { position: { ...incoming.position } } : {}),
        data: {
          label: incomingData.label?.trim() || id,
          ...(incomingData.nodeNumber !== undefined ? { nodeNumber: incomingData.nodeNumber } : {}),
          ...(incomingData.disabled !== undefined ? { disabled: incomingData.disabled } : {}),
          ...(incomingData.pinnedOutput !== undefined
            ? { pinnedOutput: structuredClone(incomingData.pinnedOutput) }
            : {}),
          ...(incomingData.note !== undefined ? { note: incomingData.note } : {}),
          ...(incomingData.showNoteOnCanvas !== undefined
            ? { showNoteOnCanvas: incomingData.showNoteOnCanvas }
            : {}),
          config: structuredClone(incomingData.config ?? {}),
        },
      };
      nodeIdxById.set(id, remainingNodes.length);
      remainingNodes.push(newNode);
      addedNodeIds.push(id);
    }
  }

  const usedEdgeIds = new Set<string>(
    remainingEdges.map((e) => e.id).filter((id): id is string => Boolean(id))
  );
  const addedEdgeIds: string[] = [];
  const updatedEdgeIds: string[] = [];

  for (const incomingEdge of patch.upsertEdges ?? []) {
    const explicitId =
      typeof incomingEdge.id === 'string' && incomingEdge.id.trim().length > 0
        ? incomingEdge.id.trim()
        : undefined;
    const matchIdx = explicitId
      ? remainingEdges.findIndex((e) => e.id === explicitId)
      : remainingEdges.findIndex(
          (e) =>
            e.source === incomingEdge.source &&
            e.target === incomingEdge.target &&
            (e.sourceHandle ?? null) === (incomingEdge.sourceHandle ?? null) &&
            (e.targetHandle ?? null) === (incomingEdge.targetHandle ?? null)
        );

    if (matchIdx >= 0) {
      const existing = remainingEdges[matchIdx];
      const nextId = explicitId ?? existing.id ?? generateUniqueEdgeId(incomingEdge, usedEdgeIds);
      usedEdgeIds.add(nextId);
      remainingEdges[matchIdx] = {
        ...existing,
        ...incomingEdge,
        id: nextId,
      };
      updatedEdgeIds.push(nextId);
    } else {
      const nextId = explicitId ?? generateUniqueEdgeId(incomingEdge, usedEdgeIds);
      usedEdgeIds.add(nextId);
      remainingEdges.push({
        ...incomingEdge,
        id: nextId,
      });
      addedEdgeIds.push(nextId);
    }
  }

  const normalized = normalizeFlexibleWorkflowGraph(
    { nodes: remainingNodes, edges: remainingEdges },
    { autoLayout: patch.autoLayout === true }
  );

  return {
    graph: normalized,
    addedNodeIds,
    updatedNodeIds,
    removedNodeIds,
    addedEdgeIds,
    updatedEdgeIds,
    removedEdgeIds,
    removedDanglingEdgeIds,
  };
}
