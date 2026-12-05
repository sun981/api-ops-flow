import { resolveTemplatePreservingType } from './expression.js';
import {
  DEFAULT_JS_ALL_ITEMS_CODE,
  DEFAULT_JS_CODE,
  DEFAULT_JS_PER_ITEM_CODE,
  DEFAULT_PY_ALL_ITEMS_CODE,
  DEFAULT_PY_CODE,
  DEFAULT_PY_PER_ITEM_CODE,
  type CodeInputBinding,
  type CodeLanguage,
  type CodeNodeConfig,
} from './types.js';

export const CODE_INPUT_IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

export function isValidCodeInputIdentifier(name: string): boolean {
  return CODE_INPUT_IDENTIFIER_RE.test(name.trim());
}

export function formatCodeInputAccessor(name: string, language: CodeLanguage): string {
  const clean = name.trim();
  if (!clean) return 'inputs';
  if (language === 'python') {
    return `inputs.get(${JSON.stringify(clean)})`;
  }
  return CODE_INPUT_IDENTIFIER_RE.test(clean)
    ? `inputs.${clean}`
    : `inputs[${JSON.stringify(clean)}]`;
}

/**
 * Legacy top-level per-item execution mode: only active for previously saved workflows
 * that explicitly have `mode: 'per_item'` and no Kissflow-style `inputs` bindings.
 */
export function isLegacyPerItemCodeConfig(
  config: Partial<CodeNodeConfig> | null | undefined
): boolean {
  if (!config) return false;
  return config.mode === 'per_item' && (config.inputs?.length ?? 0) === 0;
}

const DEFAULT_CODE_TEMPLATES = new Set<string>([
  '',
  DEFAULT_JS_CODE.trim(),
  DEFAULT_PY_CODE.trim(),
  DEFAULT_JS_ALL_ITEMS_CODE.trim(),
  DEFAULT_JS_PER_ITEM_CODE.trim(),
  DEFAULT_PY_ALL_ITEMS_CODE.trim(),
  DEFAULT_PY_PER_ITEM_CODE.trim(),
]);

export function isDefaultCodeTemplate(code: string): boolean {
  return DEFAULT_CODE_TEMPLATES.has(code.trim());
}

export function getCodeValueTypeLabel(val: unknown): string {
  if (val === null) return 'null';
  if (val === undefined) return 'undefined';
  if (Array.isArray(val)) return `array(${val.length})`;
  return typeof val;
}

export interface ResolvedCodeInputEntry {
  index: number;
  name: string;
  rawValue: string;
  resolvedValue: unknown;
  valueType: string;
  truncatedFrom?: number;
  isValidIdentifier: boolean;
}

export interface ResolvedCodeInputsResult {
  inputs: Record<string, unknown>;
  entries: ResolvedCodeInputEntry[];
  duplicateNames: string[];
}

/**
 * Resolves explicit Kissflow-style `inputs` bindings against the workflow/preview context
 * using type-preserving template evaluation (`resolveTemplatePreservingType`).
 *
 * When `bindings` is empty, returns `{ inputs: {}, entries: [], duplicateNames: [] }`
 * with NO implicit fallback to upstream data so standalone Code nodes stay pure.
 */
export function resolveCodeInputs(
  bindings: CodeInputBinding[] | undefined | null,
  context: Record<string, unknown>,
  options?: { arrayItemLimit?: number }
): ResolvedCodeInputsResult {
  const list = Array.isArray(bindings) ? bindings : [];
  const inputs: Record<string, unknown> = {};
  const entries: ResolvedCodeInputEntry[] = [];
  const seen = new Set<string>();
  const duplicateNames = new Set<string>();
  const arrayLimit =
    options?.arrayItemLimit !== undefined && options.arrayItemLimit > 0
      ? Math.floor(options.arrayItemLimit)
      : undefined;

  list.forEach((binding, index) => {
    const name = String(binding?.name ?? '').trim();
    const rawValue = String(binding?.value ?? '');
    if (!name) return;

    if (seen.has(name)) {
      duplicateNames.add(name);
    }
    seen.add(name);

    let resolvedRaw = resolveTemplatePreservingType(rawValue, context);
    if (typeof resolvedRaw === 'string') {
      const trimmedVal = resolvedRaw.trim();
      if (
        (trimmedVal.startsWith('{') && trimmedVal.endsWith('}')) ||
        (trimmedVal.startsWith('[') && trimmedVal.endsWith(']'))
      ) {
        try {
          resolvedRaw = JSON.parse(trimmedVal);
        } catch {
          // Keep as plain string if not valid JSON
        }
      }
    }
    let resolvedValue = resolvedRaw;
    let truncatedFrom: number | undefined;

    if (arrayLimit !== undefined && Array.isArray(resolvedRaw) && resolvedRaw.length > arrayLimit) {
      truncatedFrom = resolvedRaw.length;
      resolvedValue = resolvedRaw.slice(0, arrayLimit);
    }

    inputs[name] = resolvedValue;
    entries.push({
      index,
      name,
      rawValue,
      resolvedValue,
      valueType: getCodeValueTypeLabel(resolvedValue),
      truncatedFrom,
      isValidIdentifier: isValidCodeInputIdentifier(name),
    });
  });

  return {
    inputs,
    entries,
    duplicateNames: Array.from(duplicateNames),
  };
}

/**
 * Parses a user-entered preview override string for a single input binding without
 * corrupting leading-zero string IDs (e.g. "00127" stays string "00127").
 */
export function parseCodePreviewSampleValue(raw: string): {
  value: unknown;
  valueType: string;
  error?: string;
} {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return { value: '', valueType: 'string' };
  }

  // Leading-zero numeric literals like 00127 MUST remain strings (e.g. employee/order IDs)
  if (/^-?0\d+$/.test(trimmed)) {
    return { value: trimmed, valueType: 'string' };
  }

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      return { value: parsed, valueType: getCodeValueTypeLabel(parsed) };
    } catch (err) {
      return {
        value: raw,
        valueType: 'string',
        error: err instanceof Error ? err.message : 'Invalid JSON',
      };
    }
  }

  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    trimmed === 'true' ||
    trimmed === 'false' ||
    trimmed === 'null' ||
    /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(trimmed)
  ) {
    try {
      const parsed = JSON.parse(trimmed);
      return { value: parsed, valueType: getCodeValueTypeLabel(parsed) };
    } catch {
      return { value: raw, valueType: 'string' };
    }
  }

  return { value: raw, valueType: 'string' };
}

export function formatCodePreviewSampleValue(val: unknown): string {
  if (val === undefined) return '';
  if (typeof val === 'string') return val;
  try {
    return JSON.stringify(val, null, 2);
  } catch {
    return String(val);
  }
}
