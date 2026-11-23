import type { Edge, Node } from '@xyflow/react';
import { analyzeLoopScopes, type LoopScopeInfo } from '@api-ops/shared';
import type { CanvasNodeData } from '../components/WorkflowNodeCard';

const DEFAULT_NODE_W = 264;
const DEFAULT_NODE_H = 148;
const STEP_X = 355;
const STEP_Y = 205;
const LOOP_ENTRY_EXTRA_X = 54;
const NESTED_LOOP_EXTRA_X = 48;

function snap(v: number): number {
  return Math.round(v / 10) * 10;
}

/**
 * Waterfall + Nested-Loop-Aware Layered DAG Auto-Layout:
 * 1. Top-level Loop `done` branches start a clean new horizontal Waterfall Tier BELOW
 *    the Loop Boundary box (so `Loop 1 -> Done -> Code -> If -> Loop 2 -> Done -> Export`
 *    flows neatly in compact top-to-bottom bands without becoming 5,000px wide!).
 * 2. Nested Loops (`L1` inside `L0`) reserve generous padding around the inner box so outer
 *    headers/borders never collide with inner boxes, and keep the inner Loop's `done` chain
 *    neatly below the inner box while remaining cleanly enclosed inside the outer Loop box.
 * 3. Guarantees zero overlapping nodes across every tier and handles isolated orphan nodes.
 */
