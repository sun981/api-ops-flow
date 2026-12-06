import { useMemo, useState } from 'react';
import { BookMarked, ChevronDown, ChevronRight, Lock } from 'lucide-react';
import type { HandbookPageSummary } from '@api-ops/shared';

const COLLAPSED_KEY = 'apiops.wiki.builtinCollapsed';

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Read-only "Built-in" group pinned above the user's bookshelves in the Wiki sidebar.
 * Lists Handbook pages (generated SDK reference + Code node guides) grouped by Handbook group.
 */
export function HandbookSidebarGroup({
  pages,
  selectedId,
  searchQuery,
  onSelect,
}: {
  pages: HandbookPageSummary[];
  selectedId: string | null;
  searchQuery: string;
  onSelect: (id: string) => void;
}) {
  const [collapsed, setCollapsed] = useState<boolean>(readCollapsed);

  const toggle = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(COLLAPSED_KEY, next ? '1' : '0');
      } catch {
        // storage unavailable (private mode) — keep in-memory state only
      }
      return next;
    });
  };

  const groups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const map = new Map<string, HandbookPageSummary[]>();
    for (const p of pages) {
      if (q && !`${p.title} ${p.id} ${p.tags.join(' ')}`.toLowerCase().includes(q)) continue;
      if (!map.has(p.group)) map.set(p.group, []);
      map.get(p.group)!.push(p);
    }
    return Array.from(map.entries());
  }, [pages, searchQuery]);

  const visibleCount = groups.reduce((n, [, items]) => n + items.length, 0);
  if (pages.length === 0) return null;
  // Searching hides the whole group when nothing matches, but always shows it expanded when something does.
  if (searchQuery.trim() && visibleCount === 0) return null;
  const isOpen = !collapsed || Boolean(searchQuery.trim());

  return (
    <div className="mb-1 rounded-xl border border-slate-800 bg-slate-900/40">
      <button
        type="button"
        onClick={toggle}
        className="flex w-full items-center justify-between px-3 py-2 text-left"
        aria-expanded={isOpen}
      >
        <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
          {isOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
          <BookMarked className="h-3 w-3 text-teal-400" />
          Built-in
        </span>
        <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] text-slate-400">{visibleCount}</span>
      </button>

      {isOpen && (
        <div className="space-y-2 px-1.5 pb-2">
          {groups.map(([group, items]) => (
            <div key={group} className="space-y-0.5">
              <div className="px-2 text-[9.5px] font-semibold uppercase tracking-wider text-slate-500">{group}</div>
              {items.map((p) => {
                const isSelected = selectedId === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => onSelect(p.id)}
                    title={`${p.title} (read-only)`}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs transition ${
                      isSelected
                        ? 'border-teal-500/40 bg-teal-500/10 text-teal-100'
                        : 'border-transparent text-slate-300 hover:bg-slate-800/60'
                    }`}
                  >
                    <span className="truncate">{p.title}</span>
                    <Lock className="h-3 w-3 shrink-0 text-slate-500" aria-label="Read-only" />
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
