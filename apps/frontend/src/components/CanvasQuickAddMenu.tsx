import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Blocks,
  Link2,
  Puzzle,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import type { CustomNodeDefinition, NodeType } from '@api-ops/shared';
import { NODE_META } from './WorkflowNodeCard';

export interface PendingWireContext {
  nodeId: string;
  nodeLabel: string;
  handleId?: string | null;
  handleType: 'source' | 'target';
}

export interface InsertOnEdgeContext {
  edgeId: string;
  sourceLabel: string;
  targetLabel: string;
}

interface CanvasQuickAddMenuProps {
  screenPos: { x: number; y: number };
  customNodes: CustomNodeDefinition[];
  isEditingComponent: boolean;
  editingComponentId?: string | null;
  pendingWire?: PendingWireContext | null;
  insertOnEdge?: InsertOnEdgeContext | null;
  onSelectBuiltin: (type: NodeType) => void;
  onSelectCustom: (def: CustomNodeDefinition) => void;
  onClose: () => void;
}

type CategoryFilter = 'all' | 'components' | 'Action' | 'Control' | 'Transform' | 'Input' | 'Output';

type QuickAddEntry =
  | {
      key: string;
      entryType: 'component';
      title: string;
      subtitle: string;
      category: string;
      searchText: string;
      def: CustomNodeDefinition;
    }
  | {
      key: string;
      entryType: 'code_custom';
      title: string;
      subtitle: string;
      category: string;
      searchText: string;
      def: CustomNodeDefinition;
    }
  | {
      key: string;
      entryType: 'builtin';
      title: string;
      subtitle: string;
      category: string;
      searchText: string;
      nodeType: NodeType;
    };

const BUILTIN_ORDER: NodeType[] = [
  'db_operation',
  'http_request',
  'if_condition',
  'switch',
  'loop',
  'field_mapper',
  'sql_query',
  'set_fields',
  'code',
  'merge',
  'wait',
  'excel_input',
  'manual_form',
  'export_excel',
  'sticky_note',
];

const BUILTIN_KEYWORDS: Partial<Record<NodeType, string>> = {
  db_operation: 'sql database query select insert update delete postgres mysql sqlite mssql table',
  http_request: 'api rest fetch get post put patch delete webhook curl',
  if_condition: 'branch condition check filter true false',
  switch: 'router multi case branch',
  loop: 'iterate foreach batch bulk array rows',
  field_mapper: 'map transform columns json schema drag drop',
  sql_query: 'sql query sqlite cte join multi csv json_group_array json_object aggregate payload migration',
  set_fields: 'assign edit rename fields expression',
  code: 'javascript js python script function transform',
  merge: 'combine join collect results',
  wait: 'delay sleep throttle pause',
  excel_input: 'xlsx csv spreadsheet import file',
  manual_form: 'json payload form input trigger',
  export_excel: 'download report xlsx csv output',
  sticky_note: 'comment memo note documentation',
  component_input: 'port input subgraph boundary',
  component_output: 'port output subgraph boundary return',
};

const MENU_WIDTH = 340;
const MENU_HEIGHT = 440;

