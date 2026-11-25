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
      if (typeof current !== 'object') return undefined;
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

const SINGLE_EXPR_REGEX = /^\{\{\s*([^}]+?)\s*\}\}$/;
const TEMPLATE_REGEX = /\{\{\s*([^}]+?)\s*\}\}/g;

export type TemplateSegment =
  | { type: 'text'; value: string; start: number; end: number }
  | { type: 'expr'; raw: string; expression: string; start: number; end: number };

/**
 * Splits a template string into ordered plain-text and `{{expr}}` token segments
 * for inline Pill/Chip rendering in UI inputs.
 */
export function splitTemplateSegments(template: string): TemplateSegment[] {
  if (!template) return [];
  const segments: TemplateSegment[] = [];
  const re = new RegExp(TEMPLATE_REGEX.source, 'g');
  let cursor = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(template)) !== null) {
    if (m.index > cursor) {
      segments.push({
        type: 'text',
        value: template.slice(cursor, m.index),
        start: cursor,
        end: m.index,
      });
    }
    const raw = (m[1] ?? '').trim();
    segments.push({
      type: 'expr',
      raw,
      expression: m[0],
      start: m.index,
      end: m.index + m[0].length,
    });
    cursor = m.index + m[0].length;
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
  const matches: string[] = [];
  const re = new RegExp(TEMPLATE_REGEX.source, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(template)) !== null) {
    const expr = m[1]?.trim();
    if (expr) matches.push(expr);
  }
  return matches;
}

export function resolveExpressionValue(expression: string, context: Record<string, unknown>): unknown {
  const trimmed = expression.trim();
  const singleMatch = trimmed.match(SINGLE_EXPR_REGEX);
  const path = singleMatch ? singleMatch[1].trim() : trimmed;
  return getByPath(context, path);
}

export function resolveTemplateString(template: string, context: Record<string, unknown>): string {
  return template.replace(TEMPLATE_REGEX, (_full, expr: string) => {
    const val = getByPath(context, expr.trim());
    if (val === undefined || val === null) return '';
    if (typeof val === 'object') return JSON.stringify(val);
    return String(val);
  });
}

export function resolveTemplatePreservingType(template: string, context: Record<string, unknown>): unknown {
  const singleMatch = template.trim().match(SINGLE_EXPR_REGEX);
  if (singleMatch) {
    return getByPath(context, singleMatch[1].trim());
  }
  return resolveTemplateString(template, context);
}

export function resolveJsonTemplate(rawJson: string, context: Record<string, unknown>): unknown {
  const trimmed = rawJson.trim();
  if (!trimmed) return undefined;

  // If entire body is a single expression like {{input}} or {{loop.item}}
  const singleMatch = trimmed.match(SINGLE_EXPR_REGEX);
  if (singleMatch) {
    return getByPath(context, singleMatch[1].trim());
  }

  // First try parsing as JSON directly and walking string values (cleanest & preserves types)
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return walkAndResolve(parsed, context);
  } catch {
    // Fallback: replace placeholders inside raw JSON string (e.g. unquoted {{loop.item.age}})
    const replaced = trimmed.replace(TEMPLATE_REGEX, (_full, expr: string) => {
      const val = getByPath(context, expr.trim());
      if (val === undefined) return 'null';
      return JSON.stringify(val);
    });
    return JSON.parse(replaced) as unknown;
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
