import { useState } from 'react';
import {
  AlertTriangle,
  Database,
  Loader2,
  Plus,
  RefreshCw,
  ShieldAlert,
  Table2,
  Trash2,
} from 'lucide-react';
import type {
  Connection,
  DbOperationConfig,
  DbOperationType,
  DbValueType,
  DbWhereOperator,
  EnvType,
  UpstreamAnalysisResult,
} from '@api-ops/shared';
import { api } from '../api/client';
import { ExpressionInput } from './ExpressionInput';
import { SyntaxEditor } from './SyntaxEditor';

interface DbOperationInspectorSectionProps {
  config: DbOperationConfig;
  connections: Connection[];
  activeEnv: EnvType;
  upstreamAnalysis: UpstreamAnalysisResult;
  configReadOnly: boolean;
  onChangeConfig: (next: Record<string, unknown>) => void;
  onRunUpstreamNode: (targetNodeId: string) => void;
  onHoverNode?: (nodeId: string | null) => void;
  onNotify?: (message: string) => void;
}

const DB_OPS: Array<{ id: DbOperationType; label: string; activeCls: string }> = [
  { id: 'select', label: 'SELECT', activeCls: 'bg-emerald-600 text-white' },
  { id: 'insert', label: 'INSERT', activeCls: 'bg-sky-600 text-white' },
  { id: 'update', label: 'UPDATE', activeCls: 'bg-amber-500 text-slate-950' },
  { id: 'delete', label: 'DELETE', activeCls: 'bg-rose-600 text-white' },
  { id: 'raw_sql', label: 'RAW SQL', activeCls: 'bg-violet-600 text-white' },
];

const WHERE_OPS: DbWhereOperator[] = [
  '=',
  '!=',
  '>',
  '>=',
  '<',
  '<=',
  'LIKE',
  'IN',
  'IS NULL',
  'IS NOT NULL',
];

const VALUE_TYPES: DbValueType[] = ['auto', 'string', 'number', 'boolean', 'null', 'json'];

