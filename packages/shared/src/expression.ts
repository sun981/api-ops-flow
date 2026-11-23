const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function parsePathSegments(path: string): Array<string | number> {
  if (!path || path === '$') return [];
  const cleaned = path.startsWith('$.') ? path.slice(2) : path.startsWith('$') ? path.slice(1) : path;
  const segments: Array<string | number> = [];
  const regex = /([^.[\]]+)|\[(\d+)\]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(cleaned)) !== null) {
    if (match[1] !== undefined) {
      segments.push(match[1]);
    } else if (match[2] !== undefined) {
      segments.push(Number(match[2]));
    }
  }
  return segments;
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

  // If entire body is a single expression like {{loop.item}}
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
  expression: string;
  samplePreview: string;
  valueType: string;
}

export function flattenObjectPaths(
  value: unknown,
  prefix = '',
  maxDepth = 4,
  results: VariableSuggestion[] = []
): VariableSuggestion[] {
  if (maxDepth < 0 || value === undefined) return results;

  if (value === null || typeof value !== 'object') {
    if (prefix) {
      const preview = String(value);
      results.push({
        path: prefix,
        expression: `{{${prefix}}}`,
        samplePreview: preview.length > 48 ? `${preview.slice(0, 48)}...` : preview,
        valueType: value === null ? 'null' : typeof value,
      });
    }
    return results;
  }

  if (Array.isArray(value)) {
    if (prefix) {
      results.push({
        path: prefix,
        expression: `{{${prefix}}}`,
        samplePreview: `Array(${value.length})`,
        valueType: 'array',
      });
    }
    if (value.length > 0 && typeof value[0] === 'object' && value[0] !== null) {
      flattenObjectPaths(value[0], prefix ? `${prefix}[0]` : '[0]', maxDepth - 1, results);
    }
    return results;
  }

  if (prefix) {
    results.push({
      path: prefix,
      expression: `{{${prefix}}}`,
      samplePreview: `{${Object.keys(value).slice(0, 4).join(', ')}}`,
      valueType: 'object',
    });
  }

  for (const [key, val] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    const nextPrefix = prefix ? `${prefix}.${key}` : key;
    flattenObjectPaths(val, nextPrefix, maxDepth - 1, results);
  }
  return results;
}
