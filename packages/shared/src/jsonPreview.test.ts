import { describe, expect, it } from 'vitest';
import { buildJsonDisplayPreview, trimJsonSample } from './jsonPreview.js';

describe('buildJsonDisplayPreview', () => {
  it('returns full pretty JSON when the value is small', () => {
    const value = { a: 1, list: [1, 2, 3] };
    const res = buildJsonDisplayPreview(value);
    expect(res.truncated).toBe(false);
    expect(res.text).toBe(JSON.stringify(value, null, 2));
    expect(res.rootItemCount).toBeNull();
  });

  it('caps long arrays and reports how many items were hidden', () => {
    const rows = Array.from({ length: 5000 }, (_, i) => ({ id: i }));
    const res = buildJsonDisplayPreview(rows, { maxArrayItems: 10 });
    expect(res.truncated).toBe(true);
    expect(res.rootItemCount).toBe(5000);
    expect(res.text).toContain('"id": 9');
    expect(res.text).not.toContain('"id": 10');
    expect(res.text).toContain('4,990 more items');
    expect(res.hiddenArrayItems).toBe(4990);
  });

  it('caps nested arrays, wide objects and long strings', () => {
    const wide = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`k${i}`, i]));
    const value = { body: { items: Array.from({ length: 80 }, (_, i) => i) }, wide, s: 'x'.repeat(5000) };
    const res = buildJsonDisplayPreview(value, { maxArrayItems: 20, maxObjectKeys: 50, maxStringChars: 100 });
    expect(res.truncated).toBe(true);
    expect(res.text).toContain('60 more items');
    expect(res.text).toContain('250 more keys');
    expect(res.text).toContain('+4,900 chars');
    expect(res.text).not.toContain('"k50"');
  });

  it('hard-caps the final text length', () => {
    const value = Array.from({ length: 50 }, () => 'y'.repeat(900));
    const res = buildJsonDisplayPreview(value, { maxStringChars: 1000, maxChars: 2000 });
    expect(res.truncated).toBe(true);
    expect(res.text.length).toBeLessThan(2200);
    expect(res.text).toContain('display truncated');
  });

  it('stops at max depth without throwing on deep nesting', () => {
    let deep: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < 40; i++) deep = { child: deep };
    const res = buildJsonDisplayPreview(deep, { maxDepth: 5 });
    expect(res.truncated).toBe(true);
    expect(res.text).toContain('[nested');
  });

  it('formats primitives and undefined safely', () => {
    expect(buildJsonDisplayPreview('hello').text).toBe('"hello"');
    expect(buildJsonDisplayPreview(42).text).toBe('42');
    expect(buildJsonDisplayPreview(undefined).text).toBe('undefined');
  });

  it('does not mutate the input value', () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({ id: i }));
    buildJsonDisplayPreview(rows, { maxArrayItems: 5 });
    expect(rows).toHaveLength(30);
  });
});

describe('trimJsonSample', () => {
  it('keeps the shape while slicing arrays without inserting markers', () => {
    const sample = { data: Array.from({ length: 100 }, (_, i) => ({ id: i, tags: [1, 2, 3, 4, 5] })) };
    const trimmed = trimJsonSample(sample, { maxArrayItems: 3 }) as {
      data: Array<{ id: number; tags: number[] }>;
    };
    expect(trimmed.data).toHaveLength(3);
    expect(trimmed.data[0].tags).toEqual([1, 2, 3]);
    expect(JSON.stringify(trimmed)).not.toContain('more items');
  });

  it('returns the same value when nothing needs trimming', () => {
    const sample = { a: [1, 2] };
    expect(trimJsonSample(sample)).toEqual(sample);
  });
});
