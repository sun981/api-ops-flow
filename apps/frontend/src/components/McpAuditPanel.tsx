import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Copy,
  Download,
  FileJson,
  Filter,
  Loader2,
  RefreshCw,
  Scissors,
  Search,
  Trash2,
  XCircle,
} from 'lucide-react';
import type {
  McpAuditLogDetail,
  McpAuditLogSummary,
  McpAuditStats,
  McpAuditStatus,
} from '@api-ops/shared';
import { api } from '../api/client';
import { SyntaxEditor } from './SyntaxEditor';

const PAGE_SIZE = 50;

function formatNumber(n: number): string {
  return n.toLocaleString('en-US');
}

function formatChars(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString('en-US');
}

function formatTime(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleString('th-TH', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

function tryPrettyJson(raw: string | null): string {
  if (!raw) return '';
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

const STATUS_BADGE: Record<McpAuditStatus, string> = {
  ok: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
  tool_error: 'border-rose-500/40 bg-rose-500/15 text-rose-300',
  rpc_error: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
  auth_error: 'border-red-500/50 bg-red-500/20 text-red-300',
};

interface McpAuditPanelProps {
  onStatsLoaded?: (stats: McpAuditStats) => void;
}

export function McpAuditPanel({ onStatsLoaded }: McpAuditPanelProps) {
  const [stats, setStats] = useState<McpAuditStats | null>(null);
  const [items, setItems] = useState<McpAuditLogSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [toolFilter, setToolFilter] = useState('');
  const [methodFilter, setMethodFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'' | McpAuditStatus>('');
  const [truncatedOnly, setTruncatedOnly] = useState(false);
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [showAnalytics, setShowAnalytics] = useState(true);

  // Selected detail
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<McpAuditLogDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [copiedField, setCopiedField] = useState<'args' | 'resp' | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setOffset(0);
    }, 260);
    return () => clearTimeout(t);
  }, [searchInput]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [statsRes, listRes] = await Promise.all([
        api.getMcpAuditStats({ toolName: toolFilter || undefined }),
        api.listMcpAuditLogs({
          toolName: toolFilter || undefined,
          rpcMethod: methodFilter || undefined,
          status: statusFilter || undefined,
          truncatedOnly: truncatedOnly || undefined,
          search: debouncedSearch || undefined,
          limit: PAGE_SIZE,
          offset,
        }),
      ]);
      setStats(statsRes);
      onStatsLoaded?.(statsRes);
      setItems(listRes.items);
      setTotal(listRes.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load MCP audit logs');
    } finally {
      setLoading(false);
    }
  }, [toolFilter, methodFilter, statusFilter, truncatedOnly, debouncedSearch, offset, onStatsLoaded]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (!autoRefresh) return;
    const id = setInterval(() => {
      void loadData();
    }, 5_000);
    return () => clearInterval(id);
  }, [autoRefresh, loadData]);

  const loadDetail = useCallback(async (id: string) => {
    setSelectedId(id);
    setLoadingDetail(true);
    try {
      const d = await api.getMcpAuditLogDetail(id);
      setDetail(d);
    } catch {
      setDetail(null);
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  const toolOptions = useMemo(() => {
    const names = new Set<string>();
    stats?.byTool.forEach((t) => names.add(t.toolName));
    stats?.catalogStats.topLargestTools.forEach((t) => names.add(t.name));
    return Array.from(names).sort();
  }, [stats]);

  const exportFilter = useMemo(
    () => ({
      toolName: toolFilter || undefined,
      rpcMethod: methodFilter || undefined,
      status: statusFilter || undefined,
      truncatedOnly: truncatedOnly || undefined,
      search: debouncedSearch || undefined,
    }),
    [toolFilter, methodFilter, statusFilter, truncatedOnly, debouncedSearch]
  );

  const handleClear = async () => {
    setClearing(true);
    try {
      await api.clearMcpAuditLogs();
      setConfirmClear(false);
      setSelectedId(null);
      setDetail(null);
      setOffset(0);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear logs');
    } finally {
      setClearing(false);
    }
  };

  const handleCopy = async (text: string, field: 'args' | 'resp') => {
    await navigator.clipboard.writeText(text);
    setCopiedField(field);
    setTimeout(() => setCopiedField(null), 1600);
  };

  const prettyArgs = useMemo(() => tryPrettyJson(detail?.requestArgsJson ?? null), [detail]);
  const prettyResp = useMemo(() => tryPrettyJson(detail?.responseBody ?? null), [detail]);

  const savedPercent = useMemo(() => {
    if (!detail || detail.rawResponseChars <= detail.responseChars || detail.rawResponseChars === 0) {
      return 0;
    }
    return Math.round(((detail.rawResponseChars - detail.responseChars) / detail.rawResponseChars) * 100);
  }, [detail]);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-slate-950">
      {/* Top KPI & Analytics Area (scrollable independently if needed) */}
      <div className="shrink-0 space-y-3 border-b border-slate-800 bg-slate-900/60 px-5 py-3.5">
        {/* KPI Row */}
        <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-5">
          <div className="rounded-xl border border-slate-800 bg-slate-900 px-3.5 py-2.5">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>MCP Calls Logged</span>
              <Activity className="h-3.5 w-3.5 text-indigo-400" />
            </div>
            <div className="mt-1 flex items-baseline gap-1.5">
              <span className="font-mono text-lg font-bold text-slate-50">
                {formatNumber(stats?.totalCalls ?? 0)}
              </span>
              <span className="text-[11px] text-slate-500">
                / {formatNumber(stats?.retentionMaxRows ?? 5000)} cap
              </span>
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              tools/call: {formatNumber(stats?.toolCallCount ?? 0)} · avg {stats?.avgDurationMs ?? 0}ms
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900 px-3.5 py-2.5">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>Context Sent (Total / Avg)</span>
              <BarChart3 className="h-3.5 w-3.5 text-sky-400" />
            </div>
            <div className="mt-1 flex items-baseline gap-1.5">
              <span className="font-mono text-lg font-bold text-sky-300">
                ~{formatChars(stats?.totalEstTokens ?? 0)}
              </span>
              <span className="text-[11px] text-slate-400">tokens</span>
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              avg {formatChars(stats?.avgResponseChars ?? 0)} · max {formatChars(stats?.maxResponseChars ?? 0)} chars
            </div>
          </div>

          <div className="rounded-xl border border-amber-500/30 bg-amber-950/15 px-3.5 py-2.5">
            <div className="flex items-center justify-between text-[11px] text-amber-300">
              <span>Context Truncations</span>
              <Scissors className="h-3.5 w-3.5 text-amber-400" />
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="font-mono text-lg font-bold text-amber-200">
                {formatNumber(stats?.truncatedCount ?? 0)}
              </span>
              <span className="text-[11px] text-amber-300/80">
                hard cap · {formatNumber(stats?.innerTruncatedCount ?? 0)} inner
              </span>
            </div>
            <div className="mt-0.5 text-[11px] text-slate-400">
              max raw before cap: {formatChars(stats?.maxRawResponseChars ?? 0)} chars
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900 px-3.5 py-2.5">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>Errors</span>
              <XCircle className="h-3.5 w-3.5 text-rose-400" />
            </div>
            <div className="mt-1 flex items-baseline gap-1.5">
              <span
                className={`font-mono text-lg font-bold ${
                  (stats?.errorCount ?? 0) > 0 ? 'text-rose-300' : 'text-emerald-300'
                }`}
              >
                {formatNumber(stats?.errorCount ?? 0)}
              </span>
              <span className="text-[11px] text-slate-500">
                ({stats && stats.totalCalls > 0
                  ? `${((stats.errorCount / stats.totalCalls) * 100).toFixed(1)}%`
                  : '0%'})
              </span>
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              tool_error / rpc_error / auth_error
            </div>
          </div>

          <div className="rounded-xl border border-indigo-500/30 bg-indigo-950/20 px-3.5 py-2.5">
            <div className="flex items-center justify-between text-[11px] text-indigo-300">
              <span>tools/list Upfront Cost</span>
              <FileJson className="h-3.5 w-3.5 text-indigo-400" />
            </div>
            <div className="mt-1 flex items-baseline gap-1.5">
              <span className="font-mono text-lg font-bold text-indigo-200">
                ~{formatChars(stats?.catalogStats.estSchemaTokens ?? 0)}
              </span>
              <span className="text-[11px] text-indigo-300/80">tokens</span>
            </div>
            <div className="mt-0.5 text-[11px] text-slate-400">
              {stats?.catalogStats.toolsCount ?? 0} tools · {formatChars(stats?.catalogStats.totalSchemaChars ?? 0)} chars
            </div>
          </div>
        </div>

        {/* Collapsible Per-Tool Context Breakdown & Catalog Overhead */}
        <div>
          <button
            type="button"
            onClick={() => setShowAnalytics((v) => !v)}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-300 hover:text-slate-50"
          >
            {showAnalytics ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            Context Breakdown by Tool &amp; Schema Overhead
          </button>

          {showAnalytics && stats && (
            <div className="mt-2 grid grid-cols-1 gap-3 lg:grid-cols-12">
              {/* Per-Tool Telemetry Table */}
              <div className="rounded-xl border border-slate-800 bg-slate-900 lg:col-span-8">
                <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2 text-[11px] font-semibold text-slate-300">
                  <span>Per-Tool Context Usage (คลิกที่แถวเพื่อกรอง Log)</span>
                  <span className="text-slate-500">{stats.byTool.length} tools called</span>
                </div>
                {stats.byTool.length === 0 ? (
                  <div className="px-4 py-5 text-center text-xs text-slate-500">
                    ยังไม่มีข้อมูลการเรียก MCP tool — เมื่อ AI Agent เรียก <code className="text-slate-300">POST /mcp</code> จะขึ้นสถิติที่นี่ทันที
                  </div>
                ) : (
                  <div className="max-h-44 overflow-auto">
                    <table className="w-full text-left text-[11px]">
                      <thead className="sticky top-0 bg-slate-900 text-slate-400">
                        <tr className="border-b border-slate-800">
                          <th className="px-3 py-1.5 font-semibold">Tool</th>
                          <th className="px-2 py-1.5 text-right font-semibold">Calls</th>
                          <th className="px-2 py-1.5 text-right font-semibold">Avg Sent</th>
                          <th className="px-2 py-1.5 text-right font-semibold">P95 Sent</th>
                          <th className="px-2 py-1.5 text-right font-semibold">Max Raw</th>
                          <th className="px-2 py-1.5 text-right font-semibold">Truncated</th>
                          <th className="px-2 py-1.5 text-right font-semibold">Est. Tokens</th>
                          <th className="px-2 py-1.5 text-right font-semibold">Avg ms</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {stats.byTool.map((row) => {
                          const active = toolFilter === row.toolName;
                          return (
                            <tr
                              key={row.toolName}
                              onClick={() => {
                                setToolFilter(active ? '' : row.toolName);
                                setOffset(0);
                              }}
                              className={`cursor-pointer transition ${
                                active ? 'bg-indigo-600/25' : 'hover:bg-slate-800/70'
                              }`}
                            >
                              <td className="px-3 py-1.5 font-mono text-sky-300">
                                {row.toolName}
                                {row.errorCount > 0 && (
                                  <span className="ml-1.5 rounded bg-rose-500/20 px-1 py-0.5 text-[10px] text-rose-300">
                                    {row.errorCount} err
                                  </span>
                                )}
                              </td>
                              <td className="px-2 py-1.5 text-right font-mono text-slate-200">
                                {row.callCount}
                              </td>
                              <td className="px-2 py-1.5 text-right font-mono text-slate-300">
                                {formatChars(row.avgResponseChars)}
                              </td>
                              <td className="px-2 py-1.5 text-right font-mono text-slate-300">
                                {formatChars(row.p95ResponseChars)}
                              </td>
                              <td
                                className={`px-2 py-1.5 text-right font-mono ${
                                  row.maxRawResponseChars > 36_000
                                    ? 'font-bold text-amber-300'
                                    : 'text-slate-400'
                                }`}
                              >
                                {formatChars(row.maxRawResponseChars)}
                              </td>
                              <td className="px-2 py-1.5 text-right font-mono">
                                {row.truncatedCount > 0 || row.innerTruncatedCount > 0 ? (
                                  <span className="text-amber-300">
                                    {row.truncatedCount}
                                    {row.innerTruncatedCount > 0 ? ` (+${row.innerTruncatedCount} in)` : ''}
                                  </span>
                                ) : (
                                  <span className="text-slate-600">0</span>
                                )}
                              </td>
                              <td className="px-2 py-1.5 text-right font-mono font-semibold text-indigo-300">
                                ~{formatChars(row.totalEstTokens)}
                              </td>
                              <td className="px-2 py-1.5 text-right font-mono text-slate-400">
                                {row.avgDurationMs}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Upfront Catalog Schema Overhead */}
              <div className="rounded-xl border border-slate-800 bg-slate-900 lg:col-span-4">
                <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2 text-[11px] font-semibold text-slate-300">
                  <span>Largest Tool Schemas (tools/list)</span>
                  <span className="font-mono text-indigo-300">
                    ~{formatChars(stats.catalogStats.estSchemaTokens)} tok
                  </span>
                </div>
                <div className="max-h-44 space-y-1.5 overflow-auto p-2.5 text-[11px]">
                  {stats.catalogStats.topLargestTools.map((t) => {
                    const maxChars = stats.catalogStats.topLargestTools[0]?.schemaChars || 1;
                    const pct = Math.max(6, Math.round((t.schemaChars / maxChars) * 100));
                    return (
                      <div key={t.name} className="space-y-0.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate font-mono text-slate-300">{t.name}</span>
                          <span className="shrink-0 font-mono text-slate-400">
                            {formatChars(t.schemaChars)} ch (~{t.estTokens}t)
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                          <div
                            className="h-full rounded-full bg-indigo-500/80"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Filter & Export Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="ค้นหา tool / workflowId / payload..."
                className="w-56 rounded-lg border border-slate-700 bg-slate-950 py-1.5 pl-8 pr-2.5 text-xs text-slate-200 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <select
              value={toolFilter}
              onChange={(e) => {
                setToolFilter(e.target.value);
                setOffset(0);
              }}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
            >
              <option value="">All Tools</option>
              {toolOptions.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>

            <select
              value={methodFilter}
              onChange={(e) => {
                setMethodFilter(e.target.value);
                setOffset(0);
              }}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
            >
              <option value="">All RPC Methods</option>
              <option value="tools/call">tools/call</option>
              <option value="tools/list">tools/list</option>
              <option value="initialize">initialize</option>
            </select>

            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as '' | McpAuditStatus);
                setOffset(0);
              }}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
            >
              <option value="">All Status</option>
              <option value="ok">ok</option>
              <option value="tool_error">tool_error</option>
              <option value="rpc_error">rpc_error</option>
              <option value="auth_error">auth_error</option>
            </select>

            <button
              type="button"
              onClick={() => {
                setTruncatedOnly((v) => !v);
                setOffset(0);
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                truncatedOnly
                  ? 'border-amber-500/60 bg-amber-500/20 text-amber-200'
                  : 'border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200'
              }`}
            >
              <Filter className="h-3.5 w-3.5" />
              Truncated Only
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <a
              href={api.getMcpAuditExportUrl(exportFilter, 'jsonl')}
              download
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-2.5 py-1.5 text-xs font-semibold text-indigo-200 hover:bg-indigo-500/25"
            >
              <Download className="h-3.5 w-3.5" />
              Export JSONL
            </a>
            <a
              href={api.getMcpAuditExportUrl(exportFilter, 'csv')}
              download
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
            >
              <Download className="h-3.5 w-3.5" />
              CSV
            </a>
            <button
              type="button"
              onClick={() => setAutoRefresh((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                autoRefresh
                  ? 'border-emerald-500/50 bg-emerald-500/20 text-emerald-200'
                  : 'border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700'
              }`}
              title="Auto-refresh every 5 seconds"
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  autoRefresh ? 'animate-pulse bg-emerald-400' : 'bg-slate-500'
                }`}
              />
              {autoRefresh ? 'Live 5s' : 'Auto 5s'}
            </button>
            <button
              type="button"
              onClick={() => void loadData()}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
            {confirmClear ? (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={clearing}
                  onClick={() => void handleClear()}
                  className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1.5 text-xs font-bold text-white hover:bg-rose-500 disabled:opacity-50"
                >
                  {clearing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Confirm Clear'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  className="rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-xs text-slate-300"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-300 hover:bg-rose-500/20"
                title="Clear all MCP audit logs (Admin)"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      {error && (
        <div className="mx-5 mt-3 rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* Master-Detail Split Area */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Call Log List */}
        <div
          className={`flex min-h-0 flex-col border-r border-slate-800 ${
            selectedId ? 'w-1/2 xl:w-[54%]' : 'flex-1'
          }`}
        >
          <div className="flex-1 overflow-auto">
            {loading && items.length === 0 ? (
              <div className="flex h-48 items-center justify-center gap-2 text-xs text-slate-400">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading MCP audit logs...
              </div>
            ) : items.length === 0 ? (
              <div className="flex h-48 flex-col items-center justify-center gap-1.5 px-6 text-center text-xs text-slate-500">
                <Activity className="h-6 w-6 text-slate-600" />
                <div className="font-medium text-slate-300">ไม่พบ MCP Audit Log ตามเงื่อนไขที่เลือก</div>
                <div>ทุกการเรียก `POST /mcp` (initialize, tools/list, tools/call, errors) จะถูกบันทึกอัตโนมัติพร้อมขนาด context</div>
              </div>
            ) : (
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 z-10 border-b border-slate-800 bg-slate-900 text-[11px] text-slate-400">
                  <tr>
                    <th className="px-3 py-2 font-semibold">Time</th>
                    <th className="px-2.5 py-2 font-semibold">Method / Tool</th>
                    <th className="px-2 py-2 font-semibold">Status</th>
                    <th className="px-2 py-2 text-right font-semibold">Raw → Sent</th>
                    <th className="px-2 py-2 text-right font-semibold">~Tokens</th>
                    <th className="px-2 py-2 text-right font-semibold">ms</th>
                    <th className="px-2.5 py-2 font-semibold">Context Flags</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {items.map((row) => {
                    const isSelected = selectedId === row.id;
                    const bloated = row.rawResponseChars > row.responseChars;
                    return (
                      <tr
                        key={row.id}
                        onClick={() => void loadDetail(row.id)}
                        className={`cursor-pointer transition ${
                          isSelected ? 'bg-indigo-600/20' : 'hover:bg-slate-900/90'
                        }`}
                      >
                        <td className="whitespace-nowrap px-3 py-2 font-mono text-[11px] text-slate-400">
                          {formatTime(row.createdAt)}
                        </td>
                        <td className="px-2.5 py-2">
                          <div className="font-mono text-xs font-semibold text-sky-300">
                            {row.toolName ?? row.rpcMethod}
                          </div>
                          {row.toolName && (
                            <div className="text-[10px] text-slate-500">
                              {row.rpcMethod}
                              {row.workflowId ? ` · ${row.workflowId}` : ''}
                              {row.executionId ? ` · ${row.executionId}` : ''}
                            </div>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-2 py-2">
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                              STATUS_BADGE[row.status]
                            }`}
                          >
                            {row.status}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-2 py-2 text-right font-mono text-[11px]">
                          {bloated ? (
                            <span>
                              <span className="text-amber-300">{formatChars(row.rawResponseChars)}</span>
                              <span className="text-slate-500"> → </span>
                              <span className="text-slate-200">{formatChars(row.responseChars)}</span>
                            </span>
                          ) : (
                            <span className="text-slate-300">{formatChars(row.responseChars)}</span>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-2 py-2 text-right font-mono text-[11px] text-indigo-300">
                          ~{formatChars(row.estResponseTokens)}
                        </td>
                        <td className="whitespace-nowrap px-2 py-2 text-right font-mono text-[11px] text-slate-400">
                          {row.durationMs}
                        </td>
                        <td className="px-2.5 py-2">
                          <div className="flex flex-wrap items-center gap-1">
                            {row.wasTruncated && (
                              <span className="rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-300">
                                CAP:{row.capStage}
                              </span>
                            )}
                            {row.innerTruncated && (
                              <span className="rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] text-sky-300">
                                INNER
                              </span>
                            )}
                            {!row.wasTruncated && !row.innerTruncated && (
                              <span className="text-[10px] text-slate-600">—</span>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          {/* Pagination Footer */}
          <div className="flex shrink-0 items-center justify-between border-t border-slate-800 bg-slate-900 px-4 py-2 text-xs text-slate-400">
            <span>
              แสดง {total === 0 ? 0 : offset + 1}–{Math.min(offset + PAGE_SIZE, total)} จาก{' '}
              <strong className="text-slate-200">{formatNumber(total)}</strong> รายการ
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={offset === 0}
                onClick={() => setOffset((o) => Math.max(0, o - PAGE_SIZE))}
                className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-200 hover:bg-slate-700 disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" /> Prev
              </button>
              <button
                type="button"
                disabled={offset + PAGE_SIZE >= total}
                onClick={() => setOffset((o) => o + PAGE_SIZE)}
                className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-200 hover:bg-slate-700 disabled:opacity-40"
              >
                Next <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Right Detail Inspector */}
        {selectedId && (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-slate-900/40">
            <div className="flex shrink-0 items-center justify-between border-b border-slate-800 bg-slate-900 px-4 py-2.5">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="truncate font-mono text-sm font-bold text-slate-50">
                    {detail?.toolName ?? detail?.rpcMethod ?? selectedId}
                  </span>
                  {detail && (
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                        STATUS_BADGE[detail.status]
                      }`}
                    >
                      {detail.status} ({detail.httpStatus})
                    </span>
                  )}
                </div>
                {detail && (
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-400">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3 w-3" /> {formatTime(detail.createdAt)} · {detail.durationMs}ms
                    </span>
                    {detail.clientInfo && <span className="truncate">client: {detail.clientInfo}</span>}
                    {detail.workflowId && <span className="font-mono text-sky-300">{detail.workflowId}</span>}
                    {detail.executionId && <span className="font-mono text-emerald-300">{detail.executionId}</span>}
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  setSelectedId(null);
                  setDetail(null);
                }}
                className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-700"
              >
                ปิด ✕
              </button>
            </div>

            {loadingDetail ? (
              <div className="flex flex-1 items-center justify-center gap-2 text-xs text-slate-400">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading payload...
              </div>
            ) : !detail ? (
              <div className="p-6 text-xs text-slate-400">ไม่สามารถโหลดรายละเอียดรายการนี้ได้</div>
            ) : (
              <div className="flex-1 space-y-4 overflow-y-auto p-4">
                {/* Context Telemetry Breakdown */}
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div className="rounded-lg border border-slate-800 bg-slate-900 p-2.5 text-xs">
                    <div className="text-[10px] text-slate-400">Request Args</div>
                    <div className="mt-0.5 font-mono font-bold text-slate-200">
                      {formatNumber(detail.requestChars)} ch
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-900 p-2.5 text-xs">
                    <div className="text-[10px] text-slate-400">Raw Output (before cap)</div>
                    <div
                      className={`mt-0.5 font-mono font-bold ${
                        detail.wasTruncated ? 'text-amber-300' : 'text-slate-200'
                      }`}
                    >
                      {formatNumber(detail.rawResponseChars)} ch
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-900 p-2.5 text-xs">
                    <div className="text-[10px] text-slate-400">Sent to LLM</div>
                    <div className="mt-0.5 font-mono font-bold text-sky-300">
                      {formatNumber(detail.responseChars)} ch
                      {savedPercent > 0 && (
                        <span className="ml-1 text-[10px] text-emerald-300">(-{savedPercent}%)</span>
                      )}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-900 p-2.5 text-xs">
                    <div className="text-[10px] text-slate-400">Est. Tokens / Cap</div>
                    <div className="mt-0.5 font-mono font-bold text-indigo-300">
                      ~{formatNumber(detail.estResponseTokens)} · {detail.capStage}
                    </div>
                  </div>
                </div>

                {(detail.wasTruncated || detail.innerTruncated) && (
                  <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-950/25 px-3 py-2 text-xs text-amber-200">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                    <div>
                      {detail.wasTruncated && (
                        <div>
                          <strong>Outer Cap Triggered ({detail.capStage}):</strong> Raw output (
                          {formatNumber(detail.rawResponseChars)} chars) เกินเพดาน 36,000 chars จึงถูกย่อเหลือ{' '}
                          {formatNumber(detail.responseChars)} chars
                        </div>
                      )}
                      {detail.innerTruncated && (
                        <div>
                          <strong>Inner Compactor Active:</strong> มีฟิลด์หรืออาเรย์บางส่วนถูกตัดย่อโดย per-tool
                          compactor ก่อนส่งกลับ (สังเกต <code>_truncated</code> / <code>_omitted</code> ใน JSON)
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {detail.errorMessage && (
                  <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 font-mono text-xs text-rose-200">
                    {detail.errorMessage}
                  </div>
                )}

                {/* Request Arguments */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-200">
                      Request Arguments (Sanitized — Secrets &amp; Base64 Redacted)
                    </span>
                    {prettyArgs && (
                      <button
                        type="button"
                        onClick={() => void handleCopy(prettyArgs, 'args')}
                        className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-700"
                      >
                        {copiedField === 'args' ? (
                          <Check className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        {copiedField === 'args' ? 'Copied' : 'Copy'}
                      </button>
                    )}
                  </div>
                  <div className="overflow-hidden rounded-lg border border-slate-800">
                    <SyntaxEditor
                      value={prettyArgs || '// (no arguments)'}
                      onChange={() => {}}
                      language="json"
                      readOnly
                      height="170px"
                    />
                  </div>
                </div>

                {/* Response Body Sent to LLM */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-200">
                      Response Returned to LLM ({formatNumber(detail.responseChars)} chars)
                    </span>
                    {prettyResp && (
                      <button
                        type="button"
                        onClick={() => void handleCopy(prettyResp, 'resp')}
                        className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-700"
                      >
                        {copiedField === 'resp' ? (
                          <Check className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        {copiedField === 'resp' ? 'Copied' : 'Copy'}
                      </button>
                    )}
                  </div>
                  <div className="overflow-hidden rounded-lg border border-slate-800">
                    <SyntaxEditor
                      value={prettyResp || '// (empty response)'}
                      onChange={() => {}}
                      language="json"
                      readOnly
                      height="340px"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
