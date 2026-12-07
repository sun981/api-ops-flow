import { useEffect, useState } from 'react';
import { GitCompare, History, RotateCcw, X } from 'lucide-react';
import type { Workflow, WorkflowVersionSummary, WorkflowVersionDiff } from '@api-ops/shared';
import { api } from '../api/client';

interface WorkflowHistoryModalProps {
  open: boolean;
  workflowId: string | null;
  workflowName: string;
  isLocked: boolean;
  onClose: () => void;
  onRolledBack: (wf: Workflow) => void;
}

export function WorkflowHistoryModal({
  open,
  workflowId,
  workflowName,
  isLocked,
  onClose,
  onRolledBack,
}: WorkflowHistoryModalProps) {
  const [versions, setVersions] = useState<WorkflowVersionSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [fromId, setFromId] = useState<string>('');
  const [toId, setToId] = useState<string>('');
  const [diff, setDiff] = useState<WorkflowVersionDiff | null>(null);
  const [rollingBackId, setRollingBackId] = useState<string | null>(null);
  const [confirmRollbackId, setConfirmRollbackId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !workflowId) return;
    setLoading(true);
    setError(null);
    setDiff(null);
    void api
      .listWorkflowVersions(workflowId)
      .then((list) => {
        setVersions(list);
        if (list.length >= 2) {
          setToId(list[0].id);
          setFromId(list[1].id);
        } else if (list.length === 1) {
          setToId(list[0].id);
          setFromId(list[0].id);
        }
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
  }, [open, workflowId]);

  useEffect(() => {
    if (!open || !workflowId || !fromId || !toId || fromId === toId) {
      setDiff(null);
      return;
    }
    void api
      .diffWorkflowVersions(workflowId, fromId, toId)
      .then(setDiff)
      .catch(() => setDiff(null));
  }, [fromId, open, toId, workflowId]);

  if (!open || !workflowId) return null;

  const handleRollback = async (ver: WorkflowVersionSummary) => {
    setConfirmRollbackId(null);
    setRollingBackId(ver.id);
    setError(null);
    try {
      const res = await api.rollbackWorkflowVersion(workflowId, ver.id);
      onRolledBack(res.item);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRollingBackId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--modal-backdrop)] p-4 backdrop-blur-sm">
      <div className="flex max-h-[86vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950/80 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-indigo-500/40 bg-indigo-500/15 text-indigo-300">
              <History className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-slate-50">Version History & Diff</h2>
              <p className="text-[11px] text-slate-400">
                {workflowName} — Every save & approval automatically records an immutable snapshot.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && (
          <div className="border-b border-rose-500/40 bg-rose-950/60 px-5 py-2 text-xs text-rose-200">
            {error}
          </div>
        )}

        {/* Body */}
        <div className="grid min-h-0 flex-1 grid-cols-12 divide-x divide-slate-800 overflow-hidden text-xs">
          {/* Left: Version List */}
          <div className="col-span-5 flex min-h-0 flex-col overflow-y-auto p-3">
            <div className="mb-2 text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Saved Snapshots ({versions.length})
            </div>
            {loading ? (
              <div className="py-8 text-center text-slate-500">Loading versions...</div>
            ) : (
              <div className="space-y-2">
                {versions.map((ver, idx) => (
                  <div
                    key={ver.id}
                    className={`rounded-xl border p-2.5 transition ${
                      idx === 0
                        ? 'border-indigo-500/50 bg-indigo-500/10'
                        : 'border-slate-800 bg-slate-950/70'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] font-bold text-indigo-300">
                          v{ver.versionNumber}
                        </span>
                        {idx === 0 && (
                          <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[9px] font-bold text-emerald-300">
                            CURRENT
                          </span>
                        )}
                      </div>
                      {!isLocked &&
                        idx > 0 &&
                        (confirmRollbackId === ver.id ? (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={rollingBackId === ver.id}
                              onClick={() => void handleRollback(ver)}
                              className="inline-flex items-center gap-1 rounded-md bg-amber-600 px-2 py-0.5 text-[10px] font-bold text-white hover:bg-amber-500 disabled:opacity-50"
                            >
                              Restore v{ver.versionNumber}?
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmRollbackId(null)}
                              className="rounded-md bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-slate-700"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={rollingBackId === ver.id}
                            onClick={() => setConfirmRollbackId(ver.id)}
                            className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
                          >
                            <RotateCcw className="h-3 w-3" />
                            {rollingBackId === ver.id ? 'Restoring...' : 'Rollback'}
                          </button>
                        ))}
                    </div>
                    <div className="mt-1 text-[11px] font-medium text-slate-200">
                      {ver.changeSummary || 'Saved workflow update'}
                    </div>
                    <div className="mt-1 flex items-center justify-between text-[10px] text-slate-500">
                      <span>
                        {ver.nodeCount} nodes · {ver.edgeCount} edges
                      </span>
                      <span>
                        {ver.createdBy || 'human'} · {new Date(ver.createdAt).toLocaleString()}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Right: Visual Diff Comparator */}
          <div className="col-span-7 flex min-h-0 flex-col overflow-y-auto bg-slate-950/50 p-4">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <GitCompare className="h-4 w-4 text-cyan-400" />
              <span className="text-[11px] font-bold uppercase tracking-wider text-cyan-300">
                Compare Versions
              </span>
              <select
                value={fromId}
                onChange={(e) => setFromId(e.target.value)}
                className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200"
              >
                {versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    From v{v.versionNumber} ({new Date(v.createdAt).toLocaleTimeString()})
                  </option>
                ))}
              </select>
              <span className="text-slate-500">→</span>
              <select
                value={toId}
                onChange={(e) => setToId(e.target.value)}
                className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200"
              >
                {versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    To v{v.versionNumber} ({new Date(v.createdAt).toLocaleTimeString()})
                  </option>
                ))}
              </select>
            </div>

            {!diff ? (
              <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center text-slate-500">
                Select two different versions above to inspect added, removed, or modified nodes and edges.
              </div>
            ) : (
              <div className="space-y-3">
                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-center">
                    <div className="text-lg font-bold text-emerald-300">+{diff.addedNodes.length}</div>
                    <div className="text-[10px] text-emerald-200/80">Nodes Added</div>
                  </div>
                  <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-2.5 text-center">
                    <div className="text-lg font-bold text-amber-300">{diff.modifiedNodes.length}</div>
                    <div className="text-[10px] text-amber-200/80">Nodes Modified</div>
                  </div>
                  <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-2.5 text-center">
                    <div className="text-lg font-bold text-rose-300">-{diff.removedNodes.length}</div>
                    <div className="text-[10px] text-rose-200/80">Nodes Removed</div>
                  </div>
                </div>

                <div className="text-[11px] text-slate-400">
                  Edges: <span className="text-emerald-300">+{diff.edgesAdded}</span> /{' '}
                  <span className="text-rose-300">-{diff.edgesRemoved}</span>
                </div>

                {diff.addedNodes.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[10px] font-bold uppercase text-emerald-400">Added Nodes</div>
                    {diff.addedNodes.map((n) => (
                      <div
                        key={n.id}
                        className="rounded-lg border border-emerald-500/30 bg-emerald-950/30 px-2.5 py-1.5 text-emerald-200"
                      >
                        + <strong>{n.label}</strong>{' '}
                        <span className="font-mono text-[10px] text-emerald-400/80">({n.type})</span>
                      </div>
                    ))}
                  </div>
                )}

                {diff.removedNodes.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[10px] font-bold uppercase text-rose-400">Removed Nodes</div>
                    {diff.removedNodes.map((n) => (
                      <div
                        key={n.id}
                        className="rounded-lg border border-rose-500/30 bg-rose-950/30 px-2.5 py-1.5 text-rose-200"
                      >
                        - <strong>{n.label}</strong>{' '}
                        <span className="font-mono text-[10px] text-rose-400/80">({n.type})</span>
                      </div>
                    ))}
                  </div>
                )}

                {diff.modifiedNodes.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[10px] font-bold uppercase text-amber-400">Modified Nodes</div>
                    {diff.modifiedNodes.map((n) => (
                      <div
                        key={n.id}
                        className="rounded-lg border border-amber-500/30 bg-amber-950/25 px-2.5 py-2"
                      >
                        <div className="font-semibold text-amber-200">
                          ~ {n.label}{' '}
                          <span className="font-mono text-[10px] text-slate-400">({n.id})</span>
                        </div>
                        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] text-slate-300">
                          {n.changes.map((c, i) => (
                            <li key={i}>{c}</li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                )}

                {diff.addedNodes.length === 0 &&
                  diff.removedNodes.length === 0 &&
                  diff.modifiedNodes.length === 0 &&
                  diff.edgesAdded === 0 &&
                  diff.edgesRemoved === 0 && (
                    <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 text-center text-slate-400">
                      No structural differences between v{diff.fromVersion} and v{diff.toVersion}.
                    </div>
                  )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
