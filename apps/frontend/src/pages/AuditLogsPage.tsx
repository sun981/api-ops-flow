import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Edit3,
  Eye,
  History,
  RefreshCw,
  RotateCcw,
  X,
  XCircle,
} from 'lucide-react';
import type { ExecutionDetail, ExecutionItemLog, ExecutionSummary } from '@api-ops/shared';
import { api } from '../api/client';
import { SyntaxEditor } from '../components/SyntaxEditor';

interface AuditLogsPageProps {
  onRetryFailedFromAudit: (execution: ExecutionDetail) => void;
}

export function AuditLogsPage({ onRetryFailedFromAudit }: AuditLogsPageProps) {
  const [executions, setExecutions] = useState<ExecutionSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ExecutionDetail | null>(null);
  const [envFilter, setEnvFilter] = useState('');
  const [loading, setLoading] = useState(false);
  const [inspectItem, setInspectItem] = useState<ExecutionItemLog | null>(null);
  const [editingItem, setEditingItem] = useState<ExecutionItemLog | null>(null);
  const [editJson, setEditJson] = useState('');

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const list = await api.listExecutions(envFilter ? { env: envFilter } : undefined);
      setExecutions(list);
      if (list.length > 0 && !selectedId) {
        setSelectedId(list[0].id);
      }
    } finally {
      setLoading(false);
    }
  }, [envFilter, selectedId]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    void api.getExecutionDetail(selectedId).then(setDetail);
  }, [selectedId]);

  const handleSaveFix = async () => {
    if (!editingItem || !detail) return;
    const parsed = JSON.parse(editJson);
    await api.patchExecutionItem(detail.id, editingItem.id, { mappedPayload: parsed });
    const refreshed = await api.getExecutionDetail(detail.id);
    setDetail(refreshed);
    setEditingItem(null);
  };

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      {/* Left History List */}
      <div className="flex w-96 shrink-0 flex-col border-r border-slate-800 bg-slate-900/70">
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-300">
            <History className="h-4 w-4 text-indigo-400" />
            Permanent Audit Logs
          </div>
          <div className="flex items-center gap-1.5">
            <select
              value={envFilter}
              onChange={(e) => setEnvFilter(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-200"
            >
              <option value="">All Envs</option>
              <option value="DEV">DEV</option>
              <option value="UAT">UAT</option>
              <option value="PROD">PROD</option>
            </select>
            <button
              type="button"
              onClick={() => void loadList()}
              className="rounded-lg border border-slate-700 p-1 text-slate-300 hover:bg-slate-800"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-1.5 overflow-y-auto p-3">
          {executions.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">
              No execution logs recorded yet.
            </div>
          ) : (
            executions.map((ex) => (
              <button
                key={ex.id}
                type="button"
                onClick={() => setSelectedId(ex.id)}
                className={`flex w-full flex-col gap-1 rounded-xl border px-3 py-2.5 text-left transition ${
                  selectedId === ex.id
                    ? 'border-indigo-500 bg-indigo-500/15'
                    : 'border-slate-800 bg-slate-900 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-semibold text-white">
                    {ex.workflowName}
                  </span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                      ex.env === 'PROD'
                        ? 'bg-rose-500/20 text-rose-300'
                        : ex.env === 'UAT'
                          ? 'bg-amber-500/20 text-amber-300'
                          : 'bg-emerald-500/20 text-emerald-300'
                    }`}
                  >
                    {ex.env}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[11px] text-slate-400">
                  <span>
                    {ex.mode} · <span className="text-emerald-400">{ex.successCount} OK</span> /{' '}
                    <span className="text-rose-400">{ex.failedCount} Fail</span>
                  </span>
                  <span>{new Date(ex.startedAt).toLocaleString()}</span>
                </div>
              </button>
            ))
          )}
        </div>
      </div>

      {/* Right Detail */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-slate-950">
        {!detail ? (
          <div className="flex flex-1 items-center justify-center text-xs text-slate-500">
            Select an execution from the left to inspect its permanent Request/Response audit log.
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900 px-5 py-3">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-bold text-white">{detail.workflowName}</h2>
                  <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-slate-300">
                    {detail.id}
                  </span>
                  <span
                    className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                      detail.env === 'PROD'
                        ? 'bg-rose-500/20 text-rose-300'
                        : detail.env === 'UAT'
                          ? 'bg-amber-500/20 text-amber-300'
                          : 'bg-emerald-500/20 text-emerald-300'
                    }`}
                  >
                    {detail.env}
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-slate-400">
                  Started: {new Date(detail.startedAt).toLocaleString()} · Mode: {detail.mode} · Total:{' '}
                  {detail.totalItems} ({detail.successCount} success, {detail.failedCount} failed)
                </p>
              </div>

              <div className="flex items-center gap-2">
                {detail.failedCount > 0 && (
                  <button
                    type="button"
                    onClick={() => onRetryFailedFromAudit(detail)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Retry Failed ({detail.failedCount})
                  </button>
                )}
                <a
                  href={api.getExportDownloadUrl(detail.id, 'xlsx')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
                >
                  <Download className="h-3.5 w-3.5 text-emerald-400" />
                  Excel (.xlsx)
                </a>
                <a
                  href={api.getExportDownloadUrl(detail.id, 'csv')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
                >
                  <Download className="h-3.5 w-3.5 text-sky-400" />
                  CSV
                </a>
              </div>
            </div>

            <div className="flex-1 overflow-auto p-4">
              <table className="w-full overflow-hidden rounded-xl border border-slate-800 bg-slate-900 text-left text-xs">
                <thead className="bg-slate-950 text-[10px] uppercase text-slate-400">
                  <tr>
                    <th className="px-3 py-2">#</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">HTTP</th>
                    <th className="px-3 py-2">Endpoint</th>
                    <th className="px-3 py-2">Mapped Payload</th>
                    <th className="px-3 py-2">Response / Error</th>
                    <th className="sticky right-0 bg-slate-950 px-3 py-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {detail.itemLogs.map((item) => (
                    <tr key={item.id} className="hover:bg-slate-800/50">
                      <td className="px-3 py-2 font-mono text-slate-400">{item.itemIndex + 1}</td>
                      <td className="px-3 py-2">
                        {item.status === 'success' ? (
                          <span className="inline-flex items-center gap-1 text-emerald-400">
                            <CheckCircle2 className="h-3.5 w-3.5" /> OK
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-rose-400">
                            <XCircle className="h-3.5 w-3.5" /> Failed
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 font-mono">
                        {item.httpStatus ?? 'ERR'} ({item.durationMs}ms)
                      </td>
                      <td className="max-w-[220px] truncate px-3 py-2 font-mono text-[11px] text-slate-300">
                        {item.httpMethod} {item.requestUrl}
                      </td>
                      <td className="max-w-[240px] truncate px-3 py-2 font-mono text-[11px] text-slate-400">
                        {JSON.stringify(item.mappedPayload)}
                      </td>
                      <td className="max-w-[240px] truncate px-3 py-2 text-[11px]">
                        {item.errorMessage ? (
                          <span className="text-rose-300">{item.errorMessage}</span>
                        ) : (
                          <span className="font-mono text-emerald-300">
                            {JSON.stringify(item.responseBody)}
                          </span>
                        )}
                      </td>
                      <td className="sticky right-0 bg-slate-900/95 px-3 py-2 text-right shadow-[-8px_0_12px_-6px_rgba(0,0,0,0.6)]">
                        <div className="inline-flex gap-1">
                          <button
                            type="button"
                            onClick={() => setInspectItem(item)}
                            className="rounded border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
                          >
                            <Eye className="inline h-3 w-3" /> Inspect
                          </button>
                          {item.status === 'failed' && (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingItem(item);
                                setEditJson(JSON.stringify(item.mappedPayload ?? {}, null, 2));
                              }}
                              className="rounded border border-amber-500/40 bg-amber-500/15 px-2 py-1 text-[11px] text-amber-200 hover:bg-amber-500/25"
                            >
                              <Edit3 className="inline h-3 w-3" /> Fix
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* Inspect Modal */}
      {inspectItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4">
          <div className="flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900">
            <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3 text-xs font-semibold">
              <span>
                Row #{inspectItem.itemIndex + 1} · {inspectItem.httpMethod} {inspectItem.requestUrl}
              </span>
              <button type="button" onClick={() => setInspectItem(null)}>
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 overflow-auto p-4 text-xs">
              <div>
                <div className="mb-1 font-semibold text-amber-300">Masked Headers (Secrets Hidden)</div>
                <pre className="mb-3 max-h-32 overflow-auto rounded-lg bg-slate-950 p-2 font-mono text-[11px]">
                  {JSON.stringify(inspectItem.maskedHeaders ?? {}, null, 2)}
                </pre>
                <div className="mb-1 font-semibold text-sky-300">Request Body</div>
                <pre className="max-h-64 overflow-auto rounded-lg bg-slate-950 p-2 font-mono text-[11px]">
                  {JSON.stringify(inspectItem.requestBody ?? {}, null, 2)}
                </pre>
              </div>
              <div>
                <div className="mb-1 font-semibold text-emerald-300">Response Body</div>
                <pre className="max-h-96 overflow-auto rounded-lg bg-slate-950 p-2 font-mono text-[11px]">
                  {JSON.stringify(inspectItem.responseBody ?? inspectItem.errorMessage, null, 2)}
                </pre>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Fix Failed Row Modal */}
      {editingItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4">
          <div className="w-full max-w-xl overflow-hidden rounded-2xl border border-amber-500/50 bg-slate-900">
            <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3 text-xs font-semibold text-amber-200">
              <span>Edit Failed Row #{editingItem.itemIndex + 1} Payload</span>
              <button type="button" onClick={() => setEditingItem(null)}>
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4">
              <SyntaxEditor
                value={editJson}
                onChange={setEditJson}
                language="json"
                height="280px"
              />
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-800 px-4 py-3">
              <button
                type="button"
                onClick={() => setEditingItem(null)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleSaveFix()}
                className="rounded-lg bg-amber-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-amber-500"
              >
                Save Fix
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
