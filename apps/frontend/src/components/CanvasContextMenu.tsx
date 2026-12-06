import { useEffect, useMemo, useRef } from 'react';
import type { Node } from '@xyflow/react';
import {
  ArrowRightLeft,
  Blocks,
  ClipboardPaste,
  Code2,
  Copy,
  CopyPlus,
  DatabaseZap,
  Eye,
  EyeOff,
  Frame,
  LayoutGrid,
  Maximize2,
  Play,
  Plus,
  Settings,
  StickyNote,
  Trash2,
} from 'lucide-react';
import type { CustomNodeDefinition } from '@api-ops/shared';
import type { CanvasNodeData } from './WorkflowNodeCard';

export type CanvasContextTarget =
  | { kind: 'pane'; flowPos: { x: number; y: number } }
  | { kind: 'node'; nodeId: string }
  | { kind: 'selection'; nodeIds: string[] }
  | { kind: 'edge'; edgeId: string; flowPos: { x: number; y: number } };

interface CanvasContextMenuProps {
  screenPos: { x: number; y: number };
  target: CanvasContextTarget;
  node?: Node<CanvasNodeData> | null;
  customNodeDef?: CustomNodeDefinition | null;
  groupableSelectedCount: number;
  hasCopiedNode: boolean;
  isLocked: boolean;
  onAddNodeAtPos: (flowPos: { x: number; y: number }, screenPos: { x: number; y: number }) => void;
  onAddStickyAtPos: (flowPos: { x: number; y: number }) => void;
  onAddSectionAtPos: (flowPos: { x: number; y: number }) => void;
  onPasteAtPos: (flowPos: { x: number; y: number }) => void;
  onAutoLayout: () => void;
  onFitView: () => void;
  onRunToNode: (nodeId: string) => void;
  onDuplicateNode: (nodeId: string) => void;
  onCopyNode: (nodeId: string) => void;
  onToggleMuteNode: (nodeId: string) => void;
  onDeleteNode: (nodeId: string) => void;
  onDeleteSelectedNodes: (nodeIds: string[]) => void;
  onGroupSelected: () => void;
  onWrapSelectedInSection: (nodeIds: string[]) => void;
  onOpenMapper: (nodeId: string) => void;
  onOpenSqlEditor: (nodeId: string) => void;
  onOpenCodeEditor: (nodeId: string) => void;
  onOpenComponentSubgraph: (customNodeId: string) => void;
  onInspectComponentSettings: (customNodeId: string) => void;
  onInsertNodeOnEdge: (
    edgeId: string,
    flowPos: { x: number; y: number },
    screenPos: { x: number; y: number }
  ) => void;
  onDeleteEdge: (edgeId: string) => void;
  onClose: () => void;
}

const MENU_W = 240;
const MENU_H = 310;

