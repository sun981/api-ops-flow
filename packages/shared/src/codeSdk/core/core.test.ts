import { describe, expect, it } from 'vitest';
import { normalizeDigits } from './digits.js';
import { parseNumberText } from './numbers.js';
import { formatDatePattern, getZonedParts } from './dates.js';
import { getBySegments, setBySegments, splitPathSegments } from './paths.js';
import { parseBooleanValue } from './booleans.js';
import { compareConditionValues, parseNumericOperand } from './compare.js';
import { normalizeJoinKey } from './keys.js';
import { resolveExpressionValue } from '../../expression.js';

describe('codeSdk/core', () => {
  it('parseNumberText classifies text', () => {
    expect(parseNumberText('1,000')).toEqual({ kind: 'ok', value: 1000 });
    expect(parseNumberText('')).toEqual({ kind: 'empty' });
    expect(parseNumberText('  ')).toEqual({ kind: 'empty' });
    expect(parseNumberText('abc')).toEqual({ kind: 'invalid' });
    expect(parseNumberText('Infinity')).toEqual({ kind: 'ok', value: Infinity });
    // Thai digits / inner whitespace are NOT handled here (pipes must not change).
    expect(parseNumberText('๑๒')).toEqual({ kind: 'invalid' });
    expect(parseNumberText('1 200')).toEqual({ kind: 'invalid' });
  });

  it('normalizeDigits converts Thai digits', () => {
    expect(normalizeDigits('๑,๒๐๐')).toBe('1,200');
    expect(normalizeDigits('๐๑๒๓๔๕๖๗๘๙')).toBe('0123456789');
  });

  it('formatDatePattern supports BBBB (Buddhist era)', () => {
    expect(formatDatePattern(new Date('2025-12-01T00:00:00Z'), 'DD/MM/BBBB')).toBe('01/12/2568');
    expect(formatDatePattern(new Date('2025-11-30T20:00:00Z'), 'DD/MM/BBBB', 'Asia/Bangkok')).toBe(
      '01/12/2568'
    );
    expect(formatDatePattern(new Date('2025-11-30T20:00:00Z'), 'YYYY-MM-DD HH:mm', '+07:00')).toBe(
      '2025-12-01 03:00'
    );
  });

  it('getZonedParts returns wall-clock parts and offset', () => {
    expect(getZonedParts(new Date('2025-11-30T20:00:00Z'), 'Asia/Bangkok')).toEqual({
      year: 2025,
      month: 12,
      day: 1,
      hour: 3,
      minute: 0,
      second: 0,
      offsetMinutes: 420,
    });
    expect(getZonedParts(new Date('2025-11-30T20:00:00Z'), 'UTC').offsetMinutes).toBe(0);
    expect(getZonedParts(new Date('2025-11-30T20:00:00Z'), '-05:30').offsetMinutes).toBe(-330);
  });

  it('splitPathSegments / getBySegments / setBySegments', () => {
    expect(splitPathSegments('a.b[0]["x y"]')).toEqual(['a', 'b', 0, 'x y']);
    expect(splitPathSegments('$.a')).toEqual(['a']);
    expect(getBySegments({ a: { b: [{ c: 1 }] } }, ['a', 'b', 0, 'c'])).toBe(1);
    expect(getBySegments({ a: {} }, ['a', '__proto__'])).toBeUndefined();
    const t: Record<string, unknown> = {};
    setBySegments(t, ['a', 'b', 1], 5);
    expect((t.a as { b: unknown[] }).b[1]).toBe(5);
  });

  it('moved helpers keep behaviour', () => {
    expect(parseBooleanValue('ใช่')).toBe(true);
    expect(parseNumericOperand('')).toBeNull();
    expect(parseNumericOperand('1,000')).toBe(1000);
    expect(compareConditionValues('5', 'in_range', '1..10')).toBe(true);
    expect(normalizeJoinKey(' 007 ')).toBe('007');
  });

  it('date pipe gains BBBB', () => {
    expect(resolveExpressionValue("{{d | date('DD/MM/BBBB')}}", { d: '2025-12-01T00:00:00Z' })).toBe(
      '01/12/2568'
    );
  });
});
