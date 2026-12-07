import { afterEach, describe, expect, it } from 'vitest';
import { buildCodeStdinPayload, detectPythonBinary, runUserCode } from './services/codeRunner.js';

function makeRows(n: number, cols = 30): Array<Record<string, unknown>> {
  return Array.from({ length: n }, (_, i) =>
    Object.fromEntries(Array.from({ length: cols }, (_, c) => [`f${c}`, `ข้อมูล ${i}-${c}`]))
  );
}

describe('Code payload sharing', () => {
  const rows = makeRows(2000);
  const sheetInput = {
    mode: 'all_items' as const,
    items: rows,
    originalRows: rows,
    nodes: { excel_1: { rows, items: rows } },
    context: { excel_1: { rows, items: rows }, input: { rows, items: rows } },
  };

  it('payload sends a shared sheet once', () => {
    const payload = buildCodeStdinPayload({
      ...sheetInput,
      language: 'javascript',
      code: 'return nodes.excel_1.rows.length + context.input.items.length;',
    });
    expect(payload.length).toBeLessThan(JSON.stringify(rows).length * 1.3);
  });

  it('JS child sees shared refs', async () => {
    const r = await runUserCode({
      ...sheetInput,
      language: 'javascript',
      code: 'return nodes.excel_1.rows.length + context.input.items.length;',
    });
    expect(r.result).toBe(4000);
  });

  it.skipIf(!detectPythonBinary())('Python child sees shared refs', async () => {
    const r = await runUserCode({
      ...sheetInput,
      language: 'python',
      code: 'return len(nodes["excel_1"]["rows"]) + len(context["input"]["items"])',
    });
    expect(r.result).toBe(4000);
  });

  it('legacy per_item mutation is visible through originalRow', async () => {
    const r0 = { a: 1 };
    const r = await runUserCode({
      language: 'javascript',
      mode: 'per_item',
      items: [r0],
      originalRows: [r0],
      code: 'item.a = 2; return originalRow.a;',
    });
    expect(r.result).toEqual([2]);
  });
});
