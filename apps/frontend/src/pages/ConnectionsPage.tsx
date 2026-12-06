import { useState } from 'react';
import {
  CheckCircle2,
  Database,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Loader2,
  Plus,
  Save,
  Shield,
  Table2,
  Trash2,
  Zap,
} from 'lucide-react';
import type {
  Connection,
  ConnectionKind,
  DbConnectionEnvConfig,
  DbDialect,
  EnvType,
  HeaderEntry,
} from '@api-ops/shared';
import { api } from '../api/client';

interface ConnectionsPageProps {
  connections: Connection[];
  onRefresh: () => Promise<void>;
}

const ENVS: EnvType[] = ['DEV', 'UAT', 'PROD'];

const ENV_BADGE: Record<EnvType, string> = {
  DEV: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
  UAT: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
  PROD: 'border-rose-500/50 bg-rose-500/20 text-rose-300',
};

const DEFAULT_PORT_BY_DIALECT: Record<DbDialect, number> = {
  postgres: 5432,
  mysql: 3306,
  mssql: 1433,
  sqlite: 0,
};

function defaultDbConfig(dialect: DbDialect = 'postgres'): DbConnectionEnvConfig {
  return {
    dialect,
    host: dialect === 'sqlite' ? '' : 'localhost',
    port: dialect === 'sqlite' ? undefined : DEFAULT_PORT_BY_DIALECT[dialect],
    database: dialect === 'sqlite' ? 'demo-ops.db' : '',
    username: '',
    password: '',
    ssl: false,
    connectionString: '',
  };
}

function createEmptyDraft(
  kind: ConnectionKind = 'http'
): Omit<Connection, 'id' | 'createdAt' | 'updatedAt'> & { id?: string } {
  return {
    name: '',
    description: '',
    kind,
    envs: {
      DEV: {
        env: 'DEV',
        baseUrl: kind === 'http' ? 'http://localhost:4100' : '',
        headers:
          kind === 'http' ? [{ key: 'X-API-Key', value: '', isSecret: true, enabled: true }] : [],
        dbConfig: kind === 'database' ? defaultDbConfig('postgres') : undefined,
      },
      UAT: {
        env: 'UAT',
        baseUrl: '',
        headers:
          kind === 'http' ? [{ key: 'X-API-Key', value: '', isSecret: true, enabled: true }] : [],
        dbConfig: kind === 'database' ? defaultDbConfig('postgres') : undefined,
      },
      PROD: {
        env: 'PROD',
        baseUrl: '',
        headers:
          kind === 'http' ? [{ key: 'X-API-Key', value: '', isSecret: true, enabled: true }] : [],
        dbConfig: kind === 'database' ? defaultDbConfig('postgres') : undefined,
      },
    },
  };
}

