import { useNodes, useViewport, type Node } from '@xyflow/react';
import { CornerDownLeft, Repeat } from 'lucide-react';
import type { LoopScopeInfo } from '@api-ops/shared';
import type { CanvasNodeData, NodeRuntimeBadge } from './WorkflowNodeCard';

interface LoopBoundaryLayerProps {
  scopes: LoopScopeInfo[];
  nodeRuntime: Record<string, NodeRuntimeBadge>;
  visible: boolean;
}

export interface LoopColorTheme {
  name: string;
  boxIdle: string;
  cornerIdle: string;
  headerBadge: string;
  startText: string;
  endText: string;
  footerText: string;
  footerRule: string;
  endPill: string;
  startNodePill: string;
  endNodePill: string;
  startEndNodePill: string;
}

export const LOOP_COLOR_THEMES: LoopColorTheme[] = [
  // 0: Amber (Gold)
  {
    name: 'amber',
    boxIdle: 'border-amber-400/55 bg-amber-500/[0.045]',
    cornerIdle: 'border-amber-400/85',
    headerBadge: 'border-amber-400/55 bg-amber-500/20 text-amber-200',
    startText: 'text-amber-300',
    endText: 'text-emerald-300',
    footerText: 'text-amber-300/85',
    footerRule: 'border-amber-400/35',
    endPill: 'border-emerald-500/40 bg-slate-950/85 text-emerald-300',
    startNodePill: 'border-amber-300/80 bg-amber-400 text-slate-950',
    endNodePill: 'border-emerald-400/80 bg-emerald-400 text-slate-950',
    startEndNodePill: 'border-amber-300/80 bg-gradient-to-r from-amber-400 to-emerald-400 text-slate-950',
  },
  // 1: Fuchsia (Pink-Purple — distinct for Loop #2 or L1 Nested Loop)
  {
    name: 'fuchsia',
    boxIdle: 'border-fuchsia-400/60 bg-fuchsia-500/[0.055]',
    cornerIdle: 'border-fuchsia-400/90',
    headerBadge: 'border-fuchsia-400/60 bg-fuchsia-500/20 text-fuchsia-200',
    startText: 'text-fuchsia-300',
    endText: 'text-pink-200',
    footerText: 'text-fuchsia-300/90',
    footerRule: 'border-fuchsia-400/40',
    endPill: 'border-fuchsia-400/45 bg-slate-950/85 text-fuchsia-200',
    startNodePill: 'border-fuchsia-300/80 bg-fuchsia-400 text-slate-950',
    endNodePill: 'border-pink-300/80 bg-pink-400 text-slate-950',
    startEndNodePill: 'border-fuchsia-300/80 bg-gradient-to-r from-fuchsia-400 to-pink-400 text-slate-950',
  },
  // 2: Cyan (Teal-Blue — distinct for Loop #3 or L2 Nested Loop)
  {
    name: 'cyan',
    boxIdle: 'border-cyan-400/60 bg-cyan-500/[0.05]',
    cornerIdle: 'border-cyan-400/90',
    headerBadge: 'border-cyan-400/60 bg-cyan-500/20 text-cyan-200',
    startText: 'text-cyan-300',
    endText: 'text-teal-200',
    footerText: 'text-cyan-300/90',
    footerRule: 'border-cyan-400/40',
    endPill: 'border-cyan-400/45 bg-slate-950/85 text-cyan-200',
    startNodePill: 'border-cyan-300/80 bg-cyan-400 text-slate-950',
    endNodePill: 'border-teal-300/80 bg-teal-400 text-slate-950',
    startEndNodePill: 'border-cyan-300/80 bg-gradient-to-r from-cyan-400 to-teal-400 text-slate-950',
  },
  // 3: Violet (Indigo-Violet — Loop #4+)
  {
    name: 'violet',
    boxIdle: 'border-violet-400/60 bg-violet-500/[0.055]',
    cornerIdle: 'border-violet-400/90',
    headerBadge: 'border-violet-400/60 bg-violet-500/20 text-violet-200',
    startText: 'text-violet-300',
    endText: 'text-indigo-200',
    footerText: 'text-violet-300/90',
    footerRule: 'border-violet-400/40',
    endPill: 'border-violet-400/45 bg-slate-950/85 text-violet-200',
    startNodePill: 'border-violet-300/80 bg-violet-400 text-slate-950',
    endNodePill: 'border-indigo-300/80 bg-indigo-400 text-slate-950',
    startEndNodePill: 'border-violet-300/80 bg-gradient-to-r from-violet-400 to-indigo-400 text-slate-950',
  },
];

