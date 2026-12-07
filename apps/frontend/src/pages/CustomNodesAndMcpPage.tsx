import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Blocks,
  Bot,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Database,
  Eye,
  EyeOff,
  Globe,
  Loader2,
  Play,
  Plus,
  PlugZap,
  Puzzle,
  RefreshCw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  DEFAULT_JS_ALL_ITEMS_CODE,
  isMutatingDbOperation,
  type CodeExecutionMode,
  type CodeLanguage,
  type ComponentPort,
  type CustomNodeDefinition,
  type CustomNodeKind,
  type CustomNodeParam,
  type DbOperationConfig,
  type HttpRequestConfig,
  type ReviewStatus,
  type WorkflowListItem,
} from '@api-ops/shared';
import { api } from '../api/client';
import { McpAuditPanel } from '../components/McpAuditPanel';
import { SyntaxEditor } from '../components/SyntaxEditor';

interface CustomNodesAndMcpPageProps {
  customNodes: CustomNodeDefinition[];
  workflows: WorkflowListItem[];
  initialSelectedCustomNodeId?: string | null;
  onRefreshAll: () => Promise<void>;
  onOpenWorkflowOnCanvas: (wf: WorkflowListItem) => void;
  onOpenComponentOnCanvas: (comp: CustomNodeDefinition) => void;
}

const STATUS_PILL: Record<ReviewStatus, string> = {
  pending_review: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
  approved: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
  rejected: 'border-rose-500/40 bg-rose-500/15 text-rose-300',
};

const PORT_COLORS = ['emerald', 'indigo', 'amber', 'rose', 'sky', 'violet', 'cyan'];

function createBlankDraft(
  kind: CustomNodeKind = 'code'
): Omit<CustomNodeDefinition, 'id' | 'createdAt' | 'updatedAt'> {
  if (kind === 'composite') {
    return {
      name: '',
      description: '',
      kind: 'composite',
      category: 'Action',
      color: 'emerald',
      language: 'javascript',
      mode: 'per_item',
      timeoutMs: 15000,
      paramsSchema: [
        {
          name: 'tableName',
          label: 'Target Table',
          type: 'string',
          required: true,
          defaultValue: 'demo_customers',
          description: '',
          options: [],
        },
      ],
      code: '',
      inputPorts: [{ id: 'in', label: 'In', description: '', color: 'indigo' }],
      outputPorts: [
        { id: 'success', label: 'Success', description: '', color: 'emerald' },
        { id: 'error', label: 'Error', description: '', color: 'rose' },
      ],
      subGraph: undefined,
      sampleInput: [{ email: 'test@company.co.th', full_name: 'Test User' }],
      reviewStatus: 'approved',
      createdBy: 'human',
      reviewNote: '',
    };
  }
  return {
    name: '',
    description: '',
    kind: 'code',
    category: 'Transform',
    color: 'fuchsia',
    language: 'javascript',
    mode: 'per_item',
    timeoutMs: 10000,
    paramsSchema: [
      {
        name: 'defaultDept',
        label: 'Default Department',
        type: 'string',
        required: false,
        defaultValue: 'DEPT_GENERAL',
        description: '',
        options: [],
      },
    ],
    code: `// Available: item, index, originalRow, params, nodes, context
return {
  ...item,
  departmentCode: item.departmentCode || params.defaultDept,
};`,
    inputPorts: [{ id: 'in', label: 'In', description: '', color: 'indigo' }],
    outputPorts: [{ id: 'out', label: 'Out', description: '', color: 'indigo' }],
    subGraph: undefined,
    sampleInput: [{ email: 'sample@company.co.th', name: 'Somchai' }],
    reviewStatus: 'approved',
    createdBy: 'human',
    reviewNote: '',
  };
}

