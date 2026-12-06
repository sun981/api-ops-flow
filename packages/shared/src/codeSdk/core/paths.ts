export const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Splits a path into segments (dot paths, numeric indices, quoted bracket keys), after
 * stripping a leading `$.` / `$`. Expression-only shorthands (`$("Node")`, `#1`) are
 * normalized by `expression.ts` before calling this.
 * - `items[0].email` -> ['items', 0, 'email']
 * - `rows[0]["ชื่อ-นามสกุล"]` -> ['rows', 0, 'ชื่อ-นามสกุล']
 */
export function splitPathSegments(path: string): Array<string | number> {
  if (!path) return [];
  const cleaned = path.startsWith('$.') ? path.slice(2) : path.startsWith('$[') ? path.slice(1) : path;

  const segments: Array<string | number> = [];
  const regex =
    /\[\s*"((?:\\.|[^"\\])*)"\s*\]|\[\s*'((?:\\.|[^'\\])*)'\s*\]|\[\s*(\d+)\s*\]|([^.[\]]+)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(cleaned)) !== null) {
    if (match[1] !== undefined) {
      segments.push(match[1].replace(/\\(["\\])/g, '$1'));
    } else if (match[2] !== undefined) {
      segments.push(match[2].replace(/\\(['\\])/g, '$1'));
    } else if (match[3] !== undefined) {
      segments.push(Number(match[3]));
    } else if (match[4] !== undefined) {
      const key = match[4].trim();
      if (key) segments.push(key);
    }
  }
  return segments;
}

export function getBySegments(obj: unknown, segments: Array<string | number>): unknown {
  let current: unknown = obj;
  for (const seg of segments) {
    if (current === null || current === undefined) return undefined;
    if (typeof seg === 'number') {
      if (!Array.isArray(current)) return undefined;
      current = current[seg];
    } else {
      if (FORBIDDEN_KEYS.has(seg)) return undefined;
      if (typeof current === 'string') {
        if (seg === 'length') {
          current = current.length;
          continue;
        }
        return undefined;
      }
      if (typeof current !== 'object') return undefined;
      if (Array.isArray(current) && seg === 'length') {
        current = current.length;
        continue;
      }
      if (!Object.prototype.hasOwnProperty.call(current, seg)) return undefined;
      current = (current as Record<string, unknown>)[seg];
    }
  }
  return current;
}

export function setBySegments(
  target: Record<string, unknown>,
  segments: Array<string | number>,
  value: unknown
): void {
  if (segments.length === 0) return;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let current: any = target;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    const nextSeg = segments[i + 1];
    if (typeof seg === 'string' && FORBIDDEN_KEYS.has(seg)) return;

    if (current[seg] === undefined || current[seg] === null || typeof current[seg] !== 'object') {
      current[seg] = typeof nextSeg === 'number' ? [] : {};
    }
    current = current[seg];
  }

  const last = segments[segments.length - 1];
  if (typeof last === 'string' && FORBIDDEN_KEYS.has(last)) return;
  current[last] = value;
}
