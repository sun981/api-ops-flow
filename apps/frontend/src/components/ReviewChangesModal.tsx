import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import {
  AlertOctagon,
  AlertTriangle,
  Bot,
  CheckCircle2,
  Clock,
  Eye,
  FileDiff,
  FlaskConical,
  GitCompare,
  History,
  Loader2,
  Play,
  ShieldAlert,
  ShieldCheck,
  SkipForward,
  X,
  XCircle,
} from 'lucide-react';
import type {
  CodeDiffLine,
  DraftTracePreviewResult,
  EnvType,
  FieldDiffEntry,
  NodeDiffEntry,
  Workflow,
  WorkflowChangeDraft,
  WorkflowDraftStatus,
} from '@api-ops/shared';
import { api } from '../api/client';
import { useTheme } from '../theme/ThemeProvider';
import { NODE_META } from './WorkflowNodeCard';

interface ReviewChangesModalProps {
  open: boolean;
  workflowId: string | null;
  workflowName: string;
  drafts: WorkflowChangeDraft[];
  initialDraftId?: string | null;
  /** Focus this node in the Canvas Diff tab when opening (e.g. clicked on the Watch AI overlay). */
  initialNodeId?: string | null;
  canApprove: boolean;
  onDraftsChanged: () => Promise<void> | void;
  onWorkflowUpdated: (wf: Workflow) => void;
  onNotify?: (msg: string) => void;
  onClose: () => void;
  /**
   * Diff-only mode (e.g. "your unsaved edits → newer server version"): shows only the
   * Canvas Diff tab for the single provided pseudo-draft; no evidence, decisions or approval.
   */
  diffOnly?: { title: string; description: string };
}

interface DiffNodeData extends Record<string, unknown> {
  nodeDiff: NodeDiffEntry;
  selectedDiff: boolean;
}

