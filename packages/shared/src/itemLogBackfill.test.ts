import { describe, expect, it } from 'vitest';
import type { ExecutionItemLog } from './types.js';
import { isSlimExecutionItemLog, toSlimExecutionItemLog } from './types.js';
import { backfillExecutionItemLogs, createItemLogBackfiller, mergeItemLogsById } from './itemLogBackfill.js';

function item(id: string, itemIndex: number, createdAt = `2026-12-08T00:00:0${itemIndex % 10}.000Z`): ExecutionItemLog {
  return {
    id,
    executionId: 'exec_1',
    loopNodeId: 'loop_1',
    itemIndex,
    status: 'success',
    originalRow: { row: itemIndex },
    mappedPayload: { v: itemIndex },
    httpMethod: 'POST',
    requestUrl: 'http://x/y',
    maskedHeaders: { Authorization: '***' },
    requestBody: { v: itemIndex },
    httpStatus: 200,
    responseBody: { ok: true },
    errorMessage: null,
    durationMs: 3,
    createdAt,
  };
}

function pager(rows: ExecutionItemLog[]) {
  const calls: Array<[number, number]> = [];
  const fetchPage = async (offset: number, limit: number) => {
    calls.push([offset, limit]);
    return { items: rows.slice(offset, offset + limit), totalAll: rows.length };
  };
  return { fetchPage, calls };
}

