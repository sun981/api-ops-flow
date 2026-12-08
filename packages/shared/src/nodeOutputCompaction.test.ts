import { describe, expect, it } from 'vitest';
import {
  buildExternalizedLoopOutput,
  capNodeOutputForHydration,
  compactLoopOutputForStorage,
  HYDRATION_OUTPUT_MAX_ARRAY_ITEMS,
  HYDRATION_OUTPUT_MAX_BYTES,
  isExternalizedLoopOutput,
  LOOP_INLINE_ITEMS_LIMIT,
  LOOP_PREVIEW_ITEMS_LIMIT,
  utf8ByteLength,
} from './nodeOutputCompaction.js';

describe('nodeOutputCompaction', () => {
  it('keeps small loop outputs inline untouched', () => {
    const small = {
      items: Array.from({ length: 5 }, (_, i) => ({ itemIndex: i, status: 'success', extra: {} })),
      total: 5,
      completed: 5,
      successCount: 5,
      failedCount: 0,
      autoStoppedReason: null,
      aborted: false,
    };
    const res = compactLoopOutputForStorage(small, {
      executionId: 'exec_1',
      loopNodeId: 'loop_1',
    });
    expect(res.externalized).toBe(false);
    expect(res.output).toBe(small);
    expect(isExternalizedLoopOutput(res.output)).toBe(false);
  });

  it('externalizes loop output when item count exceeds threshold', () => {
    const total = LOOP_INLINE_ITEMS_LIMIT + 10;
    const large = {
      items: Array.from({ length: total }, (_, i) => ({
        itemIndex: i,
        status: 'success',
        originalRow: { id: `R${i}` },
        responseBody: { ok: true, id: `R${i}` },
        extra: { tag: `tag-${i}` },
      })),
      total,
      completed: total,
      successCount: total,
      failedCount: 0,
      autoStoppedReason: null,
      aborted: false,
    };

    const res = compactLoopOutputForStorage(large, {
      executionId: 'exec_bulk',
      loopNodeId: 'loop_main',
    });
    expect(res.externalized).toBe(true);
    expect(isExternalizedLoopOutput(res.output)).toBe(true);
    if (isExternalizedLoopOutput(res.output)) {
      expect(res.output._executionId).toBe('exec_bulk');
      expect(res.output._loopNodeId).toBe('loop_main');
      expect(res.output._totalItems).toBe(total);
      expect(res.output.items.length).toBeLessThanOrEqual(LOOP_PREVIEW_ITEMS_LIMIT);
      expect(res.output._previewCount).toBe(res.output.items.length);
      expect(res.output.total).toBe(total);
      expect(res.output.successCount).toBe(total);
      expect(res.output.failedCount).toBe(0);
    }
    expect(utf8ByteLength(JSON.stringify(res.output))).toBeLessThanOrEqual(24 * 1024);
  });

  it('externalizes loop output when serialized bytes exceed inlineMaxBytes even with few items', () => {
    const bigBody = 'x'.repeat(40_000);
    const heavy = {
      items: [
        { itemIndex: 0, responseBody: { blob: bigBody }, extra: {} },
        { itemIndex: 1, responseBody: { blob: bigBody }, extra: {} },
      ],
      total: 2,
      completed: 2,
      successCount: 2,
      failedCount: 0,
      autoStoppedReason: null,
      aborted: false,
    };
    const res = compactLoopOutputForStorage(heavy, {
      executionId: 'exec_heavy',
      loopNodeId: 'loop_1',
    });
    expect(res.externalized).toBe(true);
    expect(isExternalizedLoopOutput(res.output)).toBe(true);
    expect(utf8ByteLength(JSON.stringify(res.output))).toBeLessThanOrEqual(24 * 1024);
  });

  it('caps large non-loop outputs for hydration without injecting synthetic array strings', () => {
    const rows = Array.from({ length: 500 }, (_, i) => ({
      id: `ID-${i}`,
      name: `User ${i}`,
      note: 'a'.repeat(100),
    }));
    const excelOut = {
      fileName: 'bulk.xlsx',
      columns: ['id', 'name', 'note'],
      rows,
      items: rows,
    };

    const capped = capNodeOutputForHydration(excelOut);
    expect(capped.capped).toBe(true);
    const out = capped.output as { rows: unknown[]; items: unknown[]; fileName: string };
    expect(out.fileName).toBe('bulk.xlsx');
    expect(out.rows.length).toBeLessThanOrEqual(HYDRATION_OUTPUT_MAX_ARRAY_ITEMS);
    expect(out.rows.every((r) => typeof r === 'object' && r !== null)).toBe(true);
    expect(utf8ByteLength(JSON.stringify(out))).toBeLessThanOrEqual(HYDRATION_OUTPUT_MAX_BYTES);
  });

  it('marks externalized loop output as capped even when preview slice is small', () => {
    const ext = {
      _itemsExternalized: true as const,
      _executionId: 'exec_1',
      _loopNodeId: 'loop_1',
      _totalItems: 20000,
      _previewCount: 2,
      items: [{ itemIndex: 0 }, { itemIndex: 1 }],
      total: 20000,
      completed: 20000,
      successCount: 20000,
      failedCount: 0,
      autoStoppedReason: null,
      aborted: false,
    };
    const res = capNodeOutputForHydration(ext);
    expect(res.capped).toBe(true);
    expect(isExternalizedLoopOutput(res.output)).toBe(true);
  });

  it('strips makePreview synthetic _<key>Total keys when stripPreviewTotalKeys is enabled', () => {
    const previewObj = {
      fileName: 'data.csv',
      rows: [{ id: 1 }, { id: 2 }],
      _rowsTotal: 20000,
      items: [{ id: 1 }, { id: 2 }],
      _itemsTotal: 20000,
      _otherFlag: 123,
    };
    const res = capNodeOutputForHydration(previewObj, { stripPreviewTotalKeys: true });
    const out = res.output as Record<string, unknown>;
    expect(out._rowsTotal).toBeUndefined();
    expect(out._itemsTotal).toBeUndefined();
    expect(out._otherFlag).toBe(123);
    expect(out.rows).toHaveLength(2);
  });

  it('buildExternalizedLoopOutput from the leading items equals compacting the full output (Issue #8)', () => {
    const makeItems = (n: number, pad: number) =>
      Array.from({ length: n }, (_, i) => ({
        itemIndex: i,
        status: i % 7 === 0 ? 'failed' : 'success',
        originalRow: { code: `ROW-${i}`, note: 'x'.repeat(pad) },
        responseBody: { nested: { deep: { deeper: { deepest: { v: i } } } }, list: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] },
        extra: { serverRef: `SRV-${i}` },
      }));
    for (const [n, pad] of [
      [60, 10],
      [500, 3000],
      [2000, 40000],
    ] as const) {
      const items = makeItems(n, pad);
      const summary = { total: n, completed: n, successCount: n - 3, failedCount: 3, autoStoppedReason: null, aborted: false };
      const full = { items, ...summary };
      const compacted = compactLoopOutputForStorage(full, { executionId: 'exec_1', loopNodeId: 'loop_1' });
      expect(compacted.externalized).toBe(true);
      const lean = buildExternalizedLoopOutput(summary, items.slice(0, LOOP_PREVIEW_ITEMS_LIMIT), n, {
        executionId: 'exec_1',
        loopNodeId: 'loop_1',
      });
      expect(lean).toEqual(compacted.output);
      expect(JSON.stringify(lean)).toBe(JSON.stringify(compacted.output));
    }
  });
});
