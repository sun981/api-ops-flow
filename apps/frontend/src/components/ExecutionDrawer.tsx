import { useState } from 'react';
import {
  Activity,
  BookOpen,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  Edit3,
  Eye,
  FastForward,
  FolderOpen,
  Layers,
  ListChecks,
  Loader2,
  Play,
  RotateCcw,
  Square,
  Webhook,
  X,
  XCircle,
} from 'lucide-react';
import type {
  ExecutionItemLog,
  ExecutionSummary,
  ItemStatus,
  NodeType,
  WikiHttpMethod,
} from '@api-ops/shared';
import { buildJsonDisplayPreview, JSON_DEBUG_PREVIEW_OPTIONS, trimJsonSample } from '@api-ops/shared';
import { api } from '../api/client';
import { SyntaxEditor } from './SyntaxEditor';
import { VirtualTable } from './VirtualTable';
import type { SaveToWikiPrefill } from './WikiQuickModal';

export interface LiveTraceEvent {
  id: string;
  time: string;
  nodeId: string;
  nodeLabel: string;
  nodeType?: NodeType;
  rowText?: string;
  status: 'running' | 'success' | 'failed';
  dataPreview?: string;
  durationMs?: number;
  error?: string | null;
}

/**
 * Server-side paging for a finished run's item logs (set when inspecting a past run; null while
 * streaming a live run, where `items` arrive over SSE). Counts come from the server because
 * `items` holds only the loaded pages.
 */
export interface ExecutionItemsPaging {
  /** Rows matching the current status filter. */
  total: number;
  /** All item logs of the execution. */
  totalAll: number;
  statusCounts: Partial<Record<ItemStatus, number>>;
  statusFilter: 'all' | 'failed';
  loading: boolean;
  error: string | null;
  onLoadMore: () => void;
  onStatusFilterChange: (filter: 'all' | 'failed') => void;
}

interface ExecutionDrawerProps {
  execution: ExecutionSummary | null;
  items: ExecutionItemLog[];
  itemsPaging?: ExecutionItemsPaging | null;
  traceEvents: LiveTraceEvent[];
  isRunning: boolean;
  onStop: () => void;
  onResumePaused?: (executionId: string) => void;
  onTestFirstRow: () => void;
  onRunFull: () => void;
  onRetryFailed: (executionId: string) => void;
  onResumeIncomplete?: (executionId: string) => void;
  onItemEdited: (itemId: string, newPayload: unknown) => void;
  onSaveItemToWiki?: (prefill: SaveToWikiPrefill) => void;
}