export function CustomNodesAndMcpPage({
  customNodes,
  workflows,
  initialSelectedCustomNodeId,
  onRefreshAll,
  onOpenWorkflowOnCanvas,
  onOpenComponentOnCanvas,
}: CustomNodesAndMcpPageProps) {
  const [subTab, setSubTab] = useState<'nodes' | 'mcp' | 'audit'>('nodes');
  const [mcpAuditTruncatedCount, setMcpAuditTruncatedCount] = useState(0);
  const [statusFilter, setStatusFilter] = useState<'all' | ReviewStatus>('all');
  const [kindFilter, setKindFilter] = useState<'all' | CustomNodeKind>('all');
  const [selectedId, setSelectedId] = useState<string | 'new'>(
    initialSelectedCustomNodeId ?? customNodes[0]?.id ?? 'new'
  );
  const [draft, setDraft] = useState(() => {
    const initial =
      customNodes.find((c) => c.id === initialSelectedCustomNodeId) ?? customNodes[0];
    return initial ? structuredClone(initial) : createBlankDraft('composite');
  });
  const [sampleJsonText, setSampleJsonText] = useState(() =>
    JSON.stringify(draft.sampleInput ?? [], null, 2)
  );
  const [reviewNote, setReviewNote] = useState(draft.reviewNote ?? '');
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmRotateMcp, setConfirmRotateMcp] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testDryRun, setTestDryRun] = useState(true);
  const [testOutput, setTestOutput] = useState<{
    result: unknown;
    logs: string[];
    durationMs: number;
  } | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // MCP Settings state
  const [mcpSettings, setMcpSettings] = useState<{
    enabled: boolean;
    token: string;
    endpointUrl: string;
    tools: Array<{ name: string; description: string }>;
    clientConfigSnippet: Record<string, unknown>;
  } | null>(null);
  const [showToken, setShowToken] = useState(false);
  const [copiedConfig, setCopiedConfig] = useState(false);
  const [copiedToken, setCopiedToken] = useState(false);

  const loadMcpSettings = useCallback(async () => {
    const s = await api.getMcpSettings();
    setMcpSettings(s);
  }, []);

  useEffect(() => {
    void loadMcpSettings();
  }, [loadMcpSettings]);

  useEffect(() => {
    if (initialSelectedCustomNodeId) {
      const found = customNodes.find((c) => c.id === initialSelectedCustomNodeId);
      if (found) {
        setSelectedId(found.id);
        setDraft(structuredClone(found));
        setSampleJsonText(JSON.stringify(found.sampleInput ?? [], null, 2));
        setReviewNote(found.reviewNote ?? '');
        setSubTab('nodes');
      }
    }
  }, [initialSelectedCustomNodeId, customNodes]);

  const pendingWorkflows = workflows.filter((w) => w.reviewStatus === 'pending_review');
  const pendingCustomNodesCount = customNodes.filter((c) => c.reviewStatus === 'pending_review').length;

  const filteredNodes = customNodes.filter((c) => {
    if (statusFilter !== 'all' && c.reviewStatus !== statusFilter) return false;
    if (kindFilter !== 'all' && (c.kind ?? 'code') !== kindFilter) return false;
    return true;
  });

  const isComposite = (draft.kind ?? 'code') === 'composite';

  const selectNode = (cn: CustomNodeDefinition) => {
    setSelectedId(cn.id);
    setDraft(structuredClone(cn));
    setSampleJsonText(JSON.stringify(cn.sampleInput ?? [], null, 2));
    setReviewNote(cn.reviewNote ?? '');
    setTestOutput(
      cn.lastTestOutput && typeof cn.lastTestOutput === 'object'
        ? (cn.lastTestOutput as { result: unknown; logs: string[]; durationMs: number })
        : null
    );
    setTestError(null);
    setStatusMsg(null);
    setErrorMsg(null);
    setConfirmDeleteId(null);
  };

  const startNew = (kind: CustomNodeKind = 'composite') => {
    const blank = createBlankDraft(kind);
    setSelectedId('new');
    setDraft(blank);
    setSampleJsonText(JSON.stringify(blank.sampleInput, null, 2));
    setReviewNote('');
    setTestOutput(null);
    setTestError(null);
    setStatusMsg(null);
    setErrorMsg(null);
    setConfirmDeleteId(null);
  };

  const handleSave = async (): Promise<CustomNodeDefinition | null> => {
    if (!draft.name.trim()) return null;
    if (!isComposite && !draft.code.trim()) return null;
    let parsedSample: unknown[] = [];
    try {
      const p = JSON.parse(sampleJsonText || '[]');
      parsedSample = Array.isArray(p) ? p : [p];
    } catch {
      setTestError('Sample Input must be valid JSON array');
      return null;
    }

    setSaving(true);
    setStatusMsg(null);
    try {
      if (selectedId === 'new') {
        const created = await api.createCustomNode({
          name: draft.name.trim(),
          description: draft.description,
          kind: draft.kind ?? 'code',
          category: draft.category,
          color: draft.color,
          language: draft.language,
          mode: draft.mode,
          timeoutMs: draft.timeoutMs,
          paramsSchema: draft.paramsSchema,
          code: draft.code,
          inputPorts: draft.inputPorts,
          outputPorts: draft.outputPorts,
          subGraph: draft.subGraph,
          sampleInput: parsedSample,
          reviewStatus: 'approved',
        });
        await onRefreshAll();
        selectNode(created);
        setStatusMsg(
          isComposite
            ? 'Component created! Click "Open & Edit Subgraph on Canvas" to wire its internal nodes.'
            : 'Custom Node created & published to Node Palette'
        );
        return created;
      } else {
        const updated = await api.updateCustomNode(selectedId, {
          name: draft.name.trim(),
          description: draft.description,
          kind: draft.kind ?? 'code',
          category: draft.category,
          color: draft.color,
          language: draft.language,
          mode: draft.mode,
          timeoutMs: draft.timeoutMs,
          paramsSchema: draft.paramsSchema,
          code: draft.code,
          inputPorts: draft.inputPorts,
          outputPorts: draft.outputPorts,
          subGraph: draft.subGraph,
          sampleInput: parsedSample,
        });
        await onRefreshAll();
        selectNode(updated);
        setStatusMsg(isComposite ? 'Component settings saved' : 'Custom Node saved');
        return updated;
      }
    } finally {
      setSaving(false);
    }
  };

  const handleReviewNode = async (status: ReviewStatus) => {
    if (selectedId === 'new') return;
    const updated = await api.reviewCustomNode(selectedId, status, reviewNote);
    await onRefreshAll();
    selectNode(updated);
    setStatusMsg(
      status === 'approved'
        ? 'Approved! Now available in the Canvas Node Palette and permitted on PROD.'
        : `Marked as ${status}`
    );
  };

  const handleTest = async () => {
    setTesting(true);
    setTestError(null);
    try {
      let parsedSample: unknown[] = [];
      const p = JSON.parse(sampleJsonText || '[]');
      parsedSample = Array.isArray(p) ? p : [p];

      if (isComposite) {
        let targetId = selectedId;
        if (targetId === 'new') {
          const saved = await handleSave();
          if (!saved) return;
          targetId = saved.id;
        }
        const res = await api.testCustomNode(targetId, {
          sampleInput: parsedSample,
          env: 'DEV',
          dryRun: testDryRun,
        });
        setTestOutput({ result: res.result, logs: res.logs, durationMs: res.durationMs });
        await onRefreshAll();
      } else if (selectedId !== 'new') {
        await api.updateCustomNode(selectedId, {
          code: draft.code,
          language: draft.language,
          mode: draft.mode,
          paramsSchema: draft.paramsSchema,
          sampleInput: parsedSample,
        });
        const res = await api.testCustomNode(selectedId, { sampleInput: parsedSample });
        setTestOutput({ result: res.result, logs: res.logs, durationMs: res.durationMs });
        await onRefreshAll();
      } else {
        const res = await api.testCode({
          language: draft.language,
          mode: draft.mode,
          code: draft.code,
          timeoutMs: draft.timeoutMs,
          items: parsedSample,
        });
        setTestOutput({ result: res.result, logs: res.logs, durationMs: res.durationMs });
      }
    } catch (err) {
      setTestError(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  };

  const handleDelete = async () => {
    if (selectedId === 'new') return;
    const targetId = selectedId;
    const targetName = draft.name;
    setDeleting(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await api.deleteCustomNode(targetId);
      setConfirmDeleteId(null);
      const remaining = customNodes.filter((c) => c.id !== targetId);
      await onRefreshAll();
      if (remaining[0]) {
        selectNode(remaining[0]);
      } else {
        startNew('composite');
      }
      setStatusMsg(`Deleted "${targetName}"`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setDeleting(false);
    }
  };

  // Detect any mutating DB/HTTP nodes inside a composite component for human reviewers!
  const innerMutatingActions = isComposite
    ? (draft.subGraph?.nodes ?? [])
        .map((n) => {
          if (n.type === 'http_request') {
            const c = n.data.config as Partial<HttpRequestConfig>;
            if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(String(c.method ?? ''))) {
              return `${c.method} ${c.path || ''} (${n.data.label})`;
            }
          }
          if (n.type === 'db_operation') {
            const c = n.data.config as Partial<DbOperationConfig>;
            if (isMutatingDbOperation(c)) {
              return `DB ${String(c.operation ?? '').toUpperCase()} ${c.table || '(SQL)'} (${n.data.label})`;
            }
          }
          return null;
        })
        .filter((x): x is string => Boolean(x))
    : [];

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Sub-navigation bar */}
      <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/90 px-5 py-2.5">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setSubTab('nodes')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              subTab === 'nodes'
                ? 'bg-fuchsia-600 text-white'
                : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
            }`}
          >
            <Blocks className="h-3.5 w-3.5" />
            Components, Custom Nodes & Review Queue
            {pendingCustomNodesCount + pendingWorkflows.length > 0 && (
              <span className="rounded-full bg-amber-400 px-1.5 py-0.2 text-[10px] font-bold text-slate-950">
                {pendingCustomNodesCount + pendingWorkflows.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setSubTab('mcp')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              subTab === 'mcp'
                ? 'bg-indigo-600 text-white'
                : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
            }`}
          >
            <PlugZap className="h-3.5 w-3.5" />
            MCP Server (AI Agent Bridge)
          </button>

          <button
            type="button"
            onClick={() => setSubTab('audit')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              subTab === 'audit'
                ? 'bg-sky-600 text-white'
                : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
            }`}
          >
            <Activity className="h-3.5 w-3.5" />
            MCP Audit &amp; Context Analytics
            {mcpAuditTruncatedCount > 0 && (
              <span className="rounded-full bg-amber-400 px-1.5 py-0.2 text-[10px] font-bold text-slate-950">
                {mcpAuditTruncatedCount}
              </span>
            )}
          </button>
        </div>

        <button
          type="button"
          onClick={() => void onRefreshAll()}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-700"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>
      </div>

      {subTab === 'audit' ? (
        <McpAuditPanel
          onStatsLoaded={(s) => setMcpAuditTruncatedCount(s.truncatedCount)}
        />
      ) : subTab === 'mcp' ? (
        /* MCP SERVER SETUP SUB-TAB */
        <div className="flex-1 overflow-y-auto p-6">
          <div className="mx-auto max-w-4xl space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900 p-5">
              <div className="flex items-center gap-3">
                <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-indigo-500/40 bg-indigo-500/15 text-indigo-300">
                  <Bot className="h-6 w-6" />
                </div>
                <div>
                  <h1 className="text-base font-bold text-slate-50">
                    Built-in MCP Server (Streamable HTTP)
                  </h1>
                  <p className="text-xs text-slate-400">
                    เชื่อม AI Agent (Antigravity, Cursor, Claude Code) ให้เข้ามาดู DB/API Schema สร้าง Component Node และ Draft Workflow เพื่อให้คนตรวจ & กด Approve
                  </p>
                </div>
              </div>

              {mcpSettings && (
                <button
                  type="button"
                  onClick={async () => {
                    await api.setMcpEnabled(!mcpSettings.enabled);
                    await loadMcpSettings();
                  }}
                  className={`rounded-xl px-4 py-2 text-xs font-bold transition ${
                    mcpSettings.enabled
                      ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                      : 'bg-slate-700 text-slate-300 hover:bg-slate-600'
                  }`}
                >
                  {mcpSettings.enabled ? 'MCP Enabled' : 'MCP Disabled'}
                </button>
              )}
            </div>

            {/* Security Guardrails Card */}
            <div className="grid grid-cols-3 gap-3">
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-3.5 text-xs">
                <div className="mb-1 flex items-center gap-1.5 font-semibold text-emerald-300">
                  <ShieldCheck className="h-4 w-4" /> Zero Secret Leakage
                </div>
                <p className="text-slate-400">
                  Agent มองเห็นเฉพาะชื่อ Connection, ชื่อ Header และ DB Metadata เท่านั้น ไม่มีทางอ่านค่า API Key หรือ DB Password ได้
                </p>
              </div>
              <div className="rounded-xl border border-rose-500/30 bg-rose-950/20 p-3.5 text-xs">
                <div className="mb-1 flex items-center gap-1.5 font-semibold text-rose-300">
                  <ShieldCheck className="h-4 w-4" /> PROD Strictly Blocked
                </div>
                <p className="text-slate-400">
                  บล็อกการยิง PROD และการดู DB Schema บน PROD ทุกกรณี (ให้เทสต์ได้เฉพาะ DEV / UAT / Sandbox)
                </p>
              </div>
              <div className="rounded-xl border border-amber-500/30 bg-amber-950/20 p-3.5 text-xs">
                <div className="mb-1 flex items-center gap-1.5 font-semibold text-amber-300">
                  <Sparkles className="h-4 w-4" /> Human-in-the-Loop
                </div>
                <p className="text-slate-400">
                  ทุก Component, Custom Node และ Workflow ที่ Agent สร้างจะติดสถานะ Pending Review จนกว่าคนจะกด Approve
                </p>
              </div>
            </div>

            {mcpSettings && (
              <>
                <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900 p-5 text-xs">
                  <div>
                    <label className="mb-1 block text-slate-400">MCP Endpoint URL</label>
                    <input
                      readOnly
                      value={mcpSettings.endpointUrl}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sky-300"
                    />
                  </div>

                  <div>
                    <label className="mb-1 block text-slate-400">
                      MCP Bearer Token (Authorization: Bearer ...)
                    </label>
                    <div className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <input
                          readOnly
                          type={showToken ? 'text' : 'password'}
                          value={mcpSettings.token}
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 pr-9 font-mono text-amber-300"
                        />
                        <button
                          type="button"
                          onClick={() => setShowToken((v) => !v)}
                          className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-50"
                        >
                          {showToken ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          await navigator.clipboard.writeText(mcpSettings.token);
                          setCopiedToken(true);
                          setTimeout(() => setCopiedToken(false), 1800);
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-slate-200 hover:bg-slate-700"
                      >
                        {copiedToken ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                        {copiedToken ? 'Copied' : 'Copy'}
                      </button>
                      {confirmRotateMcp ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={async () => {
                              setConfirmRotateMcp(false);
                              await api.rotateMcpToken();
                              await loadMcpSettings();
                            }}
                            className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-3 py-2 font-bold text-white hover:bg-amber-500"
                          >
                            Confirm Rotate
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmRotateMcp(false)}
                            className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-2 text-slate-300 hover:bg-slate-700"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmRotateMcp(true)}
                          className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-2 text-amber-200 hover:bg-amber-500/25"
                        >
                          <RefreshCw className="h-3.5 w-3.5" /> Rotate
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                <div className="space-y-2 rounded-2xl border border-slate-800 bg-slate-900 p-5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-50">
                      MCP Client Config JSON (นำไปแปะใน Antigravity / Cursor / Claude Code)
                    </span>
                    <button
                      type="button"
                      onClick={async () => {
                        await navigator.clipboard.writeText(
                          JSON.stringify(mcpSettings.clientConfigSnippet, null, 2)
                        );
                        setCopiedConfig(true);
                        setTimeout(() => setCopiedConfig(false), 1800);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1 text-xs font-semibold text-white hover:bg-indigo-500"
                    >
                      {copiedConfig ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      {copiedConfig ? 'Copied Config!' : 'Copy Config'}
                    </button>
                  </div>
                  <SyntaxEditor
                    value={JSON.stringify(mcpSettings.clientConfigSnippet, null, 2)}
                    onChange={() => {}}
                    language="json"
                    readOnly
                    height="190px"
                  />
                </div>

                <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5">
                  <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Exposed MCP Tools ({mcpSettings.tools.length})
                  </h3>
                  <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                    {mcpSettings.tools.map((t) => (
                      <div key={t.name} className="rounded-xl border border-slate-800 bg-slate-950 p-3">
                        <div className="font-mono text-xs font-bold text-indigo-300">{t.name}</div>
                        <p className="mt-1 text-[11px] text-slate-400">{t.description}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      ) : (
        /* COMPONENTS, CUSTOM NODES & AI REVIEW QUEUE SUB-TAB */
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {pendingWorkflows.length > 0 && (
            <div className="border-b border-amber-500/30 bg-amber-950/30 px-5 py-2.5">
              <div className="mb-1.5 flex items-center gap-2 text-xs font-semibold text-amber-300">
                <Bot className="h-4 w-4" />
                AI Draft Workflows Awaiting Human Review ({pendingWorkflows.length})
              </div>
              <div className="flex flex-wrap gap-2">
                {pendingWorkflows.map((wf) => (
                  <div
                    key={wf.id}
                    className="flex items-center gap-2 rounded-xl border border-amber-500/40 bg-slate-900 px-3 py-1.5 text-xs"
                  >
                    <span className="font-semibold text-slate-50">{wf.name}</span>
                    <span className="text-[10px] text-slate-400">
                      ({wf.nodeCount} nodes)
                    </span>
                    <button
                      type="button"
                      onClick={() => onOpenWorkflowOnCanvas(wf)}
                      className="rounded-md bg-indigo-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-indigo-500"
                    >
                      Inspect on Canvas
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await api.reviewWorkflow(wf.id, 'approved', 'Approved by human');
                        await onRefreshAll();
                      }}
                      className="rounded-md bg-emerald-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-emerald-500"
                    >
                      Approve
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex min-h-0 flex-1 overflow-hidden">
            {/* Left List */}
            <div className="flex w-84 shrink-0 flex-col border-r border-slate-800 bg-slate-900/70 p-4">
              <div className="mb-2.5 flex items-center justify-between gap-1">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Library ({customNodes.length})
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => startNew('composite')}
                    title="Create Composite Component (Subgraph)"
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
                  >
                    <Plus className="h-3 w-3" /> Component
                  </button>
                  <button
                    type="button"
                    onClick={() => startNew('code')}
                    title="Create JS/Python Code Node"
                    className="inline-flex items-center gap-1 rounded-lg bg-fuchsia-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-fuchsia-500"
                  >
                    <Plus className="h-3 w-3" /> Code
                  </button>
                </div>
              </div>

              {/* Kind Filter Pills */}
              <div className="mb-2 flex gap-1 text-[10px]">
                {(['all', 'composite', 'code'] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setKindFilter(k)}
                    className={`rounded-md px-2 py-1 font-semibold ${
                      kindFilter === k
                        ? k === 'composite'
                          ? 'bg-emerald-600 text-white'
                          : 'bg-fuchsia-600 text-white'
                        : 'bg-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {k === 'all' ? 'All Types' : k === 'composite' ? 'Components' : 'Code (JS/PY)'}
                  </button>
                ))}
              </div>

              {/* Status Filter Pills */}
              <div className="mb-3 flex flex-wrap gap-1 text-[10px]">
                {(['all', 'pending_review', 'approved', 'rejected'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setStatusFilter(st)}
                    className={`rounded-md px-2 py-0.5 font-medium capitalize ${
                      statusFilter === st
                        ? 'bg-indigo-600 text-white'
                        : 'bg-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {st.replace('_', ' ')}
                  </button>
                ))}
              </div>

              <div className="flex-1 space-y-1.5 overflow-y-auto">
                {filteredNodes.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-800 p-6 text-center text-xs text-slate-500">
                    ยังไม่มีรายการ — กด <strong>+ Component</strong> เพื่อสร้าง ComfyUI-style Subgraph หรือเลือกหลายโหนดบน Canvas แล้วกด Group
                  </div>
                ) : (
                  filteredNodes.map((cn) => {
                    const cnIsComp = (cn.kind ?? 'code') === 'composite';
                    return (
                      <button
                        key={cn.id}
                        type="button"
                        onClick={() => selectNode(cn)}
                        className={`flex w-full flex-col gap-1 rounded-xl border px-3 py-2.5 text-left transition ${
                          selectedId === cn.id
                            ? cnIsComp
                              ? 'border-emerald-500 bg-emerald-500/15'
                              : 'border-fuchsia-500 bg-fuchsia-500/15'
                            : 'border-slate-800 bg-slate-900 hover:border-slate-700'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-1.5">
                            {cnIsComp ? (
                              <Blocks className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                            ) : (
                              <Code2 className="h-3.5 w-3.5 shrink-0 text-fuchsia-400" />
                            )}
                            <span className="truncate text-xs font-semibold text-slate-50">
                              {cn.name}
                            </span>
                          </div>
                          <span
                            className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase ${
                              cnIsComp
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : 'bg-slate-800 text-amber-300'
                            }`}
                          >
                            {cnIsComp
                              ? `${cn.subGraph?.nodes.length ?? 0} nodes`
                              : cn.language === 'python'
                                ? 'PY'
                                : 'JS'}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-1 text-[10px]">
                          <span
                            className={`rounded border px-1.5 py-0.2 font-medium ${STATUS_PILL[cn.reviewStatus]}`}
                          >
                            {cn.reviewStatus.replace('_', ' ')}
                          </span>
                          <span className="inline-flex items-center gap-1 text-slate-400">
                            {cn.createdBy === 'mcp-agent' && <Bot className="h-3 w-3 text-indigo-400" />}
                            {cn.createdBy}
                          </span>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {/* Right Review & Workbench */}
            <div className="flex-1 overflow-y-auto p-6">
              <div className="mx-auto max-w-4xl space-y-4 text-xs">
                {/* Header & Review Actions */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <h1 className="text-base font-bold text-slate-50">
                        {selectedId === 'new'
                          ? isComposite
                            ? 'Create Reusable Component Node (Subgraph)'
                            : 'Create Reusable Code Node (JS / Python)'
                          : draft.name}
                      </h1>
                      <span
                        className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-bold uppercase ${
                          isComposite
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-fuchsia-500/20 text-fuchsia-300'
                        }`}
                      >
                        {isComposite ? 'Composite Component' : 'Code Node'}
                      </span>
                      {selectedId !== 'new' && (
                        <span
                          className={`rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase ${
                            STATUS_PILL[draft.reviewStatus]
                          }`}
                        >
                          {draft.reviewStatus.replace('_', ' ')}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-400">
                      {isComposite
                        ? 'รวมหลายโหนดย่อย (DB Insert/Delete, HTTP API, If, Field Mapper) เป็น Component 1 กล่องพร้อม Named Ports & Form Params'
                        : 'กำหนด Dynamic Form Parameters + โค้ด Handler (JS/Python) เพื่อสร้างเป็นโหนดสำเร็จรูปในแถบ Add Node'}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    {isComposite && selectedId !== 'new' && (
                      <button
                        type="button"
                        onClick={async () => {
                          const latest = (await handleSave()) ?? (draft as CustomNodeDefinition);
                          onOpenComponentOnCanvas(latest);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 font-bold text-white hover:bg-emerald-500"
                      >
                        <Blocks className="h-3.5 w-3.5" /> Open Subgraph on Canvas
                      </button>
                    )}
                    {selectedId !== 'new' &&
                      (confirmDeleteId === selectedId ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={deleting}
                            onClick={() => void handleDelete()}
                            className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-3 py-1.5 font-bold text-white hover:bg-rose-500 disabled:opacity-50"
                          >
                            {deleting ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Trash2 className="h-3.5 w-3.5" />
                            )}
                            {deleting ? 'Deleting...' : 'Confirm Delete'}
                          </button>
                          <button
                            type="button"
                            disabled={deleting}
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-slate-300 hover:bg-slate-700"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(selectedId)}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 px-3 py-1.5 text-rose-300 hover:bg-rose-500/15"
                        >
                          <Trash2 className="h-3.5 w-3.5" /> Delete
                        </button>
                      ))}
                    <button
                      type="button"
                      disabled={saving || !draft.name.trim()}
                      onClick={() => void handleSave()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                    >
                      <Save className="h-3.5 w-3.5" /> {saving ? 'Saving...' : 'Save'}
                    </button>
                  </div>
                </div>

                {/* Human Review Approval Bar */}
                {selectedId !== 'new' && (
                  <div
                    className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-3.5 ${
                      draft.reviewStatus === 'pending_review'
                        ? 'border-amber-500/50 bg-amber-950/30'
                        : 'border-slate-800 bg-slate-900'
                    }`}
                  >
                    <div className="flex flex-1 items-center gap-2">
                      <span className="shrink-0 font-semibold text-slate-200">Human Review:</span>
                      <input
                        value={reviewNote}
                        onChange={(e) => setReviewNote(e.target.value)}
                        placeholder="Optional review note..."
                        className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleReviewNode('approved')}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3.5 py-1.5 font-bold text-white hover:bg-emerald-500"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" /> Approve & Publish
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleReviewNode('rejected')}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 font-semibold text-rose-200 hover:bg-rose-500/25"
                      >
                        <XCircle className="h-3.5 w-3.5" /> Reject
                      </button>
                    </div>
                  </div>
                )}

                {errorMsg && (
                  <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-rose-200">
                    {errorMsg}
                  </div>
                )}

                {statusMsg && (
                  <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-emerald-300">
                    {statusMsg}
                  </div>
                )}

                {/* Metadata Grid */}
                <div className="grid grid-cols-4 gap-3 rounded-2xl border border-slate-800 bg-slate-900 p-4">
                  <div className="col-span-2">
                    <label className="mb-1 block text-slate-400">Name</label>
                    <input
                      value={draft.name}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                      placeholder={
                        isComposite ? 'e.g. DB: Add Customer (Safe)' : 'e.g. Thai User Normalizer'
                      }
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-50"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-slate-400">Category</label>
                    <select
                      value={draft.category}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          category: e.target.value as CustomNodeDefinition['category'],
                        })
                      }
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-50"
                    >
                      <option value="Action">Action</option>
                      <option value="Transform">Transform</option>
                      <option value="Control">Control</option>
                      <option value="Input">Input</option>
                      <option value="Output">Output</option>
                    </select>
                  </div>
                  {!isComposite ? (
                    <div>
                      <label className="mb-1 block text-slate-400">Language</label>
                      <select
                        value={draft.language}
                        onChange={(e) =>
                          setDraft({ ...draft, language: e.target.value as CodeLanguage })
                        }
                        className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-50"
                      >
                        <option value="javascript">JavaScript (Node)</option>
                        <option value="python">Python 3</option>
                      </select>
                    </div>
                  ) : (
                    <div>
                      <label className="mb-1 block text-slate-400">Kind</label>
                      <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/30 px-2.5 py-1.5 font-mono text-emerald-300">
                        Composite Subgraph
                      </div>
                    </div>
                  )}

                  {!isComposite && (
                    <div>
                      <label className="mb-1 block text-slate-400">Run Mode</label>
                      <select
                        value={draft.mode}
                        onChange={(e) =>
                          setDraft({ ...draft, mode: e.target.value as CodeExecutionMode })
                        }
                        className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-50"
                      >
                        <option value="all_items">All Items</option>
                        <option value="per_item">Per Item</option>
                      </select>
                    </div>
                  )}

                  <div className={isComposite ? 'col-span-4' : 'col-span-3'}>
                    <label className="mb-1 block text-slate-400">Description</label>
                    <input
                      value={draft.description}
                      onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                      placeholder="What does this reusable node / component do?"
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-50"
                    />
                  </div>
                </div>

                {/* Composite Ports & Internal Subgraph Overview */}
                {isComposite && (
                  <>
                    <div className="grid grid-cols-2 gap-3">
                      {/* Input Ports */}
                      <div className="space-y-2 rounded-2xl border border-slate-800 bg-slate-900 p-4">
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-cyan-300">
                            Named Input Ports ({draft.inputPorts?.length ?? 0})
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setDraft({
                                ...draft,
                                inputPorts: [
                                  ...(draft.inputPorts ?? []),
                                  {
                                    id: `in_${(draft.inputPorts?.length ?? 0) + 1}`,
                                    label: `In ${(draft.inputPorts?.length ?? 0) + 1}`,
                                    description: '',
                                    color: 'cyan',
                                  },
                                ],
                              })
                            }
                            className="inline-flex items-center gap-0.5 text-cyan-400 hover:text-cyan-300"
                          >
                            <Plus className="h-3.5 w-3.5" /> Add
                          </button>
                        </div>
                        {(draft.inputPorts ?? []).map((p: ComponentPort, idx: number) => (
                          <div key={idx} className="flex items-center gap-1.5">
                            <input
                              value={p.id}
                              onChange={(e) =>
                                setDraft({
                                  ...draft,
                                  inputPorts: draft.inputPorts.map((it, i) =>
                                    i === idx ? { ...it, id: e.target.value } : it
                                  ),
                                })
                              }
                              placeholder="id"
                              className="w-24 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-cyan-200"
                            />
                            <input
                              value={p.label}
                              onChange={(e) =>
                                setDraft({
                                  ...draft,
                                  inputPorts: draft.inputPorts.map((it, i) =>
                                    i === idx ? { ...it, label: e.target.value } : it
                                  ),
                                })
                              }
                              placeholder="Label"
                              className="flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px]"
                            />
                            {draft.inputPorts.length > 1 && (
                              <button
                                type="button"
                                onClick={() =>
                                  setDraft({
                                    ...draft,
                                    inputPorts: draft.inputPorts.filter((_, i) => i !== idx),
                                  })
                                }
                                className="text-slate-500 hover:text-rose-400"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        ))}
                      </div>

                      {/* Output Ports */}
                      <div className="space-y-2 rounded-2xl border border-slate-800 bg-slate-900 p-4">
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-emerald-300">
                            Named Output Ports ({draft.outputPorts?.length ?? 0})
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setDraft({
                                ...draft,
                                outputPorts: [
                                  ...(draft.outputPorts ?? []),
                                  {
                                    id: `out_${(draft.outputPorts?.length ?? 0) + 1}`,
                                    label: `Out ${(draft.outputPorts?.length ?? 0) + 1}`,
                                    description: '',
                                    color:
                                      PORT_COLORS[(draft.outputPorts?.length ?? 0) % PORT_COLORS.length],
                                  },
                                ],
                              })
                            }
                            className="inline-flex items-center gap-0.5 text-emerald-400 hover:text-emerald-300"
                          >
                            <Plus className="h-3.5 w-3.5" /> Add
                          </button>
                        </div>
                        {(draft.outputPorts ?? []).map((p: ComponentPort, idx: number) => (
                          <div key={idx} className="flex items-center gap-1.5">
                            <input
                              value={p.id}
                              onChange={(e) =>
                                setDraft({
                                  ...draft,
                                  outputPorts: draft.outputPorts.map((it, i) =>
                                    i === idx ? { ...it, id: e.target.value } : it
                                  ),
                                })
                              }
                              placeholder="id"
                              className="w-24 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-emerald-200"
                            />
                            <input
                              value={p.label}
                              onChange={(e) =>
                                setDraft({
                                  ...draft,
                                  outputPorts: draft.outputPorts.map((it, i) =>
                                    i === idx ? { ...it, label: e.target.value } : it
                                  ),
                                })
                              }
                              placeholder="Label"
                              className="flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px]"
                            />
                            <select
                              value={p.color}
                              onChange={(e) =>
                                setDraft({
                                  ...draft,
                                  outputPorts: draft.outputPorts.map((it, i) =>
                                    i === idx ? { ...it, color: e.target.value } : it
                                  ),
                                })
                              }
                              className="rounded border border-slate-700 bg-slate-950 px-1 py-1 text-[10px]"
                            >
                              {PORT_COLORS.map((c) => (
                                <option key={c} value={c}>
                                  {c}
                                </option>
                              ))}
                            </select>
                            {draft.outputPorts.length > 1 && (
                              <button
                                type="button"
                                onClick={() =>
                                  setDraft({
                                    ...draft,
                                    outputPorts: draft.outputPorts.filter((_, i) => i !== idx),
                                  })
                                }
                                className="text-slate-500 hover:text-rose-400"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Internal Subgraph Review Summary */}
                    <div className="space-y-2.5 rounded-2xl border border-emerald-500/35 bg-slate-900 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Blocks className="h-4 w-4 text-emerald-400" />
                          <span className="font-semibold text-slate-50">
                            Internal Subgraph ({draft.subGraph?.nodes.length ?? 0} nodes ·{' '}
                            {draft.subGraph?.edges.length ?? 0} edges)
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <label className="inline-flex items-center gap-1.5 text-[11px] text-cyan-300">
                            <input
                              type="checkbox"
                              checked={testDryRun}
                              onChange={(e) => setTestDryRun(e.target.checked)}
                              className="accent-cyan-500"
                            />
                            Dry-Run Test
                          </label>
                          <button
                            type="button"
                            disabled={testing}
                            onClick={() => void handleTest()}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                          >
                            {testing ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Play className="h-3.5 w-3.5" />
                            )}
                            Test Component ({testDryRun ? 'Dry-Run' : 'DEV'})
                          </button>
                        </div>
                      </div>

                      {innerMutatingActions.length > 0 && (
                        <div className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-950/30 px-3 py-2 text-[11px] text-amber-200">
                          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                          <div>
                            <strong>Mutating Operations Inside Component:</strong>{' '}
                            {innerMutatingActions.join(' · ')} — ระบบจะตรวจจับและบังคับ PROD Confirmation Guard (409) อัตโนมัติ
                          </div>
                        </div>
                      )}

                      {draft.subGraph && draft.subGraph.nodes.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {draft.subGraph.nodes.map((n) => (
                            <span
                              key={n.id}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-[11px] text-slate-200"
                            >
                              {n.type === 'db_operation' && (
                                <Database className="h-3 w-3 text-emerald-400" />
                              )}
                              {n.type === 'http_request' && (
                                <Globe className="h-3 w-3 text-sky-400" />
                              )}
                              {n.type === 'custom_node' && (
                                <Puzzle className="h-3 w-3 text-fuchsia-400" />
                              )}
                              <span className="font-semibold">{n.data.label}</span>
                              <span className="font-mono text-[9px] text-slate-500">
                                ({n.type})
                              </span>
                            </span>
                          ))}
                        </div>
                      ) : (
                        <div className="rounded-xl border border-dashed border-slate-700 p-4 text-center text-slate-400">
                          กด <strong>Save</strong> แล้วคลิก <strong>Open Subgraph on Canvas</strong> เพื่อลากวางโหนดย่อยข้างใน Component นี้
                        </div>
                      )}
                    </div>
                  </>
                )}

                {/* Dynamic Parameter Schema Builder */}
                <div className="space-y-2 rounded-2xl border border-slate-800 bg-slate-900 p-4">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-200">
                      Dynamic Form Parameters (
                      <code className="text-fuchsia-300">
                        {isComposite ? '{{params.*}}' : 'params.*'}
                      </code>
                      )
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setDraft({
                          ...draft,
                          paramsSchema: [
                            ...draft.paramsSchema,
                            {
                              name: '',
                              label: '',
                              type: 'string',
                              required: false,
                              defaultValue: '',
                              description: '',
                              options: [],
                            },
                          ],
                        })
                      }
                      className="inline-flex items-center gap-1 text-fuchsia-400 hover:text-fuchsia-300"
                    >
                      <Plus className="h-3.5 w-3.5" /> Add Parameter
                    </button>
                  </div>

                  {draft.paramsSchema.map((param: CustomNodeParam, idx: number) => (
                    <div key={idx} className="grid grid-cols-12 items-center gap-2">
                      <input
                        value={param.name}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            paramsSchema: draft.paramsSchema.map((p, i) =>
                              i === idx ? { ...p, name: e.target.value } : p
                            ),
                          })
                        }
                        placeholder="paramName"
                        className="col-span-3 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px]"
                      />
                      <input
                        value={param.label}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            paramsSchema: draft.paramsSchema.map((p, i) =>
                              i === idx ? { ...p, label: e.target.value } : p
                            ),
                          })
                        }
                        placeholder="Form Label"
                        className="col-span-3 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px]"
                      />
                      <select
                        value={param.type}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            paramsSchema: draft.paramsSchema.map((p, i) =>
                              i === idx
                                ? { ...p, type: e.target.value as CustomNodeParam['type'] }
                                : p
                            ),
                          })
                        }
                        className="col-span-2 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px]"
                      >
                        <option value="string">string</option>
                        <option value="number">number</option>
                        <option value="boolean">boolean</option>
                        <option value="select">select</option>
                        <option value="json">json</option>
                      </select>
                      <input
                        value={param.defaultValue}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            paramsSchema: draft.paramsSchema.map((p, i) =>
                              i === idx ? { ...p, defaultValue: e.target.value } : p
                            ),
                          })
                        }
                        placeholder="Default value"
                        className="col-span-3 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px]"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setDraft({
                            ...draft,
                            paramsSchema: draft.paramsSchema.filter((_, i) => i !== idx),
                          })
                        }
                        className="col-span-1 flex justify-center text-slate-500 hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>

                {/* Handler Code (CodeMirror 6) — for Code Custom Nodes only */}
                {!isComposite && (
                  <div className="space-y-2 rounded-2xl border border-slate-800 bg-slate-900 p-4">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-200">
                        Handler Code ({draft.language === 'python' ? 'Python 3' : 'JavaScript'})
                      </span>
                      <button
                        type="button"
                        disabled={testing}
                        onClick={() => void handleTest()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1 font-semibold text-white hover:bg-emerald-500"
                      >
                        {testing ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Play className="h-3.5 w-3.5" />
                        )}
                        Test Custom Node (Ctrl+Enter)
                      </button>
                    </div>
                    <SyntaxEditor
                      value={draft.code || DEFAULT_JS_ALL_ITEMS_CODE}
                      onChange={(code) => setDraft({ ...draft, code })}
                      language={draft.language}
                      height="260px"
                      onRunShortcut={() => void handleTest()}
                    />
                  </div>
                )}

                {/* Sample Input + Test Output */}
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1.5 rounded-2xl border border-slate-800 bg-slate-900 p-4">
                    <span className="font-semibold text-slate-300">Sample Input JSON (Array)</span>
                    <SyntaxEditor
                      value={sampleJsonText}
                      onChange={setSampleJsonText}
                      language="json"
                      height="180px"
                    />
                  </div>
                  <div className="flex flex-col space-y-1.5 rounded-2xl border border-slate-800 bg-slate-900 p-4">
                    <div className="flex items-center justify-between">
                      <span className="inline-flex items-center gap-1 font-semibold text-slate-300">
                        <Terminal className="h-3.5 w-3.5 text-emerald-400" /> Test Output
                      </span>
                      {testOutput && (
                        <span className="font-mono text-[10px] text-emerald-400">
                          {testOutput.durationMs}ms
                        </span>
                      )}
                    </div>
                    {testError ? (
                      <pre className="h-[180px] overflow-auto rounded-xl border border-rose-500/40 bg-rose-950/30 p-3 font-mono text-[11px] text-rose-200">
                        {testError}
                      </pre>
                    ) : testOutput ? (
                      <div className="flex h-[180px] flex-col gap-1.5 overflow-hidden">
                        {testOutput.logs?.length > 0 && (
                          <div className="max-h-20 overflow-auto rounded bg-slate-950 p-1.5 font-mono text-[10px] text-amber-300">
                            {testOutput.logs.join('\n')}
                          </div>
                        )}
                        <pre className="min-h-0 flex-1 overflow-auto rounded-xl border border-slate-800 bg-slate-950 p-2.5 font-mono text-[11px] text-emerald-300">
                          {JSON.stringify(testOutput.result, null, 2)}
                        </pre>
                      </div>
                    ) : (
                      <div className="flex h-[180px] items-center justify-center rounded-xl border border-dashed border-slate-800 text-slate-500">
                        กด Test เพื่อตรวจสอบผลลัพธ์ก่อน Approve
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
