import { useState } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Plus,
  Save,
  Shield,
  Trash2,
  Zap,
} from 'lucide-react';
import type { Connection, EnvType, HeaderEntry } from '@api-ops/shared';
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

function createEmptyDraft(): Omit<Connection, 'id' | 'createdAt' | 'updatedAt'> & { id?: string } {
  return {
    name: '',
    description: '',
    envs: {
      DEV: {
        env: 'DEV',
        baseUrl: 'http://localhost:4100',
        headers: [{ key: 'X-API-Key', value: '', isSecret: true, enabled: true }],
      },
      UAT: {
        env: 'UAT',
        baseUrl: '',
        headers: [{ key: 'X-API-Key', value: '', isSecret: true, enabled: true }],
      },
      PROD: {
        env: 'PROD',
        baseUrl: '',
        headers: [{ key: 'X-API-Key', value: '', isSecret: true, enabled: true }],
      },
    },
  };
}

export function ConnectionsPage({ connections, onRefresh }: ConnectionsPageProps) {
  const [selectedId, setSelectedId] = useState<string | 'new'>(connections[0]?.id ?? 'new');
  const [draft, setDraft] = useState(() =>
    connections[0] ? structuredClone(connections[0]) : createEmptyDraft()
  );
  const [activeEnvTab, setActiveEnvTab] = useState<EnvType>('DEV');
  const [revealedKeys, setRevealedKeys] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [testPath, setTestPath] = useState('/api/v1/users?limit=1');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null);

  const selectConnection = (conn: Connection) => {
    setSelectedId(conn.id);
    setDraft(structuredClone(conn));
    setSaveMsg(null);
    setTestResult(null);
  };

  const startNew = () => {
    setSelectedId('new');
    setDraft(createEmptyDraft());
    setSaveMsg(null);
    setTestResult(null);
  };

  const currentEnvCfg = draft.envs[activeEnvTab];

  const updateCurrentEnv = (patch: Partial<{ baseUrl: string; headers: HeaderEntry[] }>) => {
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

  const handleSave = async () => {
    if (!draft.name.trim()) return;
    setSaving(true);
    setSaveMsg(null);
    try {
      const saved = await api.saveConnection({
        id: selectedId === 'new' ? undefined : selectedId,
        name: draft.name.trim(),
        description: draft.description,
        envs: draft.envs,
      });
      await onRefresh();
      setSelectedId(saved.id);
      setDraft(structuredClone(saved));
      setSaveMsg('Saved & encrypted successfully');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm('Delete this connection and all its environment keys?')) return;
    await api.deleteConnection(id);
    await onRefresh();
    startNew();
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

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      {/* Left List */}
      <div className="flex w-72 shrink-0 flex-col border-r border-slate-800 bg-slate-900/70 p-4">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Platform Connections
          </h2>
          <button
            type="button"
            onClick={startNew}
            className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-indigo-500"
          >
            <Plus className="h-3.5 w-3.5" /> New
          </button>
        </div>

        <div className="space-y-1.5 overflow-y-auto">
          {connections.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => selectConnection(c)}
              className={`flex w-full flex-col rounded-xl border px-3 py-2.5 text-left transition ${
                selectedId === c.id
                  ? 'border-indigo-500 bg-indigo-500/15'
                  : 'border-slate-800 bg-slate-900 hover:border-slate-700'
              }`}
            >
              <div className="flex items-center gap-2">
                <KeyRound className="h-3.5 w-3.5 text-indigo-400" />
                <span className="truncate text-xs font-semibold text-slate-100">{c.name}</span>
              </div>
              <span className="mt-0.5 truncate font-mono text-[10px] text-slate-400">
                DEV: {c.envs.DEV.baseUrl || '(not set)'}
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* Right Detail Form */}
      <div className="flex-1 overflow-y-auto p-6">
        <div className="mx-auto max-w-3xl space-y-5">
          <div className="flex items-center justify-between">
            <div>
              <h1 className="text-base font-bold text-white">
                {selectedId === 'new' ? 'New Platform Connection' : draft.name}
              </h1>
              <p className="text-xs text-slate-400">
                Header API Keys are encrypted with AES-256-GCM at rest and automatically masked in all Audit Logs.
              </p>
            </div>
            <div className="flex items-center gap-2">
              {selectedId !== 'new' && (
                <button
                  type="button"
                  onClick={() => handleDelete(selectedId)}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 px-3 py-1.5 text-xs text-rose-300 hover:bg-rose-500/15"
                >
                  <Trash2 className="h-3.5 w-3.5" /> Delete
                </button>
              )}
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

          <div className="grid grid-cols-2 gap-3 rounded-2xl border border-slate-800 bg-slate-900 p-4">
            <div>
              <label className="mb-1 block text-xs text-slate-400">Connection Name</label>
              <input
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                placeholder="e.g. OutSystems HR Platform"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white outline-none focus:border-indigo-500"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-400">Description</label>
              <input
                value={draft.description}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                placeholder="Short note..."
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white outline-none focus:border-indigo-500"
              />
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
                <Shield className="h-3.5 w-3.5 text-emerald-400" /> Encrypted Storage
              </span>
            </div>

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
          </div>
        </div>
      </div>
    </div>
  );
}
