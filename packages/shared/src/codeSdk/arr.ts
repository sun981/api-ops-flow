import type { ConditionOperator } from '../types.js';
import { defineSdkFn, type SdkFnDef } from './define.js';
import { compareConditionValues } from './core/compare.js';
import { normalizeJoinKey } from './core/keys.js';
import { getBySegments, splitPathSegments } from './core/paths.js';
import { parseNum } from './num.js';

type KeyFn = (item: unknown, index: number) => unknown;

function toList(list: unknown): unknown[] {
  return Array.isArray(list) ? list : [];
}

/** Turns a path string or callback into a key reader; anything else is a programming error. */
function keyReader(fnName: string, key: unknown): KeyFn {
  if (typeof key === 'function') return key as KeyFn;
  if (typeof key === 'string') {
    const segs = splitPathSegments(key);
    return (item) => getBySegments(item, segs);
  }
  throw new TypeError(`arr.${fnName}: key must be a path string or function`);
}

/** Own-property write that is safe for keys like "__proto__". */
function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

function groupBy(list: unknown, key: unknown): Record<string, unknown[]> {
  const read = keyReader('groupBy', key);
  const out: Record<string, unknown[]> = {};
  toList(list).forEach((item, i) => {
    const k = normalizeJoinKey(read(item, i));
    if (Object.prototype.hasOwnProperty.call(out, k)) out[k].push(item);
    else setOwn(out, k, [item]);
  });
  return out;
}

function keyBy(list: unknown, key: unknown): Record<string, unknown> {
  const read = keyReader('keyBy', key);
  const out: Record<string, unknown> = {};
  toList(list).forEach((item, i) => setOwn(out, normalizeJoinKey(read(item, i)), item));
  return out;
}

function chunk(list: unknown, size: unknown): unknown[][] {
  const items = toList(list);
  const n = Math.trunc(Number(size));
  if (!(n >= 1)) return items.length ? [items.slice()] : [];
  const out: unknown[][] = [];
  for (let i = 0; i < items.length; i += n) out.push(items.slice(i, i + n));
  return out;
}

