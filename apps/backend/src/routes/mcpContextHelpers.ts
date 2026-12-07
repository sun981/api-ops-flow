import type {
  ExecutionFailureSummary,
  ExecutionItemLog,
  ExecutionNodeRun,
  ExecutionStepLog,
  McpCapStage,
  WorkflowGraph,
  WorkflowNode,
} from '@api-ops/shared';

export const MCP_DEFAULT_MAX_RESPONSE_CHARS = 36_000;
export const MCP_DEFAULT_SAMPLE_ROW_LIMIT = 3;
export const MCP_MAX_SAMPLE_ROW_LIMIT = 20;
export const MCP_DEFAULT_PREVIEW_LIMIT = 5;
export const MCP_MAX_PREVIEW_LIMIT = 50;
export const MCP_MAX_DIAGNOSTIC_ITEMS = 20;
export const MCP_DB_SCHEMA_COMPACT_THRESHOLD = 20;
export const MCP_DB_SCHEMA_SAMPLE_COLUMNS = 8;
export const MCP_ITEM_FIELD_MAX_CHARS = 1_500;
export const MCP_ITEM_MAX_STEPS = 15;
export const MCP_WORKFLOW_PINNED_OUTPUT_MAX_CHARS = 1_500;
export const MCP_WORKFLOW_SAMPLE_RESPONSE_MAX_CHARS = 1_000;
export const MCP_WORKFLOW_STRING_FIELD_MAX_CHARS = 4_000;
export const MCP_WORKFLOW_CODE_FIELD_MAX_CHARS = 16_000;
export const MCP_NODE_OUTPUT_SINGLE_MAX_CHARS = 12_000;
export const MCP_NODE_OUTPUT_ALL_MAX_CHARS = 3_000;

const CODE_LIKE_CONFIG_KEYS = new Set(['code', 'sql', 'rawSql']);

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function jsonDeepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || a === undefined || b === undefined) return false;
  if (typeof a !== 'object' || typeof b !== 'object') return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

export function truncateStringWithNote(str: string, maxChars: number): string {
  if (str.length <= maxChars) return str;
  const safeMax = Math.max(0, maxChars);
  return `${str.slice(0, safeMax)}… [truncated: ${str.length} chars total]`;
}

export function safeJsonLength(value: unknown): number {
  try {
    const s = JSON.stringify(value);
    return s ? s.length : 0;
  } catch {
    return String(value).length;
  }
}

export interface CompactJsonOptions {
  maxArrayItems: number;
  maxObjectKeys: number;
  maxStringChars: number;
  maxDepth: number;
  annotateArrays?: boolean;
  /**
   * When true, checks sibling `_<key>Total` fields produced by `makePreview()` so array
   * truncation annotations always report the real total rather than a pre-sliced length.
   */
  respectPreviewTotalKeys?: boolean;
}

/**
 * Recursively compacts a JSON-serializable value without mutating the original.
 * Arrays longer than `maxArrayItems` are trimmed and optionally annotated with
 * `{ _truncated: true, _originalLength, _omitted }`.
 */
export function compactJsonValue(
  value: unknown,
  opts: CompactJsonOptions
): { value: unknown; truncated: boolean } {
  const seen = new WeakSet<object>();
  let truncated = false;
  const annotateArrays = opts.annotateArrays !== false;
  const respectTotals = opts.respectPreviewTotalKeys === true;

  const walk = (v: unknown, depth: number, knownOriginalLength?: number): unknown => {
    if (v === null || v === undefined) return v;
    if (typeof v === 'string') {
      if (v.length > opts.maxStringChars) {
        truncated = true;
        return truncateStringWithNote(v, opts.maxStringChars);
      }
      return v;
    }
    if (typeof v !== 'object') return v;

    if (seen.has(v as object)) {
      truncated = true;
      return { _truncated: true, _reason: 'circular' };
    }
    if (depth >= opts.maxDepth) {
      truncated = true;
      return Array.isArray(v)
        ? {
            _truncated: true,
            _reason: 'max_depth',
            _type: 'array',
            _originalLength:
              knownOriginalLength !== undefined ? Math.max(knownOriginalLength, v.length) : v.length,
          }
        : {
            _truncated: true,
            _reason: 'max_depth',
            _type: 'object',
            _keyCount: Object.keys(v as Record<string, unknown>).length,
          };
    }

    seen.add(v as object);
    try {
      if (Array.isArray(v)) {
        const limit = Math.max(0, opts.maxArrayItems);
        const kept = v.length > limit ? v.slice(0, limit) : v;
        const out = kept.map((item) => walk(item, depth + 1));
        if (v.length > limit) {
          truncated = true;
          if (annotateArrays) {
            const effectiveTotal =
              knownOriginalLength !== undefined ? Math.max(knownOriginalLength, v.length) : v.length;
            out.push({
              _truncated: true,
              _originalLength: effectiveTotal,
              _omitted: effectiveTotal - limit,
            });
          }
        }
        return out;
      }

      const obj = v as Record<string, unknown>;
      const entries = Object.entries(obj);
      const keyLimit = Math.max(1, opts.maxObjectKeys);
      const kept = entries.length > keyLimit ? entries.slice(0, keyLimit) : entries;
      const out: Record<string, unknown> = {};
      for (const [k, fv] of kept) {
        let siblingTotal: number | undefined;
        if (respectTotals && Array.isArray(fv)) {
          const rawTotal = obj[`_${k}Total`];
          if (typeof rawTotal === 'number' && Number.isFinite(rawTotal)) {
            siblingTotal = rawTotal;
          }
        }
        out[k] = walk(fv, depth + 1, siblingTotal);
      }
      if (entries.length > keyLimit) {
        truncated = true;
        out._truncatedKeys = entries.length - keyLimit;
      }
      return out;
    } finally {
      seen.delete(v as object);
    }
  };

  return { value: walk(value, 0), truncated };
}

