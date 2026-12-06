import { defineSdkFn, type SdkFnDef } from './define.js';
import { FORBIDDEN_KEYS, getBySegments, setBySegments, splitPathSegments } from './core/paths.js';

type Obj = Record<string, unknown>;

function isPlainObject(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function toKeyList(keys: unknown): string[] {
  if (Array.isArray(keys)) return keys.map((k) => String(k));
  if (keys === null || keys === undefined) return [];
  return [String(keys)];
}

function get(o: unknown, path: unknown, fallback: unknown = null): unknown {
  const value = getBySegments(o, splitPathSegments(String(path ?? '')));
  if (value !== undefined) return value;
  return fallback === undefined ? null : fallback;
}

function cloneContainer(o: unknown): Obj {
  if (typeof o !== 'object' || o === null) return {};
  try {
    return structuredClone(o) as Obj;
  } catch {
    return (Array.isArray(o) ? [...o] : { ...o }) as unknown as Obj;
  }
}

function set(o: unknown, path: unknown, value: unknown): unknown {
  const clone = cloneContainer(o);
  setBySegments(clone, splitPathSegments(String(path ?? '')), value);
  return clone;
}

function pick(o: unknown, keys: unknown): Obj {
  const out: Obj = {};
  if (!isPlainObject(o)) return out;
  for (const k of toKeyList(keys)) {
    if (!FORBIDDEN_KEYS.has(k) && Object.prototype.hasOwnProperty.call(o, k)) out[k] = o[k];
  }
  return out;
}

function omit(o: unknown, keys: unknown): Obj {
  const out: Obj = {};
  if (!isPlainObject(o)) return out;
  const drop = new Set(toKeyList(keys));
  for (const [k, v] of Object.entries(o)) {
    if (!drop.has(k)) out[k] = v;
  }
  return out;
}

function rename(o: unknown, map: unknown): Obj {
  const out: Obj = {};
  if (!isPlainObject(o)) return out;
  const m = isPlainObject(map) ? map : {};
  for (const [k, v] of Object.entries(o)) {
    const target = Object.prototype.hasOwnProperty.call(m, k) && typeof m[k] === 'string' ? (m[k] as string) : k;
    if (!FORBIDDEN_KEYS.has(target)) out[target] = v;
  }
  return out;
}

function compact(o: unknown): Obj {
  const out: Obj = {};
  if (!isPlainObject(o)) return out;
  for (const [k, v] of Object.entries(o)) {
    if (v !== null && v !== undefined && v !== '') out[k] = v;
  }
  return out;
}

export const OBJ_DEFS: SdkFnDef[] = [
  defineSdkFn({
    ns: 'obj',
    name: 'get',
    signature: 'get(object, path, fallback = null) → any',
    description: 'Reads a nested value with expression path syntax (a.b[0]["x y"]). Missing → fallback.',
    examples: [
      { call: [{ a: { b: [1] } }, 'a.b[0]'], returns: 1 },
      { call: [{}, 'x', 'd'], returns: 'd' },
      { call: [{}, 'x'], returns: null },
      { call: [null, 'a'], returns: null },
    ],
    fn: get,
  }),
  defineSdkFn({
    ns: 'obj',
    name: 'set',
    signature: 'set(object, path, value) → object',
    description:
      'Returns a NEW object (deep copy) with the value written at path, creating objects/arrays on the way. The input is not modified.',
    examples: [
      { call: [{ a: 1 }, 'b.c', 2], returns: { a: 1, b: { c: 2 } } },
      { call: [null, 'a', 1], returns: { a: 1 } },
      { call: [{}, 'list[0].id', 7], returns: { list: [{ id: 7 }] } },
    ],
    fn: set,
  }),
  defineSdkFn({
    ns: 'obj',
    name: 'pick',
    signature: 'pick(object, keys) → object',
    description: 'Shallow copy with only the given keys.',
    examples: [
      { call: [{ a: 1, b: 2 }, ['a']], returns: { a: 1 } },
      { call: [null, ['a']], returns: {} },
    ],
    fn: pick,
  }),
  defineSdkFn({
    ns: 'obj',
    name: 'omit',
    signature: 'omit(object, keys) → object',
    description: 'Shallow copy without the given keys.',
    examples: [
      { call: [{ a: 1, b: 2 }, ['a']], returns: { b: 2 } },
      { call: [null, ['a']], returns: {} },
    ],
    fn: omit,
  }),
  defineSdkFn({
    ns: 'obj',
    name: 'rename',
    signature: 'rename(object, { oldKey: newKey }) → object',
    description: 'Shallow copy with keys renamed; key order is kept.',
    examples: [
      { call: [{ a: 1 }, { a: 'x' }], returns: { x: 1 } },
      { call: [null, { a: 'x' }], returns: {} },
    ],
    fn: rename,
  }),
  defineSdkFn({
    ns: 'obj',
    name: 'compact',
    signature: 'compact(object) → object',
    description: 'Shallow copy without keys whose value is null, undefined or "". 0 and false are kept.',
    examples: [
      { call: [{ a: null, b: '', c: 0 }], returns: { c: 0 } },
      { call: [null], returns: {} },
    ],
    fn: compact,
  }),
];