export function CanvasContextMenu({
  screenPos,
  target,
  node,
  customNodeDef,
  groupableSelectedCount,
  hasCopiedNode,
  isLocked,
  onAddNodeAtPos,
  onAddStickyAtPos,
  onAddSectionAtPos,
  onPasteAtPos,
  onAutoLayout,
  onFitView,
  onRunToNode,
  onDuplicateNode,
  onCopyNode,
  onToggleMuteNode,
  onDeleteNode,
  onDeleteSelectedNodes,
  onGroupSelected,
  onWrapSelectedInSection,
  onOpenMapper,
  onOpenSqlEditor,
  onOpenCodeEditor,
  onOpenComponentSubgraph,
  onInspectComponentSettings,
  onInsertNodeOnEdge,
  onDeleteEdge,
  onClose,
}: CanvasContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);

  const clampedPos = useMemo(() => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    return {
      x: Math.max(10, Math.min(screenPos.x, vw - MENU_W - 10)),
      y: Math.max(10, Math.min(screenPos.y, vh - MENU_H - 10)),
    };
  }, [screenPos]);

  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as globalThis.Node | null)) {
        onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  const run = (fn: () => void) => {
    onClose();
    fn();
  };

  const itemCls =
    'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-200 transition hover:bg-slate-800 hover:text-slate-50 disabled:cursor-not-allowed disabled:opacity-40';

  const isCompositeNode =
    node?.data.nodeType === 'custom_node' && customNodeDef?.kind === 'composite';

  return (
    <div
      ref={menuRef}
      style={{ left: clampedPos.x, top: clampedPos.y, width: MENU_W }}
      className="fixed z-[95] overflow-hidden rounded-xl border border-slate-700/90 bg-slate-900/95 p-1.5 shadow-2xl shadow-slate-950/90 backdrop-blur-md"
      onContextMenu={(e) => e.preventDefault()}
    >
      {target.kind === 'pane' && (
        <>
          <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
            Canvas Actions
          </div>
          <button
            type="button"
            disabled={isLocked}
            onClick={() => run(() => onAddNodeAtPos(target.flowPos, screenPos))}
            className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-semibold text-indigo-300 transition hover:bg-indigo-500/20 hover:text-indigo-100 disabled:opacity-40"
          >
            <span className="inline-flex items-center gap-2">
              <Plus className="h-3.5 w-3.5" /> Add Node / Component...
            </span>
            <span className="font-mono text-[10px] text-slate-500">Space</span>
          </button>
          <button
            type="button"
            disabled={isLocked}
            onClick={() => run(() => onAddStickyAtPos(target.flowPos))}
            className={itemCls}
          >
            <span className="inline-flex items-center gap-2">
              <StickyNote className="h-3.5 w-3.5 text-amber-400" /> Add Sticky Note Here
            </span>
          </button>
          <button
            type="button"
            disabled={isLocked}
            onClick={() => run(() => onAddSectionAtPos(target.flowPos))}
            className={itemCls}
          >
            <span className="inline-flex items-center gap-2">
              <Frame className="h-3.5 w-3.5 text-cyan-400" /> Add Section Frame Here
            </span>
          </button>
          {hasCopiedNode && (
            <button
              type="button"
              disabled={isLocked}
              onClick={() => run(() => onPasteAtPos(target.flowPos))}
              className={itemCls}
            >
              <span className="inline-flex items-center gap-2">
                <ClipboardPaste className="h-3.5 w-3.5 text-cyan-400" /> Paste Node Here
              </span>
              <span className="font-mono text-[10px] text-slate-500">Ctrl+V</span>
            </button>
          )}
          <div className="my-1 border-t border-slate-800" />
          <button
            type="button"
            disabled={isLocked}
            onClick={() => run(onAutoLayout)}
            className={itemCls}
          >
            <span className="inline-flex items-center gap-2">
              <LayoutGrid className="h-3.5 w-3.5 text-indigo-400" /> Auto Layout
            </span>
            <span className="font-mono text-[10px] text-slate-500">Shift+L</span>
          </button>
          <button type="button" onClick={() => run(onFitView)} className={itemCls}>
            <span className="inline-flex items-center gap-2">
              <Maximize2 className="h-3.5 w-3.5 text-slate-400" /> Fit View
            </span>
          </button>
        </>
      )}

      {target.kind === 'node' && node && (
        <>
          <div className="truncate px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            {node.data.nodeNumber ? `#${node.data.nodeNumber} ` : ''}
            {node.data.label}
          </div>

          {groupableSelectedCount >= 2 && node.selected && !isLocked && (
            <>
              <button
                type="button"
                onClick={() => run(onGroupSelected)}
                className="flex w-full items-center gap-2 rounded-lg bg-emerald-600/20 px-2.5 py-1.5 text-left text-xs font-bold text-emerald-300 transition hover:bg-emerald-600/35 hover:text-emerald-100"
              >
                <Blocks className="h-3.5 w-3.5" />
                Group into Component ({groupableSelectedCount})
              </button>
              <button
                type="button"
                onClick={() => run(() => onWrapSelectedInSection([]))}
                className="mt-0.5 flex w-full items-center gap-2 rounded-lg bg-cyan-600/15 px-2.5 py-1.5 text-left text-xs font-semibold text-cyan-200 transition hover:bg-cyan-600/30 hover:text-white"
              >
                <Frame className="h-3.5 w-3.5" />
                Wrap in Section Frame ({groupableSelectedCount})
              </button>
              <div className="my-1 border-t border-slate-800" />
            </>
          )}

          {isCompositeNode && customNodeDef && (
            <>
              <button
                type="button"
                onClick={() => run(() => onOpenComponentSubgraph(customNodeDef.id))}
                className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/20"
              >
                <span className="inline-flex items-center gap-2">
                  <Blocks className="h-3.5 w-3.5" /> Edit Subgraph Inside
                </span>
                <span className="font-mono text-[10px] text-slate-500">2x Click</span>
              </button>
              <button
                type="button"
                onClick={() => run(() => onInspectComponentSettings(customNodeDef.id))}
                className={itemCls}
              >
                <span className="inline-flex items-center gap-2">
                  <Settings className="h-3.5 w-3.5 text-slate-400" /> Component Settings
                </span>
              </button>
              <div className="my-1 border-t border-slate-800" />
            </>
          )}

          {node.data.nodeType === 'field_mapper' && (
            <button
              type="button"
              onClick={() => run(() => onOpenMapper(node.id))}
              className={itemCls}
            >
              <span className="inline-flex items-center gap-2">
                <ArrowRightLeft className="h-3.5 w-3.5 text-violet-400" /> Open Field Mapper
              </span>
            </button>
          )}

          {node.data.nodeType === 'sql_query' && (
            <button
              type="button"
              onClick={() => run(() => onOpenSqlEditor(node.id))}
              className={itemCls}
            >
              <span className="inline-flex items-center gap-2">
                <DatabaseZap className="h-3.5 w-3.5 text-cyan-400" /> Open SQL Editor & Preview
              </span>
            </button>
          )}

          {node.data.nodeType === 'code' && (
            <button
              type="button"
              onClick={() => run(() => onOpenCodeEditor(node.id))}
              className={itemCls}
            >
              <span className="inline-flex items-center gap-2">
                <Code2 className="h-3.5 w-3.5 text-yellow-400" /> Open Code Editor
              </span>
            </button>
          )}

          {node.data.nodeType !== 'sticky_note' &&
            node.data.nodeType !== 'component_input' &&
            node.data.nodeType !== 'component_output' && (
              <button
                type="button"
                onClick={() => run(() => onRunToNode(node.id))}
                className={itemCls}
              >
                <span className="inline-flex items-center gap-2">
                  <Play className="h-3.5 w-3.5 text-indigo-400" /> Run to This Node
                </span>
              </button>
            )}

          <button
            type="button"
            disabled={isLocked}
            onClick={() => run(() => onDuplicateNode(node.id))}
            className={itemCls}
          >
            <span className="inline-flex items-center gap-2">
              <CopyPlus className="h-3.5 w-3.5 text-slate-400" /> Duplicate
            </span>
            <span className="font-mono text-[10px] text-slate-500">Ctrl+D</span>
          </button>

          <button
            type="button"
            onClick={() => run(() => onCopyNode(node.id))}
            className={itemCls}
          >
            <span className="inline-flex items-center gap-2">
              <Copy className="h-3.5 w-3.5 text-slate-400" /> Copy
            </span>
            <span className="font-mono text-[10px] text-slate-500">Ctrl+C</span>
          </button>

          {node.data.nodeType !== 'sticky_note' && (
            <button
              type="button"
              disabled={isLocked}
              onClick={() => run(() => onToggleMuteNode(node.id))}
              className={itemCls}
            >
              <span className="inline-flex items-center gap-2">
                {node.data.disabled ? (
                  <>
                    <Eye className="h-3.5 w-3.5 text-amber-400" /> Unmute Node
                  </>
                ) : (
                  <>
                    <EyeOff className="h-3.5 w-3.5 text-amber-400" /> Mute / Bypass Node
                  </>
                )}
              </span>
            </button>
          )}

          <div className="my-1 border-t border-slate-800" />

          <button
            type="button"
            disabled={isLocked}
            onClick={() => run(() => onDeleteNode(node.id))}
            className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-rose-300 transition hover:bg-rose-500/20 hover:text-rose-100 disabled:opacity-40"
          >
            <span className="inline-flex items-center gap-2">
              <Trash2 className="h-3.5 w-3.5" /> Delete Node
            </span>
            <span className="font-mono text-[10px] text-rose-400/70">Del</span>
          </button>
        </>
      )}

      {target.kind === 'selection' && (
        <>
          <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Selected ({target.nodeIds.length} nodes)
          </div>
          {groupableSelectedCount >= 2 && !isLocked && (
            <button
              type="button"
              onClick={() => run(onGroupSelected)}
              className="flex w-full items-center gap-2 rounded-lg bg-emerald-600/20 px-2.5 py-1.5 text-left text-xs font-bold text-emerald-300 transition hover:bg-emerald-600/35 hover:text-emerald-100"
            >
              <Blocks className="h-3.5 w-3.5" />
              Group into Component ({groupableSelectedCount})
            </button>
          )}
          {!isLocked && target.nodeIds.length >= 1 && (
            <button
              type="button"
              onClick={() => run(() => onWrapSelectedInSection(target.nodeIds))}
              className="mt-0.5 flex w-full items-center gap-2 rounded-lg bg-cyan-600/15 px-2.5 py-1.5 text-left text-xs font-semibold text-cyan-200 transition hover:bg-cyan-600/30 hover:text-white"
            >
              <Frame className="h-3.5 w-3.5" />
              Wrap in Section Frame ({target.nodeIds.length})
            </button>
          )}
          <div className="my-1 border-t border-slate-800" />
          <button
            type="button"
            disabled={isLocked}
            onClick={() => run(() => onDeleteSelectedNodes(target.nodeIds))}
            className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-rose-300 transition hover:bg-rose-500/20 hover:text-rose-100 disabled:opacity-40"
          >
            <span className="inline-flex items-center gap-2">
              <Trash2 className="h-3.5 w-3.5" /> Delete Selected ({target.nodeIds.length})
            </span>
            <span className="font-mono text-[10px] text-rose-400/70">Del</span>
          </button>
        </>
      )}

      {target.kind === 'edge' && (
        <>
          <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Wire Actions
          </div>
          <button
            type="button"
            disabled={isLocked}
            onClick={() => run(() => onInsertNodeOnEdge(target.edgeId, target.flowPos, screenPos))}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-semibold text-indigo-300 transition hover:bg-indigo-500/20 hover:text-indigo-100 disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" /> Insert Node Between...
          </button>
          <div className="my-1 border-t border-slate-800" />
          <button
            type="button"
            disabled={isLocked}
            onClick={() => run(() => onDeleteEdge(target.edgeId))}
            className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-rose-300 transition hover:bg-rose-500/20 hover:text-rose-100 disabled:opacity-40"
          >
            <span className="inline-flex items-center gap-2">
              <Trash2 className="h-3.5 w-3.5" /> Delete Wire
            </span>
            <span className="font-mono text-[10px] text-rose-400/70">Del</span>
          </button>
        </>
      )}
    </div>
  );
}