export function ConnectionsPage({ connections, onRefresh }: ConnectionsPageProps) {
  const [kindFilter, setKindFilter] = useState<'all' | ConnectionKind>('all');
  const [selectedId, setSelectedId] = useState<string | 'new'>(connections[0]?.id ?? 'new');
  const [draft, setDraft] = useState(() =>
    connections[0] ? structuredClone(connections[0]) : createEmptyDraft('http')
  );
  const [activeEnvTab, setActiveEnvTab] = useState<EnvType>('DEV');
  const [revealedKeys, setRevealedKeys] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [testPath, setTestPath] = useState('/api/v1/users?limit=1');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const [schemaTables, setSchemaTables] = useState<
    Array<{
      name: string;
      columns: Array<{ name: string; type: string; nullable: boolean; isPrimaryKey: boolean }>;
    }>
  >([]);
  const [inspectingSchema, setInspectingSchema] = useState(false);

  const isDb = (draft.kind ?? 'http') === 'database';

  const selectConnection = (conn: Connection) => {
    setSelectedId(conn.id);
    setDraft(structuredClone(conn));
    setSaveMsg(null);
    setTestResult(null);
    setSchemaTables([]);
    setConfirmDeleteId(null);
  };

  const startNew = (kind: ConnectionKind = 'http') => {
    setSelectedId('new');
    setDraft(createEmptyDraft(kind));
    setSaveMsg(null);
    setTestResult(null);
    setSchemaTables([]);
    setConfirmDeleteId(null);
  };

  const currentEnvCfg = draft.envs[activeEnvTab];
  const currentDbCfg: DbConnectionEnvConfig =
    currentEnvCfg.dbConfig ?? defaultDbConfig('postgres');

  const updateCurrentEnv = (
    patch: Partial<{ baseUrl: string; headers: HeaderEntry[]; dbConfig: DbConnectionEnvConfig }>
  ) => {
    setDraft((prev) => ({
      ...prev,
      envs: {
        ...prev.envs,
        [activeEnvTab]: {
          ...prev.envs[activeEnvTab],
          ...patch,
        },
      },
    }));
  };

  const updateDbConfig = (patch: Partial<DbConnectionEnvConfig>) => {
    updateCurrentEnv({
      dbConfig: {
        ...currentDbCfg,
        ...patch,
      },
    });
  };

  const switchDraftKind = (nextKind: ConnectionKind) => {
    setDraft((prev) => ({
      ...prev,
      kind: nextKind,
      envs: {
        DEV: {
          ...prev.envs.DEV,
          dbConfig:
            nextKind === 'database'
              ? prev.envs.DEV.dbConfig ?? defaultDbConfig('postgres')
              : prev.envs.DEV.dbConfig,
        },
        UAT: {
          ...prev.envs.UAT,
          dbConfig:
            nextKind === 'database'
              ? prev.envs.UAT.dbConfig ?? defaultDbConfig('postgres')
              : prev.envs.UAT.dbConfig,
        },
        PROD: {
          ...prev.envs.PROD,
          dbConfig:
            nextKind === 'database'
              ? prev.envs.PROD.dbConfig ?? defaultDbConfig('postgres')
              : prev.envs.PROD.dbConfig,
        },
      },
    }));
    setTestResult(null);
    setSchemaTables([]);
  };

  const handleSave = async () => {
    if (!draft.name.trim()) return;
    setSaving(true);
    setSaveMsg(null);
    try {
      const saved = await api.saveConnection({
        id: selectedId === 'new' ? undefined : selectedId,
        name: draft.name.trim(),
        description: draft.description,
        kind: draft.kind ?? 'http',
        envs: draft.envs,
      });
      await onRefresh();
      setSelectedId(saved.id);
      setDraft(structuredClone(saved));
      setSaveMsg(
        isDb
          ? 'Database connection saved & credentials encrypted with AES-256-GCM'
          : 'Saved & encrypted successfully'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    setDeleting(true);
    setTestResult(null);
    try {
      await api.deleteConnection(id);
      setConfirmDeleteId(null);
      const remaining = connections.filter((c) => c.id !== id);
      await onRefresh();
      if (remaining[0]) {
        selectConnection(remaining[0]);
      } else {
        startNew('http');
      }
      setSaveMsg('Connection deleted');
    } catch (err) {
      setTestResult({
        ok: false,
        msg: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setDeleting(false);
    }
  };

  const handleTestGet = async () => {
    if (selectedId === 'new') {
      setTestResult({ ok: false, msg: 'Please save the connection first before testing' });
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.fetchSchemaSample({
        connectionId: selectedId,
        env: activeEnvTab,
        path: testPath,
      });
      setTestResult({
        ok: true,
        msg: `HTTP ${res.httpStatus} (${res.durationMs}ms) — Discovered ${res.targetFields.length} fields at "${res.dataPath}"`,
      });
    } catch (err) {
      setTestResult({
        ok: false,
        msg: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleTestDb = async () => {
    if (selectedId === 'new') {
      setTestResult({ ok: false, msg: 'Please save the connection first before testing' });
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.testDbConnection(selectedId, activeEnvTab);
      setTestResult({
        ok: true,
        msg: `Connected to ${res.dialect.toUpperCase()} (${res.durationMs}ms) — ${res.version}`,
      });
    } catch (err) {
      setTestResult({
        ok: false,
        msg: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleInspectTables = async () => {
    if (selectedId === 'new') {
      setTestResult({ ok: false, msg: 'Please save the connection first' });
      return;
    }
    setInspectingSchema(true);
    setTestResult(null);
    try {
      const res = await api.inspectDbSchema(selectedId, activeEnvTab);
      setSchemaTables(res.tables);
      setTestResult({
        ok: true,
        msg: `Discovered ${res.tables.length} table(s) in ${res.durationMs}ms`,
      });
    } catch (err) {
      setTestResult({
        ok: false,
        msg: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setInspectingSchema(false);
    }
  };

  const filteredConnections =
    kindFilter === 'all'
      ? connections
      : connections.filter((c) => (c.kind ?? 'http') === kindFilter);

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      {/* Left List */}
      <div className="flex w-76 shrink-0 flex-col border-r border-slate-800 bg-slate-900/70 p-4">
        <div className="mb-2.5 flex items-center justify-between gap-1">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Connections ({connections.length})
          </h2>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => startNew('http')}
              title="New HTTP API Connection"
              className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-indigo-500"
            >
              <Plus className="h-3 w-3" /> API
            </button>
            <button
              type="button"
              onClick={() => startNew('database')}
              title="New Database Connection"
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
            >
              <Plus className="h-3 w-3" /> DB
            </button>
          </div>
        </div>

        {/* Filter Pills */}
        <div className="mb-3 flex gap-1 text-[10px]">
          {(['all', 'http', 'database'] as const).map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => setKindFilter(f)}
              className={`rounded-md px-2 py-1 font-semibold uppercase ${
                kindFilter === f
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              {f === 'all' ? 'All' : f === 'http' ? 'HTTP API' : 'Database'}
            </button>
          ))}
        </div>

        <div className="space-y-1.5 overflow-y-auto">
          {filteredConnections.map((c) => {
            const cIsDb = (c.kind ?? 'http') === 'database';
            const devSummary = cIsDb
              ? `${c.envs.DEV.dbConfig?.dialect?.toUpperCase() ?? 'DB'}: ${
                  c.envs.DEV.dbConfig?.database || c.envs.DEV.dbConfig?.host || '(not set)'
                }`
              : `DEV: ${c.envs.DEV.baseUrl || '(not set)'}`;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => selectConnection(c)}
                className={`flex w-full flex-col rounded-xl border px-3 py-2.5 text-left transition ${
                  selectedId === c.id
                    ? cIsDb
                      ? 'border-emerald-500 bg-emerald-500/15'
                      : 'border-indigo-500 bg-indigo-500/15'
                    : 'border-slate-800 bg-slate-900 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    {cIsDb ? (
                      <Database className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    ) : (
                      <KeyRound className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                    )}
                    <span className="truncate text-xs font-semibold text-slate-100">{c.name}</span>
                  </div>
                  <span
                    className={`shrink-0 rounded px-1.5 py-0.2 font-mono text-[9px] font-bold uppercase ${
                      cIsDb
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : 'bg-sky-500/20 text-sky-300'
                    }`}
                  >
                    {cIsDb ? c.envs.DEV.dbConfig?.dialect ?? 'DB' : 'HTTP'}
                  </span>
                </div>
                <span className="mt-0.5 truncate font-mono text-[10px] text-slate-400">
                  {devSummary}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Right Detail Form */}
      <div className="flex-1 overflow-y-auto p-6">
        <div className="mx-auto max-w-3xl space-y-5">
          <div className="flex items-center justify-between">
            <div>
              <h1 className="text-base font-bold text-slate-50">
                {selectedId === 'new'
                  ? isDb
                    ? 'New Database Connection'
                    : 'New HTTP API Connection'
                  : draft.name}
              </h1>
              <p className="text-xs text-slate-400">
                {isDb
                  ? 'รองรับ PostgreSQL, MySQL/MariaDB, SQLite และ MS SQL Server — รหัสผ่านและ Connection String เข้ารหัสด้วย AES-256-GCM แยกตาม DEV / UAT / PROD'
                  : 'Header API Keys are encrypted with AES-256-GCM at rest and automatically masked in all Audit Logs.'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {selectedId !== 'new' &&
                (confirmDeleteId === selectedId ? (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => void handleDelete(selectedId)}
                      className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-500 disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" /> {deleting ? 'Deleting...' : 'Confirm Delete'}
                    </button>
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => setConfirmDeleteId(null)}
                      className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-700"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteId(selectedId)}
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 px-3 py-1.5 text-xs text-rose-300 hover:bg-rose-500/15"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Delete
                  </button>
                ))}
              <button
                type="button"
                disabled={saving || !draft.name.trim()}
                onClick={handleSave}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                {saving ? 'Saving...' : 'Save Connection'}
              </button>
            </div>
          </div>

          {saveMsg && (
            <div className="flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
              <CheckCircle2 className="h-4 w-4" />
              {saveMsg}
            </div>
          )}

          {/* Kind Switcher + Name/Description */}
          <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900 p-4">
            <div className="flex items-center gap-2">
              <span className="text-xs text-slate-400">Connection Type:</span>
              <div className="flex rounded-lg border border-slate-700 bg-slate-950 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => switchDraftKind('http')}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-semibold transition ${
                    !isDb ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Globe className="h-3.5 w-3.5" /> HTTP API
                </button>
                <button
                  type="button"
                  onClick={() => switchDraftKind('database')}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-semibold transition ${
                    isDb ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Database className="h-3.5 w-3.5" /> Database (SQL)
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs text-slate-400">Connection Name</label>
                <input
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  placeholder={isDb ? 'e.g. Core ERP PostgreSQL' : 'e.g. OutSystems HR Platform'}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-50 outline-none focus:border-indigo-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-400">Description</label>
                <input
                  value={draft.description}
                  onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                  placeholder="Short note..."
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-50 outline-none focus:border-indigo-500"
                />
              </div>
            </div>
          </div>

          {/* Environment Tabs */}
          <div className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900">
            <div className="flex items-center gap-2 border-b border-slate-800 bg-slate-950/70 px-4 py-2.5">
              {ENVS.map((env) => (
                <button
                  key={env}
                  type="button"
                  onClick={() => {
                    setActiveEnvTab(env);
                    setTestResult(null);
                    setSchemaTables([]);
                  }}
                  className={`rounded-lg border px-3 py-1 text-xs font-bold transition ${
                    activeEnvTab === env
                      ? ENV_BADGE[env]
                      : 'border-transparent text-slate-400 hover:bg-slate-800'
                  }`}
                >
                  {env}
                </button>
              ))}
              <span className="ml-auto inline-flex items-center gap-1 text-[11px] text-slate-400">
                <Shield className="h-3.5 w-3.5 text-emerald-400" /> AES-256-GCM Encrypted
              </span>
            </div>

            {isDb ? (
              /* DATABASE CONNECTION CONFIG FORM */
              <div className="space-y-4 p-4 text-xs">
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="mb-1 block text-slate-400">SQL Dialect ({activeEnvTab})</label>
                    <select
                      value={currentDbCfg.dialect}
                      onChange={(e) => {
                        const d = e.target.value as DbDialect;
                        updateDbConfig({
                          dialect: d,
                          port: d === 'sqlite' ? undefined : DEFAULT_PORT_BY_DIALECT[d],
                          host: d === 'sqlite' ? '' : currentDbCfg.host || 'localhost',
                        });
                      }}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-emerald-300 outline-none focus:border-emerald-500"
                    >
                      <option value="postgres">PostgreSQL</option>
                      <option value="mysql">MySQL / MariaDB</option>
                      <option value="sqlite">SQLite (Local File / :memory:)</option>
                      <option value="mssql">Microsoft SQL Server (MSSQL)</option>
                    </select>
                  </div>

                  {currentDbCfg.dialect === 'sqlite' ? (
                    <div className="col-span-2">
                      <label className="mb-1 block text-slate-400">
                        SQLite File Path (relative to DATA_DIR or absolute, or :memory:)
                      </label>
                      <input
                        value={currentDbCfg.database}
                        onChange={(e) => updateDbConfig({ database: e.target.value })}
                        placeholder="demo-ops.db"
                        className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sky-300 outline-none focus:border-emerald-500"
                      />
                    </div>
                  ) : (
                    <>
                      <div>
                        <label className="mb-1 block text-slate-400">Host</label>
                        <input
                          value={currentDbCfg.host}
                          onChange={(e) => updateDbConfig({ host: e.target.value })}
                          placeholder="localhost or db.internal"
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sky-300 outline-none focus:border-emerald-500"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-slate-400">Port</label>
                        <input
                          type="number"
                          value={currentDbCfg.port ?? DEFAULT_PORT_BY_DIALECT[currentDbCfg.dialect]}
                          onChange={(e) =>
                            updateDbConfig({ port: e.target.value ? Number(e.target.value) : undefined })
                          }
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-slate-100 outline-none focus:border-emerald-500"
                        />
                      </div>
                    </>
                  )}
                </div>

                {currentDbCfg.dialect !== 'sqlite' && (
                  <>
                    <div className="grid grid-cols-3 gap-3">
                      <div>
                        <label className="mb-1 block text-slate-400">Database Name</label>
                        <input
                          value={currentDbCfg.database}
                          onChange={(e) => updateDbConfig({ database: e.target.value })}
                          placeholder="app_production"
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-slate-100 outline-none focus:border-emerald-500"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-slate-400">Username</label>
                        <input
                          value={currentDbCfg.username}
                          onChange={(e) => updateDbConfig({ username: e.target.value })}
                          placeholder="db_user"
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-slate-100 outline-none focus:border-emerald-500"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-slate-400">Password (Encrypted)</label>
                        <div className="relative">
                          <input
                            type={revealedKeys[`db_pw_${activeEnvTab}`] ? 'text' : 'password'}
                            value={currentDbCfg.password}
                            onChange={(e) => updateDbConfig({ password: e.target.value })}
                            placeholder="••••••••"
                            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 pr-8 font-mono text-amber-200 outline-none focus:border-emerald-500"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setRevealedKeys((prev) => ({
                                ...prev,
                                [`db_pw_${activeEnvTab}`]: !prev[`db_pw_${activeEnvTab}`],
                              }))
                            }
                            className="absolute right-2.5 top-2 text-slate-400 hover:text-slate-50"
                          >
                            {revealedKeys[`db_pw_${activeEnvTab}`] ? (
                              <EyeOff className="h-3.5 w-3.5" />
                            ) : (
                              <Eye className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-3 items-end gap-3">
                      <div className="col-span-2">
                        <label className="mb-1 block text-slate-400">
                          Optional Connection String Override (Encrypted)
                        </label>
                        <div className="relative">
                          <input
                            type={revealedKeys[`db_cs_${activeEnvTab}`] ? 'text' : 'password'}
                            value={currentDbCfg.connectionString}
                            onChange={(e) => updateDbConfig({ connectionString: e.target.value })}
                            placeholder="postgresql://user:pass@host:5432/dbname (optional)"
                            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 pr-8 font-mono text-amber-200 outline-none focus:border-emerald-500"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setRevealedKeys((prev) => ({
                                ...prev,
                                [`db_cs_${activeEnvTab}`]: !prev[`db_cs_${activeEnvTab}`],
                              }))
                            }
                            className="absolute right-2.5 top-2 text-slate-400 hover:text-slate-50"
                          >
                            {revealedKeys[`db_cs_${activeEnvTab}`] ? (
                              <EyeOff className="h-3.5 w-3.5" />
                            ) : (
                              <Eye className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                      </div>
                      <label className="inline-flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-slate-200">
                        <input
                          type="checkbox"
                          checked={Boolean(currentDbCfg.ssl)}
                          onChange={(e) => updateDbConfig({ ssl: e.target.checked })}
                          className="accent-emerald-500"
                        />
                        Enable SSL / TLS
                      </label>
                    </div>
                  </>
                )}

                {/* Test DB & Inspect Tables */}
                <div className="border-t border-slate-800 pt-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={testing}
                      onClick={() => void handleTestDb()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
                    >
                      {testing ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Zap className="h-3.5 w-3.5" />
                      )}
                      Test DB Connection ({activeEnvTab})
                    </button>

                    <button
                      type="button"
                      disabled={inspectingSchema}
                      onClick={() => void handleInspectTables()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 font-semibold text-sky-200 hover:bg-sky-500/25 disabled:opacity-50"
                    >
                      {inspectingSchema ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Table2 className="h-3.5 w-3.5" />
                      )}
                      Inspect Tables & Columns
                    </button>
                  </div>

                  {testResult && (
                    <div
                      className={`mt-2.5 rounded-lg px-3 py-2 text-xs ${
                        testResult.ok
                          ? 'border border-emerald-500/30 bg-emerald-950/40 text-emerald-300'
                          : 'border border-rose-500/30 bg-rose-950/40 text-rose-300'
                      }`}
                    >
                      {testResult.msg}
                    </div>
                  )}

                  {schemaTables.length > 0 && (
                    <div className="mt-3 max-h-60 space-y-2 overflow-y-auto rounded-xl border border-slate-800 bg-slate-950 p-3">
                      {schemaTables.map((t) => (
                        <div key={t.name} className="rounded-lg border border-slate-800 bg-slate-900/70 p-2">
                          <div className="font-mono text-xs font-bold text-emerald-300">{t.name}</div>
                          <div className="mt-1 flex flex-wrap gap-1">
                            {t.columns.map((c) => (
                              <span
                                key={c.name}
                                className="rounded bg-slate-950 px-1.5 py-0.5 font-mono text-[10px] text-slate-300 ring-1 ring-slate-800"
                              >
                                {c.isPrimaryKey ? '🔑 ' : ''}
                                {c.name}{' '}
                                <span className="text-slate-500">{c.type}</span>
                              </span>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              /* HTTP API CONNECTION CONFIG FORM */
              <div className="space-y-4 p-4">
                <div>
                  <label className="mb-1 block text-xs text-slate-400">
                    Base URL ({activeEnvTab})
                  </label>
                  <input
                    value={currentEnvCfg.baseUrl}
                    onChange={(e) => updateCurrentEnv({ baseUrl: e.target.value })}
                    placeholder="https://api.example.com"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-sky-300 outline-none focus:border-indigo-500"
                  />
                </div>

                <div>
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-300">
                      Auth & Default Headers ({activeEnvTab})
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        updateCurrentEnv({
                          headers: [
                            ...currentEnvCfg.headers,
                            { key: '', value: '', isSecret: true, enabled: true },
                          ],
                        })
                      }
                      className="inline-flex items-center gap-1 text-xs text-indigo-400 hover:text-indigo-300"
                    >
                      <Plus className="h-3.5 w-3.5" /> Add Header
                    </button>
                  </div>

                  <div className="space-y-2">
                    {currentEnvCfg.headers.map((h, idx) => {
                      const rowKey = `${activeEnvTab}_${idx}`;
                      const revealed = revealedKeys[rowKey] || !h.isSecret;
                      return (
                        <div key={idx} className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={h.enabled}
                            onChange={(e) =>
                              updateCurrentEnv({
                                headers: currentEnvCfg.headers.map((it, i) =>
                                  i === idx ? { ...it, enabled: e.target.checked } : it
                                ),
                              })
                            }
                            className="accent-indigo-500"
                          />
                          <input
                            value={h.key}
                            onChange={(e) =>
                              updateCurrentEnv({
                                headers: currentEnvCfg.headers.map((it, i) =>
                                  i === idx ? { ...it, key: e.target.value } : it
                                ),
                              })
                            }
                            placeholder="Header Key (e.g. X-API-Key)"
                            className="w-48 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100"
                          />
                          <div className="relative flex-1">
                            <input
                              type={revealed ? 'text' : 'password'}
                              value={h.value}
                              onChange={(e) =>
                                updateCurrentEnv({
                                  headers: currentEnvCfg.headers.map((it, i) =>
                                    i === idx ? { ...it, value: e.target.value } : it
                                  ),
                                })
                              }
                              placeholder="Header Value / API Key"
                              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 pr-8 font-mono text-xs text-amber-200"
                            />
                            {h.isSecret && (
                              <button
                                type="button"
                                onClick={() =>
                                  setRevealedKeys((prev) => ({ ...prev, [rowKey]: !prev[rowKey] }))
                                }
                                className="absolute right-2 top-2 text-slate-400 hover:text-slate-200"
                              >
                                {revealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                              </button>
                            )}
                          </div>
                          <label className="inline-flex items-center gap-1 text-[11px] text-slate-400">
                            <input
                              type="checkbox"
                              checked={h.isSecret}
                              onChange={(e) =>
                                updateCurrentEnv({
                                  headers: currentEnvCfg.headers.map((it, i) =>
                                    i === idx ? { ...it, isSecret: e.target.checked } : it
                                  ),
                                })
                              }
                              className="accent-amber-500"
                            />
                            Secret
                          </label>
                          <button
                            type="button"
                            onClick={() =>
                              updateCurrentEnv({
                                headers: currentEnvCfg.headers.filter((_, i) => i !== idx),
                              })
                            }
                            className="rounded p-1 text-slate-500 hover:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Quick Live Test GET */}
                <div className="border-t border-slate-800 pt-4">
                  <div className="mb-1.5 text-xs font-semibold text-slate-300">
                    Test Connection ({activeEnvTab})
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-emerald-500/15 px-2 py-1.5 font-mono text-xs font-bold text-emerald-300">
                      GET
                    </span>
                    <input
                      value={testPath}
                      onChange={(e) => setTestPath(e.target.value)}
                      placeholder="/api/v1/users?limit=1"
                      className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-xs text-slate-100"
                    />
                    <button
                      type="button"
                      disabled={testing}
                      onClick={handleTestGet}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25"
                    >
                      {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />}
                      Test GET
                    </button>
                  </div>
                  {testResult && (
                    <div
                      className={`mt-2 rounded-lg px-3 py-2 text-xs ${
                        testResult.ok
                          ? 'border border-emerald-500/30 bg-emerald-950/40 text-emerald-300'
                          : 'border border-rose-500/30 bg-rose-950/40 text-rose-300'
                      }`}
                    >
                      {testResult.msg}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
