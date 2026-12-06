import { Eye, Play, ShieldCheck, X } from 'lucide-react';
import type { EnvType, ExecutionItemLog } from '@api-ops/shared';

interface DryRunPreviewModalProps {
  open: boolean;
  env: EnvType;
  workflowName: string;
  items: ExecutionItemLog[];
  loading: boolean;
  onClose: () => void;
  onProceedRealRun: () => void;
}

const METHOD_BADGE: Record<string, string> = {
  GET: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
  POST: 'bg-sky-500/20 text-sky-300 border-sky-500/40',
  PUT: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  PATCH: 'bg-purple-500/20 text-purple-300 border-purple-500/40',
  DELETE: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
  'DB SELECT': 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
  'DB INSERT': 'bg-sky-500/20 text-sky-300 border-sky-500/40',
  'DB UPDATE': 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  'DB DELETE': 'bg-rose-500/20 text-rose-300 border-rose-500/40',
  'DB RAW_SQL': 'bg-violet-500/20 text-violet-300 border-violet-500/40',
};

export function DryRunPreviewModal({
  open,
  env,
  workflowName,
  items,
  loading,
  onClose,
  onProceedRealRun,
}: DryRunPreviewModalProps) {
  if (!open) return null;

  const totalHttpCalls = items.reduce(
    (sum, it) => sum + (it.steps && it.steps.length > 0 ? it.steps.length : it.httpMethod ? 1 : 0),
    0
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--modal-backdrop)] p-4 backdrop-blur-sm">
      <div className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-cyan-500/40 bg-slate-900 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950/90 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-cyan-500/40 bg-cyan-500/15 text-cyan-300">
              <Eye className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-2 text-sm font-bold text-slate-50">
                <span>Dry-Run Request Preview</span>
                <span
                  className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                    env === 'PROD'
                      ? 'bg-rose-500/20 text-rose-300'
                      : env === 'UAT'
                        ? 'bg-amber-500/20 text-amber-300'
                        : 'bg-emerald-500/20 text-emerald-300'
                  }`}
                >
                  {env}
                </span>
              </div>
              <div className="text-[11px] text-slate-400">
                {workflowName} — Zero HTTP/DB mutations were executed. Inspect exact resolved URLs, parameterized SQL, headers, and payloads below.
              </div>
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

        {/* Summary Banner */}
        <div className="flex items-center justify-between border-b border-slate-800 bg-cyan-950/25 px-5 py-2 text-xs text-cyan-200">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-cyan-400" />
            <span>
              Simulated <strong>{items.length}</strong> row(s) → <strong>{totalHttpCalls}</strong> planned HTTP call(s)
            </span>
          </div>
          <span className="text-[11px] text-slate-400">Secrets are masked automatically</span>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 text-xs">
          {loading ? (
            <div className="py-12 text-center text-slate-400">Simulating workflow expressions & payloads...</div>
          ) : items.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-700 p-8 text-center text-slate-400">
              No HTTP requests would be fired by this workflow (check input rows or muted nodes).
            </div>
          ) : (
            items.slice(0, 100).map((item) => {
              const steps =
                item.steps && item.steps.length > 0
                  ? item.steps
                  : item.httpMethod
                    ? [
                        {
                          nodeId: item.loopNodeId,
                          nodeLabel: 'HTTP Request',
                          nodeType: 'http_request' as const,
                          ok: true,
                          httpMethod: item.httpMethod,
                          requestUrl: item.requestUrl,
                          maskedHeaders: item.maskedHeaders,
                          requestBody: item.requestBody,
                          httpStatus: 0,
                          responseBody: null,
                          errorMessage: null,
                          durationMs: 0,
                        },
                      ]
                    : [];

              return (
                <div
                  key={item.id}
                  className="overflow-hidden rounded-xl border border-slate-800 bg-slate-950/70"
                >
                  <div className="flex items-center justify-between border-b border-slate-800/80 bg-slate-900/90 px-3 py-1.5">
                    <span className="font-mono text-[11px] font-bold text-indigo-300">
                      Row #{item.itemIndex + 1}
                    </span>
                    <span className="text-[10px] text-slate-400">
                      {steps.length} HTTP step(s)
                    </span>
                  </div>
                  <div className="divide-y divide-slate-800/70">
                    {steps.map((st, sIdx) => (
                      <div key={`${item.id}_${sIdx}`} className="space-y-2 p-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                            Step {sIdx + 1}: {st.nodeLabel}
                          </span>
                          <span
                            className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                              METHOD_BADGE[st.httpMethod ?? 'POST'] ?? METHOD_BADGE.POST
                            }`}
                          >
                            {st.httpMethod}
                          </span>
                          <span className="break-all font-mono text-[11px] text-sky-200">
                            {st.requestUrl}
                          </span>
                        </div>
                        <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                          <div>
                            <div className="mb-1 text-[10px] font-semibold text-amber-300">
                              Masked Headers
                            </div>
                            <pre className="max-h-28 overflow-auto rounded-lg border border-slate-800 bg-slate-900/90 p-2 font-mono text-[10px] text-amber-200/90">
                              {JSON.stringify(st.maskedHeaders ?? {}, null, 2)}
                            </pre>
                          </div>
                          <div>
                            <div className="mb-1 text-[10px] font-semibold text-emerald-300">
                              Resolved Request Body
                            </div>
                            <pre className="max-h-36 overflow-auto rounded-lg border border-slate-800 bg-slate-900/90 p-2 font-mono text-[10px] text-emerald-200">
                              {st.requestBody !== null && st.requestBody !== undefined
                                ? JSON.stringify(st.requestBody, null, 2)
                                : '(none)'}
                            </pre>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })
          )}
          {items.length > 100 && (
            <div className="text-center text-[11px] text-slate-400">
              Showing first 100 of {items.length} simulated rows.
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-slate-800 bg-slate-950/80 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
          >
            Close
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => {
              onClose();
              onProceedRealRun();
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-1.5 text-xs font-bold text-white shadow-lg transition disabled:opacity-50 ${
              env === 'PROD'
                ? 'bg-rose-600 hover:bg-rose-500'
                : 'bg-indigo-600 hover:bg-indigo-500'
            }`}
          >
            <Play className="h-3.5 w-3.5" />
            Looks Good — Run Live ({env})
          </button>
        </div>
      </div>
    </div>
  );
}
