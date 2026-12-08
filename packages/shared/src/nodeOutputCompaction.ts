import type { ExternalizedLoopOutput } from './types.js';

/** Default maximum loop items stored inline in `execution_node_runs.output_json`. */
export const LOOP_INLINE_ITEMS_LIMIT = 50;
/** Default maximum UTF-8 bytes of a loop's `output_json` stored inline before externalizing. */
export const LOOP_INLINE_MAX_BYTES = 64 * 1024;
/** Default number of sample items retained inside an externalized loop's `items` preview slice. */
export const LOOP_PREVIEW_ITEMS_LIMIT = 20;
/** Soft UTF-8 byte budget for a compacted externalized loop `output_json`. */
export const LOOP_PREVIEW_MAX_BYTES = 24 * 1024;

/** Default limits for `outputs=capped` hydration and SSE `node:completed` payloads. */
export const HYDRATION_OUTPUT_MAX_ARRAY_ITEMS = 25;
export const HYDRATION_OUTPUT_MAX_OBJECT_KEYS = 100;
export const HYDRATION_OUTPUT_MAX_STRING_CHARS = 2000;
export const HYDRATION_OUTPUT_MAX_DEPTH = 8;
export const HYDRATION_OUTPUT_MAX_BYTES = 24 * 1024;

const textEncoder = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return textEncoder.encode(text).byteLength;
}

export function isExternalizedLoopOutput(val: unknown): val is ExternalizedLoopOutput {
  return (
    Boolean(val) &&
    typeof val === 'object' &&
    !Array.isArray(val) &&
    (val as Record<string, unknown>)._itemsExternalized === true
  );
}

interface TrimLimits {
  maxArrayItems: number;
  maxObjectKeys: number;
  maxStringChars: number;
  maxDepth: number;
  stripPreviewTotalKeys: boolean;
}

interface TrimState {
  truncated: boolean;
  strippedPreviewKeys: boolean;
}

function trimShapePreserving(
  value: unknown,
  depth: number,
  limits: TrimLimits,
  state: TrimState
): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (value.length <= limits.maxStringChars) return value;
    state.truncated = true;
    return value.slice(0, limits.maxStringChars);
  }
  if (typeof value !== 'object') return value;

  if (depth >= limits.maxDepth) {
    state.truncated = true;
    return Array.isArray(value) ? [] : {};
  }

  if (Array.isArray(value)) {
    const kept = value.length > limits.maxArrayItems ? value.slice(0, limits.maxArrayItems) : value;
    if (value.length > kept.length) state.truncated = true;
    return kept.map((item) => trimShapePreserving(item, depth + 1, limits, state));
  }

  const record = value as Record<string, unknown>;
  const rawEntries = Object.entries(record);
  const filteredEntries =
    limits.stripPreviewTotalKeys && depth === 0
      ? rawEntries.filter(([k, v]) => {
          if (k.startsWith('_') && k.endsWith('Total') && typeof v === 'number') {
            const baseKey = k.slice(1, -'Total'.length);
            if (baseKey && Array.isArray(record[baseKey])) {
              state.strippedPreviewKeys = true;
              return false;
            }
          }
          return true;
        })
      : rawEntries;

  const keptEntries =
    filteredEntries.length > limits.maxObjectKeys
      ? filteredEntries.slice(0, limits.maxObjectKeys)
      : filteredEntries;
  if (filteredEntries.length > keptEntries.length) state.truncated = true;

  const out: Record<string, unknown> = {};
  for (const [k, v] of keptEntries) {
    out[k] = trimShapePreserving(v, depth + 1, limits, state);
  }
  return out;
}

function safeSerializedBytes(val: unknown): number {
  try {
    const s = JSON.stringify(val);
    return s ? utf8ByteLength(s) : 0;
  } catch {
    return utf8ByteLength(String(val));
  }
}

export interface CompactLoopOutputOptions {
  executionId: string;
  loopNodeId: string;
  inlineItemsLimit?: number;
  inlineMaxBytes?: number;
  previewItemsLimit?: number;
  previewMaxBytes?: number;
}

export interface CompactLoopOutputResult {
  output: unknown;
  externalized: boolean;
}

/**
 * Compacts a depth-0 loop node's output before persisting to `execution_node_runs.output_json`.
 * Small loops (`items.length <= inlineItemsLimit` and `<= inlineMaxBytes`) stay inline untouched;
 * larger loops keep all summary counters plus a bounded preview slice of `items` and mark
 * `_itemsExternalized: true` so full `items` can be transparently reconstructed from
 * `execution_item_logs` (+ `extra_json`) on demand.
 */
