/**
 * Characterization tests: pin today's behaviour of the number / bool / string / date
 * primitives used by expression pipes, Field Mapper casts and If-node operands
 * before they move into `codeSdk/core`. Expected values were recorded from the
 * pre-refactor code and must never be edited to make a refactor pass.
 */
import { describe, expect, it } from 'vitest';
import {
  compareConditionValues,
  evaluateMappingRule,
  getByPath,
  normalizeJoinKey,
  parseBooleanValue,
  resolveExpressionValue,
  setByPath,
} from './index.js';
import type { FieldMappingRule, FieldTransformConfig } from './index.js';

const NBSP_1200 = '1 200';
const NNBSP_1200 = '1 200';

const pipe = (p: string, v: unknown) => resolveExpressionValue(`{{v | ${p}}}`, { v });

const castRule = (castType: FieldTransformConfig['castType']): FieldMappingRule =>
  ({
    targetPath: 'x',
    sourceMode: 'column',
    sourceColumn: 'v',
    concatColumns: [],
    concatSeparator: ' ',
    splitDelimiter: ' ',
    splitIndex: 0,
    transforms: { trim: true, caseMode: 'none', castType, lookupTable: [] },
  }) as FieldMappingRule;
const cast = (castType: FieldTransformConfig['castType'], v: unknown) =>
  evaluateMappingRule({ v }, castRule(castType));

describe('pipe | number', () => {
  it.each<[unknown, unknown]>([
    [null, 0],
    [undefined, 0],
    [true, true],
    [false, false],
    [NaN, NaN],
    [Infinity, Infinity],
    ['Infinity', Infinity],
    ['', 0],
    [' ', 0],
    ['1,000', 1000],
    ['1 200', '1 200'],
    [NBSP_1200, NBSP_1200],
    [NNBSP_1200, NNBSP_1200],
    ['๑๒', '๑๒'],
    ['abc', 'abc'],
    [0, 0],
    ['0012', 12],
  ])('%j → %j', (v, expected) => {
    expect(pipe('number', v)).toEqual(expected);
  });
});

describe('pipe | bool', () => {
  it.each<[unknown, boolean]>([
    [null, false],
    [undefined, false],
    [true, true],
    [false, false],
    [NaN, false],
    [Infinity, true],
    ['Infinity', false],
    ['', false],
    [' ', false],
    ['1,000', false],
    ['abc', false],
    [0, false],
    ['0012', false],
    ['ใช่', true],
  ])('%j → %j', (v, expected) => {
    expect(pipe('bool', v)).toBe(expected);
  });
});

describe('pipe | string', () => {
  it.each<[unknown, string]>([
    [null, ''],
    [undefined, ''],
    [true, 'true'],
    [NaN, 'NaN'],
    ['', ''],
    [' ', ' '],
    ['1,000', '1,000'],
    [0, '0'],
    ['0012', '0012'],
    [{ a: 1 }, '{"a":1}'],
  ])('%j → %j', (v, expected) => {
    expect(pipe('string', v)).toBe(expected);
  });
});

describe("pipe | date('YYYY-MM-DD')", () => {
  it.each<[unknown, unknown]>([
    ['2025-12-01T00:00:00Z', '2025-12-01'],
    ['2025-11-30T20:00:00Z', '2025-11-30'],
    ['abc', 'abc'],
  ])('%j → %j', (v, expected) => {
    expect(pipe("date('YYYY-MM-DD')", v)).toBe(expected);
  });
});

describe('mapper cast number', () => {
  it.each<[unknown, unknown]>([
    [null, null],
    [undefined, undefined],
    [true, true],
    [false, false],
    [NaN, NaN],
    [Infinity, Infinity],
    ['Infinity', Infinity],
    ['', undefined],
    [' ', undefined],
    ['1,000', 1000],
    ['1 200', '1 200'],
    [NBSP_1200, NBSP_1200],
    ['๑๒', '๑๒'],
    ['abc', 'abc'],
    [0, 0],
    ['0012', 12],
  ])('%j → %j', (v, expected) => {
    expect(cast('number', v)).toEqual(expected);
  });
});

