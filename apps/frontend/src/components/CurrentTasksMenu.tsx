import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  Bot,
  CheckCircle2,
  Clock,
  Eye,
  Loader2,
  Square,
  User,
  Webhook,
  X,
  XCircle,
} from 'lucide-react';
import type { ActiveExecutionSnapshot, TriggerType } from '@api-ops/shared';

interface CurrentTasksMenuProps {
  activeTasks: ActiveExecutionSnapshot[];
  recentTasks: ActiveExecutionSnapshot[];
  streamConnected: boolean;
  watchingExecutionId: string | null;
  autoFollow: boolean;
  onToggleAutoFollow: (val: boolean) => void;
  onWatchTask: (task: ActiveExecutionSnapshot) => void;
  onStopTask: (executionId: string) => void;
}

export function formatTriggerBadge(triggerType?: TriggerType, triggeredBy?: string | null) {
  switch (triggerType) {
    case 'mcp':
      return {
        label: 'MCP Agent',
        className: 'border-fuchsia-500/40 bg-fuchsia-500/15 text-fuchsia-200',
        Icon: Bot,
      };
    case 'schedule':
      return {
        label: 'Cron',
        className: 'border-amber-500/40 bg-amber-500/15 text-amber-200',
        Icon: Clock,
      };
    case 'webhook':
      return {
        label: 'Webhook',
        className: 'border-cyan-500/40 bg-cyan-500/15 text-cyan-200',
        Icon: Webhook,
      };
    default:
      return {
        label: triggeredBy && triggeredBy !== 'human' ? triggeredBy : 'Manual',
        className: 'border-slate-700 bg-slate-800 text-slate-300',
        Icon: User,
      };
  }
}

