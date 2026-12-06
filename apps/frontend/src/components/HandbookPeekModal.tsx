import { useEffect, useState } from 'react';
import { BookMarked, ExternalLink, Loader2, Lock, X } from 'lucide-react';
import type { HandbookPage, HandbookPageSummary } from '@api-ops/shared';
import { api } from '../api/client';
import { MarkdownViewer } from './MarkdownViewer';

const SDK_GROUP = 'Code SDK';

const tabLabel = (p: HandbookPageSummary) =>
  p.id === 'sdk/overview' ? 'Overview' : p.id.replace(/^sdk\//, 'sdk.');

/**
 * Quick SDK reference shown on top of the Code editor: one tab per `Code SDK` Handbook page
 * (overview + each namespace), body rendered read-only, with a jump into the Wiki tab.
 */
export function HandbookPeekModal({
  initialId,
  onClose,
  onOpenInWiki,
}: {
  initialId: string;
  onClose: () => void;
  onOpenInWiki?: (id: string) => void;
}) {
  const [tabs, setTabs] = useState<HandbookPageSummary[]>([]);
  const [activeId, setActiveId] = useState(initialId);
  const [page, setPage] = useState<HandbookPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .listHandbookPages()
      .then((items) => {
        if (alive) setTabs(items.filter((p) => p.group === SDK_GROUP));
      })
      .catch(() => {
        if (alive) setTabs([]);
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api
      .getHandbookPage(activeId)
      .then((p) => {
        if (!alive) return;
        setPage(p);
        setError(null);
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : 'Failed to load Handbook page');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [activeId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-[var(--modal-backdrop)] p-4 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <BookMarked className="h-4 w-4 shrink-0 text-teal-400" />
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold text-slate-100">{page?.title ?? 'Code SDK'}</div>
              <div className="flex items-center gap-1 text-[11px] text-slate-400">
                <Lock className="h-2.5 w-2.5" /> Built-in · read-only
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {onOpenInWiki && (
              <button
                type="button"
                onClick={() => onOpenInWiki(activeId)}
                className="flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-200 hover:border-teal-500"
              >
                <ExternalLink className="h-3 w-3" /> Open in Wiki
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-50"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {tabs.length > 0 && (
          <div className="flex flex-wrap gap-1 border-b border-slate-800 px-4 py-2" role="tablist">
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={t.id === activeId}
                onClick={() => setActiveId(t.id)}
                className={`rounded-md px-2.5 py-1 font-mono text-[11px] transition ${
                  t.id === activeId
                    ? 'bg-teal-500/15 text-teal-200 border border-teal-500/40'
                    : 'border border-transparent text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                }`}
              >
                {tabLabel(t)}
              </button>
            ))}
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-5">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading Handbook...
            </div>
          ) : error || !page ? (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
              {error ?? 'Handbook page not found'}
            </div>
          ) : (
            <MarkdownViewer content={page.markdown} />
          )}
        </div>
      </div>
    </div>
  );
}
