import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDownToLine,
  Braces,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  GripVertical,
  Play,
  Search,
  Sparkles,
  Star,
} from 'lucide-react';
import type {
  UpstreamChainNode,
  VariableNodeGroup,
  VariableSuggestion,
} from '@api-ops/shared';
import { NODE_META } from './WorkflowNodeCard';

export const DRAG_EXPR_MIME = 'application/x-apiops-expr';

/** Max field rows rendered per section before "show more" (wide objects can yield 10k+ paths). */
const SECTION_RENDER_CAP = 200;

interface VariablePickerPopoverProps {
  groups: VariableNodeGroup[];
  chainPath?: UpstreamChainNode[];
  onInsert: (expression: string) => void;
  onRunUpstreamNode?: (nodeId: string) => void;
  onHoverNode?: (nodeId: string | null) => void;
  buttonLabel?: string;
  disabled?: boolean;
  /** Optional controlled open state (e.g. opened by typing `{{` or clicking a Pill) */
  openExternal?: boolean;
  onOpenChangeExternal?: (open: boolean) => void;
  initialGroupId?: string | null;
  anchorEl?: HTMLElement | null;
  hideTriggerButton?: boolean;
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

const QUICK_LEAF_RE =
  /(^|\.)(id|email|status|ok|token|code|name|fullname|firstname|lastname|role|roles|phone|departmentcode|branch|passed|result)$/i;

interface CategorizedSection {
  id: string;
  title: string;
  isQuick?: boolean;
  defaultCollapsed?: boolean;
  items: VariableSuggestion[];
}

function getLeafName(fieldPath?: string): string {
  if (!fieldPath) return '';
  if (fieldPath.startsWith('(')) return fieldPath;
  const parts = fieldPath.split('.');
  return parts[parts.length - 1] || fieldPath;
}

function categorizeGroupSuggestions(group: VariableNodeGroup): CategorizedSection[] {
  const all = group.suggestions;
  if (all.length === 0) return [];

  // 1. Quick Picks: top high-signal primitive leaf fields (max 4)
  const quick: VariableSuggestion[] = [];
  const seenQuick = new Set<string>();
  for (const s of all) {
    if (quick.length >= 4) break;
    if (s.valueType === 'object' && s.fieldPath !== 'body' && s.fieldPath !== 'item') continue;
    const fp = s.fieldPath ?? s.path;
    if (QUICK_LEAF_RE.test(fp) && !seenQuick.has(s.path)) {
      quick.push(s);
      seenQuick.add(s.path);
    }
  }
  if (quick.length === 0) {
    for (const s of all) {
      if (quick.length >= 3) break;
      if (s.valueType !== 'object' && s.valueType !== 'array') {
        quick.push(s);
        seenQuick.add(s.path);
      }
    }
  }

  const sections: CategorizedSection[] = [];
  if (quick.length > 0 && all.length > 4) {
    sections.push({
      id: 'quick',
      title: 'Quick Picks',
      isQuick: true,
      items: quick,
    });
  }

  // 2. Smart grouping by node type
  if (group.nodeType === 'http_request') {
    const bodyItems = all.filter((s) => (s.fieldPath ?? '').startsWith('body'));
    const metaItems = all.filter((s) => !(s.fieldPath ?? '').startsWith('body'));
    if (bodyItems.length > 0) {
      sections.push({ id: 'body', title: 'Response Body', items: bodyItems });
    }
    if (metaItems.length > 0) {
      sections.push({
        id: 'meta',
        title: 'HTTP Status & Headers',
        defaultCollapsed: bodyItems.length > 3,
        items: metaItems,
      });
    }
    return sections;
  }

  if (group.kind === 'loop' || group.kind === 'parent_loop') {
    const itemFields = all.filter((s) => (s.fieldPath ?? '').startsWith('item'));
    const origFields = all.filter((s) => (s.fieldPath ?? '').startsWith('originalRow'));
    const metaFields = all.filter(
      (s) =>
        !(s.fieldPath ?? '').startsWith('item') && !(s.fieldPath ?? '').startsWith('originalRow')
    );
    if (itemFields.length > 0) {
      sections.push({ id: 'loop_item', title: 'Loop Item (Current Row)', items: itemFields });
    }
    if (origFields.length > 0) {
      sections.push({ id: 'orig_row', title: 'Original Spreadsheet Row', items: origFields });
    }
    if (metaFields.length > 0) {
      sections.push({
        id: 'loop_meta',
        title: 'Loop Counters (index / total)',
        defaultCollapsed: true,
        items: metaFields,
      });
    }
    return sections;
  }

  sections.push({ id: 'all', title: 'All Fields', items: all });
  return sections;
}

export function VariablePickerPopover({
  groups,
  chainPath = [],
  onInsert,
  onRunUpstreamNode,
  onHoverNode,
  buttonLabel,
  disabled = false,
  openExternal,
  onOpenChangeExternal,
  initialGroupId,
  anchorEl,
  hideTriggerButton = false,
}: VariablePickerPopoverProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const isControlled = openExternal !== undefined;
  const open = isControlled ? openExternal : internalOpen;

  const setOpen = (next: boolean) => {
    if (!next) onHoverNode?.(null);
    if (isControlled) onOpenChangeExternal?.(next);
    else setInternalOpen(next);
  };

  const [query, setQuery] = useState('');
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({});
  const [sectionRenderLimits, setSectionRenderLimits] = useState<Record<string, number>>({});
  const [hoveredSuggestion, setHoveredSuggestion] = useState<VariableSuggestion | null>(null);
  const [copiedExpr, setCopiedExpr] = useState<string | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number; width: number; maxHeight: number }>({
    top: 0,
    left: 0,
    width: 580,
    maxHeight: 440,
  });