/**
 * Compacts `sampleResponse` from `fetch_schema_sample`: recursively trims arrays to at most
 * 2 elements (annotating `_originalLength`) and truncates huge strings.
 */
export function compactSchemaSampleResponse(sampleResponse: unknown): {
  value: unknown;
  truncated: boolean;
} {
  return compactJsonValue(sampleResponse, {
    maxArrayItems: 2,
    maxObjectKeys: 60,
    maxStringChars: 500,
    maxDepth: 6,
    annotateArrays: true,
  });
}

/**
 * Caps an arbitrary field value (e.g. `requestBody`, `responseBody`, `mappedPayload`,
 * `nodeRuns[].output`) to at most ~`maxChars` when serialized, adding a `_truncated` note
 * only when the value actually exceeds the cap.
 */
export function capFieldValue(value: unknown, maxChars = MCP_ITEM_FIELD_MAX_CHARS): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return truncateStringWithNote(value, maxChars);
  }
  if (typeof value !== 'object') return value;

  let raw = '';
  try {
    raw = JSON.stringify(value) ?? '';
  } catch {
    return truncateStringWithNote(String(value), maxChars);
  }
  if (raw.length <= maxChars) return value;

  // Try structured compaction first so JSON structure stays inspectable
  const strCap = Math.max(120, Math.min(600, Math.floor(maxChars / 3)));
  const arrCap = maxChars >= 5_000 ? 10 : 3;
  const keyCap = maxChars >= 5_000 ? 40 : 15;
  const { value: compacted } = compactJsonValue(value, {
    maxArrayItems: arrCap,
    maxObjectKeys: keyCap,
    maxStringChars: strCap,
    maxDepth: maxChars >= 5_000 ? 6 : 4,
    annotateArrays: true,
  });

  const wrapped = isPlainObject(compacted)
    ? { ...compacted, _truncated: true, _originalChars: raw.length }
    : Array.isArray(value)
      ? {
          _truncated: true,
          _originalChars: raw.length,
          _originalLength: value.length,
          preview: compacted,
        }
      : { _truncated: true, _originalChars: raw.length, preview: compacted };

  if (safeJsonLength(wrapped) <= maxChars + 120) {
    return wrapped;
  }

  // Tighter text preview fallback guaranteed under budget
  const previewMax = Math.max(200, Math.floor((maxChars - 160) * 0.7));
  return {
    _truncated: true,
    _originalChars: raw.length,
    ...(Array.isArray(value) ? { _originalLength: value.length } : {}),
    preview: truncateStringWithNote(raw, previewMax),
  };
}

export function capDiagnosticArray<T>(
  arr: T[] | null | undefined,
  max = MCP_MAX_DIAGNOSTIC_ITEMS
): { items: T[]; total: number; truncated: boolean } {
  const list = Array.isArray(arr) ? arr : [];
  const total = list.length;
  if (total <= max) {
    return { items: list, total, truncated: false };
  }
  return {
    items: list.slice(0, max),
    total,
    truncated: true,
  };
}

function isTruncatedMarkerObject(val: unknown): val is { _truncated: true } {
  return isPlainObject(val) && val._truncated === true;
}

function getWorkflowStringFieldThreshold(key: string): number {
  return CODE_LIKE_CONFIG_KEYS.has(key)
    ? MCP_WORKFLOW_CODE_FIELD_MAX_CHARS
    : MCP_WORKFLOW_STRING_FIELD_MAX_CHARS;
}

/**
 * Sanitizes a deep copy of a single WorkflowNode for MCP `get_workflow` responses.
 * NEVER mutates the input node.
 */
