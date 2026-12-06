import { useState } from 'react';
import { AlertTriangle, ShieldAlert, X } from 'lucide-react';

interface ProdConfirmModalProps {
  open: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  workflowName: string;
  modeLabel: string;
  estimatedRows: number;
  mutatingActions: Array<{ nodeId: string; label: string; method: string; path: string }>;
}

export function ProdConfirmModal({
  open,
  onCancel,
  onConfirm,
  workflowName,
  modeLabel,
  estimatedRows,
  mutatingActions,
}: ProdConfirmModalProps) {
  const [checked, setChecked] = useState(false);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--modal-backdrop)] p-4 backdrop-blur-sm">
      <div className="w-full max-w-lg overflow-hidden rounded-2xl border-2 border-rose-500/70 bg-slate-900 shadow-2xl shadow-rose-950/50">
        <div className="flex items-center justify-between border-b border-rose-500/30 bg-rose-950/70 px-5 py-3.5">
          <div className="flex items-center gap-2.5 text-rose-200">
            <ShieldAlert className="h-5 w-5 text-rose-400" />
            <span className="text-sm font-bold uppercase tracking-wide">
              Production Execution Safety Guard
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              setChecked(false);
              onCancel();
            }}
            className="rounded p-1 text-rose-300 hover:bg-rose-900/50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5 text-xs text-slate-200">
          <div className="flex items-start gap-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-rose-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <div>
              คุณกำลังจะยิง API จริงไปยัง Environment <strong className="text-rose-300">PROD</strong>{' '}
              สำหรับ Workflow <strong>"{workflowName}"</strong> ({modeLabel})
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="font-semibold text-slate-300">
              Mutating Endpoints ({mutatingActions.length}) · Estimated ~{estimatedRows} item(s):
            </div>
            <div className="max-h-36 space-y-1 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950 p-2">
              {mutatingActions.map((a) => (
                <div key={a.nodeId} className="flex items-center gap-2 font-mono text-[11px]">
                  <span className="rounded bg-rose-500/20 px-1.5 py-0.5 font-bold text-rose-300">
                    {a.method}
                  </span>
                  <span className="truncate text-slate-200">{a.path}</span>
                  <span className="ml-auto text-slate-500">{a.label}</span>
                </div>
              ))}
            </div>
          </div>

          <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-700 bg-slate-950/70 p-3">
            <input
              type="checkbox"
              checked={checked}
              onChange={(e) => setChecked(e.target.checked)}
              className="h-4 w-4 accent-rose-600"
            />
            <span className="text-xs text-slate-200">
              ยืนยันว่าตรวจสอบ Payload และ Environment <strong>PROD</strong> เรียบร้อยแล้ว
            </span>
          </label>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-800 bg-slate-950/70 px-5 py-3">
          <button
            type="button"
            onClick={() => {
              setChecked(false);
              onCancel();
            }}
            className="rounded-lg border border-slate-700 px-3.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!checked}
            onClick={() => {
              setChecked(false);
              onConfirm();
            }}
            className="rounded-lg bg-rose-600 px-4 py-1.5 text-xs font-bold text-white transition hover:bg-rose-500 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Confirm & Fire on PROD
          </button>
        </div>
      </div>
    </div>
  );
}
