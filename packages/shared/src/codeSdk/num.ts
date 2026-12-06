import { defineSdkFn, type SdkFnDef } from './define.js';
import { normalizeDigits } from './core/digits.js';
import { parseNumberText } from './core/numbers.js';

/**
 * Lenient number parsing shared by `num.parse` (currency on) and `to.number` (currency off):
 * Thai digits, commas, every kind of whitespace (NBSP / narrow NBSP / thin space thousands
 * separators from Excel), parenthesised negatives. Empty, invalid or infinite → null.
 */
export function parseNumberLike(v: unknown, opts: { currency: boolean }): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  let s = normalizeDigits(v).replace(/\s+/g, '');
  if (opts.currency) s = s.replace(/฿/g, '').replace(/THB/gi, '').replace(/บาท/g, '');
  let negative = false;
  const paren = /^\((.*)\)$/.exec(s);
  if (paren) {
    negative = true;
    s = paren[1];
  }
  const parsed = parseNumberText(s);
  if (parsed.kind !== 'ok' || !Number.isFinite(parsed.value)) return null;
  return negative ? -parsed.value : parsed.value;
}

export function parseNum(v: unknown): number | null {
  return parseNumberLike(v, { currency: true });
}

function round(v: unknown, digits: unknown = 0): number | null {
  const n = parseNum(v);
  if (n === null) return null;
  const d = Math.max(0, Math.min(100, Math.trunc(Number(digits)) || 0));
  const shifted = Math.round(Number(Math.abs(n) + 'e' + d));
  const out = Math.sign(n) * Number(shifted + 'e-' + d);
  if (!Number.isFinite(out)) return n;
  return out === 0 ? 0 : out;
}

export const NUM_DEFS: SdkFnDef[] = [
  defineSdkFn({
    ns: 'num',
    name: 'parse',
    signature: 'parse(value) → number | null',
    description:
      'Lenient number parsing: Thai digits ๐–๙, thousands commas, any whitespace (incl. NBSP), ฿/THB/บาท, and (1,200) as -1200. Empty or invalid → null.',
    examples: [
      { call: ['(1,200)'], returns: -1200 },
      { call: ['฿ 1,234.50'], returns: 1234.5 },
      { call: ['120,000 บาท'], returns: 120000, note: 'Thai Baht suffix' },
      { call: ['๑,๒๐๐'], returns: 1200, note: 'Thai digits' },
      { call: ['1 200'], returns: 1200, note: 'NBSP thousands separator' },
      { call: [''], returns: null },
      { call: ['abc'], returns: null },
      { call: [null], returns: null },
    ],
    fn: parseNum,
  }),
  defineSdkFn({
    ns: 'num',
    name: 'round',
    signature: 'round(value, digits = 0) → number | null',
    description:
      'Rounds half away from zero to `digits` decimals, correctly for cases like 1.005 → 1.01 (no toFixed float errors). Non-numeric → null.',
    examples: [
      { call: [1.005, 2], returns: 1.01 },
      { call: [-2.5], returns: -3 },
      { call: ['1,234.5'], returns: 1235 },
      { call: ['x'], returns: null },
    ],
    fn: round,
  }),
  defineSdkFn({
    ns: 'num',
    name: 'isNumeric',
    signature: 'isNumeric(value) → boolean',
    description: 'true when num.parse(value) is not null.',
    examples: [
      { call: ['1,000'], returns: true },
      { call: [''], returns: false },
    ],
    fn: (v: unknown) => parseNum(v) !== null,
  }),
];