describe('mapper cast boolean / string / array / json', () => {
  it.each<[FieldTransformConfig['castType'], unknown, unknown]>([
    ['boolean', null, null],
    ['boolean', undefined, undefined],
    ['boolean', '', false],
    ['boolean', 'yes', true],
    ['boolean', 'off', false],
    ['boolean', Infinity, true],
    ['string', null, null],
    ['string', ' ', ''],
    ['string', true, 'true'],
    ['string', 0, '0'],
    ['array', null, null],
    ['array', '', []],
    ['array', '1,000', ['1', '000']],
    ['array', '[1,2]', [1, 2]],
    ['array', 'a, b,,c', ['a', 'b', 'c']],
    ['array', true, ['true']],
    ['json', null, null],
    ['json', '', undefined],
    ['json', '{"a":1}', { a: 1 }],
    ['json', '{bad', '{bad'],
    ['json', 'abc', 'abc'],
    ['json', 0, 0],
  ])('%s %j → %j', (castType, v, expected) => {
    expect(cast(castType, v)).toEqual(expected);
  });
});

describe('condition operands', () => {
  it.each<[unknown, boolean, boolean, boolean, boolean]>([
    // value, gt '0', eq '1000', in_range '0..10', is_empty
    [null, false, false, false, true],
    [undefined, false, false, false, true],
    [true, false, false, false, false],
    [false, false, false, false, false],
    [NaN, false, false, false, false],
    [Infinity, false, false, false, false],
    ['Infinity', false, false, false, false],
    ['', false, false, false, true],
    [' ', false, false, false, true],
    ['1,000', true, false, false, false],
    ['1 200', false, false, false, false],
    [NBSP_1200, false, false, false, false],
    ['๑๒', false, false, false, false],
    ['abc', false, false, false, false],
    [0, false, false, true, false],
    ['0012', true, false, false, false],
  ])('%j', (v, gt, eq, inRange, isEmpty) => {
    expect(compareConditionValues(v, 'gt', '0')).toBe(gt);
    expect(compareConditionValues(v, 'eq', '1000')).toBe(eq);
    expect(compareConditionValues(v, 'in_range', '0..10')).toBe(inRange);
    expect(compareConditionValues(v, 'is_empty', '')).toBe(isEmpty);
  });

  it('numeric comparisons accept comma thousands on both sides', () => {
    expect(compareConditionValues('1,500', 'gte', '1,000')).toBe(true);
    expect(compareConditionValues('5', 'in_range', '-1,000..1,000')).toBe(true);
    expect(compareConditionValues('5', 'in_range', '1-10')).toBe(true);
    expect(compareConditionValues(-5, 'in_range', '-10--1')).toBe(true);
  });
});

describe('paths, booleans and join keys', () => {
  it('getByPath reads nested arrays and blocks forbidden keys', () => {
    expect(getByPath({ a: { b: [{ c: 1 }] } }, 'a.b[0].c')).toBe(1);
    expect(getByPath({ a: {} }, 'a.__proto__')).toBeUndefined();
    expect(getByPath({ 'x y': 2 }, '["x y"]')).toBe(2);
    expect(getByPath('abc', 'length')).toBe(3);
  });

  it('setByPath creates sparse arrays and ignores forbidden keys', () => {
    const target: Record<string, unknown> = {};
    setByPath(target, 'a.b[1]', 5);
    const arr = (target.a as { b: unknown[] }).b;
    expect(arr.length).toBe(2);
    expect(0 in arr).toBe(false);
    expect(arr[1]).toBe(5);

    const safe: Record<string, unknown> = {};
    setByPath(safe, '__proto__.polluted', 1);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('parseBooleanValue and normalizeJoinKey', () => {
    expect(parseBooleanValue('ใช่')).toBe(true);
    expect(parseBooleanValue(' Enabled ')).toBe(true);
    expect(parseBooleanValue('f')).toBe(false);
    expect(normalizeJoinKey(' 0012 ')).toBe('0012');
    expect(normalizeJoinKey(null)).toBe('');
    expect(normalizeJoinKey(12)).toBe('12');
  });
});