export function autoLayoutNodes(
  nodes: Node<CanvasNodeData>[],
  edges: Edge[]
): Node<CanvasNodeData>[] {
  if (nodes.length === 0) return nodes;

  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const scopes = analyzeLoopScopes(
    nodes.map((n) => ({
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

  const validEdges = edges.filter(
    (e) => nodeMap.has(e.source) && nodeMap.has(e.target) && e.source !== e.target
  );

  // Adjacency lists
  const outEdges = new Map<string, Edge[]>();
  const inEdges = new Map<string, Edge[]>();
  for (const n of nodes) {
    outEdges.set(n.id, []);
    inEdges.set(n.id, []);
  }
  for (const e of validEdges) {
    outEdges.get(e.source)!.push(e);
    inEdges.get(e.target)!.push(e);
  }

  // Isolate truly disconnected orphan nodes
  const isolatedIds = new Set(
    nodes
      .filter((n) => (inEdges.get(n.id)?.length ?? 0) === 0 && (outEdges.get(n.id)?.length ?? 0) === 0)
      .map((n) => n.id)
  );
  const hasConnected = nodes.length > isolatedIds.size;
  const connectedNodes = nodes.filter((n) => !(hasConnected && isolatedIds.has(n.id)));

  // Step 1: Assign Waterfall Tier (0, 1, 2...) for top-level Loop `done` exits
  // Every top-level Loop (parentLoopId === null) bumps its `done` subgraph to tier + 1.
  const tier = new Map<string, number>();
  for (const n of connectedNodes) tier.set(n.id, 0);

  const topLoops = scopes.filter((s) => s.parentLoopId === null);
  let changed = true;
  let guard = 0;
  while (changed && guard < 12) {
    changed = false;
    guard++;
    for (const s of topLoops) {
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

    // Identify nested-loop inner `done` nodes (stay inside parent loop, positioned below inner loop box!)
    const nestedLoopsInTier = scopes
      .filter((s) => s.parentLoopId !== null && tierSet.has(s.loopNodeId))
      .sort((a, b) => b.depth - a.depth);
    const innerDoneOwner = new Map<string, LoopScopeInfo>();
    for (const ns of nestedLoopsInTier) {
      for (const dId of ns.doneNodeIds) {
        if (tierSet.has(dId)) innerDoneOwner.set(dId, ns);
      }
    }

    // Compute starting X for this tier: align gracefully with the parent Loop's Done exit if tier > 0!
    let baseX = 60;
    if (t > 0) {
      const feedingLoopEdges = validEdges.filter(
        (e) => !tierSet.has(e.source) && tierSet.has(e.target) && e.sourceHandle === 'done'
      );
      if (feedingLoopEdges.length > 0) {
        const srcX = posX.get(feedingLoopEdges[0].source) ?? 60;
        // Indent gently right of the Loop's left edge, capped so wide tier-1 chains stay compact
        baseX = Math.min(srcX + 180, 420);
      }
    }

    // Compute column X positions inside this tier (adding extra padding after any Loop column)
    const maxCol = Math.max(0, ...Array.from(col.values()));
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
      curX += STEP_X + (loopCols.get(c) ?? 0);
    }

    // Helper for collision-free vertical column placement
    const placeColumn = (ids: string[], desiredMap: Map<string, number>) => {
      const sorted = [...ids].sort((a, b) => {
        const da = desiredMap.get(a) ?? 0;
        const db = desiredMap.get(b) ?? 0;
        if (Math.abs(da - db) > 1) return da - db;
        return (nodeMap.get(a)?.position.y ?? 0) - (nodeMap.get(b)?.position.y ?? 0);
      });

      const placed: number[] = [];
      for (let i = 0; i < sorted.length; i++) {
        const desired = desiredMap.get(sorted[i]) ?? currentTierTopY + i * STEP_Y;
        if (i === 0) {
          placed.push(desired);
        } else {
          const prevNode = nodeMap.get(sorted[i - 1]);
          const prevH = prevNode?.measured?.height ?? DEFAULT_NODE_H;
          const minGap = Math.max(STEP_Y, prevH + 56);
          placed.push(Math.max(desired, placed[i - 1] + minGap));
        }
      }

      if (sorted.length > 1) {
        const desiredAvg =
          sorted.reduce((acc, id) => acc + (desiredMap.get(id) ?? 0), 0) / sorted.length;
        const placedAvg = (placed[0] + placed[placed.length - 1]) / 2;
        const shift = desiredAvg - placedAvg;
        for (let i = 0; i < placed.length; i++) placed[i] += shift;
      }

      for (let i = 0; i < sorted.length; i++) {
        posY.set(sorted[i], placed[i]);
      }
    };

    // Layout main nodes of this tier (excluding nested-loop inner `done` nodes for a moment)
    const mainTierIds = topo.filter((id) => !innerDoneOwner.has(id));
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
      const desired = new Map<string, number>();
      ids.forEach((id, idx) => {
        const parents = (tIn.get(id) ?? []).filter((e) => posY.has(e.source));
        if (parents.length === 0) {
          desired.set(id, currentTierTopY + idx * STEP_Y);
        } else {
          let sumY = 0;
          for (const e of parents) {
            const py = posY.get(e.source) ?? currentTierTopY;
            let bias = 0;
            if (e.sourceHandle === 'true') bias = -STEP_Y * 0.52;
            else if (e.sourceHandle === 'false') bias = STEP_Y * 0.52;
            else if (e.sourceHandle === 'item') bias = -10;
            sumY += py + bias;
          }
          desired.set(id, sumY / parents.length);
        }
      });
      placeColumn(ids, desired);
      for (const id of ids) posX.set(id, colX.get(c) ?? baseX + c * STEP_X);
    }

    // Now layout nested-loop inner `done` nodes cleanly BELOW their inner Loop Box (still inside outer Loop!)
    for (const ns of nestedLoopsInTier) {
      const dIds = ns.doneNodeIds.filter((id) => tierSet.has(id));
      if (dIds.length === 0) continue;
      let innerBottom = (posY.get(ns.loopNodeId) ?? currentTierTopY) + DEFAULT_NODE_H;
      for (const bId of ns.bodyNodeIds) {
        const by = posY.get(bId);
        if (by !== undefined) {
          const bh = nodeMap.get(bId)?.measured?.height ?? DEFAULT_NODE_H;
          innerBottom = Math.max(innerBottom, by + bh + 54);
        }
      }
      const doneStartY = innerBottom + 44;
      const dCols = new Map<number, string[]>();
      for (const id of dIds) {
        const c = col.get(id) ?? (col.get(ns.loopNodeId) ?? 0) + 1;
        const arr = dCols.get(c) ?? [];
        arr.push(id);
        dCols.set(c, arr);
      }
      for (const [c, ids] of Array.from(dCols.entries()).sort((a, b) => a[0] - b[0])) {
        const desired = new Map<string, number>();
        ids.forEach((id, idx) => desired.set(id, doneStartY + idx * STEP_Y));
        placeColumn(ids, desired);
        for (const id of ids) posX.set(id, colX.get(c) ?? baseX + c * STEP_X);
      }
    }

    // Shift entire tier down if any node crept above `currentTierTopY` (plus Loop top padding!)
    let tierMinVisualY = Infinity;
    let tierMaxVisualY = -Infinity;
    for (const n of tierNodes) {
      const y = posY.get(n.id) ?? currentTierTopY;
      const h = n.measured?.height ?? DEFAULT_NODE_H;
      tierMinVisualY = Math.min(tierMinVisualY, y);
      tierMaxVisualY = Math.max(tierMaxVisualY, y + h);
    }

    // Account for top-level Loop boundary padding in this tier
    let extraTopPad = 0;
    let extraBottomPad = 0;
    for (const s of scopes) {
      if (tierSet.has(s.loopNodeId) && s.parentLoopId === null && s.bodyNodeIds.length > 0) {
        const span = Math.max(0, getMaxDescDepth(s.loopNodeId) - s.depth);
        extraTopPad = Math.max(extraTopPad, 54 + span * 54);
        extraBottomPad = Math.max(extraBottomPad, 44 + span * 44);
      }
    }

    const neededTop = currentTierTopY + extraTopPad;
    const shiftDown = tierMinVisualY < neededTop ? neededTop - tierMinVisualY : 0;
    if (shiftDown !== 0) {
      for (const n of tierNodes) {
        posY.set(n.id, (posY.get(n.id) ?? currentTierTopY) + shiftDown);
      }
      tierMaxVisualY += shiftDown;
    }

    // Advance next tier's Y strictly below this tier's bottom (including Loop boundary bottom padding)
    currentTierTopY = tierMaxVisualY + extraBottomPad + 76;
  }

  // Place isolated orphan nodes neatly below all connected tiers
  if (hasConnected && isolatedIds.size > 0) {
    let idx = 0;
    for (const id of isolatedIds) {
      posX.set(id, 60 + idx * (DEFAULT_NODE_W + 60));
      posY.set(id, currentTierTopY + 30);
      idx++;
    }
  }

  // Normalize X so minX starts cleanly at 60
  let minX = Infinity;
  for (const n of nodes) {
    const x = posX.get(n.id) ?? n.position.x;
    if (x < minX) minX = x;
  }
  const offsetX = Number.isFinite(minX) ? 60 - minX : 0;

  return nodes.map((n) => ({
    ...n,
    position: {
      x: snap((posX.get(n.id) ?? n.position.x) + offsetX),
      y: snap(posY.get(n.id) ?? n.position.y),
    },
  }));
}
