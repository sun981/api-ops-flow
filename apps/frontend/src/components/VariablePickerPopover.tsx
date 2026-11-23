import { useState } from 'react';
import { Braces, Search } from 'lucide-react';
import type { VariableSuggestion } from '@api-ops/shared';

interface VariablePickerPopoverProps {
  suggestions: VariableSuggestion[];
  onInsert: (expression: string) => void;
  buttonLabel?: string;
}

export function VariablePickerPopover({
  suggestions,
  onInsert,
  buttonLabel,
}: VariablePickerPopoverProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  const filtered = suggestions.filter(
    (s) =>
      s.path.toLowerCase().includes(query.toLowerCase()) ||
      s.samplePreview.toLowerCase().includes(query.toLowerCase())
  );

  return (
    <div className="relative inline-block">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        title="Insert variable from upstream nodes"
        className="inline-flex items-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-500/15 px-2 py-1 text-[11px] font-medium text-indigo-300 transition hover:bg-indigo-500/25"
      >
        <Braces className="h-3 w-3" />
        {buttonLabel ?? 'Vars'}
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute right-0 top-8 z-50 w-80 rounded-xl border border-slate-700 bg-slate-900 p-2 shadow-2xl">
            <div className="mb-2 flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5">
              <Search className="h-3.5 w-3.5 text-slate-400" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search {{node.field}}..."
                className="w-full bg-transparent text-xs text-slate-100 outline-none placeholder:text-slate-500"
                autoFocus
              />
            </div>
            <div className="max-h-60 space-y-1 overflow-y-auto">
              {filtered.length === 0 ? (
                <div className="px-2 py-4 text-center text-xs text-slate-500">
                  No upstream variables found yet. Run upstream node or map fields first.
                </div>
              ) : (
                filtered.map((s) => (
                  <button
                    key={s.path}
                    type="button"
                    onClick={() => {
                      onInsert(s.expression);
                      setOpen(false);
                    }}
                    className="flex w-full flex-col rounded-lg px-2 py-1.5 text-left transition hover:bg-slate-800"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono text-[11px] font-medium text-indigo-300">
                        {s.expression}
                      </span>
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[9px] text-slate-400">
                        {s.valueType}
                      </span>
                    </div>
                    <span className="truncate text-[10px] text-slate-400">{s.samplePreview}</span>
                  </button>
                ))
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