export function sanitizeWorkflowNodeForMcp(
  node: WorkflowNode,
  options: { includeDataRows: boolean; sampleRowLimit: number }
): WorkflowNode {
  const copy = structuredClone(node);
  if (options.includeDataRows) {
    return copy;
  }

  const sampleRowLimit = Math.max(0, Math.min(MCP_MAX_SAMPLE_ROW_LIMIT, Math.floor(options.sampleRowLimit)));
  const cfg = isPlainObject(copy.data.config) ? copy.data.config : {};
  copy.data.config = cfg;

  // 1. excel_input: omit full rows and attach summary metadata
  if (copy.type === 'excel_input' && Array.isArray(cfg.rows) && cfg.rows.length > 0) {
    const originalRows = cfg.rows;
    const sampleRows =
      sampleRowLimit > 0
        ? (compactJsonValue(originalRows.slice(0, sampleRowLimit), {
            maxArrayItems: sampleRowLimit,
            maxObjectKeys: 40,
            maxStringChars: 500,
            maxDepth: 4,
            annotateArrays: false,
          }).value as unknown[])
        : [];
    cfg.rows = [];
    cfg._rowsOmitted = true;
    cfg._rowCount = originalRows.length;
    cfg._sampleRows = sampleRows;
  }

  // 2. Large node.data.pinnedOutput
  if (copy.data.pinnedOutput !== undefined && copy.data.pinnedOutput !== null) {
    const pinnedLen = safeJsonLength(copy.data.pinnedOutput);
    if (pinnedLen > MCP_WORKFLOW_PINNED_OUTPUT_MAX_CHARS) {
      const { value: preview } = compactJsonValue(copy.data.pinnedOutput, {
        maxArrayItems: 2,
        maxObjectKeys: 20,
        maxStringChars: 300,
        maxDepth: 4,
        annotateArrays: true,
      });
      copy.data.pinnedOutput = {
        _truncated: true,
        _mcpOmitted: 'pinnedOutput',
        _originalChars: pinnedLen,
        preview,
      };
    }
  }

  // 3. Large field_mapper sampleResponse (both schemaSource.sampleResponse and legacy config.sampleResponse)
  if (copy.type === 'field_mapper') {
    if (isPlainObject(cfg.schemaSource) && cfg.schemaSource.sampleResponse !== undefined) {
      const srLen = safeJsonLength(cfg.schemaSource.sampleResponse);
      if (srLen > MCP_WORKFLOW_SAMPLE_RESPONSE_MAX_CHARS) {
        const { value: preview } = compactSchemaSampleResponse(cfg.schemaSource.sampleResponse);
        cfg.schemaSource.sampleResponse = {
          _truncated: true,
          _mcpOmitted: 'sampleResponse',
          _originalChars: srLen,
          preview,
        };
      }
    }
    if (cfg.sampleResponse !== undefined) {
      const srLen = safeJsonLength(cfg.sampleResponse);
      if (srLen > MCP_WORKFLOW_SAMPLE_RESPONSE_MAX_CHARS) {
        const { value: preview } = compactSchemaSampleResponse(cfg.sampleResponse);
        cfg.sampleResponse = {
          _truncated: true,
          _mcpOmitted: 'sampleResponse',
          _originalChars: srLen,
          preview,
        };
      }
    }
  }

  // 4. Oversized top-level string fields on node.data.config
  for (const [k, v] of Object.entries(cfg)) {
    if (typeof v === 'string') {
      const limit = getWorkflowStringFieldThreshold(k);
      if (v.length > limit) {
        cfg[k] = truncateStringWithNote(v, limit);
      }
    }
  }

  return copy;
}

/**
 * Sanitizes a deep copy of a WorkflowGraph for MCP `get_workflow` responses.
 * NEVER mutates the input graph.
 */
export function sanitizeWorkflowGraphForMcp(
  graph: WorkflowGraph,
  options: { includeDataRows: boolean; sampleRowLimit: number }
): WorkflowGraph {
  return {
    nodes: graph.nodes.map((node) => sanitizeWorkflowNodeForMcp(node, options)),
    edges: structuredClone(graph.edges),
  };
}

/**
 * Restores omitted/truncated data from the active workflow when an AI agent submits a graph
 * to `create_or_update_workflow_draft` after reading a sanitized `get_workflow` response,
 * and ALWAYS strips internal MCP marker keys (`_rowsOmitted`, `_rowCount`, `_sampleRows`, `clearRows`).
 *
 * Guarantees that untouched `excel_input` nodes keep their existing rows with ZERO spurious diff.
 */
