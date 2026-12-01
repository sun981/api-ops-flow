import { AlertTriangle, GitCompare, RefreshCw, Save, Trash2, X } from 'lucide-react';
import type { RemoteChange } from '../hooks/useWorkflowLiveSync';

interface RemoteChangeBannerProps {
  change: RemoteChange;
  onLoadLatest: () => void;
  onViewDiff: () => void;
  onOverwrite: () => void;
  onClose: () => void;
}

/**
 * Shown above the canvas when the active workflow changed on the server while this tab
 * has unsaved edits (or is busy), or when it was deleted elsewhere.
 */
export function RemoteChangeBanner({
  change,
  onLoadLatest,
  onViewDiff,
  onOverwrite,
  onClose,
}: RemoteChangeBannerProps) {
  if (change.kind === 'deleted') {
    return (
      <div className="flex items-center gap-2 border-b border-rose-500/50 bg-rose-950/90 px-3 py-2 text-xs text-rose-100">
        <Trash2 className="h-4 w-4 shrink-0 text-rose-400" />
        <span className="min-w-0 flex-1 font-semibold">This workflow was deleted.</span>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-rose-400/40 px-2 py-0.5 text-[11px] font-bold hover:bg-rose-900"
        >
          <X className="h-3 w-3" />
          Close
        </button>
      </div>
    );
  }

  const who = change.actorType === 'agent' ? 'AI Agent' : 'someone else';
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-amber-500/55 bg-amber-950/90 px-3 py-2 text-xs text-amber-100">
      <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
      <span className="min-w-0 flex-1 font-semibold">
        This workflow was changed by {who} while you have unsaved edits.
      </span>
      <button
        type="button"
        onClick={onLoadLatest}
        className="inline-flex shrink-0 items-center gap-1 rounded-md bg-amber-400 px-2 py-0.5 text-[11px] font-extrabold text-slate-950 hover:bg-amber-300"
      >
        <RefreshCw className="h-3 w-3" />
        Load latest
      </button>
      <button
        type="button"
        onClick={onViewDiff}
        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-amber-400/50 px-2 py-0.5 text-[11px] font-bold hover:bg-amber-900"
      >
        <GitCompare className="h-3 w-3" />
        View diff
      </button>
      <button
        type="button"
        onClick={onOverwrite}
        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-rose-400/50 px-2 py-0.5 text-[11px] font-bold text-rose-200 hover:bg-rose-950"
      >
        <Save className="h-3 w-3" />
        Overwrite
      </button>
    </div>
  );
}
