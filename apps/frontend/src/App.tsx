import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  Copy,
  Download,
  FileUp,
  History,
  KeyRound,
  LayoutGrid,
  Lock,
  Maximize2,
  Play,
  Plus,
  Puzzle,
  Repeat,
  Save,
  Square,
  Trash2,
  Unlock,
  Workflow as WorkflowIcon,
} from 'lucide-react';
import {
  analyzeLoopScopes,
  analyzeUpstreamContext,
  createDefaultNodeConfig,
  getNextNodeNumber,
  resolveNodeNumbers,
  type CodeNodeConfig,
  type Connection,
  type CustomNodeDefinition,
  type EnvType,
  type ExecutionDetail,
  type ExecutionItemLog,
  type ExecutionMode,
  type ExecutionSummary,
  type FieldMapperConfig,
  type MappingPreset,
  type NodeType,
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
import { LoopBoundaryLayer } from './components/LoopBoundaryLayer';
import { autoLayoutNodes } from './utils/graphLayout';
import { NodeInspector } from './components/NodeInspector';
import { FieldMapperModal } from './components/FieldMapperModal';
import { CodeEditorModal } from './components/CodeEditorModal';
import { ExecutionDrawer, type LiveTraceEvent } from './components/ExecutionDrawer';
import { ProdConfirmModal } from './components/ProdConfirmModal';
import { ExportWorkflowModal, ImportWorkflowModal } from './components/WorkflowJsonModals';
import { ConnectionsPage } from './pages/ConnectionsPage';
import { AuditLogsPage } from './pages/AuditLogsPage';
import { CustomNodesAndMcpPage } from './pages/CustomNodesAndMcpPage';

const NODE_TYPES_LIST: NodeType[] = [
  'excel_input',
  'manual_form',
  'field_mapper',
  'code',
  'loop',
  'if_condition',
  'merge',
  'http_request',
  'export_excel',
];

const nodeTypes = {
  workflowNode: WorkflowNodeCard,
};

type PageTab = 'canvas' | 'connections' | 'custom_mcp' | 'audit';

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
  onOpenCodeEditor: (nodeId: string) => void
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
    type: 'workflowNode',
    position: n.position,
    draggable: !isLocked,
    data: {
      label: n.data.label,
      nodeNumber: numMap[n.id],
      nodeType: n.type,
      config: n.data.config,
      runtime: runtimeByNode[n.id],
      isLocked,
      onRunToNode,
      onOpenMapper,
      onOpenCodeEditor,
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
  const [inspectCustomNodeId, setInspectCustomNodeId] = useState<string | null>(null);

  // React Flow state
  const [nodes, setNodes, onNodesChange] = useNodesState<Node<CanvasNodeData>>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [highlightedNodeId, setHighlightedNodeId] = useState<string | null>(null);
  const [mapperModalNodeId, setMapperModalNodeId] = useState<string | null>(null);
  const [codeModalNodeId, setCodeModalNodeId] = useState<string | null>(null);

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
  } | null>(null);
  const [workflowSearch, setWorkflowSearch] = useState('');
  const [nodeRuntime, setNodeRuntime] = useState<Record<string, NodeRuntimeBadge>>({});
  const [nodeOutputs, setNodeOutputs] = useState<Record<string, unknown>>({});
  const [isRunning, setIsRunning] = useState(false);
  const [pendingProdRun, setPendingProdRun] = useState<PendingProdRun | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);

  // Keep latest callbacks & nodes in refs for node data bindings / SSE
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const rfInstanceRef = useRef<ReactFlowInstance<Node<CanvasNodeData>, Edge> | null>(null);
  const [showLoopBoundaries, setShowLoopBoundaries] = useState(true);
  const runHandlerRef = useRef<(nodeId: string) => void>(() => {});
  const openMapperRef = useRef<(nodeId: string) => void>(() => {});
  const openCodeRef = useRef<(nodeId: string) => void>(() => {});

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr));
    }, 3000);
  }, []);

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
    (wf: Workflow) => {
      setActiveWorkflowId(wf.id);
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

      const { rfNodes, rfEdges } = graphToReactFlow(
        wf.graph,
        {},
        wf.isLocked,
        (id) => runHandlerRef.current(id),
        (id) => openMapperRef.current(id),
        (id) => openCodeRef.current(id)
      );
      setNodes(rfNodes);
      setEdges(rfEdges);
      setTimeout(() => {
        rfInstanceRef.current?.fitView({ padding: 0.18, duration: 260 });
      }, 45);
    },
    [setEdges, setNodes]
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

  const renderedNodes = useMemo(() => {
    const badgeMap = new Map<string, { badge: 'start' | 'end' | 'start_end'; colorIndex: number }>();
    if (showLoopBoundaries && loopScopes.length > 0) {
      // Sort shallow-to-deep so innermost loop owns the badge on shared nodes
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
      if (
        n.data.loopBadge === info?.badge &&
        n.data.loopColorIndex === info?.colorIndex &&
        Boolean(n.data.isHighlighted) === isHighlighted &&
        n.data.nodeNumber === liveNum
      ) {
        return n;
      }
      return {
        ...n,
        data: {
          ...n.data,
          nodeNumber: liveNum,
          loopBadge: info?.badge,
          loopColorIndex: info?.colorIndex,
          isHighlighted,
        },
      };
    });
  }, [highlightedNodeId, loopScopes, nodeNumberById, nodes, showLoopBoundaries]);

  const handleAutoLayout = useCallback(() => {
    if (isLocked || nodes.length === 0) return;
    const arranged = autoLayoutNodes(nodes, edges);
    setNodes(arranged);
    setDirty(true);
    setTimeout(() => {
      rfInstanceRef.current?.fitView({ padding: 0.16, duration: 350 });
    }, 35);
    showToast('Auto-arranged nodes cleanly — click Save to keep positions');
  }, [edges, isLocked, nodes, setNodes, showToast]);

  // Keyboard shortcut: Shift+L to Auto-Layout canvas
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (pageTab !== 'canvas' || isLocked) return;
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
      if (e.shiftKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        handleAutoLayout();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleAutoLayout, isLocked, pageTab]);

  useEffect(() => {
    void (async () => {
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
      if (wfs.length > 0) {
        loadWorkflowIntoCanvas(wfs[0]);
      }
    })();

    return () => {
      unsubscribeRef.current?.();
    };
  }, [loadWorkflowIntoCanvas]);

  // Sync runtime badges and lock flag into React Flow node data
  useEffect(() => {
    setNodes((prev) =>
      prev.map((n) => ({
        ...n,
        draggable: !isLocked,
        data: {
          ...n.data,
          runtime: nodeRuntime[n.id],
          isLocked,
        },
      }))
    );
  }, [nodeRuntime, isLocked, setNodes]);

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
      setIsRunning(true);
      setNodeRuntime({});
      setLiveItems([]);
      setTraceEvents([]);
      setActiveNodeId(null);
      setActiveHud({ nodeLabel: 'Initializing pipeline...', status: 'running' });

      const pushTrace = (entry: Omit<LiveTraceEvent, 'id' | 'time'>) => {
        const nowTime = new Date().toLocaleTimeString('th-TH', { hour12: false });
        setTraceEvents((prev) => [
          { ...entry, id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, time: nowTime },
          ...prev.slice(0, 499),
        ]);
      };

      try {
        const summary = await api.startExecution(opts);
        setCurrentExecution(summary);

        unsubscribeRef.current = api.subscribeExecutionStream(
          summary.id,
          (ev) => {
            if (ev.type === 'execution:started') {
              setCurrentExecution(ev.execution);
            } else if (ev.type === 'node:started') {
              setActiveNodeId(ev.nodeId);
              setActiveHud({ nodeLabel: ev.nodeLabel, status: 'running' });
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
              });
            }
          },
          () => {
            setIsRunning(false);
            setActiveNodeId(null);
          }
        );
      } catch (err) {
        setIsRunning(false);
        setActiveNodeId(null);
        setActiveHud(null);
        showToast(err instanceof Error ? err.message : 'Execution failed to start');
      }
    },
    [showToast]
  );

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

  const handleStop = async () => {
    if (!currentExecution) return;
    await api.stopExecution(currentExecution.id);
    showToast('Stop signal sent');
  };

  const handleConnect = useCallback(
    (connection: RFConnection) => {
      if (isLocked) return;
      const label =
        connection.sourceHandle === 'item'
          ? 'Each Item'
          : connection.sourceHandle === 'done'
            ? 'Done'
            : connection.sourceHandle === 'true'
              ? 'True'
              : connection.sourceHandle === 'false'
                ? 'False'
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
                    : connection.sourceHandle === 'item'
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
    [isLocked, setEdges]
  );

  const handleAddNode = (type: NodeType) => {
    if (isLocked) return;
    const count = nodes.filter((n) => n.data.nodeType === type).length + 1;
    const id = `${type.split('_')[0]}_${Date.now().toString(36).slice(-4)}`;
    const nextNum = getNextNodeNumber(nodes.map((n) => ({ nodeNumber: n.data.nodeNumber })));
    const newNode: Node<CanvasNodeData> = {
      id,
      type: 'workflowNode',
      position: { x: 160 + (nodes.length % 5) * 140, y: 120 + Math.floor(nodes.length / 5) * 160 },
      draggable: !isLocked,
      data: {
        label: `${NODE_META[type].title} ${count}`,
        nodeNumber: nextNum,
        nodeType: type,
        config: createDefaultNodeConfig(type),
        isLocked,
        onRunToNode: (nid) => runHandlerRef.current(nid),
        onOpenMapper: (nid) => openMapperRef.current(nid),
        onOpenCodeEditor: (nid) => openCodeRef.current(nid),
      },
    };
    setNodes((prev) => [...prev, newNode]);
    setSelectedNodeId(id);
    setDirty(true);
  };

  const handleAddCustomNode = (def: CustomNodeDefinition) => {
    if (isLocked || !activeWorkflowId) return;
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
      draggable: !isLocked,
      data: {
        label: def.name,
        nodeNumber: nextNum,
        nodeType: 'custom_node',
        config: {
          customNodeId: def.id,
          customNodeName: def.name,
          params: defaultParams,
        },
        isLocked,
        onRunToNode: (nid) => runHandlerRef.current(nid),
        onOpenMapper: (nid) => openMapperRef.current(nid),
        onOpenCodeEditor: (nid) => openCodeRef.current(nid),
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

  // Shared n8n-style upstream context & grouped variable picker analysis
  const graphNodesForAnalysis = useMemo(
    () =>
      nodes.map((n) => ({
        id: n.id,
        type: n.data.nodeType,
        label: n.data.label,
        nodeNumber: nodeNumberById[n.id],
        position: n.position,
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

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-slate-950 text-slate-100">
      {/* Top Navbar */}
      <header className="flex h-13 shrink-0 items-center justify-between gap-3 border-b border-slate-800 bg-slate-900 px-4">
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 font-black text-white shadow-lg shadow-indigo-500/25">
              A
            </div>
            <div>
              <div className="text-xs font-bold tracking-tight text-white">API Ops Flow</div>
              <div className="text-[10px] text-slate-400">Production API Pipeline</div>
            </div>
          </div>

          <nav className="flex items-center gap-1 rounded-xl border border-slate-800 bg-slate-950 p-1 text-xs">
            <button
              type="button"
              onClick={() => setPageTab('canvas')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1 font-medium transition ${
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
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1 font-medium transition ${
                pageTab === 'connections'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <KeyRound className="h-3.5 w-3.5" /> Connections & Auth
            </button>
            <button
              type="button"
              onClick={() => setPageTab('custom_mcp')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1 font-medium transition ${
                pageTab === 'custom_mcp'
                  ? 'bg-fuchsia-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Puzzle className="h-3.5 w-3.5" /> Custom Nodes & MCP
              {pendingReviewCount > 0 && (
                <span className="rounded-full bg-amber-400 px-1.5 py-0.2 text-[10px] font-bold text-slate-950">
                  {pendingReviewCount}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setPageTab('audit')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1 font-medium transition ${
                pageTab === 'audit'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <History className="h-3.5 w-3.5" /> Audit Logs
            </button>
          </nav>
        </div>

        {/* Center/Right Controls */}
        <div className="flex items-center gap-2.5">
          {/* Global Environment Switcher */}
          <div className="flex items-center gap-1 rounded-xl border border-slate-700 bg-slate-950 p-1 text-[11px] font-bold">
            {(['DEV', 'UAT', 'PROD'] as const).map((env) => (
              <button
                key={env}
                type="button"
                onClick={() => setActiveEnv(env)}
                className={`rounded-lg px-2.5 py-1 transition ${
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
                onClick={() => void handleToggleLock()}
                title={isLocked ? 'Unlock Canvas (Builder Mode)' : 'Lock Canvas (Run-Only Mode)'}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                  isLocked
                    ? 'border-amber-500/50 bg-amber-500/15 text-amber-200'
                    : 'border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700'
                }`}
              >
                {isLocked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
                {isLocked ? 'Run-Only' : 'Builder'}
              </button>

              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveWorkflow(false)}
                className="relative inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-100 hover:bg-slate-700"
              >
                <Save className="h-3.5 w-3.5 text-indigo-400" />
                Save
                {dirty && <span className="h-2 w-2 rounded-full bg-amber-400" />}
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
        </div>
      </header>

      {/* PROD Safety Warning Banner */}
      {activeEnv === 'PROD' && (
        <div className="flex shrink-0 items-center justify-center gap-2 bg-rose-600 px-4 py-1 text-xs font-bold text-white">
          <AlertTriangle className="h-3.5 w-3.5" />
          PRODUCTION ENVIRONMENT ACTIVE — Mutating requests will fire against live PROD endpoints (Confirmation required)
        </div>
      )}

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
        <ConnectionsPage connections={connections} onRefresh={refreshConnections} />
      ) : pageTab === 'custom_mcp' ? (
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
      ) : pageTab === 'audit' ? (
        <AuditLogsPage onRetryFailedFromAudit={(ex) => void handleRetryFromAudit(ex)} />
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
                  disabled={isLocked}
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
                {isLocked && (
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
                      disabled={isLocked || !activeWorkflowId}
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
                          disabled={isLocked || !activeWorkflowId}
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
                  onNodesChange(changes);
                  if (changes.some((c) => c.type === 'position' || c.type === 'remove')) {
                    setDirty(true);
                  }
                }}
                onEdgesChange={(changes) => {
                  if (isLocked && changes.some((c) => c.type === 'remove')) return;
                  onEdgesChange(changes);
                  if (changes.some((c) => c.type === 'remove')) setDirty(true);
                }}
                onConnect={handleConnect}
                onNodeClick={(_e, node) => setSelectedNodeId(node.id)}
                onPaneClick={() => setSelectedNodeId(null)}
                deleteKeyCode={isLocked ? null : ['Delete', 'Backspace']}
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
                <Panel position="top-left" className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={isLocked || nodes.length === 0}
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
                </Panel>
                <Controls />
                <MiniMap
                  nodeColor={(n) => {
                    const t = (n.data as CanvasNodeData)?.nodeType;
                    if (t === 'excel_input' || t === 'manual_form') return '#34d399';
                    if (t === 'field_mapper') return '#a78bfa';
                    if (t === 'code') return '#eab308';
                    if (t === 'custom_node') return '#e879f9';
                    if (t === 'loop' || t === 'if_condition') return '#fbbf24';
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
              config={selectedNode.data.config}
              lastOutput={nodeOutputs[selectedNode.id]}
              connections={connections}
              customNodes={customNodes}
              upstreamAnalysis={upstreamAnalysis}
              isLocked={isLocked}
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
              onDeleteNode={() => {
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

      {/* Signature Drag & Drop Field Mapper Modal */}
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
          isLocked={isLocked}
        />
      )}

      {/* Code Node Modal (JavaScript & Python) */}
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
          isLocked={isLocked}
        />
      )}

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
