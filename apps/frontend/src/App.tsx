import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addEdge,
  Background,
  BackgroundVariant,
  Controls,
  MarkerType,
  MiniMap,
  Panel,
  ReactFlow,
  useEdgesState,
  useNodesState,
  type Connection as RFConnection,
  type Edge,
  type Node,
  type OnConnectStartParams,
  type ReactFlowInstance,
} from '@xyflow/react';
import {
  AlertTriangle,
  ArrowLeft,
  Blocks,
  BookOpen,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Download,
  Eye,
  FileUp,
  FolderKanban,
  GitBranch,
  History,
  KeyRound,
  LayoutGrid,
  Loader2,
  Lock,
  LogOut,
  Maximize2,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Plus,
  Puzzle,
  Redo2,
  Repeat,
  Save,
  Search,
  Settings,
  Shield,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  Unlock,
  Users,
  Workflow as WorkflowIcon,
  X,
  XCircle,
} from 'lucide-react';
import {
  analyzeLoopScopes,
  analyzeUpstreamContext,
  computeWorkflowChangeDiff,
  createDefaultNodeConfig,
  extractTemplateExpressions,
  getNextNodeNumber,
  isExternalizedLoopOutput,
  resolveNodeNumbers,
  sanitizeSqlAlias,
  trimJsonSample,
  SqlQueryConfigSchema,
  UNSUPPORTED_COMPOSITE_NODE_TYPES,
  validateWorkflowGraph,
  type ActiveExecutionSnapshot,
  type CodeNodeConfig,
  type Connection,
  type CustomNodeDefinition,
  type EnvType,
  type ExecutionDetail,
  type ExecutionItemLog,
  type ExecutionMode,
  type ItemStatus,
  type ExecutionSummary,
  type FieldMapperConfig,
  type FieldMapperInputPort,
  type GraphValidationIssue,
  type HttpRequestConfig,
  type MapperTableInput,
  type MappingPreset,
  type NodeCommentSummary,
  type NodeType,
  type Project,
  type SqlQueryConfig,
  type SqlQueryInputPort,
  type SqlTableInput,
  type StickyNoteConfig,
  type TriggerType,
  type UserAccount,
  type WikiHttpMethod,
  type WikiPage as WikiPageModel,
  type WikiShelf,
  type Workflow,
  type WorkflowChangeDraft,
  type WorkflowDraftSnapshot,
  type WorkflowGraph,
  type WorkflowListItem,
  type WorkflowNodeComment,
  toWorkflowListItem,
  createItemLogBackfiller,
  isSlimExecutionItemLog,
  mergeItemLogsById,
} from '@api-ops/shared';
import { api, WorkflowConflictError } from './api/client';
import { useWorkflowLiveSync } from './hooks/useWorkflowLiveSync';
import { RemoteChangeBanner } from './components/RemoteChangeBanner';
import { pickDraftToWatch, useWatchAiMode } from './hooks/useWatchAiMode';
import { WatchAiCanvas } from './components/WatchAiCanvas';
import {
  NODE_META,
  WorkflowNodeCard,
  type CanvasNodeData,
  type NodeRuntimeBadge,
} from './components/WorkflowNodeCard';
import { StickyNoteNode } from './components/StickyNoteNode';
import { LoopBoundaryLayer } from './components/LoopBoundaryLayer';
import {
  CanvasQuickAddMenu,
  type InsertOnEdgeContext,
  type PendingWireContext,
} from './components/CanvasQuickAddMenu';
import {
  CanvasContextMenu,
  type CanvasContextTarget,
} from './components/CanvasContextMenu';
import { autoLayoutNodes } from './utils/graphLayout';
import { NodeInspector } from './components/NodeInspector';
import { ExecutionDrawer, type LiveTraceEvent } from './components/ExecutionDrawer';

/** Rows per page when inspecting a finished run in the Execution Drawer. */
const DRAWER_ITEM_PAGE_SIZE = 500;

interface DrawerItemsPagingState {
  executionId: string;
  total: number;
  totalAll: number;
  statusCounts: Partial<Record<ItemStatus, number>>;
  statusFilter: 'all' | 'failed';
  loading: boolean;
  error: string | null;
}
import { CurrentTasksMenu, formatTriggerBadge } from './components/CurrentTasksMenu';
import { ThemeMenuAndDrawer } from './components/ThemeMenuAndDrawer';
import { useTheme } from './theme/ThemeProvider';
import { ProdConfirmModal } from './components/ProdConfirmModal';
import { ExportWorkflowModal, ImportWorkflowModal } from './components/WorkflowJsonModals';
import {
  getProjectColorStyle,
  ProjectManagerModal,
} from './components/ProjectManagerModal';
import {
  GroupToComponentModal,
  type GroupComponentResult,
} from './components/GroupToComponentModal';
import { LoginScreen } from './components/LoginScreen';
import {
  SaveToWikiModal,
  WikiEndpointPickerModal,
  WikiPeekModal,
  type SaveToWikiPrefill,
} from './components/WikiQuickModal';
import { HandbookPeekModal } from './components/HandbookPeekModal';

const FieldMapperModal = lazy(() =>
  import('./components/FieldMapperModal').then((m) => ({ default: m.FieldMapperModal }))
);
const SqlQueryModal = lazy(() =>
  import('./components/SqlQueryModal').then((m) => ({ default: m.SqlQueryModal }))
);
const CodeEditorModal = lazy(() =>
  import('./components/CodeEditorModal').then((m) => ({ default: m.CodeEditorModal }))
);
const DryRunPreviewModal = lazy(() =>
  import('./components/DryRunPreviewModal').then((m) => ({ default: m.DryRunPreviewModal }))
);
const WorkflowHistoryModal = lazy(() =>
  import('./components/WorkflowHistoryModal').then((m) => ({ default: m.WorkflowHistoryModal }))
);
const ReviewChangesModal = lazy(() =>
  import('./components/ReviewChangesModal').then((m) => ({ default: m.ReviewChangesModal }))
);
const WorkflowAutomationModal = lazy(() =>
  import('./components/WorkflowAutomationModal').then((m) => ({
    default: m.WorkflowAutomationModal,
  }))
);
const ConnectionsPage = lazy(() =>
  import('./pages/ConnectionsPage').then((m) => ({ default: m.ConnectionsPage }))
);
const AuditLogsPage = lazy(() =>
  import('./pages/AuditLogsPage').then((m) => ({ default: m.AuditLogsPage }))
);
const CustomNodesAndMcpPage = lazy(() =>
  import('./pages/CustomNodesAndMcpPage').then((m) => ({ default: m.CustomNodesAndMcpPage }))
);
const UsersAndRbacPage = lazy(() =>
  import('./pages/UsersAndRbacPage').then((m) => ({ default: m.UsersAndRbacPage }))
);
const WikiPage = lazy(() =>
  import('./pages/WikiPage').then((m) => ({ default: m.WikiPage }))
);

const PALETTE_GROUPS: Array<{ id: string; label: string; types: NodeType[] }> = [
  { id: 'action', label: 'Actions (DB & API)', types: ['db_operation', 'http_request'] },
  { id: 'control', label: 'Control & Flow', types: ['loop', 'if_condition', 'switch', 'merge', 'wait'] },
  { id: 'transform', label: 'Transform & Code', types: ['field_mapper', 'sql_query', 'set_fields', 'code'] },
  { id: 'io', label: 'Input & Output', types: ['excel_input', 'manual_form', 'export_excel', 'sticky_note'] },
];

const COMPONENT_BOUNDARY_TYPES: NodeType[] = ['component_input', 'component_output'];

type ToastTone = 'info' | 'success' | 'error' | 'warning';

function inferToastTone(message: string): ToastTone {
  const m = message.toLowerCase();
  if (/(fail|error|cannot|blocked|invalid|denied|not found|required)/.test(m)) return 'error';
  if (/(warn|locked|pending|stop signal|muted|no failed|no remaining)/.test(m)) return 'warning';
  if (
    /(saved|deleted|approved|created|copied|pasted|duplicated|imported|rolled back|connected|enabled|arranged|updated|completed|grouped|tested)/.test(
      m
    )
  ) {
    return 'success';
  }
  return 'info';
}

const PALETTE_DND_MIME = 'application/x-api-ops-palette';

const PORT_HEX: Record<string, string> = {
  emerald: '#34d399',
  rose: '#fb7185',
  amber: '#fbbf24',
  sky: '#38bdf8',
  violet: '#a78bfa',
  cyan: '#22d3ee',
  fuchsia: '#e879f9',
  indigo: '#818cf8',
};

const SWITCH_CASE_HEX = ['#38bdf8', '#a78bfa', '#f472b6', '#fbbf24', '#34d399', '#22d3ee'];

function resolveEdgeSemanticColor(
  edge: Pick<Edge, 'sourceHandle'>,
  sourceNode: Node<CanvasNodeData> | undefined,
  customNodeById: Map<string, CustomNodeDefinition>
): string {
  const handle = edge.sourceHandle ?? undefined;
  const sType = sourceNode?.data.nodeType;

  if (sType === 'custom_node') {
    const cnId = String((sourceNode?.data.config as { customNodeId?: string })?.customNodeId ?? '');
    const def = cnId ? customNodeById.get(cnId) : undefined;
    if (def?.kind === 'composite') {
      const port = def.outputPorts?.find((p) => p.id === handle) ?? def.outputPorts?.[0];
      if (port?.color && PORT_HEX[port.color]) return PORT_HEX[port.color];
    } else {
      return '#e879f9';
    }
  }

  if (sType === 'component_input') {
    const ports = Array.isArray((sourceNode?.data.config as { ports?: unknown })?.ports)
      ? ((sourceNode?.data.config as { ports: Array<{ id: string; color?: string }> }).ports)
      : [];
    const port = ports.find((p) => p.id === handle) ?? ports[0];
    if (port?.color && PORT_HEX[port.color]) return PORT_HEX[port.color];
    return '#22d3ee';
  }

  if (sType === 'if_condition') {
    if (handle === 'true') return '#34d399';
    if (handle === 'false') return '#fb7185';
  }

  if (sType === 'loop') {
    if (handle === 'item') return '#fbbf24';
    if (handle === 'done') return '#22d3ee';
  }

  if (sType === 'switch') {
    if (handle === 'default') return '#94a3b8';
    const cases = Array.isArray((sourceNode?.data.config as { cases?: unknown })?.cases)
      ? ((sourceNode?.data.config as { cases: Array<{ id: string }> }).cases)
      : [];
    const idx = cases.findIndex((c) => c.id === handle);
    if (idx >= 0) return SWITCH_CASE_HEX[idx % SWITCH_CASE_HEX.length];
    return '#fbbf24';
  }

  // Fallback handle-name coloring (also covers orphaned or imported composite edges)
  if (handle === 'true' || handle === 'success' || handle === 'deleted') return '#34d399';
  if (handle === 'false' || handle === 'error') return '#fb7185';
  if (handle === 'item' || handle === 'duplicate' || handle === 'not_found') return '#fbbf24';
  if (handle === 'done') return '#22d3ee';

  // Semantic source-node coloring for single-output wires
  switch (sType) {
    case 'db_operation':
      return '#10b981';
    case 'http_request':
      return '#38bdf8';
    case 'excel_input':
    case 'manual_form':
      return '#2dd4bf';
    case 'field_mapper':
    case 'set_fields':
      return '#a78bfa';
    case 'sql_query':
      return '#22d3ee';
    case 'code':
      return '#facc15';
    case 'merge':
      return '#22d3ee';
    case 'wait':
      return '#94a3b8';
    default:
      return '#64748b';
  }
}

function resolveEdgePortLabel(
  sourceHandle: string | null | undefined,
  sourceNode: Node<CanvasNodeData> | undefined,
  customNodeById: Map<string, CustomNodeDefinition>
): string | undefined {
  if (!sourceHandle) return undefined;
  const sType = sourceNode?.data.nodeType;
  if (sType === 'custom_node') {
    const cnId = String((sourceNode?.data.config as { customNodeId?: string })?.customNodeId ?? '');
    const def = cnId ? customNodeById.get(cnId) : undefined;
    if (def?.kind === 'composite') {
      const port = def.outputPorts?.find((p) => p.id === sourceHandle);
      if (port) return port.label || port.id;
    }
  }
  if (sType === 'component_input') {
    const ports = Array.isArray((sourceNode?.data.config as { ports?: unknown })?.ports)
      ? ((sourceNode?.data.config as { ports: Array<{ id: string; label?: string }> }).ports)
      : [];
    const port = ports.find((p) => p.id === sourceHandle);
    if (port) return port.label || port.id;
  }
  if (sType === 'switch') {
    if (sourceHandle === 'default') return 'Default';
    const cases = Array.isArray((sourceNode?.data.config as { cases?: unknown })?.cases)
      ? ((sourceNode?.data.config as { cases: Array<{ id: string; label?: string }> }).cases)
      : [];
    const found = cases.find((c) => c.id === sourceHandle);
    if (found) return found.label || found.id;
  }
  if (sourceHandle === 'item') return 'Each Item';
  if (sourceHandle === 'done') return 'Done';
  if (sourceHandle === 'true') return 'True';
  if (sourceHandle === 'false') return 'False';
  if (sourceHandle === 'default') return 'Default';
  return sourceHandle;
}

const MAPPER_PORT_COLORS = ['emerald', 'violet', 'sky', 'amber', 'cyan', 'fuchsia', 'indigo', 'rose'];

function deriveMapperPortFromSource(
  srcNode: Node<CanvasNodeData> | undefined,
  existingPorts: FieldMapperInputPort[]
): FieldMapperInputPort {
  const usedIds = new Set(existingPorts.map((p) => p.id));
  let rawLabel = '';
  if (srcNode?.data.nodeType === 'excel_input') {
    const fn = String((srcNode.data.config as { fileName?: string })?.fileName ?? '').trim();
    if (fn) {
      rawLabel = fn.replace(/\.(csv|tsv|xlsx|xls)$/i, '').trim();
    }
  }
  if (!rawLabel) {
    rawLabel = srcNode?.data.label?.trim() || `Table ${existingPorts.length + 1}`;
  }
  const baseSlug = rawLabel
    .toLowerCase()
    .replace(/[^a-z0-9ก-๙]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24) || `table_${existingPorts.length + 1}`;
  let portId = baseSlug;
  let suffix = 2;
  while (usedIds.has(portId)) {
    portId = `${baseSlug}_${suffix}`;
    suffix += 1;
  }
  return {
    id: portId,
    label: rawLabel.slice(0, 28),
    description: '',
    color: MAPPER_PORT_COLORS[existingPorts.length % MAPPER_PORT_COLORS.length],
  };
}

function deriveSqlPortFromSource(
  srcNode: Node<CanvasNodeData> | undefined,
  existingPorts: SqlQueryInputPort[]
): SqlQueryInputPort {
  const usedIds = new Set(existingPorts.map((p) => p.id));
  const usedAliases = existingPorts.map((p) => p.alias);
  let rawLabel = '';
  if (srcNode?.data.nodeType === 'excel_input') {
    const fn = String((srcNode.data.config as { fileName?: string })?.fileName ?? '').trim();
    if (fn) {
      rawLabel = fn.replace(/\.(csv|tsv|xlsx|xls)$/i, '').trim();
    }
  }
  if (!rawLabel) {
    rawLabel = srcNode?.data.label?.trim() || `table_${existingPorts.length + 1}`;
  }
  const alias = sanitizeSqlAlias(rawLabel, usedAliases);
  let portId = alias;
  let suffix = 2;
  while (usedIds.has(portId)) {
    portId = `${alias}_${suffix}`;
    suffix += 1;
  }
  return {
    id: portId,
    alias,
    label: rawLabel.slice(0, 28),
    description: '',
    color: MAPPER_PORT_COLORS[existingPorts.length % MAPPER_PORT_COLORS.length],
  };
}

function extractMapperTableFromNode(
  srcNode: Node<CanvasNodeData> | undefined,
  nodeOutputs: Record<string, unknown>,
  edges: Edge[],
  nodes: Node<CanvasNodeData>[]
): { columns: string[]; rows: Record<string, unknown>[] } {
  if (!srcNode) return { columns: [], rows: [] };
  let resolvedNode: Node<CanvasNodeData> | undefined = srcNode;

  // If Field Mapper sits directly inside a Loop, inspect the Loop's own input source
  if (resolvedNode.data.nodeType === 'loop') {
    const loopIn = edges.find((e) => e.target === resolvedNode!.id);
    if (loopIn) {
      resolvedNode = nodes.find((n) => n.id === loopIn.source) ?? resolvedNode;
    }
  }

  if (resolvedNode.data.nodeType === 'excel_input') {
    const cfg = resolvedNode.data.config as {
      columns?: string[];
      rows?: Record<string, unknown>[];
    };
    return { columns: cfg.columns ?? [], rows: cfg.rows ?? [] };
  }

  if (resolvedNode.data.nodeType === 'manual_form') {
    const cfg = resolvedNode.data.config as {
      mode?: string;
      fields?: Array<{ name: string; value: string }>;
      rawJson?: string;
    };
    if (cfg.mode === 'json') {
      try {
        const parsed = JSON.parse(cfg.rawJson ?? '{}') as Record<string, unknown>;
        return { columns: Object.keys(parsed), rows: [parsed] };
      } catch {
        return { columns: [], rows: [] };
      }
    }
    const row: Record<string, unknown> = {};
    (cfg.fields ?? []).forEach((f) => {
      if (f.name) row[f.name] = f.value;
    });
    return { columns: Object.keys(row), rows: [row] };
  }

  const out = nodeOutputs[resolvedNode.id];
  if (!out || typeof out !== 'object') return { columns: [], rows: [] };
  // Cache per output object: this runs on every canvas/config edit, and returning a fresh
  // 20k-row array each time would force the Field Mapper to re-run its full dry-run.
  const cached = mapperTableCache.get(out);
  if (cached) return cached;
  const o = out as Record<string, unknown>;
  const rawArr = Array.isArray(out)
    ? out
    : Array.isArray(o.rows)
      ? o.rows
      : Array.isArray(o.items)
        ? o.items
        : Array.isArray(o.body)
          ? o.body
          : o.body && typeof o.body === 'object' && Array.isArray((o.body as Record<string, unknown>).items)
            ? (o.body as { items: unknown[] }).items
            : o.body &&
                typeof o.body === 'object' &&
                (o.body as Record<string, unknown>).data &&
                typeof (o.body as Record<string, unknown>).data === 'object' &&
                Array.isArray(((o.body as { data: Record<string, unknown> }).data).items)
              ? ((o.body as { data: { items: unknown[] } }).data).items
              : o.item && typeof o.item === 'object' && !Array.isArray(o.item)
                ? [o.item]
                : o.body && typeof o.body === 'object' && !Array.isArray(o.body)
                  ? [o.body]
                  : Object.keys(o).length > 0
                    ? [o]
                    : [];
  const liveRows = rawArr.filter(
    (r): r is Record<string, unknown> => Boolean(r && typeof r === 'object' && !Array.isArray(r))
  );
  const cols = Array.isArray(o.columns)
    ? (o.columns as unknown[]).map(String)
    : Array.from(new Set(liveRows.slice(0, 10).flatMap((r) => Object.keys(r))));
  const result = { columns: cols, rows: liveRows };
  mapperTableCache.set(out, result);
  return result;
}

const mapperTableCache = new WeakMap<object, { columns: string[]; rows: Record<string, unknown>[] }>();

function getDefaultTargetHandle(
  nodeType: NodeType,
  customNodeDef?: CustomNodeDefinition | null
): string | undefined | null {
  if (
    nodeType === 'excel_input' ||
    nodeType === 'manual_form' ||
    nodeType === 'component_input' ||
    nodeType === 'sticky_note'
  ) {
    return null;
  }
  if (nodeType === 'custom_node' && customNodeDef?.kind === 'composite') {
    return customNodeDef.inputPorts?.[0]?.id ?? 'in';
  }
  return undefined;
}

function getDefaultSourceHandle(
  nodeType: NodeType,
  customNodeDef?: CustomNodeDefinition | null,
  config?: Record<string, unknown>
): string | undefined | null {
  if (nodeType === 'export_excel' || nodeType === 'component_output' || nodeType === 'sticky_note') {
    return null;
  }
  if (nodeType === 'custom_node' && customNodeDef?.kind === 'composite') {
    return customNodeDef.outputPorts?.[0]?.id ?? 'out';
  }
  if (nodeType === 'component_input') {
    const ports = Array.isArray((config as { ports?: unknown })?.ports)
      ? ((config as { ports: Array<{ id: string }> }).ports)
      : [];
    return ports[0]?.id ?? 'in';
  }
  if (nodeType === 'loop') return 'item';
  if (nodeType === 'if_condition') return 'true';
  if (nodeType === 'switch') {
    const cases = Array.isArray((config as { cases?: unknown })?.cases)
      ? ((config as { cases: Array<{ id: string }> }).cases)
      : [];
    return cases[0]?.id ?? 'default';
  }
  return undefined;
}

const nodeTypes = {
  workflowNode: WorkflowNodeCard,
  stickyNote: StickyNoteNode,
};

type PageTab = 'canvas' | 'wiki' | 'connections' | 'custom_mcp' | 'audit' | 'users';

interface PendingProdRun {
  mode: ExecutionMode;
  targetNodeId?: string;
  parentExecutionId?: string;
  workflowId: string;
  workflowName: string;
  estimatedRows: number;
  mutatingActions: Array<{ nodeId: string; label: string; method: string; path: string }>;
}

function graphToReactFlow(
  graph: WorkflowGraph,
  runtimeByNode: Record<string, NodeRuntimeBadge>,
  isLocked: boolean,
  onRunToNode: (nodeId: string) => void,
  onOpenMapper: (nodeId: string) => void,
  onOpenCodeEditor: (nodeId: string) => void,
  onInlineUpdateConfig: (nodeId: string, config: Record<string, unknown>) => void,
  onDeleteSelf: (nodeId: string) => void
): { rfNodes: Node<CanvasNodeData>[]; rfEdges: Edge[] } {
  const numMap = resolveNodeNumbers(
    graph.nodes.map((n) => ({
      id: n.id,
      type: n.type,
      position: n.position,
      nodeNumber: n.data.nodeNumber,
    })),
    graph.edges
  );
  const rfNodes: Node<CanvasNodeData>[] = graph.nodes.map((n) => ({
    id: n.id,
    type: n.type === 'sticky_note' ? 'stickyNote' : 'workflowNode',
    position: n.position,
    draggable: !isLocked,
    data: {
      label: n.data.label,
      nodeNumber: numMap[n.id],
      nodeType: n.type,
      disabled: n.data.disabled,
      pinnedOutput: n.data.pinnedOutput,
      note: n.data.note,
      showNoteOnCanvas: n.data.showNoteOnCanvas,
      config: n.data.config,
      runtime: runtimeByNode[n.id],
      isLocked,
      onRunToNode,
      onOpenMapper,
      onOpenCodeEditor,
      onInlineUpdateConfig,
      onDeleteSelf,
    },
  }));

  const rfEdges: Edge[] = graph.edges.map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    sourceHandle: e.sourceHandle ?? undefined,
    targetHandle: e.targetHandle ?? undefined,
    label: e.label,
    markerEnd: { type: MarkerType.ArrowClosed, color: '#64748b' },
    style: {
      stroke:
        e.sourceHandle === 'true'
          ? '#34d399'
          : e.sourceHandle === 'false'
            ? '#fb7185'
            : e.sourceHandle === 'item'
              ? '#fbbf24'
              : e.sourceHandle === 'done'
                ? '#34d399'
                : '#64748b',
      strokeWidth: 2,
    },
  }));

  return { rfNodes, rfEdges };
}

function makeUniqueNodeLabel(
  baseLabel: string,
  existingLabels: Iterable<string>,
  mode: 'numbered' | 'plain' | 'copy' = 'numbered'
): string {
  const used = new Set<string>();
  for (const lbl of existingLabels) {
    used.add(lbl.trim());
  }
  const cleanBase = baseLabel.trim() || 'Node';
  if (mode === 'plain') {
    if (!used.has(cleanBase)) return cleanBase;
    let n = 2;
    while (used.has(`${cleanBase} ${n}`)) n += 1;
    return `${cleanBase} ${n}`;
  }
  if (mode === 'copy') {
    const first = `${cleanBase} (Copy)`;
    if (!used.has(first)) return first;
    let n = 2;
    while (used.has(`${cleanBase} (Copy ${n})`)) n += 1;
    return `${cleanBase} (Copy ${n})`;
  }
  let n = 1;
  while (used.has(`${cleanBase} ${n}`)) n += 1;
  return `${cleanBase} ${n}`;
}

function reactFlowToGraph(nodes: Node<CanvasNodeData>[], edges: Edge[]): WorkflowGraph {
  const numMap = resolveNodeNumbers(
    nodes.map((n) => ({
      id: n.id,
      type: n.data.nodeType,
      position: n.position,
      nodeNumber: n.data.nodeNumber,
    })),
    edges.map((e) => ({
      source: e.source,
      target: e.target,
      sourceHandle: e.sourceHandle ?? null,
    }))
  );
  return {
    nodes: nodes.map((n) => ({
      id: n.id,
      type: n.data.nodeType,
      position: n.position,
      data: {
        label: n.data.label,
        nodeNumber: numMap[n.id],
        ...(n.data.disabled ? { disabled: true } : {}),
        ...(n.data.pinnedOutput !== undefined ? { pinnedOutput: n.data.pinnedOutput } : {}),
        ...(n.data.note !== undefined && n.data.note.trim().length > 0 ? { note: n.data.note } : {}),
        ...(n.data.showNoteOnCanvas ? { showNoteOnCanvas: true } : {}),
        config: n.data.config,
      },
    })),
    edges: edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      sourceHandle: e.sourceHandle ?? null,
      targetHandle: e.targetHandle ?? null,
      label: typeof e.label === 'string' ? e.label : undefined,
    })),
  };
}