export function restoreWorkflowGraphFromActive(
  incomingGraph: WorkflowGraph,
  activeGraph: WorkflowGraph | null
): { graph: WorkflowGraph; restoredExcelRowCounts: Record<string, number> } {
  const copy = structuredClone(incomingGraph);
  const activeById = new Map<string, WorkflowNode>(
    (activeGraph?.nodes ?? []).map((n) => [n.id, n])
  );
  const restoredExcelRowCounts: Record<string, number> = {};

  for (const node of copy.nodes) {
    const cfg = isPlainObject(node.data.config) ? node.data.config : {};
    node.data.config = cfg;
    const activeNode = activeById.get(node.id);
    const activeCfg =
      activeNode && activeNode.type === node.type && isPlainObject(activeNode.data.config)
        ? activeNode.data.config
        : null;

    // 1. excel_input row preservation + internal metadata stripping
    if (node.type === 'excel_input') {
      const hadRowsOmitted = cfg._rowsOmitted === true;
      const explicitClear = cfg.clearRows === true;
      const incomingRows = Array.isArray(cfg.rows) ? cfg.rows : undefined;
      const incomingEmpty = !incomingRows || incomingRows.length === 0;

      delete cfg._rowsOmitted;
      delete cfg._rowCount;
      delete cfg._sampleRows;
      delete cfg.clearRows;

      if (activeCfg) {
        const activeRows = Array.isArray(activeCfg.rows) ? activeCfg.rows : [];
        if (activeRows.length > 0 && !explicitClear && (hadRowsOmitted || incomingEmpty)) {
          cfg.rows = structuredClone(activeRows);
          restoredExcelRowCounts[node.id] = activeRows.length;

          if (
            (!Array.isArray(cfg.columns) || cfg.columns.length === 0) &&
            Array.isArray(activeCfg.columns) &&
            activeCfg.columns.length > 0
          ) {
            cfg.columns = structuredClone(activeCfg.columns);
          }
          if ((!cfg.fileName || cfg.fileName === '') && activeCfg.fileName !== undefined) {
            cfg.fileName = activeCfg.fileName;
          }
          if ((!cfg.sheetName || cfg.sheetName === '') && activeCfg.sheetName !== undefined) {
            cfg.sheetName = activeCfg.sheetName;
          }
          if (
            (!Array.isArray(cfg.sheets) || cfg.sheets.length === 0) &&
            Array.isArray(activeCfg.sheets) &&
            activeCfg.sheets.length > 0
          ) {
            cfg.sheets = structuredClone(activeCfg.sheets);
          }
          if (cfg.hasHeader === undefined && activeCfg.hasHeader !== undefined) {
            cfg.hasHeader = activeCfg.hasHeader;
          }
        }
      }
    }

    if (!activeNode || activeNode.type !== node.type) continue;

    // 2. Restore truncated pinnedOutput if agent sent back our marker verbatim
    if (
      isTruncatedMarkerObject(node.data.pinnedOutput) &&
      activeNode.data.pinnedOutput !== undefined
    ) {
      node.data.pinnedOutput = structuredClone(activeNode.data.pinnedOutput);
    }

    // 3. Restore truncated field_mapper sampleResponse if agent sent back our marker verbatim
    if (node.type === 'field_mapper' && activeCfg) {
      if (
        isPlainObject(cfg.schemaSource) &&
        isTruncatedMarkerObject(cfg.schemaSource.sampleResponse) &&
        isPlainObject(activeCfg.schemaSource) &&
        activeCfg.schemaSource.sampleResponse !== undefined
      ) {
        cfg.schemaSource.sampleResponse = structuredClone(activeCfg.schemaSource.sampleResponse);
      }
      if (isTruncatedMarkerObject(cfg.sampleResponse) && activeCfg.sampleResponse !== undefined) {
        cfg.sampleResponse = structuredClone(activeCfg.sampleResponse);
      }
    }

    // 4. Restore truncated oversized string config fields if untouched
    if (activeCfg) {
      for (const [k, v] of Object.entries(cfg)) {
        if (typeof v === 'string' && typeof activeCfg[k] === 'string') {
          const limit = getWorkflowStringFieldThreshold(k);
          if (activeCfg[k].length > limit && v === truncateStringWithNote(activeCfg[k], limit)) {
            cfg[k] = activeCfg[k];
          }
        }
      }
    }
  }

  return { graph: copy, restoredExcelRowCounts };
}

function capSmallStringRecord(
  rec: Record<string, string> | null | undefined,
  maxKeys = 30,
  maxValChars = 300
): Record<string, string> | null | undefined {
  if (!rec || typeof rec !== 'object') return rec;
  const entries = Object.entries(rec);
  const out: Record<string, string> = {};
  for (const [k, v] of entries.slice(0, maxKeys)) {
    out[k] = typeof v === 'string' ? truncateStringWithNote(v, maxValChars) : String(v);
  }
  if (entries.length > maxKeys) {
    out._truncatedKeys = `${entries.length - maxKeys} more headers omitted`;
  }
  return out;
}

function compactExecutionStepForMcp(
  step: ExecutionStepLog,
  parentItem?: Pick<
    ExecutionItemLog,
    'originalRow' | 'mappedPayload' | 'requestBody' | 'responseBody' | 'maskedHeaders' | 'errorMessage'
  >
): Record<string, unknown> {
  let requestBodyOut: unknown;
  if (
    parentItem &&
    step.requestBody !== null &&
    step.requestBody !== undefined &&
    parentItem.requestBody !== null &&
    parentItem.requestBody !== undefined &&
    jsonDeepEqual(step.requestBody, parentItem.requestBody)
  ) {
    requestBodyOut = '(same as item.requestBody)';
  } else if (
    parentItem &&
    step.requestBody !== null &&
    step.requestBody !== undefined &&
    parentItem.mappedPayload !== null &&
    parentItem.mappedPayload !== undefined &&
    jsonDeepEqual(step.requestBody, parentItem.mappedPayload)
  ) {
    requestBodyOut = '(same as mappedPayload)';
  } else if (
    parentItem &&
    step.requestBody !== null &&
    step.requestBody !== undefined &&
    parentItem.originalRow !== null &&
    parentItem.originalRow !== undefined &&
    jsonDeepEqual(step.requestBody, parentItem.originalRow)
  ) {
    requestBodyOut = '(same as originalRow)';
  } else {
    requestBodyOut = capFieldValue(step.requestBody, MCP_ITEM_FIELD_MAX_CHARS);
  }

  const responseBodyOut =
    parentItem &&
    step.responseBody !== null &&
    step.responseBody !== undefined &&
    parentItem.responseBody !== null &&
    parentItem.responseBody !== undefined &&
    jsonDeepEqual(step.responseBody, parentItem.responseBody)
      ? '(same as item.responseBody)'
      : capFieldValue(step.responseBody, MCP_ITEM_FIELD_MAX_CHARS);

  const headersSameAsParent =
    Boolean(
      parentItem &&
        step.maskedHeaders !== null &&
        step.maskedHeaders !== undefined &&
        parentItem.maskedHeaders !== null &&
        parentItem.maskedHeaders !== undefined &&
        jsonDeepEqual(step.maskedHeaders, parentItem.maskedHeaders)
    );

  const errSameAsParent = Boolean(
    parentItem &&
      step.errorMessage &&
      parentItem.errorMessage &&
      step.errorMessage === parentItem.errorMessage
  );

  const out: Record<string, unknown> = {
    ...step,
    ...(step.requestUrl
      ? { requestUrl: truncateStringWithNote(step.requestUrl, MCP_ITEM_FIELD_MAX_CHARS) }
      : {}),
    ...(requestBodyOut !== null && requestBodyOut !== undefined
      ? { requestBody: requestBodyOut }
      : {}),
    ...(responseBodyOut !== null && responseBodyOut !== undefined
      ? { responseBody: responseBodyOut }
      : {}),
    ...(step.responseHeaders !== undefined && step.responseHeaders !== null
      ? { responseHeaders: capSmallStringRecord(step.responseHeaders) }
      : {}),
    ...(step.errorMessage
      ? {
          errorMessage: errSameAsParent
            ? '(same as item.errorMessage)'
            : truncateStringWithNote(step.errorMessage, MCP_ITEM_FIELD_MAX_CHARS),
        }
      : {}),
    ...(step.sql ? { sql: truncateStringWithNote(step.sql, MCP_ITEM_FIELD_MAX_CHARS) } : {}),
  };

  // Strip null/empty HTTP fields on non-HTTP steps to save tokens
  for (const nullableKey of [
    'httpMethod',
    'requestUrl',
    'requestBody',
    'responseBody',
    'httpStatus',
    'maskedHeaders',
    'responseHeaders',
    'errorMessage',
  ]) {
    if (out[nullableKey] === null || out[nullableKey] === undefined) {
      delete out[nullableKey];
    }
  }

  if (headersSameAsParent) {
    delete out.maskedHeaders;
  } else if (step.maskedHeaders) {
    out.maskedHeaders = capSmallStringRecord(step.maskedHeaders);
  }
  return out;
}

