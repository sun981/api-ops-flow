import { describe, expect, it } from 'vitest';
import { decodeSharedJson, encodeSharedJson } from './services/codePayloadCodec.js';

function makeRows(n: number, cols = 30) {
  return Array.from({ length: n }, (_, i) =>
    Object.fromEntries(Array.from({ length: cols }, (_, c) => [`f${c}`, `ข้อมูล ${i}-${c}`]))
  );
}

describe('codePayloadCodec', () => {
  it('round-trips like JSON.stringify', () => {
    const shared = { k: 1 };
    const v = {
      a: 1,
      d: new Date('2026-12-07T00:00:00Z'),
      u: undefined,
      n: NaN,
      arr: [1, undefined, 'ก'],
      nested: { x: null },
      s1: shared,
      s2: shared,
    };
    expect(decodeSharedJson(encodeSharedJson(v))).toEqual(JSON.parse(JSON.stringify(v)));
  });

  it('sends a shared array once', () => {
    const rows = makeRows(2000);
    const p = {
      items: rows,
      originalRows: rows,
      nodes: { excel_1: { rows, items: rows } },
      context: { excel_1: { rows, items: rows }, input: { rows, items: rows } },
    };
    const enc = encodeSharedJson(p);
    expect(enc.length).toBeLessThan(JSON.stringify(rows).length * 1.2);
    const d = decodeSharedJson(enc) as any;
    expect(d.items).toBe(d.originalRows);
    expect(d.nodes.excel_1.rows).toBe(d.items);
    expect(d.context.input.items).toBe(d.items);
    expect(d).toEqual(JSON.parse(JSON.stringify(p)));
  });

  it('falls back to plain JSON when data uses marker keys', () => {
    const shared = { z: 1 };
    const v = { row: { $__ref: 3, $__def: 'x' }, again: shared, again2: shared };
    const enc = encodeSharedJson(v);
    expect(enc.startsWith('{"$__enc"')).toBe(false);
    expect(decodeSharedJson(enc)).toEqual(JSON.parse(JSON.stringify(v)));
  });

  it('throws on cycles like JSON.stringify', () => {
    const o: any = {};
    o.self = o;
    expect(() => encodeSharedJson(o)).toThrow(TypeError);
  });

  it('decodes plain JSON unchanged', () => {
    expect(decodeSharedJson('{"a":[1,2]}')).toEqual({ a: [1, 2] });
  });
});
