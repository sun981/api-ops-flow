import { defineSdkFn, type SdkFnDef } from './define.js';
import { parseBooleanValue } from './core/booleans.js';
import { parseNumberLike } from './num.js';

function toString(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') {
    try {
      return JSON.stringify(v);
    } catch {
      return String(v);
    }
  }
  return String(v);
}

function toArray(v: unknown): unknown[] {
  if (v === null || v === undefined) return [];
  if (Array.isArray(v)) return v;
  if (typeof v !== 'string') return [v];
  const s = v.trim();
  if (!s) return [];
  if (s.startsWith('[') && s.endsWith(']')) {
    try {
      const parsed = JSON.parse(s);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // fall back to comma split
    }
  }
  return s
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
}

function toJson(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (typeof v === 'object') return v;
  if (typeof v !== 'string') return v;
  const s = v.trim();
  if (!s) return null;
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

export const TO_DEFS: SdkFnDef[] = [
  defineSdkFn({
    ns: 'to',
    name: 'string',
    signature: 'string(value) → string',
    description: 'null/undefined → ""; objects and arrays → JSON text; everything else String(value).',
    examples: [
      { call: [{ a: 1 }], returns: '{"a":1}' },
      { call: [12], returns: '12' },
      { call: [null], returns: '' },
    ],
    fn: toString,
  }),
  defineSdkFn({
    ns: 'to',
    name: 'number',
    signature: 'number(value) → number | null',
    description:
      'Like num.parse but without currency handling (same idea as the Field Mapper number cast). Empty or invalid → null instead of passing the value through.',
    examples: [
      { call: ['1,000'], returns: 1000 },
      { call: [''], returns: null },
      { call: ['฿5'], returns: null, note: 'use num.parse for currency' },
    ],
    fn: (v: unknown) => parseNumberLike(v, { currency: false }),
  }),
  defineSdkFn({
    ns: 'to',
    name: 'bool',
    signature: 'bool(value) → boolean',
    description:
      'Strict boolean: true only for true, non-zero numbers and "true/1/yes/y/t/on/active/enabled/ใช่" (case-insensitive). Everything else → false.',
    examples: [
      { call: ['ใช่'], returns: true },
      { call: ['off'], returns: false },
      { call: [null], returns: false },
    ],
    fn: parseBooleanValue,
  }),
  defineSdkFn({
    ns: 'to',
    name: 'array',
    signature: 'array(value) → array',
    description:
      'Arrays pass through; a JSON array string is parsed; other text is split on commas (trimmed, empties dropped); blank → []. Other values are wrapped: 5 → [5].',
    examples: [
      { call: ['[1,2]'], returns: [1, 2] },
      { call: ['a, b,,c'], returns: ['a', 'b', 'c'] },
      { call: [''], returns: [] },
    ],
    fn: toArray,
  }),
  defineSdkFn({
    ns: 'to',
    name: 'json',
    signature: 'json(value) → object | array | null',
    description: 'Objects pass through; JSON text is parsed; blank or invalid JSON → null.',
    examples: [
      { call: ['{"a":1}'], returns: { a: 1 } },
      { call: ['{bad'], returns: null },
      { call: [null], returns: null },
    ],
    fn: toJson,
  }),
];
