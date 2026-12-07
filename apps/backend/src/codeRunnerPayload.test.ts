import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_JS_CODE, DEFAULT_JS_PER_ITEM_CODE } from '@api-ops/shared';
import {
  buildCodeStdinPayload,
  detectCodeContextUsage,
  detectPythonBinary,
  getCodeMaxOutputBytes,
  runUserCode,
} from './services/codeRunner.js';
import { decodeSharedJson } from './services/codePayloadCodec.js';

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

describe('detectCodeContextUsage', () => {
  const cases: Array<[string, string, 'javascript' | 'python', boolean, boolean]> = [
    ['DEFAULT_JS_CODE', DEFAULT_JS_CODE, 'javascript', false, false],
    ['DEFAULT_JS_PER_ITEM_CODE', DEFAULT_JS_PER_ITEM_CODE, 'javascript', false, false],
    ['nodes ref', 'return nodes.excel_1.rows.length;', 'javascript', true, false],
    ['context ref', 'return context.loop.item;', 'javascript', false, true],
    ['globalThis bracket', "return globalThis['nodes'];", 'javascript', true, false],
    ['inline comment counts', 'const x = 1; // context', 'javascript', false, true],
    ['word boundary', 'const nodesCount = 1;', 'javascript', false, false],
    ['python comment', '# nodes and context\nreturn inputs.get("id")', 'python', false, false],
    ['python context', 'return context["excel_1"]', 'python', false, true],
  ];
  it.each(cases)('%s', (_name, code, language, nodes, context) => {
    expect(detectCodeContextUsage(code, language)).toEqual({ nodes, context });
  });
});

describe('Code output cap', () => {
  const original = process.env.CODE_MAX_OUTPUT_MB;
  afterEach(() => {
    if (original === undefined) delete process.env.CODE_MAX_OUTPUT_MB;
    else process.env.CODE_MAX_OUTPUT_MB = original;
  });
  const MB = 1024 * 1024;

  it('getCodeMaxOutputBytes defaults, clamps and falls back', () => {
    delete process.env.CODE_MAX_OUTPUT_MB;
    expect(getCodeMaxOutputBytes()).toBe(128 * MB);
    process.env.CODE_MAX_OUTPUT_MB = '0';
    expect(getCodeMaxOutputBytes()).toBe(1 * MB);
    process.env.CODE_MAX_OUTPUT_MB = '5000';
    expect(getCodeMaxOutputBytes()).toBe(1024 * MB);
    process.env.CODE_MAX_OUTPUT_MB = 'abc';
    expect(getCodeMaxOutputBytes()).toBe(128 * MB);
    process.env.CODE_MAX_OUTPUT_MB = '2.9';
    expect(getCodeMaxOutputBytes()).toBe(2 * MB);
  });

  it('output over the cap fails with the effective limit', async () => {
    process.env.CODE_MAX_OUTPUT_MB = '1';
    await expect(
      runUserCode({
        language: 'javascript',
        mode: 'all_items',
        code: "return 'x'.repeat(2 * 1024 * 1024);",
      })
    ).rejects.toThrow('Code execution output exceeded maximum size limit (1 MB)');
  });

  it('30k-row map now fits under the default', async () => {
    delete process.env.CODE_MAX_OUTPUT_MB;
    const r = await runUserCode({
      language: 'javascript',
      mode: 'all_items',
      timeoutMs: 30000,
      code: "return Array.from({length:30000},(_,i)=>Object.fromEntries(Array.from({length:30},(_,c)=>['f'+c,'ข้อมูล '+i])))",
    });
    expect((r.result as unknown[]).length).toBe(30000);
  });

  it('multi-byte output survives chunk boundaries', async () => {
    const r = await runUserCode({
      language: 'javascript',
      mode: 'all_items',
      code: "return 'ก'.repeat(300000);",
    });
    expect(r.result).toBe('ก'.repeat(300000));
  });
});

describe('Code payload slimming', () => {
  it('loop-style payload stays small', () => {
    const rows = makeRows(30000);
    const ctx = { excel_1: { rows, items: rows }, loop: { item: rows[0] } };
    const payload = buildCodeStdinPayload({
      language: 'javascript',
      mode: 'per_item',
      singleItemMode: true,
      code: DEFAULT_JS_CODE,
      inputs: { id: 'REC-1' },
      item: rows[0],
      originalRow: rows[0],
      nodes: ctx,
      context: ctx,
    });
    expect(payload.length).toBeLessThan(100_000);
  });

  it('all_items omits originalRows', () => {
    const payload = buildCodeStdinPayload({
      language: 'javascript',
      mode: 'all_items',
      code: 'return 1;',
      items: [{ a: 1 }],
      originalRows: Array.from({ length: 10 }, (_, i) => ({ i })),
    });
    expect((decodeSharedJson(payload) as { originalRows: unknown[] }).originalRows).toEqual([]);
  });
});