/**
 * Compacts an ExecutionItemLog for MCP output while preserving all IDs, status,
 * multi-step structure (`steps[]` with `replayed`/`ok`/`httpStatus`), and patch audit history,
 * deduplicating identical `mappedPayload`/`requestBody`/`steps[]` payloads, and omitting null
 * HTTP fields on non-HTTP items.
 */
export function compactExecutionItemLogForMcp(item: ExecutionItemLog): Record<string, unknown> {
  const hasOriginalRow = item.originalRow !== null && item.originalRow !== undefined;
  const hasMappedPayload = item.mappedPayload !== null && item.mappedPayload !== undefined;
  const hasRequestBody = item.requestBody !== null && item.requestBody !== undefined;

  const mappedSameAsOrig =
    hasOriginalRow && hasMappedPayload && jsonDeepEqual(item.mappedPayload, item.originalRow);
  const reqSameAsMapped =
    hasRequestBody && hasMappedPayload && jsonDeepEqual(item.requestBody, item.mappedPayload);
  const reqSameAsOrig =
    !reqSameAsMapped &&
    hasRequestBody &&
    hasOriginalRow &&
    jsonDeepEqual(item.requestBody, item.originalRow);

  let stepsOut: unknown = item.steps;
  let stepsTruncated = false;
  let totalSteps: number | undefined;

  if (Array.isArray(item.steps)) {
    totalSteps = item.steps.length;
    if (item.steps.length > MCP_ITEM_MAX_STEPS) {
      stepsTruncated = true;
      const head = item.steps.slice(0, 10).map((s) => compactExecutionStepForMcp(s, item));
      const tail = item.steps.slice(-5).map((s) => compactExecutionStepForMcp(s, item));
      stepsOut = [
        ...head,
        {
          _truncated: true,
          _omittedSteps: item.steps.length - 15,
          _totalSteps: item.steps.length,
        },
        ...tail,
      ];
    } else {
      stepsOut = item.steps.map((s) => compactExecutionStepForMcp(s, item));
    }
  }

  const patchesOut = Array.isArray(item.patches)
    ? item.patches.map((p) => ({
        ...p,
        previousPayload: capFieldValue(p.previousPayload, MCP_ITEM_FIELD_MAX_CHARS),
        nextPayload: capFieldValue(p.nextPayload, MCP_ITEM_FIELD_MAX_CHARS),
        reason: truncateStringWithNote(p.reason, 500),
      }))
    : undefined;

  const reqOut = reqSameAsMapped
    ? mappedSameAsOrig
      ? '(same as originalRow)'
      : '(same as mappedPayload)'
    : reqSameAsOrig
      ? '(same as originalRow)'
      : capFieldValue(item.requestBody, MCP_ITEM_FIELD_MAX_CHARS);

  const respOut = capFieldValue(item.responseBody, MCP_ITEM_FIELD_MAX_CHARS);

  return {
    id: item.id,
    executionId: item.executionId,
    loopNodeId: item.loopNodeId,
    itemIndex: item.itemIndex,
    status: item.status,
    originalRow: capFieldValue(item.originalRow, MCP_ITEM_FIELD_MAX_CHARS),
    mappedPayload: mappedSameAsOrig
      ? '(same as originalRow)'
      : capFieldValue(item.mappedPayload, MCP_ITEM_FIELD_MAX_CHARS),
    ...(item.originalMappedPayload !== undefined
      ? { originalMappedPayload: capFieldValue(item.originalMappedPayload, MCP_ITEM_FIELD_MAX_CHARS) }
      : {}),
    ...(item.httpMethod !== null && item.httpMethod !== undefined ? { httpMethod: item.httpMethod } : {}),
    ...(item.requestUrl
      ? { requestUrl: truncateStringWithNote(item.requestUrl, MCP_ITEM_FIELD_MAX_CHARS) }
      : {}),
    ...(item.maskedHeaders !== null && item.maskedHeaders !== undefined
      ? { maskedHeaders: capSmallStringRecord(item.maskedHeaders) }
      : {}),
    ...(reqOut !== null && reqOut !== undefined ? { requestBody: reqOut } : {}),
    ...(item.httpStatus !== null && item.httpStatus !== undefined ? { httpStatus: item.httpStatus } : {}),
    ...(respOut !== null && respOut !== undefined ? { responseBody: respOut } : {}),
    ...(item.errorMessage
      ? { errorMessage: truncateStringWithNote(item.errorMessage, MCP_ITEM_FIELD_MAX_CHARS) }
      : {}),
    durationMs: item.durationMs,
    ...(stepsOut !== undefined ? { steps: stepsOut } : {}),
    ...(stepsTruncated ? { stepsTruncated: true, totalSteps } : {}),
    ...(patchesOut ? { patches: patchesOut } : {}),
    createdAt: item.createdAt,
  };
}