  // Sync active group whenever opened or groups change
  useEffect(() => {
    if (!open) {
      setQuery('');
      setHoveredSuggestion(null);
      return;
    }
    if (initialGroupId && groups.some((g) => g.id === initialGroupId || g.nodeId === initialGroupId)) {
      const matched = groups.find((g) => g.id === initialGroupId || g.nodeId === initialGroupId);
      setSelectedGroupId(matched?.id ?? groups[0]?.id ?? null);
    } else if (!selectedGroupId || !groups.some((g) => g.id === selectedGroupId)) {
      setSelectedGroupId(groups[0]?.id ?? null);
    }
  }, [groups, initialGroupId, open, selectedGroupId]);

  const updatePosition = () => {
    const anchor = anchorEl ?? btnRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const margin = 12;
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const width = Math.min(580, viewportW - margin * 2);

    let left = rect.right - width;
    if (left < margin) left = margin;
    if (left + width > viewportW - margin) {
      left = Math.max(margin, viewportW - width - margin);
    }

    const spaceBelow = viewportH - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    const openUpwards = spaceBelow < 310 && spaceAbove > spaceBelow;

    if (openUpwards) {
      const maxH = Math.min(440, Math.max(240, spaceAbove - 6));
      setPos({
        top: Math.max(margin, rect.top - maxH - 6),
        left,
        width,
        maxHeight: maxH,
      });
    } else {
      const maxH = Math.min(440, Math.max(240, spaceBelow - 6));
      setPos({
        top: rect.bottom + 6,
        left,
        width,
        maxHeight: maxH,
      });
    }
  };

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, anchorEl]);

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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const activeGroup = useMemo(
    () => groups.find((g) => g.id === selectedGroupId) ?? groups[0] ?? null,
    [groups, selectedGroupId]
  );

  const activeSections = useMemo(
    () => (activeGroup ? categorizeGroupSuggestions(activeGroup) : []),
    [activeGroup]
  );

  // Global cross-node search results when query is non-empty
  const searchResults = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const hits: Array<{ group: VariableNodeGroup; suggestion: VariableSuggestion }> = [];
    for (const g of groups) {
      const groupHit =
        g.title.toLowerCase().includes(q) ||
        (g.nodeNumber !== undefined && `#${g.nodeNumber}`.includes(q)) ||
        (g.nodeId ?? '').toLowerCase().includes(q);
      for (const s of g.suggestions) {
        if (
          groupHit ||
          s.path.toLowerCase().includes(q) ||
          (s.fieldPath ?? '').toLowerCase().includes(q) ||
          s.samplePreview.toLowerCase().includes(q)
        ) {
          hits.push({ group: g, suggestion: s });
        }
      }
    }
    return hits.slice(0, 60);
  }, [groups, query]);

  const handleCopy = (e: React.MouseEvent, expr: string) => {
    e.stopPropagation();
    void navigator.clipboard?.writeText(expr);
    setCopiedExpr(expr);
    setTimeout(() => setCopiedExpr((cur) => (cur === expr ? null : cur)), 1400);
  };

  const renderGroupIcon = (group: VariableNodeGroup, size: 'sm' | 'md' = 'sm') => {
    const cls = size === 'sm' ? 'h-5 w-5' : 'h-6 w-6';
    const iconCls = size === 'sm' ? 'h-3 w-3' : 'h-3.5 w-3.5';
    if (group.nodeType === 'input_scope') {
      return (
        <div
          className={`flex ${cls} shrink-0 items-center justify-center rounded border border-cyan-500/40 bg-cyan-500/15 text-cyan-300`}
        >
          <ArrowDownToLine className={iconCls} />
        </div>
      );
    }
    const meta = NODE_META[group.nodeType];
    const Icon = meta.icon;
    return (
      <div
        className={`flex ${cls} shrink-0 items-center justify-center rounded border ${meta.badgeBg}`}
      >
        <Icon className={iconCls} />
      </div>
    );
  };

  const renderFieldRow = (
    s: VariableSuggestion,
    group: VariableNodeGroup,
    opts?: { showNodeTag?: boolean; emphasizeLeaf?: boolean }
  ) => {
    const isCopied = copiedExpr === s.expression;
    const leaf = getLeafName(s.fieldPath);
    const fullField = s.fieldPath || s.path;
    const showSubPath = opts?.emphasizeLeaf && leaf !== fullField;

    return (
      <div
        key={`${group.id}_${s.path}_${opts?.emphasizeLeaf ? 'q' : 'a'}`}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData(DRAG_EXPR_MIME, s.expression);
          e.dataTransfer.setData('text/plain', s.expression);
          e.dataTransfer.effectAllowed = 'copy';
        }}
        onMouseEnter={() => {
          setHoveredSuggestion(s);
          if (group.nodeId) onHoverNode?.(group.nodeId);
        }}
        onMouseLeave={() => onHoverNode?.(null)}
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
        className="group flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition hover:bg-indigo-500/15"
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <GripVertical className="h-3 w-3 shrink-0 text-slate-600 opacity-0 transition group-hover:opacity-100" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              {opts?.showNodeTag && (
                <span className="shrink-0 rounded bg-slate-800 px-1 py-0.2 font-mono text-[9px] font-bold text-indigo-300">
                  {group.kind === 'input'
                    ? 'IN'
                    : group.kind === 'loop'
                      ? 'LOOP'
                      : group.nodeNumber !== undefined
                        ? `#${group.nodeNumber}`
                        : group.title.slice(0, 8)}
                </span>
              )}
              <span className="truncate font-mono text-[11px] font-semibold text-indigo-200 group-hover:text-slate-50">
                {opts?.emphasizeLeaf ? leaf : fullField}
              </span>
              {showSubPath && (
                <span className="truncate font-mono text-[9.5px] text-slate-500">
                  {fullField}
                </span>
              )}
              <span className="shrink-0 rounded bg-slate-800/90 px-1 py-0.2 font-mono text-[9px] text-slate-400">
                {TYPE_SHORT[s.valueType] ?? s.valueType}
              </span>
            </div>
            <div className="truncate text-[10px] text-emerald-300/90">{s.samplePreview}</div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={(e) => handleCopy(e, s.expression)}
            title={`Copy ${s.expression}`}
            className="rounded p-1 text-slate-500 opacity-0 transition hover:bg-slate-800 hover:text-slate-200 group-hover:opacity-100"
          >
            {isCopied ? (
              <Check className="h-3 w-3 text-emerald-400" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
          </button>
          <span className="rounded border border-indigo-500/35 bg-indigo-500/15 px-1.5 py-0.5 text-[9.5px] font-semibold text-indigo-300 opacity-0 transition group-hover:opacity-100">
            + Use
          </span>
        </div>
      </div>
    );
  };

  return (
    <div className="relative inline-block shrink-0">
      {!hideTriggerButton && (
        <button
          ref={btnRef}
          type="button"
          disabled={disabled}
          onClick={() => setOpen(!open)}
          title="Insert variable from any upstream node (#1, #2, #3...)"
          className="inline-flex items-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-500/15 px-2 py-1 text-[11px] font-medium text-indigo-300 transition hover:bg-indigo-500/25 disabled:cursor-not-allowed disabled:opacity-45"
        >
          <Braces className="h-3 w-3" />
          {buttonLabel ?? 'Vars'}
        </button>
      )}

      {open &&
        createPortal(
          <>
            <div className="fixed inset-0 z-[90]" onClick={() => setOpen(false)} />
            <div
              style={{
                top: pos.top,
                left: pos.left,
                width: pos.width,
                maxHeight: pos.maxHeight,
              }}
              className="fixed z-[95] flex flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl shadow-black/80"
            >
              {/* Top Global Search + Breadcrumb */}
              <div className="shrink-0 space-y-1.5 border-b border-slate-800 bg-slate-950/95 px-3 py-2.5">
                <div className="flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 focus-within:border-indigo-500">
                  <Search className="h-3.5 w-3.5 text-slate-400" />
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="ค้นหาชื่อโหนด (#1, #2), ชื่อฟิลด์ (email, id) หรือค่าตัวอย่าง..."
                    className="w-full bg-transparent text-xs text-slate-100 outline-none placeholder:text-slate-500"
                    autoFocus
                  />
                  {query ? (
                    <button
                      type="button"
                      onClick={() => setQuery('')}
                      className="text-[10px] text-slate-400 hover:text-slate-200"
                    >
                      Clear
                    </button>
                  ) : (
                    <kbd className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.2 font-mono text-[9px] text-slate-500">
                      ESC
                    </kbd>
                  )}
                </div>

                {chainPath.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1 text-[10px] text-slate-400">
                    <span className="font-semibold text-slate-500">Chain:</span>
                    {chainPath.slice(-5).map((step, idx) => (
                      <span key={step.id} className="inline-flex items-center gap-1">
                        {idx > 0 && <span className="text-slate-600">→</span>}
                        <button
                          type="button"
                          onMouseEnter={() => onHoverNode?.(step.id)}
                          onMouseLeave={() => onHoverNode?.(null)}
                          onClick={() => {
                            const g = groups.find((gr) => gr.nodeId === step.id && gr.kind !== 'input');
                            if (g) setSelectedGroupId(g.id);
                          }}
                          className={`inline-flex max-w-[115px] items-center gap-1 truncate rounded px-1.5 py-0.2 transition ${
                            step.hasLiveData
                              ? 'bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                              : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                          }`}
                          title={`#${step.nodeNumber} ${step.label} (${step.id})`}
                        >
                          <span className="font-mono font-bold opacity-80">#{step.nodeNumber}</span>
                          <span className="truncate">{step.label}</span>
                        </button>
                      </span>
                    ))}
                    <span className="text-slate-600">→</span>
                    <span className="rounded bg-indigo-500/20 px-1.5 py-0.2 font-semibold text-indigo-300">
                      This Node
                    </span>
                  </div>
                )}
              </div>

              {/* Body: Empty | Search Results | 2-Pane Node+Field Explorer */}
              {groups.length === 0 ? (
                <div className="px-6 py-10 text-center text-xs text-slate-400">
                  <div className="mb-1 font-semibold text-slate-200">
                    ยังไม่มีโหนดต้นน้ำเชื่อมต่อเข้ามา
                  </div>
                  <div className="text-[11px] text-slate-500">
                    ลากเส้นจากโหนดก่อนหน้า (เช่น #1 Excel → #2 POST User → โหนดนี้) เพื่อเลือกตัวแปรจากทุกโหนดต้นน้ำ
                  </div>
                </div>
              ) : query.trim() ? (
                <div className="min-h-0 flex-1 overflow-y-auto p-2">
                  {searchResults.length === 0 ? (
                    <div className="py-8 text-center text-xs text-slate-500">
                      ไม่พบตัวแปรที่ตรงกับ "{query}"
                    </div>
                  ) : (
                    <div className="space-y-0.5">
                      <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                        Matching Fields ({searchResults.length})
                      </div>
                      {searchResults.map(({ group, suggestion }) =>
                        renderFieldRow(suggestion, group, { showNodeTag: true })
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex min-h-0 flex-1 overflow-hidden">
                  {/* LEFT PANE: Upstream Node Selector (#1, #2, #3...) */}
                  <div className="w-52 shrink-0 overflow-y-auto border-r border-slate-800 bg-slate-950/60 p-1.5">
                    <div className="px-2 pb-1 pt-0.5 text-[9.5px] font-bold uppercase tracking-wider text-slate-500">
                      Data Sources ({groups.length})
                    </div>
                    <div className="space-y-1">
                      {groups.map((g) => {
                        const isSelected = activeGroup?.id === g.id;
                        return (
                          <button
                            key={g.id}
                            type="button"
                            onMouseEnter={() => {
                              if (g.nodeId) onHoverNode?.(g.nodeId);
                            }}
                            onMouseLeave={() => onHoverNode?.(null)}
                            onClick={() => setSelectedGroupId(g.id)}
                            className={`flex w-full items-center gap-2 rounded-xl border px-2 py-2 text-left transition ${
                              isSelected
                                ? 'border-indigo-500/60 bg-indigo-500/15 text-white shadow-sm'
                                : 'border-transparent text-slate-300 hover:bg-slate-900'
                            }`}
                          >
                            {renderGroupIcon(g, 'sm')}
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1">
                                {g.kind === 'upstream_node' && g.nodeNumber !== undefined && (
                                  <span className="shrink-0 rounded bg-slate-800 px-1 py-0.2 font-mono text-[9.5px] font-bold text-indigo-300">
                                    #{g.nodeNumber}
                                  </span>
                                )}
                                <span className="truncate text-[11px] font-semibold">
                                  {g.kind === 'input'
                                    ? 'Previous Input'
                                    : g.kind === 'loop'
                                      ? 'Current Loop'
                                      : g.kind === 'parent_loop'
                                        ? 'Outer Loop'
                                        : g.title}
                                </span>
                                {g.hasLiveData && (
                                  <span
                                    title="Live output loaded"
                                    className="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400"
                                  />
                                )}
                              </div>
                              <div className="truncate text-[9.5px] text-slate-500">
                                {g.kind === 'input' && g.nodeNumber !== undefined
                                  ? `from #${g.nodeNumber} ${g.title.replace(/^Previous Input \((.*)\)$/, '$1')}`
                                  : g.kind === 'loop' || g.kind === 'parent_loop'
                                    ? `#${g.nodeNumber ?? '?'} ${g.title.replace(/^(Current|Outer) Loop:\s*/, '')}`
                                    : g.distance === 1
                                      ? 'Prev step'
                                      : `${g.distance} steps before`}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* RIGHT PANE: Selected Node Fields + Quick Picks */}
                  <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
                    {activeGroup && (
                      <>
                        {/* Active Group Header */}
                        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-900/80 px-3 py-2">
                          <div className="flex min-w-0 items-center gap-2">
                            {renderGroupIcon(activeGroup, 'md')}
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                {activeGroup.nodeNumber !== undefined && (
                                  <span className="rounded bg-indigo-500/20 px-1.5 py-0.2 font-mono text-[10px] font-bold text-indigo-300">
                                    #{activeGroup.nodeNumber}
                                  </span>
                                )}
                                <span className="truncate text-xs font-semibold text-slate-50">
                                  {activeGroup.title}
                                </span>
                              </div>
                              <div className="truncate font-mono text-[9.5px] text-slate-500">
                                {activeGroup.subtitle}
                              </div>
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            {!activeGroup.hasLiveData &&
                              activeGroup.nodeId &&
                              activeGroup.kind === 'upstream_node' &&
                              onRunUpstreamNode && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    onRunUpstreamNode(activeGroup.nodeId!);
                                    setOpen(false);
                                  }}
                                  title={`Run up to "#${activeGroup.nodeNumber} ${activeGroup.title}" to fetch live values`}
                                  className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2 py-1 text-[10px] font-semibold text-emerald-300 hover:bg-emerald-500/25"
                                >
                                  <Play className="h-2.5 w-2.5" /> Run
                                </button>
                              )}
                            {activeGroup.badge && (
                              <span
                                className={`rounded border px-1.5 py-0.5 text-[9px] font-bold uppercase ${BADGE_STYLE[activeGroup.kind]}`}
                              >
                                {activeGroup.badge}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Categorized Fields */}
                        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2">
                          {activeSections.map((sec) => {
                            const secKey = `${activeGroup.id}_${sec.id}`;
                            const isCollapsed =
                              collapsedSections[secKey] ?? Boolean(sec.defaultCollapsed);
                            return (
                              <div
                                key={secKey}
                                className={`overflow-hidden rounded-xl border ${
                                  sec.isQuick
                                    ? 'border-amber-500/30 bg-amber-950/15'
                                    : 'border-slate-800/80 bg-slate-950/50'
                                }`}
                              >
                                <button
                                  type="button"
                                  onClick={() =>
                                    setCollapsedSections((prev) => ({
                                      ...prev,
                                      [secKey]: !isCollapsed,
                                    }))
                                  }
                                  className="flex w-full items-center justify-between px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400 hover:text-slate-200"
                                >
                                  <span className="inline-flex items-center gap-1.5">
                                    {isCollapsed ? (
                                      <ChevronRight className="h-3 w-3" />
                                    ) : (
                                      <ChevronDown className="h-3 w-3" />
                                    )}
                                    {sec.isQuick && <Star className="h-3 w-3 text-amber-400" />}
                                    <span className={sec.isQuick ? 'text-amber-300' : ''}>
                                      {sec.title}
                                    </span>
                                  </span>
                                  <span className="font-mono text-[9.5px] text-slate-500">
                                    {sec.items.length}
                                  </span>
                                </button>
                                {!isCollapsed && (
                                  <div className="divide-y divide-slate-800/40 px-1 pb-1">
                                    {sec.items
                                      .slice(0, sectionRenderLimits[secKey] ?? SECTION_RENDER_CAP)
                                      .map((s) =>
                                        renderFieldRow(s, activeGroup, {
                                          emphasizeLeaf: Boolean(sec.isQuick),
                                        })
                                      )}
                                    {sec.items.length >
                                      (sectionRenderLimits[secKey] ?? SECTION_RENDER_CAP) && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setSectionRenderLimits((prev) => ({
                                            ...prev,
                                            [secKey]:
                                              (prev[secKey] ?? SECTION_RENDER_CAP) + SECTION_RENDER_CAP,
                                          }))
                                        }
                                        className="w-full px-2 py-1.5 text-center text-[10px] text-indigo-300 hover:text-indigo-200"
                                      >
                                        แสดงเพิ่ม (
                                        {(
                                          sec.items.length -
                                          (sectionRenderLimits[secKey] ?? SECTION_RENDER_CAP)
                                        ).toLocaleString()}{' '}
                                        field ที่เหลือ — หรือพิมพ์ค้นหาด้านบน)
                                      </button>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </>
                    )}
                  </div>
                </div>
              )}

              {/* Bottom Live Preview Footer */}
              <div className="flex shrink-0 items-center justify-between gap-2 border-t border-slate-800 bg-slate-950 px-3 py-1.5 text-[10px]">
                {hoveredSuggestion ? (
                  <div className="flex min-w-0 items-center gap-1.5 font-mono">
                    <Sparkles className="h-3 w-3 shrink-0 text-indigo-400" />
                    <span className="truncate text-indigo-300">{hoveredSuggestion.expression}</span>
                    <span className="text-slate-600">→</span>
                    <span className="truncate text-emerald-300">
                      {hoveredSuggestion.samplePreview}
                    </span>
                  </div>
                ) : (
                  <span className="text-slate-500">
                    คลิกเลือกหรือ <strong className="text-slate-300">ลากฟิลด์</strong> ไปวางในช่องกรอก · พิมพ์{' '}
                    <code className="text-indigo-300">{'{{#1.field}}'}</code> ก็ได้
                  </span>
                )}
              </div>
            </div>
          </>,
          document.body
        )}
    </div>
  );
}
