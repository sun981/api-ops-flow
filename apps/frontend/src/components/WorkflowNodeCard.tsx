import React from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import {
  ArrowRightLeft,
  CheckCircle2,
  Code2,
  FileSpreadsheet,
  FileText,
  GitBranch,
  Globe,
  Loader2,
  Merge,
  Play,
  Puzzle,
  Repeat,
  Table2,
  XCircle,
} from 'lucide-react';
import type { NodeType } from '@api-ops/shared';
import { getLoopTheme } from './LoopBoundaryLayer';

export interface NodeRuntimeBadge {
  status: 'idle' | 'running' | 'success' | 'failed';
  itemCount?: number;
  progressText?: string;
  dataPreview?: string;
  durationMs?: number;
  error?: string | null;
}

export interface CanvasNodeData extends Record<string, unknown> {
  label: string;
  nodeNumber?: number;
  nodeType: NodeType;
  config: Record<string, unknown>;
  runtime?: NodeRuntimeBadge;
  loopBadge?: 'start' | 'end' | 'start_end';
  loopColorIndex?: number;
  isHighlighted?: boolean;
  isLocked?: boolean;
  onRunToNode?: (nodeId: string) => void;
  onOpenMapper?: (nodeId: string) => void;
  onOpenCodeEditor?: (nodeId: string) => void;
}

export const NODE_META: Record<
  NodeType,
  {
    title: string;
    category: 'Input' | 'Transform' | 'Control' | 'Action' | 'Output';
    accent: string;
    badgeBg: string;
    border: string;
    icon: React.ComponentType<{ className?: string }>;
  }
> = {
  excel_input: {
    title: 'Excel / CSV Input',
    category: 'Input',
    accent: 'text-emerald-400',
    badgeBg: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    border: 'border-emerald-500/40',
    icon: FileSpreadsheet,
  },
  manual_form: {
    title: 'Manual Form Input',
    category: 'Input',
    accent: 'text-teal-400',
    badgeBg: 'bg-teal-500/15 text-teal-300 border-teal-500/30',
    border: 'border-teal-500/40',
    icon: FileText,
  },
  field_mapper: {
    title: 'Field Mapper',
    category: 'Transform',
    accent: 'text-violet-400',
    badgeBg: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
    border: 'border-violet-500/40',
    icon: ArrowRightLeft,
  },
  code: {
    title: 'Code (JS / Python)',
    category: 'Transform',
    accent: 'text-yellow-400',
    badgeBg: 'bg-yellow-500/15 text-yellow-300 border-yellow-500/30',
    border: 'border-yellow-500/40',
    icon: Code2,
  },
  custom_node: {
    title: 'Custom Node',
    category: 'Transform',
    accent: 'text-fuchsia-400',
    badgeBg: 'bg-fuchsia-500/15 text-fuchsia-300 border-fuchsia-500/30',
    border: 'border-fuchsia-500/40',
    icon: Puzzle,
  },
  loop: {
    title: 'Loop',
    category: 'Control',
    accent: 'text-amber-400',
    badgeBg: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    border: 'border-amber-500/40',
    icon: Repeat,
  },
  if_condition: {
    title: 'If Condition',
    category: 'Control',
    accent: 'text-orange-400',
    badgeBg: 'bg-orange-500/15 text-orange-300 border-orange-500/30',
    border: 'border-orange-500/40',
    icon: GitBranch,
  },
  merge: {
    title: 'Merge / Collect',
    category: 'Control',
    accent: 'text-cyan-400',
    badgeBg: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
    border: 'border-cyan-500/40',
    icon: Merge,
  },
  http_request: {
    title: 'HTTP Request',
    category: 'Action',
    accent: 'text-sky-400',
    badgeBg: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
    border: 'border-sky-500/40',
    icon: Globe,
  },
  export_excel: {
    title: 'Export Excel / CSV',
    category: 'Output',
    accent: 'text-pink-400',
    badgeBg: 'bg-pink-500/15 text-pink-300 border-pink-500/30',
    border: 'border-pink-500/40',
    icon: Table2,
  },
};