function dedupePreviewRecord(val: unknown): unknown {
  if (!isPlainObject(val)) return val;
  const copy: Record<string, unknown> = { ...val };
  const hasOrig = copy.originalRow !== null && copy.originalRow !== undefined;
  const hasMapped = copy.mappedPayload !== null && copy.mappedPayload !== undefined;
  const hasReq = copy.requestBody !== null && copy.requestBody !== undefined;

  const mappedSameAsOrig = hasOrig && hasMapped && jsonDeepEqual(copy.mappedPayload, copy.originalRow);
  const reqSameAsMapped = hasReq && hasMapped && jsonDeepEqual(copy.requestBody, copy.mappedPayload);
  const reqSameAsOrig =
    !reqSameAsMapped && hasReq && hasOrig && jsonDeepEqual(copy.requestBody, copy.originalRow);

  if (mappedSameAsOrig) {
    copy.mappedPayload = '(same as originalRow)';
  }
  if (reqSameAsMapped) {
    copy.requestBody = mappedSameAsOrig ? '(same as originalRow)' : '(same as mappedPayload)';
  } else if (reqSameAsOrig) {
    copy.requestBody = '(same as originalRow)';
  }
  return copy;
}

/**
 * Compacts `nodeRuns[].outputPreview` for MCP while:
 * 1. Deduplicating identical `rows` & `items` (e.g. on `excel_input`) and duplicate fields inside `loop` items.
 * 2. Respecting sibling `_<key>Total` counters so array truncation markers NEVER report a misleading
 *    `_originalLength` smaller than the real total.
 */
export function compactOutputPreviewForMcp(outputPreview: unknown, nodeType?: string): unknown {
  if (!isPlainObject(outputPreview)) {
    return compactJsonValue(outputPreview, {
      maxArrayItems: 3,
      maxObjectKeys: 20,
      maxStringChars: 500,
      maxDepth: 4,
      annotateArrays: true,
      respectPreviewTotalKeys: true,
    }).value;
  }

  const deduped: Record<string, unknown> = { ...outputPreview };

  // Deduplicate identical rows/items (e.g. excel_input emits both rows & items)
  if (
    Array.isArray(deduped.rows) &&
    Array.isArray(deduped.items) &&
    jsonDeepEqual(deduped.rows, deduped.items)
  ) {
    deduped.items = '(same as rows)';
    delete deduped._itemsTotal;
  }

  // Deduplicate repeated originalRow/mappedPayload/requestBody inside loop preview items
  if (nodeType === 'loop' && Array.isArray(deduped.items)) {
    deduped.items = deduped.items.map(dedupePreviewRecord);
  }

  return compactJsonValue(deduped, {
    maxArrayItems: 3,
    maxObjectKeys: 20,
    maxStringChars: 500,
    maxDepth: 4,
    annotateArrays: true,
    respectPreviewTotalKeys: true,
  }).value;
}

/**
 * Compact summary view of an ExecutionItemLog for `get_execution_detail(itemView="summary")`:
 * returns concise per-item status, HTTP metadata, timing, errors, `extra`, and condensed steps
 * without verbose `originalRow`/`mappedPayload`/`requestBody`/`responseBody` blobs.
 */
export function compactExecutionItemLogSummaryForMcp(
  item: ExecutionItemLog & { extra?: unknown }
): Record<string, unknown> {
  const condensedSteps = Array.isArray(item.steps)
    ? item.steps.slice(0, MCP_ITEM_MAX_STEPS).map((s) => ({
        nodeId: s.nodeId,
        nodeType: s.nodeType,
        ok: s.ok,
        ...(s.httpStatus !== null && s.httpStatus !== undefined ? { httpStatus: s.httpStatus } : {}),
        ...(s.errorMessage ? { errorMessage: truncateStringWithNote(s.errorMessage, 300) } : {}),
        durationMs: s.durationMs,
        ...(s.replayed ? { replayed: true } : {}),
      }))
    : undefined;

  return {
    id: item.id,
    loopNodeId: item.loopNodeId,
    itemIndex: item.itemIndex,
    status: item.status,
    ...(item.httpMethod !== null && item.httpMethod !== undefined ? { httpMethod: item.httpMethod } : {}),
    ...(item.httpStatus !== null && item.httpStatus !== undefined ? { httpStatus: item.httpStatus } : {}),
    durationMs: item.durationMs,
    ...(item.errorMessage ? { errorMessage: truncateStringWithNote(item.errorMessage, 500) } : {}),
    ...(item.extra !== undefined && item.extra !== null ? { extra: item.extra } : {}),
    ...(condensedSteps && condensedSteps.length > 0 ? { steps: condensedSteps } : {}),
  };
}

