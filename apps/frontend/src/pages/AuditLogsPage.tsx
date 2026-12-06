import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  Download,
  Edit3,
  Eye,
  FastForward,
  FolderOpen,
  History,
  Layers,
  Loader2,
  RefreshCw,
  RotateCcw,
  User,
  X,
  XCircle,
} from 'lucide-react';
import type {
  ExecutionDetail,
  ExecutionItemLog,
  ExecutionSummary,
  ItemStatus,
  Project,
  WikiHttpMethod,
} from '@api-ops/shared';

/** Rows per page of item logs (server max is 1000). */
const AUDIT_ITEM_PAGE_SIZE = 500;
const AUDIT_ITEM_RELOAD_CHUNK = 1000;

interface AuditItemsMeta {
  executionId: string;
  total: number;
  totalAll: number;
  statusCounts: Partial<Record<ItemStatus, number>>;
  statusFilter: 'all' | 'failed';
  loading: boolean;
  error: string | null;
}
import { api } from '../api/client';
import { getProjectColorStyle } from '../components/ProjectManagerModal';
import { SyntaxEditor } from '../components/SyntaxEditor';
import { VirtualTable } from '../components/VirtualTable';
import type { SaveToWikiPrefill } from '../components/WikiQuickModal';

interface AuditLogsPageProps {
  projects?: Project[];
  initialProjectFilter?: string;
  onRetryFailedFromAudit: (execution: ExecutionDetail) => void;
  onResumeIncompleteFromAudit?: (execution: ExecutionDetail) => void;
  onSaveItemToWiki?: (prefill: SaveToWikiPrefill) => void;
}