function getNodeSummary(type: NodeType, config: Record<string, unknown>): string {
  switch (type) {
    case 'excel_input': {
      const rows = Array.isArray(config.rows) ? config.rows.length : 0;
      const cols = Array.isArray(config.columns) ? config.columns.length : 0;
      const file = typeof config.fileName === 'string' && config.fileName ? config.fileName : 'No file yet';
      return `${rows} rows · ${cols} cols · ${file}`;
    }
    case 'manual_form': {
      const mode = config.mode === 'json' ? 'JSON' : 'Form';
      const fields = Array.isArray(config.fields) ? config.fields.length : 0;
      return mode === 'JSON' ? 'Raw JSON Payload' : `${fields} form field(s)`;
    }
    case 'field_mapper': {
      const targets = Array.isArray(config.targetFields)
        ? (config.targetFields as Array<{ included?: boolean }>).filter((f) => f.included !== false).length
        : 0;
      const mapped = Array.isArray(config.mappings)
        ? (config.mappings as Array<{ sourceColumn?: string; staticValue?: string; splitColumn?: string; concatColumns?: string[] }>).filter(
            (m) => m.sourceColumn || m.staticValue || m.splitColumn || (m.concatColumns?.length ?? 0) > 0
          ).length
        : 0;
      return `${mapped}/${targets} fields mapped`;
    }
    case 'code': {
      const lang = config.language === 'python' ? 'Python 3' : 'JavaScript';
      const mode = config.mode === 'per_item' ? 'Per Item' : 'All Items';
      return `${lang} · ${mode}`;
    }
    case 'custom_node': {
      const name = typeof config.customNodeName === 'string' && config.customNodeName
        ? config.customNodeName
        : String(config.customNodeId || 'Unbound');
      const paramsCount =
        config.params && typeof config.params === 'object'
          ? Object.keys(config.params as Record<string, unknown>).length
          : 0;
      return `${name}${paramsCount > 0 ? ` · ${paramsCount} param(s)` : ''}`;
    }
    case 'loop': {
      const delay = Number(config.delayMs ?? 0);
      const conc = Number(config.concurrency ?? 1);
      return `Concurrency ${conc} · Delay ${delay}ms`;
    }
    case 'if_condition': {
      const conds = Array.isArray(config.conditions) ? config.conditions.length : 0;
      return `${conds} rule(s) (${String(config.combinator ?? 'AND')})`;
    }
    case 'merge': {
      const extras = Array.isArray(config.extraFields) ? config.extraFields.length : 0;
      return `Collect results${extras > 0 ? ` + ${extras} fields` : ''}`;
    }
    case 'http_request': {
      const method = String(config.method ?? 'POST');
      const p = String(config.path ?? '/');
      return `${method} ${p}`;
    }
    case 'export_excel': {
      const fmt = String(config.format ?? 'xlsx').toUpperCase();
      const fn = String(config.fileName ?? 'report');
      return `${fn}.${fmt.toLowerCase()}`;
    }
  }
}

const METHOD_COLORS: Record<string, string> = {
  GET: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
  POST: 'bg-sky-500/20 text-sky-300 border-sky-500/40',
  PUT: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  PATCH: 'bg-purple-500/20 text-purple-300 border-purple-500/40',
  DELETE: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
};

