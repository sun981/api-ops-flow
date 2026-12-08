import type { ExecutionItemLog } from './types.js';

/**
 * Issue #8 Stage 3: the SSE replay buffer keeps `item:logged` events with a slim item, so a client
 * that connects (or reconnects) mid-run gets full items for the replayed rows from
 * `GET /api/executions/:id/items` instead. These helpers are shared by the live drawer and the
 * dry-run panel.
 */

/** One page of `GET /api/executions/:id/items` (no status filter). */
export type ItemLogPageFetcher = (
  offset: number,
  limit: number
) => Promise<{ items: ExecutionItemLog[]; totalAll: number }>;

export const ITEM_LOG_BACKFILL_PAGE_SIZE = 1000;

/**
 * Reads item-log pages from offset 0 until every id in `wantedIds` has been seen or the pages run
 * out, and returns every item read (more than `wantedIds`: whole pages). Rows inserted while it
 * pages can shift a page by a row; that only repeats a row, and the caller merges by id.
 * Every replayed slim item is already in SQLite (the engine inserts before it emits), so the
 * pages that matter exist when this runs. Returns `null` when `isCancelled()` turns true.
 */
export async function backfillExecutionItemLogs(
  fetchPage: ItemLogPageFetcher,
  wantedIds: ReadonlySet<string>,
  opts: { pageSize?: number; isCancelled?: () => boolean } = {}
): Promise<ExecutionItemLog[] | null> {
  const pageSize = Math.max(1, Math.floor(opts.pageSize ?? ITEM_LOG_BACKFILL_PAGE_SIZE));
  const missing = new Set(wantedIds);
  const fetched: ExecutionItemLog[] = [];
  let offset = 0;
  while (missing.size > 0) {
    if (opts.isCancelled?.()) return null;
    const page = await fetchPage(offset, pageSize);
    if (opts.isCancelled?.()) return null;
    for (const item of page.items) {
      fetched.push(item);
      missing.delete(item.id);
    }
    offset += page.items.length;
    if (page.items.length === 0 || offset >= page.totalAll) break;
  }
  return fetched;
}

export interface ItemLogBackfiller {
  /** A full item arrived live: its id needs no backfill. */
  noteFull(id: string): void;
  /** A slim item was replayed: schedule a backfill (debounced) unless its id is already known. */
  noteSlim(id: string): void;
  /** Runs any pending or scheduled backfill now and resolves when none is left in flight. */
  flush(): Promise<void>;
  /** Stops scheduling; an in-flight backfill is cancelled before it calls `onItems`. */
  dispose(): void;
}

/**
 * Collects the slim ids of a replayed SSE burst and loads their full items with
 * {@link backfillExecutionItemLogs} once the burst goes quiet (`debounceMs`). `onItems` gets every
 * item read; merge it with {@link mergeItemLogsById}. A failed backfill is retried after
 * `retryDelayMs`, up to `maxAttempts` times in a row, then its ids are dropped.
 */
export function createItemLogBackfiller(opts: {
  fetchPage: ItemLogPageFetcher;
  onItems: (items: ExecutionItemLog[]) => void;
  onError?: (err: unknown) => void;
  debounceMs?: number;
  retryDelayMs?: number;
  maxAttempts?: number;
  pageSize?: number;
}): ItemLogBackfiller {
  const debounceMs = opts.debounceMs ?? 250;
  const retryDelayMs = opts.retryDelayMs ?? 2000;
  const maxAttempts = Math.max(1, opts.maxAttempts ?? 3);
  const known = new Set<string>();
  const pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running: Promise<void> | null = null;
  let disposed = false;
  let failures = 0;

  const schedule = (delayMs: number) => {
    if (disposed || timer || running || pending.size === 0) return;
    timer = setTimeout(() => {
      timer = null;
      void run();
    }, delayMs);
  };

  const run = (): Promise<void> => {
    if (running) return running;
    if (disposed || pending.size === 0) return Promise.resolve();
    const wanted = new Set(pending);
    running = (async () => {
      try {
        const got = await backfillExecutionItemLogs(opts.fetchPage, wanted, {
          pageSize: opts.pageSize,
          isCancelled: () => disposed,
        });
        if (!got || disposed) return;
        failures = 0;
        for (const item of got) {
          known.add(item.id);
          pending.delete(item.id);
        }
        // Not found at all (e.g. the execution was deleted): give up on those ids.
        for (const id of wanted) pending.delete(id);
        if (got.length > 0) opts.onItems(got);
      } catch (err) {
        failures += 1;
        opts.onError?.(err);
        if (failures >= maxAttempts) {
          failures = 0;
          for (const id of wanted) pending.delete(id);
        }
      } finally {
        running = null;
        schedule(failures > 0 ? retryDelayMs : debounceMs);
      }
    })();
    return running;
  };

  return {
    noteFull(id) {
      known.add(id);
      pending.delete(id);
    },
    noteSlim(id) {
      if (disposed || known.has(id)) return;
      pending.add(id);
      schedule(debounceMs);
    },
    async flush() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (running) await running;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      await run();
    },
    dispose() {
      disposed = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      pending.clear();
    },
  };
}

/**
 * Merges `incoming` into `prev` by id (an incoming item replaces the one with its id) and returns
 * the list ordered by `itemIndex`, then `createdAt`, the items endpoint's order. Returns `prev`
 * itself when `incoming` is empty.
 */
export function mergeItemLogsById(
  prev: readonly ExecutionItemLog[],
  incoming: readonly ExecutionItemLog[]
): ExecutionItemLog[] {
  if (incoming.length === 0) return prev as ExecutionItemLog[];
  const byId = new Map<string, ExecutionItemLog>();
  for (const item of prev) byId.set(item.id, item);
  for (const item of incoming) byId.set(item.id, item);
  return [...byId.values()].sort(
    (a, b) =>
      a.itemIndex - b.itemIndex || (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0)
  );
}
