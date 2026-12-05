import React, { useEffect } from 'react';
import { Handle, Position, useUpdateNodeInternals, type NodeProps } from '@xyflow/react';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowRightLeft,
  ArrowUpFromLine,
  Blocks,
  BookOpen,
  Bot,
  CheckCircle2,
  Code2,
  Database,
  DatabaseZap,
  Download,
  EyeOff,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  GitBranch,
  GitFork,
  Globe,
  Loader2,
  Merge,
  MessageSquare,
  Pin,
  Play,
  Puzzle,
  Repeat,
  SlidersHorizontal,
  StickyNote,
  Table2,
  Timer,
  XCircle,
} from 'lucide-react';
import type {
  ComponentInputConfig,
  ComponentOutputConfig,
  ComponentPort,
  CustomNodeDefinition,
  FieldMapperConfig,
  FieldMapperInputPort,
  GraphValidationIssue,
  NodeCommentSummary,
  NodeType,
  SqlQueryConfig,
  SqlQueryInputPort,
  SwitchConfig,
  DiffOverlayStatus,
} from '@api-ops/shared';
import { api } from '../api/client';
import { getLoopTheme } from './LoopBoundaryLayer';
import { MarkdownViewer } from './MarkdownViewer';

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
  disabled?: boolean;
  pinnedOutput?: unknown;
  note?: string;
  showNoteOnCanvas?: boolean;
  showAllNotesOnCanvas?: boolean;
  commentSummary?: NodeCommentSummary;
  config: Record<string, unknown>;
  customNodeDef?: CustomNodeDefinition | null;
  runtime?: NodeRuntimeBadge;
  exportDownload?: { url: string; fileName: string } | null;
  validationIssues?: GraphValidationIssue[];
  loopBadge?: 'start' | 'end' | 'start_end';
  loopColorIndex?: number;
  isHighlighted?: boolean;
  isLocked?: boolean;
  onRunToNode?: (nodeId: string) => void;
  onOpenNodeComments?: (nodeId: string) => void;
  /** Watch AI overlay: how this node differs in the followed AI draft. */
  diffStatus?: DiffOverlayStatus;
  /** Watch AI overlay: briefly pulse nodes changed in the latest draft revision. */
  diffPulse?: boolean;
  onOpenWikiPeek?: (wikiPageId: string) => void;
  onOpenMapper?: (nodeId: string) => void;
  onOpenSqlEditor?: (nodeId: string) => void;
  onOpenCodeEditor?: (nodeId: string) => void;
  onOpenComponentSubgraph?: (customNodeId: string) => void;
  onInlineUpdateConfig?: (nodeId: string, config: Record<string, unknown>) => void;
  onNotify?: (message: string) => void;
  onDeleteSelf?: (nodeId: string) => void;
  onDuplicateSelf?: (nodeId: string) => void;
  onJumpToNodeNumber?: (nodeNumber: number) => void;
  onFitSectionToNodes?: (nodeId: string) => void;
  nodeLabelByNumber?: Record<number, string>;
  sectionNodeCount?: number;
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
  sql_query: {
    title: 'SQL Query',
    category: 'Transform',
    accent: 'text-cyan-400',
    badgeBg: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/35',
    border: 'border-cyan-500/45',
    icon: DatabaseZap,
  },
  set_fields: {
    title: 'Set / Edit Fields',
    category: 'Transform',
    accent: 'text-indigo-400',
    badgeBg: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
    border: 'border-indigo-500/40',
    icon: SlidersHorizontal,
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
    title: 'Custom / Component',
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
  switch: {
    title: 'Switch Router',
    category: 'Control',
    accent: 'text-amber-300',
    badgeBg: 'bg-amber-500/15 text-amber-200 border-amber-500/35',
    border: 'border-amber-500/40',
    icon: GitFork,
  },
  wait: {
    title: 'Wait / Delay',
    category: 'Control',
    accent: 'text-slate-300',
    badgeBg: 'bg-slate-600/20 text-slate-200 border-slate-500/35',
    border: 'border-slate-500/40',
    icon: Timer,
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
  db_operation: {
    title: 'Database Operation',
    category: 'Action',
    accent: 'text-emerald-400',
    badgeBg: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35',
    border: 'border-emerald-500/45',
    icon: Database,
  },
  export_excel: {
    title: 'Export Excel / CSV',
    category: 'Output',
    accent: 'text-pink-400',
    badgeBg: 'bg-pink-500/15 text-pink-300 border-pink-500/30',
    border: 'border-pink-500/40',
    icon: Table2,
  },
  sticky_note: {
    title: 'Sticky Note',
    category: 'Output',
    accent: 'text-amber-300',
    badgeBg: 'bg-amber-500/15 text-amber-200 border-amber-500/35',
    border: 'border-amber-400/50',
    icon: StickyNote,
  },
  component_input: {
    title: 'Component Input',
    category: 'Input',
    accent: 'text-cyan-300',
    badgeBg: 'bg-cyan-500/15 text-cyan-200 border-cyan-400/40',
    border: 'border-cyan-400/50',
    icon: ArrowDownToLine,
  },
  component_output: {
    title: 'Component Output',
    category: 'Output',
    accent: 'text-emerald-300',
    badgeBg: 'bg-emerald-500/15 text-emerald-200 border-emerald-400/40',
    border: 'border-emerald-400/50',
    icon: ArrowUpFromLine,
  },
};

const PORT_DOT_COLOR: Record<string, string> = {
  emerald: '!bg-emerald-400',
  rose: '!bg-rose-400',
  amber: '!bg-amber-400',
  sky: '!bg-sky-400',
  violet: '!bg-violet-400',
  cyan: '!bg-cyan-400',
  fuchsia: '!bg-fuchsia-400',
  indigo: '!bg-indigo-400',
};

const PORT_TEXT_COLOR: Record<string, string> = {
  emerald: 'text-emerald-300',
  rose: 'text-rose-300',
  amber: 'text-amber-300',
  sky: 'text-sky-300',
  violet: 'text-violet-300',
  cyan: 'text-cyan-300',
  fuchsia: 'text-fuchsia-300',
  indigo: 'text-indigo-300',
};

function getNodeSummary(
  type: NodeType,
  config: Record<string, unknown>,
  customNodeDef?: CustomNodeDefinition | null
): string {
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
      const fm = config as Partial<FieldMapperConfig>;
      const targets = Array.isArray(fm.targetFields)
        ? fm.targetFields.filter((f) => f.included !== false).length
        : 0;
      const mapped = Array.isArray(fm.mappings)
        ? fm.mappings.filter(
            (m) => m.sourceColumn || m.staticValue || m.splitColumn || (m.concatColumns?.length ?? 0) > 0
          ).length
        : 0;
      const arrCount = Array.isArray(fm.arrayMappings)
        ? fm.arrayMappings.filter((a) => Boolean(a.childPortId)).length
        : 0;
      const portCount = Array.isArray(fm.inputPorts) ? fm.inputPorts.length : 0;
      if (portCount > 0 || arrCount > 0) {
        return `${portCount || 1} table(s) · ${arrCount} array(s) · ${mapped + arrCount}/${targets} mapped`;
      }
      return `${mapped}/${targets} fields mapped`;
    }
    case 'sql_query': {
      const sq = config as Partial<SqlQueryConfig>;
      const ports = Array.isArray(sq.inputPorts) ? sq.inputPorts : [];
      const tableCount = ports.length;
      const aliases = ports.slice(0, 3).map((p) => p.alias).filter(Boolean).join(', ');
      if (tableCount > 0) {
        return `${tableCount} table(s): ${aliases}${tableCount > 3 ? '…' : ''}`;
      }
      const firstLine = String(sq.sql ?? '')
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l && !l.startsWith('--'));
      return firstLine ? firstLine.slice(0, 36) : 'SQLite Multi-CSV Query';
    }
    case 'set_fields': {
      const fields = Array.isArray(config.fields) ? config.fields.length : 0;
      const keep = config.keepExisting !== false ? 'Merge' : 'Replace';
      return `${fields} field(s) · ${keep}`;
    }
    case 'code': {
      const lang = config.language === 'python' ? 'Python 3' : 'JavaScript';
      const rawInputs = Array.isArray(config.inputs)
        ? (config.inputs as Array<{ name?: string }>)
            .map((i) => String(i?.name ?? '').trim())
            .filter(Boolean)
        : [];
      if (rawInputs.length > 0) {
        const previewNames = rawInputs.slice(0, 3).join(', ');
        const more = rawInputs.length > 3 ? ` +${rawInputs.length - 3}` : '';
        return `${lang} · inputs: ${previewNames}${more}`;
      }
      if (config.mode === 'per_item') {
        return `${lang} · Legacy Per-Item`;
      }
      return `${lang} · 0 inputs`;
    }
    case 'custom_node': {
      const name =
        customNodeDef?.name ||
        (typeof config.customNodeName === 'string' && config.customNodeName
          ? config.customNodeName
          : String(config.customNodeId || 'Unbound'));
      if (customNodeDef?.kind === 'composite') {
        const innerCount = customNodeDef.subGraph?.nodes.length ?? 0;
        const pCount = customNodeDef.paramsSchema.length;
        return `${innerCount} inner nodes${pCount > 0 ? ` · ${pCount} param(s)` : ''}`;
      }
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
    case 'switch': {
      const cases = Array.isArray(config.cases) ? config.cases.length : 0;
      const expr = String(config.valueExpression ?? '{{input}}');
      return `${cases} case(s) on ${expr}`;
    }
    case 'wait': {
      const delay = Number(config.delayMs ?? 1000);
      return `Delay ${delay >= 1000 ? `${(delay / 1000).toFixed(1)}s` : `${delay}ms`}`;
    }
    case 'merge': {
      const extras = Array.isArray(config.extraFields) ? config.extraFields.length : 0;
      return `Collect results${extras > 0 ? ` + ${extras} fields` : ''}`;
    }
    case 'http_request': {
      const method = String(config.method ?? 'POST');
      const p = String(config.path ?? '/');
      if (config.bodyMode === 'multipart') {
        const mfs = Array.isArray(config.multipartFields)
          ? (config.multipartFields as Array<{ enabled?: boolean; type?: string }>).filter(
              (f) => f.enabled !== false
            )
          : [];
        const fileCount = mfs.filter((f) => f.type === 'file').length;
        return `${method} ${p} · 📎 ${fileCount} file(s)`;
      }
      return `${method} ${p}`;
    }
    case 'db_operation': {
      const op = String(config.operation ?? 'select').toUpperCase();
      if (op === 'RAW_SQL') {
        const raw = String(config.rawSql ?? '').replace(/\s+/g, ' ').trim();
        return raw ? raw.slice(0, 34) : 'Custom SQL query';
      }
      const tbl = String(config.table ?? '').trim() || '(no table)';
      return tbl;
    }
    case 'export_excel': {
      const rawFmt = String(config.format ?? 'xlsx');
      const ext = rawFmt === 'csv_zip' ? 'zip' : rawFmt;
      const fn = String(config.fileName ?? 'report');
      const dataSource = String(config.dataSource ?? 'auto');
      const arrayMode = String(config.arrayMode ?? 'multi_sheet');
      const tag =
        dataSource === 'execution_logs'
          ? 'Logs'
          : rawFmt === 'csv_zip'
            ? 'Multi-CSV'
            : arrayMode === 'multi_sheet' && rawFmt === 'xlsx'
              ? 'Multi-Sheet'
              : arrayMode === 'json'
                ? 'JSON cells'
                : arrayMode === 'explode'
                  ? 'Explode'
                  : 'Delimiter';
      return `${fn}.${ext} · ${tag}`;
    }
    case 'sticky_note': {
      return String(config.title ?? 'Annotation');
    }
    case 'component_input': {
      const ports = (config as Partial<ComponentInputConfig>).ports ?? [{ id: 'in', label: 'In' }];
      return `${ports.length} input port(s)`;
    }
    case 'component_output': {
      const cfg = config as Partial<ComponentOutputConfig>;
      return `Port: ${cfg.portLabel || cfg.portId || 'out'}`;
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

const DB_OP_COLORS: Record<string, string> = {
  select: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
  insert: 'bg-sky-500/20 text-sky-300 border-sky-500/40',
  update: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  delete: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
  raw_sql: 'bg-violet-500/20 text-violet-300 border-violet-500/40',
};

export function WorkflowNodeCard({ id, data, selected }: NodeProps) {
  const nodeData = data as CanvasNodeData;
  const meta = NODE_META[nodeData.nodeType];
  const def = nodeData.customNodeDef ?? null;
  const isComposite = nodeData.nodeType === 'custom_node' && def?.kind === 'composite';
  const Icon = isComposite ? Blocks : meta.icon;
  const summary = getNodeSummary(nodeData.nodeType, nodeData.config ?? {}, def);
  const runtime = nodeData.runtime;
  const isDisabled = Boolean(nodeData.disabled);
  const hasPinned = nodeData.pinnedOutput !== undefined;
  const issues = nodeData.validationIssues ?? [];
  const hasErrorIssue = issues.some((i) => i.severity === 'error');
  const diffStatus = nodeData.diffStatus;
  const diffRing =
    diffStatus === 'added'
      ? 'ring-2 ring-emerald-400'
      : diffStatus === 'modified'
        ? 'ring-2 ring-amber-400'
        : diffStatus === 'removed'
          ? 'opacity-50 ring-2 ring-rose-400'
          : '';

  const isInputOnly =
    nodeData.nodeType === 'excel_input' ||
    nodeData.nodeType === 'manual_form' ||
    nodeData.nodeType === 'component_input';
  const isOutputOnly =
    nodeData.nodeType === 'export_excel' || nodeData.nodeType === 'component_output';
  const isLoop = nodeData.nodeType === 'loop';
  const isIf = nodeData.nodeType === 'if_condition';
  const isSwitch = nodeData.nodeType === 'switch';
  const isCompInput = nodeData.nodeType === 'component_input';
  const isFieldMapper = nodeData.nodeType === 'field_mapper';
  const isSqlQuery = nodeData.nodeType === 'sql_query';
  const isMultiCsvNode = isFieldMapper || isSqlQuery;
  const switchCases = isSwitch
    ? ((nodeData.config as Partial<SwitchConfig>)?.cases ?? [])
    : [];

  const fmConfig = isFieldMapper ? (nodeData.config as Partial<FieldMapperConfig>) : null;
  const sqlConfig = isSqlQuery ? (nodeData.config as Partial<SqlQueryConfig>) : null;
  const fmInputPorts: Array<FieldMapperInputPort & { alias?: string }> = isFieldMapper
    ? Array.isArray(fmConfig?.inputPorts)
      ? fmConfig!.inputPorts
      : []
    : isSqlQuery
      ? Array.isArray(sqlConfig?.inputPorts)
        ? (sqlConfig!.inputPorts as SqlQueryInputPort[]).map((p) => ({
            id: p.id,
            label: p.alias || p.label || p.id,
            description: p.description,
            color: p.color || 'cyan',
            alias: p.alias,
          }))
        : []
      : [];
  const fmPrimaryPortId = isFieldMapper
    ? fmConfig?.primaryPortId || fmInputPorts[0]?.id
    : sqlConfig?.primaryPortId || fmInputPorts[0]?.id;

  const updateNodeInternals = useUpdateNodeInternals();
  const fmPortsSig = fmInputPorts.map((p) => `${p.id}:${p.label}`).join('|');
  useEffect(() => {
    if (isMultiCsvNode) {
      updateNodeInternals(id);
    }
  }, [fmPortsSig, id, isMultiCsvNode, updateNodeInternals]);

  const compInputPorts: ComponentPort[] = isComposite
    ? def?.inputPorts?.length
      ? def.inputPorts
      : [{ id: 'in', label: 'In', description: '', color: 'indigo' }]
    : [];
  const compOutputPorts: ComponentPort[] = isComposite
    ? def?.outputPorts?.length
      ? def.outputPorts
      : [{ id: 'out', label: 'Out', description: '', color: 'indigo' }]
    : [];
  const cinPorts: ComponentPort[] = isCompInput
    ? ((nodeData.config as Partial<ComponentInputConfig>)?.ports ?? [
        { id: 'in', label: 'In', description: '', color: 'indigo' },
      ])
    : [];

  const multiTargetPorts = isComposite && compInputPorts.length > 1;
  const fmNamedPorts = isMultiCsvNode && fmInputPorts.length > 0;
  const multiSourcePorts = isComposite && compOutputPorts.length > 1;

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
            : hasErrorIssue
              ? 'ring-1 ring-rose-500/70'
              : '';

  const maxPortsCount = isSwitch
    ? switchCases.length + 1
    : isComposite
      ? Math.max(compInputPorts.length, compOutputPorts.length)
      : fmNamedPorts
        ? fmInputPorts.length + 1
        : isCompInput
          ? cinPorts.length
          : 0;
  const minCardHeight =
    maxPortsCount >= 2 ? Math.max(118, maxPortsCount * 28 + 48) : undefined;

  const cardBorder = isComposite ? 'border-emerald-400/55' : meta.border;
  const headerBadgeBg = isComposite
    ? 'bg-gradient-to-br from-emerald-500/25 to-cyan-500/20 text-emerald-300 border-emerald-400/45'
    : meta.badgeBg;

  return (
    <div
      style={minCardHeight ? { minHeight: minCardHeight } : undefined}
      className={`group relative rounded-xl border bg-slate-900/95 text-slate-100 shadow-md transition-all ${
        (isComposite && (multiTargetPorts || multiSourcePorts)) || fmNamedPorts ? 'w-72' : 'w-64'
      } ${cardBorder} ${statusRing} ${
        isDisabled ? 'border-dashed opacity-55 grayscale-[45%]' : ''
      } ${diffRing} ${nodeData.diffPulse ? 'animate-pulse' : ''}`}
    >
      {/* Watch AI diff badge */}
      {diffStatus && diffStatus !== 'unchanged' && (
        <span
          className={`absolute -top-2.5 left-3 z-10 inline-flex items-center rounded-full px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider shadow ${
            diffStatus === 'added'
              ? 'bg-emerald-400 text-slate-950'
              : diffStatus === 'modified'
                ? 'bg-amber-400 text-slate-950'
                : 'bg-rose-500 text-white'
          }`}
        >
          {diffStatus === 'added' ? '+ Added' : diffStatus === 'modified' ? '~ Modified' : '− Removed'}
        </span>
      )}
      {/* Top Floating Badges */}
      {isComposite && !nodeData.isHighlighted && !isDisabled && runtime?.status !== 'running' && (
        <span className="absolute -top-2.5 right-3 z-10 inline-flex items-center gap-1 rounded-full border border-emerald-400/50 bg-emerald-950/95 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-emerald-300 shadow">
          <Blocks className="h-2.5 w-2.5" /> Component
        </span>
      )}
      {nodeData.isHighlighted && (
        <span className="absolute -top-2.5 right-3 z-10 inline-flex items-center gap-1 rounded-full bg-cyan-400 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-slate-950 shadow-lg shadow-cyan-500/40">
          ✦ Referenced
        </span>
      )}
      {isDisabled && !nodeData.isHighlighted && (
        <span className="absolute -top-2.5 right-3 z-10 inline-flex items-center gap-1 rounded-full border border-slate-600 bg-slate-800 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-slate-300 shadow">
          <EyeOff className="h-2.5 w-2.5" /> Muted
        </span>
      )}
      {hasPinned && !isDisabled && !nodeData.isHighlighted && runtime?.status !== 'running' && (
        <span
          title="Pinned Sample Data active on DEV/UAT (auto-ignored on PROD)"
          className="absolute -top-2.5 right-3 z-10 inline-flex items-center gap-1 rounded-full border border-amber-400/60 bg-amber-500/90 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-slate-950 shadow"
        >
          <Pin className="h-2.5 w-2.5" /> Pinned
        </span>
      )}
      {issues.length > 0 && !nodeData.isHighlighted && runtime?.status !== 'running' && (
        <span
          title={issues.map((i) => `• ${i.message}`).join('\n')}
          className={`absolute -bottom-2.5 right-3 z-10 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[9px] font-bold shadow ${
            hasErrorIssue
              ? 'border-rose-400/70 bg-rose-600 text-white'
              : 'border-amber-400/70 bg-amber-500 text-slate-950'
          }`}
        >
          <AlertTriangle className="h-2.5 w-2.5" />
          {issues.length} {hasErrorIssue ? 'Error' : 'Warn'}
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

      {/* Target Handles (Multi-Port for Composite Components & Multi-CSV Field Mapper, single default otherwise) */}
      {!isInputOnly &&
        (multiTargetPorts ? (
          compInputPorts.map((port, idx, arr) => {
            const pct = Math.round(((idx + 1) / (arr.length + 1)) * 100);
            const dotCls = PORT_DOT_COLOR[port.color] ?? '!bg-indigo-400';
            const txtCls = PORT_TEXT_COLOR[port.color] ?? 'text-indigo-300';
            return (
              <React.Fragment key={port.id}>
                <Handle
                  id={port.id}
                  type="target"
                  position={Position.Left}
                  style={{ top: `${pct}%` }}
                  className={`!h-3 !w-3 !border-2 !border-slate-900 ${dotCls}`}
                />
                <span
                  style={{ top: `calc(${pct}% - 7px)` }}
                  className={`pointer-events-none absolute left-2.5 max-w-[60px] truncate text-[9px] font-semibold uppercase ${txtCls}`}
                >
                  {port.label || port.id}
                </span>
              </React.Fragment>
            );
          })
        ) : fmNamedPorts ? (
          <>
            {fmInputPorts.map((port, idx) => {
              const total = fmInputPorts.length + 1;
              const pct = Math.round(((idx + 1) / (total + 1)) * 100);
              const isPrimary = port.id === fmPrimaryPortId;
              const dotCls = isPrimary
                ? '!bg-emerald-400'
                : (PORT_DOT_COLOR[port.color] ?? '!bg-violet-400');
              const txtCls = isPrimary
                ? 'text-emerald-300'
                : (PORT_TEXT_COLOR[port.color] ?? 'text-violet-300');
              return (
                <React.Fragment key={port.id}>
                  <Handle
                    id={port.id}
                    type="target"
                    position={Position.Left}
                    style={{ top: `${pct}%` }}
                    className={`!h-3 !w-3 !border-2 !border-slate-900 ${dotCls}`}
                  />
                  <span
                    style={{ top: `calc(${pct}% - 7px)` }}
                    title={isPrimary ? `${port.label || port.id} (Primary table)` : port.label || port.id}
                    className={`pointer-events-none absolute left-2.5 max-w-[74px] truncate text-[9px] font-semibold ${txtCls}`}
                  >
                    {isPrimary ? '★ ' : ''}
                    {port.label || port.id}
                  </span>
                </React.Fragment>
              );
            })}
            {(() => {
              const total = fmInputPorts.length + 1;
              const pct = Math.round((total / (total + 1)) * 100);
              return (
                <>
                  <Handle
                    id="__add_port__"
                    type="target"
                    position={Position.Left}
                    style={{ top: `${pct}%` }}
                    title="Drop wire here to add a new CSV input port"
                    className="!h-3 !w-3 !border-2 !border-dashed !border-violet-400/80 !bg-slate-950 hover:!bg-violet-400"
                  />
                  <span
                    style={{ top: `calc(${pct}% - 7px)` }}
                    className="pointer-events-none absolute left-2.5 text-[9px] font-semibold text-slate-500"
                  >
                    + Add CSV
                  </span>
                </>
              );
            })()}
          </>
        ) : isMultiCsvNode ? (
          <>
            <Handle
              type="target"
              position={Position.Left}
              style={{ top: '38%' }}
              className={`!h-3 !w-3 !border-2 !border-slate-900 !bg-slate-400 ${
                isSqlQuery ? 'hover:!bg-cyan-400' : 'hover:!bg-violet-400'
              }`}
            />
            <Handle
              id="__add_port__"
              type="target"
              position={Position.Left}
              style={{ top: '78%' }}
              title="Drop another CSV wire here to create named Multi-CSV ports"
              className={`!h-2.5 !w-2.5 !border !border-dashed !bg-slate-950 opacity-60 transition hover:opacity-100 group-hover:opacity-100 ${
                isSqlQuery
                  ? '!border-cyan-400/70 hover:!bg-cyan-400'
                  : '!border-violet-400/70 hover:!bg-violet-400'
              }`}
            />
            <span
              style={{ top: 'calc(78% - 7px)' }}
              className="pointer-events-none absolute left-2.5 text-[8px] font-semibold text-slate-500 opacity-0 transition group-hover:opacity-100"
            >
              + CSV
            </span>
          </>
        ) : (
          <Handle
            id={isComposite ? compInputPorts[0]?.id : undefined}
            type="target"
            position={Position.Left}
            className="!h-3 !w-3 !border-2 !border-slate-900 !bg-slate-400 hover:!bg-indigo-400"
          />
        ))}

      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-800 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <div className={`relative flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${headerBadgeBg}`}>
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
              <span className={`truncate text-xs font-semibold ${isDisabled || diffStatus === 'removed' ? 'line-through text-slate-400' : 'text-slate-100'}`}>
                {nodeData.label}
              </span>
            </div>
            <div className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
              {isComposite ? `Component · ${def?.category ?? 'Action'}` : meta.title}
            </div>
          </div>
        </div>

        {/* Status / Wiki / Comments / Quick Run button */}
        <div className="flex shrink-0 items-center gap-1">
          {nodeData.nodeType === 'http_request' &&
            typeof nodeData.config?.wikiPageId === 'string' &&
            nodeData.config.wikiPageId.trim().length > 0 && (
              <button
                type="button"
                title="Linked to API Wiki Spec — click to view"
                onClick={(e) => {
                  e.stopPropagation();
                  nodeData.onOpenWikiPeek?.(String(nodeData.config?.wikiPageId));
                }}
                className="nodrag rounded-md border border-indigo-500/35 bg-indigo-500/15 p-1 text-indigo-300 transition hover:bg-indigo-500/30"
              >
                <BookOpen className="h-3 w-3" />
              </button>
            )}

          {(() => {
            const cSum = nodeData.commentSummary;
            const hasNote = Boolean(nodeData.note && nodeData.note.trim().length > 0);
            const hasComments = Boolean(cSum && cSum.total > 0);
            if (!hasNote && !hasComments) return null;
            const unresolved = cSum?.unresolved ?? 0;
            const latest = cSum?.latestComment;
            return (
              <div className="group/cmt relative">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    nodeData.onOpenNodeComments?.(id);
                  }}
                  title="Open Notes & Comments"
                  className={`nodrag inline-flex items-center gap-0.5 rounded-md border px-1.5 py-0.5 text-[10px] font-semibold transition ${
                    unresolved > 0
                      ? 'border-sky-500/45 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25'
                      : hasNote
                        ? 'border-indigo-500/35 bg-indigo-500/10 text-indigo-300 hover:bg-indigo-500/20'
                        : 'border-slate-700 bg-slate-800/80 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <MessageSquare className="h-2.5 w-2.5" />
                  {unresolved > 0 ? (
                    <span>{unresolved}</span>
                  ) : cSum && cSum.total > 0 ? (
                    <span>{cSum.total}</span>
                  ) : null}
                </button>
                {/* Hover Tooltip Preview (Markdown rendered) */}
                <div className="pointer-events-none absolute right-0 top-full z-40 mt-1.5 hidden w-72 rounded-xl border border-slate-700 bg-slate-900/95 p-2.5 text-left shadow-2xl backdrop-blur-md group-hover/cmt:block">
                  {hasNote && (
                    <div className="mb-1.5 max-h-28 overflow-hidden">
                      <div className="mb-0.5 text-[9px] font-bold uppercase tracking-wider text-indigo-300">
                        Node Note
                      </div>
                      <MarkdownViewer compact content={nodeData.note ?? ''} />
                    </div>
                  )}
                  {latest && (
                    <div className={`${hasNote ? 'border-t border-slate-800 pt-1.5' : ''} max-h-28 overflow-hidden`}>
                      <div className="mb-0.5 flex items-center gap-1 text-[9.5px] font-semibold text-sky-300">
                        {latest.authorType === 'agent' && <Bot className="h-2.5 w-2.5 text-fuchsia-300" />}
                        <span>{latest.author}</span>
                        {latest.pinned && <span className="text-amber-300">· Pinned</span>}
                      </div>
                      <MarkdownViewer compact content={latest.body} />
                    </div>
                  )}
                  <div className="mt-1.5 text-[9.5px] text-slate-500">Click to open Notes & Comments</div>
                </div>
              </div>
            );
          })()}

          {runtime?.status === 'running' && <Loader2 className="h-4 w-4 animate-spin text-sky-400" />}
          {runtime?.status === 'success' && <CheckCircle2 className="h-4 w-4 text-emerald-400" />}
          {runtime?.status === 'failed' && <XCircle className="h-4 w-4 text-rose-400" />}

          {nodeData.onRunToNode && !isDisabled && !isCompInput && nodeData.nodeType !== 'component_output' && (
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
      <div
        className={`space-y-2 px-3 py-2.5 ${
          isSwitch || multiSourcePorts || (isCompInput && cinPorts.length > 1) ? 'pr-16' : ''
        } ${fmNamedPorts ? 'pl-20' : multiTargetPorts ? 'pl-14' : ''}`}
      >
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
          {nodeData.nodeType === 'db_operation' && (
            <span
              className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${
                DB_OP_COLORS[String(nodeData.config?.operation ?? 'select')] ?? DB_OP_COLORS.select
              }`}
            >
              {String(nodeData.config?.operation ?? 'select').replace('_', ' ')}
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

        {nodeData.nodeType === 'sql_query' && nodeData.onOpenSqlEditor && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              nodeData.onOpenSqlEditor?.(id);
            }}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-cyan-500/45 bg-cyan-500/15 px-2 py-1 text-[11px] font-medium text-cyan-200 transition hover:bg-cyan-500/25"
          >
            <DatabaseZap className="h-3 w-3" />
            Open SQL Editor & Preview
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

        {isComposite && def && nodeData.onOpenComponentSubgraph && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              nodeData.onOpenComponentSubgraph?.(def.id);
            }}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2 py-1 text-[11px] font-medium text-emerald-200 transition hover:bg-emerald-500/25"
          >
            <Blocks className="h-3 w-3" />
            Edit Subgraph Inside
          </button>
        )}

        {nodeData.nodeType === 'export_excel' && nodeData.exportDownload && (
          <div className="nodrag flex items-center gap-1">
            <a
              href={nodeData.exportDownload.url}
              download={nodeData.exportDownload.fileName}
              title={`Download ${nodeData.exportDownload.fileName}`}
              onClick={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              className="flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-lg border border-emerald-500/50 bg-emerald-500/20 px-2 py-1 text-[11px] font-semibold text-emerald-200 transition hover:bg-emerald-500/30"
            >
              <Download className="h-3.5 w-3.5 shrink-0 text-emerald-300" />
              <span className="truncate">
                Download {nodeData.exportDownload.fileName.slice(nodeData.exportDownload.fileName.lastIndexOf('.'))}
              </span>
            </a>
            <button
              type="button"
              title="เปิดโฟลเดอร์ที่บันทึกไฟล์ และคัดลอก Path (Open Folder)"
              onClick={(e) => {
                e.stopPropagation();
                if (!nodeData.exportDownload) return;
                void api
                  .revealExportByDownloadUrl(
                    nodeData.exportDownload.url,
                    nodeData.exportDownload.fileName
                  )
                  .then((r) => {
                    void navigator.clipboard?.writeText(r.folder).catch(() => {});
                    nodeData.onNotify?.(`เปิดโฟลเดอร์ & คัดลอก Path แล้ว: ${r.folder}`);
                  })
                  .catch((err) => {
                    nodeData.onNotify?.(
                      err instanceof Error ? err.message : 'ไม่สามารถเปิดโฟลเดอร์ได้'
                    );
                  });
              }}
              onMouseDown={(e) => e.stopPropagation()}
              className="flex shrink-0 items-center justify-center rounded-lg border border-amber-500/40 bg-amber-500/15 px-2 py-1 text-amber-200 transition hover:bg-amber-500/25"
            >
              <FolderOpen className="h-3.5 w-3.5" />
            </button>
          </div>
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

        {/* Pinned Node Note Strip (Markdown rendered) */}
        {nodeData.note &&
          nodeData.note.trim().length > 0 &&
          (nodeData.showNoteOnCanvas || nodeData.showAllNotesOnCanvas) && (
            <div
              onClick={(e) => {
                e.stopPropagation();
                nodeData.onOpenNodeComments?.(id);
              }}
              title="Click to edit Node Note & Comments"
              className="nodrag max-h-24 cursor-pointer overflow-hidden rounded-md border border-indigo-500/25 bg-indigo-950/35 px-2 py-1 hover:border-indigo-400/50"
            >
              <MarkdownViewer compact content={nodeData.note} />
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
      ) : isSwitch ? (
        <>
          {[...switchCases.map((c) => ({ id: c.id, label: c.label || c.id })), { id: 'default', label: 'Default' }].map(
            (branch, idx, arr) => {
              const pct = Math.round(((idx + 1) / (arr.length + 1)) * 100);
              const isDef = branch.id === 'default';
              return (
                <React.Fragment key={branch.id}>
                  <Handle
                    id={branch.id}
                    type="source"
                    position={Position.Right}
                    style={{ top: `${pct}%` }}
                    className={`!h-3 !w-3 !border-2 !border-slate-900 ${
                      isDef ? '!bg-slate-400' : '!bg-amber-400'
                    }`}
                  />
                  <span
                    style={{ top: `calc(${pct}% - 7px)` }}
                    className={`pointer-events-none absolute right-2.5 max-w-[58px] truncate text-[9px] font-semibold uppercase ${
                      isDef ? 'text-slate-400' : 'text-amber-300'
                    }`}
                  >
                    {branch.label}
                  </span>
                </React.Fragment>
              );
            }
          )}
        </>
      ) : isComposite && multiSourcePorts ? (
        <>
          {compOutputPorts.map((port, idx, arr) => {
            const pct = Math.round(((idx + 1) / (arr.length + 1)) * 100);
            const dotCls = PORT_DOT_COLOR[port.color] ?? '!bg-indigo-400';
            const txtCls = PORT_TEXT_COLOR[port.color] ?? 'text-indigo-300';
            return (
              <React.Fragment key={port.id}>
                <Handle
                  id={port.id}
                  type="source"
                  position={Position.Right}
                  style={{ top: `${pct}%` }}
                  className={`!h-3 !w-3 !border-2 !border-slate-900 ${dotCls}`}
                />
                <span
                  style={{ top: `calc(${pct}% - 7px)` }}
                  className={`pointer-events-none absolute right-2.5 max-w-[64px] truncate text-[9px] font-semibold uppercase ${txtCls}`}
                >
                  {port.label || port.id}
                </span>
              </React.Fragment>
            );
          })}
        </>
      ) : isCompInput && cinPorts.length > 1 ? (
        <>
          {cinPorts.map((port, idx, arr) => {
            const pct = Math.round(((idx + 1) / (arr.length + 1)) * 100);
            const dotCls = PORT_DOT_COLOR[port.color] ?? '!bg-cyan-400';
            const txtCls = PORT_TEXT_COLOR[port.color] ?? 'text-cyan-300';
            return (
              <React.Fragment key={port.id}>
                <Handle
                  id={port.id}
                  type="source"
                  position={Position.Right}
                  style={{ top: `${pct}%` }}
                  className={`!h-3 !w-3 !border-2 !border-slate-900 ${dotCls}`}
                />
                <span
                  style={{ top: `calc(${pct}% - 7px)` }}
                  className={`pointer-events-none absolute right-2.5 max-w-[60px] truncate text-[9px] font-semibold uppercase ${txtCls}`}
                >
                  {port.label || port.id}
                </span>
              </React.Fragment>
            );
          })}
        </>
      ) : !isOutputOnly ? (
        <Handle
          id={isComposite ? compOutputPorts[0]?.id : isCompInput ? cinPorts[0]?.id : undefined}
          type="source"
          position={Position.Right}
          className={`!h-3 !w-3 !border-2 !border-slate-900 ${
            isComposite
              ? PORT_DOT_COLOR[compOutputPorts[0]?.color ?? 'emerald'] ?? '!bg-emerald-400'
              : '!bg-indigo-400'
          }`}
        />
      ) : null}
    </div>
  );
}
