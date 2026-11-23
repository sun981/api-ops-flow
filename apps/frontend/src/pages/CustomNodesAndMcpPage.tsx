import { useCallback, useEffect, useState } from 'react';
import {
  Bot,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  Loader2,
  Play,
  Plus,
  PlugZap,
  Puzzle,
  RefreshCw,
  Save,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  DEFAULT_JS_ALL_ITEMS_CODE,
  type CodeExecutionMode,
  type CodeLanguage,
  type CustomNodeDefinition,
  type CustomNodeParam,
  type ReviewStatus,
  type Workflow,
} from '@api-ops/shared';
import { api } from '../api/client';
import { SyntaxEditor } from '../components/SyntaxEditor';

interface CustomNodesAndMcpPageProps {
  customNodes: CustomNodeDefinition[];
  workflows: Workflow[];
  initialSelectedCustomNodeId?: string | null;
  onRefreshAll: () => Promise<void>;
  onOpenWorkflowOnCanvas: (wf: Workflow) => void;
}

const STATUS_PILL: Record<ReviewStatus, string> = {
  pending_review: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
  approved: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
  rejected: 'border-rose-500/40 bg-rose-500/15 text-rose-300',
};

function createBlankDraft(): Omit<CustomNodeDefinition, 'id' | 'createdAt' | 'updatedAt'> {
  return {
    name: '',
    description: '',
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
}: CustomNodesAndMcpPageProps) {
  const [subTab, setSubTab] = useState<'nodes' | 'mcp'>('nodes');
  const [statusFilter, setStatusFilter] = useState<'all' | ReviewStatus>('all');
  const [selectedId, setSelectedId] = useState<string | 'new'>(
    initialSelectedCustomNodeId ?? customNodes[0]?.id ?? 'new'
  );
  const [draft, setDraft] = useState(() => {
    const initial =
      customNodes.find((c) => c.id === initialSelectedCustomNodeId) ?? customNodes[0];
    return initial ? structuredClone(initial) : createBlankDraft();
  });
  const [sampleJsonText, setSampleJsonText] = useState(() =>
    JSON.stringify(draft.sampleInput ?? [], null, 2)
  );
  const [reviewNote, setReviewNote] = useState(draft.reviewNote ?? '');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testOutput, setTestOutput] = useState<{
    result: unknown;
    logs: string[];
    durationMs: number;
  } | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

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

  const filteredNodes =
    statusFilter === 'all'
      ? customNodes
      : customNodes.filter((c) => c.reviewStatus === statusFilter);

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
  };

  const startNew = () => {
    const blank = createBlankDraft();
    setSelectedId('new');
    setDraft(blank);
    setSampleJsonText(JSON.stringify(blank.sampleInput, null, 2));
    setReviewNote('');
    setTestOutput(null);
    setTestError(null);
    setStatusMsg(null);
  };

  const handleSave = async () => {
    if (!draft.name.trim() || !draft.code.trim()) return;
    let parsedSample: unknown[] = [];
    try {
      const p = JSON.parse(sampleJsonText || '[]');
      parsedSample = Array.isArray(p) ? p : [p];
    } catch {
      setTestError('Sample Input must be valid JSON array');
      return;
    }

    setSaving(true);
    setStatusMsg(null);
    try {
      if (selectedId === 'new') {
        const created = await api.createCustomNode({
          name: draft.name.trim(),
          description: draft.description,
          category: draft.category,
          color: draft.color,
          language: draft.language,
          mode: draft.mode,
          timeoutMs: draft.timeoutMs,
          paramsSchema: draft.paramsSchema,
          code: draft.code,
          sampleInput: parsedSample,
          reviewStatus: 'approved',
        });
        await onRefreshAll();
        selectNode(created);
        setStatusMsg('Custom Node created & published to Node Palette');
      } else {
        const updated = await api.updateCustomNode(selectedId, {
          name: draft.name.trim(),
          description: draft.description,
          category: draft.category,
          color: draft.color,
          language: draft.language,
          mode: draft.mode,
          timeoutMs: draft.timeoutMs,
          paramsSchema: draft.paramsSchema,
          code: draft.code,
          sampleInput: parsedSample,
        });
        await onRefreshAll();
        selectNode(updated);
        setStatusMsg('Custom Node saved');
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
        ? 'Approved! Custom Node is now available in the Canvas Node Palette and permitted on PROD.'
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

      if (selectedId !== 'new') {
        // Save edits first if needed, then run official test endpoint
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
    if (!confirm(`Delete custom node "${draft.name}"?`)) return;
    await api.deleteCustomNode(selectedId);
    await onRefreshAll();
    startNew();
  };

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
            <Puzzle className="h-3.5 w-3.5" />
            Custom Nodes & AI Review Queue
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
        </div>

        <button
          type="button"
          onClick={() => void onRefreshAll()}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-700"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>
      </div>

      {subTab === 'mcp' ? (
        /* MCP SERVER SETUP SUB-TAB */
        <div className="flex-1 overflow-y-auto p-6">
          <div className="mx-auto max-w-4xl space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900 p-5">
              <div className="flex items-center gap-3">
                <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-indigo-500/40 bg-indigo-500/15 text-indigo-300">
                  <Bot className="h-6 w-6" />
                </div>
                <div>
                  <h1 className="text-base font-bold text-white">
                    Built-in MCP Server (Streamable HTTP)
                  </h1>
                  <p className="text-xs text-slate-400">
                    เชื่อม AI Agent (Antigravity, Cursor, Claude Code) ให้เข้ามาสร้าง Custom Node และ Draft Workflow เพื่อให้คนตรวจ & กด Approve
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
                  Agent มองเห็นเฉพาะชื่อ Connection และชื่อ Header เท่านั้น ไม่มีทางอ่านค่า API Key จริงได้
                </p>
              </div>
              <div className="rounded-xl border border-rose-500/30 bg-rose-950/20 p-3.5 text-xs">
                <div className="mb-1 flex items-center gap-1.5 font-semibold text-rose-300">
                  <ShieldCheck className="h-4 w-4" /> PROD Strictly Blocked
                </div>
                <p className="text-slate-400">
                  บล็อกการยิง PROD และห้ามสั่งรัน Full Execution ผ่าน MCP ทุกกรณี (ให้เทสต์ได้เฉพาะ DEV/Sandbox)
                </p>
              </div>
              <div className="rounded-xl border border-amber-500/30 bg-amber-950/20 p-3.5 text-xs">
                <div className="mb-1 flex items-center gap-1.5 font-semibold text-amber-300">
                  <Sparkles className="h-4 w-4" /> Human-in-the-Loop
                </div>
                <p className="text-slate-400">
                  ทุก Custom Node และ Workflow ที่ Agent สร้างจะติดสถานะ Pending Review จนกว่าคนจะกด Approve
                </p>
              </div>
            </div>

            {mcpSettings && (
              <>
                {/* Endpoint & Token */}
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
                          className="absolute right-2.5 top-2.5 text-slate-400 hover:text-white"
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
                      <button
                        type="button"
                        onClick={async () => {
                          if (!confirm('Rotate MCP token? Connected agents will need the new token.')) return;
                          await api.rotateMcpToken();
                          await loadMcpSettings();
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-2 text-amber-200 hover:bg-amber-500/25"
                      >
                        <RefreshCw className="h-3.5 w-3.5" /> Rotate
                      </button>
                    </div>
                  </div>
                </div>

                {/* Ready-to-copy MCP Client JSON */}
                <div className="space-y-2 rounded-2xl border border-slate-800 bg-slate-900 p-5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-white">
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

                {/* Exposed MCP Tools Catalog */}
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
        /* CUSTOM NODES & AI REVIEW QUEUE SUB-TAB */
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* Pending AI Draft Workflows Banner */}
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
                    <span className="font-semibold text-white">{wf.name}</span>
                    <span className="text-[10px] text-slate-400">
                      ({wf.graph.nodes.length} nodes)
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
            <div className="flex w-80 shrink-0 flex-col border-r border-slate-800 bg-slate-900/70 p-4">
              <div className="mb-3 flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Custom Nodes ({customNodes.length})
                </span>
                <button
                  type="button"
                  onClick={startNew}
                  className="inline-flex items-center gap-1 rounded-lg bg-fuchsia-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-fuchsia-500"
                >
                  <Plus className="h-3.5 w-3.5" /> New
                </button>
              </div>

              {/* Filter Pills */}
              <div className="mb-3 flex flex-wrap gap-1 text-[10px]">
                {(['all', 'pending_review', 'approved', 'rejected'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setStatusFilter(st)}
                    className={`rounded-md px-2 py-1 font-medium capitalize ${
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
                    ยังไม่มี Custom Node — กด <strong>+ New</strong> สร้างเอง หรือเชื่อมต่อ <strong>MCP Server</strong> ให้ AI Agent ช่วยสร้างให้ได้เลย
                  </div>
                ) : (
                  filteredNodes.map((cn) => (
                    <button
                      key={cn.id}
                      type="button"
                      onClick={() => selectNode(cn)}
                      className={`flex w-full flex-col gap-1 rounded-xl border px-3 py-2.5 text-left transition ${
                        selectedId === cn.id
                          ? 'border-fuchsia-500 bg-fuchsia-500/15'
                          : 'border-slate-800 bg-slate-900 hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-semibold text-white">{cn.name}</span>
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                          {cn.language === 'python' ? 'PY' : 'JS'}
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
                  ))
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
                      <h1 className="text-base font-bold text-white">
                        {selectedId === 'new' ? 'Create Reusable Custom Node' : draft.name}
                      </h1>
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
                      กำหนด Dynamic Form Parameters + โค้ด Handler (JS/Python) เพื่อสร้างเป็นโหนดสำเร็จรูปในแถบ Add Node
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    {selectedId !== 'new' && (
                      <button
                        type="button"
                        onClick={() => void handleDelete()}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 px-3 py-1.5 text-rose-300 hover:bg-rose-500/15"
                      >
                        <Trash2 className="h-3.5 w-3.5" /> Delete
                      </button>
                    )}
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

                {/* Human Review Approval Bar (for existing nodes, especially pending_review) */}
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
                        placeholder="Optional review note (e.g. Checked regex & tested OK)..."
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

                {statusMsg && (
                  <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-emerald-300">
                    {statusMsg}
                  </div>
                )}

                {/* Metadata Grid */}
                <div className="grid grid-cols-4 gap-3 rounded-2xl border border-slate-800 bg-slate-900 p-4">
                  <div className="col-span-2">
                    <label className="mb-1 block text-slate-400">Node Name</label>
                    <input
                      value={draft.name}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                      placeholder="e.g. Thai User Normalizer"
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-slate-400">Language</label>
                    <select
                      value={draft.language}
                      onChange={(e) =>
                        setDraft({ ...draft, language: e.target.value as CodeLanguage })
                      }
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
                    >
                      <option value="javascript">JavaScript (Node)</option>
                      <option value="python">Python 3</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-slate-400">Mode</label>
                    <select
                      value={draft.mode}
                      onChange={(e) =>
                        setDraft({ ...draft, mode: e.target.value as CodeExecutionMode })
                      }
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
                    >
                      <option value="all_items">All Items</option>
                      <option value="per_item">Per Item</option>
                    </select>
                  </div>
                  <div className="col-span-4">
                    <label className="mb-1 block text-slate-400">Description</label>
                    <input
                      value={draft.description}
                      onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                      placeholder="What does this reusable custom node do?"
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
                    />
                  </div>
                </div>

                {/* Dynamic Parameter Schema Builder */}
                <div className="space-y-2 rounded-2xl border border-slate-800 bg-slate-900 p-4">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-200">
                      Dynamic Form Parameters (`params.*` inside code)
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

                {/* Handler Code (CodeMirror 6) */}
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
                      {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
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
                          <div className="max-h-16 overflow-auto rounded bg-slate-950 p-1.5 font-mono text-[10px] text-amber-300">
                            {testOutput.logs.join('\n')}
                          </div>
                        )}
                        <pre className="min-h-0 flex-1 overflow-auto rounded-xl border border-slate-800 bg-slate-950 p-2.5 font-mono text-[11px] text-emerald-300">
                          {JSON.stringify(testOutput.result, null, 2)}
                        </pre>
                      </div>
                    ) : (
                      <div className="flex h-[180px] items-center justify-center rounded-xl border border-dashed border-slate-800 text-slate-500">
                        กด Test Custom Node เพื่อตรวจสอบผลลัพธ์ก่อน Approve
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
