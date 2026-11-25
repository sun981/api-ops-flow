import { eq } from 'drizzle-orm';
import type { EnvType, ExecutionSummary, NotifyOn } from '@api-ops/shared';
import type { DbContext } from '../db/index.js';
import { workflows } from '../db/schema.js';

function matchCronField(field: string, value: number, min: number, max: number): boolean {
  const trimmed = field.trim();
  if (trimmed === '*') return true;

  for (const part of trimmed.split(',')) {
    const segment = part.trim();
    if (!segment) continue;

    let rangePart = segment;
    let step = 1;
    if (segment.includes('/')) {
      const [lhs, rhs] = segment.split('/');
      rangePart = lhs;
      const parsedStep = Number(rhs);
      if (!Number.isInteger(parsedStep) || parsedStep <= 0) return false;
      step = parsedStep;
    }

    if (rangePart === '*') {
      if ((value - min) % step === 0) return true;
      continue;
    }

    if (rangePart.includes('-')) {
      const [startStr, endStr] = rangePart.split('-');
      const start = Number(startStr);
      const end = Number(endStr);
      if (!Number.isInteger(start) || !Number.isInteger(end)) return false;
      if (value >= start && value <= end && (value - start) % step === 0) {
        return true;
      }
      continue;
    }

    const single = Number(rangePart);
    if (!Number.isInteger(single) || single < min || single > max) return false;
    if (value === single) return true;
  }

  return false;
}

export function isValidCronExpression(expr: string): boolean {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return false;
  const fieldPattern = /^(\*|\d+(-\d+)?)(\/\d+)?(,(\*|\d+(-\d+)?)(\/\d+)?)*$/;
  return parts.every((p) => fieldPattern.test(p));
}

/**
 * Evaluates a standard 5-field cron expression (`minute hour dayOfMonth month dayOfWeek`)
 * against the provided Date in local server time.
 */
export function matchesCronExpression(expr: string, date: Date): boolean {
  if (!isValidCronExpression(expr)) return false;
  const [minF, hourF, domF, monthF, dowF] = expr.trim().split(/\s+/);
  const minute = date.getMinutes();
  const hour = date.getHours();
  const dom = date.getDate();
  const month = date.getMonth() + 1;
  const dow = date.getDay(); // 0 (Sun) - 6 (Sat)

  return (
    matchCronField(minF, minute, 0, 59) &&
    matchCronField(hourF, hour, 0, 23) &&
    matchCronField(domF, dom, 1, 31) &&
    matchCronField(monthF, month, 1, 12) &&
    (matchCronField(dowF, dow, 0, 7) || (dow === 0 && matchCronField(dowF, 7, 0, 7)))
  );
}

export async function sendExecutionNotification(
  ctx: DbContext,
  summary: ExecutionSummary
): Promise<void> {
  // Never spam webhooks for dry_run or run_to_node debug runs
  if (summary.mode === 'dry_run' || summary.mode === 'run_to_node') return;

  try {
    const wfRow = await ctx.db
      .select()
      .from(workflows)
      .where(eq(workflows.id, summary.workflowId))
      .get();
    if (!wfRow) return;

    const url = (wfRow.notifyWebhookUrl ?? '').trim();
    const notifyOn = (wfRow.notifyOn ?? 'never') as NotifyOn;
    if (!url || notifyOn === 'never') return;

    const hasError = summary.status === 'failed' || summary.failedCount > 0;
    if (notifyOn === 'errors_only' && !hasError) return;

    const icon = summary.status === 'completed' && summary.failedCount === 0 ? '✅' : '⚠️';
    const text = [
      `${icon} [API Ops Flow] ${summary.workflowName} (${summary.env}) — ${summary.status.toUpperCase()}`,
      `Items: ${summary.totalItems} | OK: ${summary.successCount} | Failed: ${summary.failedCount} | Skipped: ${summary.skippedCount}`,
      summary.error ? `Error: ${summary.error}` : null,
      `Execution ID: ${summary.id}`,
    ]
      .filter(Boolean)
      .join('\n');

    const payload = {
      text, // Slack & MS Teams Incoming Webhook standard field
      content: text, // Discord compatibility
      event: 'execution.finished',
      execution: summary,
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    console.warn(
      `[API Ops Flow] Notification webhook failed for execution ${summary.id}:`,
      err instanceof Error ? err.message : String(err)
    );
  }
}

export interface SchedulerHandle {
  stop: () => void;
  tick: (now?: Date) => Promise<number>;
}

export function startSchedulerLoop(
  ctx: DbContext,
  triggerExecution: (params: {
    workflowId: string;
    env: EnvType;
    triggeredBy: string;
    triggerType: 'schedule';
  }) => Promise<unknown>,
  options?: { autoStart?: boolean; intervalMs?: number }
): SchedulerHandle {
  const lastFiredMinuteByWf = new Map<string, string>();

  const tick = async (now = new Date()): Promise<number> => {
    const minuteKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}T${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

    let triggeredCount = 0;
    try {
      const allWorkflows = await ctx.db.select().from(workflows).all();
      for (const wf of allWorkflows) {
        if (!wf.scheduleEnabled || !wf.scheduleCron?.trim()) continue;
        if (lastFiredMinuteByWf.get(wf.id) === minuteKey) continue;
        if (!matchesCronExpression(wf.scheduleCron, now)) continue;

        lastFiredMinuteByWf.set(wf.id, minuteKey);
        triggeredCount += 1;
        const env = (wf.defaultEnv || 'DEV') as EnvType;
        void triggerExecution({
          workflowId: wf.id,
          env,
          triggeredBy: `cron:${wf.scheduleCron}`,
          triggerType: 'schedule',
        }).catch((err) => {
          console.warn(
            `[API Ops Flow] Scheduled run failed for workflow ${wf.id}:`,
            err instanceof Error ? err.message : String(err)
          );
        });
      }
    } catch (err) {
      console.warn('[API Ops Flow] Scheduler tick error:', err instanceof Error ? err.message : String(err));
    }
    return triggeredCount;
  };

  let timer: ReturnType<typeof setInterval> | null = null;
  if (options?.autoStart !== false) {
    timer = setInterval(() => {
      void tick();
    }, options?.intervalMs ?? 30_000);
    // Prevent scheduler interval from keeping test/CLI processes alive unnecessarily
    timer.unref?.();
  }

  return {
    tick,
    stop: () => {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    },
  };
}