export default function App() {
  const { tokens: themeTokens } = useTheme();
  const canvasBgVariant =
    themeTokens.canvas.gridVariant === 'lines'
      ? BackgroundVariant.Lines
      : themeTokens.canvas.gridVariant === 'cross'
        ? BackgroundVariant.Cross
        : BackgroundVariant.Dots;
  const [pageTab, setPageTab] = useState<PageTab>('canvas');
  const [activeEnv, setActiveEnv] = useState<EnvType>('DEV');

  // Auth & RBAC state
  const [authLoaded, setAuthLoaded] = useState(false);
  const [authEnabled, setAuthEnabled] = useState(false);
  const [currentUser, setCurrentUser] = useState<UserAccount | null>(null);

  const [connections, setConnections] = useState<Connection[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProjectFilter, setSelectedProjectFilter] = useState<string>(() => {
    try {
      return localStorage.getItem('api_ops_selected_project') || '__all__';
    } catch {
      return '__all__';
    }
  });
  const [showProjectModal, setShowProjectModal] = useState(false);
  const [movingWorkflowId, setMovingWorkflowId] = useState<string | null>(null);
  const [workflows, setWorkflows] = useState<WorkflowListItem[]>([]);
  const [customNodes, setCustomNodes] = useState<CustomNodeDefinition[]>([]);
  const [presets, setPresets] = useState<MappingPreset[]>([]);
  const [activeWorkflowId, setActiveWorkflowId] = useState<string | null>(null);
  const [workflowName, setWorkflowName] = useState('');
  const [isLocked, setIsLocked] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<{
    id: number;
    message: string;
    tone: ToastTone;
    action?: { label: string; onClick: () => void };
  } | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('api_ops_sidebar_collapsed') === 'true';
    } catch {
      return false;
    }
  });
  const [paletteSearch, setPaletteSearch] = useState('');
  const [collapsedPaletteCats, setCollapsedPaletteCats] = useState<Record<string, boolean>>({});
  const [creatingWorkflowInline, setCreatingWorkflowInline] = useState(false);
  const [newWorkflowNameInput, setNewWorkflowNameInput] = useState('New API Pipeline');
  const [showExportModal, setShowExportModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [workflowDrafts, setWorkflowDrafts] = useState<WorkflowChangeDraft[]>([]);
  const [showReviewChangesModal, setShowReviewChangesModal] = useState(false);
  const [activeReviewDraftId, setActiveReviewDraftId] = useState<string | null>(null);
  const [showAutomationModal, setShowAutomationModal] = useState(false);
  const [showDryRunModal, setShowDryRunModal] = useState(false);
  const [dryRunItems, setDryRunItems] = useState<ExecutionItemLog[]>([]);
  const [dryRunLoading, setDryRunLoading] = useState(false);
  const [inspectCustomNodeId, setInspectCustomNodeId] = useState<string | null>(null);
  const [showGroupModal, setShowGroupModal] = useState(false);

  // API Wiki & Node Comments state
  const [workflowComments, setWorkflowComments] = useState<WorkflowNodeComment[]>([]);
  const [commentSummaryByNode, setCommentSummaryByNode] = useState<
    Record<string, NodeCommentSummary>
  >({});
  const [showAllNotesOnCanvas, setShowAllNotesOnCanvas] = useState<boolean>(() => {
    try {
      return localStorage.getItem('api_ops_show_all_notes') === 'true';
    } catch {
      return false;
    }
  });
  const [openNotesToken, setOpenNotesToken] = useState(0);
  const [wikiPeekPageId, setWikiPeekPageId] = useState<string | null>(null);
  const [wikiPickerNodeId, setWikiPickerNodeId] = useState<string | null>(null);
  const [saveToWikiPrefill, setSaveToWikiPrefill] = useState<SaveToWikiPrefill | null>(null);
  const [wikiInitialTarget, setWikiInitialTarget] = useState<{
    shelfId?: string;
    pageId?: string;
    handbookId?: string;
  } | null>(null);
  // Built-in Handbook peek (Code SDK reference) opened from the Code editor
  const [handbookPeekId, setHandbookPeekId] = useState<string | null>(null);

  // ComfyUI-style Component Subgraph Drill-Down Stack (supports nested Components!)
  const [componentStack, setComponentStack] = useState<
    Array<{
      component: CustomNodeDefinition;
      savedParentGraph: WorkflowGraph;
      parentNodeOutputs: Record<string, unknown>;
      parentCappedNodeOutputs: Record<
        string,
        { executionId: string; outputFullBytes?: number; loading?: boolean }
      >;
    }>
  >([]);
  const [testingComponent, setTestingComponent] = useState(false);
  const editingComponent =
    componentStack.length > 0 ? componentStack[componentStack.length - 1].component : null;

  // Operators are automatically restricted to Run-Only mode when Auth is active
  // Watch AI: id of the pending AI draft overlaid on the canvas (canvas is read-only while set)
  const [watchAiDraftId, setWatchAiDraftId] = useState<string | null>(null);
  const [reviewInitialNodeId, setReviewInitialNodeId] = useState<string | null>(null);
  const effectiveLocked =
    isLocked || (authEnabled && currentUser?.role === 'operator') || watchAiDraftId !== null;

  // React Flow state
  const [nodes, setNodes, onNodesChange] = useNodesState<Node<CanvasNodeData>>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [highlightedNodeId, setHighlightedNodeId] = useState<string | null>(null);
  const [mapperModalNodeId, setMapperModalNodeId] = useState<string | null>(null);
  const [sqlModalNodeId, setSqlModalNodeId] = useState<string | null>(null);
  const [codeModalNodeId, setCodeModalNodeId] = useState<string | null>(null);

  // Undo / Redo & Copy/Paste history stacks
  const historyPastRef = useRef<WorkflowGraph[]>([]);
  const historyFutureRef = useRef<WorkflowGraph[]>([]);
  const [historyCounts, setHistoryCounts] = useState({ past: 0, future: 0 });
  const copiedNodeRef = useRef<Node<CanvasNodeData> | null>(null);

  // Execution state
  const [currentExecution, setCurrentExecution] = useState<ExecutionSummary | null>(null);
  const [liveItems, setLiveItems] = useState<ExecutionItemLog[]>([]);
  // Server-side paging of a finished run's item logs (null while streaming a live run over SSE).
  const [liveItemsPaging, setLiveItemsPaging] = useState<DrawerItemsPagingState | null>(null);
  const itemsPageSeqRef = useRef(0);
  const resetDrawerItemsPaging = useCallback(() => {
    itemsPageSeqRef.current += 1; // drop any in-flight page response
    setLiveItemsPaging(null);
  }, []);
  /** Load one page of a finished run's item logs into the drawer (offset 0 replaces, >0 appends). */
  const loadDrawerItemsPage = useCallback(
    async (executionId: string, statusFilter: 'all' | 'failed', offset: number) => {
      const seq = ++itemsPageSeqRef.current;
      setLiveItemsPaging((prev) =>
        prev && prev.executionId === executionId
          ? { ...prev, statusFilter, loading: true, error: null }
          : {
              executionId,
              total: 0,
              totalAll: 0,
              statusCounts: {},
              statusFilter,
              loading: true,
              error: null,
            }
      );
      try {
        const page = await api.listExecutionItems(executionId, {
          offset,
          limit: DRAWER_ITEM_PAGE_SIZE,
          ...(statusFilter === 'failed' ? { status: 'failed' as const } : {}),
        });
        if (seq !== itemsPageSeqRef.current) return;
        setLiveItems((prev) => {
          if (offset === 0) return page.items;
          const seen = new Set(prev.map((i) => i.id));
          return [...prev, ...page.items.filter((i) => !seen.has(i.id))];
        });
        setLiveItemsPaging({
          executionId,
          total: page.total,
          totalAll: page.totalAll,
          statusCounts: page.statusCounts,
          statusFilter,
          loading: false,
          error: null,
        });
      } catch (err) {
        if (seq !== itemsPageSeqRef.current) return;
        setLiveItemsPaging((prev) =>
          prev
            ? {
                ...prev,
                loading: false,
                error: err instanceof Error ? err.message : 'Failed to load item logs',
              }
            : prev
        );
      }
    },
    []
  );
  const [traceEvents, setTraceEvents] = useState<LiveTraceEvent[]>([]);
  const [activeNodeId, setActiveNodeId] = useState<string | null>(null);
  const [activeHud, setActiveHud] = useState<{
    nodeLabel: string;
    rowText?: string;
    dataPreview?: string;
    status: 'running' | 'success' | 'failed';
    triggerType?: TriggerType;
  } | null>(null);
  const [workflowSearch, setWorkflowSearch] = useState('');
  const [confirmDeleteWorkflowId, setConfirmDeleteWorkflowId] = useState<string | null>(null);
  const canvasWrapRef = useRef<HTMLDivElement | null>(null);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  const lastPaneClickRef = useRef<{ time: number; x: number; y: number }>({ time: 0, x: 0, y: 0 });
  const pendingConnectRef = useRef<{
    nodeId: string;
    handleId?: string | null;
    handleType: 'source' | 'target';
  } | null>(null);
  const connectSucceededRef = useRef(false);
  const [isDraggingFromPalette, setIsDraggingFromPalette] = useState(false);
  const [quickAddState, setQuickAddState] = useState<{
    screenPos: { x: number; y: number };
    flowPos: { x: number; y: number };
    pendingWire?: PendingWireContext | null;
    insertOnEdge?: InsertOnEdgeContext | null;
  } | null>(null);
  const [contextMenuState, setContextMenuState] = useState<{
    screenPos: { x: number; y: number };
    target: CanvasContextTarget;
  } | null>(null);
  const [nodeRuntime, setNodeRuntime] = useState<Record<string, NodeRuntimeBadge>>({});
  const [nodeOutputs, setNodeOutputs] = useState<Record<string, unknown>>({});
  const [cappedNodeOutputs, setCappedNodeOutputs] = useState<
    Record<string, { executionId: string; outputFullBytes?: number; loading?: boolean }>
  >({});
  const nodeOutputsRef = useRef(nodeOutputs);
  nodeOutputsRef.current = nodeOutputs;
  const cappedNodeOutputsRef = useRef(cappedNodeOutputs);
  cappedNodeOutputsRef.current = cappedNodeOutputs;
  const [isRunning, setIsRunning] = useState(false);
  const [pendingProdRun, setPendingProdRun] = useState<PendingProdRun | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);
  const dryRunUnsubRef = useRef<(() => void) | null>(null);
  const dryRunSeqRef = useRef(0);

  // Global active tasks (MCP / Cron / Webhook / other tabs)
  const [activeTasks, setActiveTasks] = useState<ActiveExecutionSnapshot[]>([]);
  const [recentTasks, setRecentTasks] = useState<ActiveExecutionSnapshot[]>([]);
  const [tasksStreamConnected, setTasksStreamConnected] = useState(false);
  const [autoFollowActive, setAutoFollowActive] = useState<boolean>(() => {
    try {
      return localStorage.getItem('api_ops_auto_follow_tasks') !== 'false';
    } catch {
      return true;
    }
  });
  const [dismissedBannerIds, setDismissedBannerIds] = useState<string[]>([]);

  // Keep latest callbacks, workflowId & nodes/edges in refs for node data bindings / SSE
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const edgesRef = useRef(edges);
  edgesRef.current = edges;
  const activeWorkflowIdRef = useRef(activeWorkflowId);
  activeWorkflowIdRef.current = activeWorkflowId;
  // Live sync: server revision the canvas currently holds (set on load and successful save)
  const knownRevisionRef = useRef<number | null>(null);
  const workflowsRef = useRef(workflows);
  workflowsRef.current = workflows;
  const isRunningRef = useRef(isRunning);
  isRunningRef.current = isRunning;
  const pageTabRef = useRef(pageTab);
  pageTabRef.current = pageTab;
  const autoFollowActiveRef = useRef(autoFollowActive);
  autoFollowActiveRef.current = autoFollowActive;
  const watchingExecutionIdRef = useRef<string | null>(null);
  const localRunPendingRef = useRef(false);
  const seenRunningIdsRef = useRef<Set<string>>(new Set());
  const rfInstanceRef = useRef<ReactFlowInstance<Node<CanvasNodeData>, Edge> | null>(null);
  const [showLoopBoundaries, setShowLoopBoundaries] = useState(true);
  const runHandlerRef = useRef<(nodeId: string) => void>(() => {});
  const openMapperRef = useRef<(nodeId: string) => void>(() => {});
  const openSqlRef = useRef<(nodeId: string) => void>(() => {});
  const openCodeRef = useRef<(nodeId: string) => void>(() => {});
  const openComponentRef = useRef<(customNodeId: string) => void>(() => {});
  const inlineUpdateConfigRef = useRef<(nodeId: string, config: Record<string, unknown>) => void>(
    () => {}
  );
  const deleteSelfRef = useRef<(nodeId: string) => void>(() => {});
  const sectionDragRef = useRef<{
    sectionId: string;
    lastX: number;
    lastY: number;
    childIds: string[];
  } | null>(null);
  const jumpHighlightTimerRef = useRef<number | null>(null);

  const showToast = useCallback(
    (msg: string, tone?: ToastTone, action?: { label: string; onClick: () => void }) => {
      const id = Date.now() + Math.random();
      const resolvedTone = tone ?? inferToastTone(msg);
      setToast({ id, message: msg, tone: resolvedTone, action });
      setTimeout(() => {
        setToast((curr) => (curr?.id === id ? null : curr));
      }, resolvedTone === 'error' || action ? 4800 : 3200);
    },
    []
  );

  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('api_ops_sidebar_collapsed', String(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  const pushUndoSnapshot = useCallback(() => {
    const snap = reactFlowToGraph(nodesRef.current, edgesRef.current);
    historyPastRef.current = [...historyPastRef.current.slice(-39), snap];
    historyFutureRef.current = [];
    setHistoryCounts({ past: historyPastRef.current.length, future: 0 });
  }, []);

  const applyGraphSnapshot = useCallback(
    (graph: WorkflowGraph) => {
      const { rfNodes, rfEdges } = graphToReactFlow(
        graph,
        nodeRuntime,
        effectiveLocked,
        (id) => runHandlerRef.current(id),
        (id) => openMapperRef.current(id),
        (id) => openCodeRef.current(id),
        (id, cfg) => inlineUpdateConfigRef.current(id, cfg),
        (id) => deleteSelfRef.current(id)
      );
      setNodes(rfNodes);
      setEdges(rfEdges);
      setDirty(true);
    },
    [effectiveLocked, nodeRuntime, setEdges, setNodes]
  );

  const handleUndo = useCallback(() => {
    if (effectiveLocked || historyPastRef.current.length === 0) return;
    const prev = historyPastRef.current[historyPastRef.current.length - 1];
    historyPastRef.current = historyPastRef.current.slice(0, -1);
    const curr = reactFlowToGraph(nodesRef.current, edgesRef.current);
    historyFutureRef.current = [...historyFutureRef.current.slice(-39), curr];
    setHistoryCounts({
      past: historyPastRef.current.length,
      future: historyFutureRef.current.length,
    });
    applyGraphSnapshot(prev);
    showToast('Undo');
  }, [applyGraphSnapshot, effectiveLocked, showToast]);

  const handleRedo = useCallback(() => {
    if (effectiveLocked || historyFutureRef.current.length === 0) return;
    const next = historyFutureRef.current[historyFutureRef.current.length - 1];
    historyFutureRef.current = historyFutureRef.current.slice(0, -1);
    const curr = reactFlowToGraph(nodesRef.current, edgesRef.current);
    historyPastRef.current = [...historyPastRef.current.slice(-39), curr];
    setHistoryCounts({
      past: historyPastRef.current.length,
      future: historyFutureRef.current.length,
    });
    applyGraphSnapshot(next);
    showToast('Redo');
  }, [applyGraphSnapshot, effectiveLocked, showToast]);

  const handleDuplicateNodeById = useCallback(
    (sourceId: string) => {
      if (effectiveLocked) return;
      const src = nodesRef.current.find((n) => n.id === sourceId);
      if (!src) return;
      pushUndoSnapshot();
      const newId = `${src.data.nodeType.split('_')[0]}_${Date.now().toString(36).slice(-4)}${Math.random().toString(36).slice(2, 4)}`;
      const clonedCfg = structuredClone(src.data.config);
      if (src.data.nodeType === 'sticky_note' && clonedCfg && typeof clonedCfg === 'object') {
        (clonedCfg as Record<string, unknown>).pinned = false;
      }
      const cloned: Node<CanvasNodeData> = {
        ...src,
        id: newId,
        selected: false,
        position: { x: src.position.x + 48, y: src.position.y + 48 },
        data: {
          ...src.data,
          label: makeUniqueNodeLabel(
            src.data.label,
            nodesRef.current.map((n) => n.data.label),
            'copy'
          ),
          nodeNumber:
            src.data.nodeType === 'sticky_note'
              ? undefined
              : getNextNodeNumber(nodesRef.current.map((n) => ({ nodeNumber: n.data.nodeNumber }))),
          config: clonedCfg,
          pinnedOutput:
            src.data.pinnedOutput !== undefined
              ? structuredClone(src.data.pinnedOutput)
              : undefined,
          runtime: undefined,
        },
      };
      setNodes((prev) => [...prev, cloned]);
      setSelectedNodeId(newId);
      setDirty(true);
      showToast(`Duplicated "${src.data.label}"`);
    },
    [effectiveLocked, pushUndoSnapshot, setNodes, showToast]
  );

  inlineUpdateConfigRef.current = (nodeId: string, config: Record<string, unknown>) => {
    setNodes((prev) =>
      prev.map((n) => {
        if (n.id !== nodeId) return n;
        const nextLabel =
          n.data.nodeType === 'sticky_note' && typeof config.title === 'string'
            ? config.title.trim() || 'Note'
            : n.data.label;
        return { ...n, data: { ...n.data, label: nextLabel, config } };
      })
    );
    setDirty(true);
  };

  deleteSelfRef.current = (nodeId: string) => {
    if (effectiveLocked) return;
    const target = nodesRef.current.find((n) => n.id === nodeId);
    if (
      target?.data.nodeType === 'sticky_note' &&
      Boolean((target.data.config as Partial<StickyNoteConfig>)?.pinned)
    ) {
      showToast('Note is pinned — unlock it before deleting', 'warning');
      return;
    }
    pushUndoSnapshot();
    setNodes((prev) => prev.filter((n) => n.id !== nodeId));
    setEdges((prev) => prev.filter((e) => e.source !== nodeId && e.target !== nodeId));
    setSelectedNodeId((cur) => (cur === nodeId ? null : cur));
    setDirty(true);
  };

  const refreshConnections = useCallback(async () => {
    const list = await api.listConnections();
    setConnections(list);
  }, []);

  const refreshPresets = useCallback(async () => {
    const list = await api.listPresets();
    setPresets(list);
  }, []);

  const refreshCustomAndWorkflows = useCallback(async () => {
    const [wfs, cns, projRes] = await Promise.all([
      api.listWorkflows(),
      api.listCustomNodes(),
      api.listProjects(),
    ]);
    setWorkflows(wfs);
    setCustomNodes(cns);
    setProjects(projRes.items);
  }, []);

  const refreshWorkflowComments = useCallback(async (workflowId: string | null) => {
    if (!workflowId) {
      setWorkflowComments([]);
      setCommentSummaryByNode({});
      return;
    }
    try {
      const res = await api.listWorkflowComments(workflowId);
      // Stale-response guard: user may have switched workflow while this was in flight.
      if (activeWorkflowIdRef.current !== workflowId) return;
      setWorkflowComments(res.items);
      setCommentSummaryByNode(res.summaryByNode);
    } catch {
      // ignore cleanly
    }
  }, []);

  const refreshWorkflowDrafts = useCallback(async (workflowId: string | null) => {
    if (!workflowId) {
      setWorkflowDrafts([]);
      return;
    }
    try {
      const items = await api.listWorkflowDrafts(workflowId);
      // Stale-response guard: user may have switched workflow while this was in flight.
      if (activeWorkflowIdRef.current !== workflowId) return;
      setWorkflowDrafts(items);
    } catch {
      // Ignore transient load error
    }
  }, []);

  useEffect(() => {
    void refreshWorkflowComments(activeWorkflowId);
    void refreshWorkflowDrafts(activeWorkflowId);
  }, [activeWorkflowId, refreshWorkflowComments, refreshWorkflowDrafts]);

  // Monotonic counter: bumped by every canvas load and every openWorkflowById request.
  const openWorkflowSeqRef = useRef(0);
  const loadWorkflowIntoCanvas = useCallback(
    (wf: Workflow, opts?: { skipHydration?: boolean }) => {
      openWorkflowSeqRef.current += 1;
      unsubscribeRef.current?.();
      unsubscribeRef.current = null;
      watchingExecutionIdRef.current = null;
      setIsRunning(false);
      setActiveWorkflowId(wf.id);
      activeWorkflowIdRef.current = wf.id;
      knownRevisionRef.current = wf.revision ?? null;
      setWorkflowName(wf.name);
      setIsLocked(wf.isLocked);
      setActiveEnv(wf.defaultEnv);
      setSelectedNodeId(null);
      setNodeRuntime({});
      setNodeOutputs({});
      setCappedNodeOutputs({});
      setCurrentExecution(null);
      setLiveItems([]);
      resetDrawerItemsPaging();
      setTraceEvents([]);
      setActiveNodeId(null);
      setActiveHud(null);
      setDirty(false);
      setComponentStack([]);
      historyPastRef.current = [];
      historyFutureRef.current = [];
      setHistoryCounts({ past: 0, future: 0 });

      const lockedNow = wf.isLocked || (authEnabled && currentUser?.role === 'operator');
      const { rfNodes, rfEdges } = graphToReactFlow(
        wf.graph,
        {},
        lockedNow,
        (id) => runHandlerRef.current(id),
        (id) => openMapperRef.current(id),
        (id) => openCodeRef.current(id),
        (id, cfg) => inlineUpdateConfigRef.current(id, cfg),
        (id) => deleteSelfRef.current(id)
      );
      setNodes(rfNodes);
      setEdges(rfEdges);
      setTimeout(() => {
        rfInstanceRef.current?.fitView({ padding: 0.18, duration: 260 });
      }, 45);

      if (opts?.skipHydration) return;

      // Persistent Last Output Hydration: restore capped nodeOutputs from latest execution automatically!
      // Full node outputs are fetched lazily on demand (Full JSON download / Field Mapper / SQL / Code).
      void api
        .listExecutions({ workflowId: wf.id })
        .then(async (execs) => {
          if (activeWorkflowIdRef.current !== wf.id || execs.length === 0) return;
          const latest = execs.find((e) => e.mode !== 'dry_run') ?? execs[0];
          const detail = await api.getExecutionDetail(latest.id, {
            items: 'none',
            outputs: 'capped',
          });
          if (activeWorkflowIdRef.current !== wf.id) return;
          const hydrated: Record<string, unknown> = {};
          const hydratedCapped: Record<
            string,
            { executionId: string; outputFullBytes?: number }
          > = {};
          for (const nr of detail.nodeRuns) {
            if (nr.output !== undefined && nr.output !== null) {
              hydrated[nr.nodeId] = nr.output;
              if (nr.outputCapped || isExternalizedLoopOutput(nr.output)) {
                hydratedCapped[nr.nodeId] = {
                  executionId: detail.id,
                  outputFullBytes: nr.outputFullBytes,
                };
              }
            }
          }
          if (Object.keys(hydrated).length > 0) {
            const existingLiveKeys = new Set(Object.keys(nodeOutputsRef.current));
            setNodeOutputs((prev) => ({ ...hydrated, ...prev }));
            setCappedNodeOutputs((prev) => {
              const next = { ...prev };
              for (const [nid, meta] of Object.entries(hydratedCapped)) {
                if (!existingLiveKeys.has(nid) && !(nid in next)) {
                  next[nid] = meta;
                }
              }
              return next;
            });
          }
        })
        .catch(() => {
          // ignore hydration errors cleanly
        });
    },
    [authEnabled, currentUser?.role, setEdges, setNodes]
  );

  // A slow fetch for workflow A must never paint over a newer open of B (see loadWorkflowIntoCanvas).
  const openWorkflowById = useCallback(
    async (id: string, opts?: { skipHydration?: boolean }) => {
      const seq = ++openWorkflowSeqRef.current;
      try {
        const wf = await api.getWorkflow(id);
        if (seq !== openWorkflowSeqRef.current) return;
        loadWorkflowIntoCanvas(wf, opts);
      } catch (err) {
        if (seq !== openWorkflowSeqRef.current) return;
        showToast(err instanceof Error ? err.message : 'Failed to open workflow', 'error');
      }
    },
    [loadWorkflowIntoCanvas, showToast]
  );

  // Live sync over SSE: workflows / drafts / comments changed by MCP agents, other tabs or users
  const liveSync = useWorkflowLiveSync({
    enabled: authLoaded && (!authEnabled || Boolean(currentUser)),
    activeWorkflowId,
    knownRevisionRef,
    dirty,
    busy: isRunning || componentStack.length > 0,
    saving,
    reloadActiveWorkflow: async () => {
      const id = activeWorkflowIdRef.current;
      if (!id) return;
      const wf = await api.getWorkflow(id);
      if (activeWorkflowIdRef.current !== id) return;
      setWorkflows((prev) => prev.map((w) => (w.id === wf.id ? toWorkflowListItem(wf) : w)));
      loadWorkflowIntoCanvas(wf);
    },
    refreshWorkflowList: async () => {
      const wfs = await api.listWorkflows();
      setWorkflows(wfs);
    },
    refreshDrafts: (id) => refreshWorkflowDrafts(id),
    refreshComments: (id) => refreshWorkflowComments(id),
    notify: showToast,
    onReviewDraft: (draftId) => {
      setActiveReviewDraftId(draftId);
      setShowReviewChangesModal(true);
    },
  });

  const watchAi = useWatchAiMode({
    activeWorkflowId,
    followedDraftId: watchAiDraftId,
    setFollowedDraftId: setWatchAiDraftId,
    addEventListener: liveSync.addEventListener,
    onExit: (reason) => showToast(`Watch AI stopped — ${reason}`, 'info'),
  });

  const handleStartWatchAi = useCallback(() => {
    if (dirty) {
      showToast('Save or discard your canvas edits before watching AI changes', 'warning');
      return;
    }
    const draft = pickDraftToWatch(workflowDrafts);
    if (!draft) {
      showToast('No pending AI draft to watch for this workflow', 'info');
      return;
    }
    setSelectedNodeId(null);
    setWatchAiDraftId(draft.id);
  }, [dirty, showToast, workflowDrafts]);

  // Compute Loop Scopes (Start -> Body -> End -> Done) using shared engine algorithm
  const loopScopes = useMemo(
    () =>
      analyzeLoopScopes(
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
      ),
    [nodes, edges]
  );

  // Live execution-flow node numbering (#1, #2, #3...) — preserves persisted nodeNumber so #N never drifts!
  const nodeNumberById = useMemo(
    () =>
      resolveNodeNumbers(
        nodes.map((n) => ({
          id: n.id,
          type: n.data.nodeType,
          position: n.position,
          nodeNumber: n.data.nodeNumber,
        })),
        edges.map((e) => ({
          source: e.source,
          target: e.target,
          sourceHandle: e.sourceHandle ?? null,
        }))
      ),
    [edges, nodes]
  );

  // Shared n8n-style upstream context & grouped variable picker analysis
  const graphNodesForAnalysis = useMemo(
    () =>
      nodes.map((n) => ({
        id: n.id,
        type: n.data.nodeType,
        label: n.data.label,
        nodeNumber: nodeNumberById[n.id],
        position: n.position,
        disabled: n.data.disabled,
        pinnedOutput: n.data.pinnedOutput,
        config: n.data.config,
      })),
    [nodeNumberById, nodes]
  );

  const graphEdgesForAnalysis = useMemo(
    () =>
      edges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        sourceHandle: e.sourceHandle ?? null,
        targetHandle: e.targetHandle ?? null,
      })),
    [edges]
  );

  // Live Pre-Flight Graph Validation (broken variables, missing connection, unmapped required, etc.)
  const validationIssues = useMemo(
    () =>
      validateWorkflowGraph(graphNodesForAnalysis, graphEdgesForAnalysis, {
        connectionIds: new Set(connections.map((c) => c.id)),
        liveNodeOutputs: nodeOutputs,
        componentParamsSchema: editingComponent?.paramsSchema,
        componentInputPorts: editingComponent?.inputPorts,
      }),
    [
      connections,
      editingComponent?.inputPorts,
      editingComponent?.paramsSchema,
      graphEdgesForAnalysis,
      graphNodesForAnalysis,
      nodeOutputs,
    ]
  );

  const issuesByNodeId = useMemo(() => {
    const map: Record<string, GraphValidationIssue[]> = {};
    for (const iss of validationIssues) {
      if (!map[iss.nodeId]) map[iss.nodeId] = [];
      map[iss.nodeId].push(iss);
    }
    return map;
  }, [validationIssues]);

  const customNodeById = useMemo(
    () => new Map(customNodes.map((c) => [c.id, c])),
    [customNodes]
  );

  const selectedGroupableNodes = useMemo(
    () =>
      nodes.filter(
        (n) =>
          n.selected &&
          n.data.nodeType !== 'sticky_note' &&
          n.data.nodeType !== 'component_input' &&
          n.data.nodeType !== 'component_output' &&
          !UNSUPPORTED_COMPOSITE_NODE_TYPES.has(n.data.nodeType)
      ),
    [nodes]
  );

  const getNodeBoxForSection = useCallback((n: Node<CanvasNodeData>) => {
    if (n.data.nodeType === 'sticky_note') {
      const cfg = (n.data.config ?? {}) as Partial<StickyNoteConfig>;
      const isSec = cfg.variant === 'section';
      const w = n.measured?.width ?? Number(cfg.width ?? (isSec ? 520 : 280));
      const h = n.measured?.height ?? Number(cfg.height ?? (isSec ? 340 : 160));
      return { x: n.position.x, y: n.position.y, w, h };
    }
    const w =
      n.measured?.width ??
      (n.data.nodeType === 'field_mapper' || n.data.nodeType === 'sql_query' ? 280 : 264);
    const h = n.measured?.height ?? 128;
    return { x: n.position.x, y: n.position.y, w, h };
  }, []);

  const handleJumpToNodeNumber = useCallback(
    (num: number) => {
      const target = nodesRef.current.find((n) => nodeNumberById[n.id] === num);
      if (!target) {
        showToast(`Node #${num} not found`, 'warning');
        return;
      }
      setSelectedNodeId(target.id);
      setHighlightedNodeId(target.id);
      if (jumpHighlightTimerRef.current) {
        window.clearTimeout(jumpHighlightTimerRef.current);
      }
      jumpHighlightTimerRef.current = window.setTimeout(() => {
        setHighlightedNodeId((cur) => (cur === target.id ? null : cur));
      }, 2200);
      const box = getNodeBoxForSection(target);
      const curZoom = rfInstanceRef.current?.getZoom() ?? 0.9;
      rfInstanceRef.current?.setCenter(box.x + box.w / 2, box.y + box.h / 2, {
        zoom: Math.max(curZoom, 0.9),
        duration: 360,
      });
    },
    [getNodeBoxForSection, nodeNumberById, showToast]
  );

  const handleFitSectionToNodes = useCallback(
    (sectionId: string) => {
      if (effectiveLocked) return;
      const curNodes = nodesRef.current;
      const sec = curNodes.find((n) => n.id === sectionId);
      if (!sec || sec.data.nodeType !== 'sticky_note') return;
      const cfg = (sec.data.config ?? {}) as Partial<StickyNoteConfig>;
      if (cfg.pinned) {
        showToast('Section is pinned — unlock before resizing', 'warning');
        return;
      }
      const secBox = getNodeBoxForSection(sec);
      const enclosed = curNodes.filter((other) => {
        if (other.id === sectionId) return false;
        if (
          other.data.nodeType === 'sticky_note' &&
          (other.data.config as Partial<StickyNoteConfig>)?.variant === 'section'
        ) {
          return false;
        }
        const ob = getNodeBoxForSection(other);
        const cx = ob.x + ob.w / 2;
        const cy = ob.y + ob.h / 2;
        return (
          cx >= secBox.x &&
          cx <= secBox.x + secBox.w &&
          cy >= secBox.y &&
          cy <= secBox.y + secBox.h
        );
      });
      if (enclosed.length === 0) {
        showToast('No nodes inside this section frame to fit', 'info');
        return;
      }
      pushUndoSnapshot();
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const n of enclosed) {
        const b = getNodeBoxForSection(n);
        minX = Math.min(minX, b.x);
        minY = Math.min(minY, b.y);
        maxX = Math.max(maxX, b.x + b.w);
        maxY = Math.max(maxY, b.y + b.h);
      }
      const hasDesc = Boolean((cfg.text ?? '').trim());
      const padX = 36;
      const padTop = hasDesc ? 112 : 66;
      const padBottom = 36;
      const nextX = Math.round((minX - padX) / 10) * 10;
      const nextY = Math.round((minY - padTop) / 10) * 10;
      const nextW = Math.max(260, Math.min(2400, Math.round((maxX - minX + padX * 2) / 10) * 10));
      const nextH = Math.max(
        160,
        Math.min(1800, Math.round((maxY - minY + padTop + padBottom) / 10) * 10)
      );
      setNodes((prev) =>
        prev.map((n) =>
          n.id === sectionId
            ? {
                ...n,
                position: { x: nextX, y: nextY },
                data: {
                  ...n.data,
                  config: { ...n.data.config, width: nextW, height: nextH, collapsed: false },
                },
              }
            : n
        )
      );
      setDirty(true);
      showToast(`Fitted section frame around ${enclosed.length} node(s)`);
    },
    [effectiveLocked, getNodeBoxForSection, pushUndoSnapshot, setNodes, showToast]
  );

  const handleWrapNodesInSection = useCallback(
    (nodeIds: string[]) => {
      if (effectiveLocked) return;
      const curNodes = nodesRef.current;
      const idSet = new Set(
        nodeIds.length > 0
          ? nodeIds
          : curNodes.filter((n) => n.selected).map((n) => n.id)
      );
      const targets = curNodes.filter(
        (n) =>
          idSet.has(n.id) &&
          !(
            n.data.nodeType === 'sticky_note' &&
            (n.data.config as Partial<StickyNoteConfig>)?.variant === 'section'
          )
      );
      if (targets.length === 0) return;

      pushUndoSnapshot();
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const n of targets) {
        const b = getNodeBoxForSection(n);
        minX = Math.min(minX, b.x);
        minY = Math.min(minY, b.y);
        maxX = Math.max(maxX, b.x + b.w);
        maxY = Math.max(maxY, b.y + b.h);
      }
      const padX = 36;
      const padTop = 66;
      const padBottom = 36;
      const x = Math.round((minX - padX) / 10) * 10;
      const y = Math.round((minY - padTop) / 10) * 10;
      const width = Math.max(300, Math.min(2400, Math.round((maxX - minX + padX * 2) / 10) * 10));
      const height = Math.max(
        180,
        Math.min(1800, Math.round((maxY - minY + padTop + padBottom) / 10) * 10)
      );

      const secCount =
        curNodes.filter(
          (n) =>
            n.data.nodeType === 'sticky_note' &&
            (n.data.config as Partial<StickyNoteConfig>)?.variant === 'section'
        ).length + 1;
      const id = `section_${Date.now().toString(36).slice(-4)}${Math.random().toString(36).slice(2, 4)}`;
      const title = `Section ${secCount}`;
      const sectionNode: Node<CanvasNodeData> = {
        id,
        type: 'stickyNote',
        position: { x, y },
        draggable: !effectiveLocked,
        zIndex: -10,
        className: '!z-[-10] !pointer-events-none',
        data: {
          label: title,
          nodeType: 'sticky_note',
          config: {
            ...createDefaultNodeConfig('sticky_note'),
            title,
            text: '',
            color: 'slate',
            variant: 'section',
            badge: 'spec',
            fontSize: 'md',
            collapsed: false,
            pinned: false,
            width,
            height,
          },
          isLocked: effectiveLocked,
          onRunToNode: (nid) => runHandlerRef.current(nid),
          onOpenMapper: (nid) => openMapperRef.current(nid),
          onOpenCodeEditor: (nid) => openCodeRef.current(nid),
          onInlineUpdateConfig: (nid, cfg) => inlineUpdateConfigRef.current(nid, cfg),
          onDeleteSelf: (nid) => deleteSelfRef.current(nid),
        },
      };
      setNodes((prev) => [sectionNode, ...prev.map((n) => ({ ...n, selected: false }))]);
      setSelectedNodeId(id);
      setDirty(true);
      showToast(`Wrapped ${targets.length} node(s) in "${title}"`);
    },
    [effectiveLocked, getNodeBoxForSection, pushUndoSnapshot, setNodes, showToast]
  );

  const renderedNodes = useMemo<Node<CanvasNodeData>[]>(() => {
    const badgeMap = new Map<string, { badge: 'start' | 'end' | 'start_end'; colorIndex: number }>();
    if (showLoopBoundaries && loopScopes.length > 0) {
      const sortedScopes = [...loopScopes].sort((a, b) => a.depth - b.depth);
      for (const s of sortedScopes) {
        const startSet = new Set(s.startNodeIds);
        const endSet = new Set(s.endNodeIds);
        for (const id of s.directBodyNodeIds) {
          const isStart = startSet.has(id);
          const isEnd = endSet.has(id);
          if (isStart && isEnd) badgeMap.set(id, { badge: 'start_end', colorIndex: s.colorIndex });
          else if (isStart) badgeMap.set(id, { badge: 'start', colorIndex: s.colorIndex });
          else if (isEnd) badgeMap.set(id, { badge: 'end', colorIndex: s.colorIndex });
        }
      }
    }

    const nodeLabelByNumber: Record<number, string> = {};
    for (const n of nodes) {
      const num = nodeNumberById[n.id];
      if (num !== undefined) {
        nodeLabelByNumber[num] = n.data.label;
      }
    }

    const sectionNodeCounts: Record<string, number> = {};
    for (const sec of nodes) {
      if (sec.data.nodeType !== 'sticky_note') continue;
      const scfg = (sec.data.config ?? {}) as Partial<StickyNoteConfig>;
      if (scfg.variant !== 'section' || scfg.collapsed) continue;
      const sb = getNodeBoxForSection(sec);
      let count = 0;
      for (const other of nodes) {
        if (other.id === sec.id) continue;
        if (
          other.data.nodeType === 'sticky_note' &&
          (other.data.config as Partial<StickyNoteConfig>)?.variant === 'section'
        ) {
          continue;
        }
        const ob = getNodeBoxForSection(other);
        const cx = ob.x + ob.w / 2;
        const cy = ob.y + ob.h / 2;
        if (cx >= sb.x && cx <= sb.x + sb.w && cy >= sb.y && cy <= sb.y + sb.h) {
          count += 1;
        }
      }
      sectionNodeCounts[sec.id] = count;
    }

    return nodes.map((n) => {
      const info = badgeMap.get(n.id);
      const isHighlighted = highlightedNodeId === n.id;
      const liveNum = nodeNumberById[n.id];
      const nodeIssues = issuesByNodeId[n.id];
      const cnId =
        n.data.nodeType === 'custom_node'
          ? String((n.data.config as { customNodeId?: string })?.customNodeId ?? '')
          : '';
      const cnDef = cnId ? customNodeById.get(cnId) ?? null : null;
      const isSticky = n.data.nodeType === 'sticky_note';
      const stickyCfg = isSticky ? ((n.data.config ?? {}) as Partial<StickyNoteConfig>) : null;
      const isSection = isSticky && stickyCfg?.variant === 'section';
      const isPinnedSticky = isSticky && Boolean(stickyCfg?.pinned);

      return {
        ...n,
        draggable: !effectiveLocked && !isPinnedSticky,
        zIndex: isSection ? -10 : n.zIndex,
        className: isSection ? '!z-[-10] !pointer-events-none' : undefined,
        data: {
          ...n.data,
          nodeNumber: liveNum,
          customNodeDef: cnDef,
          onOpenSqlEditor: (nid: string) => openSqlRef.current(nid),
          onOpenComponentSubgraph: (cid: string) => openComponentRef.current(cid),
          onNotify: showToast,
          ...(isSticky
            ? {
                onDuplicateSelf: handleDuplicateNodeById,
                onJumpToNodeNumber: handleJumpToNodeNumber,
                onFitSectionToNodes: handleFitSectionToNodes,
                nodeLabelByNumber,
                sectionNodeCount: sectionNodeCounts[n.id] ?? 0,
              }
            : {}),
          loopBadge: info?.badge,
          loopColorIndex: info?.colorIndex,
          isHighlighted,
          validationIssues: nodeIssues,
          showAllNotesOnCanvas,
          commentSummary: commentSummaryByNode[n.id],
          onOpenNodeComments: (nid: string) => {
            setSelectedNodeId(nid);
            setOpenNotesToken((t) => t + 1);
          },
          onOpenWikiPeek: (pageId: string) => setWikiPeekPageId(pageId),
        },
      };
    });
  }, [
    commentSummaryByNode,
    customNodeById,
    effectiveLocked,
    getNodeBoxForSection,
    handleDuplicateNodeById,
    handleFitSectionToNodes,
    handleJumpToNodeNumber,
    highlightedNodeId,
    issuesByNodeId,
    loopScopes,
    nodeNumberById,
    nodes,
    showAllNotesOnCanvas,
    showLoopBoundaries,
    showToast,
  ]);

  // ComfyUI-style semantic port-colored edges + live execution glow
  const renderedEdges = useMemo<Edge[]>(() => {
    const nodeById = new Map(nodes.map((n) => [n.id, n]));
    return edges.map((e) => {
      const isFlowingIn =
        (activeNodeId !== null && e.target === activeNodeId) ||
        nodeRuntime[e.target]?.status === 'running';
      const srcStatus = nodeRuntime[e.source]?.status;
      const tgtStatus = nodeRuntime[e.target]?.status;
      const baseColor = resolveEdgeSemanticColor(e, nodeById.get(e.source), customNodeById);

      const stroke = isFlowingIn
        ? '#38bdf8'
        : srcStatus === 'success' && tgtStatus === 'success'
          ? '#10b981'
          : tgtStatus === 'failed'
            ? '#f43f5e'
            : baseColor;

      return {
        ...e,
        animated: isFlowingIn,
        markerEnd: { type: MarkerType.ArrowClosed, color: stroke },
        style: {
          ...e.style,
          stroke,
          strokeWidth: isFlowingIn ? 3 : 2,
        },
        labelStyle: {
          fill: '#e2e8f0',
          fontSize: 10,
          fontWeight: 600,
        },
        labelBgStyle: {
          fill: '#0f172a',
          fillOpacity: 0.92,
          stroke: stroke,
          strokeWidth: 0.8,
          strokeOpacity: 0.55,
        },
        labelBgPadding: [5, 2] as [number, number],
        labelBgBorderRadius: 6,
      };
    });
  }, [activeNodeId, customNodeById, edges, nodeRuntime, nodes]);

  const handleAutoLayout = useCallback(() => {
    if (effectiveLocked || nodes.length === 0) return;
    pushUndoSnapshot();
    const arranged = autoLayoutNodes(nodes, edges);
    setNodes(arranged);
    setDirty(true);
    setTimeout(() => {
      rfInstanceRef.current?.fitView({ padding: 0.16, duration: 350 });
    }, 35);
    showToast('Auto-arranged nodes cleanly — click Save to keep positions');
  }, [edges, effectiveLocked, nodes, pushUndoSnapshot, setNodes, showToast]);

  // Keyboard shortcuts: Shift+L (Auto Layout), Ctrl+Z (Undo), Ctrl+Y/Ctrl+Shift+Z (Redo), Ctrl+D (Duplicate), Ctrl+C/V (Copy/Paste)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (pageTab !== 'canvas' || effectiveLocked) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable ||
          target.closest('.cm-editor'))
      ) {
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (!mod && !e.shiftKey && !e.altKey && (e.code === 'Space' || e.key === ' ')) {
        if (target?.tagName === 'BUTTON') return;
        if (
          quickAddState ||
          showGroupModal ||
          mapperModalNodeId ||
          sqlModalNodeId ||
          codeModalNodeId ||
          showImportModal ||
          showExportModal ||
          showHistoryModal ||
          showReviewChangesModal ||
          showAutomationModal ||
          pendingProdRun ||
          (!activeWorkflowId && !editingComponent)
        ) {
          return;
        }
        e.preventDefault();
        setContextMenuState(null);
        const rect = canvasWrapRef.current?.getBoundingClientRect();
        const ptr = lastPointerRef.current;
        const screenPos =
          rect &&
          ptr &&
          ptr.x >= rect.left &&
          ptr.x <= rect.right &&
          ptr.y >= rect.top &&
          ptr.y <= rect.bottom
            ? ptr
            : rect
              ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
              : { x: window.innerWidth / 2, y: window.innerHeight / 2 };
        const flowPos = rfInstanceRef.current?.screenToFlowPosition(screenPos) ?? { x: 260, y: 180 };
        setQuickAddState({ screenPos, flowPos });
      } else if (e.shiftKey && !mod && k === 'l') {
        e.preventDefault();
        handleAutoLayout();
      } else if (mod && !e.shiftKey && k === 'z') {
        e.preventDefault();
        handleUndo();
      } else if ((mod && k === 'y') || (mod && e.shiftKey && k === 'z')) {
        e.preventDefault();
        handleRedo();
      } else if (mod && k === 'd' && selectedNodeId) {
        e.preventDefault();
        handleDuplicateNodeById(selectedNodeId);
      } else if (mod && k === 'c' && selectedNodeId) {
        const found = nodesRef.current.find((n) => n.id === selectedNodeId);
        if (found) {
          copiedNodeRef.current = found;
          showToast(`Copied "${found.data.label}"`);
        }
      } else if (mod && k === 'v' && copiedNodeRef.current) {
        e.preventDefault();
        const src = copiedNodeRef.current;
        pushUndoSnapshot();
        const newId = `${src.data.nodeType.split('_')[0]}_${Date.now().toString(36).slice(-4)}${Math.random().toString(36).slice(2, 4)}`;
        const pasted: Node<CanvasNodeData> = {
          ...src,
          id: newId,
          selected: false,
          position: { x: src.position.x + 60, y: src.position.y + 60 },
          data: {
            ...src.data,
            label: makeUniqueNodeLabel(
              src.data.label,
              nodesRef.current.map((n) => n.data.label),
              'copy'
            ),
            nodeNumber:
              src.data.nodeType === 'sticky_note'
                ? undefined
                : getNextNodeNumber(nodesRef.current.map((n) => ({ nodeNumber: n.data.nodeNumber }))),
            config: structuredClone(src.data.config),
            pinnedOutput:
              src.data.pinnedOutput !== undefined
                ? structuredClone(src.data.pinnedOutput)
                : undefined,
            runtime: undefined,
          },
        };
        setNodes((prev) => [...prev, pasted]);
        setSelectedNodeId(newId);
        setDirty(true);
        showToast(`Pasted "${src.data.label}"`);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeWorkflowId,
    codeModalNodeId,
    editingComponent,
    effectiveLocked,
    handleAutoLayout,
    handleDuplicateNodeById,
    handleRedo,
    handleUndo,
    mapperModalNodeId,
    sqlModalNodeId,
    pageTab,
    pendingProdRun,
    pushUndoSnapshot,
    quickAddState,
    selectedNodeId,
    setNodes,
    showAutomationModal,
    showExportModal,
    showGroupModal,
    showHistoryModal,
    showReviewChangesModal,
    showImportModal,
    showToast,
  ]);

  const loadWorkspaceData = useCallback(async () => {
    const [conns, wfs, prs, cns, projRes] = await Promise.all([
      api.listConnections(),
      api.listWorkflows(),
      api.listPresets(),
      api.listCustomNodes(),
      api.listProjects(),
    ]);
    setConnections(conns);
    setWorkflows(wfs);
    setPresets(prs);
    setCustomNodes(cns);
    setProjects(projRes.items);
    setSelectedProjectFilter((prev) => {
      if (prev === '__all__' || prev === '__unassigned__') return prev;
      return projRes.items.some((p) => p.id === prev) ? prev : '__all__';
    });
    if (wfs.length > 0 && !activeWorkflowIdRef.current) {
      void openWorkflowById(wfs[0].id);
    }
  }, [openWorkflowById]);

  useEffect(() => {
    void (async () => {
      try {
        const status = await api.getAuthStatus();
        setAuthEnabled(status.authEnabled);
        setCurrentUser(status.user);
        setAuthLoaded(true);
        if (!status.authEnabled || status.user) {
          await loadWorkspaceData();
        }
      } catch {
        setAuthLoaded(true);
        await loadWorkspaceData().catch(() => {});
      }
    })();

    return () => {
      unsubscribeRef.current?.();
      dryRunUnsubRef.current?.();
    };
  }, [loadWorkspaceData]);

  // Sync runtime badges, export download links, and lock flag into React Flow node data
  useEffect(() => {
    setNodes((prev) =>
      prev.map((n) => {
        let exportDownload: { url: string; fileName: string } | null = null;
        if (n.data.nodeType === 'export_excel') {
          const out = nodeOutputs[n.id];
          if (out && typeof out === 'object') {
            const o = out as { downloadUrl?: unknown; fileName?: unknown; _dryRun?: unknown };
            if (!o._dryRun && typeof o.downloadUrl === 'string' && typeof o.fileName === 'string' && o.fileName) {
              exportDownload = { url: o.downloadUrl, fileName: o.fileName };
            }
          }
        }
        return {
          ...n,
          draggable: !effectiveLocked,
          data: {
            ...n.data,
            runtime: nodeRuntime[n.id],
            exportDownload,
            onNotify: showToast,
            isLocked: effectiveLocked,
          },
        };
      })
    );
  }, [nodeRuntime, nodeOutputs, effectiveLocked, setNodes]);

  const handleOpenComponentSubgraph = useCallback(
    (compId: string) => {
      const comp = customNodes.find((c) => c.id === compId);
      if (!comp || comp.kind !== 'composite') {
        showToast('Component subgraph not found');
        return;
      }
      if (componentStack.some((f) => f.component.id === comp.id)) {
        showToast(`Already editing "${comp.name}"`);
        return;
      }
      const savedParentGraph = reactFlowToGraph(nodesRef.current, edgesRef.current);
      setComponentStack((prev) => [
        ...prev,
        {
          component: comp,
          savedParentGraph,
          parentNodeOutputs: nodeOutputs,
          parentCappedNodeOutputs: cappedNodeOutputs,
        },
      ]);
      setPageTab('canvas');
      setSelectedNodeId(null);
      setNodeRuntime({});
      setNodeOutputs({});
      setCappedNodeOutputs({});
      setDirty(false);
      historyPastRef.current = [];
      historyFutureRef.current = [];
      setHistoryCounts({ past: 0, future: 0 });

      const subGraph: WorkflowGraph = comp.subGraph ?? {
        nodes: [
          {
            id: 'cin_1',
            type: 'component_input',
            position: { x: 80, y: 160 },
            data: {
              label: 'Component Input',
              config: { ports: comp.inputPorts, sampleInput: comp.sampleInput?.[0] ?? {} },
            },
          },
          {
            id: 'cout_1',
            type: 'component_output',
            position: { x: 520, y: 160 },
            data: {
              label: `Out: ${comp.outputPorts[0]?.label || 'Out'}`,
              config: {
                portId: comp.outputPorts[0]?.id ?? 'out',
                portLabel: comp.outputPorts[0]?.label ?? 'Out',
                color: comp.outputPorts[0]?.color ?? 'emerald',
                outputExpression: '{{input}}',
              },
            },
          },
        ],
        edges: [
          {
            id: 'ce_init',
            source: 'cin_1',
            sourceHandle: comp.inputPorts[0]?.id ?? 'in',
            target: 'cout_1',
          },
        ],
      };

      const { rfNodes, rfEdges } = graphToReactFlow(
        subGraph,
        {},
        effectiveLocked,
        (id) => runHandlerRef.current(id),
        (id) => openMapperRef.current(id),
        (id) => openCodeRef.current(id),
        (id, cfg) => inlineUpdateConfigRef.current(id, cfg),
        (id) => deleteSelfRef.current(id)
      );
      setNodes(rfNodes);
      setEdges(rfEdges);
      setTimeout(() => {
        rfInstanceRef.current?.fitView({ padding: 0.18, duration: 240 });
      }, 45);
    },
    [
      cappedNodeOutputs,
      componentStack,
      customNodes,
      effectiveLocked,
      nodeOutputs,
      setEdges,
      setNodes,
      showToast,
    ]
  );

  openComponentRef.current = handleOpenComponentSubgraph;

  const handleSaveEditingComponent = useCallback(
    async (silent = false): Promise<CustomNodeDefinition | null> => {
      if (!editingComponent) return null;
      setSaving(true);
      try {
        const subGraph = reactFlowToGraph(nodesRef.current, edgesRef.current);
        // Auto-sync output ports from any `component_output` nodes present in the subgraph
        const outPortMap = new Map(editingComponent.outputPorts.map((p) => [p.id, p]));
        for (const n of subGraph.nodes) {
          if (n.type === 'component_output') {
            const cfg = n.data.config as { portId?: string; portLabel?: string; color?: string };
            const pid = (cfg.portId ?? '').trim();
            if (pid && !outPortMap.has(pid)) {
              outPortMap.set(pid, {
                id: pid,
                label: cfg.portLabel || pid,
                description: '',
                color: cfg.color || 'emerald',
              });
            }
          }
        }
        const syncedOutputPorts = Array.from(outPortMap.values());
        const updated = await api.updateCustomNode(editingComponent.id, {
          subGraph,
          outputPorts: syncedOutputPorts,
        });
        setCustomNodes((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
        setComponentStack((prev) =>
          prev.map((frame, i) =>
            i === prev.length - 1 ? { ...frame, component: updated } : frame
          )
        );
        setDirty(false);
        if (!silent) showToast(`Component "${updated.name}" saved`);
        return updated;
      } finally {
        setSaving(false);
      }
    },
    [editingComponent, showToast]
  );

  const handleTestEditingComponent = useCallback(
    async (dryRun: boolean) => {
      if (!editingComponent) return;
      setTestingComponent(true);
      try {
        if (dirty) {
          await handleSaveEditingComponent(true);
        }
        const testEnv: EnvType = activeEnv === 'PROD' ? 'DEV' : activeEnv;
        const cinNode = nodesRef.current.find((n) => n.data.nodeType === 'component_input');
        const cinSample = (cinNode?.data.config as { sampleInput?: unknown } | undefined)?.sampleInput;
        const sampleInput =
          cinSample && typeof cinSample === 'object' && Object.keys(cinSample as object).length > 0
            ? [cinSample]
            : editingComponent.sampleInput;

        const res = await api.testCustomNode(editingComponent.id, {
          sampleInput,
          env: testEnv,
          dryRun,
        });

        const nextOutputs: Record<string, unknown> = { ...(res.innerNodeOutputs ?? {}) };
        const nextRuntime: Record<string, NodeRuntimeBadge> = {};
        for (const n of nodesRef.current) {
          if (n.id in nextOutputs) {
            const out = nextOutputs[n.id] as { ok?: boolean; error?: string } | undefined;
            const failed = out && typeof out === 'object' && out.ok === false;
            nextRuntime[n.id] = {
              status: failed ? 'failed' : 'success',
              dataPreview: failed
                ? String(out?.error ?? 'Failed')
                : dryRun
                  ? 'Dry-Run OK'
                  : 'OK',
              error: failed ? String(out?.error ?? '') : null,
            };
          }
        }
        setNodeOutputs(nextOutputs);
        setCappedNodeOutputs({});
        setNodeRuntime(nextRuntime);
        showToast(
          `${dryRun ? 'Dry-Run' : testEnv} Test OK (${res.durationMs}ms) → Active Ports: [${(res.activePorts ?? []).join(', ')}]`
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Component test failed');
      } finally {
        setTestingComponent(false);
      }
    },
    [activeEnv, dirty, editingComponent, handleSaveEditingComponent, showToast]
  );

  const handleExitComponentSubgraph = useCallback(
    async (popCount = 1) => {
      if (componentStack.length === 0) return;
      if (dirty && !effectiveLocked) {
        await handleSaveEditingComponent(true);
      }
      const targetIdx = Math.max(0, componentStack.length - popCount);
      const restoreFrame = componentStack[targetIdx];
      setComponentStack((prev) => prev.slice(0, targetIdx));
      setSelectedNodeId(null);
      setNodeRuntime({});
      setNodeOutputs(restoreFrame.parentNodeOutputs);
      setCappedNodeOutputs(restoreFrame.parentCappedNodeOutputs);
      setDirty(false);
      historyPastRef.current = [];
      historyFutureRef.current = [];
      setHistoryCounts({ past: 0, future: 0 });

      const { rfNodes, rfEdges } = graphToReactFlow(
        restoreFrame.savedParentGraph,
        {},
        effectiveLocked,
        (id) => runHandlerRef.current(id),
        (id) => openMapperRef.current(id),
        (id) => openCodeRef.current(id),
        (id, cfg) => inlineUpdateConfigRef.current(id, cfg),
        (id) => deleteSelfRef.current(id)
      );
      setNodes(rfNodes);
      setEdges(rfEdges);
      setTimeout(() => {
        rfInstanceRef.current?.fitView({ padding: 0.18, duration: 240 });
      }, 45);
    },
    [
      componentStack,
      dirty,
      effectiveLocked,
      handleSaveEditingComponent,
      setEdges,
      setNodes,
    ]
  );

  const handleGroupCreated = useCallback(
    (result: GroupComponentResult) => {
      pushUndoSnapshot();
      const selectedIdSet = new Set(selectedGroupableNodes.map((n) => n.id));
      const newCompNodeId = `comp_${Date.now().toString(36).slice(-4)}`;
      const defaultParams: Record<string, unknown> = {};
      for (const p of result.componentDef.paramsSchema) {
        if (p.defaultValue !== '') defaultParams[p.name] = p.defaultValue;
      }

      const compCanvasNode: Node<CanvasNodeData> = {
        id: newCompNodeId,
        type: 'workflowNode',
        position: result.centerPos,
        draggable: !effectiveLocked,
        data: {
          label: result.componentDef.name,
          nodeType: 'custom_node',
          config: {
            customNodeId: result.componentDef.id,
            customNodeName: result.componentDef.name,
            kind: 'composite',
            params: defaultParams,
          },
          isLocked: effectiveLocked,
          onRunToNode: (nid) => runHandlerRef.current(nid),
          onOpenMapper: (nid) => openMapperRef.current(nid),
          onOpenCodeEditor: (nid) => openCodeRef.current(nid),
          onOpenComponentSubgraph: (cid) => openComponentRef.current(cid),
          onInlineUpdateConfig: (nid, cfg) => inlineUpdateConfigRef.current(nid, cfg),
          onDeleteSelf: (nid) => deleteSelfRef.current(nid),
        },
      };

      setCustomNodes((prev) => [result.componentDef, ...prev.filter((c) => c.id !== result.componentDef.id)]);
      setNodes((prev) => [
        ...prev.filter((n) => !selectedIdSet.has(n.id)).map((n) => ({ ...n, selected: false })),
        compCanvasNode,
      ]);
      setEdges((prev) => {
        const kept = prev.filter((e) => !selectedIdSet.has(e.source) && !selectedIdSet.has(e.target));
        const remappedIn: Edge[] = result.externalIncomingRemap.map(({ edge, targetPortId }, i) => ({
          ...edge,
          id: `e_gin_${Date.now().toString(36)}_${i}`,
          target: newCompNodeId,
          targetHandle: targetPortId,
        }));
        const remappedOut: Edge[] = result.externalOutgoingRemap.map(({ edge, sourcePortId }, i) => ({
          ...edge,
          id: `e_gout_${Date.now().toString(36)}_${i}`,
          source: newCompNodeId,
          sourceHandle: sourcePortId,
          label: sourcePortId,
        }));
        return [...kept, ...remappedIn, ...remappedOut];
      });

      setSelectedNodeId(newCompNodeId);
      setShowGroupModal(false);
      setDirty(true);
      showToast(
        `Grouped ${selectedGroupableNodes.length} nodes into "${result.componentDef.name}" — double-click to edit inside!`
      );
    },
    [effectiveLocked, pushUndoSnapshot, selectedGroupableNodes, setEdges, setNodes, showToast]
  );

  const { remoteChange, setRemoteChange } = liveSync;

  /**
   * Saves the canvas with an optimistic-concurrency guard (`expectedRevision`).
   * Returns null when nothing was saved — including a 409 conflict, in which case the
   * remote-change banner is raised and local edits stay dirty.
   */
  const handleSaveWorkflow = useCallback(
    async (silent = false, opts?: { force?: boolean }): Promise<WorkflowListItem | null> => {
      if (editingComponent) {
        await handleSaveEditingComponent(silent);
        return null;
      }
      if (!activeWorkflowId) return null;
      if (remoteChange?.kind === 'deleted') {
        showToast('This workflow was deleted — nothing to save', 'warning');
        return null;
      }
      setSaving(true);
      try {
        const graph = reactFlowToGraph(nodes, edges);
        const updated = await api.saveWorkflow(activeWorkflowId, {
          name: workflowName.trim() || 'Untitled Workflow',
          defaultEnv: activeEnv,
          isLocked,
          graph,
          expectedRevision: knownRevisionRef.current ?? undefined,
          force: opts?.force,
        });
        if (updated.id === activeWorkflowIdRef.current) knownRevisionRef.current = updated.revision;
        setWorkflows((prev) => prev.map((w) => (w.id === updated.id ? updated : w)));
        setDirty(false);
        setRemoteChange(null);
        if (!silent) showToast('Workflow saved');
        return updated;
      } catch (err) {
        if (err instanceof WorkflowConflictError) {
          const conflictRevision = err.current.revision;
          // Keep the actor already reported by live sync (e.g. AI Agent); default to human.
          setRemoteChange((prev) =>
            prev?.kind === 'updated'
              ? { ...prev, revision: conflictRevision }
              : { kind: 'updated', revision: conflictRevision, actorType: 'human' }
          );
          showToast('Not saved — workflow changed elsewhere', 'warning');
          return null;
        }
        throw err;
      } finally {
        setSaving(false);
      }
    },
    [
      activeEnv,
      activeWorkflowId,
      edges,
      editingComponent,
      handleSaveEditingComponent,
      isLocked,
      nodes,
      remoteChange,
      setRemoteChange,
      showToast,
      workflowName,
    ]
  );

  // Remote-change banner actions
  const [remoteDiffDraft, setRemoteDiffDraft] = useState<WorkflowChangeDraft | null>(null);

  const handleLoadLatestRemote = useCallback(async () => {
    const id = activeWorkflowIdRef.current;
    if (!id) return;
    try {
      const wf = await api.getWorkflow(id);
      if (activeWorkflowIdRef.current !== id) return;
      setWorkflows((prev) => prev.map((w) => (w.id === wf.id ? toWorkflowListItem(wf) : w)));
      loadWorkflowIntoCanvas(wf);
      setRemoteChange(null);
      showToast('Loaded latest version from server', 'info');
    } catch (err) {
      showToast(`Failed to load latest: ${(err as Error).message}`, 'error');
    }
  }, [loadWorkflowIntoCanvas, setRemoteChange, showToast]);

  const handleViewRemoteDiff = useCallback(async () => {
    const id = activeWorkflowIdRef.current;
    if (!id) return;
    try {
      const server = await api.getWorkflow(id);
      if (activeWorkflowIdRef.current !== id) return;
      const local: WorkflowDraftSnapshot = {
        name: workflowName.trim() || 'Untitled Workflow',
        description: server.description,
        defaultEnv: activeEnv,
        graph: reactFlowToGraph(nodesRef.current, edgesRef.current),
      };
      const remote: WorkflowDraftSnapshot = {
        name: server.name,
        description: server.description,
        defaultEnv: server.defaultEnv,
        graph: server.graph,
      };
      const now = new Date().toISOString();
      setRemoteDiffDraft({
        id: 'local-remote-diff',
        workflowId: id,
        status: 'pending_review',
        draftRevision: server.revision,
        baseVersionNumber: knownRevisionRef.current ?? 0,
        aiSummary: '',
        createdBy: 'live-sync',
        baseSnapshot: local,
        draftSnapshot: remote,
        currentFingerprint: '',
        approvedFingerprint: null,
        approvedRevision: null,
        approvedBy: null,
        approvedAt: null,
        approvedWorkflowVersionId: null,
        isApprovalValid: false,
        invalidationReasons: [],
        lastDecisionNote: '',
        lastDecidedBy: null,
        lastDecidedAt: null,
        createdAt: now,
        updatedAt: now,
        diff: computeWorkflowChangeDiff(local, remote),
        decisions: [],
      });
    } catch (err) {
      showToast(`Failed to load server version: ${(err as Error).message}`, 'error');
    }
  }, [activeEnv, showToast, workflowName]);

  const attachToExecution = useCallback((summary: ExecutionSummary) => {
    unsubscribeRef.current?.();
    watchingExecutionIdRef.current = summary.id;
    seenRunningIdsRef.current.add(summary.id);
    setCurrentExecution(summary);
    setIsRunning(summary.status === 'running' || summary.status === 'paused');
    setNodeRuntime({});
    setLiveItems([]);
    resetDrawerItemsPaging();
    setTraceEvents([]);
    setActiveNodeId(null);
    setActiveHud({
      nodeLabel: 'Initializing pipeline...',
      status: 'running',
      triggerType: summary.triggerType,
    });

    const pushTrace = (entry: Omit<LiveTraceEvent, 'id' | 'time'>) => {
      const nowTime = new Date().toLocaleTimeString('th-TH', { hour12: false });
      setTraceEvents((prev) => [
        { ...entry, id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, time: nowTime },
        ...prev.slice(0, 499),
      ]);
    };

    // Issue #8 Stage 3: events replayed from the server's buffer (connect/reconnect mid-run)
    // carry slim items; load their full items from the items endpoint and merge them by id.
    const itemBackfill = createItemLogBackfiller({
      fetchPage: (offset, limit) => api.listExecutionItems(summary.id, { offset, limit }),
      onItems: (items) => {
        if (watchingExecutionIdRef.current !== summary.id) return;
        setLiveItems((prev) => {
          const next = mergeItemLogsById(prev, items);
          setCurrentExecution((execPrev) =>
            execPrev && execPrev.id === summary.id
              ? { ...execPrev, totalItems: Math.max(execPrev.totalItems, next.length) }
              : execPrev
          );
          return next;
        });
      },
    });

    const unsubscribeStream = api.subscribeExecutionStream(
      summary.id,
      (ev) => {
        if (ev.type === 'execution:started') {
          setCurrentExecution(ev.execution);
        } else if (ev.type === 'node:started') {
          setActiveNodeId(ev.nodeId);
          setActiveHud({
            nodeLabel: ev.nodeLabel,
            status: 'running',
            triggerType: summary.triggerType,
          });
          setNodeRuntime((prev) => ({
            ...prev,
            [ev.nodeId]: { status: 'running', progressText: 'Running...' },
          }));
          pushTrace({
            nodeId: ev.nodeId,
            nodeLabel: ev.nodeLabel,
            nodeType: ev.nodeType,
            status: 'running',
          });
        } else if (ev.type === 'node:completed') {
          setNodeRuntime((prev) => ({
            ...prev,
            [ev.nodeId]: {
              status: ev.status,
              itemCount: ev.itemCount,
              dataPreview: ev.dataPreview,
              durationMs: ev.durationMs,
              error: ev.error,
            },
          }));
          if (ev.output !== undefined) {
            setNodeOutputs((prev) => ({ ...prev, [ev.nodeId]: ev.output }));
            const isCapped = Boolean(ev.outputCapped || isExternalizedLoopOutput(ev.output));
            setCappedNodeOutputs((prev) => {
              if (isCapped) {
                return {
                  ...prev,
                  [ev.nodeId]: {
                    executionId: summary.id,
                    outputFullBytes: ev.outputFullBytes,
                  },
                };
              }
              if (!(ev.nodeId in prev)) return prev;
              const next = { ...prev };
              delete next[ev.nodeId];
              return next;
            });
          }
          const matchedNode = nodesRef.current.find((n) => n.id === ev.nodeId);
          pushTrace({
            nodeId: ev.nodeId,
            nodeLabel: matchedNode?.data.label ?? ev.nodeId,
            status: ev.status,
            dataPreview: ev.dataPreview ?? `${ev.itemCount} item(s)`,
            durationMs: ev.durationMs,
            error: ev.error,
          });
        } else if (ev.type === 'loop:node_step') {
          const rowText = ev.iterationPath || `Row ${ev.itemIndex + 1}/${ev.total}`;
          if (ev.phase === 'started') {
            setActiveNodeId(ev.nodeId);
            setActiveHud({
              nodeLabel: ev.nodeLabel,
              rowText,
              dataPreview: ev.dataPreview,
              status: 'running',
              triggerType: summary.triggerType,
            });
            setNodeRuntime((prev) => ({
              ...prev,
              [ev.nodeId]: {
                status: 'running',
                progressText: rowText,
                dataPreview: ev.dataPreview,
              },
            }));
          } else {
            const st = ev.status ?? 'success';
            setNodeRuntime((prev) => ({
              ...prev,
              [ev.nodeId]: {
                status: st,
                progressText: rowText,
                dataPreview: ev.dataPreview,
                durationMs: ev.durationMs,
                error: ev.error,
              },
            }));
            pushTrace({
              nodeId: ev.nodeId,
              nodeLabel: ev.nodeLabel,
              nodeType: ev.nodeType,
              rowText,
              status: st,
              dataPreview: ev.dataPreview,
              durationMs: ev.durationMs,
              error: ev.error,
            });
          }
        } else if (ev.type === 'loop:progress') {
          setNodeRuntime((prev) => ({
            ...prev,
            [ev.loopNodeId]: {
              status: 'running',
              progressText: `${ev.completed}/${ev.total} (${ev.successCount} OK, ${ev.failedCount} Fail)`,
            },
          }));
          setCurrentExecution((prev) =>
            prev
              ? {
                  ...prev,
                  totalItems: Math.max(prev.totalItems, ev.total, ev.successCount + ev.failedCount),
                  successCount: ev.successCount,
                  failedCount: ev.failedCount,
                }
              : prev
          );
        } else if (ev.type === 'item:logged') {
          const loggedItem = ev.item;
          if (isSlimExecutionItemLog(loggedItem)) {
            itemBackfill.noteSlim(loggedItem.id);
            return;
          }
          itemBackfill.noteFull(loggedItem.id);
          setLiveItems((prev) => {
            if (prev.some((i) => i.id === loggedItem.id)) return prev;
            const next = [...prev, loggedItem];
            setCurrentExecution((execPrev) =>
              execPrev
                ? {
                    ...execPrev,
                    totalItems: Math.max(execPrev.totalItems, next.length),
                  }
                : execPrev
            );
            return next;
          });
        } else if (ev.type === 'execution:paused') {
          setCurrentExecution(ev.execution);
          setActiveNodeId(null);
          setActiveHud({
            nodeLabel: 'Paused on Error',
            dataPreview: ev.reason,
            status: 'failed',
            triggerType: ev.execution.triggerType ?? summary.triggerType,
          });
        } else if (ev.type === 'execution:resumed') {
          setCurrentExecution(ev.execution);
          setActiveHud({
            nodeLabel: 'Resumed Execution',
            dataPreview: ev.retryFailed ? 'Retrying failed rows…' : 'Continuing remaining rows…',
            status: 'running',
            triggerType: ev.execution.triggerType ?? summary.triggerType,
          });
        } else if (ev.type === 'execution:finished') {
          void itemBackfill.flush();
          setCurrentExecution(ev.execution);
          setIsRunning(false);
          setActiveNodeId(null);
          setActiveHud({
            nodeLabel: `Finished (${ev.execution.status.toUpperCase()})`,
            dataPreview: `${ev.execution.successCount} OK · ${ev.execution.failedCount} Failed`,
            status: ev.execution.status === 'failed' ? 'failed' : 'success',
            triggerType: ev.execution.triggerType ?? summary.triggerType,
          });
        }
      },
      () => {
        void itemBackfill.flush();
        setIsRunning(false);
        setActiveNodeId(null);
      },
      (connState) => {
        if (connState === 'reconnecting') {
          setActiveHud((prev) => ({
            nodeLabel: prev?.nodeLabel ?? 'Running…',
            rowText: prev?.rowText,
            dataPreview: 'เชื่อมต่อ stream ใหม่… (งานยังรันอยู่ที่ server)',
            status: 'running',
            triggerType: prev?.triggerType ?? summary.triggerType,
          }));
        } else if (connState === 'disconnected') {
          setActiveHud((prev) => ({
            nodeLabel: 'ขาดการเชื่อมต่อ stream (งานอาจยังรันอยู่ที่ server)',
            rowText: prev?.rowText,
            dataPreview: 'กำลังลองเชื่อมต่อใหม่… หลีกเลี่ยงการกดรันซ้ำ',
            status: 'failed',
            triggerType: prev?.triggerType ?? summary.triggerType,
          }));
        }
      }
    );
    unsubscribeRef.current = () => {
      itemBackfill.dispose();
      unsubscribeStream();
    };
  }, []);

  const executeWorkflowNow = useCallback(
    async (opts: {
      workflowId: string;
      env: EnvType;
      mode: ExecutionMode;
      targetNodeId?: string;
      parentExecutionId?: string;
      confirmProd?: boolean;
      graphOverride?: WorkflowGraph;
    }) => {
      unsubscribeRef.current?.();
      localRunPendingRef.current = true;
      setIsRunning(true);
      setNodeRuntime({});
      setLiveItems([]);
      resetDrawerItemsPaging();
      setTraceEvents([]);
      setActiveNodeId(null);
      setActiveHud({ nodeLabel: 'Initializing pipeline...', status: 'running' });

      try {
        const summary = await api.startExecution(opts);
        attachToExecution(summary);
      } catch (err) {
        setIsRunning(false);
        setActiveNodeId(null);
        setActiveHud(null);
        showToast(err instanceof Error ? err.message : 'Execution failed to start');
      } finally {
        localRunPendingRef.current = false;
      }
    },
    [attachToExecution, showToast]
  );

  const handleToggleAutoFollow = useCallback((val: boolean) => {
    setAutoFollowActive(val);
    try {
      localStorage.setItem('api_ops_auto_follow_tasks', val ? 'true' : 'false');
    } catch {
      // ignore storage errors
    }
  }, []);

  const handleWatchTask = useCallback(
    async (task: ActiveExecutionSnapshot) => {
      const ex = task.execution;
      let wf = workflowsRef.current.find((w) => w.id === ex.workflowId);
      if (!wf) {
        try {
          const fresh = await api.listWorkflows();
          setWorkflows(fresh);
          wf = fresh.find((w) => w.id === ex.workflowId);
        } catch {
          // ignore
        }
      }

      setPageTab('canvas');
      if (wf && wf.id !== activeWorkflowIdRef.current) {
        await openWorkflowById(wf.id, { skipHydration: true });
      }
      setActiveEnv(ex.env);
      setDismissedBannerIds((prev) => prev.filter((id) => id !== ex.id));

      if (ex.status === 'running' || ex.status === 'paused') {
        attachToExecution(ex);
        showToast(`Watching "${ex.workflowName}" live (${ex.env})`);
        return;
      }

      // Recently finished task: inspect full persisted detail on canvas + drawer
      try {
        unsubscribeRef.current?.();
        unsubscribeRef.current = null;
        // Capped node outputs for the canvas (full output fetched lazily on demand); item logs are paged separately.
        const detail = await api.getExecutionDetail(ex.id, { items: 'none', outputs: 'capped' });
        watchingExecutionIdRef.current = detail.id;
        setCurrentExecution(detail);
        setLiveItems([]);
        void loadDrawerItemsPage(detail.id, 'all', 0);
        setTraceEvents([]);
        setIsRunning(false);
        setActiveNodeId(null);
        const runtimeMap: Record<string, NodeRuntimeBadge> = {};
        const outputsMap: Record<string, unknown> = {};
        const cappedMap: Record<string, { executionId: string; outputFullBytes?: number }> = {};
        for (const nr of detail.nodeRuns) {
          runtimeMap[nr.nodeId] = {
            status: nr.status === 'failed' ? 'failed' : nr.status === 'running' ? 'running' : 'success',
            itemCount: nr.itemCount,
            error: nr.error,
          };
          if (nr.output !== undefined && nr.output !== null) {
            outputsMap[nr.nodeId] = nr.output;
            if (nr.outputCapped || isExternalizedLoopOutput(nr.output)) {
              cappedMap[nr.nodeId] = {
                executionId: detail.id,
                outputFullBytes: nr.outputFullBytes,
              };
            }
          }
        }
        setNodeRuntime(runtimeMap);
        if (Object.keys(outputsMap).length > 0) {
          setNodeOutputs((prev) => ({ ...prev, ...outputsMap }));
          setCappedNodeOutputs((prev) => {
            const next = { ...prev };
            for (const nid of Object.keys(outputsMap)) {
              if (nid in cappedMap) {
                next[nid] = cappedMap[nid];
              } else {
                delete next[nid];
              }
            }
            return next;
          });
        }
        setActiveHud({
          nodeLabel: `Finished (${detail.status.toUpperCase()})`,
          dataPreview: `${detail.successCount} OK · ${detail.failedCount} Failed`,
          status: detail.status === 'failed' ? 'failed' : 'success',
          triggerType: detail.triggerType,
        });
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to load execution detail');
      }
    },
    [attachToExecution, loadDrawerItemsPage, openWorkflowById, showToast]
  );

  const handleStopTaskById = useCallback(
    async (executionId: string) => {
      try {
        await api.stopExecution(executionId);
        showToast('Stop signal sent');
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to stop task');
      }
    },
    [showToast]
  );

  // Global Active Tasks live stream (MCP, Cron, Webhook, and other sessions)
  useEffect(() => {
    if (!authLoaded || (authEnabled && !currentUser)) {
      setActiveTasks([]);
      setRecentTasks([]);
      setTasksStreamConnected(false);
      return;
    }

    const unsub = api.subscribeActiveTasks(
      (ev) => {
        if (ev.type === 'active:snapshot') {
          setActiveTasks(ev.active);
          setRecentTasks(ev.recent);
          for (const t of ev.active) {
            seenRunningIdsRef.current.add(t.execution.id);
          }
          return;
        }

        if (ev.type === 'active:removed') {
          setActiveTasks((prev) => prev.filter((t) => t.execution.id !== ev.executionId));
          setRecentTasks((prev) => prev.filter((t) => t.execution.id !== ev.executionId));
          return;
        }

        if (ev.type === 'active:upsert') {
          const task = ev.task;
          const ex = task.execution;
          if (ex.status === 'running' || ex.status === 'paused') {
            setActiveTasks((prev) => {
              const filtered = prev.filter((t) => t.execution.id !== ex.id);
              return [task, ...filtered].sort((a, b) =>
                b.execution.startedAt.localeCompare(a.execution.startedAt)
              );
            });
            setRecentTasks((prev) => prev.filter((t) => t.execution.id !== ex.id));

            // If MCP created a new workflow and ran it, refresh workspace workflows silently
            if (!workflowsRef.current.some((w) => w.id === ex.workflowId)) {
              void refreshCustomAndWorkflows().catch(() => {});
            }

            if (!seenRunningIdsRef.current.has(ex.id)) {
              seenRunningIdsRef.current.add(ex.id);
              const isOwnManualClick =
                localRunPendingRef.current && (ex.triggerType ?? 'manual') === 'manual';
              if (
                !isOwnManualClick &&
                ex.mode !== 'dry_run' &&
                watchingExecutionIdRef.current !== ex.id &&
                autoFollowActiveRef.current &&
                !isRunningRef.current &&
                pageTabRef.current === 'canvas' &&
                activeWorkflowIdRef.current === ex.workflowId
              ) {
                setActiveEnv(ex.env);
                attachToExecution(ex);
                const src =
                  ex.triggerType === 'mcp'
                    ? 'MCP Agent'
                    : ex.triggerType === 'schedule'
                      ? 'Cron'
                      : ex.triggerType === 'webhook'
                        ? 'Webhook'
                        : 'External run';
                showToast(`${src} started "${ex.workflowName}" (${ex.env}) — watching live`);
              }
            }
          } else {
            setActiveTasks((prev) => prev.filter((t) => t.execution.id !== ex.id));
            setRecentTasks((prev) => {
              const filtered = prev.filter((t) => t.execution.id !== ex.id);
              return [task, ...filtered]
                .sort((a, b) =>
                  (b.execution.finishedAt ?? b.updatedAt).localeCompare(
                    a.execution.finishedAt ?? a.updatedAt
                  )
                )
                .slice(0, 20);
            });
          }
        }
      },
      setTasksStreamConnected
    );

    return () => unsub();
  }, [authEnabled, authLoaded, attachToExecution, currentUser, refreshCustomAndWorkflows, showToast]);

  const requestRun = useCallback(
    async (
      mode: ExecutionMode,
      opts?: { targetNodeId?: string; parentExecutionId?: string; overrideEnv?: EnvType; overrideWorkflowId?: string; overrideWorkflowName?: string }
    ) => {
      const wfId = opts?.overrideWorkflowId ?? activeWorkflowId;
      const wfName = opts?.overrideWorkflowName ?? workflowName;
      const envToUse = opts?.overrideEnv ?? activeEnv;
      if (!wfId) return;

      const graph = !opts?.overrideWorkflowId ? reactFlowToGraph(nodes, edges) : undefined;

      // Save pending changes automatically before full/test runs on current workflow
      if (!opts?.overrideWorkflowId && dirty) {
        const saved = await handleSaveWorkflow(true);
        // Save conflict (or deleted workflow): never run a graph the server doesn't have.
        if (!saved && !editingComponent) return;
      }
      if (!opts?.overrideWorkflowId && watchAiDraftId) {
        showToast('Stop watching AI changes before running the workflow', 'warning');
        return;
      }
      // Banner up (raised while busy/clean, so no save happened): the local graph is stale.
      if (!opts?.overrideWorkflowId && remoteChange?.kind === 'updated') {
        showToast('Workflow changed elsewhere — use Load latest or Overwrite before running', 'warning');
        return;
      }
      if (!opts?.overrideWorkflowId && remoteChange?.kind === 'deleted') {
        showToast('This workflow was deleted — cannot run it', 'warning');
        return;
      }

      if (envToUse === 'PROD' && graph) {
        const risk = await api.inspectRisk({
          graph,
          mode,
          targetNodeId: opts?.targetNodeId,
        });
        if (risk.hasMutatingRequests) {
          setPendingProdRun({
            mode,
            targetNodeId: opts?.targetNodeId,
            parentExecutionId: opts?.parentExecutionId,
            workflowId: wfId,
            workflowName: wfName,
            estimatedRows: risk.estimatedRows,
            mutatingActions: risk.mutatingActions,
          });
          return;
        }
      }

      await executeWorkflowNow({
        workflowId: wfId,
        env: envToUse,
        mode,
        targetNodeId: opts?.targetNodeId,
        parentExecutionId: opts?.parentExecutionId,
        confirmProd: envToUse !== 'PROD',
        graphOverride: graph,
      });
    },
    [
      activeEnv,
      activeWorkflowId,
      dirty,
      edges,
      editingComponent,
      executeWorkflowNow,
      handleSaveWorkflow,
      nodes,
      remoteChange,
      showToast,
      watchAiDraftId,
      workflowName,
    ]
  );

  runHandlerRef.current = (nodeId: string) => {
    void requestRun('run_to_node', { targetNodeId: nodeId });
  };
  openMapperRef.current = (nodeId: string) => {
    setSelectedNodeId(nodeId);
    setMapperModalNodeId(nodeId);
  };
  openSqlRef.current = (nodeId: string) => {
    setSelectedNodeId(nodeId);
    setSqlModalNodeId(nodeId);
  };
  openCodeRef.current = (nodeId: string) => {
    setSelectedNodeId(nodeId);
    setCodeModalNodeId(nodeId);
  };

  const handleRunDryPreview = useCallback(async () => {
    if (!activeWorkflowId) return;
    dryRunUnsubRef.current?.();
    dryRunUnsubRef.current = null;
    const seq = ++dryRunSeqRef.current;
    setDryRunItems([]);
    setDryRunLoading(true);
    setShowDryRunModal(true);
    try {
      const graph = reactFlowToGraph(nodesRef.current, edgesRef.current);
      const summary = await api.startExecution({
        workflowId: activeWorkflowId,
        env: activeEnv,
        mode: 'dry_run',
        confirmProd: false,
        graphOverride: graph,
      });
      if (dryRunSeqRef.current !== seq) return;
      seenRunningIdsRef.current.add(summary.id);
      // Items emitted before the stream connects are replayed slim (Issue #8 Stage 3): load them
      // in full from the items endpoint before the panel stops loading.
      const itemBackfill = createItemLogBackfiller({
        fetchPage: (offset, limit) => api.listExecutionItems(summary.id, { offset, limit }),
        onItems: (items) => {
          if (dryRunSeqRef.current !== seq) return;
          setDryRunItems((prev) => mergeItemLogsById(prev, items));
        },
      });
      const finishLoading = () => {
        void itemBackfill.flush().finally(() => {
          if (dryRunSeqRef.current === seq) setDryRunLoading(false);
        });
      };
      // Subscribe to stream and collect simulated items cleanly
      const unsub = api.subscribeExecutionStream(
        summary.id,
        (ev) => {
          if (dryRunSeqRef.current !== seq) return;
          if (ev.type === 'item:logged') {
            const loggedItem = ev.item;
            if (isSlimExecutionItemLog(loggedItem)) {
              itemBackfill.noteSlim(loggedItem.id);
              return;
            }
            itemBackfill.noteFull(loggedItem.id);
            setDryRunItems((prev) =>
              prev.some((item) => item.id === loggedItem.id) ? prev : [...prev, loggedItem]
            );
          } else if (ev.type === 'execution:finished') {
            finishLoading();
          }
        },
        () => {
          if (dryRunSeqRef.current !== seq) return;
          finishLoading();
          if (dryRunUnsubRef.current === stopDryRunStream) {
            dryRunUnsubRef.current = null;
          }
        }
      );
      const stopDryRunStream = () => {
        itemBackfill.dispose();
        unsub();
      };
      dryRunUnsubRef.current = stopDryRunStream;
    } catch (err) {
      if (dryRunSeqRef.current !== seq) return;
      setDryRunLoading(false);
      showToast(err instanceof Error ? err.message : 'Dry-run failed');
    }
  }, [activeEnv, activeWorkflowId, showToast]);

  const handleStop = async () => {
    if (!currentExecution) return;
    await api.stopExecution(currentExecution.id);
    showToast('Stop signal sent');
  };

  const handleResumePaused = async (executionId: string) => {
    try {
      await api.resumeExecution(executionId, true);
      showToast('Resumed execution (retrying patched rows)');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to resume execution');
    }
  };

  const handleConnect = useCallback(
    (connection: RFConnection) => {
      if (effectiveLocked) return;
      connectSucceededRef.current = true;
      pushUndoSnapshot();
      const srcNode = nodesRef.current.find((n) => n.id === connection.source);
      const targetNode = nodesRef.current.find((n) => n.id === connection.target);
      const label = resolveEdgePortLabel(connection.sourceHandle, srcNode, customNodeById);
      const stroke = resolveEdgeSemanticColor(
        { sourceHandle: connection.sourceHandle },
        srcNode,
        customNodeById
      );

      let finalTargetHandle = connection.targetHandle ?? null;

      // Auto-create named input ports when wiring onto Field Mapper's `+ CSV` handle or adding a 2nd CSV input
      if (targetNode?.data.nodeType === 'field_mapper') {
        const fmCfg = (targetNode.data.config ?? {}) as Partial<FieldMapperConfig>;
        const existingPorts: FieldMapperInputPort[] = Array.isArray(fmCfg.inputPorts)
          ? [...fmCfg.inputPorts]
          : [];
        const existingIncoming = edgesRef.current.filter((e) => e.target === targetNode.id);

        const wantsAutoPort =
          finalTargetHandle === '__add_port__' ||
          (existingPorts.length === 0 && existingIncoming.length > 0) ||
          (existingPorts.length > 0 && !finalTargetHandle);

        if (wantsAutoPort) {
          let nextPorts = [...existingPorts];
          let nextPrimaryPortId = fmCfg.primaryPortId;
          const edgeUpdates = new Map<string, string>();

          // Migrate existing legacy unnamed incoming edges into named ports first
          if (nextPorts.length === 0 && existingIncoming.length > 0) {
            for (const oldEdge of existingIncoming) {
              const oldSrc = nodesRef.current.find((n) => n.id === oldEdge.source);
              const migratedPort = deriveMapperPortFromSource(oldSrc, nextPorts);
              nextPorts.push(migratedPort);
              if (!nextPrimaryPortId) nextPrimaryPortId = migratedPort.id;
              edgeUpdates.set(oldEdge.id, migratedPort.id);
            }
          }

          if (existingPorts.length > 0 && !finalTargetHandle) {
            // If user dropped on node body without specific handle, pick first unwired port if available
            const wiredHandles = new Set(existingIncoming.map((e) => e.targetHandle).filter(Boolean));
            const openPort = nextPorts.find((p) => !wiredHandles.has(p.id));
            if (openPort) {
              finalTargetHandle = openPort.id;
            }
          }

          if (!finalTargetHandle || finalTargetHandle === '__add_port__') {
            const newPort = deriveMapperPortFromSource(srcNode, nextPorts);
            nextPorts = [...nextPorts, newPort];
            if (!nextPrimaryPortId) nextPrimaryPortId = newPort.id;
            finalTargetHandle = newPort.id;
          }

          setNodes((prev) =>
            prev.map((n) =>
              n.id === targetNode.id
                ? {
                    ...n,
                    data: {
                      ...n.data,
                      config: {
                        ...fmCfg,
                        inputPorts: nextPorts,
                        primaryPortId: nextPrimaryPortId,
                      },
                    },
                  }
                : n
            )
          );

          setEdges((eds) => {
            const migrated =
              edgeUpdates.size > 0
                ? eds.map((e) =>
                    edgeUpdates.has(e.id) ? { ...e, targetHandle: edgeUpdates.get(e.id) } : e
                  )
                : eds;
            return addEdge(
              {
                ...connection,
                targetHandle: finalTargetHandle,
                label,
                markerEnd: { type: MarkerType.ArrowClosed, color: stroke },
                style: { stroke, strokeWidth: 2 },
              },
              migrated
            );
          });
          setDirty(true);
          return;
        }
      }

      // Auto-create named SQL table alias ports when wiring CSVs onto SQL Query node
      if (targetNode?.data.nodeType === 'sql_query') {
        const sqlCfg = (targetNode.data.config ?? {}) as Partial<SqlQueryConfig>;
        const existingPorts: SqlQueryInputPort[] = Array.isArray(sqlCfg.inputPorts)
          ? [...sqlCfg.inputPorts]
          : [];
        const existingIncoming = edgesRef.current.filter((e) => e.target === targetNode.id);

        const wantsAutoPort =
          finalTargetHandle === '__add_port__' ||
          existingPorts.length === 0 ||
          (existingPorts.length > 0 && !finalTargetHandle);

        if (wantsAutoPort) {
          let nextPorts = [...existingPorts];
          let nextPrimaryPortId = sqlCfg.primaryPortId;
          const edgeUpdates = new Map<string, string>();

          if (nextPorts.length === 0 && existingIncoming.length > 0) {
            for (const oldEdge of existingIncoming) {
              const oldSrc = nodesRef.current.find((n) => n.id === oldEdge.source);
              const migratedPort = deriveSqlPortFromSource(oldSrc, nextPorts);
              nextPorts.push(migratedPort);
              if (!nextPrimaryPortId) nextPrimaryPortId = migratedPort.id;
              edgeUpdates.set(oldEdge.id, migratedPort.id);
            }
          }

          if (existingPorts.length > 0 && !finalTargetHandle) {
            const wiredHandles = new Set(existingIncoming.map((e) => e.targetHandle).filter(Boolean));
            const openPort = nextPorts.find((p) => !wiredHandles.has(p.id));
            if (openPort) {
              finalTargetHandle = openPort.id;
            }
          }

          if (!finalTargetHandle || finalTargetHandle === '__add_port__') {
            const newPort = deriveSqlPortFromSource(srcNode, nextPorts);
            nextPorts = [...nextPorts, newPort];
            if (!nextPrimaryPortId) nextPrimaryPortId = newPort.id;
            finalTargetHandle = newPort.id;
          }

          setNodes((prev) =>
            prev.map((n) =>
              n.id === targetNode.id
                ? {
                    ...n,
                    data: {
                      ...n.data,
                      config: {
                        ...sqlCfg,
                        inputPorts: nextPorts,
                        primaryPortId: nextPrimaryPortId,
                      },
                    },
                  }
                : n
            )
          );

          setEdges((eds) => {
            const migrated =
              edgeUpdates.size > 0
                ? eds.map((e) =>
                    edgeUpdates.has(e.id) ? { ...e, targetHandle: edgeUpdates.get(e.id) } : e
                  )
                : eds;
            return addEdge(
              {
                ...connection,
                targetHandle: finalTargetHandle,
                label,
                markerEnd: { type: MarkerType.ArrowClosed, color: stroke },
                style: { stroke, strokeWidth: 2 },
              },
              migrated
            );
          });
          setDirty(true);
          return;
        }
      }

      setEdges((eds) =>
        addEdge(
          {
            ...connection,
            targetHandle: finalTargetHandle,
            label,
            markerEnd: { type: MarkerType.ArrowClosed, color: stroke },
            style: { stroke, strokeWidth: 2 },
          },
          eds
        )
      );
      setDirty(true);
    },
    [customNodeById, effectiveLocked, pushUndoSnapshot, setEdges, setNodes]
  );

  const handleAddNode = useCallback(
    (
      type: NodeType,
      customPosition?: { x: number; y: number },
      opts?: {
        skipUndo?: boolean;
        configOverride?: Record<string, unknown>;
        labelOverride?: string;
      }
    ): Node<CanvasNodeData> | null => {
      if (effectiveLocked) return null;
      if (!opts?.skipUndo) pushUndoSnapshot();
      const curNodes = nodesRef.current;
      const id = `${type.split('_')[0]}_${Date.now().toString(36).slice(-4)}${Math.random().toString(36).slice(2, 4)}`;
      const nextNum =
        type === 'sticky_note'
          ? undefined
          : getNextNodeNumber(curNodes.map((n) => ({ nodeNumber: n.data.nodeNumber })));
      const mergedConfig = {
        ...createDefaultNodeConfig(type),
        ...(opts?.configOverride ?? {}),
      };
      const isSection =
        type === 'sticky_note' &&
        (mergedConfig as Partial<StickyNoteConfig>).variant === 'section';
      const existingLabels = curNodes.map((n) => n.data.label);
      const uniqueLabel = opts?.labelOverride
        ? makeUniqueNodeLabel(opts.labelOverride, existingLabels, 'plain')
        : makeUniqueNodeLabel(
            type === 'sticky_note' ? 'Note' : NODE_META[type].title,
            existingLabels,
            'numbered'
          );
      const newNode: Node<CanvasNodeData> = {
        id,
        type: type === 'sticky_note' ? 'stickyNote' : 'workflowNode',
        position: customPosition ?? {
          x: 160 + (curNodes.length % 5) * 140,
          y: 120 + Math.floor(curNodes.length / 5) * 160,
        },
        draggable: !effectiveLocked,
        ...(isSection ? { zIndex: -10, className: '!z-[-10] !pointer-events-none' } : {}),
        data: {
          label: uniqueLabel,
          nodeNumber: nextNum,
          nodeType: type,
          config: mergedConfig,
          isLocked: effectiveLocked,
          onRunToNode: (nid) => runHandlerRef.current(nid),
          onOpenMapper: (nid) => openMapperRef.current(nid),
          onOpenCodeEditor: (nid) => openCodeRef.current(nid),
          onInlineUpdateConfig: (nid, cfg) => inlineUpdateConfigRef.current(nid, cfg),
          onDeleteSelf: (nid) => deleteSelfRef.current(nid),
        },
      };
      setNodes((prev) => (isSection ? [newNode, ...prev] : [...prev, newNode]));
      setSelectedNodeId(id);
      setDirty(true);
      return newNode;
    },
    [effectiveLocked, pushUndoSnapshot, setNodes]
  );

  const buildHttpConfigFromWikiPage = useCallback(
    (page: WikiPageModel, shelf?: WikiShelf, existing?: Partial<HttpRequestConfig>) => {
      const allowedMethods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
      const method = (
        page.httpMethod && allowedMethods.includes(page.httpMethod) ? page.httpMethod : 'POST'
      ) as HttpRequestConfig['method'];
      const hasBody = method !== 'GET' && Boolean(page.requestSampleJson?.trim());
      const nonSecretHeaders = page.requiredHeaders
        .filter((h) => h.key && !h.sampleValue.includes('REDACTED'))
        .map((h) => ({ key: h.key, value: h.sampleValue, enabled: true }));
      const queryParams = page.queryParams
        .filter((q) => q.key)
        .map((q) => ({ key: q.key, value: q.sampleValue, enabled: true }));

      return {
        ...createDefaultNodeConfig('http_request'),
        ...(existing ?? {}),
        connectionId: shelf?.connectionId ?? existing?.connectionId ?? undefined,
        wikiPageId: page.id,
        method,
        path: page.path || existing?.path || '/',
        queryParams: queryParams.length > 0 ? queryParams : (existing?.queryParams ?? []),
        headers: nonSecretHeaders.length > 0 ? nonSecretHeaders : (existing?.headers ?? []),
        bodyMode: hasBody ? 'json' : method === 'GET' ? 'none' : (existing?.bodyMode ?? 'mapped'),
        rawBody: hasBody ? page.requestSampleJson : (existing?.rawBody ?? '{}'),
      };
    },
    []
  );

  const handleApplyWikiEndpointToNode = useCallback(
    (nodeId: string, page: WikiPageModel, shelf?: WikiShelf) => {
      if (effectiveLocked) return;
      pushUndoSnapshot();
      setNodes((prev) =>
        prev.map((n) => {
          if (n.id !== nodeId) return n;
          const nextCfg = buildHttpConfigFromWikiPage(
            page,
            shelf,
            n.data.config as Partial<HttpRequestConfig>
          );
          return {
            ...n,
            data: {
              ...n.data,
              label: page.title.slice(0, 60) || n.data.label,
              config: nextCfg,
            },
          };
        })
      );
      setDirty(true);
      showToast(`Applied Wiki spec "${page.title}" to HTTP node`);
    },
    [buildHttpConfigFromWikiPage, effectiveLocked, pushUndoSnapshot, setNodes, showToast]
  );

  const handleUseWikiEndpointInWorkflow = useCallback(
    (page: WikiPageModel, shelf?: WikiShelf) => {
      setPageTab('canvas');
      if (effectiveLocked) {
        showToast('Canvas is locked — unlock workflow to insert node from Wiki', 'warning');
        return;
      }
      if (!activeWorkflowId && !editingComponent) {
        showToast('Please select or create a workflow first', 'warning');
        return;
      }
      const cfg = buildHttpConfigFromWikiPage(page, shelf);
      handleAddNode('http_request', undefined, {
        labelOverride: page.title.slice(0, 60),
        configOverride: cfg,
      });
      showToast(`Created HTTP node from Wiki: "${page.title}"`);
    },
    [
      activeWorkflowId,
      buildHttpConfigFromWikiPage,
      editingComponent,
      effectiveLocked,
      handleAddNode,
      showToast,
    ]
  );

  const handleJumpToWorkflowNode = useCallback(
    async (workflowId: string, nodeId: string) => {
      const targetWf = workflows.find((w) => w.id === workflowId);
      if (!targetWf) {
        showToast('Workflow not found', 'error');
        return;
      }
      setPageTab('canvas');
      if (activeWorkflowId !== targetWf.id) {
        await openWorkflowById(targetWf.id);
        if (activeWorkflowIdRef.current !== targetWf.id) return;
      }
      setTimeout(() => {
        setSelectedNodeId(nodeId);
        setHighlightedNodeId(nodeId);
        const targetNode = nodesRef.current.find((n) => n.id === nodeId);
        if (targetNode && rfInstanceRef.current) {
          void rfInstanceRef.current.setCenter(
            targetNode.position.x + 130,
            targetNode.position.y + 60,
            { zoom: 1.05, duration: 320 }
          );
        }
      }, 120);
    },
    [activeWorkflowId, openWorkflowById, showToast, workflows]
  );

  const handleAddCustomNode = useCallback(
    (
      def: CustomNodeDefinition,
      customPosition?: { x: number; y: number },
      opts?: { skipUndo?: boolean }
    ): Node<CanvasNodeData> | null => {
      if (effectiveLocked || (!activeWorkflowId && !editingComponent)) return null;
      if (editingComponent && def.id === editingComponent.id) {
        showToast('Cannot nest a Component directly inside itself');
        return null;
      }
      if (!opts?.skipUndo) pushUndoSnapshot();
      const curNodes = nodesRef.current;
      const id = `${def.kind === 'composite' ? 'comp' : 'cnode'}_${Date.now().toString(36).slice(-4)}${Math.random().toString(36).slice(2, 4)}`;
      const nextNum = getNextNodeNumber(curNodes.map((n) => ({ nodeNumber: n.data.nodeNumber })));
      const defaultParams: Record<string, unknown> = {};
      for (const p of def.paramsSchema) {
        if (p.defaultValue !== '') defaultParams[p.name] = p.defaultValue;
      }
      const newNode: Node<CanvasNodeData> = {
        id,
        type: 'workflowNode',
        position: customPosition ?? {
          x: 180 + (curNodes.length % 5) * 140,
          y: 140 + Math.floor(curNodes.length / 5) * 160,
        },
        draggable: !effectiveLocked,
        data: {
          label: makeUniqueNodeLabel(
            def.name,
            curNodes.map((n) => n.data.label),
            'plain'
          ),
          nodeNumber: nextNum,
          nodeType: 'custom_node',
          customNodeDef: def,
          config: {
            customNodeId: def.id,
            customNodeName: def.name,
            kind: def.kind ?? 'code',
            params: defaultParams,
          },
          isLocked: effectiveLocked,
          onRunToNode: (nid) => runHandlerRef.current(nid),
          onOpenMapper: (nid) => openMapperRef.current(nid),
          onOpenCodeEditor: (nid) => openCodeRef.current(nid),
          onOpenComponentSubgraph: (cid) => openComponentRef.current(cid),
          onInlineUpdateConfig: (nid, cfg) => inlineUpdateConfigRef.current(nid, cfg),
          onDeleteSelf: (nid) => deleteSelfRef.current(nid),
        },
      };
      setNodes((prev) => [...prev, newNode]);
      setSelectedNodeId(id);
      setDirty(true);
      return newNode;
    },
    [activeWorkflowId, editingComponent, effectiveLocked, pushUndoSnapshot, setNodes, showToast]
  );

  const wireNewNodeFromQuickAdd = useCallback(
    (
      newNode: Node<CanvasNodeData>,
      customDef: CustomNodeDefinition | null,
      pendingWire: PendingWireContext | null | undefined,
      insertOnEdge: InsertOnEdgeContext | null | undefined
    ) => {
      const targetHandle = getDefaultTargetHandle(newNode.data.nodeType, customDef);
      const sourceHandle = getDefaultSourceHandle(
        newNode.data.nodeType,
        customDef,
        newNode.data.config
      );

      if (insertOnEdge) {
        const origEdge = edgesRef.current.find((e) => e.id === insertOnEdge.edgeId);
        if (!origEdge) return;
        setEdges((eds) => {
          const withoutOrig = eds.filter((e) => e.id !== origEdge.id);
          const next = [...withoutOrig];
          if (targetHandle !== null) {
            next.push({
              id: `e_${origEdge.source}_${newNode.id}_${Date.now().toString(36).slice(-3)}`,
              source: origEdge.source,
              sourceHandle: origEdge.sourceHandle ?? undefined,
              target: newNode.id,
              targetHandle: targetHandle ?? undefined,
              label: origEdge.label,
              markerEnd: { type: MarkerType.ArrowClosed, color: '#64748b' },
              style: { strokeWidth: 2 },
            });
          }
          if (sourceHandle !== null) {
            const outLabel = resolveEdgePortLabel(sourceHandle, newNode, customNodeById);
            next.push({
              id: `e_${newNode.id}_${origEdge.target}_${Date.now().toString(36).slice(-3)}`,
              source: newNode.id,
              sourceHandle: sourceHandle ?? undefined,
              target: origEdge.target,
              targetHandle: origEdge.targetHandle ?? undefined,
              label: outLabel,
              markerEnd: { type: MarkerType.ArrowClosed, color: '#64748b' },
              style: { strokeWidth: 2 },
            });
          }
          return next;
        });
        setDirty(true);
        return;
      }

      if (pendingWire) {
        if (pendingWire.handleType === 'source' && targetHandle !== null) {
          const srcNode = nodesRef.current.find((n) => n.id === pendingWire.nodeId);
          const label = resolveEdgePortLabel(pendingWire.handleId, srcNode, customNodeById);
          setEdges((eds) =>
            addEdge(
              {
                source: pendingWire.nodeId,
                sourceHandle: pendingWire.handleId ?? null,
                target: newNode.id,
                targetHandle: targetHandle ?? null,
                label,
                markerEnd: { type: MarkerType.ArrowClosed, color: '#64748b' },
                style: { strokeWidth: 2 },
              },
              eds
            )
          );
          setDirty(true);
        } else if (pendingWire.handleType === 'target' && sourceHandle !== null) {
          const label = resolveEdgePortLabel(sourceHandle, newNode, customNodeById);
          setEdges((eds) =>
            addEdge(
              {
                source: newNode.id,
                sourceHandle: sourceHandle ?? null,
                target: pendingWire.nodeId,
                targetHandle: pendingWire.handleId ?? null,
                label,
                markerEnd: { type: MarkerType.ArrowClosed, color: '#64748b' },
                style: { strokeWidth: 2 },
              },
              eds
            )
          );
          setDirty(true);
        }
      }
    },
    [customNodeById, setEdges]
  );

  const handleQuickAddSelectBuiltin = useCallback(
    (type: NodeType) => {
      if (!quickAddState) return;
      const { flowPos, pendingWire, insertOnEdge } = quickAddState;
      pushUndoSnapshot();
      const placedPos =
        pendingWire?.handleType === 'source'
          ? { x: flowPos.x, y: flowPos.y - 45 }
          : pendingWire?.handleType === 'target'
            ? { x: flowPos.x - 260, y: flowPos.y - 45 }
            : { x: flowPos.x - 128, y: flowPos.y - 45 };
      const created = handleAddNode(type, placedPos, { skipUndo: true });
      if (created) {
        wireNewNodeFromQuickAdd(created, null, pendingWire, insertOnEdge);
      }
      setQuickAddState(null);
    },
    [handleAddNode, pushUndoSnapshot, quickAddState, wireNewNodeFromQuickAdd]
  );

  const handleQuickAddSelectCustom = useCallback(
    (def: CustomNodeDefinition) => {
      if (!quickAddState) return;
      const { flowPos, pendingWire, insertOnEdge } = quickAddState;
      pushUndoSnapshot();
      const placedPos =
        pendingWire?.handleType === 'source'
          ? { x: flowPos.x, y: flowPos.y - 50 }
          : pendingWire?.handleType === 'target'
            ? { x: flowPos.x - 280, y: flowPos.y - 50 }
            : { x: flowPos.x - 135, y: flowPos.y - 50 };
      const created = handleAddCustomNode(def, placedPos, { skipUndo: true });
      if (created) {
        wireNewNodeFromQuickAdd(created, def, pendingWire, insertOnEdge);
      }
      setQuickAddState(null);
    },
    [handleAddCustomNode, pushUndoSnapshot, quickAddState, wireNewNodeFromQuickAdd]
  );

  const handlePasteAtPos = useCallback(
    (flowPos: { x: number; y: number }) => {
      if (effectiveLocked || !copiedNodeRef.current) return;
      const src = copiedNodeRef.current;
      pushUndoSnapshot();
      const newId = `${src.data.nodeType.split('_')[0]}_${Date.now().toString(36).slice(-4)}${Math.random().toString(36).slice(2, 4)}`;
      const pasted: Node<CanvasNodeData> = {
        ...src,
        id: newId,
        selected: false,
        position: { x: flowPos.x - 128, y: flowPos.y - 45 },
        data: {
          ...src.data,
          label: `${src.data.label} (Copy)`,
          config: structuredClone(src.data.config),
          pinnedOutput:
            src.data.pinnedOutput !== undefined
              ? structuredClone(src.data.pinnedOutput)
              : undefined,
          runtime: undefined,
        },
      };
      setNodes((prev) => [...prev, pasted]);
      setSelectedNodeId(newId);
      setDirty(true);
      showToast(`Pasted "${src.data.label}"`);
    },
    [effectiveLocked, pushUndoSnapshot, setNodes, showToast]
  );

  const handleToggleMuteNode = useCallback(
    (nodeId: string) => {
      if (effectiveLocked) return;
      pushUndoSnapshot();
      setNodes((prev) =>
        prev.map((n) =>
          n.id === nodeId ? { ...n, data: { ...n.data, disabled: !n.data.disabled } } : n
        )
      );
      setDirty(true);
    },
    [effectiveLocked, pushUndoSnapshot, setNodes]
  );

  const handleDeleteNodesByIds = useCallback(
    (nodeIds: string[]) => {
      if (effectiveLocked || nodeIds.length === 0) return;
      const deletableIds = nodeIds.filter((nid) => {
        const found = nodesRef.current.find((n) => n.id === nid);
        return !(
          found?.data.nodeType === 'sticky_note' &&
          Boolean((found.data.config as Partial<StickyNoteConfig>)?.pinned)
        );
      });
      if (deletableIds.length === 0) {
        showToast('Pinned note cannot be deleted — unlock it first', 'warning');
        return;
      }
      const idSet = new Set(deletableIds);
      pushUndoSnapshot();
      setNodes((prev) => prev.filter((n) => !idSet.has(n.id)));
      setEdges((prev) => prev.filter((e) => !idSet.has(e.source) && !idSet.has(e.target)));
      if (selectedNodeId && idSet.has(selectedNodeId)) setSelectedNodeId(null);
      setDirty(true);
    },
    [effectiveLocked, pushUndoSnapshot, selectedNodeId, setEdges, setNodes]
  );

  const handleCanvasDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      setIsDraggingFromPalette(false);
      const raw = e.dataTransfer.getData(PALETTE_DND_MIME);
      if (!raw || effectiveLocked || (!activeWorkflowId && !editingComponent)) return;
      e.preventDefault();
      try {
        const payload = JSON.parse(raw) as
          | { kind: 'builtin'; nodeType: NodeType }
          | { kind: 'custom'; customNodeId: string };
        const flowPos = rfInstanceRef.current?.screenToFlowPosition({
          x: e.clientX,
          y: e.clientY,
        }) ?? { x: 240, y: 180 };
        const centered = { x: flowPos.x - 128, y: flowPos.y - 45 };
        if (payload.kind === 'builtin') {
          handleAddNode(payload.nodeType, centered);
        } else if (payload.kind === 'custom') {
          const def = customNodeById.get(payload.customNodeId);
          if (def) handleAddCustomNode(def, centered);
        }
      } catch {
        // ignore invalid drag payload
      }
    },
    [
      activeWorkflowId,
      customNodeById,
      editingComponent,
      effectiveLocked,
      handleAddCustomNode,
      handleAddNode,
    ]
  );

  const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);

  const { workflowCountByProject, unassignedWorkflowCount } = useMemo(() => {
    const counts: Record<string, number> = {};
    let unassigned = 0;
    for (const wf of workflows) {
      if (wf.projectId && projectById.has(wf.projectId)) {
        counts[wf.projectId] = (counts[wf.projectId] ?? 0) + 1;
      } else {
        unassigned += 1;
      }
    }
    return { workflowCountByProject: counts, unassignedWorkflowCount: unassigned };
  }, [projectById, workflows]);

  const activeDefaultProjectId =
    selectedProjectFilter !== '__all__' &&
    selectedProjectFilter !== '__unassigned__' &&
    projectById.has(selectedProjectFilter)
      ? selectedProjectFilter
      : null;

  const filteredWorkflows = useMemo(() => {
    const q = workflowSearch.trim().toLowerCase();
    return workflows.filter((wf) => {
      if (selectedProjectFilter === '__unassigned__') {
        if (wf.projectId) return false;
      } else if (selectedProjectFilter !== '__all__') {
        if (wf.projectId !== selectedProjectFilter) return false;
      }
      if (q && !wf.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [selectedProjectFilter, workflowSearch, workflows]);

  const handleSelectProjectFilter = useCallback((next: string) => {
    setSelectedProjectFilter(next);
    try {
      localStorage.setItem('api_ops_selected_project', next);
    } catch {
      // ignore storage errors
    }
  }, []);

  const handleMoveWorkflowToProject = async (workflowId: string, nextProjectId: string | null) => {
    try {
      const updated = await api.saveWorkflow(workflowId, { projectId: nextProjectId });
      setWorkflows((prev) => prev.map((w) => (w.id === workflowId ? updated : w)));
      setMovingWorkflowId(null);
      const targetName = nextProjectId ? (projectById.get(nextProjectId)?.name ?? 'Project') : 'Unassigned';
      showToast(`Moved "${updated.name}" → ${targetName}`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to move workflow', 'error');
    }
  };

  const handleSubmitCreateWorkflow = async (rawName?: string) => {
    const cleanName = (rawName ?? newWorkflowNameInput).trim();
    if (!cleanName) return;
    try {
      const created = await api.createWorkflow({
        name: cleanName,
        projectId: activeDefaultProjectId,
        defaultEnv: activeEnv,
        graph: { nodes: [], edges: [] },
      });
      setWorkflows((prev) => [toWorkflowListItem(created), ...prev]);
      loadWorkflowIntoCanvas(created);
      setCreatingWorkflowInline(false);
      setNewWorkflowNameInput('New API Pipeline');
      showToast(`Created workflow "${created.name}"`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to create workflow', 'error');
    }
  };

  const handleDuplicateWorkflow = async (id: string) => {
    const copy = await api.duplicateWorkflow(id);
    setWorkflows((prev) => [toWorkflowListItem(copy), ...prev]);
    loadWorkflowIntoCanvas(copy);
    showToast('Workflow duplicated');
  };

  const handleDeleteWorkflow = async (id: string) => {
    try {
      await api.deleteWorkflow(id);
      setConfirmDeleteWorkflowId(null);
      const remaining = workflows.filter((w) => w.id !== id);
      setWorkflows(remaining);
      if (activeWorkflowId === id) {
        if (remaining[0]) void openWorkflowById(remaining[0].id);
        else {
          setActiveWorkflowId(null);
          setNodes([]);
          setEdges([]);
        }
      }
      showToast('Workflow deleted');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Delete workflow failed');
    }
  };

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedNodeId) ?? null,
    [nodes, selectedNodeId]
  );

  const mapperNode = useMemo(
    () => nodes.find((n) => n.id === mapperModalNodeId) ?? null,
    [nodes, mapperModalNodeId]
  );

  const sqlNode = useMemo(
    () => nodes.find((n) => n.id === sqlModalNodeId) ?? null,
    [nodes, sqlModalNodeId]
  );

  const codeNode = useMemo(
    () => nodes.find((n) => n.id === codeModalNodeId) ?? null,
    [nodes, codeModalNodeId]
  );

  // Lazily fetch the full output of a single capped node and hydrate `nodeOutputs` in place.
  const ensureFullNodeOutput = useCallback(
    async (nodeId: string): Promise<unknown> => {
      const meta = cappedNodeOutputsRef.current[nodeId];
      if (!meta) return nodeOutputsRef.current[nodeId];
      setCappedNodeOutputs((prev) =>
        prev[nodeId] ? { ...prev, [nodeId]: { ...prev[nodeId], loading: true } } : prev
      );
      try {
        const res = await api.getExecutionNodeOutput(meta.executionId, nodeId);
        if (cappedNodeOutputsRef.current[nodeId]?.executionId === meta.executionId) {
          setNodeOutputs((prev) => ({ ...prev, [nodeId]: res.output }));
          setCappedNodeOutputs((prev) => {
            const next = { ...prev };
            delete next[nodeId];
            return next;
          });
        }
        return res.output;
      } catch (err) {
        setCappedNodeOutputs((prev) =>
          prev[nodeId] ? { ...prev, [nodeId]: { ...prev[nodeId], loading: false } } : prev
        );
        showToast(
          err instanceof Error ? err.message : 'Failed to load full node output',
          'error'
        );
        throw err;
      }
    },
    [showToast]
  );

  const resolveModalUpstreamSourceIds = useCallback(
    (targetNodeId: string | null, includeReferencedInputs = false): string[] => {
      if (!targetNodeId) return [];
      const ids = new Set<string>();
      const allNodes = nodesRef.current;
      const allEdges = edgesRef.current;

      for (const edge of allEdges) {
        if (edge.target !== targetNodeId) continue;
        let srcNode = allNodes.find((n) => n.id === edge.source);
        if (!srcNode) continue;
        if (srcNode.data.nodeType === 'loop' && edge.sourceHandle !== 'done') {
          const loopIn = allEdges.find((e) => e.target === srcNode!.id);
          if (loopIn) {
            srcNode = allNodes.find((n) => n.id === loopIn.source) ?? srcNode;
          }
        }
        // excel_input & manual_form already read full rows from `node.data.config` directly.
        if (srcNode.data.nodeType !== 'excel_input' && srcNode.data.nodeType !== 'manual_form') {
          ids.add(srcNode.id);
        }
      }

      if (includeReferencedInputs) {
        const targetNode = allNodes.find((n) => n.id === targetNodeId);
        const inputs = (targetNode?.data.config as Partial<CodeNodeConfig> | undefined)?.inputs;
        if (Array.isArray(inputs)) {
          for (const binding of inputs) {
            if (!binding?.value) continue;
            for (const expr of extractTemplateExpressions(binding.value)) {
              const root = expr.split('.')[0]?.trim();
              if (!root) continue;
              const matched = allNodes.find(
                (n) =>
                  n.id === root &&
                  n.data.nodeType !== 'excel_input' &&
                  n.data.nodeType !== 'manual_form'
              );
              if (matched) ids.add(matched.id);
            }
          }
        }
      }

      return Array.from(ids);
    },
    []
  );

  // Auto-fetch capped upstream outputs transparently whenever Field Mapper / SQL / Code modal opens.
  useEffect(() => {
    if (!mapperModalNodeId) return;
    const ids = resolveModalUpstreamSourceIds(mapperModalNodeId).filter(
      (id) => Boolean(cappedNodeOutputsRef.current[id]) && !cappedNodeOutputsRef.current[id]?.loading
    );
    for (const id of ids) {
      void ensureFullNodeOutput(id).catch(() => undefined);
    }
  }, [ensureFullNodeOutput, mapperModalNodeId, resolveModalUpstreamSourceIds]);

  useEffect(() => {
    if (!sqlModalNodeId) return;
    const ids = resolveModalUpstreamSourceIds(sqlModalNodeId).filter(
      (id) => Boolean(cappedNodeOutputsRef.current[id]) && !cappedNodeOutputsRef.current[id]?.loading
    );
    for (const id of ids) {
      void ensureFullNodeOutput(id).catch(() => undefined);
    }
  }, [ensureFullNodeOutput, resolveModalUpstreamSourceIds, sqlModalNodeId]);

  useEffect(() => {
    if (!codeModalNodeId) return;
    const ids = resolveModalUpstreamSourceIds(codeModalNodeId, true).filter(
      (id) => Boolean(cappedNodeOutputsRef.current[id]) && !cappedNodeOutputsRef.current[id]?.loading
    );
    for (const id of ids) {
      void ensureFullNodeOutput(id).catch(() => undefined);
    }
  }, [codeModalNodeId, ensureFullNodeOutput, resolveModalUpstreamSourceIds]);

  const mapperLoadingFullUpstream = useMemo(() => {
    if (!mapperModalNodeId) return false;
    return resolveModalUpstreamSourceIds(mapperModalNodeId).some(
      (id) => Boolean(cappedNodeOutputs[id]?.loading)
    );
  }, [cappedNodeOutputs, mapperModalNodeId, resolveModalUpstreamSourceIds]);

  const sqlLoadingFullUpstream = useMemo(() => {
    if (!sqlModalNodeId) return false;
    return resolveModalUpstreamSourceIds(sqlModalNodeId).some(
      (id) => Boolean(cappedNodeOutputs[id]?.loading)
    );
  }, [cappedNodeOutputs, resolveModalUpstreamSourceIds, sqlModalNodeId]);

  const codeLoadingFullUpstream = useMemo(() => {
    if (!codeModalNodeId) return false;
    return resolveModalUpstreamSourceIds(codeModalNodeId, true).some(
      (id) => Boolean(cappedNodeOutputs[id]?.loading)
    );
  }, [cappedNodeOutputs, codeModalNodeId, resolveModalUpstreamSourceIds]);

  const codeUpstreamItems = useMemo(() => {
    if (!codeNode) return [] as unknown[];
    const incoming = edges.find((e) => e.target === codeNode.id);
    if (!incoming) return [];
    const lastOut = nodeOutputs[incoming.source] as
      | { items?: unknown[]; rows?: unknown[]; item?: unknown; body?: unknown }
      | undefined;
    if (lastOut !== undefined) {
      if (Array.isArray(lastOut)) return lastOut;
      if (Array.isArray(lastOut.items)) return lastOut.items;
      if (Array.isArray(lastOut.rows)) return lastOut.rows;
      if (lastOut.item !== undefined) return [lastOut.item];
      return [lastOut];
    }
    const srcNode = nodes.find((n) => n.id === incoming.source);
    if (!srcNode) return [];
    if (srcNode.data.nodeType === 'excel_input') {
      const cfg = srcNode.data.config as { rows?: unknown[] };
      return cfg.rows ?? [];
    }
    if (srcNode.data.nodeType === 'manual_form') {
      const cfg = srcNode.data.config as {
        mode?: string;
        fields?: Array<{ name: string; value: string }>;
        rawJson?: string;
      };
      if (cfg.mode === 'json') {
        try {
          return [JSON.parse(cfg.rawJson ?? '{}')];
        } catch {
          return [];
        }
      }
      const row: Record<string, unknown> = {};
      (cfg.fields ?? []).forEach((f) => {
        if (f.name) row[f.name] = f.value;
      });
      return Object.keys(row).length > 0 ? [row] : [];
    }
    if (srcNode.data.nodeType === 'loop') {
      const loopIn = edges.find((e) => e.target === srcNode.id);
      if (loopIn) {
        const loopSrcOut = nodeOutputs[loopIn.source] as { items?: unknown[]; rows?: unknown[] } | undefined;
        if (loopSrcOut && Array.isArray(loopSrcOut.items)) return loopSrcOut.items;
        const loopSrcNode = nodes.find((n) => n.id === loopIn.source);
        if (loopSrcNode?.data.nodeType === 'excel_input') {
          return (loopSrcNode.data.config as { rows?: unknown[] }).rows ?? [];
        }
      }
    }
    return [];
  }, [codeNode, edges, nodeOutputs, nodes]);

  // Build multi-port source tables for any Field Mapper node (used by both FieldMapperModal and NodeInspector)
  const buildMapperSourceTables = useCallback(
    (targetNode: Node<CanvasNodeData> | null): Record<string, MapperTableInput> => {
      if (!targetNode || targetNode.data.nodeType !== 'field_mapper') return {};
      const fmCfg = (targetNode.data.config ?? {}) as Partial<FieldMapperConfig>;
      const ports: FieldMapperInputPort[] = Array.isArray(fmCfg.inputPorts) ? fmCfg.inputPorts : [];
      const tables: Record<string, MapperTableInput> = {};

      for (const p of ports) {
        tables[p.id] = {
          portId: p.id,
          label: p.label || p.id,
          columns: [],
          rows: [],
        };
      }

      const incoming = edges.filter((e) => e.target === targetNode.id);
      for (const edge of incoming) {
        const srcNode = nodes.find((n) => n.id === edge.source);
        const extracted = extractMapperTableFromNode(srcNode, nodeOutputs, edges, nodes);
        const targetPortId =
          (edge.targetHandle && edge.targetHandle !== '__add_port__'
            ? edge.targetHandle
            : undefined) ??
          fmCfg.primaryPortId ??
          ports[0]?.id ??
          'default';
        const portMeta = ports.find((p) => p.id === targetPortId);
        const fallbackLabel =
          portMeta?.label ||
          (srcNode?.data.nodeType === 'excel_input'
            ? String((srcNode.data.config as { fileName?: string })?.fileName ?? '')
                .replace(/\.(csv|tsv|xlsx|xls)$/i, '')
                .trim()
            : '') ||
          srcNode?.data.label ||
          targetPortId;

        const existing = tables[targetPortId];
        if (existing) {
          existing.rows = [...existing.rows, ...extracted.rows];
          existing.columns = Array.from(new Set([...existing.columns, ...extracted.columns]));
        } else {
          tables[targetPortId] = {
            portId: targetPortId,
            label: fallbackLabel,
            columns: extracted.columns,
            rows: extracted.rows,
          };
        }
      }
      return tables;
    },
    [edges, nodeOutputs, nodes]
  );

  const mapperSourceTables = useMemo(
    () => buildMapperSourceTables(mapperNode),
    [buildMapperSourceTables, mapperNode]
  );

  const selectedMapperSourceTables = useMemo(
    () => (selectedNode?.data.nodeType === 'field_mapper' ? buildMapperSourceTables(selectedNode) : {}),
    [buildMapperSourceTables, selectedNode]
  );

  const handleRemoveMapperPort = useCallback(
    (nodeId: string, portId: string) => {
      if (effectiveLocked) return;
      pushUndoSnapshot();
      setNodes((prev) =>
        prev.map((n) => {
          if (n.id !== nodeId) return n;
          const fmCfg = (n.data.config ?? {}) as Partial<FieldMapperConfig>;
          const nextPorts = (fmCfg.inputPorts ?? []).filter((p) => p.id !== portId);
          const nextPrimary =
            fmCfg.primaryPortId === portId ? nextPorts[0]?.id : fmCfg.primaryPortId;
          const nextArrayMappings = (fmCfg.arrayMappings ?? []).filter(
            (a) => a.childPortId !== portId
          );
          return {
            ...n,
            data: {
              ...n.data,
              config: {
                ...fmCfg,
                inputPorts: nextPorts,
                primaryPortId: nextPrimary,
                arrayMappings: nextArrayMappings,
              },
            },
          };
        })
      );
      setEdges((prev) =>
        prev.filter((e) => !(e.target === nodeId && e.targetHandle === portId))
      );
      setDirty(true);
    },
    [effectiveLocked, pushUndoSnapshot, setEdges, setNodes]
  );

  // Build multi-port source tables for any SQL Query node (used by SqlQueryModal & NodeInspector)
  const buildSqlSourceTables = useCallback(
    (targetNode: Node<CanvasNodeData> | null): Record<string, SqlTableInput> => {
      if (!targetNode || targetNode.data.nodeType !== 'sql_query') return {};
      const sqlCfg = (targetNode.data.config ?? {}) as Partial<SqlQueryConfig>;
      const ports: SqlQueryInputPort[] = Array.isArray(sqlCfg.inputPorts) ? sqlCfg.inputPorts : [];
      const tables: Record<string, SqlTableInput> = {};
      const usedAliases = new Set<string>();

      for (const p of ports) {
        const alias = p.alias?.trim() || sanitizeSqlAlias(p.label || p.id, usedAliases);
        usedAliases.add(alias.toLowerCase());
        tables[p.id] = {
          portId: p.id,
          alias,
          label: p.label || alias,
          columns: [],
          rows: [],
          joinKeyColumn: p.joinKeyColumn,
        };
      }

      const incoming = edges.filter((e) => e.target === targetNode.id);
      for (const edge of incoming) {
        const srcNode = nodes.find((n) => n.id === edge.source);
        const extracted = extractMapperTableFromNode(srcNode, nodeOutputs, edges, nodes);
        const targetPortId =
          (edge.targetHandle && edge.targetHandle !== '__add_port__'
            ? edge.targetHandle
            : undefined) ??
          sqlCfg.primaryPortId ??
          ports[0]?.id ??
          edge.source;
        const portMeta = ports.find((p) => p.id === targetPortId);
        const fallbackLabel =
          portMeta?.label ||
          (srcNode?.data.nodeType === 'excel_input'
            ? String((srcNode.data.config as { fileName?: string })?.fileName ?? '')
                .replace(/\.(csv|tsv|xlsx|xls)$/i, '')
                .trim()
            : '') ||
          srcNode?.data.label ||
          targetPortId;

        const existing = tables[targetPortId];
        if (existing) {
          existing.rows = [...existing.rows, ...extracted.rows];
          existing.columns = Array.from(new Set([...existing.columns, ...extracted.columns]));
        } else {
          const derivedAlias = sanitizeSqlAlias(fallbackLabel, usedAliases);
          usedAliases.add(derivedAlias.toLowerCase());
          tables[targetPortId] = {
            portId: targetPortId,
            alias: derivedAlias,
            label: fallbackLabel,
            columns: extracted.columns,
            rows: extracted.rows,
          };
        }
      }
      return tables;
    },
    [edges, nodeOutputs, nodes]
  );

  const sqlSourceTables = useMemo(
    () => buildSqlSourceTables(sqlNode),
    [buildSqlSourceTables, sqlNode]
  );

  const selectedSqlSourceTables = useMemo(
    () => (selectedNode?.data.nodeType === 'sql_query' ? buildSqlSourceTables(selectedNode) : {}),
    [buildSqlSourceTables, selectedNode]
  );

  const handleRemoveSqlPort = useCallback(
    (nodeId: string, portId: string) => {
      if (effectiveLocked) return;
      pushUndoSnapshot();
      setNodes((prev) =>
        prev.map((n) => {
          if (n.id !== nodeId) return n;
          const sqlCfg = (n.data.config ?? {}) as Partial<SqlQueryConfig>;
          const nextPorts = (sqlCfg.inputPorts ?? []).filter((p) => p.id !== portId);
          const nextPrimary =
            sqlCfg.primaryPortId === portId ? nextPorts[0]?.id : sqlCfg.primaryPortId;
          return {
            ...n,
            data: {
              ...n.data,
              config: {
                ...sqlCfg,
                inputPorts: nextPorts,
                primaryPortId: nextPrimary,
              },
            },
          };
        })
      );
      setEdges((prev) =>
        prev.filter((e) => !(e.target === nodeId && e.targetHandle === portId))
      );
      setDirty(true);
    },
    [effectiveLocked, pushUndoSnapshot, setEdges, setNodes]
  );

  // Extract primary source columns & rows for FieldMapperModal (backward-compatible single-input fallback)
  const mapperSourceData = useMemo(() => {
    if (!mapperNode) return { columns: [] as string[], rows: [] as Record<string, unknown>[] };
    const fmCfg = (mapperNode.data.config ?? {}) as Partial<FieldMapperConfig>;
    const primaryId = fmCfg.primaryPortId || fmCfg.inputPorts?.[0]?.id || 'default';
    const primaryTbl =
      mapperSourceTables[primaryId] ?? Object.values(mapperSourceTables)[0];
    return {
      columns: primaryTbl?.columns ?? [],
      rows: primaryTbl?.rows ?? [],
    };
  }, [mapperNode, mapperSourceTables]);

  const upstreamAnalysis = useMemo(
    () =>
      analyzeUpstreamContext(
        graphNodesForAnalysis,
        graphEdgesForAnalysis,
        selectedNodeId,
        nodeOutputs,
        editingComponent
          ? {
              componentParamsSchema: editingComponent.paramsSchema,
              componentInputPorts: editingComponent.inputPorts,
            }
          : undefined
      ),
    [
      editingComponent,
      graphEdgesForAnalysis,
      graphNodesForAnalysis,
      nodeOutputs,
      selectedNodeId,
    ]
  );

  const codeUpstreamAnalysis = useMemo(
    () =>
      codeModalNodeId
        ? analyzeUpstreamContext(
            graphNodesForAnalysis,
            graphEdgesForAnalysis,
            codeModalNodeId,
            nodeOutputs,
            editingComponent
              ? {
                  componentParamsSchema: editingComponent.paramsSchema,
                  componentInputPorts: editingComponent.inputPorts,
                }
              : undefined
          )
        : undefined,
    [
      codeModalNodeId,
      editingComponent,
      graphEdgesForAnalysis,
      graphNodesForAnalysis,
      nodeOutputs,
    ]
  );

  const handleToggleLock = async () => {
    const next = !isLocked;
    setIsLocked(next);
    if (activeWorkflowId) {
      try {
        // Guarded like Save: an unguarded toggle would advance knownRevision past a remote
        // change and let the next Save silently overwrite it.
        const lockedWf = await liveSync.withOwnWrite(async () => {
          const wf = await api.saveWorkflow(activeWorkflowId, {
            isLocked: next,
            expectedRevision: knownRevisionRef.current ?? undefined,
          });
          if (wf.id === activeWorkflowIdRef.current) knownRevisionRef.current = wf.revision;
          return wf;
        });
        setWorkflows((prev) => prev.map((w) => (w.id === lockedWf.id ? lockedWf : w)));
        showToast(next ? 'Canvas locked (Run-Only Mode)' : 'Canvas unlocked (Builder Mode)');
      } catch (err) {
        setIsLocked(!next);
        if (err instanceof WorkflowConflictError) {
          const conflictRevision = err.current.revision;
          setRemoteChange((prev) =>
            prev?.kind === 'updated'
              ? { ...prev, revision: conflictRevision }
              : { kind: 'updated', revision: conflictRevision, actorType: 'human' }
          );
          showToast('Lock not changed — workflow changed elsewhere', 'warning');
          return;
        }
        showToast(`Failed to change lock: ${(err as Error).message}`, 'error');
      }
    }
  };

  const handleRetryFromAudit = async (exec: ExecutionDetail) => {
    setPageTab('canvas');
    const wf = workflows.find((w) => w.id === exec.workflowId);
    if (wf && wf.id !== activeWorkflowId) {
      await openWorkflowById(wf.id);
    }
    setActiveEnv(exec.env);
    await requestRun('retry_failed', {
      parentExecutionId: exec.id,
      overrideEnv: exec.env,
      overrideWorkflowId: exec.workflowId,
      overrideWorkflowName: exec.workflowName,
    });
  };

  const handleResumeFromAudit = async (exec: ExecutionDetail) => {
    setPageTab('canvas');
    const wf = workflows.find((w) => w.id === exec.workflowId);
    if (wf && wf.id !== activeWorkflowId) {
      await openWorkflowById(wf.id);
    }
    setActiveEnv(exec.env);
    await requestRun('resume_incomplete', {
      parentExecutionId: exec.id,
      overrideEnv: exec.env,
      overrideWorkflowId: exec.workflowId,
      overrideWorkflowName: exec.workflowName,
    });
  };

  const handleLogout = async () => {
    await api.logout();
    setCurrentUser(null);
    showToast('Signed out');
  };

  const activeWorkflowObj = useMemo(
    () => workflows.find((w) => w.id === activeWorkflowId) ?? null,
    [activeWorkflowId, workflows]
  );

  const pendingReviewCount = useMemo(
    () =>
      customNodes.filter((c) => c.reviewStatus === 'pending_review').length +
      workflows.filter((w) => w.reviewStatus === 'pending_review').length,
    [customNodes, workflows]
  );

  const unwatchedActiveTasks = useMemo(
    () =>
      activeTasks.filter(
        (t) =>
          t.execution.mode !== 'dry_run' &&
          t.execution.id !== currentExecution?.id &&
          !dismissedBannerIds.includes(t.execution.id)
      ),
    [activeTasks, currentExecution?.id, dismissedBannerIds]
  );

  if (authLoaded && authEnabled && !currentUser) {
    return (
      <LoginScreen
        onLoggedIn={(user) => {
          setCurrentUser(user);
          void loadWorkspaceData();
        }}
      />
    );
  }

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-slate-950 text-slate-100">
      {/* Top Navbar */}
      <header className="flex h-13 shrink-0 items-center justify-between gap-2 overflow-x-auto border-b border-slate-800 bg-slate-900 px-3">
        <div className="flex shrink-0 items-center gap-2.5">
          <div className="flex shrink-0 items-center gap-2">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 font-black text-white shadow-lg shadow-indigo-500/25">
              A
            </div>
            <div className="whitespace-nowrap">
              <div className="text-xs font-bold tracking-tight text-slate-50">API Ops Flow</div>
              <div className="hidden text-[10px] text-slate-400 2xl:block">Production API Pipeline</div>
            </div>
          </div>

          <nav className="flex shrink-0 items-center gap-0.5 rounded-xl border border-slate-800 bg-slate-950 p-1 text-[11px]">
            <button
              type="button"
              onClick={() => setPageTab('canvas')}
              className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2.5 py-1 font-medium transition ${
                pageTab === 'canvas'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <WorkflowIcon className="h-3.5 w-3.5" /> Workflows
            </button>
            <button
              type="button"
              onClick={() => setPageTab('wiki')}
              className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2.5 py-1 font-medium transition ${
                pageTab === 'wiki'
                  ? 'bg-sky-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <BookOpen className="h-3.5 w-3.5" /> API Wiki
            </button>
            <button
              type="button"
              onClick={() => setPageTab('connections')}
              className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2.5 py-1 font-medium transition ${
                pageTab === 'connections'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <KeyRound className="h-3.5 w-3.5" /> Connections
            </button>
            <button
              type="button"
              onClick={() => setPageTab('custom_mcp')}
              className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2.5 py-1 font-medium transition ${
                pageTab === 'custom_mcp'
                  ? 'bg-fuchsia-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Puzzle className="h-3.5 w-3.5" /> Custom & MCP
              {pendingReviewCount > 0 && (
                <span className="rounded-full bg-amber-400 px-1.5 py-0.2 text-[10px] font-bold text-slate-950">
                  {pendingReviewCount}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setPageTab('audit')}
              className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2.5 py-1 font-medium transition ${
                pageTab === 'audit'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <History className="h-3.5 w-3.5" /> Audit Logs
            </button>
            <button
              type="button"
              onClick={() => setPageTab('users')}
              className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2.5 py-1 font-medium transition ${
                pageTab === 'users'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Users className="h-3.5 w-3.5" /> Team
              {authEnabled && <Shield className="h-3 w-3 text-emerald-400" />}
            </button>
          </nav>
        </div>

        {/* Center/Right Controls */}
        <div className="flex shrink-0 items-center gap-1.5">
          {/* Global Current Tasks & Live Activity Monitor */}
          <CurrentTasksMenu
            activeTasks={activeTasks}
            recentTasks={recentTasks}
            streamConnected={tasksStreamConnected}
            watchingExecutionId={
              currentExecution?.status === 'running' || currentExecution?.status === 'paused'
                ? currentExecution.id
                : null
            }
            autoFollow={autoFollowActive}
            onToggleAutoFollow={handleToggleAutoFollow}
            onWatchTask={(task) => void handleWatchTask(task)}
            onStopTask={(execId) => void handleStopTaskById(execId)}
          />

          {/* Theme Quick Switcher & Studio Drawer */}
          <ThemeMenuAndDrawer onNotify={showToast} />

          {/* Global Environment Switcher */}
          <div className="flex shrink-0 items-center gap-0.5 rounded-xl border border-slate-700 bg-slate-950 p-0.5 text-[11px] font-bold">
            {(['DEV', 'UAT', 'PROD'] as const).map((env) => (
              <button
                key={env}
                type="button"
                onClick={() => setActiveEnv(env)}
                className={`rounded-lg px-2 py-1 transition ${
                  activeEnv === env
                    ? env === 'PROD'
                      ? 'bg-rose-600 text-white shadow shadow-rose-500/40'
                      : env === 'UAT'
                        ? 'bg-amber-500 text-slate-950'
                        : 'bg-emerald-500 text-slate-950'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {env}
              </button>
            ))}
          </div>

          {pageTab === 'canvas' && editingComponent && (
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-bold text-emerald-200">
              <Blocks className="h-3.5 w-3.5 text-emerald-400" />
              Subgraph Mode
            </span>
          )}

          {pageTab === 'canvas' && activeWorkflowId && !editingComponent && (
            <>
              <button
                type="button"
                disabled={saving || effectiveLocked || remoteChange?.kind === 'deleted'}
                onClick={() => void handleSaveWorkflow(false)}
                className="relative inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-[11px] font-semibold text-slate-100 hover:bg-slate-700 disabled:opacity-45"
              >
                <Save className="h-3.5 w-3.5 text-indigo-400" />
                Save
                {dirty && <span className="h-2 w-2 rounded-full bg-amber-400" />}
              </button>

              <span
                title={liveSync.connection === 'connected' ? 'Live sync connected' : 'Live sync reconnecting'}
                aria-label={liveSync.connection === 'connected' ? 'Live sync connected' : 'Live sync reconnecting'}
                className={`inline-block h-2 w-2 shrink-0 rounded-full ${
                  liveSync.connection === 'connected' ? 'bg-emerald-400' : 'bg-slate-500'
                }`}
              />

              <button
                type="button"
                disabled={isRunning}
                onClick={() => void handleRunDryPreview()}
                title="Dry-Run Request Preview (resolves all URLs & payloads with ZERO HTTP calls sent)"
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-cyan-500/45 bg-cyan-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-45"
              >
                <Eye className="h-3.5 w-3.5" />
                Dry-Run
              </button>

              {isRunning ? (
                <button
                  type="button"
                  onClick={() => void handleStop()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-rose-500"
                >
                  <Square className="h-3.5 w-3.5" /> Stop
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void requestRun('full')}
                  className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3.5 py-1.5 text-xs font-bold text-white shadow-lg transition ${
                    activeEnv === 'PROD'
                      ? 'bg-rose-600 shadow-rose-600/30 hover:bg-rose-500'
                      : 'bg-indigo-600 shadow-indigo-600/30 hover:bg-indigo-500'
                  }`}
                >
                  <Play className="h-3.5 w-3.5" />
                  Run ({activeEnv})
                </button>
              )}
            </>
          )}

          {currentUser && (
            <div className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-[11px]">
              <span className="font-semibold text-slate-200">{currentUser.username}</span>
              <span className="rounded bg-indigo-500/20 px-1 py-0.2 text-[9px] font-bold uppercase text-indigo-300">
                {currentUser.role}
              </span>
              <button
                type="button"
                onClick={() => void handleLogout()}
                title="Sign out"
                className="text-slate-400 hover:text-rose-400"
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      </header>

      {/* PROD Safety Warning Banner */}
      {activeEnv === 'PROD' && (
        <div className="flex shrink-0 items-center justify-center gap-2 bg-rose-600 px-4 py-1 text-xs font-bold text-white">
          <AlertTriangle className="h-3.5 w-3.5" />
          PRODUCTION ENVIRONMENT ACTIVE — Mutating requests will fire against live PROD endpoints (Confirmation required)
        </div>
      )}

      {/* Live External Task Progress Banner (e.g., MCP Agent / Cron / Webhook running in background) */}
      {unwatchedActiveTasks.length > 0 && (() => {
        const top = unwatchedActiveTasks[0];
        const ex = top.execution;
        const badge = formatTriggerBadge(ex.triggerType, ex.triggeredBy);
        const BadgeIcon = badge.Icon;
        return (
          <div
            className={`flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-1.5 text-xs ${
              ex.triggerType === 'mcp'
                ? 'border-fuchsia-500/40 bg-fuchsia-950/70 text-fuchsia-100'
                : 'border-sky-500/40 bg-sky-950/70 text-sky-100'
            }`}
          >
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-sky-300" />
              <span
                className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.2 text-[10px] font-bold ${badge.className}`}
              >
                <BadgeIcon className="h-3 w-3" />
                {badge.label}
              </span>
              <span className="truncate font-bold text-slate-50">{ex.workflowName}</span>
              <span className="rounded bg-slate-900/80 px-1.5 py-0.2 font-mono text-[10px] font-bold text-emerald-300">
                {ex.env}
              </span>
              <span className="text-slate-300">
                → <strong className="text-sky-200">{top.currentNodeLabel || 'Starting...'}</strong>
              </span>
              {top.currentRowText && (
                <span className="rounded bg-amber-500/20 px-1.5 py-0.2 font-mono text-[10px] font-bold text-amber-300">
                  {top.currentRowText}
                </span>
              )}
              {top.totalItems > 0 && (
                <span className="font-mono text-[11px] text-slate-300">
                  ({top.completedItems}/{top.totalItems} · {top.successCount} OK
                  {top.failedCount > 0 ? `, ${top.failedCount} Fail` : ''})
                </span>
              )}
              {unwatchedActiveTasks.length > 1 && (
                <span className="rounded-full bg-slate-900/90 px-2 py-0.2 text-[10px] font-semibold text-slate-300">
                  +{unwatchedActiveTasks.length - 1} more
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleWatchTask(top)}
                className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-sky-500"
              >
                <Eye className="h-3 w-3" /> Watch Live
              </button>
              <button
                type="button"
                onClick={() => void handleStopTaskById(ex.id)}
                className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/20 px-2 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/30"
              >
                <Square className="h-3 w-3" /> Stop
              </button>
              <button
                type="button"
                onClick={() => setDismissedBannerIds((prev) => [...prev, ex.id])}
                title="Dismiss banner (task remains visible in Current Tasks menu)"
                className="rounded p-1 text-slate-300 hover:bg-slate-800/80 hover:text-slate-50"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        );
      })()}

      {/* Live sync: remote change while this tab has unsaved edits / is busy, or workflow deleted */}
      {pageTab === 'canvas' && remoteChange && (
        <RemoteChangeBanner
          change={remoteChange}
          onLoadLatest={() => void handleLoadLatestRemote()}
          onViewDiff={() => void handleViewRemoteDiff()}
          onOverwrite={() => {
            if (window.confirm('Overwrite the newer version on the server with your edits?')) {
              void handleSaveWorkflow(false, { force: true });
            }
          }}
          onClose={() => setRemoteChange(null)}
        />
      )}

      {/* Separate AI Change Draft Review Banner (non-destructive review before applying) */}
      {pageTab === 'canvas' &&
        activeWorkflowObj &&
        (() => {
          const openDraft = workflowDrafts.find(
            (d) =>
              d.status === 'pending_review' ||
              d.status === 'needs_re_review' ||
              d.status === 'changes_requested'
          );
          if (!openDraft) return null;
          const isProdEsc = Boolean(
            openDraft.diff?.envChange.isProdEscalation ||
              openDraft.diff?.riskAlerts.some((a) => a.code === 'connection_prod_escalation')
          );
          const isInvalidated = openDraft.status === 'needs_re_review';
          return (
            <div
              className={`flex shrink-0 flex-wrap items-center justify-between gap-3 border-b px-4 py-1.5 text-xs ${
                isProdEsc || isInvalidated
                  ? 'border-rose-500/50 bg-rose-950/70 text-rose-100'
                  : 'border-amber-500/45 bg-amber-950/60 text-amber-100'
              }`}
            >
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <Bot className="h-4 w-4 shrink-0 text-amber-300" />
                <div className="min-w-0 truncate">
                  <strong>
                    {isInvalidated
                      ? `AI Draft Rev #${openDraft.draftRevision} (Re-Review Required):`
                      : openDraft.status === 'changes_requested'
                        ? `AI Draft Rev #${openDraft.draftRevision} (Changes Requested):`
                        : `AI Change Draft Rev #${openDraft.draftRevision} Ready for Review:`}
                  </strong>{' '}
                  {isProdEsc && (
                    <span className="mr-1.5 rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-extrabold text-white">
                      PROD ESCALATION
                    </span>
                  )}
                  <span className="opacity-90">
                    {openDraft.aiSummary || 'Active workflow is untouched until you review & approve.'}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setActiveReviewDraftId(openDraft.id);
                  setShowReviewChangesModal(true);
                }}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-amber-400 px-3 py-1 text-[11px] font-extrabold text-slate-950 shadow transition hover:bg-amber-300"
              >
                <Sparkles className="h-3.5 w-3.5" />
                Review AI Changes
              </button>
            </div>
          );
        })()}

      {/* AI Draft Workflow Human Review Banner */}
      {pageTab === 'canvas' &&
        activeWorkflowObj &&
        activeWorkflowObj.reviewStatus === 'pending_review' &&
        !workflowDrafts.some(
          (d) => d.status === 'pending_review' || d.status === 'needs_re_review'
        ) && (
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-amber-500/40 bg-amber-950/60 px-4 py-1.5 text-xs text-amber-200">
          <div className="flex items-center gap-2">
            <Bot className="h-4 w-4 text-amber-400" />
            <span>
              <strong>AI Draft (Pending Human Review):</strong> ตรวจสอบโหนดและทดสอบบน DEV ก่อนอนุมัติเพื่อรันบน PROD
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={async () => {
                await api.reviewWorkflow(activeWorkflowObj.id, 'approved', 'Approved on canvas');
                await refreshCustomAndWorkflows();
                showToast('Workflow approved!');
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1 text-[11px] font-bold text-white hover:bg-emerald-500"
            >
              <CheckCircle2 className="h-3.5 w-3.5" /> Approve Workflow
            </button>
            <button
              type="button"
              onClick={async () => {
                await api.reviewWorkflow(activeWorkflowObj.id, 'rejected', 'Rejected on canvas');
                await refreshCustomAndWorkflows();
                showToast('Workflow marked rejected');
              }}
              className="rounded-lg border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 text-[11px] font-medium text-rose-200 hover:bg-rose-500/25"
            >
              Reject
            </button>
          </div>
        </div>
      )}

      {/* Semantic Toast */}
      {toast && (
        <div
          className={`fixed bottom-6 right-6 z-50 flex max-w-md items-center gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-medium shadow-2xl backdrop-blur-md ${
            toast.tone === 'success'
              ? 'border-emerald-500/50 bg-emerald-950/95 text-emerald-100'
              : toast.tone === 'error'
                ? 'border-rose-500/60 bg-rose-950/95 text-rose-100'
                : toast.tone === 'warning'
                  ? 'border-amber-500/55 bg-amber-950/95 text-amber-100'
                  : 'border-indigo-500/45 bg-slate-900/95 text-indigo-100'
          }`}
        >
          {toast.tone === 'success' && <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />}
          {toast.tone === 'error' && <XCircle className="h-4 w-4 shrink-0 text-rose-400" />}
          {toast.tone === 'warning' && <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />}
          {toast.tone === 'info' && <Sparkles className="h-4 w-4 shrink-0 text-indigo-400" />}
          <span className="min-w-0 flex-1">{toast.message}</span>
          {toast.action && (
            <button
              type="button"
              onClick={() => {
                toast.action?.onClick();
                setToast(null);
              }}
              className="shrink-0 rounded-md border border-current/40 px-2 py-0.5 text-[11px] font-bold hover:bg-white/10"
            >
              {toast.action.label}
            </button>
          )}
          <button
            type="button"
            onClick={() => setToast(null)}
            className="shrink-0 rounded p-0.5 opacity-60 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Page Body */}
      {pageTab === 'wiki' ? (
        <Suspense fallback={<div className="flex flex-1 items-center justify-center text-xs text-slate-500">Loading API Wiki...</div>}>
          <WikiPage
            connections={connections}
            canEdit={!authEnabled || currentUser?.role !== 'operator'}
            initialTarget={wikiInitialTarget}
            onConsumeInitialTarget={() => setWikiInitialTarget(null)}
            onUseEndpointInWorkflow={handleUseWikiEndpointInWorkflow}
            onJumpToWorkflowNode={handleJumpToWorkflowNode}
            onNotify={(msg) => showToast(msg)}
          />
        </Suspense>
      ) : pageTab === 'connections' ? (
        <Suspense fallback={<div className="flex flex-1 items-center justify-center text-xs text-slate-500">Loading Connections...</div>}>
          <ConnectionsPage connections={connections} onRefresh={refreshConnections} />
        </Suspense>
      ) : pageTab === 'custom_mcp' ? (
        <Suspense fallback={<div className="flex flex-1 items-center justify-center text-xs text-slate-500">Loading Custom Nodes & MCP...</div>}>
          <CustomNodesAndMcpPage
            customNodes={customNodes}
            workflows={workflows}
            initialSelectedCustomNodeId={inspectCustomNodeId}
            onRefreshAll={refreshCustomAndWorkflows}
            onOpenWorkflowOnCanvas={(wf) => {
              void openWorkflowById(wf.id);
              setPageTab('canvas');
            }}
            onOpenComponentOnCanvas={(comp) => {
              handleOpenComponentSubgraph(comp.id);
            }}
          />
        </Suspense>
      ) : pageTab === 'audit' ? (
        <Suspense fallback={<div className="flex flex-1 items-center justify-center text-xs text-slate-500">Loading Audit Logs...</div>}>
          <AuditLogsPage
            projects={projects}
            initialProjectFilter={selectedProjectFilter}
            onRetryFailedFromAudit={(ex) => void handleRetryFromAudit(ex)}
            onResumeIncompleteFromAudit={(ex) => void handleResumeFromAudit(ex)}
            onSaveItemToWiki={(prefill) => setSaveToWikiPrefill(prefill)}
          />
        </Suspense>
      ) : pageTab === 'users' ? (
        <Suspense fallback={<div className="flex flex-1 items-center justify-center text-xs text-slate-500">Loading Team & Access...</div>}>
          <UsersAndRbacPage
            authEnabled={authEnabled}
            currentUser={currentUser}
            onAuthChanged={(enabled) => {
              setAuthEnabled(enabled);
              showToast(enabled ? 'Authentication & RBAC enabled' : 'Authentication disabled (local mode)');
            }}
          />
        </Suspense>
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Left Sidebar: Saved Workflows + Searchable Grouped Node & Component Palette */}
          {!sidebarCollapsed && (
            <aside className="flex w-64 shrink-0 flex-col border-r border-slate-800 bg-slate-900/80">
              {/* Project Switcher & Workflows list */}
              <div className="flex max-h-60 flex-col border-b border-slate-800 p-2.5">
                <div className="mb-2 flex items-center gap-1">
                  <div className="relative flex min-w-0 flex-1 items-center rounded-lg border border-slate-800 bg-slate-950 px-2 py-1">
                    {activeDefaultProjectId ? (
                      <span
                        className={`mr-1.5 h-2 w-2 shrink-0 rounded-full ${
                          getProjectColorStyle(projectById.get(activeDefaultProjectId)?.color).dot
                        }`}
                      />
                    ) : (
                      <FolderKanban className="mr-1.5 h-3 w-3 shrink-0 text-indigo-400" />
                    )}
                    <select
                      value={selectedProjectFilter}
                      onChange={(e) => handleSelectProjectFilter(e.target.value)}
                      title="Filter workflows by Project"
                      className="min-w-0 flex-1 bg-slate-950 text-[11px] font-semibold text-slate-100 outline-none"
                    >
                      <option value="__all__">All Projects ({workflows.length})</option>
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({workflowCountByProject[p.id] ?? 0})
                        </option>
                      ))}
                      <option value="__unassigned__">
                        Unassigned ({unassignedWorkflowCount})
                      </option>
                    </select>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowProjectModal(true)}
                    title="Manage Projects (Create, Rename, Delete)"
                    className="shrink-0 rounded-lg border border-slate-800 bg-slate-950 p-1.5 text-slate-400 transition hover:border-indigo-500/50 hover:text-indigo-300"
                  >
                    <FolderKanban className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={toggleSidebar}
                    title="Collapse Sidebar"
                    className="shrink-0 rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                  >
                    <PanelLeftClose className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="mb-1.5 flex items-center justify-between gap-1">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    Workflows ({filteredWorkflows.length}
                    {selectedProjectFilter !== '__all__' ? `/${workflows.length}` : ''})
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setNewWorkflowNameInput('New API Pipeline');
                      setCreatingWorkflowInline((v) => !v);
                    }}
                    className="inline-flex items-center gap-0.5 rounded-md bg-indigo-600/20 px-2 py-0.5 text-[11px] font-medium text-indigo-300 hover:bg-indigo-600/35"
                  >
                    <Plus className="h-3 w-3" /> New
                  </button>
                </div>

                {creatingWorkflowInline && (
                  <div className="mb-1.5 flex items-center gap-1 rounded-lg border border-indigo-500/50 bg-slate-950 p-1">
                    <input
                      autoFocus
                      value={newWorkflowNameInput}
                      onChange={(e) => setNewWorkflowNameInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void handleSubmitCreateWorkflow();
                        } else if (e.key === 'Escape') {
                          setCreatingWorkflowInline(false);
                        }
                      }}
                      placeholder="Workflow name..."
                      className="min-w-0 flex-1 bg-transparent px-1.5 py-0.5 text-[11px] text-slate-50 outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => void handleSubmitCreateWorkflow()}
                      className="rounded bg-indigo-600 px-1.5 py-0.5 text-[10px] font-bold text-white hover:bg-indigo-500"
                    >
                      Add
                    </button>
                    <button
                      type="button"
                      onClick={() => setCreatingWorkflowInline(false)}
                      className="rounded p-0.5 text-slate-400 hover:text-slate-50"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                )}

                {workflows.length > 5 && (
                  <input
                    value={workflowSearch}
                    onChange={(e) => setWorkflowSearch(e.target.value)}
                    placeholder="Filter workflows..."
                    className="mb-1.5 w-full rounded-lg border border-slate-800 bg-slate-950 px-2 py-1 text-[11px] text-slate-200 outline-none placeholder:text-slate-500 focus:border-indigo-500"
                  />
                )}
                <div className="space-y-0.5 overflow-y-auto">
                  {filteredWorkflows.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-slate-800 px-2 py-3 text-center text-[11px] text-slate-500">
                      {workflowSearch.trim()
                        ? 'No matching workflows'
                        : 'No workflows in this project yet'}
                    </div>
                  ) : (
                    filteredWorkflows.map((wf) => {
                      const wfProj = wf.projectId ? projectById.get(wf.projectId) : undefined;
                      const wfProjStyle = wfProj ? getProjectColorStyle(wfProj.color) : null;
                      return (
                        <div key={wf.id} className="space-y-1">
                          <div
                            onClick={() => void openWorkflowById(wf.id)}
                            className={`group flex cursor-pointer items-center justify-between rounded-lg border px-2 py-1 text-xs transition ${
                              wf.id === activeWorkflowId
                                ? 'border-indigo-500/60 bg-indigo-500/15 text-white'
                                : 'border-transparent text-slate-300 hover:bg-slate-800'
                            }`}
                          >
                            <div className="flex min-w-0 items-center gap-1.5">
                              {wf.reviewStatus === 'pending_review' && (
                                <span
                                  title="AI Draft — Pending Human Review"
                                  className="h-2 w-2 shrink-0 rounded-full bg-amber-400"
                                />
                              )}
                              {selectedProjectFilter === '__all__' && wfProj && wfProjStyle && (
                                <span
                                  title={`Project: ${wfProj.name}`}
                                  className={`h-2 w-2 shrink-0 rounded-full ${wfProjStyle.dot}`}
                                />
                              )}
                              <span className="truncate font-medium">{wf.name}</span>
                            </div>
                            <div
                              className={`shrink-0 items-center gap-1 ${
                                confirmDeleteWorkflowId === wf.id || movingWorkflowId === wf.id
                                  ? 'flex'
                                  : 'hidden group-hover:flex'
                              }`}
                            >
                              {confirmDeleteWorkflowId === wf.id ? (
                                <>
                                  <button
                                    type="button"
                                    title="Confirm Delete"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleDeleteWorkflow(wf.id);
                                    }}
                                    className="rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-bold text-white hover:bg-rose-500"
                                  >
                                    Del?
                                  </button>
                                  <button
                                    type="button"
                                    title="Cancel"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setConfirmDeleteWorkflowId(null);
                                    }}
                                    className="rounded bg-slate-700 px-1 py-0.5 text-[10px] text-slate-200 hover:bg-slate-600"
                                  >
                                    ✕
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    title="Move to Project"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setMovingWorkflowId((prev) => (prev === wf.id ? null : wf.id));
                                    }}
                                    className={`rounded p-0.5 ${
                                      movingWorkflowId === wf.id
                                        ? 'bg-indigo-600/30 text-indigo-300'
                                        : 'text-slate-400 hover:text-indigo-300'
                                    }`}
                                  >
                                    <FolderKanban className="h-3 w-3" />
                                  </button>
                                  <button
                                    type="button"
                                    title="Duplicate"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleDuplicateWorkflow(wf.id);
                                    }}
                                    className="rounded p-0.5 text-slate-400 hover:text-slate-50"
                                  >
                                    <Copy className="h-3 w-3" />
                                  </button>
                                  <button
                                    type="button"
                                    title="Delete"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setConfirmDeleteWorkflowId(wf.id);
                                    }}
                                    className="rounded p-0.5 text-slate-400 hover:text-rose-400"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                  </button>
                                </>
                              )}
                            </div>
                          </div>

                          {movingWorkflowId === wf.id && (
                            <div
                              onClick={(e) => e.stopPropagation()}
                              className="flex items-center gap-1 rounded-lg border border-indigo-500/40 bg-slate-950 px-2 py-1 text-[10px]"
                            >
                              <span className="shrink-0 text-slate-400">Project:</span>
                              <select
                                autoFocus
                                value={wf.projectId ?? ''}
                                onChange={(e) =>
                                  void handleMoveWorkflowToProject(
                                    wf.id,
                                    e.target.value ? e.target.value : null
                                  )
                                }
                                className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-900 px-1 py-0.5 text-[10px] text-slate-100 outline-none"
                              >
                                <option value="">Unassigned</option>
                                {projects.map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.name}
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                onClick={() => setMovingWorkflowId(null)}
                                className="rounded p-0.5 text-slate-400 hover:text-slate-50"
                              >
                                <X className="h-3 w-3" />
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Palette Search Box */}
              <div className="border-b border-slate-800 px-2.5 py-2">
                <div className="flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-950 px-2 py-1 focus-within:border-indigo-500">
                  <Search className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                  <input
                    value={paletteSearch}
                    onChange={(e) => setPaletteSearch(e.target.value)}
                    placeholder="Search nodes & components..."
                    className="min-w-0 flex-1 bg-transparent text-[11px] text-slate-100 outline-none placeholder:text-slate-500"
                  />
                  {paletteSearch && (
                    <button
                      type="button"
                      onClick={() => setPaletteSearch('')}
                      className="text-slate-500 hover:text-slate-200"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              </div>

              {/* Node & Component Palette */}
              <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-2.5">
                {(() => {
                  const q = paletteSearch.trim().toLowerCase();
                  const comps = customNodes.filter(
                    (c) =>
                      (c.kind ?? 'code') === 'composite' &&
                      c.reviewStatus !== 'rejected' &&
                      (!q ||
                        c.name.toLowerCase().includes(q) ||
                        c.description.toLowerCase().includes(q) ||
                        'component'.includes(q))
                  );
                  const codeCustoms = customNodes.filter(
                    (c) =>
                      (c.kind ?? 'code') !== 'composite' &&
                      c.reviewStatus !== 'rejected' &&
                      (!q ||
                        c.name.toLowerCase().includes(q) ||
                        c.description.toLowerCase().includes(q) ||
                        c.language.toLowerCase().includes(q))
                  );
                  const toggleCat = (id: string) =>
                    setCollapsedPaletteCats((prev) => ({ ...prev, [id]: !prev[id] }));

                  return (
                    <>
                      {/* Subgraph Boundary Nodes when editing inside a Component */}
                      {editingComponent && (
                        <div>
                          <div className="mb-1.5 flex items-center justify-between">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-cyan-300">
                              Subgraph Ports
                            </span>
                          </div>
                          <div className="space-y-1">
                            {COMPONENT_BOUNDARY_TYPES.filter(
                              (t) => !q || NODE_META[t].title.toLowerCase().includes(q) || t.includes(q)
                            ).map((type) => {
                              const meta = NODE_META[type];
                              const Icon = meta.icon;
                              return (
                                <button
                                  key={type}
                                  type="button"
                                  disabled={effectiveLocked}
                                  draggable={!effectiveLocked}
                                  onDragStart={(e) => {
                                    e.dataTransfer.setData(
                                      PALETTE_DND_MIME,
                                      JSON.stringify({ kind: 'builtin', nodeType: type })
                                    );
                                    e.dataTransfer.effectAllowed = 'move';
                                  }}
                                  onClick={() => handleAddNode(type)}
                                  title="Click to add or drag onto canvas"
                                  className="flex w-full cursor-grab items-center gap-2 rounded-lg border border-cyan-500/35 bg-cyan-950/25 px-2 py-1.5 text-left transition hover:border-cyan-400 hover:bg-slate-800/80 active:cursor-grabbing disabled:opacity-45"
                                >
                                  <div
                                    className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border ${meta.badgeBg}`}
                                  >
                                    <Icon className="h-3.5 w-3.5" />
                                  </div>
                                  <span className="truncate text-xs font-semibold text-cyan-100">
                                    {meta.title}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {/* ComfyUI-Style Reusable Components — Pinned Prominently at Top */}
                      <div>
                        <div className="mb-1.5 flex items-center justify-between">
                          <button
                            type="button"
                            onClick={() => toggleCat('components')}
                            className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-emerald-400 hover:text-emerald-300"
                          >
                            {collapsedPaletteCats.components && !q ? (
                              <ChevronRight className="h-3 w-3" />
                            ) : (
                              <ChevronDown className="h-3 w-3" />
                            )}
                            <Blocks className="h-3 w-3" /> Components ({comps.length})
                          </button>
                          <button
                            type="button"
                            onClick={() => setPageTab('custom_mcp')}
                            className="text-[10px] text-slate-400 hover:text-emerald-300"
                          >
                            + Manage
                          </button>
                        </div>
                        {(!collapsedPaletteCats.components || Boolean(q)) && (
                          <div className="space-y-1">
                            {comps.length === 0 ? (
                              <div className="rounded-lg border border-dashed border-slate-800 px-2.5 py-2 text-[10px] text-slate-500">
                                {q
                                  ? 'No matching components'
                                  : 'Select nodes (Shift+Drag) → Group into Component'}
                              </div>
                            ) : (
                              comps.map((cn) => (
                                <div
                                  key={cn.id}
                                  draggable={!effectiveLocked && Boolean(activeWorkflowId || editingComponent)}
                                  onDragStart={(e) => {
                                    if (effectiveLocked || (!activeWorkflowId && !editingComponent)) return;
                                    e.dataTransfer.setData(
                                      PALETTE_DND_MIME,
                                      JSON.stringify({ kind: 'custom', customNodeId: cn.id })
                                    );
                                    e.dataTransfer.effectAllowed = 'move';
                                  }}
                                  onClick={() => {
                                    if (!effectiveLocked && (activeWorkflowId || editingComponent)) {
                                      handleAddCustomNode(cn);
                                    }
                                  }}
                                  title="Click to add or drag onto canvas"
                                  className={`group flex w-full items-center gap-2 rounded-lg border border-emerald-500/35 bg-slate-950/85 px-2 py-1.5 text-left transition ${
                                    effectiveLocked || (!activeWorkflowId && !editingComponent)
                                      ? 'cursor-not-allowed opacity-45'
                                      : 'cursor-grab hover:border-emerald-400 hover:bg-slate-800/85 active:cursor-grabbing'
                                  }`}
                                >
                                  <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-emerald-500/40 bg-emerald-500/15 text-emerald-300">
                                    <Blocks className="h-3.5 w-3.5" />
                                  </div>
                                  <div className="min-w-0 flex-1">
                                    <div className="truncate text-[11px] font-semibold text-slate-100">
                                      {cn.name}
                                    </div>
                                    <div className="flex items-center gap-1 text-[9px] text-slate-400">
                                      <span>{cn.subGraph?.nodes.length ?? 0}n</span>
                                      <span>·</span>
                                      <span className="text-emerald-300/90">
                                        {cn.inputPorts?.length ?? 1}→{cn.outputPorts?.length ?? 1}p
                                      </span>
                                      {cn.reviewStatus === 'pending_review' && (
                                        <span className="rounded bg-amber-500/20 px-1 text-[8px] text-amber-300">
                                          Draft
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                  <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
                                    <button
                                      type="button"
                                      title="Edit Subgraph Inside"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        handleOpenComponentSubgraph(cn.id);
                                      }}
                                      className="rounded p-1 text-emerald-300 hover:bg-emerald-500/20 hover:text-emerald-100"
                                    >
                                      <Blocks className="h-3 w-3" />
                                    </button>
                                    <button
                                      type="button"
                                      title="Component Settings & Delete"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setInspectCustomNodeId(cn.id);
                                        setPageTab('custom_mcp');
                                      }}
                                      className="rounded p-1 text-slate-400 hover:bg-slate-700 hover:text-slate-50"
                                    >
                                      <Settings className="h-3 w-3" />
                                    </button>
                                  </div>
                                </div>
                              ))
                            )}
                          </div>
                        )}
                      </div>

                      {/* Collapsible Built-in Node Category Groups */}
                      {PALETTE_GROUPS.map((grp) => {
                        const visibleTypes = grp.types.filter((t) => {
                          if (!q) return true;
                          const meta = NODE_META[t];
                          return (
                            meta.title.toLowerCase().includes(q) ||
                            t.toLowerCase().includes(q) ||
                            meta.category.toLowerCase().includes(q)
                          );
                        });
                        if (visibleTypes.length === 0) return null;
                        const isCollapsed = Boolean(collapsedPaletteCats[grp.id]) && !q;
                        return (
                          <div key={grp.id}>
                            <button
                              type="button"
                              onClick={() => toggleCat(grp.id)}
                              className="mb-1.5 flex w-full items-center justify-between text-[10px] font-bold uppercase tracking-wider text-slate-400 hover:text-slate-200"
                            >
                              <span className="inline-flex items-center gap-1">
                                {isCollapsed ? (
                                  <ChevronRight className="h-3 w-3" />
                                ) : (
                                  <ChevronDown className="h-3 w-3" />
                                )}
                                {grp.label}
                              </span>
                              <span className="font-mono text-[9px] text-slate-600">
                                {visibleTypes.length}
                              </span>
                            </button>
                            {!isCollapsed && (
                              <div className="space-y-1">
                                {visibleTypes.map((type) => {
                                  const meta = NODE_META[type];
                                  const Icon = meta.icon;
                                  return (
                                    <button
                                      key={type}
                                      type="button"
                                      disabled={effectiveLocked || (!activeWorkflowId && !editingComponent)}
                                      draggable={!effectiveLocked && Boolean(activeWorkflowId || editingComponent)}
                                      onDragStart={(e) => {
                                        e.dataTransfer.setData(
                                          PALETTE_DND_MIME,
                                          JSON.stringify({ kind: 'builtin', nodeType: type })
                                        );
                                        e.dataTransfer.effectAllowed = 'move';
                                      }}
                                      onClick={() => handleAddNode(type)}
                                      title="Click to add or drag onto canvas"
                                      className="flex w-full cursor-grab items-center gap-2 rounded-lg border border-slate-800/90 bg-slate-950/70 px-2 py-1.5 text-left transition hover:border-slate-600 hover:bg-slate-800/80 active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-45"
                                    >
                                      <div
                                        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border ${meta.badgeBg}`}
                                      >
                                        <Icon className="h-3.5 w-3.5" />
                                      </div>
                                      <span className="truncate text-[11px] font-semibold text-slate-100">
                                        {meta.title}
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}

                      {/* Code Custom Nodes */}
                      {codeCustoms.length > 0 && (
                        <div>
                          <div className="mb-1.5 flex items-center justify-between">
                            <button
                              type="button"
                              onClick={() => toggleCat('code_nodes')}
                              className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-fuchsia-400 hover:text-fuchsia-300"
                            >
                              {collapsedPaletteCats.code_nodes && !q ? (
                                <ChevronRight className="h-3 w-3" />
                              ) : (
                                <ChevronDown className="h-3 w-3" />
                              )}
                              Code Nodes ({codeCustoms.length})
                            </button>
                            <button
                              type="button"
                              onClick={() => setPageTab('custom_mcp')}
                              className="text-[10px] text-slate-400 hover:text-fuchsia-300"
                            >
                              Manage
                            </button>
                          </div>
                          {(!collapsedPaletteCats.code_nodes || Boolean(q)) && (
                            <div className="space-y-1">
                              {codeCustoms.map((cn) => (
                                <div
                                  key={cn.id}
                                  draggable={!effectiveLocked && Boolean(activeWorkflowId || editingComponent)}
                                  onDragStart={(e) => {
                                    if (effectiveLocked || (!activeWorkflowId && !editingComponent)) return;
                                    e.dataTransfer.setData(
                                      PALETTE_DND_MIME,
                                      JSON.stringify({ kind: 'custom', customNodeId: cn.id })
                                    );
                                    e.dataTransfer.effectAllowed = 'move';
                                  }}
                                  onClick={() => {
                                    if (!effectiveLocked && (activeWorkflowId || editingComponent)) {
                                      handleAddCustomNode(cn);
                                    }
                                  }}
                                  title="Click to add or drag onto canvas"
                                  className={`group flex w-full items-center gap-2 rounded-lg border border-fuchsia-500/30 bg-slate-950/70 px-2 py-1.5 text-left transition ${
                                    effectiveLocked || (!activeWorkflowId && !editingComponent)
                                      ? 'cursor-not-allowed opacity-45'
                                      : 'cursor-grab hover:border-fuchsia-400 hover:bg-slate-800/80 active:cursor-grabbing'
                                  }`}
                                >
                                  <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-fuchsia-500/40 bg-fuchsia-500/15 text-fuchsia-300">
                                    <Puzzle className="h-3.5 w-3.5" />
                                  </div>
                                  <div className="min-w-0 flex-1">
                                    <div className="truncate text-[11px] font-semibold text-slate-100">
                                      {cn.name}
                                    </div>
                                    <div className="flex items-center gap-1 text-[9px] text-slate-400">
                                      <span>{cn.language === 'python' ? 'PY' : 'JS'}</span>
                                      {cn.reviewStatus === 'pending_review' && (
                                        <span className="rounded bg-amber-500/20 px-1 text-[8px] text-amber-300">
                                          Draft
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                  <button
                                    type="button"
                                    title="Edit Code Node"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setInspectCustomNodeId(cn.id);
                                      setPageTab('custom_mcp');
                                    }}
                                    className="hidden shrink-0 rounded p-1 text-slate-400 hover:bg-slate-700 hover:text-slate-50 group-hover:flex"
                                  >
                                    <Settings className="h-3 w-3" />
                                  </button>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>
            </aside>
          )}

          {/* Center Canvas + Bottom Live Execution Drawer */}
          <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
            {/* Tier-2 Context Header: Subgraph Breadcrumb Bar OR Slim Workflow Header Bar */}
            {editingComponent ? (
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-emerald-500/40 bg-gradient-to-r from-emerald-950/90 via-slate-900 to-cyan-950/80 px-3 py-1.5 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  {sidebarCollapsed && (
                    <button
                      type="button"
                      onClick={toggleSidebar}
                      title="Expand Sidebar"
                      className="rounded-md border border-slate-700 bg-slate-900 p-1 text-slate-300 hover:border-slate-500 hover:text-slate-50"
                    >
                      <PanelLeftOpen className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleExitComponentSubgraph(componentStack.length)}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] font-medium text-slate-200 hover:border-slate-500 hover:text-slate-50"
                  >
                    <ArrowLeft className="h-3 w-3" /> {workflowName || 'Workflow'}
                  </button>
                  {componentStack.map((frame, idx) => {
                    const isLast = idx === componentStack.length - 1;
                    return (
                      <div key={frame.component.id} className="flex items-center gap-1">
                        <ChevronRight className="h-3.5 w-3.5 text-slate-500" />
                        <button
                          type="button"
                          disabled={isLast}
                          onClick={() =>
                            void handleExitComponentSubgraph(componentStack.length - 1 - idx)
                          }
                          className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-bold ${
                            isLast
                              ? 'border border-emerald-400/50 bg-emerald-500/20 text-emerald-200'
                              : 'text-slate-300 hover:bg-slate-800 hover:text-slate-50'
                          }`}
                        >
                          <Blocks className="h-3 w-3 text-emerald-400" />
                          {frame.component.name}
                        </button>
                      </div>
                    );
                  })}
                  <span className="ml-2 hidden text-[10px] text-slate-400 xl:inline">
                    Subgraph Editor · ลากวางโหนดย่อยและเชื่อมเข้า Component Output ได้เลย
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={testingComponent}
                    onClick={() => void handleTestEditingComponent(true)}
                    className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-50"
                  >
                    <Eye className="h-3 w-3" /> Dry-Run
                  </button>
                  <button
                    type="button"
                    disabled={testingComponent}
                    onClick={() => void handleTestEditingComponent(false)}
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
                  >
                    {testingComponent ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Play className="h-3 w-3" />
                    )}
                    Test ({activeEnv === 'PROD' ? 'DEV' : activeEnv})
                  </button>
                  <button
                    type="button"
                    disabled={saving || effectiveLocked}
                    onClick={() => void handleSaveEditingComponent(false)}
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1 text-[11px] font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    <Save className="h-3 w-3" /> Save Component
                    {dirty && <span className="h-1.5 w-1.5 rounded-full bg-amber-300" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleExitComponentSubgraph(1)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-semibold text-slate-200 hover:bg-slate-700"
                  >
                    ← Back
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-slate-800/90 bg-slate-900/60 px-3 text-xs">
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  {sidebarCollapsed && (
                    <button
                      type="button"
                      onClick={toggleSidebar}
                      title="Expand Sidebar"
                      className="rounded-md border border-slate-700 bg-slate-800/90 p-1 text-slate-300 hover:border-slate-500 hover:text-slate-50"
                    >
                      <PanelLeftOpen className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {activeWorkflowId ? (
                    <>
                      <input
                        value={workflowName}
                        disabled={effectiveLocked}
                        onChange={(e) => {
                          setWorkflowName(e.target.value);
                          setDirty(true);
                        }}
                        title="Click to rename workflow"
                        className="min-w-[140px] max-w-sm flex-1 truncate rounded-md border border-transparent bg-transparent px-2 py-0.5 text-xs font-bold text-slate-50 outline-none transition hover:border-slate-700 hover:bg-slate-950/60 focus:border-indigo-500 focus:bg-slate-950 disabled:cursor-default disabled:hover:border-transparent"
                      />
                      {(() => {
                        const wfProj = activeWorkflowObj?.projectId
                          ? projectById.get(activeWorkflowObj.projectId)
                          : undefined;
                        const style = wfProj ? getProjectColorStyle(wfProj.color) : null;
                        return (
                          <div
                            className={`hidden shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold md:inline-flex ${
                              style
                                ? style.badge
                                : 'border-slate-800 bg-slate-950 text-slate-400'
                            }`}
                          >
                            {style ? (
                              <span className={`h-1.5 w-1.5 rounded-full ${style.dot}`} />
                            ) : (
                              <FolderKanban className="h-2.5 w-2.5 text-slate-500" />
                            )}
                            <select
                              value={activeWorkflowObj?.projectId ?? ''}
                              disabled={effectiveLocked}
                              onChange={(e) =>
                                void handleMoveWorkflowToProject(
                                  activeWorkflowId,
                                  e.target.value ? e.target.value : null
                                )
                              }
                              title="Assign workflow to Project"
                              className="max-w-[130px] bg-transparent outline-none disabled:cursor-default"
                            >
                              <option value="" className="bg-slate-900 text-slate-300">
                                Unassigned
                              </option>
                              {projects.map((p) => (
                                <option key={p.id} value={p.id} className="bg-slate-900 text-slate-100">
                                  {p.name}
                                </option>
                              ))}
                            </select>
                          </div>
                        );
                      })()}
                      <span className="hidden shrink-0 rounded-full border border-slate-800 bg-slate-950 px-2 py-0.5 font-mono text-[10px] text-slate-400 sm:inline">
                        {nodes.length} nodes
                      </span>
                      {dirty && (
                        <span className="shrink-0 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                          Unsaved
                        </span>
                      )}
                    </>
                  ) : (
                    <span className="text-slate-500">Select or create a workflow</span>
                  )}
                </div>

                {activeWorkflowId && (
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setShowAllNotesOnCanvas((prev) => {
                          const next = !prev;
                          try {
                            localStorage.setItem('api_ops_show_all_notes', String(next));
                          } catch {
                            // ignore
                          }
                          return next;
                        });
                      }}
                      title="Toggle Node Notes visibility across the entire canvas"
                      className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
                        showAllNotesOnCanvas
                          ? 'border-sky-500/50 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25'
                          : 'border-slate-800 bg-slate-950/80 text-slate-300 hover:border-slate-700 hover:bg-slate-800 hover:text-slate-50'
                      }`}
                    >
                      <MessageSquare className="h-3 w-3 text-sky-400" />
                      Notes
                    </button>
                    {workflowDrafts.some((d) => d.status === 'pending_review') && (
                      <button
                        type="button"
                        onClick={() => (watchAiDraftId ? setWatchAiDraftId(null) : handleStartWatchAi())}
                        title="Watch AI: overlay the latest pending AI draft on the canvas (read-only, updates live)"
                        className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold transition ${
                          watchAiDraftId
                            ? 'border-violet-400/70 bg-violet-500/30 text-violet-100 hover:bg-violet-500/40'
                            : 'border-violet-500/50 bg-violet-500/10 text-violet-200 hover:bg-violet-500/20'
                        }`}
                      >
                        <Eye className="h-3 w-3 text-violet-300" />
                        {watchAiDraftId ? 'Watching' : 'Watch AI'}
                        <span className="rounded-full bg-violet-400 px-1.5 font-mono text-[9.5px] font-bold text-slate-950">
                          {workflowDrafts.filter((d) => d.status === 'pending_review').length}
                        </span>
                      </button>
                    )}
                    {workflowDrafts.length > 0 && (() => {
                      const pendingCount = workflowDrafts.filter(
                        (d) => d.status === 'pending_review' || d.status === 'needs_re_review'
                      ).length;
                      return (
                        <button
                          type="button"
                          onClick={() => {
                            setActiveReviewDraftId(workflowDrafts[0]?.id ?? null);
                            setShowReviewChangesModal(true);
                          }}
                          title="Review AI Changes (Canvas Diff, Zero-HTTP Evidence Trace & Decision History)"
                          className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold transition ${
                            pendingCount > 0
                              ? 'border-amber-500/60 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30'
                              : 'border-slate-800 bg-slate-950/80 text-slate-300 hover:border-slate-700 hover:bg-slate-800 hover:text-slate-50'
                          }`}
                        >
                          <Bot className="h-3 w-3 text-amber-400" />
                          Review AI
                          <span
                            className={`rounded-full px-1.5 py-0.2 font-mono text-[9.5px] font-bold ${
                              pendingCount > 0
                                ? 'bg-amber-400 text-slate-950'
                                : 'bg-slate-800 text-slate-300'
                            }`}
                          >
                            {pendingCount > 0 ? pendingCount : workflowDrafts.length}
                          </span>
                        </button>
                      );
                    })()}
                    <button
                      type="button"
                      onClick={() => setShowHistoryModal(true)}
                      title="Version History, Diff & Rollback"
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-950/80 px-2 py-1 text-[11px] font-medium text-slate-300 hover:border-slate-700 hover:bg-slate-800 hover:text-slate-50"
                    >
                      <GitBranch className="h-3 w-3 text-indigo-400" />
                      Versions
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowAutomationModal(true)}
                      title="Cron Schedule, Incoming Webhook & Notifications"
                      className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
                        activeWorkflowObj?.scheduleEnabled || activeWorkflowObj?.webhookEnabled
                          ? 'border-amber-500/50 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                          : 'border-slate-800 bg-slate-950/80 text-slate-300 hover:border-slate-700 hover:bg-slate-800 hover:text-slate-50'
                      }`}
                    >
                      <Clock className="h-3 w-3 text-amber-400" />
                      Triggers
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggleLock()}
                      disabled={authEnabled && currentUser?.role === 'operator'}
                      title={effectiveLocked ? 'Unlock Canvas (Builder Mode)' : 'Lock Canvas (Run-Only Mode)'}
                      className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition disabled:opacity-60 ${
                        effectiveLocked
                          ? 'border-amber-500/50 bg-amber-500/15 text-amber-200'
                          : 'border-slate-800 bg-slate-950/80 text-slate-300 hover:border-slate-700 hover:bg-slate-800'
                      }`}
                    >
                      {effectiveLocked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
                      {effectiveLocked ? 'Run-Only' : 'Builder'}
                    </button>
                    <div className="mx-0.5 h-4 w-px bg-slate-800" />
                    <button
                      type="button"
                      title="Import Workflow JSON"
                      onClick={() => setShowImportModal(true)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-950/80 px-2 py-1 text-[11px] text-emerald-300 hover:border-slate-700 hover:bg-slate-800"
                    >
                      <FileUp className="h-3 w-3" />
                      <span className="hidden xl:inline">Import</span>
                    </button>
                    <button
                      type="button"
                      title="Export Workflow JSON"
                      onClick={async () => {
                        if (dirty) {
                          const saved = await handleSaveWorkflow(true);
                          if (!saved && !editingComponent) return;
                        }
                        setShowExportModal(true);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-950/80 px-2 py-1 text-[11px] text-sky-300 hover:border-slate-700 hover:bg-slate-800"
                    >
                      <Download className="h-3 w-3" />
                      <span className="hidden xl:inline">Export</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            <div
              ref={canvasWrapRef}
              onMouseMove={(e) => {
                lastPointerRef.current = { x: e.clientX, y: e.clientY };
              }}
              onDragOver={(e) => {
                if (
                  !effectiveLocked &&
                  (activeWorkflowId || editingComponent) &&
                  e.dataTransfer.types.includes(PALETTE_DND_MIME)
                ) {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (!isDraggingFromPalette) setIsDraggingFromPalette(true);
                }
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as globalThis.Node | null)) {
                  setIsDraggingFromPalette(false);
                }
              }}
              onDrop={handleCanvasDrop}
              className={`relative min-h-0 flex-1 transition-shadow ${
                isDraggingFromPalette ? 'ring-2 ring-inset ring-indigo-500/70' : ''
              }`}
            >
              {isDraggingFromPalette && (
                <div className="pointer-events-none absolute inset-x-0 top-14 z-30 flex justify-center">
                  <span className="rounded-full border border-indigo-400/60 bg-indigo-950/90 px-3.5 py-1 text-xs font-semibold text-indigo-200 shadow-lg backdrop-blur">
                    Drop anywhere on canvas to place node
                  </span>
                </div>
              )}
              {/* Floating Live Execution HUD Pill */}
              {activeHud && (
                <div
                  className={`pointer-events-none absolute left-1/2 top-3 z-20 flex -translate-x-1/2 items-center gap-2.5 rounded-full border px-4 py-1.5 text-xs shadow-2xl backdrop-blur-md transition-all ${
                    activeHud.status === 'running'
                      ? 'border-sky-400/60 bg-slate-900/90 text-sky-100 shadow-sky-500/20'
                      : activeHud.status === 'failed'
                        ? 'border-rose-500/60 bg-rose-950/90 text-rose-100'
                        : 'border-emerald-500/50 bg-slate-900/90 text-emerald-100'
                  }`}
                >
                  <span
                    className={`h-2 w-2 rounded-full ${
                      activeHud.status === 'running'
                        ? 'animate-ping bg-sky-400'
                        : activeHud.status === 'failed'
                          ? 'bg-rose-400'
                          : 'bg-emerald-400'
                    }`}
                  />
                  {activeHud.triggerType && activeHud.triggerType !== 'manual' && (
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                        activeHud.triggerType === 'mcp'
                          ? 'bg-fuchsia-500/25 text-fuchsia-200'
                          : activeHud.triggerType === 'schedule'
                            ? 'bg-amber-500/25 text-amber-200'
                            : 'bg-cyan-500/25 text-cyan-200'
                      }`}
                    >
                      {activeHud.triggerType === 'mcp'
                        ? 'MCP'
                        : activeHud.triggerType === 'schedule'
                          ? 'CRON'
                          : 'WEBHOOK'}
                    </span>
                  )}
                  {activeHud.rowText && (
                    <span className="rounded-full bg-amber-500/20 px-2 py-0.5 font-mono text-[10px] font-bold text-amber-300">
                      {activeHud.rowText}
                    </span>
                  )}
                  <span className="font-semibold">{activeHud.nodeLabel}</span>
                  {activeHud.dataPreview && (
                    <span className="max-w-xs truncate font-mono text-[11px] text-slate-300">
                      · {activeHud.dataPreview}
                    </span>
                  )}
                </div>
              )}

              {watchAi.watching && watchAi.overlay && watchAi.followedDraft && (
                <WatchAiCanvas
                  overlay={watchAi.overlay}
                  draft={watchAi.followedDraft}
                  pulseIds={watchAi.pulseIds}
                  fitToken={watchAi.fitToken}
                  nodeTypes={nodeTypes}
                  pendingDrafts={workflowDrafts.filter((d) => d.status === 'pending_review')}
                  onSelectDraft={(id) => setWatchAiDraftId(id)}
                  onNodeClick={(nodeId) => {
                    setActiveReviewDraftId(watchAi.followedDraft?.id ?? null);
                    setReviewInitialNodeId(nodeId);
                    setShowReviewChangesModal(true);
                  }}
                  onReview={() => {
                    setActiveReviewDraftId(watchAi.followedDraft?.id ?? null);
                    setReviewInitialNodeId(null);
                    setShowReviewChangesModal(true);
                  }}
                  onStop={() => setWatchAiDraftId(null)}
                />
              )}

              <ReactFlow
                nodes={renderedNodes}
                edges={renderedEdges}
                nodeTypes={nodeTypes}
                onInit={(inst) => {
                  rfInstanceRef.current = inst;
                }}
                onNodesChange={(changes) => {
                  const filtered = changes.filter((c) => {
                    if (c.type !== 'remove') return true;
                    const target = nodesRef.current.find((n) => n.id === c.id);
                    if (
                      target?.data.nodeType === 'sticky_note' &&
                      Boolean((target.data.config as Partial<StickyNoteConfig>)?.pinned)
                    ) {
                      showToast('Pinned note cannot be deleted — unlock it first', 'warning');
                      return false;
                    }
                    return true;
                  });
                  if (filtered.length === 0) return;
                  if (filtered.some((c) => c.type === 'remove')) {
                    if (effectiveLocked) return;
                    pushUndoSnapshot();
                  }
                  onNodesChange(filtered);
                  if (filtered.some((c) => c.type === 'position' || c.type === 'remove')) {
                    setDirty(true);
                  }
                }}
                onNodeDragStart={(event, draggedNode) => {
                  setContextMenuState(null);
                  setQuickAddState(null);
                  if (!effectiveLocked) pushUndoSnapshot();
                  const altPressed = Boolean((event as MouseEvent | undefined)?.altKey);
                  if (
                    !altPressed &&
                    draggedNode.data.nodeType === 'sticky_note' &&
                    (draggedNode.data.config as Partial<StickyNoteConfig>)?.variant === 'section' &&
                    !(draggedNode.data.config as Partial<StickyNoteConfig>)?.collapsed
                  ) {
                    const secBox = getNodeBoxForSection(draggedNode);
                    const childIds = nodesRef.current
                      .filter((other) => {
                        if (other.id === draggedNode.id) return false;
                        if (
                          other.data.nodeType === 'sticky_note' &&
                          ((other.data.config as Partial<StickyNoteConfig>)?.variant === 'section' ||
                            Boolean((other.data.config as Partial<StickyNoteConfig>)?.pinned))
                        ) {
                          return false;
                        }
                        const ob = getNodeBoxForSection(other);
                        const cx = ob.x + ob.w / 2;
                        const cy = ob.y + ob.h / 2;
                        return (
                          cx >= secBox.x &&
                          cx <= secBox.x + secBox.w &&
                          cy >= secBox.y &&
                          cy <= secBox.y + secBox.h
                        );
                      })
                      .map((n) => n.id);
                    sectionDragRef.current = {
                      sectionId: draggedNode.id,
                      lastX: draggedNode.position.x,
                      lastY: draggedNode.position.y,
                      childIds,
                    };
                  } else {
                    sectionDragRef.current = null;
                  }
                }}
                onNodeDrag={(_event, draggedNode) => {
                  const drag = sectionDragRef.current;
                  if (!drag || drag.sectionId !== draggedNode.id || drag.childIds.length === 0) {
                    return;
                  }
                  const dx = draggedNode.position.x - drag.lastX;
                  const dy = draggedNode.position.y - drag.lastY;
                  if (dx === 0 && dy === 0) return;
                  drag.lastX = draggedNode.position.x;
                  drag.lastY = draggedNode.position.y;
                  const childSet = new Set(drag.childIds);
                  setNodes((prev) =>
                    prev.map((n) =>
                      childSet.has(n.id)
                        ? {
                            ...n,
                            position: { x: n.position.x + dx, y: n.position.y + dy },
                          }
                        : n
                    )
                  );
                }}
                onNodeDragStop={() => {
                  sectionDragRef.current = null;
                }}
                onEdgesChange={(changes) => {
                  if (effectiveLocked && changes.some((c) => c.type === 'remove')) return;
                  if (changes.some((c) => c.type === 'remove')) pushUndoSnapshot();
                  onEdgesChange(changes);
                  if (changes.some((c) => c.type === 'remove')) setDirty(true);
                }}
                onConnectStart={(_event, params: OnConnectStartParams) => {
                  connectSucceededRef.current = false;
                  if (params.nodeId && params.handleType) {
                    pendingConnectRef.current = {
                      nodeId: params.nodeId,
                      handleId: params.handleId,
                      handleType: params.handleType,
                    };
                  }
                }}
                onConnect={handleConnect}
                onConnectEnd={(event, connectionState) => {
                  const pending = pendingConnectRef.current;
                  pendingConnectRef.current = null;
                  if (
                    effectiveLocked ||
                    connectSucceededRef.current ||
                    connectionState?.isValid ||
                    !pending ||
                    (!activeWorkflowId && !editingComponent)
                  ) {
                    return;
                  }
                  const targetEl = event.target as HTMLElement | null;
                  // Trigger quick-add when dropping a wire on empty canvas space
                  if (targetEl && !targetEl.closest('.react-flow__pane')) {
                    return;
                  }
                  const pt =
                    'changedTouches' in event && event.changedTouches.length > 0
                      ? event.changedTouches[0]
                      : (event as MouseEvent);
                  const screenPos = { x: pt.clientX, y: pt.clientY };
                  const flowPos =
                    rfInstanceRef.current?.screenToFlowPosition(screenPos) ?? { x: 300, y: 200 };
                  const srcNode = nodesRef.current.find((n) => n.id === pending.nodeId);
                  setContextMenuState(null);
                  setQuickAddState({
                    screenPos,
                    flowPos,
                    pendingWire: {
                      nodeId: pending.nodeId,
                      nodeLabel: srcNode?.data.label ?? pending.nodeId,
                      handleId: pending.handleId,
                      handleType: pending.handleType,
                    },
                  });
                }}
                onNodeClick={(_e, node) => {
                  setContextMenuState(null);
                  setQuickAddState(null);
                  setSelectedNodeId(node.id);
                }}
                onNodeDoubleClick={(_e, node) => {
                  if (node.data.nodeType === 'custom_node') {
                    const cnId = String(
                      (node.data.config as { customNodeId?: string })?.customNodeId ?? ''
                    );
                    const def = customNodeById.get(cnId);
                    if (def?.kind === 'composite') {
                      handleOpenComponentSubgraph(def.id);
                    }
                  } else if (node.data.nodeType === 'sql_query') {
                    setSqlModalNodeId(node.id);
                  }
                }}
                onPaneClick={(e) => {
                  setContextMenuState(null);
                  setQuickAddState(null);
                  setSelectedNodeId(null);
                  if (effectiveLocked || (!activeWorkflowId && !editingComponent)) return;
                  const now = Date.now();
                  const prev = lastPaneClickRef.current;
                  const dist = Math.hypot(e.clientX - prev.x, e.clientY - prev.y);
                  if (now - prev.time < 320 && dist < 14) {
                    lastPaneClickRef.current = { time: 0, x: 0, y: 0 };
                    const screenPos = { x: e.clientX, y: e.clientY };
                    const flowPos =
                      rfInstanceRef.current?.screenToFlowPosition(screenPos) ?? { x: 260, y: 180 };
                    setQuickAddState({ screenPos, flowPos });
                  } else {
                    lastPaneClickRef.current = { time: now, x: e.clientX, y: e.clientY };
                  }
                }}
                onPaneContextMenu={(e) => {
                  e.preventDefault();
                  setQuickAddState(null);
                  const screenPos = { x: e.clientX, y: e.clientY };
                  const flowPos =
                    rfInstanceRef.current?.screenToFlowPosition(screenPos) ?? { x: 240, y: 180 };
                  setContextMenuState({
                    screenPos,
                    target: { kind: 'pane', flowPos },
                  });
                }}
                onNodeContextMenu={(e, node) => {
                  e.preventDefault();
                  setQuickAddState(null);
                  setSelectedNodeId(node.id);
                  setContextMenuState({
                    screenPos: { x: e.clientX, y: e.clientY },
                    target: { kind: 'node', nodeId: node.id },
                  });
                }}
                onSelectionContextMenu={(e, selNodes) => {
                  e.preventDefault();
                  setQuickAddState(null);
                  setContextMenuState({
                    screenPos: { x: e.clientX, y: e.clientY },
                    target: { kind: 'selection', nodeIds: selNodes.map((n) => n.id) },
                  });
                }}
                onEdgeContextMenu={(e, edge) => {
                  e.preventDefault();
                  setQuickAddState(null);
                  const screenPos = { x: e.clientX, y: e.clientY };
                  const flowPos =
                    rfInstanceRef.current?.screenToFlowPosition(screenPos) ?? { x: 260, y: 180 };
                  setContextMenuState({
                    screenPos,
                    target: { kind: 'edge', edgeId: edge.id, flowPos },
                  });
                }}
                onMoveStart={() => {
                  setContextMenuState(null);
                }}
                deleteKeyCode={effectiveLocked ? null : ['Delete', 'Backspace']}
                minZoom={0.15}
                maxZoom={1.75}
                fitView
                fitViewOptions={{ padding: 0.18 }}
                colorMode={themeTokens.mode}
              >
                {themeTokens.canvas.gridVariant !== 'none' && (
                  <Background
                    variant={canvasBgVariant}
                    gap={20}
                    size={1}
                    color={themeTokens.canvas.gridDot}
                  />
                )}
                <LoopBoundaryLayer
                  scopes={loopScopes}
                  nodeRuntime={nodeRuntime}
                  visible={showLoopBoundaries}
                />
                <Panel position="top-left" className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={effectiveLocked || (!activeWorkflowId && !editingComponent)}
                    onClick={() => {
                      const rect = canvasWrapRef.current?.getBoundingClientRect();
                      const screenPos = rect
                        ? { x: rect.left + Math.min(340, rect.width / 2), y: rect.top + 80 }
                        : { x: 360, y: 140 };
                      const flowPos =
                        rfInstanceRef.current?.screenToFlowPosition({
                          x: rect ? rect.left + rect.width / 2 : 600,
                          y: rect ? rect.top + rect.height / 2 : 340,
                        }) ?? { x: 260, y: 180 };
                      setContextMenuState(null);
                      setQuickAddState({ screenPos, flowPos });
                    }}
                    title="Quick-Add Node or Component (Space or Double-Click Canvas)"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/50 bg-emerald-600/20 px-2.5 py-1.5 text-xs font-semibold text-emerald-200 shadow-lg backdrop-blur transition hover:border-emerald-400 hover:bg-emerald-600/35 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add
                    <span className="rounded bg-slate-900/80 px-1 py-0.2 font-mono text-[9px] text-emerald-300/90">
                      Space
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={effectiveLocked || historyCounts.past === 0}
                    onClick={handleUndo}
                    title="Undo (Ctrl+Z)"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900/95 px-2 py-1.5 text-xs font-medium text-slate-300 shadow-lg backdrop-blur transition hover:border-slate-500 hover:text-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Undo2 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={effectiveLocked || historyCounts.future === 0}
                    onClick={handleRedo}
                    title="Redo (Ctrl+Y / Ctrl+Shift+Z)"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900/95 px-2 py-1.5 text-xs font-medium text-slate-300 shadow-lg backdrop-blur transition hover:border-slate-500 hover:text-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Redo2 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={effectiveLocked || nodes.length === 0}
                    onClick={handleAutoLayout}
                    title="จัดระเบียบตำแหน่ง Node อัตโนมัติ (Shift+L)"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/45 bg-slate-900/95 px-2.5 py-1.5 text-xs font-semibold text-indigo-200 shadow-lg backdrop-blur transition hover:border-indigo-400 hover:bg-indigo-500/20 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <LayoutGrid className="h-3.5 w-3.5 text-indigo-400" />
                    Auto Layout
                  </button>
                  <button
                    type="button"
                    onClick={() => rfInstanceRef.current?.fitView({ padding: 0.16, duration: 300 })}
                    title="Fit all nodes into view"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900/95 px-2.5 py-1.5 text-xs font-medium text-slate-300 shadow-lg backdrop-blur transition hover:border-slate-500 hover:text-slate-50"
                  >
                    <Maximize2 className="h-3.5 w-3.5 text-slate-400" />
                    Fit
                  </button>
                  {loopScopes.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowLoopBoundaries((v) => !v)}
                      title="Toggle Loop Boundary Frames"
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold shadow-lg backdrop-blur transition ${
                        showLoopBoundaries
                          ? 'border-amber-400/50 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                          : 'border-slate-700 bg-slate-900/95 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <Repeat className="h-3.5 w-3.5" />
                      Loop Box ({loopScopes.length})
                    </button>
                  )}
                  {selectedGroupableNodes.length >= 2 && !effectiveLocked && (
                    <button
                      type="button"
                      onClick={() => setShowGroupModal(true)}
                      title="รวมโหนดที่เลือก (Shift+Click / Box Select) เป็น Reusable Component แบบ ComfyUI"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/60 bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white shadow-lg shadow-emerald-900/40 transition hover:bg-emerald-500"
                    >
                      <Blocks className="h-3.5 w-3.5" />
                      Group into Component ({selectedGroupableNodes.length})
                    </button>
                  )}
                  {validationIssues.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        const first = validationIssues[0];
                        if (first) {
                          setSelectedNodeId(first.nodeId);
                          showToast(first.message);
                        }
                      }}
                      title={validationIssues.map((i) => `• ${i.message}`).join('\n')}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-bold shadow-lg backdrop-blur transition ${
                        validationIssues.some((i) => i.severity === 'error')
                          ? 'border-rose-500/60 bg-rose-950/90 text-rose-200 hover:bg-rose-900'
                          : 'border-amber-500/60 bg-amber-950/90 text-amber-200 hover:bg-amber-900'
                      }`}
                    >
                      <AlertTriangle className="h-3.5 w-3.5" />
                      {validationIssues.length} Pre-Flight {validationIssues.length === 1 ? 'Issue' : 'Issues'}
                    </button>
                  )}
                </Panel>
                <Controls />
                {!effectiveLocked && (activeWorkflowId || editingComponent) && (
                  <Panel
                    position="bottom-center"
                    className="pointer-events-none hidden select-none items-center gap-2 rounded-full border border-slate-800/90 bg-slate-900/75 px-3 py-1 text-[10px] text-slate-400 backdrop-blur lg:flex"
                  >
                    <span>
                      <strong className="text-slate-300">2x Click / Space</strong> Quick Add
                    </span>
                    <span className="text-slate-600">·</span>
                    <span>
                      <strong className="text-slate-300">Drop Wire</strong> Auto-Connect
                    </span>
                    <span className="text-slate-600">·</span>
                    <span>
                      <strong className="text-slate-300">Right-Click</strong> Menu
                    </span>
                    <span className="text-slate-600">·</span>
                    <span>
                      <strong className="text-slate-300">Shift + Drag</strong> Group Component
                    </span>
                  </Panel>
                )}
                <MiniMap
                  maskColor={themeTokens.canvas.minimapMask}
                  nodeColor={(n) => {
                    const nd = n.data as CanvasNodeData;
                    const t = nd?.nodeType;
                    if (t === 'sticky_note') {
                      const isSec = (nd.config as Partial<StickyNoteConfig>)?.variant === 'section';
                      return isSec ? 'rgba(148, 163, 184, 0.22)' : '#fbbf24';
                    }
                    if (t === 'excel_input' || t === 'manual_form') return '#34d399';
                    if (t === 'field_mapper' || t === 'set_fields') return '#a78bfa';
                    if (t === 'sql_query') return '#22d3ee';
                    if (t === 'code') return '#eab308';
                    if (t === 'custom_node') return '#e879f9';
                    if (t === 'loop' || t === 'if_condition' || t === 'switch') return '#fbbf24';
                    if (t === 'http_request') return '#38bdf8';
                    if (t === 'db_operation') return '#10b981';
                    if (t === 'component_input' || t === 'component_output') return '#22d3ee';
                    return '#f472b6';
                  }}
                />
              </ReactFlow>
            </div>

            <ExecutionDrawer
              execution={currentExecution}
              items={liveItems}
              itemsPaging={
                liveItemsPaging && currentExecution && liveItemsPaging.executionId === currentExecution.id
                  ? {
                      ...liveItemsPaging,
                      onLoadMore: () =>
                        void loadDrawerItemsPage(
                          liveItemsPaging.executionId,
                          liveItemsPaging.statusFilter,
                          liveItems.length
                        ),
                      onStatusFilterChange: (filter) =>
                        void loadDrawerItemsPage(liveItemsPaging.executionId, filter, 0),
                    }
                  : null
              }
              traceEvents={traceEvents}
              isRunning={isRunning}
              onStop={() => void handleStop()}
              onResumePaused={(execId) => void handleResumePaused(execId)}
              onTestFirstRow={() => void requestRun('test_first_row')}
              onRunFull={() => void requestRun('full')}
              onRetryFailed={(execId) => void requestRun('retry_failed', { parentExecutionId: execId })}
              onResumeIncomplete={(execId) =>
                void requestRun('resume_incomplete', { parentExecutionId: execId })
              }
              onItemEdited={(itemId, newPayload) => {
                setLiveItems((prev) =>
                  prev.map((it) => (it.id === itemId ? { ...it, mappedPayload: newPayload } : it))
                );
                showToast('Row payload updated — click Retry Failed to re-run');
              }}
              onSaveItemToWiki={(prefill) => setSaveToWikiPrefill(prefill)}
            />
          </main>

          {/* Right Node Inspector */}
          {selectedNode && (
            <NodeInspector
              workflowId={editingComponent ? null : activeWorkflowId}
              nodeId={selectedNode.id}
              nodeNumber={nodeNumberById[selectedNode.id]}
              nodeType={selectedNode.data.nodeType}
              label={selectedNode.data.label}
              activeEnv={activeEnv}
              disabled={selectedNode.data.disabled}
              pinnedOutput={selectedNode.data.pinnedOutput}
              note={selectedNode.data.note ?? ''}
              showNoteOnCanvas={Boolean(selectedNode.data.showNoteOnCanvas)}
              nodeComments={workflowComments.filter((c) => c.nodeId === selectedNode.id)}
              openNotesToken={openNotesToken}
              canEditNote={!effectiveLocked}
              canComment={true}
              canDeleteComment={!authEnabled || currentUser?.role !== 'operator'}
              validationIssues={issuesByNodeId[selectedNode.id] ?? []}
              config={selectedNode.data.config}
              lastOutput={nodeOutputs[selectedNode.id]}
              lastOutputCapped={Boolean(cappedNodeOutputs[selectedNode.id])}
              lastOutputFullBytes={cappedNodeOutputs[selectedNode.id]?.outputFullBytes}
              loadingFullOutput={Boolean(cappedNodeOutputs[selectedNode.id]?.loading)}
              onLoadFullOutput={
                cappedNodeOutputs[selectedNode.id]
                  ? () => ensureFullNodeOutput(selectedNode.id)
                  : undefined
              }
              runtime={nodeRuntime[selectedNode.id]}
              connections={connections}
              customNodes={customNodes}
              upstreamAnalysis={upstreamAnalysis}
              mapperSourceTables={selectedMapperSourceTables}
              onRemoveMapperPort={(portId) => handleRemoveMapperPort(selectedNode.id, portId)}
              sqlSourceTables={selectedSqlSourceTables}
              onRemoveSqlPort={(portId) => handleRemoveSqlPort(selectedNode.id, portId)}
              editingComponentPorts={
                editingComponent
                  ? {
                      inputPorts: editingComponent.inputPorts,
                      outputPorts: editingComponent.outputPorts,
                    }
                  : null
              }
              isLocked={effectiveLocked}
              onChangeLabel={(label) => {
                setNodes((prev) =>
                  prev.map((n) =>
                    n.id === selectedNode.id ? { ...n, data: { ...n.data, label } } : n
                  )
                );
                setDirty(true);
              }}
              onChangeConfig={(config) => {
                setNodes((prev) =>
                  prev.map((n) =>
                    n.id === selectedNode.id ? { ...n, data: { ...n.data, config } } : n
                  )
                );
                setDirty(true);
              }}
              onChangeNote={(nextNote, nextShow) => {
                setNodes((prev) =>
                  prev.map((n) =>
                    n.id === selectedNode.id
                      ? { ...n, data: { ...n.data, note: nextNote, showNoteOnCanvas: nextShow } }
                      : n
                  )
                );
                setDirty(true);
              }}
              onCommentsChanged={() => void refreshWorkflowComments(activeWorkflowId)}
              onOpenWikiPeek={(pageId) => setWikiPeekPageId(pageId)}
              onOpenWikiPicker={() => setWikiPickerNodeId(selectedNode.id)}
              onSaveHttpNodeToWiki={() => {
                const cfg = selectedNode.data.config as Partial<HttpRequestConfig>;
                const method = (cfg.method ?? 'POST') as WikiHttpMethod;
                const reqSample =
                  cfg.bodyMode === 'json' && cfg.rawBody
                    ? cfg.rawBody
                    : '';
                const lastOut = nodeOutputs[selectedNode.id] as
                  | { body?: unknown }
                  | undefined;
                const resSample =
                  lastOut && lastOut.body !== undefined
                    ? JSON.stringify(trimJsonSample(lastOut.body, { maxArrayItems: 5 }), null, 2)
                    : '';
                setSaveToWikiPrefill({
                  title: selectedNode.data.label || `${method} ${cfg.path ?? '/'}`,
                  method,
                  path: cfg.path ?? '/',
                  connectionId: cfg.connectionId,
                  queryParams: (cfg.queryParams ?? [])
                    .filter((q) => q.enabled && q.key)
                    .map((q) => ({
                      key: q.key,
                      required: false,
                      type: 'string',
                      description: '',
                      sampleValue: q.value,
                    })),
                  requiredHeaders: (cfg.headers ?? [])
                    .filter((h) => h.enabled && h.key)
                    .map((h) => ({
                      key: h.key,
                      required: true,
                      description: '',
                      sampleValue: h.value,
                    })),
                  requestSampleJson: reqSample,
                  responseSampleJson: resSample,
                  source: 'network_capture',
                  content: selectedNode.data.note ?? '',
                });
              }}
              onToggleDisabled={() => {
                if (effectiveLocked) return;
                pushUndoSnapshot();
                setNodes((prev) =>
                  prev.map((n) =>
                    n.id === selectedNode.id
                      ? { ...n, data: { ...n.data, disabled: !n.data.disabled } }
                      : n
                  )
                );
                setDirty(true);
                showToast(selectedNode.data.disabled ? 'Node unmuted' : 'Node muted (bypassed on run)');
              }}
              onChangePinnedOutput={(pinned) => {
                if (effectiveLocked) return;
                pushUndoSnapshot();
                setNodes((prev) =>
                  prev.map((n) =>
                    n.id === selectedNode.id
                      ? { ...n, data: { ...n.data, pinnedOutput: pinned } }
                      : n
                  )
                );
                setDirty(true);
              }}
              onDuplicateNode={() => handleDuplicateNodeById(selectedNode.id)}
              onDeleteNode={() => {
                pushUndoSnapshot();
                setNodes((prev) => prev.filter((n) => n.id !== selectedNode.id));
                setEdges((prev) =>
                  prev.filter((e) => e.source !== selectedNode.id && e.target !== selectedNode.id)
                );
                setSelectedNodeId(null);
                setHighlightedNodeId(null);
                setDirty(true);
              }}
              onRunToNode={() => void requestRun('run_to_node', { targetNodeId: selectedNode.id })}
              onRunUpstreamNode={(targetId) =>
                void requestRun('run_to_node', { targetNodeId: targetId })
              }
              onHoverNode={setHighlightedNodeId}
              onOpenMapper={() => setMapperModalNodeId(selectedNode.id)}
              onOpenSqlEditor={() => setSqlModalNodeId(selectedNode.id)}
              onOpenCodeEditor={() => setCodeModalNodeId(selectedNode.id)}
              onOpenComponentSubgraph={(compId) => handleOpenComponentSubgraph(compId)}
              onInspectCustomNodeDef={(cnId) => {
                setInspectCustomNodeId(cnId);
                setPageTab('custom_mcp');
              }}
              onFitSectionToNodes={() => handleFitSectionToNodes(selectedNode.id)}
              onTestFirstRow={() => void requestRun('test_first_row')}
              onNotify={showToast}
              onClose={() => {
                setSelectedNodeId(null);
                setHighlightedNodeId(null);
              }}
            />
          )}
        </div>
      )}

      {/* Lazy-Loaded Heavy Modals */}
      <Suspense fallback={null}>
        {mapperNode && (
          <FieldMapperModal
            open={Boolean(mapperModalNodeId)}
            onClose={() => setMapperModalNodeId(null)}
            config={mapperNode.data.config as unknown as FieldMapperConfig}
            onChange={(nextCfg) => {
              setNodes((prev) =>
                prev.map((n) =>
                  n.id === mapperNode.id
                    ? { ...n, data: { ...n.data, config: nextCfg as unknown as Record<string, unknown> } }
                    : n
                )
              );
              setDirty(true);
            }}
            sourceColumns={mapperSourceData.columns}
            sourceRows={mapperSourceData.rows}
            sourceTables={mapperSourceTables}
            loadingFullUpstream={mapperLoadingFullUpstream}
            onRemovePort={(portId) => handleRemoveMapperPort(mapperNode.id, portId)}
            connections={connections}
            activeEnv={activeEnv}
            presets={presets}
            onPresetSaved={() => void refreshPresets()}
            isLocked={effectiveLocked}
          />
        )}

        {sqlNode && (
          <SqlQueryModal
            open={Boolean(sqlModalNodeId)}
            nodeId={sqlNode.id}
            nodeLabel={sqlNode.data.label}
            config={SqlQueryConfigSchema.parse(sqlNode.data.config ?? {})}
            sourceTables={sqlSourceTables}
            loadingFullUpstream={sqlLoadingFullUpstream}
            isLocked={effectiveLocked}
            onSave={(nextCfg) => {
              setNodes((prev) =>
                prev.map((n) =>
                  n.id === sqlNode.id
                    ? { ...n, data: { ...n.data, config: nextCfg as unknown as Record<string, unknown> } }
                    : n
                )
              );
              setDirty(true);
            }}
            onPreviewResult={(previewRes) => {
              const firstItem = previewRes.items[0];
              setNodeOutputs((prev) => ({
                ...prev,
                [sqlNode.id]: {
                  ...(firstItem ?? {}),
                  item: firstItem,
                  items: previewRes.items,
                  rows: previewRes.items,
                  columns: previewRes.columns,
                  rowCount: previewRes.totalCount,
                  durationMs: previewRes.durationMs,
                  dialect: previewRes.dialect,
                  diagnostics: previewRes.diagnostics,
                },
              }));
              setCappedNodeOutputs((prev) => {
                if (!(sqlNode.id in prev)) return prev;
                const next = { ...prev };
                delete next[sqlNode.id];
                return next;
              });
            }}
            onRemovePort={(portId) => handleRemoveSqlPort(sqlNode.id, portId)}
            onClose={() => setSqlModalNodeId(null)}
          />
        )}

        {codeNode && (
          <CodeEditorModal
            open={Boolean(codeModalNodeId)}
            onClose={() => setCodeModalNodeId(null)}
            onOpenHandbook={setHandbookPeekId}
            config={codeNode.data.config as unknown as CodeNodeConfig}
            onChange={(nextCfg) => {
              setNodes((prev) =>
                prev.map((n) =>
                  n.id === codeNode.id
                    ? { ...n, data: { ...n.data, config: nextCfg as unknown as Record<string, unknown> } }
                    : n
                )
              );
              setDirty(true);
            }}
            nodeLabel={codeNode.data.label}
            nodeNote={codeNode.data.note}
            upstreamItems={codeUpstreamItems}
            upstreamNodes={nodeOutputs}
            upstreamAnalysis={codeUpstreamAnalysis}
            loadingFullUpstream={codeLoadingFullUpstream}
            onRunUpstreamNode={(nid) => runHandlerRef.current(nid)}
            onHoverNode={setHighlightedNodeId}
            isLocked={effectiveLocked}
          />
        )}

        <DryRunPreviewModal
          open={showDryRunModal}
          env={activeEnv}
          workflowName={workflowName}
          items={dryRunItems}
          loading={dryRunLoading}
          onClose={() => {
            dryRunSeqRef.current += 1;
            dryRunUnsubRef.current?.();
            dryRunUnsubRef.current = null;
            setDryRunLoading(false);
            setShowDryRunModal(false);
          }}
          onProceedRealRun={() => void requestRun('full')}
        />

        <WorkflowHistoryModal
          open={showHistoryModal}
          workflowId={activeWorkflowId}
          workflowName={workflowName}
          isLocked={effectiveLocked}
          onClose={() => setShowHistoryModal(false)}
          onRolledBack={(restoredWf) => {
            setWorkflows((prev) =>
              prev.map((w) => (w.id === restoredWf.id ? toWorkflowListItem(restoredWf) : w))
            );
            loadWorkflowIntoCanvas(restoredWf);
            setRemoteChange(null);
            showToast('Workflow rolled back cleanly');
          }}
        />

        <ReviewChangesModal
          open={remoteDiffDraft !== null}
          workflowId={activeWorkflowId}
          workflowName={workflowName}
          drafts={remoteDiffDraft ? [remoteDiffDraft] : []}
          canApprove={false}
          onDraftsChanged={() => undefined}
          onWorkflowUpdated={() => undefined}
          onNotify={showToast}
          onClose={() => setRemoteDiffDraft(null)}
          diffOnly={{
            title: `Your unsaved edits → newer server version — ${workflowName}`,
            description:
              'Base = your current canvas (unsaved). Draft = the version now on the server. Use Load latest or Overwrite on the banner to resolve.',
          }}
        />

        <ReviewChangesModal
          open={showReviewChangesModal}
          workflowId={activeWorkflowId}
          workflowName={workflowName}
          drafts={workflowDrafts}
          initialDraftId={activeReviewDraftId}
          initialNodeId={reviewInitialNodeId}
          canApprove={!authEnabled || currentUser?.role === 'admin'}
          onDraftsChanged={async () => {
            await refreshWorkflowDrafts(activeWorkflowId);
            await refreshCustomAndWorkflows();
          }}
          onWorkflowUpdated={(updatedWf) => {
            setWorkflows((prev) =>
              prev.map((w) => (w.id === updatedWf.id ? toWorkflowListItem(updatedWf) : w))
            );
            loadWorkflowIntoCanvas(updatedWf);
            setRemoteChange(null);
          }}
          onNotify={showToast}
          onClose={() => setShowReviewChangesModal(false)}
        />

        <WorkflowAutomationModal
          open={showAutomationModal}
          workflowId={activeWorkflowId}
          workflowName={workflowName}
          isLocked={effectiveLocked}
          onClose={() => setShowAutomationModal(false)}
          onSaved={() => {
            void refreshCustomAndWorkflows();
            showToast('Automation & trigger settings saved');
          }}
        />
      </Suspense>

      {/* Export / Import Workflow JSON Modals */}
      <ExportWorkflowModal
        open={showExportModal}
        workflowId={activeWorkflowId}
        workflowName={workflowName}
        onClose={() => setShowExportModal(false)}
      />

      <ImportWorkflowModal
        open={showImportModal}
        connections={connections}
        projects={projects}
        defaultProjectId={activeDefaultProjectId}
        onClose={() => setShowImportModal(false)}
        onImported={(wf, stats) => {
          void refreshCustomAndWorkflows().then(() => {
            loadWorkflowIntoCanvas(wf);
            showToast(
              `Imported "${wf.name}"${
                stats.customNodes > 0 ? ` (+${stats.customNodes} custom node)` : ''
              }`
            );
          });
        }}
      />

      <ProjectManagerModal
        open={showProjectModal}
        projects={projects}
        workflowCountByProject={workflowCountByProject}
        onClose={() => setShowProjectModal(false)}
        onNotify={showToast}
        onChanged={async (opts) => {
          await refreshCustomAndWorkflows();
          if (opts?.selectProjectId) {
            handleSelectProjectFilter(opts.selectProjectId);
          } else if (opts?.deletedProjectId && selectedProjectFilter === opts.deletedProjectId) {
            handleSelectProjectFilter('__all__');
          }
        }}
      />

      {/* Group Selected Nodes into ComfyUI-Style Reusable Component Modal */}
      <GroupToComponentModal
        open={showGroupModal}
        selectedNodes={selectedGroupableNodes}
        allEdges={edges}
        onClose={() => setShowGroupModal(false)}
        onCreated={handleGroupCreated}
      />

      {/* ComfyUI-Style Quick-Add Node / Component Search Menu */}
      {quickAddState && pageTab === 'canvas' && (
        <CanvasQuickAddMenu
          screenPos={quickAddState.screenPos}
          customNodes={customNodes}
          isEditingComponent={Boolean(editingComponent)}
          editingComponentId={editingComponent?.id ?? null}
          pendingWire={quickAddState.pendingWire}
          insertOnEdge={quickAddState.insertOnEdge}
          onSelectBuiltin={handleQuickAddSelectBuiltin}
          onSelectCustom={handleQuickAddSelectCustom}
          onClose={() => setQuickAddState(null)}
        />
      )}

      {/* Right-Click Context Menu (Pane / Node / Selection / Wire) */}
      {contextMenuState && pageTab === 'canvas' && (() => {
        const ctxTarget = contextMenuState.target;
        const ctxNode =
          ctxTarget.kind === 'node'
            ? nodes.find((n) => n.id === ctxTarget.nodeId) ?? null
            : null;
        const ctxCnId =
          ctxNode?.data.nodeType === 'custom_node'
            ? String((ctxNode.data.config as { customNodeId?: string })?.customNodeId ?? '')
            : '';
        const ctxCnDef = ctxCnId ? customNodeById.get(ctxCnId) ?? null : null;
        return (
          <CanvasContextMenu
            screenPos={contextMenuState.screenPos}
            target={contextMenuState.target}
            node={ctxNode}
            customNodeDef={ctxCnDef}
            groupableSelectedCount={selectedGroupableNodes.length}
            hasCopiedNode={Boolean(copiedNodeRef.current)}
            isLocked={effectiveLocked}
            onAddNodeAtPos={(flowPos, screenPos) => {
              setQuickAddState({ screenPos, flowPos });
            }}
            onAddStickyAtPos={(flowPos) => {
              handleAddNode('sticky_note', { x: flowPos.x - 110, y: flowPos.y - 60 });
            }}
            onAddSectionAtPos={(flowPos) => {
              const secCount =
                nodesRef.current.filter(
                  (n) =>
                    n.data.nodeType === 'sticky_note' &&
                    (n.data.config as Partial<StickyNoteConfig>)?.variant === 'section'
                ).length + 1;
              const title = `Section ${secCount}`;
              handleAddNode(
                'sticky_note',
                { x: flowPos.x - 160, y: flowPos.y - 60 },
                {
                  labelOverride: title,
                  configOverride: {
                    title,
                    text: '',
                    variant: 'section',
                    color: 'slate',
                    badge: 'spec',
                    fontSize: 'md',
                    width: 520,
                    height: 340,
                  },
                }
              );
            }}
            onPasteAtPos={handlePasteAtPos}
            onAutoLayout={handleAutoLayout}
            onFitView={() => rfInstanceRef.current?.fitView({ padding: 0.16, duration: 300 })}
            onRunToNode={(nid) => runHandlerRef.current(nid)}
            onDuplicateNode={handleDuplicateNodeById}
            onCopyNode={(nid) => {
              const found = nodesRef.current.find((n) => n.id === nid);
              if (found) {
                copiedNodeRef.current = found;
                showToast(`Copied "${found.data.label}"`);
              }
            }}
            onToggleMuteNode={handleToggleMuteNode}
            onDeleteNode={(nid) => handleDeleteNodesByIds([nid])}
            onDeleteSelectedNodes={handleDeleteNodesByIds}
            onGroupSelected={() => setShowGroupModal(true)}
            onWrapSelectedInSection={handleWrapNodesInSection}
            onOpenMapper={(nid) => openMapperRef.current(nid)}
            onOpenSqlEditor={(nid) => openSqlRef.current(nid)}
            onOpenCodeEditor={(nid) => openCodeRef.current(nid)}
            onOpenComponentSubgraph={(cid) => handleOpenComponentSubgraph(cid)}
            onInspectComponentSettings={(cid) => {
              setInspectCustomNodeId(cid);
              setPageTab('custom_mcp');
            }}
            onInsertNodeOnEdge={(edgeId, flowPos, screenPos) => {
              const edge = edgesRef.current.find((e) => e.id === edgeId);
              if (!edge) return;
              const srcLabel =
                nodesRef.current.find((n) => n.id === edge.source)?.data.label ?? edge.source;
              const tgtLabel =
                nodesRef.current.find((n) => n.id === edge.target)?.data.label ?? edge.target;
              setQuickAddState({
                screenPos,
                flowPos,
                insertOnEdge: { edgeId, sourceLabel: srcLabel, targetLabel: tgtLabel },
              });
            }}
            onDeleteEdge={(edgeId) => {
              if (effectiveLocked) return;
              pushUndoSnapshot();
              setEdges((prev) => prev.filter((e) => e.id !== edgeId));
              setDirty(true);
            }}
            onClose={() => setContextMenuState(null)}
          />
        );
      })()}

      {handbookPeekId && (
        <HandbookPeekModal
          initialId={handbookPeekId}
          onClose={() => setHandbookPeekId(null)}
          onOpenInWiki={(id) => {
            setWikiInitialTarget({ handbookId: id });
            setPageTab('wiki');
            setHandbookPeekId(null);
            // The Code workbench sits above every page; close it so the Wiki is visible (edits are already live in node state).
            setCodeModalNodeId(null);
          }}
        />
      )}

      {/* API Wiki Quick Modals (Peek / Pick / Save from Canvas & Audit Logs) */}
      {wikiPeekPageId && (
        <WikiPeekModal
          pageId={wikiPeekPageId}
          onClose={() => setWikiPeekPageId(null)}
          onOpenInWiki={(shelfId, pageId) => {
            setWikiInitialTarget({ shelfId, pageId });
            setPageTab('wiki');
          }}
          onNotify={(msg) => showToast(msg)}
        />
      )}

      {wikiPickerNodeId && (
        <WikiEndpointPickerModal
          onClose={() => setWikiPickerNodeId(null)}
          onSelect={(page, shelf) => handleApplyWikiEndpointToNode(wikiPickerNodeId, page, shelf)}
        />
      )}

      {saveToWikiPrefill && (
        <SaveToWikiModal
          prefill={saveToWikiPrefill}
          connections={connections}
          onClose={() => setSaveToWikiPrefill(null)}
          onSaved={(savedPage) => {
            // If saving from currently selected HTTP node, automatically link wikiPageId!
            if (selectedNode && selectedNode.data.nodeType === 'http_request' && !effectiveLocked) {
              setNodes((prev) =>
                prev.map((n) =>
                  n.id === selectedNode.id
                    ? {
                        ...n,
                        data: {
                          ...n.data,
                          config: { ...n.data.config, wikiPageId: savedPage.id },
                        },
                      }
                    : n
                )
              );
              setDirty(true);
            }
            showToast(`Saved endpoint "${savedPage.title}" to API Wiki`);
          }}
        />
      )}

      {/* PROD Confirmation Guard Modal */}
      <ProdConfirmModal
        open={Boolean(pendingProdRun)}
        onCancel={() => setPendingProdRun(null)}
        onConfirm={() => {
          if (!pendingProdRun) return;
          const run = pendingProdRun;
          setPendingProdRun(null);
          void executeWorkflowNow({
            workflowId: run.workflowId,
            env: 'PROD',
            mode: run.mode,
            targetNodeId: run.targetNodeId,
            parentExecutionId: run.parentExecutionId,
            confirmProd: true,
            graphOverride:
              run.workflowId === activeWorkflowId ? reactFlowToGraph(nodes, edges) : undefined,
          });
        }}
        workflowName={pendingProdRun?.workflowName ?? ''}
        modeLabel={pendingProdRun?.mode ?? 'full'}
        estimatedRows={pendingProdRun?.estimatedRows ?? 0}
        mutatingActions={pendingProdRun?.mutatingActions ?? []}
      />
    </div>
  );
}
