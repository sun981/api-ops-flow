import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Completion } from '@codemirror/autocomplete';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  DatabaseZap,
  Loader2,
  Play,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  Star,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import {
  generateMigrationSqlTemplate,
  isValidSqlAlias,
  sanitizeSqlAlias,
  SqlQueryConfigSchema,
  validateReadOnlySqlQuery,
  type SqlQueryConfig,
  type SqlQueryInputPort,
  type SqlQueryPreviewResult,
  type SqlTableInput,
} from '@api-ops/shared';
import { api } from '../api/client';
import { SyntaxEditor, type SyntaxEditorHandle } from './SyntaxEditor';

interface SqlQueryModalProps {
  open: boolean;
  nodeId: string;
  nodeLabel: string;
  config: SqlQueryConfig;
  sourceTables: Record<string, SqlTableInput>;
  loadingFullUpstream?: boolean;
  isLocked?: boolean;
  onSave: (config: SqlQueryConfig) => void;
  onPreviewResult?: (result: SqlQueryPreviewResult) => void;
  onRemovePort?: (portId: string) => void;
  onClose: () => void;
}

const PORT_COLORS = ['emerald', 'cyan', 'sky', 'violet', 'amber', 'fuchsia', 'rose'];

export function SqlQueryModal({
  open,
  nodeLabel,
  config,
  sourceTables,
  loadingFullUpstream = false,
  isLocked = false,
  onSave,
  onPreviewResult,
  onRemovePort,
  onClose,
}: SqlQueryModalProps) {
  const [draft, setDraft] = useState<SqlQueryConfig>(() => SqlQueryConfigSchema.parse(config));
  const [preview, setPreview] = useState<SqlQueryPreviewResult | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedRefId, setSelectedRefId] = useState<string>('');
  const [refSearch, setRefSearch] = useState<string>('');
  const [previewView, setPreviewView] = useState<'json' | 'table'>('json');
  const [expandedDiag, setExpandedDiag] = useState<
    'empty' | 'dup_primary' | 'dup_output' | 'orphan' | 'no_child' | null
  >(null);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const editorRef = useRef<SyntaxEditorHandle | null>(null);

  useEffect(() => {
    if (!open) return;
    setDraft(SqlQueryConfigSchema.parse(config));
    setError(null);
    setPreview(null);
    setSelectedRefId('');
    setRefSearch('');
    setExpandedDiag(null);
  }, [config, open]);

  // Combine configured inputPorts with live wired sourceTables so user always sees latest alias/columns/rows
  const effectiveTables = useMemo<SqlTableInput[]>(() => {
    const out: SqlTableInput[] = [];
    const seenPortIds = new Set<string>();
    const usedAliases = new Set<string>();

    for (const port of draft.inputPorts) {
      seenPortIds.add(port.id);
      const live = sourceTables[port.id];
      const alias = port.alias.trim() || sanitizeSqlAlias(port.label || port.id, usedAliases);
      usedAliases.add(alias.toLowerCase());
      out.push({
        portId: port.id,
        alias,
        label: port.label || live?.label || alias,
        columns: live?.columns ?? [],
        rows: live?.rows ?? [],
        joinKeyColumn: port.joinKeyColumn,
      });
    }

    for (const [portId, live] of Object.entries(sourceTables)) {
      if (seenPortIds.has(portId)) continue;
      const alias = live.alias || sanitizeSqlAlias(live.label || portId, usedAliases);
      usedAliases.add(alias.toLowerCase());
      out.push({
        ...live,
        portId,
        alias,
      });
    }

    return out;
  }, [draft.inputPorts, sourceTables]);

  const primaryPortId = draft.primaryPortId || effectiveTables[0]?.portId || '';
  const primaryTable = effectiveTables.find((t) => t.portId === primaryPortId) ?? effectiveTables[0];

  const sqlValidation = useMemo(() => validateReadOnlySqlQuery(draft.sql), [draft.sql]);

  const aliasErrors = useMemo(() => {
    const errs: Record<string, string> = {};
    const seen = new Map<string, string>();
    for (const port of draft.inputPorts) {
      const check = isValidSqlAlias(port.alias);
      if (!check.valid) {
        errs[port.id] = check.reason || 'Invalid alias';
        continue;
      }
      const lower = port.alias.trim().toLowerCase();
      if (seen.has(lower)) {
        errs[port.id] = `Duplicate alias "${port.alias}"`;
      } else {
        seen.set(lower, port.id);
      }
    }
    return errs;
  }, [draft.inputPorts]);

  const completions = useMemo<Completion[]>(() => {
    const items: Completion[] = [
      {
        label: 'json_group_array',
        type: 'function',
        detail: 'SQLite JSON aggregate → JSON array',
        apply: 'json_group_array(json_object())',
      },
      {
        label: 'json_object',
        type: 'function',
        detail: 'SQLite JSON object constructor',
        apply: "json_object('key', col)",
      },
      {
        label: "COALESCE(..., json('[]'))",
        type: 'snippet',
        detail: 'Default missing child array to []',
        apply: "COALESCE(child_agg.items, json('[]'))",
      },
      {
        label: 'json_extract',
        type: 'function',
        detail: 'Extract value from JSON column',
        apply: "json_extract(col, '$.path')",
      },
      {
        label: 'json_each',
        type: 'function',
        detail: 'Table-valued JSON array expander',
        apply: 'json_each(col)',
      },
    ];

    for (const tbl of effectiveTables) {
      items.push({
        label: tbl.alias,
        type: 'variable',
        detail: `Table (${tbl.rows.length} rows)`,
      });
      for (const col of tbl.columns) {
        const quoted = /^[A-Za-z_][A-Za-z0-9_]*$/.test(col) ? col : `"${col.replace(/"/g, '""')}"`;
        items.push({
          label: `${tbl.alias}.${quoted}`,
          type: 'property',
          detail: `${tbl.alias} column`,
        });
        items.push({
          label: quoted,
          type: 'property',
          detail: `Column in ${tbl.alias}`,
        });
      }
    }
    return items;
  }, [effectiveTables]);

  const runPreview = useCallback(
    async (overrideRefId?: string, overrideConfig?: SqlQueryConfig) => {
      const activeCfg = overrideConfig ?? draft;
      const targetRef = overrideRefId !== undefined ? overrideRefId : selectedRefId;
      setRunning(true);
      setError(null);
      try {
        const res = await api.previewSqlQuery({
          config: activeCfg,
          tables: effectiveTables,
          referenceId: targetRef.trim() ? targetRef.trim() : null,
          limit: 50,
        });
        setPreview(res);
        if (!targetRef.trim()) {
          onPreviewResult?.(res);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setRunning(false);
      }
    },
    [draft, effectiveTables, selectedRefId]
  );

  // Auto-run preview once when modal opens if SQL is valid and tables exist
  useEffect(() => {
    if (!open) return;
    if (!sqlValidation.valid || effectiveTables.length === 0) return;
    const timer = setTimeout(() => {
      void runPreview('', SqlQueryConfigSchema.parse(config));
    }, 120);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const handleInsertText = (snippet: string) => {
    editorRef.current?.insertAtCursor(snippet);
  };

  const handleGenerateTemplate = () => {
    const generated = generateMigrationSqlTemplate(effectiveTables, draft);
    const nextCfg: SqlQueryConfig = {
      ...draft,
      primaryPortId: primaryPortId || draft.primaryPortId,
      primaryKeyColumn:
        draft.primaryKeyColumn ||
        primaryTable?.columns.find((c) => /ref|key|id/i.test(c)) ||
        primaryTable?.columns[0] ||
        '',
      sql: generated,
    };
    setDraft(nextCfg);
    void runPreview(selectedRefId, nextCfg);
  };

  const handleAddPort = () => {
    const existingAliases = draft.inputPorts.map((p) => p.alias);
    const alias = sanitizeSqlAlias(`table_${draft.inputPorts.length + 1}`, existingAliases);
    const id = `port_${alias}_${Date.now().toString(36).slice(-4)}`;
    const color = PORT_COLORS[draft.inputPorts.length % PORT_COLORS.length];
    const nextPort: SqlQueryInputPort = {
      id,
      alias,
      label: alias,
      description: '',
      color,
    };
    setDraft((prev) => ({
      ...prev,
      primaryPortId: prev.primaryPortId || id,
      inputPorts: [...prev.inputPorts, nextPort],
    }));
  };

  const handleUpdatePort = (portId: string, patch: Partial<SqlQueryInputPort>) => {
    setDraft((prev) => ({
      ...prev,
      inputPorts: prev.inputPorts.map((p) => (p.id === portId ? { ...p, ...patch } : p)),
    }));
  };

  const handleDeletePort = (portId: string) => {
    setDraft((prev) => {
      const remaining = prev.inputPorts.filter((p) => p.id !== portId);
      const nextPrimary =
        prev.primaryPortId === portId ? remaining[0]?.id : prev.primaryPortId;
      return {
        ...prev,
        primaryPortId: nextPrimary,
        inputPorts: remaining,
      };
    });
    onRemovePort?.(portId);
  };

  const handleSaveAndClose = () => {
    onSave(draft);
    onClose();
  };

  const filteredRefOptions = useMemo(() => {
    const refs = preview?.availableReferenceIds ?? [];
    const q = refSearch.trim().toLowerCase();
    if (!q) return refs;
    return refs.filter((r) => r.toLowerCase().includes(q));
  }, [preview?.availableReferenceIds, refSearch]);

  if (!open) return null;

  const diag = preview?.diagnostics;
  const hasAnyAliasError = Object.keys(aliasErrors).length > 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--modal-backdrop)] p-3 backdrop-blur-sm">
      <div className="flex h-[92vh] w-full max-w-[1520px] flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl">
        {/* Top Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-950/90 px-4 py-2.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-cyan-500/40 bg-cyan-500/15 text-cyan-300">
              <DatabaseZap className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-bold text-slate-50">SQL Query Editor — {nodeLabel}</h2>
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                  <ShieldCheck className="h-3 w-3" /> SQLite Read-Only Sandbox · 0 HTTP Requests
                </span>
              </div>
              <p className="text-[11px] text-slate-400">
                Join multiple CSVs with CTEs + <code className="text-cyan-300">json_group_array(json_object(...))</code> and pass real JSON arrays downstream.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {loadingFullUpstream && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[11px] font-medium text-sky-200">
                <Loader2 className="h-3 w-3 animate-spin" />
                Loading full upstream tables…
              </span>
            )}
            <button
              type="button"
              disabled={isLocked || effectiveTables.length === 0}
              onClick={handleGenerateTemplate}
              title="Generate a CTE pre-aggregation + LEFT JOIN SQL query from connected CSV tables"
              className="inline-flex items-center gap-1.5 rounded-lg border border-violet-500/40 bg-violet-500/15 px-3 py-1.5 text-xs font-semibold text-violet-200 transition hover:bg-violet-500/25 disabled:opacity-40"
            >
              <Sparkles className="h-3.5 w-3.5" />
              Generate CTE Join SQL
            </button>
            <button
              type="button"
              disabled={running || !sqlValidation.valid || hasAnyAliasError}
              onClick={() => void runPreview()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/50 bg-cyan-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-cyan-500 disabled:opacity-40"
            >
              {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
              Run Preview
              <span className="ml-0.5 rounded bg-cyan-950/50 px-1 py-0.5 font-mono text-[9px] text-cyan-100">
                Ctrl+↵
              </span>
            </button>
            {!isLocked && (
              <button
                type="button"
                onClick={handleSaveAndClose}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-500"
              >
                <Check className="h-3.5 w-3.5" /> Save & Close
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-50"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* 3-Pane Body */}
        <div className="grid min-h-0 flex-1 grid-cols-12 divide-x divide-slate-800 overflow-hidden">
          {/* Pane 1: Input Tables & Columns Schema Browser */}
          <div className="col-span-3 flex min-h-0 flex-col bg-slate-950/60">
            <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-300">
                Input Tables ({effectiveTables.length})
              </span>
              {!isLocked && (
                <button
                  type="button"
                  onClick={handleAddPort}
                  className="inline-flex items-center gap-1 rounded-md border border-cyan-500/35 bg-cyan-500/15 px-2 py-0.5 text-[10px] font-semibold text-cyan-200 hover:bg-cyan-500/25"
                >
                  <Plus className="h-3 w-3" /> Port
                </button>
              )}
            </div>

            <div className="flex-1 space-y-2.5 overflow-y-auto p-3">
              {effectiveTables.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-700 p-4 text-center text-xs text-slate-400">
                  Wire one or more <span className="text-emerald-300">Excel / CSV Input</span> nodes into this SQL Query node on the canvas (use the <code className="text-cyan-300">+ CSV</code> handle to add multiple files).
                </div>
              ) : (
                effectiveTables.map((tbl) => {
                  const isPrimary = tbl.portId === primaryPortId;
                  const portObj = draft.inputPorts.find((p) => p.id === tbl.portId);
                  const aliasErr = aliasErrors[tbl.portId];
                  return (
                    <div
                      key={tbl.portId}
                      className={`rounded-xl border p-2.5 ${
                        isPrimary
                          ? 'border-emerald-500/45 bg-emerald-950/20'
                          : 'border-slate-800 bg-slate-900/80'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="flex min-w-0 flex-1 items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isLocked}
                            title={isPrimary ? 'Primary table' : 'Set as Primary table'}
                            onClick={() =>
                              setDraft((prev) => ({
                                ...prev,
                                primaryPortId: tbl.portId,
                              }))
                            }
                            className={`shrink-0 rounded p-0.5 transition ${
                              isPrimary
                                ? 'text-emerald-400'
                                : 'text-slate-600 hover:text-emerald-300'
                            }`}
                          >
                            <Star className={`h-3.5 w-3.5 ${isPrimary ? 'fill-emerald-400' : ''}`} />
                          </button>
                          {portObj && !isLocked ? (
                            <input
                              type="text"
                              value={portObj.alias}
                              onChange={(e) =>
                                handleUpdatePort(tbl.portId, { alias: e.target.value })
                              }
                              placeholder="table_alias"
                              className={`min-w-0 flex-1 rounded border bg-slate-950 px-1.5 py-0.5 font-mono text-xs font-semibold outline-none ${
                                aliasErr
                                  ? 'border-rose-500 text-rose-300'
                                  : 'border-slate-700 text-cyan-200 focus:border-cyan-400'
                              }`}
                            />
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleInsertText(`"${tbl.alias}"`)}
                              className="truncate font-mono text-xs font-bold text-cyan-200 hover:underline"
                            >
                              {tbl.alias}
                            </button>
                          )}
                        </div>
                        <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                          {tbl.rows.length} rows
                        </span>
                        {portObj && !isLocked && draft.inputPorts.length > 1 && (
                          <button
                            type="button"
                            title="Remove input port"
                            onClick={() => handleDeletePort(tbl.portId)}
                            className="rounded p-0.5 text-slate-500 hover:bg-rose-500/20 hover:text-rose-300"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </div>

                      {aliasErr && (
                        <div className="mt-1 text-[10px] text-rose-400">{aliasErr}</div>
                      )}

                      <div className="mt-1 flex items-center justify-between text-[10px] text-slate-400">
                        <span className="truncate">{tbl.label}</span>
                        <button
                          type="button"
                          onClick={() => handleInsertText(`"${tbl.alias}"`)}
                          className="shrink-0 text-cyan-400 hover:underline"
                        >
                          + insert table
                        </button>
                      </div>

                      {/* Primary Key or Child Join Key selector */}
                      <div className="mt-2">
                        <label className="mb-0.5 block text-[10px] font-medium text-slate-400">
                          {isPrimary ? 'Primary Key (Reference ID)' : 'Child Join Key (Diagnostics)'}
                        </label>
                        <select
                          disabled={isLocked}
                          value={
                            isPrimary
                              ? draft.primaryKeyColumn ?? ''
                              : portObj?.joinKeyColumn ?? ''
                          }
                          onChange={(e) => {
                            if (isPrimary) {
                              setDraft((prev) => ({
                                ...prev,
                                primaryKeyColumn: e.target.value || undefined,
                              }));
                            } else if (portObj) {
                              handleUpdatePort(tbl.portId, {
                                joinKeyColumn: e.target.value || undefined,
                              });
                            }
                          }}
                          className="w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-200 outline-none focus:border-cyan-500"
                        >
                          <option value="">
                            {isPrimary ? '(Optional — auto / none)' : '(Auto-match Primary Key)'}
                          </option>
                          {tbl.columns.map((c) => (
                            <option key={c} value={c}>
                              {c}
                            </option>
                          ))}
                        </select>
                      </div>

                      {/* Clickable Column Chips */}
                      <div className="mt-2">
                        <div className="mb-1 text-[10px] font-semibold text-slate-400">
                          Columns ({tbl.columns.length}) — click to insert
                        </div>
                        {tbl.columns.length === 0 ? (
                          <div className="text-[10px] italic text-slate-500">
                            No columns yet (upload CSV on connected node)
                          </div>
                        ) : (
                          <div className="flex flex-wrap gap-1">
                            {tbl.columns.map((col) => {
                              const safeCol = /^[A-Za-z_][A-Za-z0-9_]*$/.test(col)
                                ? col
                                : `"${col.replace(/"/g, '""')}"`;
                              return (
                                <button
                                  key={col}
                                  type="button"
                                  title={`Insert ${tbl.alias}.${safeCol}`}
                                  onClick={() => handleInsertText(`${tbl.alias}.${safeCol}`)}
                                  className="rounded border border-slate-700/80 bg-slate-950 px-1.5 py-0.5 font-mono text-[10px] text-slate-200 transition hover:border-cyan-500/60 hover:bg-cyan-500/15 hover:text-cyan-200"
                                >
                                  {col}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })
              )}

              {/* Quick SQLite JSON Pattern Cheat Sheet */}
              <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-2.5 text-[10.5px] text-slate-400">
                <div className="mb-1 font-bold text-slate-300">SQLite JSON Array Tips</div>
                <ul className="list-disc space-y-1 pl-4">
                  <li>
                    Aggregate each child CSV in a <code className="text-cyan-300">WITH</code> CTE using{' '}
                    <code className="text-cyan-300">json_group_array(json_object(...))</code> BEFORE{' '}
                    <code className="text-cyan-300">LEFT JOIN</code>.
                  </li>
                  <li>
                    Use <code className="text-cyan-300">COALESCE(cte.col, json('[]'))</code> to default empty arrays to{' '}
                    <code className="text-emerald-300">[]</code> (or leave <code className="text-amber-300">NULL</code> + enable <em>Omit NULL fields</em>).
                  </li>
                  <li>
                    Keys like <code className="text-emerald-300">"00127"</code> are stored as TEXT so leading zeros are preserved.
                  </li>
                </ul>
              </div>
            </div>
          </div>

          {/* Pane 2: SQL Editor & Execution Options */}
          <div className="col-span-5 flex min-h-0 flex-col bg-slate-950/30">
            <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2">
              <div className="flex items-center gap-2">
                <Code2 className="h-3.5 w-3.5 text-cyan-400" />
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-300">
                  SQL Query (SQLite 3 · SELECT / WITH only)
                </span>
              </div>
              <span className="font-mono text-[10px] text-slate-500">
                {draft.sql.split('\n').length} lines
              </span>
            </div>

            <div className="min-h-0 flex-1 overflow-hidden">
              <SyntaxEditor
                ref={editorRef}
                language="sql"
                value={draft.sql}
                onChange={(val) => setDraft((prev) => ({ ...prev, sql: val }))}
                readOnly={isLocked}
                height="100%"
                completions={completions}
                onRunShortcut={() => void runPreview()}
                placeholder="WITH rec AS (SELECT reference_id, json_group_array(json_object('name', name)) AS recipients FROM recipients GROUP BY reference_id) SELECT ..."
              />
            </div>

            {!sqlValidation.valid && (
              <div className="flex items-center gap-2 border-t border-rose-500/40 bg-rose-950/60 px-3 py-2 text-xs text-rose-200">
                <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
                <span>{sqlValidation.error}</span>
              </div>
            )}

            {/* Settings Bar */}
            <div className="space-y-2 border-t border-slate-800 bg-slate-950/80 px-3 py-2.5 text-[11px]">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-200">
                  <input
                    type="checkbox"
                    disabled={isLocked}
                    checked={draft.parseJsonColumns}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, parseJsonColumns: e.target.checked }))
                    }
                    className="rounded border-slate-600 bg-slate-900 text-cyan-500"
                  />
                  Parse JSON arrays/objects
                </label>
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-200">
                  <input
                    type="checkbox"
                    disabled={isLocked}
                    checked={draft.omitNullFields}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, omitNullFields: e.target.checked }))
                    }
                    className="rounded border-slate-600 bg-slate-900 text-cyan-500"
                  />
                  Omit NULL fields
                </label>
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-200">
                  <input
                    type="checkbox"
                    disabled={isLocked}
                    checked={draft.failOnKeyErrors}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, failOnKeyErrors: e.target.checked }))
                    }
                    className="rounded border-slate-600 bg-slate-900 text-cyan-500"
                  />
                  Fail run on empty/dup key
                </label>
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-200">
                  <input
                    type="checkbox"
                    disabled={isLocked}
                    checked={draft.failOnOrphanChildRows}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, failOnOrphanChildRows: e.target.checked }))
                    }
                    className="rounded border-slate-600 bg-slate-900 text-cyan-500"
                  />
                  Fail on orphan children
                </label>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="mb-0.5 block text-[10px] text-slate-400">
                    Output Key Column (optional)
                  </label>
                  <input
                    type="text"
                    disabled={isLocked}
                    value={draft.outputKeyColumn ?? ''}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        outputKeyColumn: e.target.value || undefined,
                      }))
                    }
                    placeholder="auto (e.g. referenceId)"
                    className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[11px] text-slate-200 outline-none focus:border-cyan-500"
                  />
                </div>
                <div>
                  <label className="mb-0.5 block text-[10px] text-slate-400">Timeout (ms)</label>
                  <input
                    type="number"
                    disabled={isLocked}
                    min={500}
                    max={30000}
                    step={500}
                    value={draft.timeoutMs}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        timeoutMs: Math.min(30000, Math.max(500, Number(e.target.value) || 5000)),
                      }))
                    }
                    className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[11px] text-slate-200 outline-none focus:border-cyan-500"
                  />
                </div>
                <div>
                  <label className="mb-0.5 block text-[10px] text-slate-400">Max Rows</label>
                  <input
                    type="number"
                    disabled={isLocked}
                    min={1}
                    max={50000}
                    step={100}
                    value={draft.maxRows}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        maxRows: Math.min(50000, Math.max(1, Number(e.target.value) || 10000)),
                      }))
                    }
                    className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[11px] text-slate-200 outline-none focus:border-cyan-500"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Pane 3: Live Zero-HTTP Preview, Reference ID Picker & Diagnostics */}
          <div className="col-span-4 flex min-h-0 flex-col bg-slate-950/70">
            <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2">
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-300">
                  Live Payload Preview
                </span>
                {preview && (
                  <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                    {preview.totalCount} payload(s) · {preview.durationMs}ms
                  </span>
                )}
              </div>
              <div className="flex items-center rounded-lg border border-slate-800 bg-slate-900 p-0.5 text-[10px]">
                <button
                  type="button"
                  onClick={() => setPreviewView('json')}
                  className={`rounded px-2 py-0.5 font-semibold ${
                    previewView === 'json'
                      ? 'bg-cyan-600 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  JSON
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewView('table')}
                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-semibold ${
                    previewView === 'table'
                      ? 'bg-cyan-600 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Table2 className="h-3 w-3" /> Table
                </button>
              </div>
            </div>

            {/* Reference ID Picker Bar */}
            <div className="border-b border-slate-800 bg-slate-900/60 px-3 py-2">
              <div className="flex items-center gap-1.5">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-slate-500" />
                  <input
                    type="text"
                    value={refSearch}
                    onChange={(e) => setRefSearch(e.target.value)}
                    placeholder="Filter Reference IDs..."
                    className="w-full rounded-md border border-slate-700 bg-slate-950 py-1 pl-6 pr-2 text-[11px] text-slate-200 outline-none focus:border-cyan-500"
                  />
                </div>
                <select
                  value={selectedRefId}
                  onChange={(e) => {
                    const nextRef = e.target.value;
                    setSelectedRefId(nextRef);
                    void runPreview(nextRef);
                  }}
                  className="max-w-[180px] rounded-md border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-cyan-200 outline-none focus:border-cyan-500"
                >
                  <option value="">All Payloads ({preview?.totalCount ?? 0})</option>
                  {filteredRefOptions.map((refId) => (
                    <option key={refId} value={refId}>
                      {refId}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Diagnostics Strip */}
            {diag && (
              <div className="space-y-1.5 border-b border-slate-800 bg-slate-950/90 px-3 py-2 text-[10.5px]">
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedDiag(expandedDiag === 'empty' ? null : 'empty')
                    }
                    className={`rounded-md border px-2 py-0.5 font-semibold ${
                      diag.emptyPrimaryKeys.length > 0
                        ? 'border-rose-500/50 bg-rose-500/20 text-rose-200'
                        : 'border-slate-800 bg-slate-900 text-slate-400'
                    }`}
                  >
                    Empty Keys: {diag.emptyPrimaryKeys.length}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedDiag(expandedDiag === 'dup_primary' ? null : 'dup_primary')
                    }
                    className={`rounded-md border px-2 py-0.5 font-semibold ${
                      diag.duplicatePrimaryKeys.length > 0
                        ? 'border-rose-500/50 bg-rose-500/20 text-rose-200'
                        : 'border-slate-800 bg-slate-900 text-slate-400'
                    }`}
                  >
                    Dup Primary: {diag.duplicatePrimaryKeys.length}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedDiag(expandedDiag === 'dup_output' ? null : 'dup_output')
                    }
                    className={`rounded-md border px-2 py-0.5 font-semibold ${
                      diag.duplicateOutputKeys.length > 0
                        ? 'border-amber-500/50 bg-amber-500/20 text-amber-200'
                        : 'border-slate-800 bg-slate-900 text-slate-400'
                    }`}
                  >
                    Dup Output: {diag.duplicateOutputKeys.length}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedDiag(expandedDiag === 'orphan' ? null : 'orphan')
                    }
                    className={`rounded-md border px-2 py-0.5 font-semibold ${
                      diag.orphanChildRows.length > 0
                        ? 'border-amber-500/50 bg-amber-500/20 text-amber-200'
                        : 'border-slate-800 bg-slate-900 text-slate-400'
                    }`}
                  >
                    Orphans: {diag.orphanChildRows.length}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedDiag(expandedDiag === 'no_child' ? null : 'no_child')
                    }
                    className={`rounded-md border px-2 py-0.5 font-semibold ${
                      diag.parentsWithoutChildren.length > 0
                        ? 'border-sky-500/40 bg-sky-500/15 text-sky-200'
                        : 'border-slate-800 bg-slate-900 text-slate-400'
                    }`}
                  >
                    No Children: {diag.parentsWithoutChildren.length}
                  </button>
                </div>

                {expandedDiag === 'empty' && diag.emptyPrimaryKeys.length > 0 && (
                  <div className="max-h-24 overflow-y-auto rounded-lg border border-rose-500/35 bg-rose-950/40 p-2 font-mono text-[10px] text-rose-200">
                    {diag.emptyPrimaryKeys.slice(0, 20).map((it, i) => (
                      <div key={i}>
                        Row #{it.rowIndex + 1}: empty primary key "{diag.primaryKeyColumn}"
                      </div>
                    ))}
                  </div>
                )}

                {expandedDiag === 'dup_primary' && diag.duplicatePrimaryKeys.length > 0 && (
                  <div className="max-h-24 overflow-y-auto rounded-lg border border-rose-500/35 bg-rose-950/40 p-2 font-mono text-[10px] text-rose-200">
                    {diag.duplicatePrimaryKeys.slice(0, 20).map((it, i) => (
                      <div key={i}>
                        Row #{it.rowIndex + 1}: duplicate key "{it.key}" (first at row #
                        {(it.firstSeenRowIndex ?? 0) + 1})
                      </div>
                    ))}
                  </div>
                )}

                {expandedDiag === 'dup_output' && diag.duplicateOutputKeys.length > 0 && (
                  <div className="max-h-24 overflow-y-auto rounded-lg border border-amber-500/35 bg-amber-950/40 p-2 font-mono text-[10px] text-amber-200">
                    <div className="mb-1 font-sans text-amber-300">
                      Duplicate keys in SQL output — check that each child table is aggregated in a CTE before LEFT JOIN.
                    </div>
                    {diag.duplicateOutputKeys.slice(0, 20).map((it, i) => (
                      <div key={i}>
                        Output row #{it.rowIndex + 1}: duplicate "{it.key}"
                      </div>
                    ))}
                  </div>
                )}

                {expandedDiag === 'orphan' && diag.orphanChildRows.length > 0 && (
                  <div className="max-h-24 overflow-y-auto rounded-lg border border-amber-500/35 bg-amber-950/40 p-2 font-mono text-[10px] text-amber-200">
                    {diag.orphanChildRows.slice(0, 20).map((o, i) => (
                      <div key={i}>
                        {o.childPortLabel}[row #{o.rowIndex + 1}]: key="{o.key || '(empty)'}" ({o.reason})
                      </div>
                    ))}
                  </div>
                )}

                {expandedDiag === 'no_child' && diag.parentsWithoutChildren.length > 0 && (
                  <div className="max-h-24 overflow-y-auto rounded-lg border border-sky-500/35 bg-sky-950/40 p-2 font-mono text-[10px] text-sky-200">
                    {diag.parentsWithoutChildren.slice(0, 20).map((p, i) => (
                      <div key={i}>
                        Parent "{p.key}" has 0 matching rows in "{p.targetPath}"
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Preview Content */}
            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              {error && (
                <div className="mb-3 rounded-xl border border-rose-500/45 bg-rose-950/50 p-3 text-xs text-rose-200">
                  <div className="mb-1 flex items-center gap-1.5 font-bold text-rose-300">
                    <AlertTriangle className="h-4 w-4" /> SQL Execution Error
                  </div>
                  <pre className="whitespace-pre-wrap font-mono text-[11px]">{error}</pre>
                </div>
              )}

              {!preview && !error && (
                <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-xs text-slate-500">
                  <DatabaseZap className="h-8 w-8 text-slate-700" />
                  <div>
                    Click <strong className="text-cyan-300">Run Preview</strong> (or press{' '}
                    <kbd className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                      Ctrl+Enter
                    </kbd>
                    ) to inspect payloads.
                  </div>
                </div>
              )}

              {preview && preview.items.length === 0 && (
                <div className="rounded-xl border border-dashed border-slate-700 p-6 text-center text-xs text-slate-400">
                  Query succeeded ({preview.durationMs}ms) and returned 0 rows
                  {preview.filteredReferenceId ? ` for Reference ID "${preview.filteredReferenceId}"` : ''}.
                </div>
              )}

              {preview && preview.items.length > 0 && previewView === 'json' && (
                <div className="space-y-2.5">
                  {preview.items.map((item, idx) => {
                    const outKeyCol = diag?.outputKeyColumn;
                    const refLabel = outKeyCol && item[outKeyCol] !== undefined ? String(item[outKeyCol]) : `Row #${idx + 1}`;
                    const arrayPills = Object.entries(item)
                      .filter(([, v]) => Array.isArray(v))
                      .map(([k, v]) => `${k}[${(v as unknown[]).length}]`);
                    const formatted = JSON.stringify(item, null, 2);
                    return (
                      <div
                        key={idx}
                        className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/90"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-slate-800 bg-slate-950/80 px-2.5 py-1.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                            <span className="font-mono text-[11px] font-bold text-slate-50">
                              {refLabel}
                            </span>
                            {arrayPills.map((pill) => (
                              <span
                                key={pill}
                                className="rounded border border-cyan-500/35 bg-cyan-500/15 px-1.5 py-0.5 font-mono text-[10px] text-cyan-200"
                              >
                                {pill}
                              </span>
                            ))}
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              void navigator.clipboard?.writeText(formatted).catch(() => {});
                              setCopiedIdx(idx);
                              setTimeout(() => setCopiedIdx((c) => (c === idx ? null : c)), 1400);
                            }}
                            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-slate-400 hover:bg-slate-800 hover:text-slate-50"
                          >
                            {copiedIdx === idx ? (
                              <>
                                <Check className="h-3 w-3 text-emerald-400" /> Copied
                              </>
                            ) : (
                              <>
                                <Copy className="h-3 w-3" /> Copy
                              </>
                            )}
                          </button>
                        </div>
                        <pre className="max-h-72 overflow-auto p-2.5 font-mono text-[11px] leading-relaxed text-emerald-200/95">
                          {formatted}
                        </pre>
                      </div>
                    );
                  })}
                </div>
              )}

              {preview && preview.items.length > 0 && previewView === 'table' && (
                <div className="overflow-auto rounded-xl border border-slate-800">
                  <table className="w-full border-collapse text-left text-[11px]">
                    <thead className="sticky top-0 bg-slate-900 text-[10px] uppercase text-slate-400">
                      <tr>
                        <th className="border-b border-slate-800 px-2 py-1.5">#</th>
                        {preview.columns.map((col) => (
                          <th key={col} className="border-b border-slate-800 px-2 py-1.5 font-mono">
                            {col}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {preview.items.map((row, idx) => (
                        <tr key={idx} className="hover:bg-slate-800/40">
                          <td className="px-2 py-1.5 font-mono text-slate-500">{idx + 1}</td>
                          {preview.columns.map((col) => {
                            const val = row[col];
                            return (
                              <td key={col} className="max-w-[200px] truncate px-2 py-1.5 font-mono text-slate-200">
                                {Array.isArray(val) ? (
                                  <span className="rounded border border-cyan-500/35 bg-cyan-500/15 px-1.5 py-0.5 text-[10px] text-cyan-200">
                                    Array[{val.length}]
                                  </span>
                                ) : val && typeof val === 'object' ? (
                                  <span className="rounded border border-violet-500/35 bg-violet-500/15 px-1.5 py-0.5 text-[10px] text-violet-200">
                                    Object({Object.keys(val).length})
                                  </span>
                                ) : val === null || val === undefined ? (
                                  <span className="italic text-slate-500">null</span>
                                ) : (
                                  String(val)
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