describe('Issue #8 Stage 3 — slim item:logged + item backfill', () => {
  it('toSlimExecutionItemLog keeps only list fields and is detected as slim', () => {
    const full = item('a', 1);
    const slim = toSlimExecutionItemLog(full);
    expect(isSlimExecutionItemLog(slim)).toBe(true);
    expect(isSlimExecutionItemLog(full)).toBe(false);
    expect(Object.keys(slim).sort()).toEqual(
      [
        '_slim',
        'createdAt',
        'durationMs',
        'errorMessage',
        'executionId',
        'httpMethod',
        'httpStatus',
        'id',
        'itemIndex',
        'loopNodeId',
        'status',
      ].sort()
    );
  });

  it('pages until every wanted id is found, then stops', async () => {
    const rows = Array.from({ length: 10 }, (_, i) => item(`r${i}`, i));
    const { fetchPage, calls } = pager(rows);
    const got = await backfillExecutionItemLogs(fetchPage, new Set(['r1', 'r4']), { pageSize: 3 });
    expect(calls).toEqual([
      [0, 3],
      [3, 3],
    ]);
    expect(got?.map((r) => r.id)).toEqual(['r0', 'r1', 'r2', 'r3', 'r4', 'r5']);
  });

  it('stops at the end of the pages when an id is never found', async () => {
    const rows = Array.from({ length: 5 }, (_, i) => item(`r${i}`, i));
    const { fetchPage, calls } = pager(rows);
    const got = await backfillExecutionItemLogs(fetchPage, new Set(['missing']), { pageSize: 2 });
    expect(calls.map((c) => c[0])).toEqual([0, 2, 4]);
    expect(got).toHaveLength(5);
  });

  it('reads nothing when no id is wanted, and returns null when cancelled', async () => {
    const rows = [item('r0', 0), item('r1', 1)];
    const a = pager(rows);
    expect(await backfillExecutionItemLogs(a.fetchPage, new Set())).toEqual([]);
    expect(a.calls).toEqual([]);

    let cancelled = false;
    const b = pager(rows);
    const fetchPage = async (offset: number, limit: number) => {
      const page = await b.fetchPage(offset, limit);
      cancelled = true;
      return page;
    };
    expect(
      await backfillExecutionItemLogs(fetchPage, new Set(['r1']), { pageSize: 1, isCancelled: () => cancelled })
    ).toBeNull();
  });

  it('a row inserted mid-backfill only repeats a row; merge by id absorbs it', async () => {
    const rows = [item('r0', 0), item('r2', 2), item('r3', 3)];
    let first = true;
    const fetchPage = async (offset: number, limit: number) => {
      const page = { items: rows.slice(offset, offset + limit), totalAll: rows.length };
      if (first) {
        first = false;
        rows.splice(1, 0, item('r1', 1)); // concurrency: a lower itemIndex lands after page 1
      }
      return page;
    };
    const got = await backfillExecutionItemLogs(fetchPage, new Set(['r3']), { pageSize: 2 });
    // r2 is read twice; r1 (inserted after the backfill started) reaches the client live, in full.
    expect(got?.map((r) => r.id)).toEqual(['r0', 'r2', 'r2', 'r3']);
    const merged = mergeItemLogsById([item('r1', 1)], got ?? []);
    expect(merged.map((r) => r.id)).toEqual(['r0', 'r1', 'r2', 'r3']);
  });

  it('backfiller: one debounced backfill per slim burst, skips ids already received in full', async () => {
    const rows = Array.from({ length: 6 }, (_, i) => item(`r${i}`, i));
    const { fetchPage, calls } = pager(rows);
    const received: string[][] = [];
    const bf = createItemLogBackfiller({
      fetchPage,
      onItems: (items) => received.push(items.map((r) => r.id)),
      debounceMs: 5,
      pageSize: 2,
    });
    bf.noteFull('r0');
    bf.noteSlim('r0'); // already full: nothing to do
    await bf.flush();
    expect(calls).toEqual([]);

    bf.noteSlim('r1');
    bf.noteSlim('r3');
    await new Promise((r) => setTimeout(r, 30));
    expect(calls.map((c) => c[0])).toEqual([0, 2]);
    expect(received).toEqual([['r0', 'r1', 'r2', 'r3']]);

    bf.noteSlim('r2'); // read in the last backfill: known
    await bf.flush();
    expect(calls).toHaveLength(2);
    bf.dispose();
  });

  it('backfiller: flush runs a scheduled backfill at once; errors retry, then give up', async () => {
    const rows = [item('r0', 0)];
    let failuresLeft = 1;
    const errors: unknown[] = [];
    const received: string[] = [];
    const bf = createItemLogBackfiller({
      fetchPage: async (offset, limit) => {
        if (failuresLeft-- > 0) throw new Error('boom');
        return { items: rows.slice(offset, offset + limit), totalAll: rows.length };
      },
      onItems: (items) => received.push(...items.map((r) => r.id)),
      onError: (err) => errors.push(err),
      debounceMs: 10_000,
      retryDelayMs: 5,
    });
    bf.noteSlim('r0');
    await bf.flush(); // fails, retry scheduled in 5 ms
    expect(errors).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 30));
    expect(received).toEqual(['r0']);

    let calls = 0;
    const gaveUp = createItemLogBackfiller({
      fetchPage: async () => {
        calls += 1;
        throw new Error('down');
      },
      onItems: () => undefined,
      retryDelayMs: 1,
      maxAttempts: 2,
    });
    gaveUp.noteSlim('x');
    await gaveUp.flush();
    await new Promise((r) => setTimeout(r, 30));
    expect(calls).toBe(2);
  });

  it('backfiller: dispose cancels an in-flight backfill before onItems', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const received: string[] = [];
    const bf = createItemLogBackfiller({
      fetchPage: async () => {
        await gate;
        return { items: [item('r0', 0)], totalAll: 1 };
      },
      onItems: (items) => received.push(...items.map((r) => r.id)),
    });
    bf.noteSlim('r0');
    const done = bf.flush();
    bf.dispose();
    release();
    await done;
    expect(received).toEqual([]);
  });

  it('mergeItemLogsById replaces by id and orders by itemIndex then createdAt', () => {
    const prev = [item('b', 2), item('a2', 1, '2026-12-08T00:00:09.000Z')];
    const fresh = { ...item('b', 2), status: 'failed' as const };
    const merged = mergeItemLogsById(prev, [fresh, item('a1', 1, '2026-12-08T00:00:01.000Z'), item('c', 0)]);
    expect(merged.map((r) => r.id)).toEqual(['c', 'a1', 'a2', 'b']);
    expect(merged.find((r) => r.id === 'b')?.status).toBe('failed');
    expect(mergeItemLogsById(prev, [])).toBe(prev);
  });
});
