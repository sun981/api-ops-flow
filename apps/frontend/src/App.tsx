import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addEdge,
  Background,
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
  type ReactFlowInstance,
} from '@xyflow/react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  Eye,
  FileUp,
  GitBranch,
  History,
  KeyRound,
  LayoutGrid,
  Loader2,
  Lock,
  LogOut,
  Maximize2,
  Play,
  Plus,
  Puzzle,
  Redo2,
  Repeat,
  Save,
  Shield,
  Square,
  Trash2,
  Undo2,
  Unlock,
  Users,
  Workflow as WorkflowIcon,
  X,
} from 'lucide-react';
import {
  analyzeLoopScopes,
  analyzeUpstreamContext,
  createDefaultNodeConfig,
  getNextNodeNumber,
  resolveNodeNumbers,
  validateWorkflowGraph,
  type ActiveExecutionSnapshot,
  type CodeNodeConfig,
  type Connection,
  type CustomNodeDefinition,
  type EnvType,
  type ExecutionDetail,
  type ExecutionItemLog,
  type ExecutionMode,
  type ExecutionSummary,
  type FieldMapperConfig,
  type GraphValidationIssue,
  type MappingPreset,
  type NodeType,
  type TriggerType,
  type UserAccount,
  type Workflow,
  type WorkflowGraph,
} from '@api-ops/shared';
import { api } from './api/client';
import {
  NODE_META,
  WorkflowNodeCard,
  type CanvasNodeData,
  type NodeRuntimeBadge,
} from './components/WorkflowNodeCard';
import { StickyNoteNode } from './components/StickyNoteNode';
import { LoopBoundaryLayer } from './components/LoopBoundaryLayer';
import { autoLayoutNodes } from './utils/graphLayout';
import { NodeInspector } from './components/NodeInspector';
import { ExecutionDrawer, type LiveTraceEvent } from './components/ExecutionDrawer';
import { CurrentTasksMenu, formatTriggerBadge } from './components/CurrentTasksMenu';
import { ProdConfirmModal } from './components/ProdConfirmModal';
import { ExportWorkflowModal, ImportWorkflowModal } from './components/WorkflowJsonModals';
import { LoginScreen } from './components/LoginScreen';

