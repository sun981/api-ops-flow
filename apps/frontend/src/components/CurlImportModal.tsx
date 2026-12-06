import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardPaste,
  ShieldCheck,
  Terminal,
  X,
} from 'lucide-react';
import { parseDevToolsSnippet, type ParsedDevToolsSnippet } from '@api-ops/shared';

interface CurlImportModalProps {
  onClose: () => void;
  onApply: (parsed: ParsedDevToolsSnippet) => void;
}

const METHOD_BADGE: Record<string, string> = {
  GET: 'bg-sky-500/20 text-sky-300 border-sky-500/40',
  POST: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
  PUT: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  PATCH: 'bg-violet-500/20 text-violet-300 border-violet-500/40',
  DELETE: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
};

export function CurlImportModal({ onClose, onApply }: CurlImportModalProps) {
  const [rawSnippet, setRawSnippet] = useState('');

  const parsed = useMemo(() => {
    if (!rawSnippet.trim()) return null;
    return parseDevToolsSnippet(rawSnippet);
  }, [rawSnippet]);

  const canApply = Boolean(parsed && parsed.detectedFormat !== 'unknown' && parsed.path);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--modal-backdrop)] p-4 backdrop-blur-sm">
      <div className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-500/15 text-amber-300 border border-amber-500/30">
              <Terminal className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                Paste from Chrome DevTools (cURL / fetch)
              </h3>
              <p className="text-[11px] text-slate-400">
                คลิกขวาที่ Request ใน Network Tab → Copy as cURL (bash/cmd) หรือ Copy as fetch แล้ววางที่นี่
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <label className="text-xs font-medium text-slate-300">
                Raw cURL / fetch Snippet
              </label>
              <button
                type="button"
                onClick={async () => {
                  try {
                    const txt = await navigator.clipboard.readText();
                    if (txt) setRawSnippet(txt);
                  } catch {
                    // clipboard denied
                  }
                }}
                className="flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-300 hover:border-indigo-500 hover:text-slate-50"
              >
                <ClipboardPaste className="h-3 w-3" /> Paste Clipboard
              </button>
            </div>
            <textarea
              value={rawSnippet}
              onChange={(e) => setRawSnippet(e.target.value)}
              rows={7}
              placeholder={`curl 'https://app.kissflow.com/process/2/Ac123/admin/PO/item?page=1' \\\n  -X POST \\\n  -H 'authorization: Bearer eyJhbG...' \\\n  -H 'content-type: application/json' \\\n  --data-raw '{"Status":"Approved","Amount":15000}'`}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 p-3 font-mono text-xs text-slate-200 placeholder:text-slate-600 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          {parsed && (
            <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/70 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className={`rounded border px-2 py-0.5 font-mono text-[11px] font-bold ${
                      METHOD_BADGE[parsed.method] ?? 'bg-slate-700 text-slate-200 border-slate-600'
                    }`}
                  >
                    {parsed.method}
                  </span>
                  <code className="text-xs text-slate-100 break-all">{parsed.path}</code>
                </div>
                <span className="rounded-full bg-slate-800 px-2.5 py-0.5 text-[10px] font-medium text-slate-300">
                  Format: {parsed.detectedFormat}
                </span>
              </div>

              {parsed.baseUrl && (
                <div className="text-[11px] text-slate-400">
                  Base URL detected: <code className="text-sky-300">{parsed.baseUrl}</code>
                </div>
              )}

              {parsed.redactedHeaders.length > 0 && (
                <div className="flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                  <div>
                    <div className="font-medium">Secret Auto-Masking ทำงานเรียบร้อย</div>
                    <div className="text-[11px] text-emerald-300/80">
                      ตัดค่าความลับออกจาก Header: {parsed.redactedHeaders.join(', ')} (คงชื่อ Header ไว้ให้รู้ว่าต้องส่ง)
                    </div>
                  </div>
                </div>
              )}

              {parsed.warnings.length > 0 && (
                <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                  <ul className="list-disc pl-4 space-y-0.5 text-[11px]">
                    {parsed.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-2.5">
                  <div className="mb-1 text-[11px] font-semibold text-slate-300">
                    Headers ({parsed.headers.length})
                    {parsed.ignoredNoiseHeaders.length > 0 && (
                      <span className="ml-1.5 font-normal text-slate-500">
                        · ตัด browser noise {parsed.ignoredNoiseHeaders.length} ตัว
                      </span>
                    )}
                  </div>
                  {parsed.headers.length === 0 ? (
                    <div className="text-[11px] text-slate-500">No API headers</div>
                  ) : (
                    <div className="max-h-32 space-y-1 overflow-y-auto font-mono text-[11px]">
                      {parsed.headers.map((h, i) => (
                        <div key={i} className="truncate text-slate-300">
                          <span className="text-indigo-300">{h.key}:</span>{' '}
                          <span className={h.sampleValue.includes('REDACTED') ? 'text-emerald-400' : 'text-slate-400'}>
                            {h.sampleValue || '(empty)'}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-2.5">
                  <div className="mb-1 text-[11px] font-semibold text-slate-300">
                    Query Params ({parsed.queryParams.length})
                  </div>
                  {parsed.queryParams.length === 0 ? (
                    <div className="text-[11px] text-slate-500">No query params</div>
                  ) : (
                    <div className="max-h-32 space-y-1 overflow-y-auto font-mono text-[11px]">
                      {parsed.queryParams.map((q, i) => (
                        <div key={i} className="truncate text-slate-300">
                          <span className="text-sky-300">{q.key}</span> ={' '}
                          <span className="text-slate-400">{q.sampleValue}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {parsed.requestSampleJson && (
                <div>
                  <div className="mb-1 text-[11px] font-semibold text-slate-300">
                    Request Sample Payload
                  </div>
                  <pre className="max-h-40 overflow-auto rounded-lg border border-slate-800 bg-slate-900 p-2.5 font-mono text-[11px] text-emerald-200">
                    {parsed.requestSampleJson}
                  </pre>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-800 bg-slate-900/90 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-700 px-3.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!canApply}
            onClick={() => {
              if (parsed && canApply) {
                onApply(parsed);
                onClose();
              }
            }}
            className="flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            Apply to Wiki Endpoint
          </button>
        </div>
      </div>
    </div>
  );
}
