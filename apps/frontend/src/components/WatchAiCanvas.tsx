import { useEffect, useMemo } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  MarkerType,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type Node,
  type NodeTypes,
} from '@xyflow/react';
import type { DiffOverlayGraph, NodeType, WorkflowChangeDraft } from '@api-ops/shared';
import { Bot, Eye, GitCompare, X } from 'lucide-react';
import type { CanvasNodeData } from './WorkflowNodeCard';
import { useTheme } from '../theme/ThemeProvider';

const EDGE_STATUS_COLORS = { added: '#34d399', removed: '#fb7185' } as const;

interface WatchAiCanvasProps {
  overlay: DiffOverlayGraph;
  draft: WorkflowChangeDraft;
  pulseIds: Set<string>;
  fitToken: number;
  nodeTypes: NodeTypes;
  pendingDrafts: WorkflowChangeDraft[];
  onSelectDraft: (draftId: string) => void;
  onNodeClick: (nodeId: string) => void;
  onReview: () => void;
  onStop: () => void;
}

function FitOnToken({ token }: { token: number }) {
  const rf = useReactFlow();
  useEffect(() => {
    if (token === 0) return;
    const t = window.setTimeout(() => rf.fitView({ padding: 0.18, duration: 260 }), 60);
    return () => window.clearTimeout(t);
  }, [rf, token]);
  return null;
}

/**
 * Read-only canvas that renders the followed AI draft as a colored diff overlay
 * (green added, amber modified, faded red removed). The real workflow canvas stays mounted
 * underneath, untouched; this layer covers it while Watch AI is on.
 */
export function WatchAiCanvas({
  overlay,
  draft,
  pulseIds,
  fitToken,
  nodeTypes,
  pendingDrafts,
  onSelectDraft,
  onNodeClick,
  onReview,
  onStop,
}: WatchAiCanvasProps) {
  const { tokens } = useTheme();
  const bgVariant =
    tokens.canvas.gridVariant === 'lines'
      ? BackgroundVariant.Lines
      : tokens.canvas.gridVariant === 'cross'
        ? BackgroundVariant.Cross
        : BackgroundVariant.Dots;

  const nodes = useMemo<Node<CanvasNodeData>[]>(
    () =>
      overlay.graph.nodes.map((n) => {
        const status = overlay.nodeStatus[n.id] ?? 'unchanged';
        return {
          id: n.id,
          type: n.type === 'sticky_note' ? 'stickyNote' : 'workflowNode',
          position: n.position,
          draggable: false,
          connectable: false,
          deletable: false,
          data: {
            ...(n.data as Record<string, unknown>),
            label: n.data.label,
            nodeType: n.type as NodeType,
            config: (n.data.config ?? {}) as Record<string, unknown>,
            isLocked: true,
            diffStatus: status,
            diffPulse: pulseIds.has(n.id),
          },
        };
      }),
    [overlay, pulseIds]
  );

  const edges = useMemo<Edge[]>(
    () =>
      overlay.graph.edges.map((e) => {
        const status = overlay.edgeStatus[e.id] ?? 'unchanged';
        const color =
          status === 'added'
            ? EDGE_STATUS_COLORS.added
            : status === 'removed'
              ? EDGE_STATUS_COLORS.removed
              : tokens.canvas.edgeDiffUnchanged;
        return {
          id: e.id,
          source: e.source,
          target: e.target,
          sourceHandle: e.sourceHandle ?? undefined,
          targetHandle: e.targetHandle ?? undefined,
          animated: status === 'added',
          deletable: false,
          markerEnd: { type: MarkerType.ArrowClosed, color },
          style: {
            stroke: color,
            strokeWidth: status === 'unchanged' ? 1.5 : 2.5,
            strokeDasharray: status === 'unchanged' ? undefined : '6 4',
            opacity: status === 'removed' ? 0.7 : 1,
          },
        };
      }),
    [overlay, tokens.canvas.edgeDiffUnchanged]
  );

  const stats = draft.diff?.stats;

  return (
    <div className="absolute inset-0 z-20 flex flex-col bg-slate-950">
      <div className="flex flex-wrap items-center gap-2 border-b border-violet-500/50 bg-violet-950/90 px-3 py-2 text-xs text-violet-100">
        <Eye className="h-4 w-4 shrink-0 text-violet-300" />
        <span className="font-bold">
          Watching AI draft · rev {draft.draftRevision}
          {stats ? ` · +${stats.addedNodes} ~${stats.modifiedNodes} −${stats.removedNodes}` : ''}
        </span>
        {draft.aiSummary && (
          <span className="inline-flex min-w-0 max-w-xl items-center gap-1 truncate text-violet-200/90">
            <Bot className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{draft.aiSummary}</span>
          </span>
        )}
        {draft.invalidationReasons.length > 0 && (
          <span className="truncate text-amber-300">⚠ {draft.invalidationReasons.join('; ')}</span>
        )}
        <span className="flex-1" />
        {pendingDrafts.length > 1 && (
          <select
            value={draft.id}
            onChange={(e) => onSelectDraft(e.target.value)}
            className="rounded-md border border-violet-500/40 bg-slate-900 px-2 py-0.5 text-[11px] text-violet-100"
          >
            {pendingDrafts.map((d) => (
              <option key={d.id} value={d.id}>
                Draft rev #{d.draftRevision} · {new Date(d.updatedAt).toLocaleTimeString()}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          onClick={onReview}
          className="inline-flex shrink-0 items-center gap-1 rounded-md bg-violet-400 px-2 py-0.5 text-[11px] font-extrabold text-slate-950 hover:bg-violet-300"
        >
          <GitCompare className="h-3 w-3" />
          Review / Approve
        </button>
        <button
          type="button"
          onClick={onStop}
          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-violet-400/50 px-2 py-0.5 text-[11px] font-bold hover:bg-violet-900"
        >
          <X className="h-3 w-3" />
          Stop watching
        </button>
      </div>
      <div className="relative min-h-0 flex-1">
        <ReactFlowProvider>
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            nodesDraggable={false}
            nodesConnectable={false}
            elementsSelectable
            deleteKeyCode={null}
            selectionKeyCode={null}
            multiSelectionKeyCode={null}
            fitView
            minZoom={0.1}
            onNodeClick={(_e, node) => onNodeClick(node.id)}
            proOptions={{ hideAttribution: true }}
            colorMode={tokens.mode}
          >
            <FitOnToken token={fitToken} />
            {tokens.canvas.gridVariant !== 'none' && (
              <Background variant={bgVariant} gap={18} size={1} color={tokens.canvas.gridDot} />
            )}
            <Controls showInteractive={false} />
          </ReactFlow>
        </ReactFlowProvider>
      </div>
    </div>
  );
}
