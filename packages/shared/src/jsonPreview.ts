/**
 * Display-only JSON preview helpers.
 *
 * Node outputs can be huge (tens of thousands of rows, multi-MB HTTP bodies). Rendering
 * `JSON.stringify(output, null, 2)` straight into the DOM freezes the browser, so UI code
 * builds a bounded preview instead. These helpers NEVER mutate the input and must only be
 * used for display / documentation samples — never for data that flows into execution.
 */

export interface JsonDisplayPreviewOptions {
  /** Max items rendered per array (default 50). */
  maxArrayItems?: number;
  /** Max keys rendered per object (default 200). */
  maxObjectKeys?: number;
  /** Max characters per string value (default 2,000). */
  maxStringChars?: number;
  /** Max nesting depth before collapsing to a placeholder (default 12). */
  maxDepth?: number;
  /** Hard cap on the final pretty-printed text length (default 200,000). */
  maxChars?: number;
}

export interface JsonDisplayPreview {
  /** Pretty-printed (2-space) JSON text, bounded in size. */
  text: string;
  /** True when anything was hidden from the preview. */
  truncated: boolean;
  /** Length of the root value when it is an array, otherwise null. */
  rootItemCount: number | null;
  /** Total array items hidden across the whole value. */
  hiddenArrayItems: number;
}

/** Default number of array items shown by buildJsonDisplayPreview. */
export const JSON_PREVIEW_DEFAULT_ARRAY_ITEMS = 50;

/**
 * Roomier limits for debugging views (single request/response bodies, payload previews) where
 * long error strings or HTML error pages must stay readable; the total `maxChars` cap still
 * protects the DOM.
 */
export const JSON_DEBUG_PREVIEW_OPTIONS: JsonDisplayPreviewOptions = {
  maxArrayItems: 500,
  maxObjectKeys: 1000,
  maxStringChars: 50_000,
  maxDepth: 30,
  maxChars: 500_000,
};

const DEFAULTS: Required<JsonDisplayPreviewOptions> = {
  maxArrayItems: JSON_PREVIEW_DEFAULT_ARRAY_ITEMS,
  maxObjectKeys: 200,
  maxStringChars: 2000,
  maxDepth: 12,
  maxChars: 200_000,
};

const fmt = (n: number) => n.toLocaleString('en-US');

interface TrimState {
  truncated: boolean;
  hiddenArrayItems: number;
}

function trimValue(
  value: unknown,
  depth: number,
  opts: Required<JsonDisplayPreviewOptions>,
  state: TrimState,
  withMarkers: boolean
): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (value.length <= opts.maxStringChars) return value;
    state.truncated = true;
    const head = value.slice(0, opts.maxStringChars);
    return withMarkers ? `${head}… (+${fmt(value.length - opts.maxStringChars)} chars)` : head;
  }
  if (typeof value !== 'object') return value;

  if (depth >= opts.maxDepth) {
    state.truncated = true;
    if (!withMarkers) return Array.isArray(value) ? [] : {};
    return Array.isArray(value)
      ? `[nested array: ${fmt(value.length)} items]`
      : `[nested object: ${fmt(Object.keys(value as Record<string, unknown>).length)} keys]`;
  }

  if (Array.isArray(value)) {
    const kept = value.length > opts.maxArrayItems ? value.slice(0, opts.maxArrayItems) : value;
    const out = kept.map((v) => trimValue(v, depth + 1, opts, state, withMarkers));
    if (value.length > kept.length) {
      const hidden = value.length - kept.length;
      state.truncated = true;
      state.hiddenArrayItems += hidden;
      if (withMarkers) out.push(`… ${fmt(hidden)} more items (${fmt(value.length)} total)`);
    }
    return out;
  }

  const entries = Object.entries(value as Record<string, unknown>);
  const out: Record<string, unknown> = {};
  const kept = entries.length > opts.maxObjectKeys ? entries.slice(0, opts.maxObjectKeys) : entries;
  for (const [k, v] of kept) {
    out[k] = trimValue(v, depth + 1, opts, state, withMarkers);
  }
  if (entries.length > kept.length) {
    state.truncated = true;
    if (withMarkers) out['…'] = `${fmt(entries.length - kept.length)} more keys (${fmt(entries.length)} total)`;
  }
  return out;
}

/** Build a bounded, pretty-printed JSON preview suitable for rendering in the DOM. */
export function buildJsonDisplayPreview(
  value: unknown,
  options: JsonDisplayPreviewOptions = {}
): JsonDisplayPreview {
  const opts = { ...DEFAULTS, ...options };
  const state: TrimState = { truncated: false, hiddenArrayItems: 0 };
  const rootItemCount = Array.isArray(value) ? value.length : null;

  if (value === undefined) {
    return { text: 'undefined', truncated: false, rootItemCount, hiddenArrayItems: 0 };
  }

  const trimmed = trimValue(value, 0, opts, state, true);
  let text: string;
  try {
    text = JSON.stringify(trimmed, null, 2) ?? String(trimmed);
  } catch {
    text = String(trimmed);
  }
  if (text.length > opts.maxChars) {
    state.truncated = true;
    text = `${text.slice(0, opts.maxChars)}\n… (display truncated at ${fmt(opts.maxChars)} chars)`;
  }
  return {
    text,
    truncated: state.truncated,
    rootItemCount,
    hiddenArrayItems: state.hiddenArrayItems,
  };
}

/**
 * Shrink a JSON value into a representative sample (e.g. for API Wiki response samples):
 * arrays are sliced and long strings cut, without inserting any marker values, so the
 * result keeps the original shape.
 */
export function trimJsonSample(
  value: unknown,
  options: Pick<JsonDisplayPreviewOptions, 'maxArrayItems' | 'maxObjectKeys' | 'maxStringChars' | 'maxDepth'> = {}
): unknown {
  const opts = { ...DEFAULTS, maxArrayItems: 3, ...options };
  return trimValue(value, 0, opts, { truncated: false, hiddenArrayItems: 0 }, false);
}