export function compactLoopOutputForMcp(output: unknown): unknown {
  if (!isPlainObject(output) || !Array.isArray(output.items)) return output;
  const compactItems = output.items.map((raw) => {
    if (!isPlainObject(raw)) return raw;
    const deduped = dedupePreviewRecord(raw) as Record<string, unknown>;

    // Condense items[].steps[] to summary fields only (full request/response bodies live in itemLogs)
    if (Array.isArray(deduped.steps)) {
      deduped.steps = deduped.steps.slice(0, MCP_ITEM_MAX_STEPS).map((s) => {
        if (!isPlainObject(s)) return s;
        return {
          nodeId: s.nodeId,
          nodeType: s.nodeType,
          ok: s.ok,
          ...(s.httpStatus !== null && s.httpStatus !== undefined ? { httpStatus: s.httpStatus } : {}),
          ...(s.errorMessage
            ? { errorMessage: truncateStringWithNote(String(s.errorMessage), 300) }
            : {}),
          ...(typeof s.durationMs === 'number' ? { durationMs: s.durationMs } : {}),
          ...(s.replayed === true ? { replayed: true } : {}),
        };
      });
    }

    // Strip redundant envelope/header fields already available via itemLogs & parent execution
    delete deduped.executionId;
    delete deduped.loopNodeId;
    delete deduped.maskedHeaders;
    delete deduped.responseHeaders;
    delete deduped.createdAt;
    for (const nullableKey of [
      'httpMethod',
      'requestUrl',
      'requestBody',
      'httpStatus',
      'responseBody',
      'errorMessage',
    ]) {
      if (deduped[nullableKey] === null || deduped[nullableKey] === undefined) {
        delete deduped[nullableKey];
      }
    }

    return deduped;
  });
  return {
    ...output,
    items: compactItems,
  };
}

export function compactExecutionNodeRunForMcp(
  nr: ExecutionNodeRun,
  options: { includeOutput: boolean; maxOutputChars: number; slim?: boolean }
): Record<string, unknown> {
  const startedMs = nr.startedAt ? Date.parse(nr.startedAt) : NaN;
  const finishedMs = nr.finishedAt ? Date.parse(nr.finishedAt) : NaN;
  const durationMs =
    Number.isFinite(startedMs) && Number.isFinite(finishedMs)
      ? Math.max(0, finishedMs - startedMs)
      : null;

  const errorText = nr.error ? truncateStringWithNote(nr.error, MCP_ITEM_FIELD_MAX_CHARS) : null;
  const hasLogs = Array.isArray(nr.logs) && nr.logs.length > 0;

  // Ultra-lightweight summary for run_workflow_dev non-target nodes (no outputPreview bloat)
  if (options.slim && !options.includeOutput) {
    return {
      nodeId: nr.nodeId,
      nodeType: nr.nodeType,
      nodeLabel: nr.nodeLabel,
      status: nr.status,
      itemCount: nr.itemCount,
      durationMs,
      ...(hasLogs ? { logCount: nr.logs!.length } : {}),
      error: errorText,
      outputOmitted: true,
    };
  }

  // When full capped output IS included (nodeId drill-down, includeNodeOutputs, or run_to_node target),
  // omit outputPreview so we never duplicate the same data twice!
  if (options.includeOutput) {
    const preparedOutput =
      nr.nodeType === 'loop' ? compactLoopOutputForMcp(nr.output) : nr.output;
    return {
      id: nr.id,
      nodeId: nr.nodeId,
      nodeType: nr.nodeType,
      nodeLabel: nr.nodeLabel,
      status: nr.status,
      itemCount: nr.itemCount,
      output: capFieldValue(preparedOutput, options.maxOutputChars),
      ...(hasLogs ? { logs: nr.logs } : {}),
      error: errorText,
      startedAt: nr.startedAt,
      finishedAt: nr.finishedAt,
      durationMs,
    };
  }

  return {
    id: nr.id,
    nodeId: nr.nodeId,
    nodeType: nr.nodeType,
    nodeLabel: nr.nodeLabel,
    status: nr.status,
    itemCount: nr.itemCount,
    outputPreview: compactOutputPreviewForMcp(nr.outputPreview, nr.nodeType),
    outputOmitted: true,
    ...(hasLogs ? { logCount: nr.logs!.length } : {}),
    error: errorText,
    startedAt: nr.startedAt,
    finishedAt: nr.finishedAt,
    durationMs,
  };
}

/**
 * Compacts `ExecutionFailureSummary` sample items (deduplicating `requestBody` against
 * `mappedPayload` and capping huge payloads/responses to 1,000 chars) while preserving
 * all group counts, `itemIds`, `itemIndices`, error codes, and small payloads verbatim.
 */
