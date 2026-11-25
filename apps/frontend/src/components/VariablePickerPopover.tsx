import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDownToLine,
  Braces,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Play,
  Search,
} from 'lucide-react';
import type {
  UpstreamChainNode,
  VariableNodeGroup,
  VariableSuggestion,
} from '@api-ops/shared';
import { NODE_META } from './WorkflowNodeCard';

interface VariablePickerPopoverProps {
  groups: VariableNodeGroup[];
  chainPath?: UpstreamChainNode[];
  onInsert: (expression: string) => void;
  onRunUpstreamNode?: (nodeId: string) => void;
  buttonLabel?: string;
  disabled?: boolean;
}

const BADGE_STYLE: Record<VariableNodeGroup['kind'], string> = {
  input: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40',
  loop: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  parent_loop: 'bg-fuchsia-500/20 text-fuchsia-300 border-fuchsia-500/40',
  upstream_node: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/35',
  other_node: 'bg-slate-800 text-slate-400 border-slate-700',
};

const TYPE_SHORT: Record<string, string> = {
  string: 'str',
  number: 'num',
  boolean: 'bool',
  object: 'obj',
  array: 'arr',
  null: 'null',
  any: 'any',
};

export function VariablePickerPopover({
  groups,
  chainPath = [],
  onInsert,
  onRunUpstreamNode,
  buttonLabel,
  disabled = false,
}: VariablePickerPopoverProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [copiedExpr, setCopiedExpr] = useState<string | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number; maxHeight: number }>({
    top: 0,
    left: 0,
    maxHeight: 420,
  });

  const updatePosition = () => {
    const btn = btnRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const popoverWidth = 390;
    const margin = 12;
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;

    let left = rect.right - popoverWidth;
    if (left < margin) left = margin;
    if (left + popoverWidth > viewportW - margin) {
      left = Math.max(margin, viewportW - popoverWidth - margin);
    }

    const spaceBelow = viewportH - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    const openUpwards = spaceBelow < 280 && spaceAbove > spaceBelow;

    if (openUpwards) {
      const maxH = Math.min(440, Math.max(200, spaceAbove - 6));
      setPos({
        top: Math.max(margin, rect.top - maxH - 6),
        left,
        maxHeight: maxH,
      });
    } else {
      const maxH = Math.min(440, Math.max(200, spaceBelow - 6));
      setPos({
        top: rect.bottom + 6,
        left,
        maxHeight: maxH,
      });
    }
  };

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onResize = () => updatePosition();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onResize, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onResize, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return groups;
    return groups
      .map((g) => {
        const groupMatches =
          g.title.toLowerCase().includes(q) ||
          (g.subtitle ?? '').toLowerCase().includes(q) ||
          (g.nodeId ?? '').toLowerCase().includes(q);
        const matchingSugs = groupMatches
          ? g.suggestions
          : g.suggestions.filter(
              (s) =>
                s.path.toLowerCase().includes(q) ||
                (s.fieldPath ?? '').toLowerCase().includes(q) ||
                s.samplePreview.toLowerCase().includes(q)
            );
        return { ...g, suggestions: matchingSugs };
      })
      .filter((g) => g.suggestions.length > 0);
  }, [groups, query]);

  const handleCopy = (e: React.MouseEvent, expr: string) => {
    e.stopPropagation();
    void navigator.clipboard?.writeText(expr);
    setCopiedExpr(expr);
    setTimeout(() => setCopiedExpr((cur) => (cur === expr ? null : cur)), 1400);
  };

  const renderGroupIcon = (group: VariableNodeGroup) => {
    if (group.nodeType === 'input_scope') {
      return (
        <div className="flex h-5 w-5 shrink-0 items-center justify-center rounded border border-cyan-500/40 bg-cyan-500/15 text-cyan-300">
          <ArrowDownToLine className="h-3 w-3" />
        </div>
      );
    }
    const meta = NODE_META[group.nodeType];
    const Icon = meta.icon;
    return (
      <div
        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded border ${meta.badgeBg}`}
      >
        <Icon className="h-3 w-3" />
      </div>
    );
  };

  const renderSuggestionRow = (s: VariableSuggestion) => {
    const isCopied = copiedExpr === s.expression;
    return (
      <div
        key={s.path}
        onClick={() => {
          onInsert(s.expression);
          setOpen(false);
        }}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onInsert(s.expression);
            setOpen(false);
          }
        }}
        title={`${s.expression} — ${s.samplePreview}`}
        className="group flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition hover:bg-indigo-500/15"
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate font-mono text-[11px] font-medium text-indigo-200 group-hover:text-white">
              {s.fieldPath || s.path}
            </span>
            <span className="shrink-0 rounded bg-slate-800 px-1 py-0.2 font-mono text-[9px] text-slate-400">
              {TYPE_SHORT[s.valueType] ?? s.valueType}
            </span>
          </div>
          <div className="flex items-center gap-1.5 truncate text-[10px]">
            <span className="truncate text-emerald-300/90">{s.samplePreview}</span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <span className="hidden max-w-[125px] truncate rounded bg-slate-950/90 px-1.5 py-0.5 font-mono text-[9px] text-slate-400 group-hover:inline-block">
            {s.expression}
          </span>
          <button
            type="button"
            onClick={(e) => handleCopy(e, s.expression)}
            title="Copy expression"
            className="rounded p-1 text-slate-500 opacity-0 transition hover:bg-slate-800 hover:text-slate-200 group-hover:opacity-100"
          >
            {isCopied ? (
              <Check className="h-3 w-3 text-emerald-400" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="relative inline-block shrink-0">
      <button
        ref={btnRef}
        type="button"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        title="Insert variable from any upstream node (A → B → C)"
        className="inline-flex items-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-500/15 px-2 py-1 text-[11px] font-medium text-indigo-300 transition hover:bg-indigo-500/25 disabled:cursor-not-allowed disabled:opacity-45"
      >
        <Braces className="h-3 w-3" />
        {buttonLabel ?? 'Vars'}
      </button>

      {open &&
        createPortal(
          <>
            <div className="fixed inset-0 z-[90]" onClick={() => setOpen(false)} />
            <div
              style={{
                top: pos.top,
                left: pos.left,
                maxHeight: pos.maxHeight,
              }}
              className="fixed z-[95] flex w-[390px] flex-col overflow-hidden rounded-xl border border-slate-700 bg-slate-900 shadow-2xl shadow-black/70"
            >
              {/* Search Header */}
              <div className="shrink-0 space-y-1.5 border-b border-slate-800 bg-slate-950/90 p-2.5">
                <div className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 focus-within:border-indigo-500">
                  <Search className="h-3.5 w-3.5 text-slate-400" />
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search node name, field, or value..."
                    className="w-full bg-transparent text-xs text-slate-100 outline-none placeholder:text-slate-500"
                    autoFocus
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => setQuery('')}
                      className="text-[10px] text-slate-500 hover:text-slate-300"
                    >
                      Clear
                    </button>
                  )}
                </div>

                {/* Chain Breadcrumb (A -> B -> Current) */}
                {chainPath.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1 px-0.5 text-[10px] text-slate-400">
                    <span className="font-semibold text-slate-500">Chain:</span>
                    {chainPath.slice(-4).map((step, idx) => (
                      <span key={step.id} className="inline-flex items-center gap-1">
                        {idx > 0 && <span className="text-slate-600">→</span>}
                        <span
                          className={`max-w-[90px] truncate rounded px-1 py-0.2 ${
                            step.hasLiveData
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : 'bg-slate-800 text-slate-300'
                          }`}
                          title={`${step.label} (${step.id})`}
                        >
                          {step.label}
                        </span>
                      </span>
                    ))}
                    <span className="text-slate-600">→</span>
                    <span className="rounded bg-indigo-500/20 px-1 py-0.2 font-semibold text-indigo-300">
                      This Node
                    </span>
                  </div>
                )}
              </div>

              {/* Grouped Variable List */}
              <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2">
                {filteredGroups.length === 0 ? (
                  <div className="px-3 py-6 text-center text-xs text-slate-400">
                    {groups.length === 0 ? (
                      <>
                        <div className="mb-1 font-semibold text-slate-300">
                          ยังไม่มีโหนดต้นน้ำเชื่อมต่อเข้ามา
                        </div>
                        <div className="text-[11px] text-slate-500">
                          ลากเส้นจากโหนดก่อนหน้า (เช่น A → B → C) เข้ามาที่โหนดนี้ เพื่อเลือกตัวแปรจากโหนดต้นน้ำทุกตัว
                        </div>
                      </>
                    ) : (
                      <span>ไม่พบตัวแปรที่ตรงกับ "{query}"</span>
                    )}
                  </div>
                ) : (
                  filteredGroups.map((group) => {
                    const isCollapsed = !query.trim() && Boolean(collapsed[group.id]);
                    return (
                      <div
                        key={group.id}
                        className="overflow-hidden rounded-xl border border-slate-800 bg-slate-950/60"
                      >
                        {/* Group Header */}
                        <div
                          onClick={() =>
                            setCollapsed((prev) => ({ ...prev, [group.id]: !prev[group.id] }))
                          }
                          className="flex cursor-pointer items-center justify-between gap-2 bg-slate-900/90 px-2.5 py-2 hover:bg-slate-800/80"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            {isCollapsed ? (
                              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                            )}
                            {renderGroupIcon(group)}
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-[11px] font-semibold text-slate-100">
                                  {group.title}
                                </span>
                                {group.hasLiveData ? (
                                  <span
                                    title="Live data from execution"
                                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400"
                                  />
                                ) : (
                                  <span
                                    title="Inferred schema — run node to fetch live values"
                                    className="rounded bg-slate-800 px-1 text-[9px] text-slate-400"
                                  >
                                    schema
                                  </span>
                                )}
                              </div>
                              {group.subtitle && (
                                <div className="truncate font-mono text-[9.5px] text-slate-500">
                                  {group.subtitle}
                                </div>
                              )}
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1">
                            {!group.hasLiveData &&
                              group.nodeId &&
                              group.kind === 'upstream_node' &&
                              onRunUpstreamNode && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onRunUpstreamNode(group.nodeId!);
                                    setOpen(false);
                                  }}
                                  title={`Run up to "${group.title}" to load real output fields`}
                                  className="inline-flex items-center gap-0.5 rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-300 hover:bg-emerald-500/25"
                                >
                                  <Play className="h-2.5 w-2.5" /> Run
                                </button>
                              )}
                            {group.badge && (
                              <span
                                className={`rounded border px-1.5 py-0.2 text-[9px] font-bold uppercase ${BADGE_STYLE[group.kind]}`}
                              >
                                {group.badge}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Group Fields */}
                        {!isCollapsed && (
                          <div className="divide-y divide-slate-800/40 p-1">
                            {group.suggestions.map(renderSuggestionRow)}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </>,
          document.body
        )}
    </div>
  );
}
