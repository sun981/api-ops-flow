import {
  capNodeOutputForHydration,
  isExternalizedLoopOutput,
  LOOP_INLINE_ITEMS_LIMIT,
  LOOP_INLINE_MAX_BYTES,
  resolveJsonTemplate,
  resolveTemplatePreservingType,
  resolveTemplateString,
  type CompactLoopOutputOptions,
  type SetFieldsConfig,
} from '@api-ops/shared';
import { safeJsonStringify } from './executionStore.js';

/**
 * Pure engine helpers shared by the orchestrator, node handlers and composite runner
 * (Issue #10 PR 3). This module must never import from `executor.ts`.
 */

export function getLoopCompactionOptionsFromEnv(): Pick<
  CompactLoopOutputOptions,
  'inlineItemsLimit' | 'inlineMaxBytes'
> {
  const rawItems = process.env.API_OPS_LOOP_INLINE_ITEMS_LIMIT;
  const rawBytes = process.env.API_OPS_LOOP_INLINE_MAX_BYTES;
  const parsedItems = rawItems !== undefined && rawItems !== '' ? Number(rawItems) : NaN;
  const parsedBytes = rawBytes !== undefined && rawBytes !== '' ? Number(rawBytes) : NaN;
  return {
    inlineItemsLimit:
      Number.isFinite(parsedItems) && parsedItems >= 0
        ? Math.floor(parsedItems)
        : LOOP_INLINE_ITEMS_LIMIT,
    inlineMaxBytes:
      Number.isFinite(parsedBytes) && parsedBytes >= 1024
        ? Math.floor(parsedBytes)
        : LOOP_INLINE_MAX_BYTES,
  };
}

export function buildNodeCompletedSseOutput(
  persistedOutput: unknown,
  outputBytes: number | null
): { output: unknown; outputCapped?: boolean; outputFullBytes?: number } {
  const isExt = isExternalizedLoopOutput(persistedOutput);
  const cappedRes = capNodeOutputForHydration(persistedOutput);
  const isCapped = cappedRes.capped || isExt;
  return {
    output: cappedRes.output,
    ...(isCapped ? { outputCapped: true } : {}),
    ...(isCapped && !isExt && outputBytes !== null ? { outputFullBytes: outputBytes } : {}),
  };
}

export function setNestedPathValue(target: Record<string, unknown>, pathStr: string, value: unknown): void {
  const parts = pathStr.split('.').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return;
  let curr: Record<string, unknown> = target;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i];
    if (typeof curr[key] !== 'object' || curr[key] === null || Array.isArray(curr[key])) {
      curr[key] = {};
    }
    curr = curr[key] as Record<string, unknown>;
  }
  curr[parts[parts.length - 1]] = value;
}

export function applySetFields(
  cfg: SetFieldsConfig,
  baseInput: unknown,
  runtimeContext: Record<string, unknown>
): Record<string, unknown> {
  const result: Record<string, unknown> =
    cfg.keepExisting && baseInput && typeof baseInput === 'object' && !Array.isArray(baseInput)
      ? structuredClone(baseInput as Record<string, unknown>)
      : {};

  for (const field of cfg.fields) {
    const key = field.key.trim();
    if (!key) continue;
    let val: unknown;
    switch (field.valueType) {
      case 'string':
        val = resolveTemplateString(field.value, runtimeContext);
        break;
      case 'number': {
        const s = resolveTemplateString(field.value, runtimeContext).trim();
        const n = Number(s);
        val = Number.isNaN(n) ? null : n;
        break;
      }
      case 'boolean': {
        const s = resolveTemplateString(field.value, runtimeContext).trim().toLowerCase();
        val = ['true', '1', 'yes', 'y'].includes(s);
        break;
      }
      case 'json':
        val = resolveJsonTemplate(field.value, runtimeContext);
        break;
      case 'auto':
      default:
        val = resolveTemplatePreservingType(field.value, runtimeContext);
        break;
    }
    setNestedPathValue(result, key, val);
  }
  return result;
}

export function summarizeDataPreview(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val.slice(0, 60);
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (typeof val === 'object') {
    const o = val as Record<string, unknown>;
    if (typeof o.email === 'string' && o.email) return o.email;
    if (typeof o['อีเมลบริษัท'] === 'string' && o['อีเมลบริษัท']) return String(o['อีเมลบริษัท']);
    if (typeof o.fullName === 'string' && o.fullName) return o.fullName;
    if (typeof o.name === 'string' && o.name) return o.name;
    if (typeof o.fileName === 'string' && o.fileName) return o.fileName;
    if (typeof o.method === 'string' && o.status !== undefined) {
      return `${o.method} → HTTP ${o.status ?? 'ERR'}`;
    }
    if (typeof o.operation === 'string' && typeof o.dialect === 'string') {
      const opTag = `DB ${o.operation.toUpperCase()}`;
      const tbl = typeof o.table === 'string' && o.table ? ` ${o.table}` : '';
      const cnt =
        typeof o.affectedRows === 'number' && o.operation !== 'select'
          ? `${o.affectedRows} affected`
          : `${Number(o.rowCount ?? 0)} row(s)`;
      return `${opTag}${tbl} · ${cnt}`;
    }
    if (Array.isArray(o.activePorts) && typeof o.componentName === 'string') {
      return `${o.componentName} → [${(o.activePorts as string[]).join(', ')}]`;
    }
    if (Array.isArray(o.items)) {
      const first = o.items[0];
      const firstHint = first ? summarizeDataPreview(first) : '';
      return `${o.items.length} item(s)${firstHint ? ` · ${firstHint}` : ''}`;
    }
    const raw = safeJsonStringify(val);
    return raw.length > 56 ? `${raw.slice(0, 56)}…` : raw;
  }
  return '';
}

export function makePreview(val: unknown): unknown {
  if (val === null || val === undefined) return val;
  if (Array.isArray(val)) return val.slice(0, 5);
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    const extTotal = isExternalizedLoopOutput(val) ? val._totalItems : null;
    const preview: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (Array.isArray(v)) {
        preview[k] = v.slice(0, 5);
        preview[`_${k}Total`] = k === 'items' && extTotal !== null ? extTotal : v.length;
      } else {
        preview[k] = v;
      }
    }
    return preview;
  }
  return val;
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (signal) {
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      if (signal.aborted) {
        clearTimeout(timer);
        resolve();
      } else {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    }
  });
}

export function extractArrayFromOutput(srcOutput: unknown): unknown[] {
  if (Array.isArray(srcOutput)) return srcOutput;
  if (srcOutput && typeof srcOutput === 'object') {
    const src = srcOutput as Record<string, unknown>;
    if (Array.isArray(src.items)) return src.items;
    if (Array.isArray(src.rows)) return src.rows;
    if (Array.isArray(src.item)) return src.item;
    if (src.body !== undefined) {
      if (Array.isArray(src.body)) return src.body;
      if (src.body && typeof src.body === 'object') {
        const b = src.body as Record<string, unknown>;
        if (Array.isArray(b.items)) return b.items;
        if (Array.isArray(b.data)) return b.data;
        if (b.data && typeof b.data === 'object' && Array.isArray((b.data as Record<string, unknown>).items)) {
          return (b.data as { items: unknown[] }).items;
        }
      }
    }
  }
  return [];
}