export function compactLoopOutputForStorage(
  output: unknown,
  options: CompactLoopOutputOptions
): CompactLoopOutputResult {
  if (!output || typeof output !== 'object' || Array.isArray(output)) {
    return { output, externalized: false };
  }

  if (isExternalizedLoopOutput(output)) {
    return { output, externalized: true };
  }

  const obj = output as Record<string, unknown>;
  if (!Array.isArray(obj.items)) {
    return { output, externalized: false };
  }

  const inlineItemsLimit = Math.max(0, options.inlineItemsLimit ?? LOOP_INLINE_ITEMS_LIMIT);
  const inlineMaxBytes = Math.max(1024, options.inlineMaxBytes ?? LOOP_INLINE_MAX_BYTES);
  const previewItemsLimit = Math.max(1, options.previewItemsLimit ?? LOOP_PREVIEW_ITEMS_LIMIT);
  const previewMaxBytes = Math.max(2048, options.previewMaxBytes ?? LOOP_PREVIEW_MAX_BYTES);

  const fullItems = obj.items;
  // Fast path: skip serializing multi-MB arrays when item count already exceeds threshold.
  let shouldExternalize = fullItems.length > inlineItemsLimit;
  if (!shouldExternalize) {
    shouldExternalize = safeSerializedBytes(output) > inlineMaxBytes;
  }

  if (!shouldExternalize) {
    return { output, externalized: false };
  }

  const { items: _ignoredItems, ...rest } = obj;
  return {
    output: buildExternalizedLoopOutput(rest, fullItems, fullItems.length, options),
    externalized: true,
  };
}

/**
 * Builds the externalized form of a loop output (the shape `compactLoopOutputForStorage` stores)
 * from its summary fields, the leading items of its full `items` list and the full item count.
 * `headItems` only needs the first `previewItemsLimit` items, so a loop that never held its full
 * item list in memory (Issue #8 Stage 2) produces exactly the same object as compacting the full
 * output would.
 */
export function buildExternalizedLoopOutput(
  summaryFields: Record<string, unknown>,
  headItems: readonly unknown[],
  totalItems: number,
  options: Pick<
    CompactLoopOutputOptions,
    'executionId' | 'loopNodeId' | 'previewItemsLimit' | 'previewMaxBytes'
  >
): ExternalizedLoopOutput {
  const { items: _ignoredItems, ...rest } = summaryFields;
  const obj = rest;
  const previewItemsLimit = Math.max(1, options.previewItemsLimit ?? LOOP_PREVIEW_ITEMS_LIMIT);
  const previewMaxBytes = Math.max(2048, options.previewMaxBytes ?? LOOP_PREVIEW_MAX_BYTES);

  const buildCandidate = (
    itemLimit: number,
    maxStringChars: number,
    maxArrayItems: number,
    maxDepth: number
  ): ExternalizedLoopOutput => {
    const slice = headItems.slice(0, itemLimit);
    const trimmedItems = slice.map((item) =>
      trimShapePreserving(
        item,
        0,
        {
          maxArrayItems,
          maxObjectKeys: 80,
          maxStringChars,
          maxDepth,
          stripPreviewTotalKeys: false,
        },
        { truncated: false, strippedPreviewKeys: false }
      )
    );
    return {
      ...rest,
      _itemsExternalized: true,
      _executionId: options.executionId,
      _loopNodeId: options.loopNodeId,
      _totalItems: totalItems,
      _previewCount: trimmedItems.length,
      items: trimmedItems,
      total: typeof obj.total === 'number' ? obj.total : totalItems,
      completed: typeof obj.completed === 'number' ? obj.completed : totalItems,
      successCount: typeof obj.successCount === 'number' ? obj.successCount : 0,
      failedCount: typeof obj.failedCount === 'number' ? obj.failedCount : 0,
      autoStoppedReason:
        typeof obj.autoStoppedReason === 'string' || obj.autoStoppedReason === null
          ? obj.autoStoppedReason
          : null,
      aborted: Boolean(obj.aborted),
    };
  };

  const passes: Array<[number, number, number, number]> = [
    [previewItemsLimit, 1000, 10, 6],
    [Math.min(previewItemsLimit, 10), 600, 6, 5],
    [Math.min(previewItemsLimit, 5), 350, 4, 4],
    [Math.min(previewItemsLimit, 2), 200, 3, 3],
    [1, 120, 2, 3],
  ];

  let candidate = buildCandidate(...passes[0]);
  if (safeSerializedBytes(candidate) <= previewMaxBytes) {
    return candidate;
  }

  for (let i = 1; i < passes.length; i++) {
    candidate = buildCandidate(...passes[i]);
    if (safeSerializedBytes(candidate) <= previewMaxBytes) {
      return candidate;
    }
  }

  return candidate;
}