export function compactFailureSummaryForMcp(
  summary: ExecutionFailureSummary
): ExecutionFailureSummary {
  return {
    ...summary,
    groups: summary.groups.map((g) => ({
      ...g,
      sampleItems: g.sampleItems.map((s) => {
        const reqSameAsMapped =
          s.requestBody !== null &&
          s.requestBody !== undefined &&
          s.mappedPayload !== null &&
          s.mappedPayload !== undefined &&
          jsonDeepEqual(s.requestBody, s.mappedPayload);
        return {
          ...s,
          mappedPayload: capFieldValue(s.mappedPayload, 1_000),
          requestBody: reqSameAsMapped
            ? '(same as mappedPayload)'
            : capFieldValue(s.requestBody, 1_000),
          responseBody: capFieldValue(s.responseBody, 1_000),
          errorMessage: s.errorMessage ? truncateStringWithNote(s.errorMessage, 1_000) : s.errorMessage,
        };
      }),
    })),
  };
}

function buildTruncationHint(toolName?: string): string {
  switch (toolName) {
    case 'get_workflow':
      return 'Response truncated to save context. Pass nodeId="<id>" to inspect one node in detail, or keep includeDataRows=false.';
    case 'get_execution_detail':
    case 'run_workflow_dev':
      return 'Response truncated to save context. Use get_failure_summary, or call get_execution_detail with nodeId="<id>" or itemFilter/itemLimit/itemOffset to paginate.';
    case 'inspect_db_schema':
      return 'Response truncated to save context. Pass table="<table_name>" to inspect a specific table.';
    case 'list_custom_nodes':
      return 'Response truncated to save context. Call list_custom_nodes with includeDetails=false and get_custom_node(id) for one node.';
    default:
      return 'Response exceeded MCP size budget and was truncated. Narrow filters, reduce limit, or inspect a single item by ID.';
  }
}

const CAP_PASSES: CompactJsonOptions[] = [
  { maxStringChars: 2000, maxArrayItems: 15, maxObjectKeys: 80, maxDepth: 8, annotateArrays: true },
  { maxStringChars: 800, maxArrayItems: 8, maxObjectKeys: 50, maxDepth: 6, annotateArrays: true },
  { maxStringChars: 300, maxArrayItems: 4, maxObjectKeys: 30, maxDepth: 5, annotateArrays: true },
  { maxStringChars: 120, maxArrayItems: 2, maxObjectKeys: 20, maxDepth: 4, annotateArrays: true },
];

/**
 * Serializes any MCP tool output into compact JSON (no indentation) and enforces a hard
 * maximum character budget (`maxChars`, default 36,000) so oversized results never flood
 * an AI client's context window. Always returns valid JSON.
 */
export function capMcpPayload(
  output: unknown,
  options: { maxChars?: number; toolName?: string } = {}
): { text: string; truncated: boolean; originalChars: number; capStage: McpCapStage } {
  const maxChars = Math.max(1_000, Math.floor(options.maxChars ?? MCP_DEFAULT_MAX_RESPONSE_CHARS));
  const raw = JSON.stringify(output) ?? 'null';
  if (raw.length <= maxChars) {
    return { text: raw, truncated: false, originalChars: raw.length, capStage: 'none' };
  }

  const hint = buildTruncationHint(options.toolName);
  const passStages: McpCapStage[] = ['pass_1', 'pass_2', 'pass_3', 'pass_4'];

  for (let i = 0; i < CAP_PASSES.length; i += 1) {
    const pass = CAP_PASSES[i];
    const { value: shrunk } = compactJsonValue(output, pass);
    const candidate = isPlainObject(shrunk)
      ? {
          ...shrunk,
          _truncated: true,
          _originalChars: raw.length,
          _maxChars: maxChars,
          _truncationHint: hint,
        }
      : {
          _truncated: true,
          _originalChars: raw.length,
          _maxChars: maxChars,
          _truncationHint: hint,
          data: shrunk,
        };
    const serialized = JSON.stringify(candidate);
    if (serialized && serialized.length <= maxChars) {
      return {
        text: serialized,
        truncated: true,
        originalChars: raw.length,
        capStage: passStages[i] ?? 'pass_4',
      };
    }
  }

  // Hard fallback guaranteed <= maxChars and always valid JSON
  const topLevelKeys = isPlainObject(output) ? Object.keys(output).slice(0, 40) : undefined;
  const baseObj = {
    _truncated: true,
    _originalChars: raw.length,
    _maxChars: maxChars,
    ...(topLevelKeys ? { _topLevelKeys: topLevelKeys } : {}),
    _truncationHint: hint,
    preview: '',
  };
  const baseLen = JSON.stringify(baseObj).length;
  let previewSliceLen = Math.max(100, Math.floor((maxChars - baseLen - 16) / 2));

  // Iteratively fit preview slice strictly within maxChars (accounting for JSON string escaping)
  let finalText = '';
  for (let attempt = 0; attempt < 6; attempt++) {
    const preview = `${raw.slice(0, Math.max(0, previewSliceLen))}…`;
    finalText = JSON.stringify({ ...baseObj, preview });
    if (finalText.length <= maxChars) break;
    const ratio = (maxChars - baseLen - 16) / Math.max(1, finalText.length - baseLen);
    previewSliceLen = Math.max(0, Math.floor(previewSliceLen * Math.min(0.8, ratio)));
  }

  if (finalText.length > maxChars) {
    finalText = JSON.stringify({
      _truncated: true,
      _originalChars: raw.length,
      _maxChars: maxChars,
      _truncationHint: hint,
    });
  }

  return { text: finalText, truncated: true, originalChars: raw.length, capStage: 'hard_fallback' };
}
