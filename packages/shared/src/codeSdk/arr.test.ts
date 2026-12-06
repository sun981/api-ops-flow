import { describe, expect, it } from 'vitest';
import { createSdk } from './index.js';

const { arr } = createSdk();

describe('sdk.arr', () => {
  it('sortBy is stable for equal keys', () => {
    const list = [
      { n: 1, id: 'a' },
      { n: 0, id: 'b' },
      { n: 1, id: 'c' },
      { n: 0, id: 'd' },
    ];
    expect(arr.sortBy(list, 'n').map((x: { id: string }) => x.id)).toEqual(['b', 'd', 'a', 'c']);
    expect(arr.sortBy(list, 'n', 'desc').map((x: { id: string }) => x.id)).toEqual(['a', 'c', 'b', 'd']);
    expect(list[0].id).toBe('a');
  });

  it('sortBy uses Thai collation for strings', () => {
    expect(arr.sortBy([{ s: 'ข' }, { s: 'ก' }, { s: 'ค' }], 's').map((x: { s: string }) => x.s)).toEqual([
      'ก',
      'ข',
      'ค',
    ]);
  });

  it('accepts function keys', () => {
    const list = [{ t: 'a' }, { t: 'b' }, { t: 'a' }];
    expect(arr.groupBy(list, (x: { t: string }) => x.t)).toEqual({
      a: [{ t: 'a' }, { t: 'a' }],
      b: [{ t: 'b' }],
    });
    expect(arr.keyBy(list, (_x: unknown, i: number) => `row${i}`)).toEqual({
      row0: { t: 'a' },
      row1: { t: 'b' },
      row2: { t: 'a' },
    });
  });

  it('throws TypeError for bad keys', () => {
    expect(() => arr.groupBy([{ t: 1 }], 42)).toThrow(TypeError);
    expect(() => arr.groupBy([{ t: 1 }], 42)).toThrow('arr.groupBy: key must be a path string or function');
    expect(() => arr.diffBy([], [], null)).toThrow('arr.diffBy');
  });

  it('where supports OR', () => {
    const rows = [
      { s: 'active', n: 5 },
      { s: 'x', n: 50 },
      { s: 'y', n: 7 },
    ];
    expect(
      arr.where(
        rows,
        [
          { field: 's', operator: 'eq', value: 'active' },
          { field: 'n', operator: 'gt', value: '10' },
        ],
        'OR'
      )
    ).toEqual([rows[0], rows[1]]);
    expect(arr.where(rows, [])).toEqual(rows);
  });

  it('treats non-arrays as empty', () => {
    expect(arr.chunk('abc', 2)).toEqual([]);
    expect(arr.sum({ a: 1 })).toBe(0);
    expect(arr.diffBy(null, [{ id: 1 }], 'id')).toEqual({ added: [{ id: 1 }], removed: [], same: [] });
  });
});