export function AuditLogsPage({
  projects = [],
  initialProjectFilter = '',
  onRetryFailedFromAudit,
  onResumeIncompleteFromAudit,
  onSaveItemToWiki,
}: AuditLogsPageProps) {
  const [executions, setExecutions] = useState<ExecutionSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Slim detail (no item logs / output blobs); item logs are paged into `items`.
  const [detail, setDetail] = useState<ExecutionDetail | null>(null);
  const [items, setItems] = useState<ExecutionItemLog[]>([]);
  const [itemsMeta, setItemsMeta] = useState<AuditItemsMeta | null>(null);
  const itemsSeqRef = useRef(0);
  const [envFilter, setEnvFilter] = useState('');
  const [projectFilter, setProjectFilter] = useState(
    initialProjectFilter === '__all__' ? '' : initialProjectFilter
  );
  const [loading, setLoading] = useState(false);
  const [inspectItem, setInspectItem] = useState<ExecutionItemLog | null>(null);
  const [inspectStepIdx, setInspectStepIdx] = useState(0);
  const [editingItem, setEditingItem] = useState<ExecutionItemLog | null>(null);
  const [editJson, setEditJson] = useState('');
  const [editReason, setEditReason] = useState('');

  const projectById = new Map(projects.map((p) => [p.id, p]));

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const filters: { env?: string; projectId?: string } = {};
      if (envFilter) filters.env = envFilter;
      if (projectFilter) filters.projectId = projectFilter;
      const list = await api.listExecutions(
        Object.keys(filters).length > 0 ? filters : undefined
      );
      setExecutions(list);
      setSelectedId((prev) => {
        if (prev && list.some((ex) => ex.id === prev)) return prev;
        return list[0]?.id ?? null;
      });
    } finally {
      setLoading(false);
    }
  }, [envFilter, projectFilter]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  /**
   * Load item logs for `executionId`: `count` rows starting at `offset` (fetched in server-sized chunks).
   * offset 0 replaces the list; offset > 0 appends. Stale responses (selection/filter changed) are dropped.
   */
  const loadItems = useCallback(
    async (executionId: string, statusFilter: 'all' | 'failed', offset: number, count: number) => {
      const seq = ++itemsSeqRef.current;
      setItemsMeta((prev) =>
        prev && prev.executionId === executionId
          ? { ...prev, statusFilter, loading: true, error: null }
          : {
              executionId,
              total: 0,
              totalAll: 0,
              statusCounts: {},
              statusFilter,
              loading: true,
              error: null,
            }
      );
      try {
        const fetched: ExecutionItemLog[] = [];
        let page: Awaited<ReturnType<typeof api.listExecutionItems>> | null = null;
        while (fetched.length < count) {
          page = await api.listExecutionItems(executionId, {
            offset: offset + fetched.length,
            limit: Math.min(AUDIT_ITEM_RELOAD_CHUNK, count - fetched.length),
            ...(statusFilter === 'failed' ? { status: 'failed' as const } : {}),
          });
          if (seq !== itemsSeqRef.current) return;
          fetched.push(...page.items);
          if (page.items.length === 0 || offset + fetched.length >= page.total) break;
        }
        if (!page) return;
        const last = page;
        setItems((prev) => {
          if (offset === 0) return fetched;
          const seen = new Set(prev.map((i) => i.id));
          return [...prev, ...fetched.filter((i) => !seen.has(i.id))];
        });
        setItemsMeta({
          executionId,
          total: last.total,
          totalAll: last.totalAll,
          statusCounts: last.statusCounts,
          statusFilter,
          loading: false,
          error: null,
        });
      } catch (err) {
        if (seq !== itemsSeqRef.current) return;
        setItemsMeta((prev) =>
          prev
            ? { ...prev, loading: false, error: err instanceof Error ? err.message : 'Failed to load item logs' }
            : prev
        );
      }
    },
    []
  );

  useEffect(() => {
    itemsSeqRef.current += 1;
    setItems([]);
    setItemsMeta(null);
    if (!selectedId) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    void api
      .getExecutionDetail(selectedId, { items: 'none', outputs: 'none' })
      .then((d) => {
        if (!cancelled) setDetail(d);
      });
    void loadItems(selectedId, 'all', 0, AUDIT_ITEM_PAGE_SIZE);
    return () => {
      cancelled = true;
    };
  }, [selectedId, loadItems]);

  const handleSaveFix = async () => {
    if (!editingItem || !detail) return;
    const parsed = JSON.parse(editJson);
    await api.patchExecutionItem(detail.id, editingItem.id, {
      mappedPayload: parsed,
      ...(editReason.trim() ? { reason: editReason.trim() } : {}),
    });
    const refreshed = await api.getExecutionDetail(detail.id, { items: 'none', outputs: 'none' });
    setDetail(refreshed);
    // Reload the rows already on screen so the patched row shows its new payload + patch history.
    await loadItems(
      detail.id,
      itemsMeta?.statusFilter ?? 'all',
      0,
      Math.max(items.length, AUDIT_ITEM_PAGE_SIZE)
    );
    setEditingItem(null);
    setEditReason('');
  };

  const activeStep =
    inspectItem?.steps && inspectItem.steps.length > 0
      ? inspectItem.steps[Math.min(inspectStepIdx, inspectItem.steps.length - 1)]
      : null;

  const tableHeader = (
    <thead className="sticky top-0 z-10 bg-slate-950 text-[10px] uppercase text-slate-400">
      <tr>
        <th className="px-3 py-2">#</th>
        <th className="px-3 py-2">Status</th>
        <th className="px-3 py-2">HTTP</th>
        <th className="px-3 py-2">Endpoint</th>
        <th className="px-3 py-2">Mapped Payload</th>
        <th className="px-3 py-2">Response / Error</th>
        <th className="sticky right-0 bg-slate-950 px-3 py-2 text-right">Actions</th>
      </tr>
    </thead>
  );

  const renderItemRow = (item: ExecutionItemLog) => (
    <tr key={item.id} className="border-b border-slate-800 hover:bg-slate-800/50">
      <td className="px-3 py-2 font-mono text-slate-400">{item.itemIndex + 1}</td>
      <td className="px-3 py-2">
        {item.status === 'success' ? (
          <span className="inline-flex items-center gap-1 text-emerald-400">
            <CheckCircle2 className="h-3.5 w-3.5" /> OK
          </span>
        ) : item.status === 'stopped' ? (
          <span className="inline-flex items-center gap-1 text-amber-400">
            <XCircle className="h-3.5 w-3.5" /> Stopped
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-rose-400">
            <XCircle className="h-3.5 w-3.5" /> Failed
          </span>
        )}
      </td>
      <td className="px-3 py-2 font-mono whitespace-nowrap">
        {item.httpStatus === 0 ? 'DRY' : (item.httpStatus ?? 'ERR')} ({item.durationMs}ms)
        {item.steps && item.steps.length > 1 && (
          <span className="ml-1 inline-flex items-center gap-0.5 rounded bg-indigo-500/20 px-1 py-0.2 text-[9px] font-semibold text-indigo-300">
            <Layers className="h-2.5 w-2.5" /> {item.steps.length}
          </span>
        )}
      </td>
      <td className="max-w-[220px] truncate px-3 py-2 font-mono text-[11px] text-slate-300">
        {item.httpMethod} {item.requestUrl}
      </td>
      <td className="max-w-[240px] truncate px-3 py-2 font-mono text-[11px] text-slate-400">
        {JSON.stringify(item.mappedPayload)}
      </td>
      <td className="max-w-[240px] truncate px-3 py-2 text-[11px]">
        {item.errorMessage ? (
          <span className="text-rose-300">{item.errorMessage}</span>
        ) : (
          <span className="font-mono text-emerald-300">
            {JSON.stringify(item.responseBody)}
          </span>
        )}
      </td>
      <td className="sticky right-0 bg-slate-900/95 px-3 py-2 text-right shadow-[-8px_0_12px_-6px_rgba(0,0,0,0.6)]">
        <div className="inline-flex gap-1">
          <button
            type="button"
            onClick={() => {
              setInspectItem(item);
              setInspectStepIdx(0);
            }}
            className="rounded border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
          >
            <Eye className="inline h-3 w-3" /> Inspect
          </button>
          {item.status === 'failed' && (
            <button
              type="button"
              onClick={() => {
                setEditingItem(item);
                setEditJson(JSON.stringify(item.mappedPayload ?? {}, null, 2));
              }}
              className="rounded border border-amber-500/40 bg-amber-500/15 px-2 py-1 text-[11px] text-amber-200 hover:bg-amber-500/25"
            >
              <Edit3 className="inline h-3 w-3" /> Fix
            </button>
          )}
        </div>
      </td>
    </tr>
  );

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      {/* Left History List */}
      <div className="flex w-96 shrink-0 flex-col border-r border-slate-800 bg-slate-900/70">
        <div className="space-y-2 border-b border-slate-800 px-4 py-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-300">
              <History className="h-4 w-4 text-indigo-400" />
              Permanent Audit Logs
            </div>
            <button
              type="button"
              onClick={() => void loadList()}
              className="rounded-lg border border-slate-700 p-1 text-slate-300 hover:bg-slate-800"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
          <div className="flex items-center gap-1.5">
            <select
              value={projectFilter}
              onChange={(e) => setProjectFilter(e.target.value)}
              className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-200"
            >
              <option value="">All Projects</option>
              <option value="__unassigned__">Unassigned</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <select
              value={envFilter}
              onChange={(e) => setEnvFilter(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-200"
            >
              <option value="">All Envs</option>
              <option value="DEV">DEV</option>
              <option value="UAT">UAT</option>
              <option value="PROD">PROD</option>
            </select>
          </div>
        </div>

        <div className="flex-1 space-y-1.5 overflow-y-auto p-3">
          {executions.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">
              No execution logs recorded yet.
            </div>
          ) : (
            executions.map((ex) => {
              const proj = ex.projectId ? projectById.get(ex.projectId) : undefined;
              const projStyle = proj ? getProjectColorStyle(proj.color) : null;
              return (
              <button
                key={ex.id}
                type="button"
                onClick={() => setSelectedId(ex.id)}
                className={`flex w-full flex-col gap-1 rounded-xl border px-3 py-2.5 text-left transition ${
                  selectedId === ex.id
                    ? 'border-indigo-500 bg-indigo-500/15'
                    : 'border-slate-800 bg-slate-900 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-semibold text-slate-50">
                    {ex.workflowName}
                  </span>
                  <div className="flex shrink-0 items-center gap-1">
                    {proj && projStyle && (
                      <span
                        className={`inline-flex max-w-[110px] items-center gap-1 truncate rounded border px-1.5 py-0.2 text-[9px] font-semibold ${projStyle.badge}`}
                      >
                        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${projStyle.dot}`} />
                        <span className="truncate">{proj.name}</span>
                      </span>
                    )}
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                        ex.env === 'PROD'
                          ? 'bg-rose-500/20 text-rose-300'
                          : ex.env === 'UAT'
                            ? 'bg-amber-500/20 text-amber-300'
                            : 'bg-emerald-500/20 text-emerald-300'
                      }`}
                    >
                      {ex.env}
                    </span>
                  </div>
                </div>
                <div className="flex items-center justify-between text-[11px] text-slate-400">
                  <span>
                    {ex.mode} · <span className="text-emerald-400">{ex.successCount} OK</span> /{' '}
                    <span className="text-rose-400">{ex.failedCount} Fail</span>
                  </span>
                  <span className="text-[10px]">{new Date(ex.startedAt).toLocaleString()}</span>
                </div>
                {(ex.triggeredBy || ex.triggerType) && (
                  <div className="flex items-center gap-1.5 text-[10px] text-slate-500">
                    <User className="h-2.5 w-2.5" />
                    <span>{ex.triggeredBy || 'human'}</span>
                    <span>·</span>
                    <span className="uppercase">{ex.triggerType || 'manual'}</span>
                  </div>
                )}
              </button>
              );
            })
          )}
        </div>
      </div>

      {/* Right Detail */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-slate-950">
        {!detail ? (
          <div className="flex flex-1 items-center justify-center text-xs text-slate-500">
            Select an execution from the left to inspect its permanent Request/Response audit log.
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900 px-5 py-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-sm font-bold text-slate-50">{detail.workflowName}</h2>
                  <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-slate-300">
                    {detail.id}
                  </span>
                  <span
                    className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                      detail.env === 'PROD'
                        ? 'bg-rose-500/20 text-rose-300'
                        : detail.env === 'UAT'
                          ? 'bg-amber-500/20 text-amber-300'
                          : 'bg-emerald-500/20 text-emerald-300'
                    }`}
                  >
                    {detail.env}
                  </span>
                  {detail.triggeredBy && (
                    <span className="inline-flex items-center gap-1 rounded bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300">
                      <User className="h-2.5 w-2.5 text-indigo-400" />
                      {detail.triggeredBy} ({detail.triggerType || 'manual'})
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-xs text-slate-400">
                  Started: {new Date(detail.startedAt).toLocaleString()} · Mode: {detail.mode} · Total:{' '}
                  {detail.totalItems} ({detail.successCount} success, {detail.failedCount} failed
                  {detail.skippedCount > 0 ? `, ${detail.skippedCount} skipped` : ''})
                </p>
              </div>

              <div className="flex items-center gap-2">
                {onResumeIncompleteFromAudit &&
                  (detail.status === 'stopped' || detail.status === 'failed') && (
                    <button
                      type="button"
                      onClick={() => onResumeIncompleteFromAudit(detail)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/50 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25"
                    >
                      <FastForward className="h-3.5 w-3.5" />
                      Resume Remaining
                    </button>
                  )}
                {detail.failedCount > 0 && (
                  <button
                    type="button"
                    onClick={() => onRetryFailedFromAudit(detail)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Retry Failed ({detail.failedCount})
                  </button>
                )}
                {(() => {
                  const exportFiles: Array<{ label: string; fileName: string }> = [];
                  const seen = new Set<string>();
                  for (const nr of detail.nodeRuns ?? []) {
                    // Detail is loaded with outputs=none; export nodes' scalar fields survive in outputPreview.
                    const exportOut = nr.output ?? nr.outputPreview;
                    if (nr.nodeType === 'export_excel' && exportOut && typeof exportOut === 'object') {
                      const out = exportOut as { fileName?: unknown; _dryRun?: unknown };
                      if (!out._dryRun && typeof out.fileName === 'string' && out.fileName && !seen.has(out.fileName)) {
                        seen.add(out.fileName);
                        exportFiles.push({ label: nr.nodeLabel || out.fileName, fileName: out.fileName });
                      }
                    }
                  }
                  if (detail.exportFileName && !seen.has(detail.exportFileName)) {
                    exportFiles.push({ label: detail.exportFileName, fileName: detail.exportFileName });
                  }
                  return exportFiles.map((ef) => (
                    <div key={ef.fileName} className="inline-flex items-center gap-1">
                      <a
                        href={api.getExportDownloadUrl(detail.id, undefined, ef.fileName)}
                        title={ef.fileName}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25"
                      >
                        <Download className="h-3.5 w-3.5 text-emerald-400" />
                        {ef.fileName}
                      </a>
                      <button
                        type="button"
                        title={`เปิดโฟลเดอร์และคัดลอก Path ของ ${ef.fileName}`}
                        onClick={() => {
                          void api
                            .revealExportFile(detail.id, ef.fileName)
                            .then((r) => {
                              void navigator.clipboard?.writeText(r.folder).catch(() => {});
                            })
                            .catch(() => {});
                        }}
                        className="inline-flex items-center justify-center rounded-lg border border-amber-500/40 bg-amber-500/15 p-1.5 text-amber-200 hover:bg-amber-500/25"
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ));
                })()}
                {(itemsMeta?.totalAll ?? 0) > 0 && (
                  <>
                    <a
                      href={api.getExportDownloadUrl(detail.id, 'xlsx')}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
                    >
                      <Download className="h-3.5 w-3.5 text-emerald-400" />
                      Logs (.xlsx)
                    </a>
                    <a
                      href={api.getExportDownloadUrl(detail.id, 'csv')}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
                    >
                      <Download className="h-3.5 w-3.5 text-sky-400" />
                      Logs (.csv)
                    </a>
                  </>
                )}
              </div>
            </div>

            {itemsMeta && (
              <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-800 px-4 py-2 text-xs text-slate-400">
                <div className="flex rounded-lg border border-slate-800 bg-slate-950 p-0.5">
                  {(['all', 'failed'] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      disabled={itemsMeta.loading}
                      onClick={() => void loadItems(itemsMeta.executionId, f, 0, AUDIT_ITEM_PAGE_SIZE)}
                      className={`rounded-md px-2.5 py-0.5 font-medium transition disabled:opacity-60 ${
                        itemsMeta.statusFilter === f
                          ? f === 'failed'
                            ? 'bg-rose-600 text-white'
                            : 'bg-slate-700 text-slate-50'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {f === 'all'
                        ? `All (${itemsMeta.totalAll.toLocaleString()})`
                        : `Failed (${(itemsMeta.statusCounts.failed ?? 0).toLocaleString()})`}
                    </button>
                  ))}
                </div>
                <span>
                  แสดง {items.length.toLocaleString()} จาก {itemsMeta.total.toLocaleString()} แถว
                </span>
                {itemsMeta.loading && <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />}
                {itemsMeta.error && <span className="text-rose-300">{itemsMeta.error}</span>}
                {itemsMeta.total > items.length && (
                  <button
                    type="button"
                    disabled={itemsMeta.loading}
                    onClick={() =>
                      void loadItems(
                        itemsMeta.executionId,
                        itemsMeta.statusFilter,
                        items.length,
                        AUDIT_ITEM_PAGE_SIZE
                      )
                    }
                    className="ml-auto inline-flex items-center gap-1 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-2.5 py-1 font-medium text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-60"
                  >
                    โหลดเพิ่ม ({(itemsMeta.total - items.length).toLocaleString()} แถวที่เหลือ)
                  </button>
                )}
              </div>
            )}

            <div className="min-h-0 flex-1 overflow-auto p-4">
              {items.length === 0 && itemsMeta && !itemsMeta.loading ? (
                <div className="py-10 text-center text-xs text-slate-500">
                  {itemsMeta.statusFilter === 'failed'
                    ? 'ไม่มีแถวที่ failed ใน execution นี้'
                    : 'ไม่มี item logs ใน execution นี้'}
                </div>
              ) : items.length > 100 ? (
                <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900">
                  <VirtualTable
                    items={items}
                    rowHeight={38}
                    maxHeight={600}
                    colSpan={7}
                    header={tableHeader}
                    renderRow={(it) => renderItemRow(it)}
                    tableClassName="w-full text-left text-xs"
                  />
                </div>
              ) : (
                <table className="w-full overflow-hidden rounded-xl border border-slate-800 bg-slate-900 text-left text-xs">
                  {tableHeader}
                  <tbody>{items.map((item) => renderItemRow(item))}</tbody>
                </table>
              )}
            </div>
          </>
        )}
      </div>

      {/* Inspect Modal with Multi-Step Timeline */}
      {inspectItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--modal-backdrop)] p-4">
          <div className="flex max-h-[85vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900">
            <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3 text-xs font-semibold">
              <span>
                Row #{inspectItem.itemIndex + 1} ·{' '}
                {activeStep
                  ? `${activeStep.nodeLabel} (${activeStep.httpMethod} ${activeStep.requestUrl})`
                  : `${inspectItem.httpMethod} ${inspectItem.requestUrl}`}
              </span>
              <div className="flex items-center gap-2">
                {onSaveItemToWiki && (activeStep?.httpMethod || inspectItem.httpMethod) && (
                  <button
                    type="button"
                    onClick={() => {
                      const method = ((activeStep?.httpMethod ??
                        inspectItem.httpMethod ??
                        'POST') as string).toUpperCase() as WikiHttpMethod;
                      const rawUrl = activeStep?.requestUrl ?? inspectItem.requestUrl ?? '/';
                      let cleanPath = rawUrl;
                      const queryParams: Array<{
                        key: string;
                        required: boolean;
                        type: 'string';
                        description: string;
                        sampleValue: string;
                      }> = [];
                      try {
                        const u = new URL(rawUrl);
                        cleanPath = u.pathname || '/';
                        for (const [k, v] of u.searchParams.entries()) {
                          queryParams.push({
                            key: k,
                            required: false,
                            type: 'string',
                            description: '',
                            sampleValue: v,
                          });
                        }
                      } catch {
                        // relative path
                      }
                      const hdrsObj =
                        activeStep?.maskedHeaders ?? inspectItem.maskedHeaders ?? {};
                      const requiredHeaders = Object.entries(hdrsObj).map(([k, v]) => ({
                        key: k,
                        required: true,
                        description: 'Captured from Audit Log',
                        sampleValue: String(v ?? ''),
                      }));
                      const reqBody = activeStep?.requestBody ?? inspectItem.requestBody;
                      const resBody = activeStep?.responseBody ?? inspectItem.responseBody;
                      onSaveItemToWiki({
                        title: activeStep?.nodeLabel || `${method} ${cleanPath}`,
                        method,
                        path: cleanPath,
                        queryParams,
                        requiredHeaders,
                        requestSampleJson:
                          reqBody !== undefined && reqBody !== null
                            ? JSON.stringify(reqBody, null, 2)
                            : '',
                        responseSampleJson:
                          resBody !== undefined && resBody !== null
                            ? JSON.stringify(resBody, null, 2)
                            : '',
                        source: 'network_capture',
                        content: `Captured from Audit Log (${detail?.workflowName ?? ''}, HTTP ${(activeStep ? activeStep.httpStatus : inspectItem.httpStatus) ?? 'ERR'})`,
                      });
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25"
                  >
                    <BookOpen className="h-3 w-3" /> Save to Wiki
                  </button>
                )}
                <button type="button" onClick={() => setInspectItem(null)}>
                  <X className="h-4 w-4 text-slate-400" />
                </button>
              </div>
            </div>

            {inspectItem.steps && inspectItem.steps.length > 1 && (
              <div className="flex items-center gap-1.5 overflow-x-auto border-b border-slate-800 bg-slate-950/80 px-4 py-2">
                <span className="shrink-0 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Step Timeline ({inspectItem.steps.length}):
                </span>
                {inspectItem.steps.map((st, idx) => (
                  <button
                    key={`${st.nodeId}_${idx}`}
                    type="button"
                    onClick={() => setInspectStepIdx(idx)}
                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                      inspectStepIdx === idx
                        ? 'border-indigo-500 bg-indigo-500/20 text-white'
                        : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${st.ok ? 'bg-emerald-400' : 'bg-rose-400'}`}
                    />
                    <span className="font-mono text-[10px]">#{idx + 1}</span>
                    <span>{st.nodeLabel}</span>
                    <span className="font-mono text-[10px] opacity-75">
                      {st.httpMethod} {st.httpStatus ?? 'ERR'} ({st.durationMs}ms)
                    </span>
                    {st.replayed && (
                      <span className="rounded bg-cyan-500/20 px-1 py-0.2 text-[9px] font-bold uppercase text-cyan-300">
                        Replayed
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}

            <div className="grid grid-cols-2 gap-3 overflow-auto p-4 text-xs">
              <div>
                <div className="mb-1 font-semibold text-amber-300">Masked Headers (Secrets Hidden)</div>
                <pre className="mb-3 max-h-32 overflow-auto rounded-lg bg-slate-950 p-2 font-mono text-[11px]">
                  {JSON.stringify(
                    (activeStep ? activeStep.maskedHeaders : inspectItem.maskedHeaders) ?? {},
                    null,
                    2
                  )}
                </pre>
                <div className="mb-1 font-semibold text-sky-300">Request Body</div>
                <pre className="max-h-64 overflow-auto rounded-lg bg-slate-950 p-2 font-mono text-[11px]">
                  {JSON.stringify(
                    (activeStep ? activeStep.requestBody : inspectItem.requestBody) ?? {},
                    null,
                    2
                  )}
                </pre>
              </div>
              <div>
                <div className="mb-1 font-semibold text-emerald-300">Response Body</div>
                <pre className="max-h-96 overflow-auto rounded-lg bg-slate-950 p-2 font-mono text-[11px]">
                  {JSON.stringify(
                    activeStep
                      ? (activeStep.responseBody ?? activeStep.errorMessage)
                      : (inspectItem.responseBody ?? inspectItem.errorMessage),
                    null,
                    2
                  )}
                </pre>
              </div>
              {inspectItem.patches && inspectItem.patches.length > 0 && (
                <div className="col-span-2 mt-1 rounded-xl border border-amber-500/30 bg-amber-950/15 p-3">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-amber-200">
                      Payload Patch Audit History ({inspectItem.patches.length})
                    </span>
                    <span className="text-[10px] text-slate-400">
                      Original pre-patch payload preserved permanently
                    </span>
                  </div>
                  <div className="space-y-2">
                    {inspectItem.patches.map((p) => (
                      <div
                        key={p.id}
                        className="rounded-lg border border-slate-800 bg-slate-950/80 p-2.5 text-[11px]"
                      >
                        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`rounded px-1.5 py-0.2 text-[9px] font-bold uppercase ${
                                p.actorType === 'mcp'
                                  ? 'bg-fuchsia-500/20 text-fuchsia-200'
                                  : 'bg-sky-500/20 text-sky-200'
                              }`}
                            >
                              {p.patchedBy}
                            </span>
                            <span className="font-medium text-amber-100">{p.reason}</span>
                            {p.changedPaths.length > 0 && (
                              <span className="font-mono text-[10px] text-cyan-300">
                                [{p.changedPaths.join(', ')}]
                              </span>
                            )}
                          </div>
                          <span className="text-[10px] text-slate-500">
                            {new Date(p.createdAt).toLocaleString()}
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <div className="mb-0.5 text-[10px] text-rose-300">Before</div>
                            <pre className="max-h-28 overflow-auto rounded bg-slate-900 p-1.5 font-mono text-[10px] text-slate-300">
                              {JSON.stringify(p.previousPayload, null, 2)}
                            </pre>
                          </div>
                          <div>
                            <div className="mb-0.5 text-[10px] text-emerald-300">After</div>
                            <pre className="max-h-28 overflow-auto rounded bg-slate-900 p-1.5 font-mono text-[10px] text-emerald-200">
                              {JSON.stringify(p.nextPayload, null, 2)}
                            </pre>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Fix Failed Row Modal */}
      {editingItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--modal-backdrop)] p-4">
          <div className="w-full max-w-xl overflow-hidden rounded-2xl border border-amber-500/50 bg-slate-900">
            <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3 text-xs font-semibold text-amber-200">
              <span>Edit Failed Row #{editingItem.itemIndex + 1} Payload</span>
              <button type="button" onClick={() => setEditingItem(null)}>
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-2 p-4">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-300">
                  Patch Reason (recorded in permanent audit log)
                </label>
                <input
                  type="text"
                  value={editReason}
                  onChange={(e) => setEditReason(e.target.value)}
                  placeholder="e.g. Fix invalid email format before retry"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
                />
              </div>
              <SyntaxEditor
                value={editJson}
                onChange={setEditJson}
                language="json"
                height="280px"
              />
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-800 px-4 py-3">
              <button
                type="button"
                onClick={() => setEditingItem(null)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleSaveFix()}
                className="rounded-lg bg-amber-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-amber-500"
              >
                Save Fix
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
