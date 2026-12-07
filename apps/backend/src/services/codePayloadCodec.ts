/**
 * Reference-sharing JSON codec for the Code sandbox stdin payload.
 *
 * `JSON.stringify` writes every reference to a shared object in full, so a sheet that is reachable
 * from `items`, `originalRows`, `nodes.x.rows`, `context.x.items`, ... is serialized many times.
 * This codec emits an object/array reachable more than once exactly once (`{"$__def":id,"$__val":v}`)
 * and replaces later occurrences with `{"$__ref":id}`. Plain JSON is returned when nothing is
 * shared or when user data already uses a marker key.
 *
 * `decodeSharedJson.toString()` is injected verbatim into the JS child runner, so it must stay
 * standalone JavaScript (no imports, no module-scope closures). The Python runner has an
 * equivalent `decode_shared_json` in codeRunner.ts.
 */

const MARKER_KEYS = ['$__def', '$__ref', '$__enc'];

const isObj = (v: unknown): v is object => v !== null && typeof v === 'object';

export function encodeSharedJson(value: unknown): string {
  // Cache toJSON results so both passes see the same identity (and toJSON runs once).
  const normCache = new Map<object, unknown>();
  const norm = (v: unknown): unknown => {
    if (!isObj(v)) return v;
    if (normCache.has(v)) return normCache.get(v);
    let out: unknown = v;
    const toJSON = (v as { toJSON?: unknown }).toJSON;
    if (typeof toJSON === 'function') out = toJSON.call(v);
    normCache.set(v, out);
    return out;
  };

  // Pass 1: count visits per object, detect marker-key collisions.
  const counts = new Map<object, number>();
  let hasMarker = false;
  const walk = (raw: unknown): void => {
    const v = norm(raw);
    if (!isObj(v)) return;
    const n = (counts.get(v) ?? 0) + 1;
    counts.set(v, n);
    if (n > 1) return;
    if (Array.isArray(v)) {
      for (const el of v) walk(el);
      return;
    }
    for (const k of Object.keys(v)) {
      if (MARKER_KEYS.includes(k)) hasMarker = true;
      walk((v as Record<string, unknown>)[k]);
    }
  };
  walk(value);

  let anyShared = false;
  for (const n of counts.values()) {
    if (n > 1) {
      anyShared = true;
      break;
    }
  }
  if (hasMarker || !anyShared) return JSON.stringify(value);

  // Pass 2: serialize.
  const ids = new Map<object, number>();
  const inProgress = new Set<object>();
  let nextId = 0;
  const parts: string[] = [];

  // Returns false when the value is not representable (undefined/function/symbol).
  const emit = (raw: unknown): boolean => {
    const v = norm(raw);
    if (!isObj(v)) {
      if (v === undefined || typeof v === 'function' || typeof v === 'symbol') return false;
      parts.push(JSON.stringify(v));
      return true;
    }
    if (inProgress.has(v)) throw new TypeError('Converting circular structure to JSON');
    const shared = (counts.get(v) ?? 0) > 1;
    if (shared) {
      const known = ids.get(v);
      if (known !== undefined) {
        parts.push('{"$__ref":' + known + '}');
        return true;
      }
      const id = nextId++;
      ids.set(v, id);
      parts.push('{"$__def":' + id + ',"$__val":');
    }
    inProgress.add(v);
    if (Array.isArray(v)) {
      parts.push('[');
      for (let i = 0; i < v.length; i++) {
        if (i > 0) parts.push(',');
        if (!emit(v[i])) parts.push('null');
      }
      parts.push(']');
    } else {
      parts.push('{');
      let first = true;
      for (const k of Object.keys(v)) {
        const mark = parts.length;
        parts.push((first ? '' : ',') + JSON.stringify(k) + ':');
        if (emit((v as Record<string, unknown>)[k])) {
          first = false;
        } else {
          parts.length = mark;
        }
      }
      parts.push('}');
    }
    inProgress.delete(v);
    if (shared) parts.push('}');
    return true;
  };

  parts.push('{"$__enc":"shared-v1","body":');
  if (!emit(value)) parts.push('null');
  parts.push('}');
  return parts.join('');
}

export function decodeSharedJson(text: string): unknown {
  if (text.slice(0, 8) !== '{"$__enc') return JSON.parse(text);
  const defs: unknown[] = [];
  const parsed = JSON.parse(text, (_k, v) => {
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      if ('$__ref' in v) return defs[v.$__ref];
      if ('$__def' in v) {
        defs[v.$__def] = v.$__val;
        return v.$__val;
      }
    }
    return v;
  });
  return parsed !== null && typeof parsed === 'object' && parsed.$__enc === 'shared-v1'
    ? parsed.body
    : parsed;
}