function DiffNodeCard({ data }: NodeProps) {
  const { nodeDiff, selectedDiff } = data as DiffNodeData;
  const meta = NODE_META[nodeDiff.type];
  const Icon = meta.icon;
  const label = nodeDiff.draftLabel ?? nodeDiff.baseLabel ?? nodeDiff.id;

  const statusStyles: Record<
    NodeDiffEntry['status'],
    { border: string; bg: string; badge: string; badgeText: string }
  > = {
    added: {
      border: 'border-emerald-400 shadow-emerald-500/20',
      bg: 'bg-emerald-950/50',
      badge: 'bg-emerald-500 text-slate-950',
      badgeText: '+ ADDED',
    },
    modified: {
      border: 'border-amber-400 shadow-amber-500/20',
      bg: 'bg-amber-950/35',
      badge: 'bg-amber-400 text-slate-950',
      badgeText: '~ MODIFIED',
    },
    removed: {
      border: 'border-rose-500/80 border-dashed opacity-75',
      bg: 'bg-rose-950/40',
      badge: 'bg-rose-500 text-white',
      badgeText: '- REMOVED',
    },
    unchanged: {
      border: 'border-slate-700/80 opacity-65',
      bg: 'bg-slate-900/85',
      badge: 'bg-slate-800 text-slate-400',
      badgeText: 'UNCHANGED',
    },
  };

  const st = statusStyles[nodeDiff.status];

  return (
    <div
      className={`relative w-64 rounded-xl border-2 px-3 py-2 text-slate-100 shadow-lg transition ${st.border} ${st.bg} ${
        selectedDiff ? 'ring-2 ring-cyan-400 ring-offset-2 ring-offset-slate-950' : ''
      }`}
    >
      <Handle
        type="target"
        position={Position.Left}
        className="!h-2.5 !w-2.5 !border !border-slate-900 !bg-slate-400"
      />
      <Handle
        type="source"
        position={Position.Right}
        className="!h-2.5 !w-2.5 !border !border-slate-900 !bg-slate-400"
      />

      <div className="absolute -top-2.5 left-2.5 flex items-center gap-1">
        <span className={`rounded-full px-2 py-0.5 text-[9px] font-extrabold tracking-wider ${st.badge}`}>
          {st.badgeText}
        </span>
        {nodeDiff.isProdEscalation && (
          <span className="rounded-full bg-rose-600 px-2 py-0.5 text-[9px] font-extrabold text-white shadow">
            PROD ESCALATION
          </span>
        )}
      </div>

      <div className="mt-1 flex items-center gap-2">
        <div className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${meta.badgeBg}`}>
          <Icon className="h-3.5 w-3.5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className={`truncate text-xs font-bold ${nodeDiff.status === 'removed' ? 'line-through text-rose-200' : 'text-slate-50'}`}>
            {label}
          </div>
          <div className="text-[10px] uppercase tracking-wider text-slate-400">{meta.title}</div>
        </div>
      </div>

      {nodeDiff.fieldDiffs.length > 0 && (
        <div className="mt-1.5 truncate rounded-md bg-slate-950/80 px-2 py-1 text-[10px] text-slate-300">
          {nodeDiff.summary}
        </div>
      )}
    </div>
  );
}

const diffNodeTypes = { diffNode: DiffNodeCard };

function formatDiffVal(v: unknown): string {
  if (v === undefined || v === null) return '(empty)';
  if (typeof v === 'string') return v || '(empty string)';
  if (typeof v === 'boolean' || typeof v === 'number') return String(v);
  return JSON.stringify(v, null, 2);
}

function DraftStatusBadge({ status }: { status: WorkflowDraftStatus }) {
  switch (status) {
    case 'approved':
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/45 bg-emerald-500/15 px-2.5 py-0.5 text-[10.5px] font-bold text-emerald-300">
          <CheckCircle2 className="h-3 w-3" /> Approved
        </span>
      );
    case 'changes_requested':
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/45 bg-rose-500/15 px-2.5 py-0.5 text-[10.5px] font-bold text-rose-200">
          <XCircle className="h-3 w-3" /> Changes Requested
        </span>
      );
    case 'needs_re_review':
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-rose-500 bg-rose-600/90 px-2.5 py-0.5 text-[10.5px] font-bold text-white">
          <AlertOctagon className="h-3 w-3" /> Re-Review Required
        </span>
      );
    case 'pending_review':
    default:
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/45 bg-amber-500/15 px-2.5 py-0.5 text-[10.5px] font-bold text-amber-200">
          <Clock className="h-3 w-3" /> Pending Review
        </span>
      );
  }
}

function CodeLineDiffView({ lines }: { lines: CodeDiffLine[] }) {
  return (
    <div className="max-h-72 overflow-auto rounded-lg border border-slate-800 bg-slate-950 font-mono text-[11px]">
      {lines.map((line, i) => (
        <div
          key={i}
          className={`flex gap-2 px-2 py-0.5 ${
            line.kind === 'added'
              ? 'bg-emerald-500/15 text-emerald-200'
              : line.kind === 'removed'
                ? 'bg-rose-500/15 text-rose-200'
                : 'text-slate-400'
          }`}
        >
          <span className="w-6 shrink-0 select-none text-right text-slate-600">
            {line.oldLine ?? ''}
          </span>
          <span className="w-6 shrink-0 select-none text-right text-slate-600">
            {line.newLine ?? ''}
          </span>
          <span className="w-3 shrink-0 select-none font-bold">
            {line.kind === 'added' ? '+' : line.kind === 'removed' ? '-' : ' '}
          </span>
          <span className="whitespace-pre-wrap break-all">{line.text}</span>
        </div>
      ))}
    </div>
  );
}

function FieldDiffCard({ entry }: { entry: FieldDiffEntry }) {
  const catColors: Record<FieldDiffEntry['category'], string> = {
    join_key: 'border-amber-500/40 bg-amber-500/15 text-amber-200',
    destination: 'border-rose-500/45 bg-rose-500/15 text-rose-200',
    security: 'border-rose-500/45 bg-rose-500/15 text-rose-200',
    code: 'border-yellow-500/40 bg-yellow-500/15 text-yellow-200',
    sql: 'border-cyan-500/40 bg-cyan-500/15 text-cyan-200',
    condition: 'border-orange-500/40 bg-orange-500/15 text-orange-200',
    mapping: 'border-violet-500/40 bg-violet-500/15 text-violet-200',
    data: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200',
    general: 'border-slate-700 bg-slate-800 text-slate-300',
  };

  return (
    <div
      className={`rounded-xl border p-2.5 ${
        entry.severity === 'critical'
          ? 'border-rose-500/60 bg-rose-950/30'
          : entry.severity === 'warning'
            ? 'border-amber-500/35 bg-slate-900/90'
            : 'border-slate-800 bg-slate-900/80'
      }`}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-xs font-bold text-slate-50">{entry.label}</span>
        <span className={`rounded border px-1.5 py-0.5 text-[9.5px] font-bold uppercase ${catColors[entry.category]}`}>
          {entry.category.replace('_', ' ')}
        </span>
      </div>

      {entry.codeDiff ? (
        <CodeLineDiffView lines={entry.codeDiff} />
      ) : (
        <div className="grid grid-cols-2 gap-2 text-[11px]">
          <div className="rounded-lg border border-rose-500/25 bg-rose-950/25 p-2">
            <div className="mb-1 text-[9.5px] font-bold uppercase tracking-wider text-rose-300">
              Before (Base)
            </div>
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-[10.5px] text-rose-100/90">
              {formatDiffVal(entry.before)}
            </pre>
          </div>
          <div className="rounded-lg border border-emerald-500/25 bg-emerald-950/25 p-2">
            <div className="mb-1 text-[9.5px] font-bold uppercase tracking-wider text-emerald-300">
              After (Draft)
            </div>
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-[10.5px] text-emerald-100/95">
              {formatDiffVal(entry.after)}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}

export function ReviewChangesModal({
  open,
  workflowId,
  workflowName,
  drafts,
  initialDraftId,
  initialNodeId,
  canApprove,
  onDraftsChanged,
  onWorkflowUpdated,
  onNotify,
  onClose,
  diffOnly,
}: ReviewChangesModalProps) {
  const { tokens } = useTheme();
  const bgVariant =
    tokens.canvas.gridVariant === 'lines'
      ? BackgroundVariant.Lines
      : tokens.canvas.gridVariant === 'cross'
        ? BackgroundVariant.Cross
        : BackgroundVariant.Dots;
  const [selectedDraftId, setSelectedDraftId] = useState<string>('');
  const [activeTab, setActiveTab] = useState<'diff' | 'evidence' | 'approve'>('diff');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [trace, setTrace] = useState<DraftTracePreviewResult | null>(null);
  const [traceLoading, setTraceLoading] = useState(false);
  const [traceError, setTraceError] = useState<string | null>(null);
  const [selectedRefId, setSelectedRefId] = useState<string>('');
  const [previewEnv, setPreviewEnv] = useState<EnvType | ''>('');
  const [decisionNote, setDecisionNote] = useState<string>('');
  const [deciding, setDeciding] = useState<'approved' | 'changes_requested' | null>(null);
  const [decisionError, setDecisionError] = useState<string | null>(null);

  // Reset review state only when the modal opens (or is re-targeted) — NOT on every drafts
  // refresh: live sync refetches drafts while a human may be mid-review (tab, note, trace).
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  useEffect(() => {
    if (!open) return;
    const list = draftsRef.current;
    const preferred =
      (initialDraftId && list.find((d) => d.id === initialDraftId)?.id) ||
      list[0]?.id ||
      '';
    setSelectedDraftId(preferred);
    setActiveTab('diff');
    setSelectedNodeId(initialNodeId ?? null);
    setTrace(null);
    setTraceError(null);
    setDecisionError(null);
    setDecisionNote('');
    setSelectedRefId('');
    setPreviewEnv('');
  }, [open, initialDraftId, initialNodeId]);

  const activeDraft = useMemo(
    () => drafts.find((d) => d.id === selectedDraftId) ?? drafts[0] ?? null,
    [drafts, selectedDraftId]
  );

  const diff = activeDraft?.diff;

  const changedNodeDiffs = useMemo(
    () => (diff?.nodeDiffs ?? []).filter((n) => n.status !== 'unchanged'),
    [diff]
  );

  useEffect(() => {
    if (!diff) return;
    if (selectedNodeId && diff.nodeDiffs.some((n) => n.id === selectedNodeId)) return;
    setSelectedNodeId(changedNodeDiffs[0]?.id ?? diff.nodeDiffs[0]?.id ?? null);
  }, [changedNodeDiffs, diff, selectedNodeId]);

  const selectedNodeDiff = useMemo(
    () => diff?.nodeDiffs.find((n) => n.id === selectedNodeId) ?? null,
    [diff, selectedNodeId]
  );

  const runTrace = useCallback(
    async (overrideRef?: string, overrideEnv?: EnvType | '') => {
      if (!workflowId || !activeDraft) return;
      setTraceLoading(true);
      setTraceError(null);
      try {
        const targetRef = overrideRef !== undefined ? overrideRef : selectedRefId;
        const targetEnv = overrideEnv !== undefined ? overrideEnv : previewEnv;
        const res = await api.previewWorkflowDraft(workflowId, activeDraft.id, {
          referenceId: targetRef.trim() ? targetRef.trim() : null,
          env: targetEnv || undefined,
        });
        setTrace(res);
        if (!targetRef && res.selectedReferenceId) {
          setSelectedRefId(res.selectedReferenceId);
        }
      } catch (err) {
        setTraceError(err instanceof Error ? err.message : String(err));
      } finally {
        setTraceLoading(false);
      }
    },
    [activeDraft, previewEnv, selectedRefId, workflowId]
  );

  useEffect(() => {
    if (!open || activeTab !== 'evidence' || !activeDraft) return;
    if (trace && trace.draftId === activeDraft.id && trace.draftRevision === activeDraft.draftRevision) {
      return;
    }
    void runTrace();
  }, [activeDraft, activeTab, open, runTrace, trace]);

  const rfDiffNodes = useMemo<Node<DiffNodeData>[]>(() => {
    if (!diff) return [];
    return diff.nodeDiffs
      .filter((nd) => nd.type !== 'sticky_note')
      .map((nd, idx) => {
        const pos = nd.draftNode?.position ?? nd.baseNode?.position ?? { x: idx * 280, y: 120 };
        return {
          id: nd.id,
          type: 'diffNode',
          position: pos,
          draggable: false,
          data: {
            nodeDiff: nd,
            selectedDiff: nd.id === selectedNodeId,
          },
        };
      });
  }, [diff, selectedNodeId]);

  const rfDiffEdges = useMemo<Edge[]>(() => {
    if (!diff) return [];
    return diff.edgeDiffs.map((ed) => {
      const color =
        ed.status === 'added'
          ? '#34d399'
          : ed.status === 'removed'
            ? '#fb7185'
            : tokens.canvas.edgeDiffUnchanged;
      return {
        id: ed.id,
        source: ed.source,
        target: ed.target,
        animated: ed.status === 'added',
        label: ed.status === 'added' ? '+ added' : ed.status === 'removed' ? '- removed' : ed.label,
        labelStyle: { fill: color, fontSize: 10, fontWeight: 700 },
        labelBgStyle: { fill: tokens.canvas.edgeLabelBg, fillOpacity: 0.9 },
        markerEnd: { type: MarkerType.ArrowClosed, color },
        style: {
          stroke: color,
          strokeWidth: ed.status === 'unchanged' ? 1.5 : 2.5,
          strokeDasharray: ed.status === 'unchanged' ? undefined : '6 4',
        },
      };
    });
  }, [diff, tokens.canvas.edgeDiffUnchanged, tokens.canvas.edgeLabelBg]);

  const handleDecision = async (decision: 'approved' | 'changes_requested') => {
    if (!workflowId || !activeDraft) return;
    setDeciding(decision);
    setDecisionError(null);
    try {
      const res = await api.decideWorkflowDraft(
        workflowId,
        activeDraft.id,
        decision,
        decisionNote
      );
      if (decision === 'approved' && res.workflow) {
        onWorkflowUpdated(res.workflow);
        onNotify?.(
          `Approved AI draft rev #${activeDraft.draftRevision}${
            res.appliedVersionNumber ? ` → workflow v${res.appliedVersionNumber}` : ''
          }. Ready for manual run (not auto-executed).`
        );
      } else {
        onNotify?.(
          `Requested changes on draft rev #${activeDraft.draftRevision}. Active workflow remains untouched.`
        );
      }
      setDecisionNote('');
      await onDraftsChanged();
    } catch (err) {
      setDecisionError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeciding(null);
    }
  };

  if (!open) return null;

  const hasProdAlert = Boolean(
    diff &&
      (diff.envChange.isProdEscalation ||
        diff.riskAlerts.some((a) => a.code === 'connection_prod_escalation'))
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--modal-backdrop)] p-3 backdrop-blur-sm">
      <div className="flex h-[94vh] w-full max-w-[1540px] flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl">
        {/* Top Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-950/95 px-4 py-2.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-amber-500/45 bg-amber-500/15 text-amber-300">
              <GitCompare className="h-4 w-4" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-bold text-slate-50">
                  {diffOnly ? diffOnly.title : `Review AI Changes — ${workflowName}`}
                </h2>
                {activeDraft && !diffOnly && <DraftStatusBadge status={activeDraft.status} />}
                {activeDraft && !diffOnly && (
                  <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-slate-300">
                    Base v{activeDraft.baseVersionNumber} → Draft rev #{activeDraft.draftRevision}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-400">
                {diffOnly
                  ? diffOnly.description
                  : 'Inspect system-verified canvas diff, zero-HTTP Reference ID payload evidence, and approval history before applying.'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {drafts.length > 1 && !diffOnly && (
              <select
                value={activeDraft?.id ?? ''}
                onChange={(e) => {
                  setSelectedDraftId(e.target.value);
                  setTrace(null);
                }}
                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-200"
              >
                {drafts.map((d) => (
                  <option key={d.id} value={d.id}>
                    Draft rev #{d.draftRevision} ({d.status}) · {new Date(d.updatedAt).toLocaleString()}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-50"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {!activeDraft || !diff ? (
          <div className="flex flex-1 items-center justify-center p-10 text-sm text-slate-400">
            No AI change drafts found for this workflow yet.
          </div>
        ) : (
          <>
            {/* Critical PROD / Approval Invalidation Alerts */}
            {(hasProdAlert || activeDraft.status === 'needs_re_review') && (
              <div className="space-y-1.5 border-b border-rose-500/50 bg-rose-950/75 px-4 py-2.5 text-xs text-rose-100">
                {hasProdAlert && (
                  <div className="flex items-start gap-2">
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                    <div>
                      <span className="font-extrabold uppercase tracking-wide text-rose-300">
                        PROD Destination Escalation Detected:{' '}
                      </span>
                      {diff.envChange.isProdEscalation
                        ? `Workflow environment changed ${diff.envChange.from} → PROD. `
                        : ''}
                      {diff.riskAlerts
                        .filter((a) => a.code === 'connection_prod_escalation')
                        .map((a) => a.detail)
                        .join(' | ')}
                    </div>
                  </div>
                )}
                {activeDraft.status === 'needs_re_review' && (
                  <div className="flex items-start gap-2">
                    <AlertOctagon className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                    <div>
                      <span className="font-extrabold text-amber-200">
                        Previous Approval Invalidated (Re-Review Required):{' '}
                      </span>
                      {activeDraft.invalidationReasons.join('; ') ||
                        'Draft or referenced dependencies changed after approval — prior approval cannot be reused.'}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Separated AI Summary (Unverified) vs System-Computed Diff Summary */}
            <div className="grid grid-cols-12 gap-3 border-b border-slate-800 bg-slate-950/60 px-4 py-2.5 text-xs">
              {!diffOnly && (
              <div className="col-span-5 rounded-xl border border-fuchsia-500/30 bg-fuchsia-950/15 px-3 py-2">
                <div className="mb-0.5 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-fuchsia-300">
                  <Bot className="h-3.5 w-3.5" />
                  AI Agent Explanation (Unverified — provided by {activeDraft.createdBy})
                </div>
                <p className="text-[11.5px] leading-relaxed text-slate-200">
                  {activeDraft.aiSummary || '(No summary provided by agent)'}
                </p>
              </div>
              )}
              <div className={`${diffOnly ? 'col-span-12' : 'col-span-7'} flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cyan-500/30 bg-cyan-950/15 px-3 py-2`}>
                <div>
                  <div className="mb-1 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-cyan-300">
                    <ShieldCheck className="h-3.5 w-3.5" />
                    System-Verified Diff (Computed from Base v{activeDraft.baseVersionNumber} vs Draft rev #{activeDraft.draftRevision})
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 font-mono font-bold text-emerald-300">
                      +{diff.stats.addedNodes} node(s)
                    </span>
                    <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono font-bold text-amber-300">
                      ~{diff.stats.modifiedNodes} modified
                    </span>
                    <span className="rounded bg-rose-500/20 px-1.5 py-0.5 font-mono font-bold text-rose-300">
                      -{diff.stats.removedNodes} removed
                    </span>
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-slate-300">
                      Edges: +{diff.stats.addedEdges} / -{diff.stats.removedEdges}
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 font-mono font-bold ${
                        diff.envChange.isProdEscalation
                          ? 'bg-rose-600 text-white'
                          : diff.envChange.changed
                            ? 'bg-amber-500/25 text-amber-200'
                            : 'bg-slate-800 text-slate-300'
                      }`}
                    >
                      Env: {diff.envChange.from}
                      {diff.envChange.changed ? ` → ${diff.envChange.to}` : ''}
                    </span>
                  </div>
                </div>

                {/* Tab Switcher */}
                <div className="flex items-center rounded-xl border border-slate-700 bg-slate-900 p-1 text-xs">
                  <button
                    type="button"
                    onClick={() => setActiveTab('diff')}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold transition ${
                      activeTab === 'diff'
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    <FileDiff className="h-3.5 w-3.5" />
                    Canvas Diff ({changedNodeDiffs.length})
                  </button>
                  {!diffOnly && (
                  <>
                  <button
                    type="button"
                    onClick={() => setActiveTab('evidence')}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold transition ${
                      activeTab === 'evidence'
                        ? 'bg-cyan-600 text-white'
                        : 'text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    <FlaskConical className="h-3.5 w-3.5" />
                    Evidence Preview (0 req)
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('approve')}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold transition ${
                      activeTab === 'approve'
                        ? 'bg-emerald-600 text-white'
                        : 'text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    Decision & History ({activeDraft.decisions?.length ?? 0})
                  </button>
                  </>
                  )}
                </div>
              </div>
            </div>

            {/* TAB 1: CANVAS VISUAL DIFF + BEFORE/AFTER INSPECTOR */}
            {activeTab === 'diff' && (
              <div className="grid min-h-0 flex-1 grid-cols-12 divide-x divide-slate-800 overflow-hidden">
                {/* Left: Interactive Diff Canvas */}
                <div className="col-span-7 flex min-h-0 flex-col bg-slate-950">
                  <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-800 bg-slate-900/70 px-3 py-2 text-[11px]">
                    <span className="font-bold text-slate-400">Changed Nodes:</span>
                    {changedNodeDiffs.length === 0 ? (
                      <span className="text-slate-500">No node differences detected</span>
                    ) : (
                      changedNodeDiffs.map((nd) => (
                        <button
                          key={nd.id}
                          type="button"
                          onClick={() => setSelectedNodeId(nd.id)}
                          className={`rounded-md border px-2 py-0.5 font-semibold transition ${
                            nd.id === selectedNodeId
                              ? 'border-cyan-400 bg-cyan-500/20 text-white'
                              : nd.status === 'added'
                                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                                : nd.status === 'removed'
                                  ? 'border-rose-500/40 bg-rose-500/10 text-rose-300'
                                  : 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                          }`}
                        >
                          {nd.status === 'added' ? '+' : nd.status === 'removed' ? '-' : '~'}{' '}
                          {nd.draftLabel ?? nd.baseLabel}
                        </button>
                      ))
                    )}
                  </div>

                  <div className="min-h-0 flex-1">
                    <ReactFlowProvider>
                      <ReactFlow
                        nodes={rfDiffNodes}
                        edges={rfDiffEdges}
                        nodeTypes={diffNodeTypes}
                        fitView
                        nodesDraggable={false}
                        nodesConnectable={false}
                        elementsSelectable={true}
                        onNodeClick={(_e, n) => setSelectedNodeId(n.id)}
                        colorMode={tokens.mode}
                      >
                        {tokens.canvas.gridVariant !== 'none' && (
                          <Background variant={bgVariant} color={tokens.canvas.gridDot} gap={20} />
                        )}
                        <Controls showInteractive={false} />
                      </ReactFlow>
                    </ReactFlowProvider>
                  </div>
                </div>

                {/* Right: Selected Node Before/After Field Diff */}
                <div className="col-span-5 flex min-h-0 flex-col bg-slate-950/60">
                  <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-300">
                      Before / After Diff Inspector
                    </span>
                    <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                      Secrets Redacted
                    </span>
                  </div>

                  <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
                    {diff.riskAlerts.length > 0 && (
                      <div className="space-y-1.5 rounded-xl border border-amber-500/35 bg-amber-950/20 p-2.5">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-amber-300">
                          Risk & Impact Alerts ({diff.riskAlerts.length})
                        </div>
                        {diff.riskAlerts.map((alert, i) => (
                          <div
                            key={i}
                            className={`flex items-start gap-2 rounded-lg border px-2 py-1.5 text-[11px] ${
                              alert.severity === 'critical'
                                ? 'border-rose-500/50 bg-rose-950/45 text-rose-200'
                                : 'border-amber-500/30 bg-slate-900/70 text-amber-100'
                            }`}
                          >
                            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                            <div className="min-w-0 flex-1">
                              <div className="font-bold">{alert.title}</div>
                              <div className="text-[10.5px] opacity-85">{alert.detail}</div>
                            </div>
                            {alert.nodeId && (
                              <button
                                type="button"
                                onClick={() => setSelectedNodeId(alert.nodeId!)}
                                className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-cyan-300 hover:bg-slate-700"
                              >
                                Inspect
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    {!selectedNodeDiff ? (
                      <div className="rounded-xl border border-dashed border-slate-700 p-8 text-center text-xs text-slate-500">
                        Click any node on the canvas to inspect its Before vs After values.
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        <div className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-900 px-3 py-2">
                          <div>
                            <div className="text-xs font-bold text-slate-50">
                              {selectedNodeDiff.draftLabel ?? selectedNodeDiff.baseLabel}
                            </div>
                            <div className="text-[10.5px] text-slate-400">
                              {NODE_META[selectedNodeDiff.type].title} · ID: <code className="text-slate-300">{selectedNodeDiff.id}</code>
                            </div>
                          </div>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold uppercase ${
                              selectedNodeDiff.status === 'added'
                                ? 'bg-emerald-500 text-slate-950'
                                : selectedNodeDiff.status === 'removed'
                                  ? 'bg-rose-500 text-white'
                                  : selectedNodeDiff.status === 'modified'
                                    ? 'bg-amber-400 text-slate-950'
                                    : 'bg-slate-800 text-slate-400'
                            }`}
                          >
                            {selectedNodeDiff.status}
                          </span>
                        </div>

                        {selectedNodeDiff.fieldDiffs.length === 0 ? (
                          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 text-center text-xs text-slate-400">
                            No configuration changes on this node.
                          </div>
                        ) : (
                          selectedNodeDiff.fieldDiffs.map((entry, idx) => (
                            <FieldDiffCard key={`${entry.path}_${idx}`} entry={entry} />
                          ))
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* TAB 2: ZERO-HTTP EVIDENCE & REFERENCE ID TRACE */}
            {activeTab === 'evidence' && (
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-slate-950/60">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/70 px-4 py-2.5 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/45 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-bold text-emerald-300">
                      <ShieldCheck className="h-3.5 w-3.5" />
                      Guaranteed 0 HTTP Requests · 0 DB Writes
                    </span>

                    <label className="inline-flex items-center gap-1.5 text-slate-300">
                      <span className="text-[11px] text-slate-400">Reference ID:</span>
                      <select
                        value={selectedRefId}
                        onChange={(e) => {
                          setSelectedRefId(e.target.value);
                          void runTrace(e.target.value, previewEnv);
                        }}
                        className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 font-mono text-xs text-cyan-200"
                      >
                        <option value="">Auto (First Row)</option>
                        {(trace?.availableReferenceIds ?? []).map((rid) => (
                          <option key={rid} value={rid}>
                            {rid}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="inline-flex items-center gap-1.5 text-slate-300">
                      <span className="text-[11px] text-slate-400">Preview Env:</span>
                      <select
                        value={previewEnv || activeDraft.draftSnapshot.defaultEnv}
                        onChange={(e) => {
                          const nextEnv = e.target.value as EnvType;
                          setPreviewEnv(nextEnv);
                          void runTrace(selectedRefId, nextEnv);
                        }}
                        className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-200"
                      >
                        <option value="DEV">DEV</option>
                        <option value="UAT">UAT</option>
                        <option value="PROD">PROD (dry preview only)</option>
                      </select>
                    </label>
                  </div>

                  <button
                    type="button"
                    disabled={traceLoading}
                    onClick={() => void runTrace()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
                  >
                    {traceLoading ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Play className="h-3.5 w-3.5" />
                    )}
                    Re-Run Zero-HTTP Trace
                  </button>
                </div>

                {traceError && (
                  <div className="border-b border-rose-500/40 bg-rose-950/50 px-4 py-2 text-xs text-rose-200">
                    {traceError}
                  </div>
                )}

                {traceLoading && !trace ? (
                  <div className="flex flex-1 items-center justify-center gap-2 text-sm text-slate-400">
                    <Loader2 className="h-5 w-5 animate-spin text-cyan-400" /> Running zero-side-effect trace...
                  </div>
                ) : trace ? (
                  <div className="grid min-h-0 flex-1 grid-cols-12 divide-x divide-slate-800 overflow-hidden">
                    {/* Left: Source Rows + Step-by-Step Pipeline Trace */}
                    <div className="col-span-7 min-h-0 space-y-4 overflow-y-auto p-4">
                      {/* Source Rows for Selected Reference ID */}
                      {trace.sourceTables.length > 0 && (
                        <div className="space-y-2">
                          <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-300">
                            1. Source Rows Matched for Reference ID{' '}
                            <code className="rounded bg-slate-800 px-1.5 py-0.5 text-cyan-200">
                              {trace.selectedReferenceId ?? '(Row #1)'}
                            </code>
                          </div>
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            {trace.sourceTables.map((tbl) => (
                              <div
                                key={tbl.nodeId}
                                className="rounded-xl border border-slate-800 bg-slate-900/90 p-2.5 text-xs"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-bold text-slate-50">{tbl.nodeLabel}</span>
                                  <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                                    {tbl.matchedRowCount} / {tbl.totalRows} rows
                                  </span>
                                </div>
                                {tbl.matchedRows.length > 0 ? (
                                  <pre className="mt-1.5 max-h-28 overflow-auto rounded bg-slate-950 p-1.5 font-mono text-[10px] text-slate-300">
                                    {JSON.stringify(tbl.matchedRows, null, 2)}
                                  </pre>
                                ) : (
                                  <div className="mt-1 text-[10.5px] italic text-slate-500">
                                    0 matching rows for this Reference ID
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Node-by-Node Trace Steps */}
                      <div className="space-y-2">
                        <div className="text-[11px] font-bold uppercase tracking-wider text-cyan-300">
                          2. Step-by-Step Pipeline Trace ({trace.steps.length} step(s) · {trace.durationMs}ms)
                        </div>
                        <div className="space-y-2">
                          {trace.steps.map((st, idx) => (
                            <div
                              key={`${st.nodeId}_${idx}`}
                              className="rounded-xl border border-slate-800 bg-slate-900/90 p-3 text-xs"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {st.nodeNumber !== undefined && (
                                    <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] font-bold text-indigo-300">
                                      #{st.nodeNumber}
                                    </span>
                                  )}
                                  <span className="font-bold text-slate-50">{st.nodeLabel}</span>
                                  <span className="text-[10px] uppercase text-slate-500">
                                    {st.nodeType}
                                  </span>
                                  {st.diffStatus !== 'unchanged' && (
                                    <span
                                      className={`rounded px-1.5 py-0.5 text-[9.5px] font-bold uppercase ${
                                        st.diffStatus === 'added'
                                          ? 'bg-emerald-500/20 text-emerald-300'
                                          : 'bg-amber-500/20 text-amber-200'
                                      }`}
                                    >
                                      {st.diffStatus}
                                    </span>
                                  )}
                                </div>

                                <span
                                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                    st.traceStatus === 'simulated'
                                      ? 'bg-emerald-500/20 text-emerald-300'
                                      : st.traceStatus === 'preview_only'
                                        ? 'bg-sky-500/20 text-sky-200'
                                        : st.traceStatus === 'skipped'
                                          ? 'bg-slate-800 text-slate-400'
                                          : st.traceStatus === 'error'
                                            ? 'bg-rose-500/25 text-rose-200'
                                            : 'bg-amber-500/20 text-amber-200'
                                  }`}
                                >
                                  {st.traceStatus === 'simulated' && <CheckCircle2 className="h-3 w-3" />}
                                  {st.traceStatus === 'preview_only' && <Eye className="h-3 w-3" />}
                                  {st.traceStatus === 'skipped' && <SkipForward className="h-3 w-3" />}
                                  {(st.traceStatus === 'untested' || st.traceStatus === 'error') && (
                                    <AlertTriangle className="h-3 w-3" />
                                  )}
                                  {st.traceStatus.replace('_', ' ')}
                                </span>
                              </div>

                              <div className="mt-1 text-[11px] text-slate-300">{st.summary}</div>
                              {st.reason && (
                                <div className="mt-1 text-[10.5px] text-amber-200/90">{st.reason}</div>
                              )}
                              {st.arrayLengths && Object.keys(st.arrayLengths).length > 0 && (
                                <div className="mt-1.5 flex flex-wrap gap-1.5">
                                  {Object.entries(st.arrayLengths).map(([k, len]) => (
                                    <span
                                      key={k}
                                      className="rounded border border-cyan-500/35 bg-cyan-500/15 px-1.5 py-0.5 font-mono text-[10px] text-cyan-200"
                                    >
                                      {k}[{len}]
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* Right: Final Outbound Payloads + Tested vs Not Tested */}
                    <div className="col-span-5 min-h-0 space-y-4 overflow-y-auto p-4">
                      {/* Tested vs Untested Summary */}
                      <div className="rounded-xl border border-slate-800 bg-slate-900/90 p-3 text-xs">
                        <div className="mb-2 text-[11px] font-bold uppercase tracking-wider text-slate-300">
                          Test Coverage Summary (0 Outbound Calls)
                        </div>
                        <div className="grid grid-cols-4 gap-1.5 text-center font-mono text-[10.5px]">
                          <div className="rounded-lg bg-emerald-500/15 p-1.5 text-emerald-300">
                            <div className="text-sm font-bold">{trace.testedSummary.simulatedCount}</div>
                            <div>Simulated</div>
                          </div>
                          <div className="rounded-lg bg-sky-500/15 p-1.5 text-sky-200">
                            <div className="text-sm font-bold">{trace.testedSummary.previewOnlyCount}</div>
                            <div>Preview Only</div>
                          </div>
                          <div className="rounded-lg bg-amber-500/15 p-1.5 text-amber-200">
                            <div className="text-sm font-bold">
                              {trace.testedSummary.untestedCount + trace.testedSummary.skippedCount}
                            </div>
                            <div>Skip/Untest</div>
                          </div>
                          <div className="rounded-lg bg-rose-500/15 p-1.5 text-rose-200">
                            <div className="text-sm font-bold">{trace.testedSummary.errorCount}</div>
                            <div>Errors</div>
                          </div>
                        </div>

                        {trace.untestedNodes.length > 0 && (
                          <div className="mt-2.5 space-y-1 border-t border-slate-800 pt-2">
                            <div className="text-[10px] font-bold uppercase text-amber-300">
                              Not Live-Tested / Skipped in Zero-Side-Effect Preview:
                            </div>
                            {trace.untestedNodes.map((un, i) => (
                              <div key={i} className="text-[10.5px] text-slate-300">
                                • <strong className="text-slate-50">{un.nodeLabel}</strong>: {un.reason}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Final Prepared Payloads */}
                      <div className="space-y-2.5">
                        <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-300">
                          Prepared Outbound Payload(s) — Secrets Redacted
                        </div>
                        {trace.finalPayloads.length === 0 ? (
                          <div className="rounded-xl border border-dashed border-slate-700 p-6 text-center text-xs text-slate-500">
                            No outbound payloads prepared for this Reference ID.
                          </div>
                        ) : (
                          trace.finalPayloads.map((fp, i) => (
                            <div
                              key={`${fp.nodeId}_${i}`}
                              className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900"
                            >
                              <div className="space-y-1 border-b border-slate-800 bg-slate-950/90 px-3 py-2 text-xs">
                                <div className="flex flex-wrap items-center justify-between gap-1.5">
                                  <span className="font-bold text-slate-50">{fp.nodeLabel}</span>
                                  <span
                                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                                      fp.env === 'PROD'
                                        ? 'bg-rose-600 text-white'
                                        : 'bg-sky-500/20 text-sky-200'
                                    }`}
                                  >
                                    {fp.env} {fp.methodOrOp ? `· ${fp.methodOrOp}` : ''}
                                  </span>
                                </div>
                                {fp.targetUrlOrDb && (
                                  <div className="truncate font-mono text-[10.5px] text-cyan-300">
                                    {fp.targetUrlOrDb}
                                  </div>
                                )}
                                {Object.keys(fp.arrayLengths).length > 0 && (
                                  <div className="flex flex-wrap gap-1 pt-0.5">
                                    {Object.entries(fp.arrayLengths).map(([k, len]) => (
                                      <span
                                        key={k}
                                        className="rounded border border-emerald-500/35 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-200"
                                      >
                                        {k}: Array({len})
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </div>
                              {fp.maskedHeaders && Object.keys(fp.maskedHeaders).length > 0 && (
                                <div className="border-b border-slate-800/80 bg-slate-950/50 px-3 py-1.5 font-mono text-[10px] text-slate-400">
                                  Headers:{' '}
                                  {Object.entries(fp.maskedHeaders)
                                    .map(([hk, hv]) => `${hk}: ${hv}`)
                                    .join(' · ')}
                                </div>
                              )}
                              <pre className="max-h-80 overflow-auto p-3 font-mono text-[11px] leading-relaxed text-emerald-200">
                                {JSON.stringify(fp.payload, null, 2)}
                              </pre>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
            )}

            {/* TAB 3: APPROVE / REQUEST CHANGES & DECISION HISTORY */}
            {activeTab === 'approve' && (
              <div className="grid min-h-0 flex-1 grid-cols-12 divide-x divide-slate-800 overflow-hidden bg-slate-950/60">
                {/* Left: Pre-Approval Impact & Decision Form */}
                <div className="col-span-7 min-h-0 space-y-4 overflow-y-auto p-4 text-xs">
                  {/* Impact Scope Summary */}
                  <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/90 p-4">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                        Pre-Approval Execution Scope
                      </h3>
                      <span
                        className={`rounded-full px-2.5 py-0.5 font-mono text-[11px] font-extrabold ${
                          activeDraft.draftSnapshot.defaultEnv === 'PROD'
                            ? 'bg-rose-600 text-white'
                            : activeDraft.draftSnapshot.defaultEnv === 'UAT'
                              ? 'bg-amber-500/20 text-amber-200'
                              : 'bg-emerald-500/20 text-emerald-300'
                        }`}
                      >
                        Target Env: {activeDraft.draftSnapshot.defaultEnv}
                      </span>
                    </div>

                    {/* Outbound Destinations Table */}
                    <div>
                      <div className="mb-1.5 text-[10.5px] font-bold uppercase text-slate-400">
                        Outbound Destinations ({diff.destinations.length})
                      </div>
                      {diff.destinations.length === 0 ? (
                        <div className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-slate-500">
                          No external HTTP or Database action nodes in this draft.
                        </div>
                      ) : (
                        <div className="overflow-hidden rounded-lg border border-slate-800">
                          <table className="w-full text-left text-[11px]">
                            <thead className="bg-slate-950 text-[10px] uppercase text-slate-400">
                              <tr>
                                <th className="px-2.5 py-1.5">Node</th>
                                <th className="px-2.5 py-1.5">Method / Op</th>
                                <th className="px-2.5 py-1.5">Env</th>
                                <th className="px-2.5 py-1.5">Destination</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-800">
                              {diff.destinations.map((dest) => (
                                <tr key={dest.nodeId} className={dest.isProd ? 'bg-rose-950/30' : ''}>
                                  <td className="px-2.5 py-1.5 font-semibold text-slate-50">
                                    {dest.nodeLabel}
                                  </td>
                                  <td className="px-2.5 py-1.5 font-mono font-bold text-amber-300">
                                    {dest.methodOrOp}
                                  </td>
                                  <td className="px-2.5 py-1.5 font-mono">
                                    <span
                                      className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                        dest.isProd
                                          ? 'bg-rose-600 text-white'
                                          : 'bg-slate-800 text-slate-200'
                                      }`}
                                    >
                                      {dest.env}
                                    </span>
                                  </td>
                                  <td className="px-2.5 py-1.5 font-mono text-[10.5px] text-cyan-200">
                                    <div>
                                      {dest.connectionName} · {dest.targetUrlOrDb}
                                    </div>
                                    {dest.changedFrom && (
                                      <div className="text-[10px] text-rose-300">
                                        was: {dest.changedFrom.env} · {dest.changedFrom.methodOrOp}{' '}
                                        {dest.changedFrom.targetUrlOrDb}
                                      </div>
                                    )}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>

                    {/* Data Scope */}
                    <div>
                      <div className="mb-1.5 text-[10.5px] font-bold uppercase text-slate-400">
                        Input Data Scope ({diff.dataScope.draftTotalRows} total row(s))
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {diff.dataScope.tables.map((t) => (
                          <span
                            key={t.nodeId}
                            className="rounded-lg border border-slate-800 bg-slate-950 px-2 py-1 font-mono text-[10.5px] text-slate-300"
                          >
                            {t.label}: {t.baseRowCount} → <strong>{t.draftRowCount}</strong> rows
                          </span>
                        ))}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-2 text-[10.5px] text-slate-400">
                      <span>
                        Approval Fingerprint:{' '}
                        <code className="text-slate-200">
                          {activeDraft.currentFingerprint.slice(0, 16)}…
                        </code>
                      </span>
                      {activeDraft.approvedBy && (
                        <span>
                          Last Approved: <strong className="text-emerald-300">{activeDraft.approvedBy}</strong> (rev #
                          {activeDraft.approvedRevision}) ·{' '}
                          {activeDraft.approvedAt
                            ? new Date(activeDraft.approvedAt).toLocaleString()
                            : ''}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Decision Controls */}
                  <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/90 p-4">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                      Reviewer Decision
                    </h3>
                    <p className="text-[11px] leading-relaxed text-slate-400">
                      • <strong>Request Changes</strong> leaves the active workflow completely untouched.
                      <br />• <strong>Approve</strong> applies this draft revision to the workflow and records your approval fingerprint — it{' '}
                      <strong className="text-amber-300">never runs automatically</strong> and never bypasses RBAC or PROD confirmation. Any later edit invalidates this approval.
                    </p>

                    {!canApprove && (
                      <div className="rounded-lg border border-amber-500/40 bg-amber-950/40 px-3 py-2 text-[11px] text-amber-200">
                        Admin role is required to approve or request changes when RBAC is enabled.
                      </div>
                    )}

                    {decisionError && (
                      <div className="rounded-lg border border-rose-500/45 bg-rose-950/50 px-3 py-2 text-[11px] text-rose-200">
                        {decisionError}
                      </div>
                    )}

                    <textarea
                      rows={3}
                      value={decisionNote}
                      disabled={!canApprove || Boolean(deciding)}
                      onChange={(e) => setDecisionNote(e.target.value)}
                      placeholder="Add review note (e.g. Verified REF-001 payload 3 recipients + 2 attachments, or explain what AI needs to fix)..."
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 p-2.5 text-xs text-slate-100 outline-none focus:border-indigo-500"
                    />

                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <button
                        type="button"
                        disabled={!canApprove || Boolean(deciding)}
                        onClick={() => void handleDecision('changes_requested')}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/50 bg-rose-500/15 px-4 py-2 text-xs font-bold text-rose-200 transition hover:bg-rose-500/25 disabled:opacity-45"
                      >
                        {deciding === 'changes_requested' ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <XCircle className="h-3.5 w-3.5" />
                        )}
                        Request Changes
                      </button>
                      <button
                        type="button"
                        disabled={!canApprove || Boolean(deciding) || activeDraft.isApprovalValid}
                        onClick={() => void handleDecision('approved')}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white shadow-lg shadow-emerald-950/40 transition hover:bg-emerald-500 disabled:opacity-45"
                      >
                        {deciding === 'approved' ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <ShieldCheck className="h-3.5 w-3.5" />
                        )}
                        {activeDraft.isApprovalValid
                          ? `Already Approved (Rev #${activeDraft.approvedRevision})`
                          : `Approve Draft Rev #${activeDraft.draftRevision}`}
                      </button>
                    </div>
                  </div>
                </div>

                {/* Right: Persistent Decision History Timeline */}
                <div className="col-span-5 flex min-h-0 flex-col bg-slate-950/70">
                  <div className="flex items-center gap-2 border-b border-slate-800 px-4 py-2.5">
                    <History className="h-4 w-4 text-indigo-400" />
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-300">
                      Decision & Revision Audit History ({activeDraft.decisions?.length ?? 0})
                    </span>
                  </div>
                  <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-4 text-xs">
                    {(activeDraft.decisions ?? []).length === 0 ? (
                      <div className="text-center text-slate-500">No decisions recorded yet.</div>
                    ) : (
                      (activeDraft.decisions ?? []).map((rec) => (
                        <div
                          key={rec.id}
                          className={`rounded-xl border p-3 ${
                            rec.decision === 'approved'
                              ? 'border-emerald-500/40 bg-emerald-950/20'
                              : rec.decision === 'changes_requested'
                                ? 'border-rose-500/40 bg-rose-950/20'
                                : rec.decision === 'invalidated'
                                  ? 'border-amber-500/45 bg-amber-950/25'
                                  : 'border-slate-800 bg-slate-900/80'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                              <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] font-bold text-indigo-300">
                                rev #{rec.draftRevision}
                              </span>
                              <span className="font-bold uppercase text-slate-50">
                                {rec.decision.replace('_', ' ')}
                              </span>
                            </div>
                            <span className="rounded bg-slate-950 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                              {rec.targetEnv}
                            </span>
                          </div>
                          {rec.note && (
                            <p className="mt-1.5 text-[11.5px] text-slate-200">{rec.note}</p>
                          )}
                          <div className="mt-2 flex items-center justify-between text-[10px] text-slate-500">
                            <span>
                              {rec.actor} ({rec.actorType})
                            </span>
                            <span>{new Date(rec.createdAt).toLocaleString()}</span>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