const FieldMapperModal = lazy(() =>
  import('./components/FieldMapperModal').then((m) => ({ default: m.FieldMapperModal }))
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

const NODE_TYPES_LIST: NodeType[] = [
  'excel_input',
  'manual_form',
  'field_mapper',
  'set_fields',
  'code',
  'loop',
  'if_condition',
  'switch',
  'wait',
  'merge',
  'http_request',
  'export_excel',
  'sticky_note',
];

const nodeTypes = {
  workflowNode: WorkflowNodeCard,
  stickyNote: StickyNoteNode,
};

type PageTab = 'canvas' | 'connections' | 'custom_mcp' | 'audit' | 'users';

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

function reactFlowToGraph(nodes: Node<CanvasNodeData>[], edges: Edge[]): WorkflowGraph {
  const numMap = resolveNodeNumbers(
    nodes.map((n) => ({
      id: n.id,
      type: n.data.nodeType,
      position: n.position,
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
  const [pageTab, setPageTab] = useState<PageTab>('canvas');
  const [activeEnv, setActiveEnv] = useState<EnvType>('DEV');

  // Auth & RBAC state
  const [authLoaded, setAuthLoaded] = useState(false);
  const [authEnabled, setAuthEnabled] = useState(false);
  const [currentUser, setCurrentUser] = useState<UserAccount | null>(null);

  const [connections, setConnections] = useState<Connection[]>([]);
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [customNodes, setCustomNodes] = useState<CustomNodeDefinition[]>([]);
  const [presets, setPresets] = useState<MappingPreset[]>([]);
  const [activeWorkflowId, setActiveWorkflowId] = useState<string | null>(null);
  const [workflowName, setWorkflowName] = useState('');
  const [isLocked, setIsLocked] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [showExportModal, setShowExportModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [showAutomationModal, setShowAutomationModal] = useState(false);
  const [showDryRunModal, setShowDryRunModal] = useState(false);
  const [dryRunItems, setDryRunItems] = useState<ExecutionItemLog[]>([]);
  const [dryRunLoading, setDryRunLoading] = useState(false);
  const [inspectCustomNodeId, setInspectCustomNodeId] = useState<string | null>(null);

  // Operators are automatically restricted to Run-Only mode when Auth is active
  const effectiveLocked = isLocked || (authEnabled && currentUser?.role === 'operator');

  // React Flow state
  const [nodes, setNodes, onNodesChange] = useNodesState<Node<CanvasNodeData>>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [highlightedNodeId, setHighlightedNodeId] = useState<string | null>(null);
  const [mapperModalNodeId, setMapperModalNodeId] = useState<string | null>(null);
  const [codeModalNodeId, setCodeModalNodeId] = useState<string | null>(null);

  // Undo / Redo & Copy/Paste history stacks
  const historyPastRef = useRef<WorkflowGraph[]>([]);
  const historyFutureRef = useRef<WorkflowGraph[]>([]);
  const [historyCounts, setHistoryCounts] = useState({ past: 0, future: 0 });
  const copiedNodeRef = useRef<Node<CanvasNodeData> | null>(null);

  // Execution state
  const [currentExecution, setCurrentExecution] = useState<ExecutionSummary | null>(null);
  const [liveItems, setLiveItems] = useState<ExecutionItemLog[]>([]);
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
  const [nodeRuntime, setNodeRuntime] = useState<Record<string, NodeRuntimeBadge>>({});
  const [nodeOutputs, setNodeOutputs] = useState<Record<string, unknown>>({});
  const [isRunning, setIsRunning] = useState(false);
  const [pendingProdRun, setPendingProdRun] = useState<PendingProdRun | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);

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
  const openCodeRef = useRef<(nodeId: string) => void>(() => {});
  const inlineUpdateConfigRef = useRef<(nodeId: string, config: Record<string, unknown>) => void>(
    () => {}
  );
  const deleteSelfRef = useRef<(nodeId: string) => void>(() => {});

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr));
    }, 3000);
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
      const cloned: Node<CanvasNodeData> = {
        ...src,
        id: newId,
        selected: false,
        position: { x: src.position.x + 48, y: src.position.y + 48 },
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
      setNodes((prev) => [...prev, cloned]);
      setSelectedNodeId(newId);
      setDirty(true);
      showToast(`Duplicated "${src.data.label}"`);
    },
    [effectiveLocked, pushUndoSnapshot, setNodes, showToast]
  );

  inlineUpdateConfigRef.current = (nodeId: string, config: Record<string, unknown>) => {
    setNodes((prev) =>
      prev.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, config } } : n))
    );
    setDirty(true);
  };

  deleteSelfRef.current = (nodeId: string) => {
    if (effectiveLocked) return;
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
    const [wfs, cns] = await Promise.all([api.listWorkflows(), api.listCustomNodes()]);
    setWorkflows(wfs);
    setCustomNodes(cns);
  }, []);

  const loadWorkflowIntoCanvas = useCallback(
    (wf: Workflow, opts?: { skipHydration?: boolean }) => {
      unsubscribeRef.current?.();
      unsubscribeRef.current = null;
      watchingExecutionIdRef.current = null;
      setIsRunning(false);
      setActiveWorkflowId(wf.id);
      activeWorkflowIdRef.current = wf.id;
      setWorkflowName(wf.name);
      setIsLocked(wf.isLocked);
      setActiveEnv(wf.defaultEnv);
      setSelectedNodeId(null);
      setNodeRuntime({});
      setNodeOutputs({});
      setCurrentExecution(null);
      setLiveItems([]);
      setTraceEvents([]);
      setActiveNodeId(null);
      setActiveHud(null);
      setDirty(false);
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

      // Persistent Last Output Hydration: restore nodeOutputs from latest execution automatically!
      void api
        .listExecutions({ workflowId: wf.id })
        .then(async (execs) => {
          if (activeWorkflowIdRef.current !== wf.id || execs.length === 0) return;
          const latest = execs.find((e) => e.mode !== 'dry_run') ?? execs[0];
          const detail = await api.getExecutionDetail(latest.id);
          if (activeWorkflowIdRef.current !== wf.id) return;
          const hydrated: Record<string, unknown> = {};
          for (const nr of detail.nodeRuns) {
            if (nr.output !== undefined && nr.output !== null) {
              hydrated[nr.nodeId] = nr.output;
            }
          }
          if (Object.keys(hydrated).length > 0) {
            setNodeOutputs((prev) => ({ ...hydrated, ...prev }));
          }
        })
        .catch(() => {
          // ignore hydration errors cleanly
        });
    },
    [authEnabled, currentUser?.role, setEdges, setNodes]
  );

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

  // Live execution-flow node numbering (#1, #2, #3...) — updates instantly on add/delete/rewire!
  const nodeNumberById = useMemo(
    () =>
      resolveNodeNumbers(
        nodes.map((n) => ({
          id: n.id,
          type: n.data.nodeType,
          position: n.position,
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
      }),
    [connections, graphEdgesForAnalysis, graphNodesForAnalysis, nodeOutputs]
  );

  const issuesByNodeId = useMemo(() => {
    const map: Record<string, GraphValidationIssue[]> = {};
    for (const iss of validationIssues) {
      if (!map[iss.nodeId]) map[iss.nodeId] = [];
      map[iss.nodeId].push(iss);
    }
    return map;
  }, [validationIssues]);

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
    return nodes.map((n) => {
      const info = badgeMap.get(n.id);
      const isHighlighted = highlightedNodeId === n.id;
      const liveNum = nodeNumberById[n.id];
      const nodeIssues = issuesByNodeId[n.id];
      return {
        ...n,
        data: {
          ...n.data,
          nodeNumber: liveNum,
          loopBadge: info?.badge,
          loopColorIndex: info?.colorIndex,
          isHighlighted,
          validationIssues: nodeIssues,
        },
      };
    });
  }, [highlightedNodeId, issuesByNodeId, loopScopes, nodeNumberById, nodes, showLoopBoundaries]);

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
          target.isContentEditable ||
          target.closest('.cm-editor'))
      ) {
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (e.shiftKey && !mod && k === 'l') {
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
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    effectiveLocked,
    handleAutoLayout,
    handleDuplicateNodeById,
    handleRedo,
    handleUndo,
    pageTab,
    pushUndoSnapshot,
    selectedNodeId,
    setNodes,
    showToast,
  ]);

  const loadWorkspaceData = useCallback(async () => {
    const [conns, wfs, prs, cns] = await Promise.all([
      api.listConnections(),
      api.listWorkflows(),
      api.listPresets(),
      api.listCustomNodes(),
    ]);
    setConnections(conns);
    setWorkflows(wfs);
    setPresets(prs);
    setCustomNodes(cns);
    if (wfs.length > 0 && !activeWorkflowIdRef.current) {
      loadWorkflowIntoCanvas(wfs[0]);
    }
  }, [loadWorkflowIntoCanvas]);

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
    };
  }, [loadWorkspaceData]);

  // Sync runtime badges and lock flag into React Flow node data
  useEffect(() => {
    setNodes((prev) =>
      prev.map((n) => ({
        ...n,
        draggable: !effectiveLocked,
        data: {
          ...n.data,
          runtime: nodeRuntime[n.id],
          isLocked: effectiveLocked,
        },
      }))
    );
  }, [nodeRuntime, effectiveLocked, setNodes]);

  // Animate active edges & highlight completed paths in real time!
  useEffect(() => {
    setEdges((prev) =>
      prev.map((e) => {
        const isFlowingIn =
          (activeNodeId !== null && e.target === activeNodeId) ||
          nodeRuntime[e.target]?.status === 'running';
        const srcStatus = nodeRuntime[e.source]?.status;
        const tgtStatus = nodeRuntime[e.target]?.status;
        const baseColor =
          e.sourceHandle === 'true' || e.sourceHandle === 'done'
            ? '#34d399'
            : e.sourceHandle === 'false'
              ? '#fb7185'
              : e.sourceHandle === 'item'
                ? '#fbbf24'
                : '#64748b';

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
          style: {
            ...e.style,
            stroke,
            strokeWidth: isFlowingIn ? 3 : 2,
          },
        };
      })
    );
  }, [activeNodeId, nodeRuntime, setEdges]);

  const handleSaveWorkflow = useCallback(
    async (silent = false): Promise<Workflow | null> => {
      if (!activeWorkflowId) return null;
      setSaving(true);
      try {
        const graph = reactFlowToGraph(nodes, edges);
        const updated = await api.updateWorkflow(activeWorkflowId, {
          name: workflowName.trim() || 'Untitled Workflow',
          defaultEnv: activeEnv,
          isLocked,
          graph,
        });
        setWorkflows((prev) => prev.map((w) => (w.id === updated.id ? updated : w)));
        setDirty(false);
        if (!silent) showToast('Workflow saved');
        return updated;
      } finally {
        setSaving(false);
      }
    },
    [activeEnv, activeWorkflowId, edges, isLocked, nodes, showToast, workflowName]
  );

  const attachToExecution = useCallback((summary: ExecutionSummary) => {
    unsubscribeRef.current?.();
    watchingExecutionIdRef.current = summary.id;
    seenRunningIdsRef.current.add(summary.id);
    setCurrentExecution(summary);
    setIsRunning(summary.status === 'running');
    setNodeRuntime({});
    setLiveItems([]);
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

    unsubscribeRef.current = api.subscribeExecutionStream(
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
          setLiveItems((prev) => {
            if (prev.some((i) => i.id === ev.item.id)) return prev;
            const next = [...prev, ev.item];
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
        } else if (ev.type === 'execution:finished') {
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
        setIsRunning(false);
        setActiveNodeId(null);
      }
    );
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
        loadWorkflowIntoCanvas(wf, { skipHydration: true });
      }
      setActiveEnv(ex.env);
      setDismissedBannerIds((prev) => prev.filter((id) => id !== ex.id));

      if (ex.status === 'running') {
        attachToExecution(ex);
        showToast(`Watching "${ex.workflowName}" live (${ex.env})`);
        return;
      }

      // Recently finished task: inspect full persisted detail on canvas + drawer
      try {
        unsubscribeRef.current?.();
        unsubscribeRef.current = null;
        const detail = await api.getExecutionDetail(ex.id);
        watchingExecutionIdRef.current = detail.id;
        setCurrentExecution(detail);
        setLiveItems(detail.itemLogs);
        setTraceEvents([]);
        setIsRunning(false);
        setActiveNodeId(null);
        const runtimeMap: Record<string, NodeRuntimeBadge> = {};
        const outputsMap: Record<string, unknown> = {};
        for (const nr of detail.nodeRuns) {
          runtimeMap[nr.nodeId] = {
            status: nr.status === 'failed' ? 'failed' : nr.status === 'running' ? 'running' : 'success',
            itemCount: nr.itemCount,
            error: nr.error,
          };
          if (nr.output !== undefined && nr.output !== null) {
            outputsMap[nr.nodeId] = nr.output;
          }
        }
        setNodeRuntime(runtimeMap);
        if (Object.keys(outputsMap).length > 0) {
          setNodeOutputs((prev) => ({ ...prev, ...outputsMap }));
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
    [attachToExecution, loadWorkflowIntoCanvas, showToast]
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
          if (ex.status === 'running') {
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
        await handleSaveWorkflow(true);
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
    [activeEnv, activeWorkflowId, dirty, edges, executeWorkflowNow, handleSaveWorkflow, nodes, workflowName]
  );

  runHandlerRef.current = (nodeId: string) => {
    void requestRun('run_to_node', { targetNodeId: nodeId });
  };
  openMapperRef.current = (nodeId: string) => {
    setSelectedNodeId(nodeId);
    setMapperModalNodeId(nodeId);
  };
  openCodeRef.current = (nodeId: string) => {
    setSelectedNodeId(nodeId);
    setCodeModalNodeId(nodeId);
  };

  const handleRunDryPreview = useCallback(async () => {
    if (!activeWorkflowId) return;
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
      seenRunningIdsRef.current.add(summary.id);
      // Subscribe to stream and collect simulated items cleanly
      const unsub = api.subscribeExecutionStream(
        summary.id,
        (ev) => {
          if (ev.type === 'item:logged') {
            setDryRunItems((prev) => [...prev, ev.item]);
          } else if (ev.type === 'execution:finished') {
            setDryRunLoading(false);
          }
        },
        () => {
          setDryRunLoading(false);
          unsub();
        }
      );
    } catch (err) {
      setDryRunLoading(false);
      showToast(err instanceof Error ? err.message : 'Dry-run failed');
    }
  }, [activeEnv, activeWorkflowId, showToast]);

  const handleStop = async () => {
    if (!currentExecution) return;
    await api.stopExecution(currentExecution.id);
    showToast('Stop signal sent');
  };

  const handleConnect = useCallback(
    (connection: RFConnection) => {
      if (effectiveLocked) return;
      pushUndoSnapshot();
      const label =
        connection.sourceHandle === 'item'
          ? 'Each Item'
          : connection.sourceHandle === 'done'
            ? 'Done'
            : connection.sourceHandle === 'true'
              ? 'True'
              : connection.sourceHandle === 'false'
                ? 'False'
                : connection.sourceHandle === 'default'
                  ? 'Default'
                  : connection.sourceHandle?.startsWith('case_')
                    ? connection.sourceHandle
                    : undefined;

      setEdges((eds) =>
        addEdge(
          {
            ...connection,
            label,
            markerEnd: { type: MarkerType.ArrowClosed, color: '#64748b' },
            style: {
              stroke:
                connection.sourceHandle === 'true' || connection.sourceHandle === 'done'
                  ? '#34d399'
                  : connection.sourceHandle === 'false'
                    ? '#fb7185'
                    : connection.sourceHandle === 'item' || connection.sourceHandle?.startsWith('case_')
                      ? '#fbbf24'
                      : '#64748b',
              strokeWidth: 2,
            },
          },
          eds
        )
      );
      setDirty(true);
    },
    [effectiveLocked, pushUndoSnapshot, setEdges]
  );

  const handleAddNode = (type: NodeType) => {
    if (effectiveLocked) return;
    pushUndoSnapshot();
    const count = nodes.filter((n) => n.data.nodeType === type).length + 1;
    const id = `${type.split('_')[0]}_${Date.now().toString(36).slice(-4)}`;
    const nextNum =
      type === 'sticky_note'
        ? undefined
        : getNextNodeNumber(nodes.map((n) => ({ nodeNumber: n.data.nodeNumber })));
    const newNode: Node<CanvasNodeData> = {
      id,
      type: type === 'sticky_note' ? 'stickyNote' : 'workflowNode',
      position: { x: 160 + (nodes.length % 5) * 140, y: 120 + Math.floor(nodes.length / 5) * 160 },
      draggable: !effectiveLocked,
      data: {
        label: type === 'sticky_note' ? `Note ${count}` : `${NODE_META[type].title} ${count}`,
        nodeNumber: nextNum,
        nodeType: type,
        config: createDefaultNodeConfig(type),
        isLocked: effectiveLocked,
        onRunToNode: (nid) => runHandlerRef.current(nid),
        onOpenMapper: (nid) => openMapperRef.current(nid),
        onOpenCodeEditor: (nid) => openCodeRef.current(nid),
        onInlineUpdateConfig: (nid, cfg) => inlineUpdateConfigRef.current(nid, cfg),
        onDeleteSelf: (nid) => deleteSelfRef.current(nid),
      },
    };
    setNodes((prev) => [...prev, newNode]);
    setSelectedNodeId(id);
    setDirty(true);
  };

  const handleAddCustomNode = (def: CustomNodeDefinition) => {
    if (effectiveLocked || !activeWorkflowId) return;
    pushUndoSnapshot();
    const id = `cnode_${Date.now().toString(36).slice(-4)}`;
    const nextNum = getNextNodeNumber(nodes.map((n) => ({ nodeNumber: n.data.nodeNumber })));
    const defaultParams: Record<string, unknown> = {};
    for (const p of def.paramsSchema) {
      if (p.defaultValue !== '') defaultParams[p.name] = p.defaultValue;
    }
    const newNode: Node<CanvasNodeData> = {
      id,
      type: 'workflowNode',
      position: { x: 180 + (nodes.length % 5) * 140, y: 140 + Math.floor(nodes.length / 5) * 160 },
      draggable: !effectiveLocked,
      data: {
        label: def.name,
        nodeNumber: nextNum,
        nodeType: 'custom_node',
        config: {
          customNodeId: def.id,
          customNodeName: def.name,
          params: defaultParams,
        },
        isLocked: effectiveLocked,
        onRunToNode: (nid) => runHandlerRef.current(nid),
        onOpenMapper: (nid) => openMapperRef.current(nid),
        onOpenCodeEditor: (nid) => openCodeRef.current(nid),
        onInlineUpdateConfig: (nid, cfg) => inlineUpdateConfigRef.current(nid, cfg),
        onDeleteSelf: (nid) => deleteSelfRef.current(nid),
      },
    };
    setNodes((prev) => [...prev, newNode]);
    setSelectedNodeId(id);
    setDirty(true);
  };

  const handleCreateWorkflow = async () => {
    const name = prompt('New Workflow Name:', 'New API Pipeline');
    if (!name?.trim()) return;
    const created = await api.createWorkflow({
      name: name.trim(),
      defaultEnv: activeEnv,
      graph: { nodes: [], edges: [] },
    });
    setWorkflows((prev) => [created, ...prev]);
    loadWorkflowIntoCanvas(created);
  };

  const handleDuplicateWorkflow = async (id: string) => {
    const copy = await api.duplicateWorkflow(id);
    setWorkflows((prev) => [copy, ...prev]);
    loadWorkflowIntoCanvas(copy);
    showToast('Workflow duplicated');
  };

  const handleDeleteWorkflow = async (id: string) => {
    if (!confirm('Delete this workflow?')) return;
    await api.deleteWorkflow(id);
    const remaining = workflows.filter((w) => w.id !== id);
    setWorkflows(remaining);
    if (activeWorkflowId === id) {
      if (remaining[0]) loadWorkflowIntoCanvas(remaining[0]);
      else {
        setActiveWorkflowId(null);
        setNodes([]);
        setEdges([]);
      }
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

  const codeNode = useMemo(
    () => nodes.find((n) => n.id === codeModalNodeId) ?? null,
    [nodes, codeModalNodeId]
  );

  const codeUpstreamItems = useMemo(() => {
    if (!codeNode) return [] as unknown[];
    const incoming = edges.find((e) => e.target === codeNode.id);
    if (!incoming) return [];
    const lastOut = nodeOutputs[incoming.source] as
      | { items?: unknown[]; rows?: unknown[]; item?: unknown; body?: unknown }
      | undefined;
    if (lastOut) {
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

  // Extract source Excel/Form/Code/HTTP/Loop columns & rows for FieldMapperModal
  const mapperSourceData = useMemo(() => {
    if (!mapperNode) return { columns: [] as string[], rows: [] as Record<string, unknown>[] };
    const extractFromOutput = (out: unknown): Record<string, unknown>[] => {
      if (!out || typeof out !== 'object') return [];
      const o = out as Record<string, unknown>;
      const rawArr = Array.isArray(o.rows)
        ? o.rows
        : Array.isArray(o.items)
          ? o.items
          : Array.isArray(o.body)
            ? o.body
            : o.body && typeof o.body === 'object' && Array.isArray((o.body as Record<string, unknown>).items)
              ? ((o.body as { items: unknown[] }).items)
              : o.body &&
                  typeof o.body === 'object' &&
                  (o.body as Record<string, unknown>).data &&
                  typeof (o.body as Record<string, unknown>).data === 'object' &&
                  Array.isArray(((o.body as { data: Record<string, unknown> }).data).items)
                ? (((o.body as { data: { items: unknown[] } }).data).items)
                : o.item && typeof o.item === 'object' && !Array.isArray(o.item)
                  ? [o.item]
                  : o.body && typeof o.body === 'object' && !Array.isArray(o.body)
                    ? [o.body]
                    : [];
      return rawArr.filter(
        (r): r is Record<string, unknown> => Boolean(r && typeof r === 'object' && !Array.isArray(r))
      );
    };

    const incoming = edges.find((e) => e.target === mapperNode.id);
    let srcNode = incoming ? nodes.find((n) => n.id === incoming.source) : null;
    if (!srcNode) return { columns: [], rows: [] };

    // If Field Mapper sits directly inside a Loop, inspect the Loop's own input source
    if (srcNode.data.nodeType === 'loop') {
      const loopIn = edges.find((e) => e.target === srcNode!.id);
      if (loopIn) {
        srcNode = nodes.find((n) => n.id === loopIn.source) ?? srcNode;
      }
    }

    if (srcNode.data.nodeType === 'excel_input') {
      const cfg = srcNode.data.config as { columns?: string[]; rows?: Record<string, unknown>[] };
      return { columns: cfg.columns ?? [], rows: cfg.rows ?? [] };
    }
    if (srcNode.data.nodeType === 'manual_form') {
      const cfg = srcNode.data.config as {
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

    const liveRows = extractFromOutput(nodeOutputs[srcNode.id]);
    if (liveRows.length > 0) {
      const cols = Array.from(new Set(liveRows.slice(0, 5).flatMap((r) => Object.keys(r))));
      return { columns: cols, rows: liveRows };
    }
    return { columns: [], rows: [] };
  }, [edges, mapperNode, nodeOutputs, nodes]);

  const upstreamAnalysis = useMemo(
    () =>
      analyzeUpstreamContext(
        graphNodesForAnalysis,
        graphEdgesForAnalysis,
        selectedNodeId,
        nodeOutputs
      ),
    [graphEdgesForAnalysis, graphNodesForAnalysis, nodeOutputs, selectedNodeId]
  );

  const codeUpstreamAnalysis = useMemo(
    () =>
      codeModalNodeId
        ? analyzeUpstreamContext(
            graphNodesForAnalysis,
            graphEdgesForAnalysis,
            codeModalNodeId,
            nodeOutputs
          )
        : undefined,
    [codeModalNodeId, graphEdgesForAnalysis, graphNodesForAnalysis, nodeOutputs]
  );

  const handleToggleLock = async () => {
    const next = !isLocked;
    setIsLocked(next);
    if (activeWorkflowId) {
      await api.updateWorkflow(activeWorkflowId, { isLocked: next });
      setWorkflows((prev) =>
        prev.map((w) => (w.id === activeWorkflowId ? { ...w, isLocked: next } : w))
      );
      showToast(next ? 'Canvas locked (Run-Only Mode)' : 'Canvas unlocked (Builder Mode)');
    }
  };

  const handleRetryFromAudit = async (exec: ExecutionDetail) => {
    setPageTab('canvas');
    const wf = workflows.find((w) => w.id === exec.workflowId);
    if (wf && wf.id !== activeWorkflowId) {
      loadWorkflowIntoCanvas(wf);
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
      loadWorkflowIntoCanvas(wf);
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
              <div className="text-xs font-bold tracking-tight text-white">API Ops Flow</div>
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
            watchingExecutionId={currentExecution?.status === 'running' ? currentExecution.id : null}
            autoFollow={autoFollowActive}
            onToggleAutoFollow={handleToggleAutoFollow}
            onWatchTask={(task) => void handleWatchTask(task)}
            onStopTask={(execId) => void handleStopTaskById(execId)}
          />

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

          {pageTab === 'canvas' && activeWorkflowId && (
            <>
              <button
                type="button"
                onClick={() => setShowHistoryModal(true)}
                title="Version History, Diff & Rollback"
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-[11px] font-medium text-slate-300 hover:bg-slate-700 hover:text-white"
              >
                <GitBranch className="h-3.5 w-3.5 text-indigo-400" />
                Versions
              </button>

              <button
                type="button"
                onClick={() => setShowAutomationModal(true)}
                title="Cron Schedule, Incoming Webhook & Notifications"
                className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2 py-1.5 text-[11px] font-medium transition ${
                  activeWorkflowObj?.scheduleEnabled || activeWorkflowObj?.webhookEnabled
                    ? 'border-amber-500/50 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                    : 'border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700 hover:text-white'
                }`}
              >
                <Clock className="h-3.5 w-3.5 text-amber-400" />
                Triggers
              </button>

              <button
                type="button"
                onClick={() => void handleToggleLock()}
                disabled={authEnabled && currentUser?.role === 'operator'}
                title={effectiveLocked ? 'Unlock Canvas (Builder Mode)' : 'Lock Canvas (Run-Only Mode)'}
                className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2 py-1.5 text-[11px] font-medium transition disabled:opacity-60 ${
                  effectiveLocked
                    ? 'border-amber-500/50 bg-amber-500/15 text-amber-200'
                    : 'border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700'
                }`}
              >
                {effectiveLocked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
                {effectiveLocked ? 'Run-Only' : 'Builder'}
              </button>

              <button
                type="button"
                disabled={saving || effectiveLocked}
                onClick={() => void handleSaveWorkflow(false)}
                className="relative inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-[11px] font-semibold text-slate-100 hover:bg-slate-700 disabled:opacity-45"
              >
                <Save className="h-3.5 w-3.5 text-indigo-400" />
                Save
                {dirty && <span className="h-2 w-2 rounded-full bg-amber-400" />}
              </button>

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
              <span className="truncate font-bold text-white">{ex.workflowName}</span>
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
                className="rounded p-1 text-slate-300 hover:bg-slate-800/80 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        );
      })()}

      {/* AI Draft Workflow Human Review Banner */}
      {pageTab === 'canvas' && activeWorkflowObj && activeWorkflowObj.reviewStatus === 'pending_review' && (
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

      {/* Toast */}
      {toast && (
        <div className="fixed bottom-6 right-6 z-50 rounded-xl border border-indigo-500/40 bg-slate-900 px-4 py-2.5 text-xs font-medium text-indigo-200 shadow-2xl">
          {toast}
        </div>
      )}

      {/* Page Body */}
      {pageTab === 'connections' ? (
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
              loadWorkflowIntoCanvas(wf);
              setPageTab('canvas');
            }}
          />
        </Suspense>
      ) : pageTab === 'audit' ? (
        <Suspense fallback={<div className="flex flex-1 items-center justify-center text-xs text-slate-500">Loading Audit Logs...</div>}>
          <AuditLogsPage
            onRetryFailedFromAudit={(ex) => void handleRetryFromAudit(ex)}
            onResumeIncompleteFromAudit={(ex) => void handleResumeFromAudit(ex)}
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
          {/* Left Sidebar: Saved Workflows + Node Palette */}
          <aside className="flex w-64 shrink-0 flex-col border-r border-slate-800 bg-slate-900/80">
            {/* Workflows list */}
            <div className="flex max-h-56 flex-col border-b border-slate-800 p-3">
              <div className="mb-2 flex items-center justify-between gap-1">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Workflows
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    title="Import Workflow JSON"
                    onClick={() => setShowImportModal(true)}
                    className="rounded-md border border-slate-700 bg-slate-800 p-1 text-emerald-300 hover:bg-slate-700"
                  >
                    <FileUp className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    disabled={!activeWorkflowId}
                    title="Export Active Workflow JSON"
                    onClick={async () => {
                      if (dirty) await handleSaveWorkflow(true);
                      setShowExportModal(true);
                    }}
                    className="rounded-md border border-slate-700 bg-slate-800 p-1 text-sky-300 hover:bg-slate-700 disabled:opacity-40"
                  >
                    <Download className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCreateWorkflow()}
                    className="inline-flex items-center gap-0.5 rounded-md bg-indigo-600/20 px-2 py-0.5 text-[11px] font-medium text-indigo-300 hover:bg-indigo-600/30"
                  >
                    <Plus className="h-3 w-3" /> New
                  </button>
                </div>
              </div>
              {workflows.length > 5 && (
                <input
                  value={workflowSearch}
                  onChange={(e) => setWorkflowSearch(e.target.value)}
                  placeholder="Filter workflows..."
                  className="mb-1.5 w-full rounded-lg border border-slate-800 bg-slate-950 px-2 py-1 text-[11px] text-slate-200 outline-none placeholder:text-slate-500 focus:border-indigo-500"
                />
              )}
              <div className="space-y-1 overflow-y-auto">
                {workflows
                  .filter(
                    (wf) =>
                      !workflowSearch.trim() ||
                      wf.name.toLowerCase().includes(workflowSearch.toLowerCase())
                  )
                  .map((wf) => (
                  <div
                    key={wf.id}
                    onClick={() => loadWorkflowIntoCanvas(wf)}
                    className={`group flex cursor-pointer items-center justify-between rounded-lg border px-2.5 py-1.5 text-xs transition ${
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
                      <span className="truncate font-medium">{wf.name}</span>
                    </div>
                    <div className="hidden shrink-0 items-center gap-1 group-hover:flex">
                      <button
                        type="button"
                        title="Duplicate"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDuplicateWorkflow(wf.id);
                        }}
                        className="rounded p-0.5 text-slate-400 hover:text-white"
                      >
                        <Copy className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        title="Delete"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDeleteWorkflow(wf.id);
                        }}
                        className="rounded p-0.5 text-slate-400 hover:text-rose-400"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Active workflow name quick edit */}
            {activeWorkflowId && (
              <div className="border-b border-slate-800 px-3 py-2">
                <label className="mb-1 block text-[10px] uppercase tracking-wider text-slate-500">
                  Workflow Name
                </label>
                <input
                  value={workflowName}
                  disabled={effectiveLocked}
                  onChange={(e) => {
                    setWorkflowName(e.target.value);
                    setDirty(true);
                  }}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 outline-none focus:border-indigo-500 disabled:opacity-60"
                />
              </div>
            )}

            {/* Node Palette */}
            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Add Node
                </span>
                {effectiveLocked && (
                  <span className="text-[10px] text-amber-400">Locked</span>
                )}
              </div>
              <div className="space-y-1.5">
                {NODE_TYPES_LIST.map((type) => {
                  const meta = NODE_META[type];
                  const Icon = meta.icon;
                  return (
                    <button
                      key={type}
                      type="button"
                      disabled={effectiveLocked || !activeWorkflowId}
                      onClick={() => handleAddNode(type)}
                      className="flex w-full items-center gap-2.5 rounded-xl border border-slate-800 bg-slate-950/70 px-2.5 py-2 text-left transition hover:border-slate-600 hover:bg-slate-800/80 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <div
                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${meta.badgeBg}`}
                      >
                        <Icon className="h-3.5 w-3.5" />
                      </div>
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold text-slate-100">
                          {meta.title}
                        </div>
                        <div className="text-[10px] text-slate-500">{meta.category}</div>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Reusable Custom Nodes Palette */}
              {customNodes.length > 0 && (
                <div className="mt-4 border-t border-slate-800 pt-3">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-fuchsia-400">
                      Custom Nodes ({customNodes.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => setPageTab('custom_mcp')}
                      className="text-[10px] text-slate-400 hover:text-fuchsia-300"
                    >
                      Manage
                    </button>
                  </div>
                  <div className="space-y-1.5">
                    {customNodes
                      .filter((c) => c.reviewStatus !== 'rejected')
                      .map((cn) => (
                        <button
                          key={cn.id}
                          type="button"
                          disabled={effectiveLocked || !activeWorkflowId}
                          onClick={() => handleAddCustomNode(cn)}
                          className="flex w-full items-center gap-2 rounded-xl border border-fuchsia-500/30 bg-slate-950/70 px-2.5 py-2 text-left transition hover:border-fuchsia-400 hover:bg-slate-800/80 disabled:opacity-45"
                        >
                          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-fuchsia-500/40 bg-fuchsia-500/15 text-fuchsia-300">
                            <Puzzle className="h-3.5 w-3.5" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs font-semibold text-slate-100">
                              {cn.name}
                            </div>
                            <div className="flex items-center gap-1.5 text-[10px] text-slate-400">
                              <span>{cn.language === 'python' ? 'PY' : 'JS'}</span>
                              {cn.reviewStatus === 'pending_review' && (
                                <span className="rounded bg-amber-500/20 px-1 text-[9px] text-amber-300">
                                  Draft
                                </span>
                              )}
                            </div>
                          </div>
                        </button>
                      ))}
                  </div>
                </div>
              )}
            </div>
          </aside>

          {/* Center Canvas + Bottom Live Execution Drawer */}
          <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
            <div className="relative min-h-0 flex-1">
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

              <ReactFlow
                nodes={renderedNodes}
                edges={edges}
                nodeTypes={nodeTypes}
                onInit={(inst) => {
                  rfInstanceRef.current = inst;
                }}
                onNodesChange={(changes) => {
                  if (changes.some((c) => c.type === 'remove')) {
                    if (effectiveLocked) return;
                    pushUndoSnapshot();
                  }
                  onNodesChange(changes);
                  if (changes.some((c) => c.type === 'position' || c.type === 'remove')) {
                    setDirty(true);
                  }
                }}
                onNodeDragStart={() => {
                  if (!effectiveLocked) pushUndoSnapshot();
                }}
                onEdgesChange={(changes) => {
                  if (effectiveLocked && changes.some((c) => c.type === 'remove')) return;
                  if (changes.some((c) => c.type === 'remove')) pushUndoSnapshot();
                  onEdgesChange(changes);
                  if (changes.some((c) => c.type === 'remove')) setDirty(true);
                }}
                onConnect={handleConnect}
                onNodeClick={(_e, node) => setSelectedNodeId(node.id)}
                onPaneClick={() => setSelectedNodeId(null)}
                deleteKeyCode={effectiveLocked ? null : ['Delete', 'Backspace']}
                minZoom={0.15}
                maxZoom={1.75}
                fitView
                fitViewOptions={{ padding: 0.18 }}
                colorMode="dark"
              >
                <Background gap={20} size={1} color="#1e293b" />
                <LoopBoundaryLayer
                  scopes={loopScopes}
                  nodeRuntime={nodeRuntime}
                  visible={showLoopBoundaries}
                />
                <Panel position="top-left" className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={effectiveLocked || historyCounts.past === 0}
                    onClick={handleUndo}
                    title="Undo (Ctrl+Z)"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900/95 px-2 py-1.5 text-xs font-medium text-slate-300 shadow-lg backdrop-blur transition hover:border-slate-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Undo2 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={effectiveLocked || historyCounts.future === 0}
                    onClick={handleRedo}
                    title="Redo (Ctrl+Y / Ctrl+Shift+Z)"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900/95 px-2 py-1.5 text-xs font-medium text-slate-300 shadow-lg backdrop-blur transition hover:border-slate-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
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
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900/95 px-2.5 py-1.5 text-xs font-medium text-slate-300 shadow-lg backdrop-blur transition hover:border-slate-500 hover:text-white"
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
                <MiniMap
                  nodeColor={(n) => {
                    const t = (n.data as CanvasNodeData)?.nodeType;
                    if (t === 'excel_input' || t === 'manual_form') return '#34d399';
                    if (t === 'field_mapper' || t === 'set_fields') return '#a78bfa';
                    if (t === 'code') return '#eab308';
                    if (t === 'custom_node') return '#e879f9';
                    if (t === 'loop' || t === 'if_condition' || t === 'switch' || t === 'sticky_note') return '#fbbf24';
                    if (t === 'http_request') return '#38bdf8';
                    return '#f472b6';
                  }}
                />
              </ReactFlow>
            </div>

            <ExecutionDrawer
              execution={currentExecution}
              items={liveItems}
              traceEvents={traceEvents}
              isRunning={isRunning}
              onStop={() => void handleStop()}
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
            />
          </main>

          {/* Right Node Inspector */}
          {selectedNode && (
            <NodeInspector
              nodeId={selectedNode.id}
              nodeNumber={nodeNumberById[selectedNode.id]}
              nodeType={selectedNode.data.nodeType}
              label={selectedNode.data.label}
              activeEnv={activeEnv}
              disabled={selectedNode.data.disabled}
              pinnedOutput={selectedNode.data.pinnedOutput}
              validationIssues={issuesByNodeId[selectedNode.id] ?? []}
              config={selectedNode.data.config}
              lastOutput={nodeOutputs[selectedNode.id]}
              connections={connections}
              customNodes={customNodes}
              upstreamAnalysis={upstreamAnalysis}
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
              onOpenCodeEditor={() => setCodeModalNodeId(selectedNode.id)}
              onInspectCustomNodeDef={(cnId) => {
                setInspectCustomNodeId(cnId);
                setPageTab('custom_mcp');
              }}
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
            connections={connections}
            activeEnv={activeEnv}
            presets={presets}
            onPresetSaved={() => void refreshPresets()}
            isLocked={effectiveLocked}
          />
        )}

        {codeNode && (
          <CodeEditorModal
            open={Boolean(codeModalNodeId)}
            onClose={() => setCodeModalNodeId(null)}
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
            upstreamItems={codeUpstreamItems}
            upstreamNodes={nodeOutputs}
            upstreamAnalysis={codeUpstreamAnalysis}
            isLocked={effectiveLocked}
          />
        )}

        <DryRunPreviewModal
          open={showDryRunModal}
          env={activeEnv}
          workflowName={workflowName}
          items={dryRunItems}
          loading={dryRunLoading}
          onClose={() => setShowDryRunModal(false)}
          onProceedRealRun={() => void requestRun('full')}
        />

        <WorkflowHistoryModal
          open={showHistoryModal}
          workflowId={activeWorkflowId}
          workflowName={workflowName}
          isLocked={effectiveLocked}
          onClose={() => setShowHistoryModal(false)}
          onRolledBack={(restoredWf) => {
            setWorkflows((prev) => prev.map((w) => (w.id === restoredWf.id ? restoredWf : w)));
            loadWorkflowIntoCanvas(restoredWf);
            showToast('Workflow rolled back cleanly');
          }}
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