export function DbOperationInspectorSection({
  config,
  connections,
  activeEnv,
  upstreamAnalysis,
  configReadOnly,
  onChangeConfig,
  onRunUpstreamNode,
  onHoverNode,
  onNotify,
}: DbOperationInspectorSectionProps) {
  const [loadingSchema, setLoadingSchema] = useState(false);
  const [schemaError, setSchemaError] = useState<string | null>(null);
  const [tables, setTables] = useState<
    Array<{
      name: string;
      columns: Array<{ name: string; type: string; nullable: boolean; isPrimaryKey: boolean }>;
    }>
  >([]);

  const dbConnections = connections.filter((c) => c.kind === 'database');
  const selectedConn = dbConnections.find((c) => c.id === config.connectionId) ?? null;
  const activeDbEnvCfg = selectedConn?.envs[activeEnv]?.dbConfig;
  const op: DbOperationType = config.operation ?? 'select';
  const columns = config.columns ?? [];
  const where = config.where ?? [];
  const rawParams = config.rawParams ?? [];

  const updateCfg = (patch: Partial<DbOperationConfig>) => {
    onChangeConfig({ ...config, ...patch } as unknown as Record<string, unknown>);
  };

  const handleDiscoverSchema = async () => {
    if (!config.connectionId) {
      setSchemaError('กรุณาเลือก Database Connection ก่อน');
      return;
    }
    setLoadingSchema(true);
    setSchemaError(null);
    try {
      const res = await api.inspectDbSchema(config.connectionId, activeEnv);
      setTables(res.tables);
      onNotify?.(`พบ ${res.tables.length} ตารางใน ${res.dialect.toUpperCase()} (${activeEnv})`);
    } catch (err) {
      setSchemaError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingSchema(false);
    }
  };

  const matchedTableSchema = tables.find(
    (t) => t.name.toLowerCase() === String(config.table ?? '').trim().toLowerCase()
  );

  const handleQuickAddColumn = (colName: string) => {
    if (configReadOnly) return;
    if (op === 'insert' || op === 'update') {
      if (columns.some((c) => c.column === colName)) return;
      updateCfg({
        columns: [
          ...columns,
          { column: colName, value: `{{input.${colName}}}`, valueType: 'auto' },
        ],
      });
    } else if (op === 'select' || op === 'delete') {
      updateCfg({
        where: [
          ...where,
          { column: colName, operator: '=', value: `{{input.${colName}}}`, valueType: 'auto' },
        ],
      });
    }
  };

  return (
    <div className="space-y-3">
      {/* Database Connection Picker */}
      <div>
        <div className="mb-1 flex items-center justify-between">
          <label className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-300">
            <Database className="h-3.5 w-3.5 text-emerald-400" />
            Database Connection ({activeEnv})
          </label>
          {config.connectionId && (
            <button
              type="button"
              disabled={loadingSchema}
              onClick={() => void handleDiscoverSchema()}
              className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
            >
              {loadingSchema ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <RefreshCw className="h-3 w-3" />
              )}
              Discover Tables
            </button>
          )}
        </div>
        <select
          value={config.connectionId ?? ''}
          disabled={configReadOnly}
          onChange={(e) => {
            updateCfg({ connectionId: e.target.value || undefined });
            setTables([]);
            setSchemaError(null);
          }}
          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-emerald-500"
        >
          <option value="">-- Select Database Connection --</option>
          {dbConnections.map((c) => {
            const d = c.envs[activeEnv]?.dbConfig?.dialect ?? c.envs.DEV?.dbConfig?.dialect ?? 'sql';
            const dbName = c.envs[activeEnv]?.dbConfig?.database || c.envs[activeEnv]?.dbConfig?.host || '';
            return (
              <option key={c.id} value={c.id}>
                {c.name} [{d.toUpperCase()}{dbName ? ` · ${dbName}` : ''}]
              </option>
            );
          })}
        </select>
        {dbConnections.length === 0 && (
          <div className="mt-1 rounded-lg border border-amber-500/30 bg-amber-950/30 px-2.5 py-1.5 text-[10px] text-amber-200">
            ยังไม่มี Database Connection — ไปที่แท็บ <strong>Connections → + DB</strong> เพื่อสร้างการเชื่อมต่อ PostgreSQL / MySQL / SQLite / MSSQL
          </div>
        )}
        {activeDbEnvCfg && (
          <div className="mt-1 flex items-center gap-1.5 text-[10px] text-slate-400">
            <span className="rounded bg-emerald-500/15 px-1.5 py-0.2 font-mono font-bold uppercase text-emerald-300">
              {activeDbEnvCfg.dialect}
            </span>
            <span className="truncate font-mono">
              {activeDbEnvCfg.dialect === 'sqlite'
                ? activeDbEnvCfg.database || 'demo-ops.db'
                : `${activeDbEnvCfg.host || 'localhost'}:${activeDbEnvCfg.port ?? ''}/${activeDbEnvCfg.database}`}
            </span>
          </div>
        )}
        {schemaError && (
          <div className="mt-1.5 rounded-lg border border-rose-500/40 bg-rose-950/40 px-2.5 py-1.5 text-[11px] text-rose-300">
            {schemaError}
          </div>
        )}
      </div>

      {/* Operation Type Switcher */}
      <div>
        <label className="mb-1 block text-[11px] text-slate-400">Operation</label>
        <div className="grid grid-cols-5 gap-1 rounded-xl border border-slate-800 bg-slate-950 p-1">
          {DB_OPS.map((item) => (
            <button
              key={item.id}
              type="button"
              disabled={configReadOnly}
              onClick={() => updateCfg({ operation: item.id })}
              className={`rounded-lg py-1 font-mono text-[10px] font-bold transition ${
                op === item.id
                  ? item.activeCls
                  : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {/* Discovered Tables Quick Picker */}
      {tables.length > 0 && op !== 'raw_sql' && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-2.5">
          <div className="mb-1.5 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-emerald-300">
            <Table2 className="h-3 w-3" /> Discovered Tables ({tables.length}) — Click to select
          </div>
          <div className="flex flex-wrap gap-1">
            {tables.map((t) => (
              <button
                key={t.name}
                type="button"
                disabled={configReadOnly}
                onClick={() => updateCfg({ table: t.name })}
                className={`rounded-md border px-2 py-0.5 font-mono text-[10px] transition ${
                  config.table === t.name
                    ? 'border-emerald-400 bg-emerald-500/25 font-bold text-emerald-200'
                    : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-emerald-500/50'
                }`}
              >
                {t.name}
              </button>
            ))}
          </div>
          {matchedTableSchema && matchedTableSchema.columns.length > 0 && (
            <div className="mt-2 border-t border-emerald-500/20 pt-2">
              <div className="mb-1 text-[10px] text-slate-400">
                Columns in <strong className="text-emerald-300">{matchedTableSchema.name}</strong> (click to add to{' '}
                {op === 'insert' || op === 'update' ? 'Values' : 'WHERE'}):
              </div>
              <div className="flex flex-wrap gap-1">
                {matchedTableSchema.columns.map((c) => (
                  <button
                    key={c.name}
                    type="button"
                    disabled={configReadOnly}
                    onClick={() => handleQuickAddColumn(c.name)}
                    className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 font-mono text-[10px] text-slate-200 hover:border-sky-400 hover:text-sky-200"
                  >
                    {c.isPrimaryKey ? '🔑 ' : '+ '}
                    {c.name} <span className="text-slate-500">{c.type}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {op === 'raw_sql' ? (
        /* RAW SQL MODE */
        <div className="space-y-3">
          <div>
            <div className="mb-1 flex items-center justify-between">
              <label className="text-[11px] font-medium text-slate-300">
                Parameterized SQL Query (use <code className="text-violet-300">:paramName</code>)
              </label>
            </div>
            <SyntaxEditor
              value={config.rawSql ?? ''}
              onChange={(rawSql) => updateCfg({ rawSql })}
              language="sql"
              readOnly={configReadOnly}
              height="180px"
              placeholder="SELECT * FROM demo_customers WHERE email = :email"
            />
          </div>

          <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950 p-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-slate-300">
                Bound Parameters (:name → safe SQL param)
              </span>
              {!configReadOnly && (
                <button
                  type="button"
                  onClick={() =>
                    updateCfg({
                      rawParams: [...rawParams, { name: '', value: '', valueType: 'auto' }],
                    })
                  }
                  className="inline-flex items-center gap-0.5 text-[11px] text-violet-400 hover:text-violet-300"
                >
                  <Plus className="h-3 w-3" /> Add Param
                </button>
              )}
            </div>
            {rawParams.length === 0 ? (
              <div className="text-[10px] text-slate-500">
                แนะนำใช้ <code className="text-violet-300">:param</code> แล้ว bind ค่าด้านล่างเพื่อป้องกัน SQL Injection 100%
              </div>
            ) : (
              rawParams.map((p, idx) => (
                <div key={idx} className="space-y-1.5 rounded-lg border border-slate-800 bg-slate-900/70 p-2">
                  <div className="flex items-center gap-1.5">
                    <input
                      value={p.name}
                      disabled={configReadOnly}
                      onChange={(e) =>
                        updateCfg({
                          rawParams: rawParams.map((it, i) =>
                            i === idx ? { ...it, name: e.target.value } : it
                          ),
                        })
                      }
                      placeholder="paramName (without :)"
                      className="flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-violet-300"
                    />
                    <select
                      value={p.valueType ?? 'auto'}
                      disabled={configReadOnly}
                      onChange={(e) =>
                        updateCfg({
                          rawParams: rawParams.map((it, i) =>
                            i === idx ? { ...it, valueType: e.target.value as DbValueType } : it
                          ),
                        })
                      }
                      className="rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-[10px] text-slate-300"
                    >
                      {VALUE_TYPES.map((vt) => (
                        <option key={vt} value={vt}>
                          {vt}
                        </option>
                      ))}
                    </select>
                    {!configReadOnly && (
                      <button
                        type="button"
                        onClick={() =>
                          updateCfg({ rawParams: rawParams.filter((_, i) => i !== idx) })
                        }
                        className="text-slate-500 hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                  <ExpressionInput
                    value={p.value}
                    disabled={configReadOnly}
                    onChange={(next) =>
                      updateCfg({
                        rawParams: rawParams.map((it, i) =>
                          i === idx ? { ...it, value: next } : it
                        ),
                      })
                    }
                    analysis={upstreamAnalysis}
                    onRunUpstreamNode={onRunUpstreamNode}
                    onHoverNode={onHoverNode}
                    insertMode="cursor"
                    placeholder="{{input.email}}"
                    buttonLabel="Vars"
                  />
                </div>
              ))
            )}
          </div>
        </div>
      ) : (
        /* STRUCTURED CRUD MODE (SELECT / INSERT / UPDATE / DELETE) */
        <div className="space-y-3">
          {/* Table Name */}
          <div>
            <label className="mb-1 block text-[11px] text-slate-400">
              Table Name (supports <code className="text-emerald-300">{'{{params.tableName}}'}</code>)
            </label>
            <ExpressionInput
              value={config.table ?? ''}
              disabled={configReadOnly}
              onChange={(next) => updateCfg({ table: next })}
              analysis={upstreamAnalysis}
              onRunUpstreamNode={onRunUpstreamNode}
              onHoverNode={onHoverNode}
              insertMode="cursor"
              placeholder="demo_customers"
              buttonLabel="Vars"
            />
          </div>

          {/* SELECT columns / orderBy / limit */}
          {op === 'select' && (
            <div className="grid grid-cols-3 gap-2">
              <div className="col-span-3">
                <label className="mb-1 block text-[11px] text-slate-400">
                  Columns (comma-separated or *)
                </label>
                <input
                  value={config.selectColumns ?? '*'}
                  disabled={configReadOnly}
                  onChange={(e) => updateCfg({ selectColumns: e.target.value })}
                  placeholder="* or id, email, full_name"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-[11px] text-slate-100"
                />
              </div>
              <div className="col-span-2">
                <label className="mb-1 block text-[11px] text-slate-400">ORDER BY (optional)</label>
                <input
                  value={config.orderBy ?? ''}
                  disabled={configReadOnly}
                  onChange={(e) => updateCfg({ orderBy: e.target.value })}
                  placeholder="id DESC"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-[11px] text-slate-100"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-400">LIMIT</label>
                <input
                  type="number"
                  min={0}
                  max={10000}
                  disabled={configReadOnly}
                  value={config.limit ?? 100}
                  onChange={(e) => updateCfg({ limit: Math.max(0, Number(e.target.value)) })}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-[11px] text-slate-100"
                />
              </div>
            </div>
          )}

          {/* INSERT / UPDATE Column Values */}
          {(op === 'insert' || op === 'update') && (
            <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950 p-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-sky-300">
                  {op === 'insert' ? 'INSERT Columns & Values' : 'SET Columns & Values'} ({columns.length})
                </span>
                {!configReadOnly && (
                  <button
                    type="button"
                    onClick={() =>
                      updateCfg({
                        columns: [...columns, { column: '', value: '', valueType: 'auto' }],
                      })
                    }
                    className="inline-flex items-center gap-0.5 text-[11px] text-sky-400 hover:text-sky-300"
                  >
                    <Plus className="h-3 w-3" /> Add Column
                  </button>
                )}
              </div>

              {columns.map((col, idx) => (
                <div key={idx} className="space-y-1.5 rounded-lg border border-slate-800 bg-slate-900/70 p-2">
                  <div className="flex items-center gap-1.5">
                    <input
                      value={col.column}
                      disabled={configReadOnly}
                      onChange={(e) =>
                        updateCfg({
                          columns: columns.map((it, i) =>
                            i === idx ? { ...it, column: e.target.value } : it
                          ),
                        })
                      }
                      placeholder="column_name"
                      className="flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-emerald-300"
                    />
                    <select
                      value={col.valueType ?? 'auto'}
                      disabled={configReadOnly}
                      onChange={(e) =>
                        updateCfg({
                          columns: columns.map((it, i) =>
                            i === idx ? { ...it, valueType: e.target.value as DbValueType } : it
                          ),
                        })
                      }
                      className="rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-[10px] text-slate-300"
                    >
                      {VALUE_TYPES.map((vt) => (
                        <option key={vt} value={vt}>
                          {vt}
                        </option>
                      ))}
                    </select>
                    {!configReadOnly && (
                      <button
                        type="button"
                        onClick={() =>
                          updateCfg({ columns: columns.filter((_, i) => i !== idx) })
                        }
                        className="text-slate-500 hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                  <ExpressionInput
                    value={col.value}
                    disabled={configReadOnly}
                    onChange={(next) =>
                      updateCfg({
                        columns: columns.map((it, i) =>
                          i === idx ? { ...it, value: next } : it
                        ),
                      })
                    }
                    analysis={upstreamAnalysis}
                    onRunUpstreamNode={onRunUpstreamNode}
                    onHoverNode={onHoverNode}
                    insertMode="cursor"
                    placeholder="{{input.email}}"
                    buttonLabel="Vars"
                  />
                </div>
              ))}
            </div>
          )}

          {/* WHERE Conditions (SELECT / UPDATE / DELETE) */}
          {(op === 'select' || op === 'update' || op === 'delete') && (
            <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950 p-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-amber-300">
                  WHERE Conditions (AND) ({where.length})
                </span>
                {!configReadOnly && (
                  <button
                    type="button"
                    onClick={() =>
                      updateCfg({
                        where: [
                          ...where,
                          { column: '', operator: '=', value: '', valueType: 'auto' },
                        ],
                      })
                    }
                    className="inline-flex items-center gap-0.5 text-[11px] text-amber-400 hover:text-amber-300"
                  >
                    <Plus className="h-3 w-3" /> Add WHERE
                  </button>
                )}
              </div>

              {(op === 'update' || op === 'delete') && where.length === 0 && (
                <div className="flex items-start gap-2 rounded-lg border border-rose-500/40 bg-rose-950/40 px-2.5 py-2 text-[10px] text-rose-200">
                  <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                  <span>
                    Safety Guard: <strong>{op.toUpperCase()}</strong> จำเป็นต้องมีเงื่อนไข WHERE เพื่อป้องกันการแก้/ลบข้อมูลทั้งตารางโดยไม่ได้ตั้งใจ
                  </span>
                </div>
              )}

              {where.map((w, idx) => (
                <div key={idx} className="space-y-1.5 rounded-lg border border-slate-800 bg-slate-900/70 p-2">
                  <div className="flex items-center gap-1.5">
                    <input
                      value={w.column}
                      disabled={configReadOnly}
                      onChange={(e) =>
                        updateCfg({
                          where: where.map((it, i) =>
                            i === idx ? { ...it, column: e.target.value } : it
                          ),
                        })
                      }
                      placeholder="column"
                      className="flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-amber-200"
                    />
                    <select
                      value={w.operator}
                      disabled={configReadOnly}
                      onChange={(e) =>
                        updateCfg({
                          where: where.map((it, i) =>
                            i === idx
                              ? { ...it, operator: e.target.value as DbWhereOperator }
                              : it
                          ),
                        })
                      }
                      className="rounded border border-slate-700 bg-slate-950 px-1.5 py-1 font-mono text-[10px] text-slate-200"
                    >
                      {WHERE_OPS.map((wop) => (
                        <option key={wop} value={wop}>
                          {wop}
                        </option>
                      ))}
                    </select>
                    {!configReadOnly && (
                      <button
                        type="button"
                        onClick={() => updateCfg({ where: where.filter((_, i) => i !== idx) })}
                        className="text-slate-500 hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                  {w.operator !== 'IS NULL' && w.operator !== 'IS NOT NULL' && (
                    <ExpressionInput
                      value={w.value}
                      disabled={configReadOnly}
                      onChange={(next) =>
                        updateCfg({
                          where: where.map((it, i) =>
                            i === idx ? { ...it, value: next } : it
                          ),
                        })
                      }
                      analysis={upstreamAnalysis}
                      onRunUpstreamNode={onRunUpstreamNode}
                      onHoverNode={onHoverNode}
                      insertMode="cursor"
                      placeholder={w.operator === 'IN' ? 'val1, val2' : '{{input.email}}'}
                      buttonLabel="Vars"
                    />
                  )}
                </div>
              ))}
            </div>
          )}

          {/* RETURNING & Safety Options */}
          {(op === 'insert' || op === 'update' || op === 'delete') && (
            <div className="space-y-1.5 rounded-xl border border-slate-800 bg-slate-950/70 p-2.5 text-[11px]">
              <label className="flex items-center gap-2 text-slate-300">
                <input
                  type="checkbox"
                  checked={config.returning !== false}
                  disabled={configReadOnly}
                  onChange={(e) => updateCfg({ returning: e.target.checked })}
                  className="accent-emerald-500"
                />
                Return affected rows (RETURNING * / OUTPUT INSERTED.*)
              </label>

              {(op === 'update' || op === 'delete') && (
                <label className="flex items-center gap-2 text-amber-300">
                  <input
                    type="checkbox"
                    checked={Boolean(config.allowBulkWithoutWhere)}
                    disabled={configReadOnly}
                    onChange={(e) => updateCfg({ allowBulkWithoutWhere: e.target.checked })}
                    className="accent-rose-500"
                  />
                  <AlertTriangle className="h-3 w-3 text-amber-400" />
                  Allow bulk {op.toUpperCase()} without WHERE (use with caution)
                </label>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