export function getLoopTheme(colorIndex: number | undefined): LoopColorTheme {
  const idx = Math.abs(colorIndex ?? 0) % LOOP_COLOR_THEMES.length;
  return LOOP_COLOR_THEMES[idx];
}

const DEFAULT_W = 256;
const DEFAULT_H = 136;

export function LoopBoundaryLayer({
  scopes,
  nodeRuntime,
  visible,
}: LoopBoundaryLayerProps) {
  const { x: vx, y: vy, zoom } = useViewport();
  const nodes = useNodes<Node<CanvasNodeData>>();

  if (!visible || scopes.length === 0) return null;

  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const scopeMap = new Map(scopes.map((s) => [s.loopNodeId, s]));
  const hasAnyNesting = scopes.some((s) => s.depth > 0);

  // Compute maximum descendant depth under each scope so outer loops pad generously around inner boxes
  const getMaxDescDepth = (id: string, seen = new Set<string>()): number => {
    const sc = scopeMap.get(id);
    if (!sc || seen.has(id)) return 0;
    seen.add(id);
    let maxD = sc.depth;
    for (const cid of sc.childLoopIds) {
      maxD = Math.max(maxD, getMaxDescDepth(cid, seen));
    }
    return maxD;
  };

  // Paint outer loops (depth 0) first, inner loops (depth 1+) cleanly on top
  const orderedScopes = [...scopes].sort((a, b) => a.depth - b.depth);

  return (
    <div
      className="pointer-events-none absolute inset-0 overflow-hidden"
      style={{ zIndex: 0 }}
      aria-hidden="true"
    >
      <div
        style={{
          transform: `translate(${vx}px, ${vy}px) scale(${zoom})`,
          transformOrigin: '0 0',
          position: 'relative',
          width: 0,
          height: 0,
        }}
      >
        {orderedScopes.map((scope) => {
          const loopNode = nodeMap.get(scope.loopNodeId);
          if (!loopNode) return null;

          const theme = getLoopTheme(scope.colorIndex);
          const bodyNodes = scope.bodyNodeIds
            .map((id) => nodeMap.get(id))
            .filter((n): n is NonNullable<typeof n> => Boolean(n));

          // Empty Loop placeholder guide
          if (bodyNodes.length === 0) {
            const lx = loopNode.position.x + (loopNode.measured?.width ?? DEFAULT_W) + 46;
            const ly = loopNode.position.y - 16;
            return (
              <div
                key={`loop-empty-${scope.loopNodeId}`}
                style={{ position: 'absolute', left: lx, top: ly, width: 280, height: 150 }}
                className={`flex flex-col items-center justify-center rounded-2xl border-2 border-dashed px-4 text-center ${theme.boxIdle}`}
              >
                <Repeat className={`mb-1.5 h-5 w-5 ${theme.startText}`} />
                <div className={`text-[11px] font-semibold ${theme.startText}`}>
                  Loop Scope: {scope.loopLabel}
                </div>
                <div className="mt-1 text-[10px] text-slate-400">
                  Connect the <span className={`font-semibold ${theme.startText}`}>Item</span> handle
                  to define loop start → end boundary
                </div>
              </div>
            );
          }

          let minX = Infinity;
          let minY = Infinity;
          let maxX = -Infinity;
          let maxY = -Infinity;
          for (const n of bodyNodes) {
            const w = n.measured?.width ?? DEFAULT_W;
            const h = n.measured?.height ?? DEFAULT_H;
            minX = Math.min(minX, n.position.x);
            minY = Math.min(minY, n.position.y);
            maxX = Math.max(maxX, n.position.x + w);
            maxY = Math.max(maxY, n.position.y + h);
          }

          const depthSpan = Math.max(0, getMaxDescDepth(scope.loopNodeId) - scope.depth);
          const padX = 32 + depthSpan * 38;
          const padTop = 54 + depthSpan * 54;
          const padBottom = 44 + depthSpan * 44;

          const boxX = minX - padX;
          const boxY = minY - padTop;
          const boxW = Math.max(330, maxX - minX + padX * 2);
          const boxH = Math.max(210, maxY - minY + padTop + padBottom);

          const startLabels = scope.startNodeIds
            .map((id) => nodeMap.get(id)?.data?.label ?? id)
            .slice(0, 2)
            .join(', ');
          const endLabels = scope.endNodeIds
            .map((id) => nodeMap.get(id)?.data?.label ?? id)
            .slice(0, 2)
            .join(', ');

          const loopRt = nodeRuntime[scope.loopNodeId];
          const anyBodyRunning = scope.directBodyNodeIds.some(
            (id) => nodeRuntime[id]?.status === 'running'
          );
          const isLoopActive = loopRt?.status === 'running' || anyBodyRunning;
          const isLoopDone =
            !isLoopActive &&
            (loopRt?.status === 'success' ||
              (scope.directBodyNodeIds.length > 0 &&
                scope.directBodyNodeIds.every((id) => nodeRuntime[id]?.status === 'success')));

          const depthLabel = hasAnyNesting
            ? scope.depth === 0
              ? 'L0 Outer · '
              : `L${scope.depth} Nested · `
            : '';

          return (
            <div
              key={`loop-box-${scope.loopNodeId}`}
              data-loop-boundary={scope.loopNodeId}
              data-loop-depth={scope.depth}
              data-loop-color={theme.name}
              style={{
                position: 'absolute',
                left: boxX,
                top: boxY,
                width: boxW,
                height: boxH,
              }}
              className={`rounded-2xl border-2 border-dashed transition-colors duration-300 ${
                isLoopActive
                  ? 'border-sky-400/90 bg-sky-500/[0.075] shadow-[0_0_38px_rgba(56,189,248,0.2)]'
                  : isLoopDone
                    ? `${theme.boxIdle} ring-1 ring-emerald-400/25`
                    : theme.boxIdle
              }`}
            >
              {/* Decorative corner brackets */}
              <span
                className={`absolute -left-0.5 -top-0.5 h-4 w-4 rounded-tl-2xl border-l-2 border-t-2 ${
                  isLoopActive ? 'border-sky-300' : theme.cornerIdle
                }`}
              />
              <span
                className={`absolute -right-0.5 -top-0.5 h-4 w-4 rounded-tr-2xl border-r-2 border-t-2 ${
                  isLoopActive ? 'border-sky-300' : theme.cornerIdle
                }`}
              />
              <span
                className={`absolute -bottom-0.5 -left-0.5 h-4 w-4 rounded-bl-2xl border-b-2 border-l-2 ${
                  isLoopActive ? 'border-sky-300' : theme.cornerIdle
                }`}
              />
              <span
                className={`absolute -bottom-0.5 -right-0.5 h-4 w-4 rounded-br-2xl border-b-2 border-r-2 ${
                  isLoopActive ? 'border-sky-300' : theme.cornerIdle
                }`}
              />

              {/* Top Header Bar: Depth + Loop Scope + Start -> End Range */}
              <div className="flex items-center justify-between gap-3 px-3.5 pt-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                      isLoopActive
                        ? 'border-sky-400/70 bg-sky-500/25 text-sky-100'
                        : theme.headerBadge
                    }`}
                  >
                    <Repeat className={`h-3 w-3 ${isLoopActive ? 'animate-spin' : ''}`} />
                    {depthLabel}
                    {scope.loopLabel}
                  </span>

                  <span className="truncate rounded-full border border-slate-700/80 bg-slate-950/80 px-2.5 py-0.5 text-[10px] text-slate-300">
                    <span className={`font-semibold ${theme.startText}`}>Start:</span> {startLabels}{' '}
                    <span className="mx-1 text-slate-500">→</span>
                    <span className={`font-semibold ${theme.endText}`}>End:</span> {endLabels}
                  </span>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {isLoopActive && loopRt?.progressText && (
                    <span className="rounded-full border border-sky-400/50 bg-sky-500/20 px-2 py-0.5 font-mono text-[10px] font-bold text-sky-200">
                      {loopRt.progressText}
                    </span>
                  )}
                  <span className="rounded-full border border-slate-700/80 bg-slate-950/80 px-2 py-0.5 text-[10px] font-semibold text-slate-300">
                    {bodyNodes.length} node{bodyNodes.length > 1 ? 's' : ''} ·{' '}
                    {scope.concurrency > 1 ? `Parallel x${scope.concurrency}` : 'Sequential'}
                  </span>
                </div>
              </div>

              {/* Bottom Return Line */}
              <div className="absolute inset-x-3.5 bottom-2 flex items-center justify-between gap-2">
                <div className={`flex items-center gap-1.5 text-[10px] font-medium ${theme.footerText}`}>
                  <CornerDownLeft className="h-3 w-3 shrink-0" />
                  <span>
                    {scope.depth > 0
                      ? 'Nested iteration repeats per sub-item · Done continues outer loop'
                      : 'Repeat per item inside boundary'}
                    {scope.depth === 0 && scope.doneNodeIds.length > 0
                      ? ' · Exits via Done when all rows finish'
                      : ''}
                  </span>
                </div>
                <div className={`h-px flex-1 border-b border-dashed ${theme.footerRule}`} />
                <span
                  className={`shrink-0 rounded-full border px-2 py-0.5 text-[9.5px] font-semibold ${theme.endPill}`}
                >
                  {scope.depth > 0 ? `End L${scope.depth} Sub-Loop ↩` : 'End of Loop Iteration ↩'}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