export function ExecutionDrawer({
  execution,
  items,
  itemsPaging = null,
  traceEvents,
  isRunning,
  onStop,
  onResumePaused,
  onTestFirstRow,
  onRunFull,
  onRetryFailed,
  onResumeIncomplete,
  onItemEdited,
  onSaveItemToWiki,
}: ExecutionDrawerProps) {
  const [expanded, setExpanded] = useState(true);
  const [drawerTab, setDrawerTab] = useState<'items' | 'trace'>('items');
  const [inspectItem, setInspectItem] = useState<ExecutionItemLog | null>(null);
  const [inspectStepIdx, setInspectStepIdx] = useState(0);
  const [editingItem, setEditingItem] = useState<ExecutionItemLog | null>(null);
  const [editJson, setEditJson] = useState('');
  const [editReason, setEditReason] = useState('');
  const [editError, setEditError] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  const isPaused = execution?.status === 'paused';
  // Paged mode: `items` is only the loaded pages, so counts come from the server.
  const allItemsCount = itemsPaging ? itemsPaging.totalAll : items.length;
  const total = execution?.totalItems ?? allItemsCount;
  const completed = allItemsCount;
  const pct = total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 0;
  const failedCount = itemsPaging
    ? (itemsPaging.statusCounts.failed ?? 0)
    : items.filter((i) => i.status === 'failed').length;
  const successCount = itemsPaging
    ? (itemsPaging.statusCounts.success ?? 0)
    : items.filter((i) => i.status === 'success').length;
  const pagingRemaining = itemsPaging ? Math.max(0, itemsPaging.total - items.length) : 0;

  const openEditor = (item: ExecutionItemLog) => {
    setEditingItem(item);
    setEditJson(JSON.stringify(item.mappedPayload ?? item.requestBody ?? {}, null, 2));
    setEditReason('');
    setEditError(null);
  };

  const openInspector = (item: ExecutionItemLog) => {
    setInspectItem(item);
    setInspectStepIdx(0);
  };

  const handleSaveEdit = async () => {
    if (!editingItem || !execution) return;
    try {
      const parsed = JSON.parse(editJson);
      setSavingEdit(true);
      await api.patchExecutionItem(execution.id, editingItem.id, {
        mappedPayload: parsed,
        ...(editReason.trim() ? { reason: editReason.trim() } : {}),
      });
      onItemEdited(editingItem.id, parsed);
      setEditingItem(null);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Invalid JSON');
    } finally {
      setSavingEdit(false);
    }
  };

  const renderItemRow = (item: ExecutionItemLog) => (
    <tr
      key={item.id}
      className={`border-b border-slate-800/70 hover:bg-slate-900/70 ${
        item.status === 'failed'
          ? 'bg-rose-950/15'
          : item.status === 'stopped'
            ? 'bg-amber-950/15'
            : ''
      }`}
    >
      <td className="px-3 py-1.5 font-mono text-slate-400">{item.itemIndex + 1}</td>
      <td className="px-3 py-1.5">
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
      <td className="px-3 py-1.5 font-mono whitespace-nowrap">
        <span
          className={`rounded px-1.5 py-0.5 text-[10px] ${
            item.httpStatus === 0
              ? 'bg-cyan-500/20 text-cyan-300'
              : item.httpStatus && item.httpStatus < 300
                ? 'bg-emerald-500/20 text-emerald-300'
                : 'bg-rose-500/20 text-rose-300'
          }`}
        >
          {item.httpStatus === 0 ? 'DRY' : (item.httpStatus ?? 'ERR')}
        </span>{' '}
        <span className="text-[10px] text-slate-500">{item.durationMs}ms</span>
        {item.steps && item.steps.length > 1 && (
          <span
            title={`${item.steps.length} HTTP steps executed in this row`}
            className="ml-1 inline-flex items-center gap-0.5 rounded bg-indigo-500/20 px-1 py-0.2 text-[9px] font-semibold text-indigo-300"
          >
            <Layers className="h-2.5 w-2.5" /> {item.steps.length}
          </span>
        )}
      </td>
      <td className="max-w-[200px] truncate px-3 py-1.5 font-mono text-[11px] text-slate-300">
        {item.httpMethod} {item.requestUrl}
      </td>
      <td className="max-w-[220px] truncate px-3 py-1.5 font-mono text-[11px] text-slate-400">
        {(JSON.stringify(item.mappedPayload ?? item.requestBody) ?? '').slice(0, 300)}
      </td>
      <td className="max-w-[260px] truncate px-3 py-1.5 text-[11px]">
        {item.errorMessage ? (
          <span className="text-rose-300">{item.errorMessage}</span>
        ) : (
          <span className="font-mono text-slate-400">
            {(JSON.stringify(item.responseBody) ?? '').slice(0, 300)}
          </span>
        )}
      </td>
      <td className="sticky right-0 bg-slate-950/95 px-3 py-1.5 text-right shadow-[-8px_0_12px_-6px_rgba(0,0,0,0.6)]">
        <div className="inline-flex items-center gap-1">
          <button
            type="button"
            onClick={() => openInspector(item)}
            title="Inspect full Request/Response & Step Timeline"
            className="rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-slate-800"
          >
            <Eye className="inline h-3 w-3" />
          </button>
          {item.status === 'failed' && (!isRunning || isPaused) && (
            <button
              type="button"
              onClick={() => openEditor(item)}
              title="Fix loop item input payload before Retry Failed or Resume"
              className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-200 hover:bg-amber-500/25"
            >
              <Edit3 className="h-3 w-3" /> Fix
            </button>
          )}
        </div>
      </td>
    </tr>
  );

  const tableHeader = (
    <thead className="sticky top-0 z-10 bg-slate-900 text-[10px] uppercase tracking-wider text-slate-400">
      <tr>
        <th className="px-3 py-1.5">#</th>
        <th className="px-3 py-1.5">Status</th>
        <th className="px-3 py-1.5">HTTP</th>
        <th className="px-3 py-1.5">Target</th>
        <th className="px-3 py-1.5">Payload Summary</th>
        <th className="px-3 py-1.5">Response / Error</th>
        <th className="sticky right-0 bg-slate-900 px-3 py-1.5 text-right">Actions</th>
      </tr>
    </thead>
  );

  const activeInspectStep =
    inspectItem?.steps && inspectItem.steps.length > 0
      ? inspectItem.steps[Math.min(inspectStepIdx, inspectItem.steps.length - 1)]
      : null;

  return (
    <div className="border-t border-slate-800 bg-slate-900">
      {/* Header bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-200 hover:text-slate-50"
          >
            {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
            Execution Monitor
          </button>

          <div className="flex rounded-lg border border-slate-800 bg-slate-950 p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => {
                setDrawerTab('items');
                setExpanded(true);
              }}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition ${
                drawerTab === 'items'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <ListChecks className="h-3 w-3" /> Items (
              {itemsPaging
                ? `${items.length.toLocaleString()}/${itemsPaging.total.toLocaleString()}`
                : items.length}
              )
            </button>
            <button
              type="button"
              onClick={() => {
                setDrawerTab('trace');
                setExpanded(true);
              }}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition ${
                drawerTab === 'trace'
                  ? 'bg-sky-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Activity className="h-3 w-3" /> Live Node Trace ({traceEvents.length})
            </button>
          </div>

          {execution && (
            <div className="flex items-center gap-2 text-xs">
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                  execution.status === 'running'
                    ? 'bg-sky-500/20 text-sky-300'
                    : execution.status === 'paused'
                      ? 'bg-fuchsia-500/25 text-fuchsia-200'
                      : execution.status === 'completed'
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : execution.status === 'stopped'
                          ? 'bg-amber-500/20 text-amber-300'
                          : 'bg-rose-500/20 text-rose-300'
                }`}
              >
                {execution.status === 'running' && <Loader2 className="h-3 w-3 animate-spin" />}
                {execution.status}
              </span>
              <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                {execution.mode}
              </span>
              {execution.triggerType && execution.triggerType !== 'manual' && (
                <span
                  className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                    execution.triggerType === 'mcp'
                      ? 'bg-fuchsia-500/20 text-fuchsia-200'
                      : execution.triggerType === 'schedule'
                        ? 'bg-amber-500/20 text-amber-200'
                        : 'bg-cyan-500/20 text-cyan-200'
                  }`}
                >
                  {execution.triggerType === 'mcp' && <Bot className="h-3 w-3" />}
                  {execution.triggerType === 'schedule' && <Clock className="h-3 w-3" />}
                  {execution.triggerType === 'webhook' && <Webhook className="h-3 w-3" />}
                  {execution.triggerType === 'mcp'
                    ? 'MCP Agent'
                    : execution.triggerType === 'schedule'
                      ? 'Cron'
                      : 'Webhook'}
                </span>
              )}
              <span className="text-slate-400">
                {completed}/{total} · <span className="text-emerald-400">{successCount} OK</span> ·{' '}
                <span className="text-rose-400">{failedCount} Failed</span>
                {execution.skippedCount > 0 && (
                  <>
                    {' '}· <span className="text-cyan-300">{execution.skippedCount} Skipped</span>
                  </>
                )}
              </span>
              {execution.error && (
                <span className="max-w-xs truncate text-[11px] text-amber-300" title={execution.error}>
                  ({execution.error})
                </span>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          {!isRunning ? (
            <>
              <button
                type="button"
                onClick={onTestFirstRow}
                className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-200 hover:bg-amber-500/25"
              >
                <Play className="h-3 w-3" />
                Test Row 1
              </button>

              {execution && execution.mode === 'test_first_row' && successCount > 0 && (
                <button
                  type="button"
                  onClick={onRunFull}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
                >
                  <Play className="h-3 w-3" />
                  Run All Rows
                </button>
              )}

              {execution &&
                onResumeIncomplete &&
                (execution.status === 'stopped' || execution.status === 'failed') && (
                  <button
                    type="button"
                    onClick={() => onResumeIncomplete(execution.id)}
                    title="Skip rows that already succeeded and run only remaining rows"
                    className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/50 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-500/25"
                  >
                    <FastForward className="h-3 w-3" />
                    Resume Remaining
                  </button>
                )}

              {execution && failedCount > 0 && (
                <button
                  type="button"
                  onClick={() => onRetryFailed(execution.id)}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-500/50 bg-rose-500/20 px-2.5 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/30"
                >
                  <RotateCcw className="h-3 w-3" />
                  Retry Failed ({failedCount})
                </button>
              )}

              {execution && execution.exportFileName && (
                <div className="inline-flex items-center gap-1">
                  <a
                    href={api.getExportDownloadUrl(execution.id)}
                    title={execution.exportFileName}
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/25"
                  >
                    <Download className="h-3 w-3 text-emerald-400" />
                    Download {execution.exportFileName.slice(execution.exportFileName.lastIndexOf('.'))}
                  </a>
                  <button
                    type="button"
                    title="เปิดโฟลเดอร์ที่บันทึกไฟล์ และคัดลอก Path (Open Folder)"
                    onClick={() => {
                      void api
                        .revealExportFile(execution.id, execution.exportFileName!)
                        .then((r) => {
                          void navigator.clipboard?.writeText(r.folder).catch(() => {});
                        })
                        .catch(() => {});
                    }}
                    className="inline-flex items-center justify-center rounded-lg border border-amber-500/40 bg-amber-500/15 px-1.5 py-1 text-amber-200 hover:bg-amber-500/25"
                  >
                    <FolderOpen className="h-3 w-3" />
                  </button>
                </div>
              )}

              {execution && allItemsCount > 0 && !execution.exportFileName && (
                <a
                  href={api.getExportDownloadUrl(execution.id, 'xlsx')}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700"
                >
                  <Download className="h-3 w-3 text-emerald-400" />
                  Export .xlsx
                </a>
              )}
            </>
          ) : (
            <>
              {execution && isPaused && onResumePaused && (
                <button
                  type="button"
                  onClick={() => onResumePaused(execution.id)}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
                >
                  <Play className="h-3 w-3" />
                  Resume Run
                </button>
              )}
              <button
                type="button"
                onClick={onStop}
                className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-rose-500"
              >
                <Square className="h-3 w-3" />
                Stop Run
              </button>
            </>
          )}
        </div>
      </div>

      {/* Progress bar */}
      {execution && total > 0 && (
        <div className="h-1 w-full bg-slate-800">
          <div
            className={`h-full transition-all duration-200 ${
              failedCount > 0 && successCount === 0
                ? 'bg-rose-500'
                : failedCount > 0
                  ? 'bg-amber-400'
                  : 'bg-emerald-500'
            }`}
            style={{ width: `${pct}%` }}
          />
        </div>
      )}

      {/* Item Log Table / Live Node Trace */}
      {expanded && (
        <div className="h-44 overflow-hidden bg-slate-950/70">
          {drawerTab === 'trace' ? (
            <div className="h-full overflow-auto">
              {traceEvents.length === 0 ? (
                <div className="flex h-full items-center justify-center text-xs text-slate-500">
                  ยังไม่มี Live Node Trace — กด Run เพื่อดูข้อมูลไหลผ่านแต่ละโหนดแบบ Real-time ที่นี่
                </div>
              ) : (
                <div className="divide-y divide-slate-800/60 font-mono text-[11px]">
                  {traceEvents.map((ev) => (
                    <div
                      key={ev.id}
                      className="flex items-center gap-2.5 px-3 py-1.5 hover:bg-slate-900/70"
                    >
                      <span className="shrink-0 text-[10px] text-slate-500">{ev.time}</span>
                      {ev.status === 'running' ? (
                        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-sky-400" />
                      ) : ev.status === 'success' ? (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      ) : (
                        <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                      )}
                      {ev.rowText && (
                        <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.2 text-[10px] font-semibold text-amber-300">
                          {ev.rowText}
                        </span>
                      )}
                      <span className="shrink-0 font-semibold text-indigo-300">{ev.nodeLabel}</span>
                      <span className="truncate text-slate-300">
                        {ev.error ? (
                          <span className="text-rose-300">{ev.error}</span>
                        ) : (
                          ev.dataPreview || (ev.status === 'running' ? 'executing...' : 'done')
                        )}
                      </span>
                      {ev.durationMs !== undefined && (
                        <span className="ml-auto shrink-0 text-[10px] text-slate-500">
                          {ev.durationMs}ms
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : itemsPaging ? (
            <div className="flex h-full flex-col">
              <div className="flex h-7 shrink-0 items-center gap-2 border-b border-slate-800 px-3 text-[11px] text-slate-400">
                <div className="flex rounded-md border border-slate-800 bg-slate-950 p-0.5">
                  {(['all', 'failed'] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      disabled={itemsPaging.loading}
                      onClick={() => itemsPaging.onStatusFilterChange(f)}
                      className={`rounded px-2 py-0.5 font-medium transition disabled:opacity-60 ${
                        itemsPaging.statusFilter === f
                          ? f === 'failed'
                            ? 'bg-rose-600 text-white'
                            : 'bg-slate-700 text-slate-50'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {f === 'all'
                        ? `All (${itemsPaging.totalAll.toLocaleString()})`
                        : `Failed (${(itemsPaging.statusCounts.failed ?? 0).toLocaleString()})`}
                    </button>
                  ))}
                </div>
                <span>
                  แสดง {items.length.toLocaleString()} จาก {itemsPaging.total.toLocaleString()} แถว
                </span>
                {itemsPaging.loading && <Loader2 className="h-3 w-3 animate-spin text-sky-400" />}
                {itemsPaging.error && <span className="truncate text-rose-300">{itemsPaging.error}</span>}
                {pagingRemaining > 0 && (
                  <button
                    type="button"
                    disabled={itemsPaging.loading}
                    onClick={itemsPaging.onLoadMore}
                    className="ml-auto inline-flex items-center gap-1 rounded border border-indigo-500/40 bg-indigo-500/15 px-2 py-0.5 font-medium text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-60"
                  >
                    โหลดเพิ่ม ({pagingRemaining.toLocaleString()} แถวที่เหลือ)
                  </button>
                )}
              </div>
              <div className="min-h-0 flex-1">
                {items.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-xs text-slate-500">
                    {itemsPaging.loading
                      ? 'กำลังโหลด item logs…'
                      : itemsPaging.statusFilter === 'failed'
                        ? 'ไม่มีแถวที่ failed ใน execution นี้'
                        : 'ไม่มี item logs ใน execution นี้'}
                  </div>
                ) : items.length > 100 ? (
                  <VirtualTable
                    items={items}
                    rowHeight={34}
                    maxHeight={148}
                    colSpan={7}
                    header={tableHeader}
                    renderRow={(it) => renderItemRow(it)}
                    tableClassName="w-full text-left text-xs"
                    containerClassName="h-full overflow-auto"
                  />
                ) : (
                  <div className="h-full overflow-auto">
                    <table className="w-full text-left text-xs">
                      {tableHeader}
                      <tbody>{items.map((item) => renderItemRow(item))}</tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          ) : items.length === 0 ? (
            <div className="flex h-full items-center justify-center text-xs text-slate-500">
              กดปุ่ม <strong className="mx-1 text-amber-300">Test Row 1</strong> เพื่อลองยิงแถวแรก หรือกด{' '}
              <strong className="mx-1 text-indigo-300">Run Workflow</strong> เพื่อยิงทั้งหมดและดูผลแบบ Real-time ที่นี่
            </div>
          ) : items.length > 100 ? (
            <VirtualTable
              items={items}
              rowHeight={34}
              maxHeight={176}
              colSpan={7}
              header={tableHeader}
              renderRow={(it) => renderItemRow(it)}
              tableClassName="w-full text-left text-xs"
              containerClassName="h-full overflow-auto"
            />
          ) : (
            <div className="h-full overflow-auto">
              <table className="w-full text-left text-xs">
                {tableHeader}
                <tbody>{items.map((item) => renderItemRow(item))}</tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Inspect Modal with Multi-Step Timeline */}
      {inspectItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--modal-backdrop)] p-4">
          <div className="flex max-h-[85vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
              <div className="text-xs font-semibold text-slate-50">
                Row #{inspectItem.itemIndex + 1} ·{' '}
                {activeInspectStep
                  ? `${activeInspectStep.nodeLabel} (${activeInspectStep.httpMethod} ${activeInspectStep.requestUrl})`
                  : `${inspectItem.httpMethod} ${inspectItem.requestUrl}`}{' '}
                (HTTP{' '}
                {(activeInspectStep ? activeInspectStep.httpStatus : inspectItem.httpStatus) ?? 'ERR'})
              </div>
              <div className="flex items-center gap-2">
                {onSaveItemToWiki &&
                  (activeInspectStep?.httpMethod || inspectItem.httpMethod) && (
                    <button
                      type="button"
                      onClick={() => {
                        const method = ((activeInspectStep?.httpMethod ??
                          inspectItem.httpMethod ??
                          'POST') as string).toUpperCase() as WikiHttpMethod;
                        const rawUrl =
                          activeInspectStep?.requestUrl ?? inspectItem.requestUrl ?? '/';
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
                          // keep relative path
                        }
                        const hdrsObj =
                          activeInspectStep?.maskedHeaders ?? inspectItem.maskedHeaders ?? {};
                        const requiredHeaders = Object.entries(hdrsObj).map(([k, v]) => ({
                          key: k,
                          required: true,
                          description: 'Captured from Execution Log',
                          sampleValue: String(v ?? ''),
                        }));
                        const reqBody =
                          activeInspectStep?.requestBody ?? inspectItem.requestBody;
                        const resBody =
                          activeInspectStep?.responseBody ?? inspectItem.responseBody;
                        onSaveItemToWiki({
                          title: activeInspectStep?.nodeLabel || `${method} ${cleanPath}`,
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
                              ? JSON.stringify(trimJsonSample(resBody, { maxArrayItems: 5 }), null, 2)
                              : '',
                          source: 'network_capture',
                          content: `Captured from Execution #${execution?.id ?? ''} (HTTP ${(activeInspectStep ? activeInspectStep.httpStatus : inspectItem.httpStatus) ?? 'ERR'})`,
                        });
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25"
                    >
                      <BookOpen className="h-3 w-3" /> Save to Wiki
                    </button>
                  )}
                <button
                  type="button"
                  onClick={() => setInspectItem(null)}
                  className="rounded p-1 text-slate-400 hover:bg-slate-800"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Multi-Step Timeline Selector when a loop iteration executed 2+ HTTP steps */}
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
                      {st.httpMethod} {st.httpStatus === 0 ? 'DRY' : (st.httpStatus ?? 'ERR')} ({st.durationMs}ms)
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
                <div className="mb-1 font-semibold text-slate-300">Masked Headers</div>
                <pre className="mb-3 max-h-32 overflow-auto rounded-lg bg-slate-950 p-2 font-mono text-[11px] text-amber-300">
                  {JSON.stringify(
                    (activeInspectStep ? activeInspectStep.maskedHeaders : inspectItem.maskedHeaders) ?? {},
                    null,
                    2
                  )}
                </pre>
                <div className="mb-1 font-semibold text-slate-300">Request Body</div>
                <pre className="max-h-64 overflow-auto rounded-lg bg-slate-950 p-2 font-mono text-[11px] text-sky-300">
                  {
                    buildJsonDisplayPreview(
                      (activeInspectStep ? activeInspectStep.requestBody : inspectItem.requestBody) ?? {},
                      JSON_DEBUG_PREVIEW_OPTIONS
                    ).text
                  }
                </pre>
              </div>
              <div>
                <div className="mb-1 font-semibold text-slate-300">Response Body</div>
                <pre className="max-h-[400px] overflow-auto rounded-lg bg-slate-950 p-2 font-mono text-[11px] text-emerald-300">
                  {(() => {
                    const body = activeInspectStep
                      ? (activeInspectStep.responseBody ?? activeInspectStep.errorMessage)
                      : (inspectItem.responseBody ?? inspectItem.errorMessage);
                    return body === undefined
                      ? ''
                      : buildJsonDisplayPreview(body, JSON_DEBUG_PREVIEW_OPTIONS).text;
                  })()}
                </pre>
              </div>
              {inspectItem.patches && inspectItem.patches.length > 0 && (
                <div className="col-span-2 mt-1 rounded-xl border border-amber-500/30 bg-amber-950/15 p-3">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-amber-200">
                      Payload Patch Audit History ({inspectItem.patches.length})
                    </span>
                    <span className="text-[10px] text-slate-400">
                      Loop input (`loop.item`) edits preserved permanently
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

      {/* Inline Fix Failed Payload Modal */}
      {editingItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--modal-backdrop)] p-4">
          <div className="w-full max-w-xl overflow-hidden rounded-2xl border border-amber-500/50 bg-slate-900 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
              <div className="text-xs font-semibold text-amber-200">
                Fix Failed Row #{editingItem.itemIndex + 1} Payload (then click Retry Failed)
              </div>
              <button
                type="button"
                onClick={() => setEditingItem(null)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-2 p-4">
              {editingItem.errorMessage && (
                <div className="rounded-lg bg-rose-950/60 px-3 py-1.5 text-xs text-rose-300">
                  Error: {editingItem.errorMessage}
                </div>
              )}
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
              {editError && <div className="text-xs text-rose-400">{editError}</div>}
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
                disabled={savingEdit}
                onClick={handleSaveEdit}
                className="rounded-lg bg-amber-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-amber-500"
              >
                {savingEdit ? 'Saving...' : 'Save Fix'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