export function WorkflowNodeCard({ id, data, selected }: NodeProps) {
  const nodeData = data as CanvasNodeData;
  const meta = NODE_META[nodeData.nodeType];
  const Icon = meta.icon;
  const summary = getNodeSummary(nodeData.nodeType, nodeData.config ?? {});
  const runtime = nodeData.runtime;

  const isInputOnly = nodeData.nodeType === 'excel_input' || nodeData.nodeType === 'manual_form';
  const isOutputOnly = nodeData.nodeType === 'export_excel';
  const isLoop = nodeData.nodeType === 'loop';
  const isIf = nodeData.nodeType === 'if_condition';

  const statusRing = nodeData.isHighlighted
    ? 'ring-2 ring-cyan-400 shadow-2xl shadow-cyan-500/45 border-cyan-300 scale-[1.02]'
    : runtime?.status === 'running'
      ? 'ring-2 ring-sky-400 shadow-xl shadow-sky-500/35 border-sky-400'
      : runtime?.status === 'success'
        ? 'ring-2 ring-emerald-500/70'
        : runtime?.status === 'failed'
          ? 'ring-2 ring-rose-500/80'
          : selected
            ? 'ring-2 ring-indigo-400 shadow-lg shadow-indigo-500/20'
            : '';

  return (
    <div
      className={`group relative w-64 rounded-xl border bg-slate-900/95 text-slate-100 shadow-md transition-all ${meta.border} ${statusRing}`}
    >
      {nodeData.isHighlighted && (
        <span className="absolute -top-2.5 right-3 z-10 inline-flex items-center gap-1 rounded-full bg-cyan-400 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-slate-950 shadow-lg shadow-cyan-500/40">
          ✦ Referenced
        </span>
      )}
      {nodeData.loopBadge && (() => {
        const lt = getLoopTheme(nodeData.loopColorIndex);
        const pillCls =
          nodeData.loopBadge === 'start'
            ? lt.startNodePill
            : nodeData.loopBadge === 'end'
              ? lt.endNodePill
              : lt.startEndNodePill;
        return (
          <span
            className={`absolute -top-2.5 left-3 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider shadow-md ${pillCls}`}
          >
            {nodeData.loopBadge === 'start'
              ? '▶ Loop Start'
              : nodeData.loopBadge === 'end'
                ? '↩ Loop End'
                : '▶ Loop Start · End ↩'}
          </span>
        );
      })()}
      {runtime?.status === 'running' && (
        <span className="absolute -top-2.5 right-3 inline-flex items-center gap-1 rounded-full bg-sky-500 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-slate-950 shadow-lg shadow-sky-500/40">
          <span className="h-1.5 w-1.5 animate-ping rounded-full bg-slate-950" />
          Running
        </span>
      )}
      {/* Target Handle */}
      {!isInputOnly && (
        <Handle
          type="target"
          position={Position.Left}
          className="!h-3 !w-3 !border-2 !border-slate-900 !bg-slate-400 hover:!bg-indigo-400"
        />
      )}

      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-800 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <div className={`relative flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${meta.badgeBg}`}>
            <Icon className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              {nodeData.nodeNumber !== undefined && (
                <span
                  title={`Step #${nodeData.nodeNumber} in execution flow (shorthand: {{#${nodeData.nodeNumber}.field}})`}
                  className="shrink-0 rounded bg-slate-800 px-1.5 py-0.2 font-mono text-[10px] font-bold text-indigo-300 ring-1 ring-slate-700"
                >
                  #{nodeData.nodeNumber}
                </span>
              )}
              <span className="truncate text-xs font-semibold text-slate-100">{nodeData.label}</span>
            </div>
            <div className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
              {meta.title}
            </div>
          </div>
        </div>

        {/* Status / Quick Run button */}
        <div className="flex shrink-0 items-center gap-1">
          {runtime?.status === 'running' && <Loader2 className="h-4 w-4 animate-spin text-sky-400" />}
          {runtime?.status === 'success' && <CheckCircle2 className="h-4 w-4 text-emerald-400" />}
          {runtime?.status === 'failed' && <XCircle className="h-4 w-4 text-rose-400" />}

          {nodeData.onRunToNode && (
            <button
              type="button"
              title="Run up to this node (Debug)"
              onClick={(e) => {
                e.stopPropagation();
                nodeData.onRunToNode?.(id);
              }}
              className="rounded-md p-1 text-slate-400 opacity-70 transition hover:bg-slate-800 hover:text-indigo-300 hover:opacity-100"
            >
              <Play className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Body */}
      <div className="space-y-2 px-3 py-2.5">
        <div className="flex items-center gap-1.5 text-[11px] text-slate-300">
          {nodeData.nodeType === 'http_request' && (
            <span
              className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                METHOD_COLORS[String(nodeData.config?.method ?? 'POST')] ?? METHOD_COLORS.POST
              }`}
            >
              {String(nodeData.config?.method ?? 'POST')}
            </span>
          )}
          <span className="truncate font-mono text-[11px] text-slate-300">
            {nodeData.nodeType === 'http_request' ? String(nodeData.config?.path ?? '/') : summary}
          </span>
        </div>

        {nodeData.nodeType === 'field_mapper' && nodeData.onOpenMapper && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              nodeData.onOpenMapper?.(id);
            }}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-violet-500/40 bg-violet-500/15 px-2 py-1 text-[11px] font-medium text-violet-200 transition hover:bg-violet-500/25"
          >
            <ArrowRightLeft className="h-3 w-3" />
            Open Drag & Drop Mapper
          </button>
        )}

        {nodeData.nodeType === 'code' && nodeData.onOpenCodeEditor && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              nodeData.onOpenCodeEditor?.(id);
            }}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-yellow-500/40 bg-yellow-500/15 px-2 py-1 text-[11px] font-medium text-yellow-200 transition hover:bg-yellow-500/25"
          >
            <Code2 className="h-3 w-3" />
            Open Code Editor ({nodeData.config?.language === 'python' ? 'PY' : 'JS'})
          </button>
        )}

        {runtime && runtime.status !== 'idle' && (
          <div className="space-y-0.5 rounded-md border border-slate-800 bg-slate-950/90 px-2 py-1 text-[10px]">
            <div className="flex items-center justify-between gap-1">
              <span
                className={`truncate font-medium ${
                  runtime.status === 'running'
                    ? 'text-sky-300'
                    : runtime.status === 'failed'
                      ? 'text-rose-300'
                      : 'text-emerald-300'
                }`}
              >
                {runtime.progressText ??
                  (runtime.itemCount !== undefined ? `${runtime.itemCount} item(s)` : runtime.status)}
              </span>
              {runtime.durationMs !== undefined && (
                <span className="shrink-0 font-mono text-[9px] text-slate-500">
                  {runtime.durationMs}ms
                </span>
              )}
            </div>
            {(runtime.dataPreview || runtime.error) && (
              <div
                className={`truncate font-mono text-[10px] ${
                  runtime.error ? 'text-rose-400' : 'text-slate-400'
                }`}
                title={runtime.error ?? runtime.dataPreview}
              >
                {runtime.error ?? runtime.dataPreview}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Source Handles */}
      {isLoop ? (
        <>
          <Handle
            id="item"
            type="source"
            position={Position.Right}
            style={{ top: '34%' }}
            className="!h-3 !w-3 !border-2 !border-slate-900 !bg-amber-400"
          />
          <span className="pointer-events-none absolute right-2.5 top-[27%] text-[9px] font-semibold uppercase text-amber-300">
            Item
          </span>
          <Handle
            id="done"
            type="source"
            position={Position.Right}
            style={{ top: '76%' }}
            className="!h-3 !w-3 !border-2 !border-slate-900 !bg-emerald-400"
          />
          <span className="pointer-events-none absolute right-2.5 top-[69%] text-[9px] font-semibold uppercase text-emerald-300">
            Done
          </span>
        </>
      ) : isIf ? (
        <>
          <Handle
            id="true"
            type="source"
            position={Position.Right}
            style={{ top: '34%' }}
            className="!h-3 !w-3 !border-2 !border-slate-900 !bg-emerald-400"
          />
          <span className="pointer-events-none absolute right-2.5 top-[27%] text-[9px] font-semibold uppercase text-emerald-300">
            True
          </span>
          <Handle
            id="false"
            type="source"
            position={Position.Right}
            style={{ top: '76%' }}
            className="!h-3 !w-3 !border-2 !border-slate-900 !bg-rose-400"
          />
          <span className="pointer-events-none absolute right-2.5 top-[69%] text-[9px] font-semibold uppercase text-rose-300">
            False
          </span>
        </>
      ) : !isOutputOnly ? (
        <Handle
          type="source"
          position={Position.Right}
          className="!h-3 !w-3 !border-2 !border-slate-900 !bg-indigo-400"
        />
      ) : null}
    </div>
  );
}
