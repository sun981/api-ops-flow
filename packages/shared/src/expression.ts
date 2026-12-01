const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Normalizes friendly expression shorthands into canonical `$node[...]` paths:
 * - `$("Node Name").body.id` / `$('Node Name').body.id` -> `$node["Node Name"].body.id`
 * - `#1.email` / `#2.body.data.id` / `#1["ชื่อ"]` -> `$node["#1"].email`
 */
function normalizeExpressionSyntax(rawPath: string): string {
  const trimmed = rawPath.trim();
  const n8nCallMatch = trimmed.match(/^\$\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')\s*\)(.*)$/);
  if (n8nCallMatch) {
    const label = (n8nCallMatch[1] ?? n8nCallMatch[2] ?? '').replace(/\\(["'\\])/g, '$1');
    const rest = n8nCallMatch[3] ?? '';
    return `$node[${JSON.stringify(label)}]${rest}`;
  }
  const numRefMatch = trimmed.match(/^#(\d+)(.*)$/);
  if (numRefMatch) {
    return `$node["#${numRefMatch[1]}"]${numRefMatch[2] ?? ''}`;
  }
  return trimmed;
}

/**
 * Parses dot paths, numeric indices, and quoted bracket keys:
 * - `http_1.body.data.id` -> ['http_1', 'body', 'data', 'id']
 * - `items[0].email` -> ['items', 0, 'email']
 * - `excel_1.rows[0]["ชื่อ-นามสกุล"]` -> ['excel_1', 'rows', 0, 'ชื่อ-นามสกุล']
 * - `$node["Login API"].body.token` -> ['$node', 'Login API', 'body', 'token']
 * - `$("Login API").body.token` -> ['$node', 'Login API', 'body', 'token']
 */
export function parsePathSegments(path: string): Array<string | number> {
  if (!path || path === '$') return [];
  const normalized = normalizeExpressionSyntax(path);
  const cleaned = normalized.startsWith('$.')
    ? normalized.slice(2)
    : normalized.startsWith('$[')
      ? normalized.slice(1)
      : normalized;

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

/**
 * Appends a property key onto a path prefix, switching to `["..."]` bracket
 * notation automatically whenever the key contains dots, spaces, brackets, or quotes.
 */
export function appendPathSegment(prefix: string, key: string): string {
  const needsBrackets = /[.[\]\s"'\\()]/.test(key) || key.length === 0;
  if (!prefix) {
    return needsBrackets ? `[${JSON.stringify(key)}]` : key;
  }
  return needsBrackets ? `${prefix}[${JSON.stringify(key)}]` : `${prefix}.${key}`;
}

export function getByPath(obj: unknown, path: string): unknown {
  if (!path || path === '$') return obj;
  const segments = parsePathSegments(path);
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

export function setByPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const segments = parsePathSegments(path);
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

/**
 * Scans forward from `startIdx` (pointing at `{{`) to find the matching closing `}}`,
 * safely ignoring `}` characters inside single- or double-quoted strings (e.g. `default("}")`).
 * Returns the exclusive end index (right after `}}`), or -1 if unclosed.
 */
export function findTemplateExprEnd(template: string, startIdx: number): number {
  if (template[startIdx] !== '{' || template[startIdx + 1] !== '{') return -1;
  let i = startIdx + 2;
  let quote: '"' | "'" | null = null;
  while (i < template.length) {
    const ch = template[i];
    if (quote) {
      if (ch === '\\' && i + 1 < template.length) {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      i += 1;
      continue;
    }
    if (ch === '}' && template[i + 1] === '}') {
      return i + 2;
    }
    i += 1;
  }
  return -1;
}

/**
 * If `str` (trimmed) is a single complete `{{ expr }}` with no surrounding text,
 * returns the trimmed inner expression; otherwise returns `null`.
 */
export function matchSingleTemplateExpr(str: string): string | null {
  const trimmed = str.trim();
  if (!trimmed.startsWith('{{')) return null;
  const end = findTemplateExprEnd(trimmed, 0);
  if (end !== trimmed.length) return null;
  const inner = trimmed.slice(2, end - 2).trim();
  return inner.length > 0 ? inner : null;
}

export type TemplateSegment =
  | { type: 'text'; value: string; start: number; end: number }
  | { type: 'expr'; raw: string; expression: string; start: number; end: number };

/**
 * Splits a template string into ordered plain-text and `{{expr}}` token segments
 * for inline Pill/Chip rendering in UI inputs. Respects quoted `}` inside pipe arguments.
 */
export function splitTemplateSegments(template: string): TemplateSegment[] {
  if (!template) return [];
  const segments: TemplateSegment[] = [];
  let cursor = 0;
  let i = 0;
  while (i < template.length) {
    if (template[i] === '{' && template[i + 1] === '{') {
      const end = findTemplateExprEnd(template, i);
      if (end !== -1) {
        const inner = template.slice(i + 2, end - 2).trim();
        if (inner.length > 0) {
          if (i > cursor) {
            segments.push({
              type: 'text',
              value: template.slice(cursor, i),
              start: cursor,
              end: i,
            });
          }
          segments.push({
            type: 'expr',
            raw: inner,
            expression: template.slice(i, end),
            start: i,
            end,
          });
          cursor = end;
          i = end;
          continue;
        }
      }
    }
    i += 1;
  }
  if (cursor < template.length) {
    segments.push({
      type: 'text',
      value: template.slice(cursor),
      start: cursor,
      end: template.length,
    });
  }
  return segments;
}

export function extractTemplateExpressions(template: string): string[] {
  return splitTemplateSegments(template)
    .filter((seg): seg is Extract<TemplateSegment, { type: 'expr' }> => seg.type === 'expr')
    .map((seg) => seg.raw);
}

/**
 * Splits a raw expression into `[basePath, ...pipeFilters]` ignoring `|` inside quotes or parens.
 * Example: `input.email | trim | lower | default("n/a")` -> ['input.email', 'trim', 'lower', 'default("n/a")']
 */
export function splitExpressionPipes(rawExpr: string): { basePath: string; pipes: string[] } {
  const parts: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let parenDepth = 0;

  for (let i = 0; i < rawExpr.length; i++) {
    const ch = rawExpr[i];
    if (quote) {
      current += ch;
      if (ch === '\\' && i + 1 < rawExpr.length) {
        current += rawExpr[++i];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === '(') {
      parenDepth += 1;
      current += ch;
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      current += ch;
    } else if (ch === '|' && parenDepth === 0) {
      parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim() || parts.length === 0) {
    parts.push(current.trim());
  }
  return {
    basePath: parts[0] ?? '',
    pipes: parts.slice(1).filter(Boolean),
  };
}

function parsePipeArgs(rawArgs: string): string[] {
  const args: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let wasQuoted = false;
  for (let i = 0; i < rawArgs.length; i++) {
    const ch = rawArgs[i];
    if (quote) {
      if (ch === '\\' && i + 1 < rawArgs.length) {
        cur += rawArgs[++i];
      } else if (ch === quote) {
        quote = null;
      } else {
        cur += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      wasQuoted = true;
    } else if (ch === ',') {
      args.push(wasQuoted ? cur : cur.trim());
      cur = '';
      wasQuoted = false;
    } else {
      cur += ch;
    }
  }
  if (wasQuoted || cur.trim().length > 0) {
    args.push(wasQuoted ? cur : cur.trim());
  }
  return args;
}

const TRUTHY_BOOL_STRINGS = new Set([
  'true',
  '1',
  'yes',
  'y',
  't',
  'on',
  'active',
  'enabled',
  'ใช่',
]);

/**
 * Shared strict boolean parser used by both `| bool` pipe filter and Field Mapper boolean cast.
 * Never treats unrecognized non-empty strings like `"off"`, `"f"`, `"-"` as `true`.
 */
export function parseBooleanValue(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0 && !Number.isNaN(value);
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') {
    const s = value.trim().toLowerCase();
    return TRUTHY_BOOL_STRINGS.has(s);
  }
  return Boolean(value);
}

/**
 * Formats a Date deterministically in UTC by default so browser preview (e.g. UTC+7)
 * and backend Docker containers (UTC) always produce the exact same result.
 * Optional `timeZone` supports `'UTC'`, fixed offsets (`'+07:00'`, `'-05:00'`, `'UTC+7'`),
 * or IANA names (`'Asia/Bangkok'`, `'America/New_York'`).
 */
function formatDatePattern(date: Date, pattern: string, timeZone = 'UTC'): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const tz = (timeZone || 'UTC').trim();

  const applyParts = (
    year: string,
    month: string,
    day: string,
    hour: string,
    minute: string,
    second: string
  ) =>
    pattern
      .replace(/YYYY/g, year)
      .replace(/MM/g, month)
      .replace(/DD/g, day)
      .replace(/HH/g, hour)
      .replace(/mm/g, minute)
      .replace(/ss/g, second);

  const formatUtcDate = (d: Date) =>
    applyParts(
      String(d.getUTCFullYear()),
      pad(d.getUTCMonth() + 1),
      pad(d.getUTCDate()),
      pad(d.getUTCHours()),
      pad(d.getUTCMinutes()),
      pad(d.getUTCSeconds())
    );

  if (!tz || tz.toUpperCase() === 'UTC' || tz.toUpperCase() === 'Z') {
    return formatUtcDate(date);
  }

  // Fixed offset like "+07:00", "-05:30", "+7", "UTC+7", "GMT-4"
  const offsetMatch = /^(?:(?:UTC|GMT))?([+-])(\d{1,2})(?::?(\d{2}))?$/i.exec(tz);
  if (offsetMatch) {
    const sign = offsetMatch[1] === '-' ? -1 : 1;
    const hours = Number(offsetMatch[2]);
    const mins = offsetMatch[3] ? Number(offsetMatch[3]) : 0;
    if (hours <= 14 && mins < 60) {
      const shifted = new Date(date.getTime() + sign * (hours * 60 + mins) * 60_000);
      return formatUtcDate(shifted);
    }
  }

  // IANA timezone name via Intl.DateTimeFormat
  try {
    const dtf = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    const parts = dtf.formatToParts(date);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
    return applyParts(
      get('year'),
      get('month'),
      get('day'),
      get('hour') === '24' ? '00' : get('hour'),
      get('minute'),
      get('second')
    );
  } catch {
    return formatUtcDate(date);
  }
}

function applySinglePipe(value: unknown, pipeSpec: string): unknown {
  const match = pipeSpec.match(/^([a-zA-Z_][\w]*)(?:\((.*)\))?$/);
  if (!match) return value;
  const fn = match[1].toLowerCase();
  const args = match[2] !== undefined ? parsePipeArgs(match[2]) : [];

  switch (fn) {
    case 'trim':
      return value === undefined || value === null ? value : String(value).trim();
    case 'lower':
    case 'lowercase':
      return value === undefined || value === null ? value : String(value).toLowerCase();
    case 'upper':
    case 'uppercase':
      return value === undefined || value === null ? value : String(value).toUpperCase();
    case 'default': {
      const isEmpty =
        value === undefined ||
        value === null ||
        (typeof value === 'string' && value.trim() === '');
      return isEmpty ? (args[0] ?? '') : value;
    }
    case 'string':
    case 'str':
      if (value === undefined || value === null) return '';
      return typeof value === 'object' ? JSON.stringify(value) : String(value);
    case 'number':
    case 'num': {
      if (typeof value === 'number') return value;
      const cleaned = String(value ?? '').replace(/,/g, '').trim();
      if (!cleaned) return 0;
      const n = Number(cleaned);
      return Number.isNaN(n) ? value : n;
    }
    case 'boolean':
    case 'bool':
      return parseBooleanValue(value);
    case 'json':
      return JSON.stringify(value);
    case 'split': {
      if (value === undefined || value === null) return [];
      const delim = args[0] ?? ',';
      return String(value)
        .split(delim)
        .map((p) => p.trim())
        .filter((p) => p.length > 0);
    }
    case 'join': {
      const sep = args[0] ?? ', ';
      return Array.isArray(value) ? value.join(sep) : String(value ?? '');
    }
    case 'length':
    case 'len':
      if (Array.isArray(value) || typeof value === 'string') return value.length;
      if (value && typeof value === 'object') return Object.keys(value).length;
      return 0;
    case 'first':
      return Array.isArray(value) ? value[0] : value;
    case 'last':
      return Array.isArray(value) ? value[value.length - 1] : value;
    case 'replace': {
      if (value === undefined || value === null) return value;
      const from = args[0] ?? '';
      const to = args[1] ?? '';
      return from ? String(value).split(from).join(to) : String(value);
    }
    case 'slice': {
      const start = Number(args[0] ?? 0);
      const end = args[1] !== undefined ? Number(args[1]) : undefined;
      if (Array.isArray(value)) return value.slice(start, end);
      return String(value ?? '').slice(start, end);
    }
    case 'date': {
      const pattern = args[0] || 'YYYY-MM-DD';
      const tz = args[1] || 'UTC';
      const d =
        value instanceof Date
          ? value
          : value === undefined || value === null || value === ''
            ? new Date()
            : new Date(String(value));
      return Number.isNaN(d.getTime()) ? value : formatDatePattern(d, pattern, tz);
    }
    default:
      return value;
  }
}

export function resolveRawExpression(rawExpr: string, context: Record<string, unknown>): unknown {
  const { basePath, pipes } = splitExpressionPipes(rawExpr);
  let val: unknown;
  if ((basePath === 'now' || basePath === '$now') && !(basePath in context)) {
    val = new Date().toISOString();
  } else {
    val = getByPath(context, basePath);
  }
  for (const pipe of pipes) {
    val = applySinglePipe(val, pipe);
  }
  return val;
}

export function resolveExpressionValue(expression: string, context: Record<string, unknown>): unknown {
  const trimmed = expression.trim();
  const singleExpr = matchSingleTemplateExpr(trimmed);
  const expr = singleExpr ?? trimmed;
  return resolveRawExpression(expr, context);
}

export function resolveTemplateString(template: string, context: Record<string, unknown>): string {
  const segments = splitTemplateSegments(template);
  if (segments.length === 0) return template;
  let out = '';
  for (const seg of segments) {
    if (seg.type === 'text') {
      out += seg.value;
    } else {
      const val = resolveRawExpression(seg.raw, context);
      if (val === undefined || val === null) {
        out += '';
      } else if (typeof val === 'object') {
        out += JSON.stringify(val);
      } else {
        out += String(val);
      }
    }
  }
  return out;
}

export function resolveTemplatePreservingType(template: string, context: Record<string, unknown>): unknown {
  const singleExpr = matchSingleTemplateExpr(template);
  if (singleExpr !== null) {
    return resolveRawExpression(singleExpr, context);
  }
  return resolveTemplateString(template, context);
}

/**
 * Resolves a JSON template string containing mixed quoted (`"{{a}}"`) and unquoted (`{{b}}`)
 * placeholders without double-quoting string values or corrupting escapes.
 */
function resolveMixedJsonTemplate(trimmed: string, context: Record<string, unknown>): unknown {
  let out = '';
  let i = 0;

  while (i < trimmed.length) {
    const ch = trimmed[i];

    // JSON string literal ("..." with \" / \\ escapes)
    if (ch === '"') {
      let j = i + 1;
      let closed = false;
      while (j < trimmed.length) {
        if (trimmed[j] === '\\' && j + 1 < trimmed.length) {
          j += 2;
          continue;
        }
        if (trimmed[j] === '"') {
          closed = true;
          break;
        }
        j += 1;
      }

      if (closed) {
        const rawLiteral = trimmed.slice(i, j + 1);
        // Peek ahead past whitespace: if followed by ':', this string is a JSON object key
        let k = j + 1;
        while (k < trimmed.length && /\s/.test(trimmed[k])) k += 1;
        const isObjectKey = trimmed[k] === ':';

        let decoded: string;
        try {
          decoded = JSON.parse(rawLiteral) as string;
        } catch {
          decoded = rawLiteral.slice(1, -1);
        }

        if (isObjectKey) {
          const resolvedKey = decoded.includes('{{')
            ? resolveTemplateString(decoded, context)
            : decoded;
          out += JSON.stringify(resolvedKey);
        } else if (decoded.includes('{{')) {
          const resolvedVal = resolveTemplatePreservingType(decoded, context);
          out += resolvedVal === undefined ? 'null' : JSON.stringify(resolvedVal);
        } else {
          out += rawLiteral;
        }
        i = j + 1;
        continue;
      }
    }

    // Unquoted {{expr}} outside JSON strings
    if (ch === '{' && trimmed[i + 1] === '{') {
      const end = findTemplateExprEnd(trimmed, i);
      if (end !== -1) {
        const expr = trimmed.slice(i + 2, end - 2).trim();
        const val = resolveRawExpression(expr, context);
        out += val === undefined ? 'null' : JSON.stringify(val);
        i = end;
        continue;
      }
    }

    out += ch;
    i += 1;
  }

  return JSON.parse(out) as unknown;
}

export function resolveJsonTemplate(rawJson: string, context: Record<string, unknown>): unknown {
  const trimmed = rawJson.trim();
  if (!trimmed) return undefined;

  // If entire body is a single expression like {{input}} or {{loop.item}}
  const singleExpr = matchSingleTemplateExpr(trimmed);
  if (singleExpr !== null) {
    return resolveRawExpression(singleExpr, context);
  }

  // First try parsing as JSON directly and walking string values (cleanest & preserves types)
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return walkAndResolve(parsed, context);
  } catch {
    // Fallback: JSON-string-aware scanner supporting mixed `"{{a}}"` and unquoted `{{b}}`
    return resolveMixedJsonTemplate(trimmed, context);
  }
}

function walkAndResolve(node: unknown, context: Record<string, unknown>): unknown {
  if (typeof node === 'string') {
    return resolveTemplatePreservingType(node, context);
  }
  if (Array.isArray(node)) {
    return node.map((item) => walkAndResolve(item, context));
  }
  if (node !== null && typeof node === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      out[k] = walkAndResolve(v, context);
    }
    return out;
  }
  return node;
}

export interface VariableSuggestion {
  path: string;
  /** Short field path relative to the source node/scope (e.g. `body.data.id`) */
  fieldPath?: string;
  expression: string;
  samplePreview: string;
  valueType: string;
  /** Which node or scope owns this variable */
  sourceNodeId?: string;
  sourceNodeLabel?: string;
}

export function formatSamplePreview(value: unknown, maxLen = 52): string {
  if (value === undefined) return 'undefined';
  if (value === null) return 'null';
  if (typeof value === 'string') {
    return value.length > maxLen ? `${value.slice(0, maxLen)}…` : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (Array.isArray(value)) {
    return `Array(${value.length})`;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>);
    const preview = `{${keys.slice(0, 4).join(', ')}${keys.length > 4 ? ', …' : ''}}`;
    return preview.length > maxLen ? `${preview.slice(0, maxLen)}…` : preview;
  }
  return String(value);
}

export function flattenObjectPaths(
  value: unknown,
  prefix = '',
  maxDepth = 4,
  results: VariableSuggestion[] = [],
  basePrefix?: string
): VariableSuggestion[] {
  const rootPrefix = basePrefix ?? prefix;
  if (maxDepth < 0 || value === undefined) return results;

  const computeFieldPath = (fullPath: string): string => {
    if (!rootPrefix) return fullPath;
    if (fullPath === rootPrefix) return '(whole object)';
    if (fullPath.startsWith(`${rootPrefix}.`)) return fullPath.slice(rootPrefix.length + 1);
    if (fullPath.startsWith(rootPrefix)) return fullPath.slice(rootPrefix.length);
    return fullPath;
  };

  if (value === null || typeof value !== 'object') {
    if (prefix) {
      results.push({
        path: prefix,
        fieldPath: computeFieldPath(prefix),
        expression: `{{${prefix}}}`,
        samplePreview: formatSamplePreview(value),
        valueType: value === null ? 'null' : typeof value,
      });
    }
    return results;
  }

  if (Array.isArray(value)) {
    if (prefix) {
      results.push({
        path: prefix,
        fieldPath: computeFieldPath(prefix),
        expression: `{{${prefix}}}`,
        samplePreview: `Array(${value.length})`,
        valueType: 'array',
      });
    }
    if (value.length > 0) {
      const first = value[0];
      if (typeof first === 'object' && first !== null) {
        flattenObjectPaths(
          first,
          prefix ? `${prefix}[0]` : '[0]',
          maxDepth - 1,
          results,
          rootPrefix
        );
      } else if (prefix) {
        const firstPath = `${prefix}[0]`;
        results.push({
          path: firstPath,
          fieldPath: computeFieldPath(firstPath),
          expression: `{{${firstPath}}}`,
          samplePreview: formatSamplePreview(first),
          valueType: first === null ? 'null' : typeof first,
        });
      }
    }
    return results;
  }

  if (prefix) {
    results.push({
      path: prefix,
      fieldPath: computeFieldPath(prefix),
      expression: `{{${prefix}}}`,
      samplePreview: formatSamplePreview(value),
      valueType: 'object',
    });
  }

  for (const [key, val] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    const nextPrefix = appendPathSegment(prefix, key);
    flattenObjectPaths(val, nextPrefix, maxDepth - 1, results, rootPrefix);
  }
  return results;
}