export interface CapNodeOutputOptions {
  maxArrayItems?: number;
  maxObjectKeys?: number;
  maxStringChars?: number;
  maxDepth?: number;
  maxBytes?: number;
  /** Strip synthetic `_<key>Total` keys injected by `makePreview` when falling back to `output_preview_json`. */
  stripPreviewTotalKeys?: boolean;
}

export interface CapNodeOutputResult {
  output: unknown;
  capped: boolean;
}

/**
 * Produces a shape-preserving bounded copy of a node's output for `outputs=capped` hydration
 * and SSE `node:completed` events without injecting synthetic strings into arrays.
 */
export function capNodeOutputForHydration(
  output: unknown,
  options: CapNodeOutputOptions = {}
): CapNodeOutputResult {
  if (output === null || output === undefined) {
    return { output, capped: false };
  }

  const externalized = isExternalizedLoopOutput(output);
  const maxArrayItems = Math.max(1, options.maxArrayItems ?? HYDRATION_OUTPUT_MAX_ARRAY_ITEMS);
  const maxObjectKeys = Math.max(5, options.maxObjectKeys ?? HYDRATION_OUTPUT_MAX_OBJECT_KEYS);
  const maxStringChars = Math.max(64, options.maxStringChars ?? HYDRATION_OUTPUT_MAX_STRING_CHARS);
  const maxDepth = Math.max(2, options.maxDepth ?? HYDRATION_OUTPUT_MAX_DEPTH);
  const maxBytes = Math.max(2048, options.maxBytes ?? HYDRATION_OUTPUT_MAX_BYTES);
  const stripPreviewTotalKeys = Boolean(options.stripPreviewTotalKeys);

  const runPass = (limits: TrimLimits): { value: unknown; state: TrimState } => {
    const state: TrimState = { truncated: false, strippedPreviewKeys: false };
    const value = trimShapePreserving(output, 0, limits, state);
    return { value, state };
  };

  const first = runPass({
    maxArrayItems,
    maxObjectKeys,
    maxStringChars,
    maxDepth,
    stripPreviewTotalKeys,
  });

  if (safeSerializedBytes(first.value) <= maxBytes) {
    const capped = externalized || first.state.truncated;
    if (!capped && !first.state.strippedPreviewKeys) {
      return { output, capped: false };
    }
    return { output: first.value, capped };
  }

  const tighteningPasses: TrimLimits[] = [
    {
      maxArrayItems: Math.min(maxArrayItems, 10),
      maxObjectKeys: Math.min(maxObjectKeys, 60),
      maxStringChars: Math.min(maxStringChars, 800),
      maxDepth: Math.min(maxDepth, 6),
      stripPreviewTotalKeys,
    },
    {
      maxArrayItems: Math.min(maxArrayItems, 5),
      maxObjectKeys: Math.min(maxObjectKeys, 40),
      maxStringChars: Math.min(maxStringChars, 400),
      maxDepth: Math.min(maxDepth, 5),
      stripPreviewTotalKeys,
    },
    {
      maxArrayItems: Math.min(maxArrayItems, 2),
      maxObjectKeys: Math.min(maxObjectKeys, 25),
      maxStringChars: Math.min(maxStringChars, 200),
      maxDepth: Math.min(maxDepth, 4),
      stripPreviewTotalKeys,
    },
    {
      maxArrayItems: 1,
      maxObjectKeys: Math.min(maxObjectKeys, 20),
      maxStringChars: Math.min(maxStringChars, 120),
      maxDepth: Math.min(maxDepth, 3),
      stripPreviewTotalKeys,
    },
  ];

  let latest = first.value;
  for (const pass of tighteningPasses) {
    const res = runPass(pass);
    latest = res.value;
    if (safeSerializedBytes(latest) <= maxBytes) {
      return { output: latest, capped: true };
    }
  }

  return { output: latest, capped: true };
}