function uniqBy(list: unknown, key: unknown): unknown[] {
  const read = keyReader('uniqBy', key);
  const seen = new Set<string>();
  return toList(list).filter((item, i) => {
    const k = normalizeJoinKey(read(item, i));
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

const isNullish = (v: unknown) => v === null || v === undefined || v === '';
// Created on first use: building a Collator costs ~5 ms, paid by every Code node spawn otherwise.
let thaiCollator: Intl.Collator | null = null;
const collate = (a: string, b: string) =>
  (thaiCollator ??= new Intl.Collator('th', { numeric: true })).compare(a, b);

function sortBy(list: unknown, key: unknown, dir: unknown = 'asc'): unknown[] {
  const read = keyReader('sortBy', key);
  const sign = String(dir).toLowerCase() === 'desc' ? -1 : 1;
  const decorated = toList(list).map((item, i) => ({ item, i, k: read(item, i) }));
  decorated.sort((a, b) => {
    const an = isNullish(a.k);
    const bn = isNullish(b.k);
    if (an || bn) return an === bn ? a.i - b.i : an ? 1 : -1; // nulls last in both directions
    let c: number;
    if (typeof a.k === 'number' && typeof b.k === 'number') c = a.k - b.k;
    else c = collate(String(a.k), String(b.k));
    return c !== 0 ? c * sign : a.i - b.i;
  });
  return decorated.map((d) => d.item);
}

function sum(list: unknown, key?: unknown): number {
  const read = key === undefined || key === null ? (item: unknown) => item : keyReader('sum', key);
  let total = 0;
  toList(list).forEach((item, i) => {
    const n = parseNum(read(item, i));
    if (n !== null) total += n;
  });
  return total;
}

function compact(list: unknown): unknown[] {
  return toList(list).filter((v) => !isNullish(v));
}

function diffBy(prev: unknown, next: unknown, key: unknown) {
  const read = keyReader('diffBy', key);
  const prevList = toList(prev);
  const nextList = toList(next);
  const prevByKey = new Map<string, unknown>();
  prevList.forEach((item, i) => prevByKey.set(normalizeJoinKey(read(item, i)), item));
  const nextKeys = new Set<string>();
  const added: unknown[] = [];
  const same: Array<{ prev: unknown; next: unknown }> = [];
  nextList.forEach((item, i) => {
    const k = normalizeJoinKey(read(item, i));
    nextKeys.add(k);
    if (prevByKey.has(k)) same.push({ prev: prevByKey.get(k), next: item });
    else added.push(item);
  });
  const removed = prevList.filter((item, i) => !nextKeys.has(normalizeJoinKey(read(item, i))));
  return { added, removed, same };
}

interface WhereRule {
  field: string;
  operator: ConditionOperator;
  value?: unknown;
}

function where(list: unknown, rules: unknown, combinator: unknown = 'AND'): unknown[] {
  const items = toList(list);
  const ruleList = (Array.isArray(rules) ? rules : []).filter(
    (r): r is WhereRule => !!r && typeof r === 'object' && typeof (r as WhereRule).field === 'string'
  );
  if (ruleList.length === 0) return items.slice();
  const compiled = ruleList.map((r) => ({ segs: splitPathSegments(r.field), op: r.operator, value: r.value }));
  const any = String(combinator).toUpperCase() === 'OR';
  return items.filter((item) => {
    const test = (r: (typeof compiled)[number]) => compareConditionValues(getBySegments(item, r.segs), r.op, r.value);
    return any ? compiled.some(test) : compiled.every(test);
  });
}

const KEY_NOTE = 'key is a path string ("a.b[0]") or a function (item, index) => value.';

export const ARR_DEFS: SdkFnDef[] = [
  defineSdkFn({
    ns: 'arr',
    name: 'groupBy',
    signature: 'groupBy(list, key) → { [group]: item[] }',
    description: `Groups items by key; group names are trimmed text (leading zeros kept). ${KEY_NOTE}`,
    examples: [
      {
        call: [[{ t: 'a' }, { t: 'b' }, { t: 'a' }], 't'],
        returns: { a: [{ t: 'a' }, { t: 'a' }], b: [{ t: 'b' }] },
      },
      { call: [null, 't'], returns: {} },
    ],
    fn: groupBy,
  }),
  defineSdkFn({
    ns: 'arr',
    name: 'keyBy',
    signature: 'keyBy(list, key) → { [key]: item }',
    description: `Indexes items by key (last one wins). ${KEY_NOTE}`,
    examples: [
      {
        call: [[{ id: '001' }, { id: '002' }], 'id'],
        returns: { '001': { id: '001' }, '002': { id: '002' } },
      },
      { call: [null, 'id'], returns: {} },
    ],
    fn: keyBy,
  }),
  defineSdkFn({
    ns: 'arr',
    name: 'chunk',
    signature: 'chunk(list, size) → item[][]',
    description: 'Splits a list into batches of `size`. size < 1 → the whole list as one batch.',
    examples: [
      { call: [[1, 2, 3], 2], returns: [[1, 2], [3]] },
      { call: [[1, 2], 0], returns: [[1, 2]] },
      { call: [null, 2], returns: [] },
    ],
    fn: chunk,
  }),
  defineSdkFn({
    ns: 'arr',
    name: 'uniqBy',
    signature: 'uniqBy(list, key) → item[]',
    description: `Removes items whose key was already seen (first one wins). ${KEY_NOTE}`,
    examples: [
      { call: [[{ id: 1 }, { id: 1 }, { id: 2 }], 'id'], returns: [{ id: 1 }, { id: 2 }] },
      { call: [null, 'id'], returns: [] },
    ],
    fn: uniqBy,
  }),
  defineSdkFn({
    ns: 'arr',
    name: 'sortBy',
    signature: 'sortBy(list, key, dir = "asc") → item[]',
    description: `Returns a new, stably sorted list. Numbers sort numerically, text with Thai collation; null/empty keys always go last. ${KEY_NOTE}`,
    examples: [
      { call: [[{ n: 2 }, { n: null }, { n: 1 }], 'n'], returns: [{ n: 1 }, { n: 2 }, { n: null }] },
      { call: [[{ n: 2 }, { n: null }, { n: 1 }], 'n', 'desc'], returns: [{ n: 2 }, { n: 1 }, { n: null }] },
      { call: [null, 'n'], returns: [] },
    ],
    fn: sortBy,
  }),
  defineSdkFn({
    ns: 'arr',
    name: 'sum',
    signature: 'sum(list, key?) → number',
    description: 'Adds num.parse of each item (or of item[key]); non-numeric values are skipped. Empty → 0.',
    examples: [
      { call: [[{ v: '1,000' }, { v: 'x' }, { v: 2 }], 'v'], returns: 1002 },
      { call: [[1, '2', null]], returns: 3 },
      { call: [[]], returns: 0 },
    ],
    fn: sum,
  }),
  defineSdkFn({
    ns: 'arr',
    name: 'compact',
    signature: 'compact(list) → item[]',
    description: 'Drops null, undefined and "" (0 and false are kept).',
    examples: [
      { call: [[0, '', null, 'a']], returns: [0, 'a'] },
      { call: [null], returns: [] },
    ],
    fn: compact,
  }),
  defineSdkFn({
    ns: 'arr',
    name: 'diffBy',
    signature: 'diffBy(prev, next, key) → { added, removed, same: [{ prev, next }] }',
    description: `Compares two lists by key (trimmed text, leading zeros kept): items only in next, only in prev, and matched pairs. ${KEY_NOTE}`,
    examples: [
      {
        call: [[{ id: '01' }, { id: '02' }], [{ id: '02' }, { id: '03' }], 'id'],
        returns: {
          added: [{ id: '03' }],
          removed: [{ id: '01' }],
          same: [{ prev: { id: '02' }, next: { id: '02' } }],
        },
      },
      { call: [null, null, 'id'], returns: { added: [], removed: [], same: [] } },
    ],
    fn: diffBy,
  }),
  defineSdkFn({
    ns: 'arr',
    name: 'where',
    signature: 'where(list, rules: [{ field, operator, value }], combinator = "AND") → item[]',
    description:
      'Filters with the If-node operators (eq neq gt gte lt lte contains not_contains is_empty is_not_empty in_range) and the same comparison rules. combinator "AND" | "OR"; no rules → all items.',
    examples: [
      {
        call: [[{ s: 'active', n: 5 }, { s: 'x', n: 50 }], [{ field: 's', operator: 'eq', value: 'active' }]],
        returns: [{ s: 'active', n: 5 }],
      },
      {
        call: [[{ s: 'active', n: 5 }, { s: 'x', n: 50 }], [{ field: 'n', operator: 'in_range', value: '1..10' }]],
        returns: [{ s: 'active', n: 5 }],
      },
      { call: [null, [{ field: 's', operator: 'eq', value: 'a' }]], returns: [] },
    ],
    fn: where,
  }),
];