function formatElapsed(startedAt: string, endAt: string | null, nowMs: number): string {
  const start = new Date(startedAt).getTime();
  const end = endAt ? new Date(endAt).getTime() : nowMs;
  const diffSec = Math.max(0, Math.floor((end - start) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

export function CurrentTasksMenu({
  activeTasks,
  recentTasks,
  streamConnected,
  watchingExecutionId,
  autoFollow,
  onToggleAutoFollow,
  onWatchTask,
  onStopTask,
}: CurrentTasksMenuProps) {
  const [open, setOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [panelPos, setPanelPos] = useState<{ top: number; right: number }>({ top: 56, right: 16 });
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const hasMcpActive = activeTasks.some((t) => t.execution.triggerType === 'mcp');

  const updatePosition = () => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const right = Math.max(12, window.innerWidth - rect.right);
    setPanelPos({ top: rect.bottom + 8, right });
  };

  useEffect(() => {
    if (!open) return;
    updatePosition();
    const onResize = () => updatePosition();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        panelRef.current &&
        !panelRef.current.contains(target) &&
        buttonRef.current &&
        !buttonRef.current.contains(target)
      ) {
        setOpen(false);
      }
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onPointerDown);
    };
  }, [open]);

  useEffect(() => {
    if (!open || activeTasks.length === 0) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [open, activeTasks.length]);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="View currently running tasks (MCP, Cron, Webhook, Manual)"
        className={`relative inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition ${
          activeTasks.length > 0
            ? hasMcpActive
              ? 'border-fuchsia-400/60 bg-fuchsia-500/20 text-fuchsia-100 shadow-lg shadow-fuchsia-500/20 hover:bg-fuchsia-500/30'
              : 'border-sky-400/60 bg-sky-500/20 text-sky-100 shadow-lg shadow-sky-500/20 hover:bg-sky-500/30'
            : open
              ? 'border-indigo-500/60 bg-slate-800 text-slate-50'
              : 'border-slate-700 bg-slate-800/90 text-slate-300 hover:bg-slate-700 hover:text-slate-50'
        }`}
      >
        {activeTasks.length > 0 ? (
          <>
            <span className="relative flex h-2 w-2">
              <span
                className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-75 ${
                  hasMcpActive ? 'bg-fuchsia-400' : 'bg-sky-400'
                }`}
              />
              <span
                className={`relative inline-flex h-2 w-2 rounded-full ${
                  hasMcpActive ? 'bg-fuchsia-300' : 'bg-sky-300'
                }`}
              />
            </span>
            {hasMcpActive ? (
              <Bot className="h-3.5 w-3.5 text-fuchsia-300" />
            ) : (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-300" />
            )}
            <span>
              {activeTasks.length} Running
            </span>
          </>
        ) : (
          <>
            <Activity className="h-3.5 w-3.5 text-slate-400" />
            <span>Tasks</span>
            {recentTasks.length > 0 && (
              <span className="rounded-full bg-slate-700 px-1.5 py-0.2 text-[9px] font-bold text-slate-200">
                {recentTasks.length}
              </span>
            )}
          </>
        )}
      </button>

      {open &&
        createPortal(
          <div
            ref={panelRef}
            style={{ top: panelPos.top, right: panelPos.right }}
            className="fixed z-50 flex max-h-[78vh] w-[420px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl shadow-black/70"
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-2 border-b border-slate-800 bg-slate-950/90 px-4 py-3">
              <div className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-sky-400" />
                <div>
                  <div className="flex items-center gap-2 text-xs font-bold text-slate-50">
                    Current Tasks
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[9px] font-semibold ${
                        streamConnected
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-amber-500/15 text-amber-300'
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          streamConnected ? 'bg-emerald-400' : 'bg-amber-400'
                        }`}
                      />
                      {streamConnected ? 'Live' : 'Reconnecting'}
                    </span>
                  </div>
                  <div className="text-[10px] text-slate-400">
                    Real-time runs from MCP Agent, Cron, Webhook & UI
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-50"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Auto-follow toggle */}
            <div className="flex items-center justify-between border-b border-slate-800/80 bg-slate-900/70 px-4 py-2 text-[11px]">
              <label className="flex cursor-pointer items-center gap-2 text-slate-300">
                <input
                  type="checkbox"
                  checked={autoFollow}
                  onChange={(e) => onToggleAutoFollow(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-950 accent-sky-500"
                />
                <span>Auto-watch when current workflow runs externally</span>
              </label>
            </div>

            {/* Body */}
            <div className="flex-1 space-y-3 overflow-y-auto p-3">
              {/* Active running tasks */}
              <div>
                <div className="mb-1.5 flex items-center justify-between px-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  <span>Running Now ({activeTasks.length})</span>
                </div>

                {activeTasks.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/50 px-4 py-5 text-center text-xs text-slate-500">
                    No active tasks running right now.
                    <div className="mt-1 text-[11px] text-slate-600">
                      When an AI Agent triggers a run via MCP, it will show up here immediately.
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {activeTasks.map((task) => {
                      const ex = task.execution;
                      const badge = formatTriggerBadge(ex.triggerType, ex.triggeredBy);
                      const BadgeIcon = badge.Icon;
                      const isWatching = watchingExecutionId === ex.id;
                      const pct =
                        task.totalItems > 0
                          ? Math.min(100, Math.round((task.completedItems / task.totalItems) * 100))
                          : 0;

                      return (
                        <div
                          key={ex.id}
                          className={`rounded-xl border p-3 transition ${
                            isWatching
                              ? 'border-sky-500/60 bg-sky-950/25'
                              : 'border-slate-700/80 bg-slate-950/75'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-sky-400" />
                                <span className="truncate text-xs font-bold text-slate-50">
                                  {ex.workflowName}
                                </span>
                              </div>
                              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px]">
                                <span
                                  className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.2 font-semibold ${badge.className}`}
                                >
                                  <BadgeIcon className="h-2.5 w-2.5" />
                                  {badge.label}
                                </span>
                                <span
                                  className={`rounded px-1.5 py-0.2 font-bold ${
                                    ex.env === 'PROD'
                                      ? 'bg-rose-500/20 text-rose-300'
                                      : ex.env === 'UAT'
                                        ? 'bg-amber-500/20 text-amber-300'
                                        : 'bg-emerald-500/20 text-emerald-300'
                                  }`}
                                >
                                  {ex.env}
                                </span>
                                <span className="rounded bg-slate-800 px-1.5 py-0.2 font-mono text-slate-300">
                                  {ex.mode}
                                </span>
                                <span className="font-mono text-slate-400">
                                  {formatElapsed(ex.startedAt, null, nowMs)}
                                </span>
                              </div>
                            </div>
                          </div>

                          {/* Current Node / Row Live Status */}
                          <div className="mt-2 rounded-lg border border-slate-800 bg-slate-900/90 px-2.5 py-1.5 text-[11px]">
                            <div className="flex items-center gap-1.5 text-sky-200">
                              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-sky-400" />
                              <span className="truncate font-semibold">
                                {task.currentNodeLabel || 'Initializing pipeline...'}
                              </span>
                              {task.currentRowText && (
                                <span className="shrink-0 rounded bg-amber-500/20 px-1.5 py-0.2 font-mono text-[10px] font-bold text-amber-300">
                                  {task.currentRowText}
                                </span>
                              )}
                            </div>
                            {task.currentDataPreview && (
                              <div className="mt-0.5 truncate font-mono text-[10px] text-slate-400">
                                {task.currentDataPreview}
                              </div>
                            )}
                          </div>

                          {/* Progress Bar */}
                          {task.totalItems > 0 && (
                            <div className="mt-2">
                              <div className="mb-1 flex items-center justify-between text-[10px] text-slate-400">
                                <span>
                                  {task.completedItems}/{task.totalItems} items ({pct}%)
                                </span>
                                <span>
                                  <span className="text-emerald-400">{task.successCount} OK</span> ·{' '}
                                  <span className="text-rose-400">{task.failedCount} Fail</span>
                                </span>
                              </div>
                              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                                <div
                                  className="h-full rounded-full bg-gradient-to-r from-sky-500 to-indigo-400 transition-all duration-200"
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                            </div>
                          )}

                          {/* Actions */}
                          <div className="mt-2.5 flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                onWatchTask(task);
                                setOpen(false);
                              }}
                              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                                isWatching
                                  ? 'border border-emerald-500/50 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                                  : 'bg-sky-600 text-white hover:bg-sky-500'
                              }`}
                            >
                              <Eye className="h-3 w-3" />
                              {isWatching ? 'Watching Live' : 'Watch Live'}
                            </button>
                            <button
                              type="button"
                              onClick={() => onStopTask(ex.id)}
                              className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/15 px-2 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/25"
                            >
                              <Square className="h-3 w-3" />
                              Stop
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Recently finished tasks */}
              {recentTasks.length > 0 && (
                <div className="border-t border-slate-800 pt-3">
                  <div className="mb-1.5 px-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Recently Finished ({recentTasks.length})
                  </div>
                  <div className="space-y-1.5">
                    {recentTasks.map((task) => {
                      const ex = task.execution;
                      const badge = formatTriggerBadge(ex.triggerType, ex.triggeredBy);
                      const BadgeIcon = badge.Icon;
                      const ok = ex.status === 'completed' && ex.failedCount === 0;
                      const stopped = ex.status === 'stopped';
                      return (
                        <div
                          key={ex.id}
                          className="flex items-center justify-between gap-2 rounded-xl border border-slate-800/90 bg-slate-950/50 px-3 py-2"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              {ok ? (
                                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                              ) : stopped ? (
                                <Square className="h-3 w-3 shrink-0 text-amber-400" />
                              ) : (
                                <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                              )}
                              <span className="truncate text-xs font-semibold text-slate-200">
                                {ex.workflowName}
                              </span>
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                              <span
                                className={`inline-flex items-center gap-0.5 rounded border px-1 py-0.2 font-medium ${badge.className}`}
                              >
                                <BadgeIcon className="h-2.5 w-2.5" />
                                {badge.label}
                              </span>
                              <span>{ex.env}</span>
                              <span>·</span>
                              <span className="text-emerald-400">{ex.successCount} OK</span>
                              {ex.failedCount > 0 && (
                                <span className="text-rose-400">{ex.failedCount} Fail</span>
                              )}
                              <span>·</span>
                              <span className="font-mono">
                                {formatElapsed(ex.startedAt, ex.finishedAt, nowMs)}
                              </span>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              onWatchTask(task);
                              setOpen(false);
                            }}
                            className="shrink-0 rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-[10px] font-semibold text-slate-200 hover:bg-slate-700"
                          >
                            Inspect
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