export function CanvasQuickAddMenu({
  screenPos,
  customNodes,
  isEditingComponent,
  editingComponentId,
  pendingWire,
  insertOnEdge,
  onSelectBuiltin,
  onSelectCustom,
  onClose,
}: CanvasQuickAddMenuProps) {
  const [query, setQuery] = useState('');
  const [catFilter, setCatFilter] = useState<CategoryFilter>('all');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  // Clamp popup coordinates inside current viewport
  const clampedPos = useMemo(() => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const x = Math.max(12, Math.min(screenPos.x, vw - MENU_WIDTH - 12));
    const y = Math.max(12, Math.min(screenPos.y, vh - MENU_HEIGHT - 12));
    return { x, y };
  }, [screenPos]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  const entries = useMemo<QuickAddEntry[]>(() => {
    const all: QuickAddEntry[] = [];

    // 1. Composite Components (ComfyUI-style) first so reusable blocks are effortless to reach
    for (const cn of customNodes) {
      if (cn.reviewStatus === 'rejected') continue;
      if (editingComponentId && cn.id === editingComponentId) continue;
      if ((cn.kind ?? 'code') === 'composite') {
        const innerCount = cn.subGraph?.nodes.length ?? 0;
        const inCount = cn.inputPorts?.length ?? 1;
        const outCount = cn.outputPorts?.length ?? 1;
        all.push({
          key: `comp:${cn.id}`,
          entryType: 'component',
          title: cn.name,
          subtitle: `${innerCount} nodes · ${inCount}→${outCount} ports${cn.description ? ` · ${cn.description}` : ''}`,
          category: 'Components',
          searchText: `${cn.name} ${cn.description} ${cn.category} component subgraph ${(cn.outputPorts ?? []).map((p) => p.label).join(' ')}`.toLowerCase(),
          def: cn,
        });
      }
    }

    // 2. Subgraph Boundary Nodes when editing inside a Component
    if (isEditingComponent) {
      for (const bType of ['component_input', 'component_output'] as NodeType[]) {
        const meta = NODE_META[bType];
        all.push({
          key: `builtin:${bType}`,
          entryType: 'builtin',
          title: meta.title,
          subtitle: `Subgraph ${meta.category}`,
          category: meta.category,
          searchText: `${meta.title} ${meta.category} ${BUILTIN_KEYWORDS[bType] ?? ''}`.toLowerCase(),
          nodeType: bType,
        });
      }
    }

    // 3. Built-in Nodes
    for (const nType of BUILTIN_ORDER) {
      // When auto-connecting a wire or inserting between two nodes, skip sticky_note
      if ((pendingWire || insertOnEdge) && nType === 'sticky_note') continue;
      // When connecting from a source handle (needs target input) or inserting between two nodes,
      // skip pure source-only input nodes unless user explicitly types their name
      if (
        (pendingWire?.handleType === 'source' || insertOnEdge) &&
        (nType === 'excel_input' || nType === 'manual_form') &&
        !query.trim()
      ) {
        continue;
      }
      if (insertOnEdge && nType === 'export_excel' && !query.trim()) {
        continue;
      }

      const meta = NODE_META[nType];
      all.push({
        key: `builtin:${nType}`,
        entryType: 'builtin',
        title: meta.title,
        subtitle: meta.category,
        category: meta.category,
        searchText: `${meta.title} ${nType} ${meta.category} ${BUILTIN_KEYWORDS[nType] ?? ''}`.toLowerCase(),
        nodeType: nType,
      });
    }

    // 4. Code Custom Nodes
    for (const cn of customNodes) {
      if (cn.reviewStatus === 'rejected') continue;
      if ((cn.kind ?? 'code') !== 'composite') {
        all.push({
          key: `code:${cn.id}`,
          entryType: 'code_custom',
          title: cn.name,
          subtitle: `${cn.language === 'python' ? 'Python 3' : 'JavaScript'} Custom Node`,
          category: 'Components',
          searchText: `${cn.name} ${cn.description} ${cn.language} custom code node`.toLowerCase(),
          def: cn,
        });
      }
    }

    const q = query.trim().toLowerCase();
    return all.filter((item) => {
      if (catFilter !== 'all') {
        if (catFilter === 'components') {
          if (item.entryType !== 'component' && item.entryType !== 'code_custom') return false;
        } else if (item.category !== catFilter) {
          return false;
        }
      }
      if (!q) return true;
      return q.split(/\s+/).every((tok) => item.searchText.includes(tok));
    });
  }, [catFilter, customNodes, editingComponentId, insertOnEdge, isEditingComponent, pendingWire, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, catFilter]);

  useEffect(() => {
    const activeEl = listRef.current?.querySelector<HTMLElement>(`[data-idx="${activeIndex}"]`);
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  const pickEntry = (entry: QuickAddEntry) => {
    if (entry.entryType === 'builtin') {
      onSelectBuiltin(entry.nodeType);
    } else {
      onSelectCustom(entry.def);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (entries.length === 0 ? 0 : (prev + 1) % entries.length));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) =>
        entries.length === 0 ? 0 : (prev - 1 + entries.length) % entries.length
      );
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = entries[activeIndex];
      if (target) pickEntry(target);
    }
  };

  const FILTER_TABS: Array<{ id: CategoryFilter; label: string }> = [
    { id: 'all', label: 'All' },
    { id: 'components', label: 'Components' },
    { id: 'Action', label: 'Action' },
    { id: 'Control', label: 'Control' },
    { id: 'Transform', label: 'Transform' },
    { id: 'Input', label: 'Input' },
    { id: 'Output', label: 'Output' },
  ];

  return (
    <div
      ref={menuRef}
      style={{ left: clampedPos.x, top: clampedPos.y, width: MENU_WIDTH, maxHeight: MENU_HEIGHT }}
      className="fixed z-[90] flex flex-col overflow-hidden rounded-2xl border border-indigo-500/45 bg-slate-900/95 shadow-2xl shadow-slate-950/90 backdrop-blur-md"
      onContextMenu={(e) => e.preventDefault()}
    >
      {/* Context Banner (wire drop or edge insert) */}
      {(pendingWire || insertOnEdge) && (
        <div className="flex items-center justify-between gap-2 border-b border-indigo-500/30 bg-indigo-950/60 px-3 py-1.5 text-[11px] text-indigo-200">
          <div className="flex min-w-0 items-center gap-1.5">
            <Link2 className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
            {insertOnEdge ? (
              <span className="truncate">
                Insert between <strong>{insertOnEdge.sourceLabel}</strong> →{' '}
                <strong>{insertOnEdge.targetLabel}</strong>
              </span>
            ) : pendingWire?.handleType === 'source' ? (
              <span className="truncate">
                Connect from <strong>{pendingWire.nodeLabel}</strong>
                {pendingWire.handleId ? ` (${pendingWire.handleId})` : ''} →
              </span>
            ) : (
              <span className="truncate">
                ← Connect into <strong>{pendingWire?.nodeLabel}</strong>
                {pendingWire?.handleId ? ` (${pendingWire.handleId})` : ''}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded p-0.5 text-slate-400 hover:text-slate-50"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Search Input */}
      <div className="flex items-center gap-2 border-b border-slate-800 px-3 py-2.5">
        <Search className="h-4 w-4 shrink-0 text-indigo-400" />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Search nodes, DB, HTTP, Components..."
          className="w-full bg-transparent text-xs text-slate-50 outline-none placeholder:text-slate-500"
        />
        <span className="shrink-0 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 font-mono text-[9px] text-slate-400">
          ESC
        </span>
      </div>

      {/* Category Pills */}
      <div className="flex flex-wrap gap-1 border-b border-slate-800/80 bg-slate-950/60 px-2.5 py-1.5">
        {FILTER_TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => {
              setCatFilter(t.id);
              inputRef.current?.focus();
            }}
            className={`rounded-md px-2 py-0.5 text-[10px] font-semibold transition ${
              catFilter === t.id
                ? t.id === 'components'
                  ? 'bg-emerald-600 text-white'
                  : 'bg-indigo-600 text-white'
                : 'bg-slate-800/80 text-slate-400 hover:text-slate-200'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Results List */}
      <div ref={listRef} className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-1.5">
        {entries.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-500">
            No matching nodes or components
          </div>
        ) : (
          entries.map((entry, idx) => {
            const isActive = idx === activeIndex;
            if (entry.entryType === 'component') {
              return (
                <button
                  key={entry.key}
                  data-idx={idx}
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => pickEntry(entry)}
                  className={`flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition ${
                    isActive
                      ? 'bg-emerald-500/20 ring-1 ring-emerald-400/50'
                      : 'hover:bg-slate-800/70'
                  }`}
                >
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-emerald-500/40 bg-emerald-500/15 text-emerald-300">
                    <Blocks className="h-3.5 w-3.5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-semibold text-slate-50">
                        {entry.title}
                      </span>
                      <span className="shrink-0 rounded bg-emerald-500/20 px-1 py-0.2 font-mono text-[9px] font-bold uppercase text-emerald-300">
                        Component
                      </span>
                    </div>
                    <div className="truncate text-[10px] text-slate-400">{entry.subtitle}</div>
                  </div>
                </button>
              );
            }

            if (entry.entryType === 'code_custom') {
              return (
                <button
                  key={entry.key}
                  data-idx={idx}
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => pickEntry(entry)}
                  className={`flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition ${
                    isActive
                      ? 'bg-fuchsia-500/20 ring-1 ring-fuchsia-400/50'
                      : 'hover:bg-slate-800/70'
                  }`}
                >
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-fuchsia-500/40 bg-fuchsia-500/15 text-fuchsia-300">
                    <Puzzle className="h-3.5 w-3.5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-semibold text-slate-50">
                        {entry.title}
                      </span>
                      <span className="shrink-0 rounded bg-fuchsia-500/20 px-1 py-0.2 font-mono text-[9px] font-bold uppercase text-fuchsia-300">
                        {entry.def.language === 'python' ? 'PY' : 'JS'}
                      </span>
                    </div>
                    <div className="truncate text-[10px] text-slate-400">{entry.subtitle}</div>
                  </div>
                </button>
              );
            }

            const meta = NODE_META[entry.nodeType];
            const Icon = meta.icon;
            return (
              <button
                key={entry.key}
                data-idx={idx}
                type="button"
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => pickEntry(entry)}
                className={`flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition ${
                  isActive
                    ? 'bg-indigo-500/20 ring-1 ring-indigo-400/50'
                    : 'hover:bg-slate-800/70'
                }`}
              >
                <div
                  className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${meta.badgeBg}`}
                >
                  <Icon className="h-3.5 w-3.5" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-semibold text-slate-100">{entry.title}</div>
                  <div className="text-[10px] text-slate-400">{entry.subtitle}</div>
                </div>
              </button>
            );
          })
        )}
      </div>

      {/* Footer Keyboard Hint */}
      <div className="flex items-center justify-between border-t border-slate-800 bg-slate-950/80 px-3 py-1.5 text-[10px] text-slate-500">
        <span className="inline-flex items-center gap-1">
          <Sparkles className="h-3 w-3 text-indigo-400" />
          ↑↓ Navigate · Enter to Add
        </span>
        <span>{entries.length} items</span>
      </div>
    </div>
  );
}
