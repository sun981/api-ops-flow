import type {
  ExecutionDetail,
  ExecutionFailureGroup,
  ExecutionFailureSampleItem,
  ExecutionFailureSummary,
  ExecutionItemLog,
  ExecutionStepLog,
} from './types.js';

const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === 'object' && !Array.isArray(val);
}

function deepCloneJson<T>(val: T): T {
  if (val === null || val === undefined || typeof val !== 'object') return val;
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(val);
    } catch {
      // fall through
    }
  }
  return JSON.parse(JSON.stringify(val)) as T;
}

/**
 * Safely apply top-level or dot-path field updates onto a cloned payload object.
 * Blocks prototype-polluting path segments (`__proto__`, `constructor`, `prototype`).
 */
export function applyPatchSetFields(
  basePayload: unknown,
  setFields: Record<string, unknown>
): Record<string, unknown> {
  const result: Record<string, unknown> = isPlainObject(basePayload)
    ? deepCloneJson(basePayload)
    : {};

  for (const [rawPath, value] of Object.entries(setFields)) {
    const trimmed = rawPath.trim();
    if (!trimmed) continue;
    const segments = trimmed.split('.').map((s) => s.trim());
    if (segments.some((s) => !s || FORBIDDEN_PATH_SEGMENTS.has(s))) {
      throw new Error(`Invalid or unsafe field path "${rawPath}"`);
    }

    let cursor: Record<string, unknown> = result;
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i];
      const existing = Object.prototype.hasOwnProperty.call(cursor, seg) ? cursor[seg] : undefined;
      if (!isPlainObject(existing)) {
        cursor[seg] = {};
      }
      cursor = cursor[seg] as Record<string, unknown>;
    }
    cursor[segments[segments.length - 1]] = deepCloneJson(value);
  }

  return result;
}

/**
 * Compute concise dot-paths of every field that changed between two JSON values.
 */
export function computeChangedPayloadPaths(
  before: unknown,
  after: unknown,
  prefix = '',
  maxPaths = 50
): string[] {
  const changed: string[] = [];

  const visit = (a: unknown, b: unknown, path: string): void => {
    if (changed.length >= maxPaths) return;
    if (Object.is(a, b)) return;

    if (isPlainObject(a) && isPlainObject(b)) {
      const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
      for (const k of keys) {
        if (changed.length >= maxPaths) return;
        const nextPath = path ? `${path}.${k}` : k;
        const hasA = Object.prototype.hasOwnProperty.call(a, k);
        const hasB = Object.prototype.hasOwnProperty.call(b, k);
        if (!hasA || !hasB) {
          changed.push(nextPath);
        } else {
          visit(a[k], b[k], nextPath);
        }
      }
      return;
    }

    if (Array.isArray(a) && Array.isArray(b)) {
      if (JSON.stringify(a) !== JSON.stringify(b)) {
        changed.push(path || '(root)');
      }
      return;
    }

    changed.push(path || '(root)');
  };

  visit(before, after, prefix);
  return changed;
}

function extractErrorMeta(
  item: ExecutionItemLog,
  failingStep: ExecutionStepLog | null
): {
  errorCode: string | null;
  field: string | null;
  rawMessage: string;
} {
  const resp = failingStep ? failingStep.responseBody : item.responseBody;
  const fallbackMsg =
    failingStep?.errorMessage ??
    item.errorMessage ??
    (failingStep?.httpStatus ?? item.httpStatus
      ? `HTTP ${failingStep?.httpStatus ?? item.httpStatus}`
      : 'Unknown error');

  let errorCode: string | null = null;
  let field: string | null = null;
  let rawMessage = fallbackMsg;

  if (isPlainObject(resp)) {
    const codeCandidate = resp.code ?? resp.errorCode ?? resp.error_code;
    if (typeof codeCandidate === 'string' && codeCandidate.trim()) {
      errorCode = codeCandidate.trim();
    }

    const fieldCandidate = resp.field ?? resp.param ?? resp.path;
    if (typeof fieldCandidate === 'string' && fieldCandidate.trim()) {
      field = fieldCandidate.trim();
    }

    const msgCandidate = resp.message ?? resp.error ?? resp.detail ?? resp.title;
    if (typeof msgCandidate === 'string' && msgCandidate.trim()) {
      rawMessage = msgCandidate.trim();
    }

    const detailsArr = Array.isArray(resp.errors)
      ? resp.errors
      : Array.isArray(resp.details)
        ? resp.details
        : null;
    if (detailsArr && detailsArr.length > 0) {
      const first = detailsArr[0];
      if (isPlainObject(first)) {
        if (!field) {
          const f = first.field ?? first.path ?? first.param;
          if (typeof f === 'string' && f.trim()) field = f.trim();
        }
        if (!errorCode && typeof first.code === 'string' && first.code.trim()) {
          errorCode = first.code.trim();
        }
        const m = first.message ?? first.error ?? first.detail;
        if (typeof m === 'string' && m.trim()) {
          rawMessage = m.trim();
        }
      } else if (typeof first === 'string' && first.trim()) {
        rawMessage = first.trim();
      }
    }
  } else if (typeof resp === 'string' && resp.trim()) {
    rawMessage = resp.trim().slice(0, 240);
  }

  return { errorCode, field, rawMessage };
}

/**
 * Normalize row-specific values (emails, UUIDs, prefixed IDs, quoted literals, long numbers)
 * so rows failing for the same underlying reason group together cleanly.
 */
export function normalizeFailureMessage(message: string): string {
  return message
    .trim()
    .replace(/\s+/g, ' ')
    // Quoted data literals like "bad-email-1" or '12345'
    .replace(/"[^"\n]{0,120}"/g, '"<value>"')
    .replace(/'[^'\n]{0,120}'/g, "'<value>'")
    // UUIDs
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>')
    // Emails
    .replace(/\b[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+\b/g, '<email>')
    // Prefixed resource IDs like usr_abc123_def4, ord_12345, tx_99a8b
    .replace(/\b[a-z]{2,8}_[a-z0-9_-]{3,}\b/gi, '<id>')
    // Version numbers like v1, v2
    .replace(/\bv\d+\b/gi, 'v<n>')
    // Standalone numbers with 3+ digits (or row/entity IDs)
    .replace(/\b\d{3,}\b/g, '<num>')
    .slice(0, 220);
}

export interface FailureSummaryOptions {
  sampleSize?: number;
  maxItemIdsPerGroup?: number;
}

/**
 * Group failed items of an execution by root cause (failing node, HTTP status, error code/field,
 * normalized message) into a compact, token-efficient summary.
 *
 * When an execution has multiple attempts for the same `(loopNodeId, itemIndex)` (e.g. after an
 * in-place pause & resume retry), only the LATEST attempt determines whether that row is still
 * actively failed.
 */
export function buildExecutionFailureSummary(
  detail: ExecutionDetail,
  options: FailureSummaryOptions = {}
): ExecutionFailureSummary {
  const sampleSize = Math.max(1, Math.min(20, options.sampleSize ?? 3));
  const maxItemIdsPerGroup = Math.max(1, Math.min(1000, options.maxItemIdsPerGroup ?? 200));

  // Deduplicate by (loopNodeId, itemIndex) keeping the latest chronological attempt
  const latestBySlot = new Map<string, ExecutionItemLog>();
  for (const item of detail.itemLogs) {
    const slotKey = `${item.loopNodeId}::${item.itemIndex}`;
    const existing = latestBySlot.get(slotKey);
    if (!existing) {
      latestBySlot.set(slotKey, item);
    } else {
      const aTime = existing.createdAt || '';
      const bTime = item.createdAt || '';
      if (bTime >= aTime) {
        latestBySlot.set(slotKey, item);
      }
    }
  }

  const latestItems = Array.from(latestBySlot.values()).sort((a, b) => a.itemIndex - b.itemIndex);
  const activeFailed = latestItems.filter((it) => it.status === 'failed');
  const stoppedCount = latestItems.filter((it) => it.status === 'stopped').length;

  const groupMap = new Map<string, ExecutionFailureGroup>();

  for (const item of activeFailed) {
    const steps = item.steps ?? [];
    const failedStepIdx = steps.findIndex((s) => !s.ok);
    const failingStep = failedStepIdx >= 0 ? steps[failedStepIdx] : null;
    const succeededStepsCount =
      failedStepIdx >= 0 ? failedStepIdx : steps.filter((s) => s.ok).length;

    const failedNodeId = failingStep?.nodeId ?? item.loopNodeId;
    const failedNodeLabel = failingStep?.nodeLabel ?? item.loopNodeId;
    const failedNodeType = failingStep?.nodeType ?? null;
    const httpMethod = failingStep?.httpMethod ?? item.httpMethod ?? null;
    const httpStatus = failingStep?.httpStatus ?? item.httpStatus ?? null;

    const { errorCode, field, rawMessage } = extractErrorMeta(item, failingStep);
    const normalizedMsg = normalizeFailureMessage(rawMessage);

    // Group signature: if structured errorCode is present, group by node + status + errorCode + field;
    // otherwise group by node + status + field + normalizedMsg.
    const groupKey = [
      failedNodeId,
      httpStatus ?? 'ERR',
      errorCode ? `code:${errorCode}` : `msg:${normalizedMsg.toLowerCase()}`,
      field ? `field:${field}` : '',
    ]
      .filter(Boolean)
      .join('|');

    let group = groupMap.get(groupKey);
    if (!group) {
      const statusLabel = httpStatus !== null ? `${httpStatus}` : 'ERR';
      const codePart = errorCode ? ` ${errorCode}` : '';
      const fieldPart = field ? ` [${field}]` : '';
      const desc = normalizedMsg || rawMessage;
      group = {
        groupKey,
        failedNodeId,
        failedNodeLabel,
        failedNodeType,
        httpMethod,
        httpStatus,
        errorCode,
        field,
        summary: `${statusLabel}${codePart}${fieldPart} (1 row) — ${desc}`,
        sampleMessage: rawMessage,
        count: 0,
        itemIds: [],
        itemIndices: [],
        sampleItems: [],
      };
      groupMap.set(groupKey, group);
    }

    group.count += 1;
    if (group.itemIds.length < maxItemIdsPerGroup) {
      group.itemIds.push(item.id);
      group.itemIndices.push(item.itemIndex);
    }
    if (group.sampleItems.length < sampleSize) {
      const sample: ExecutionFailureSampleItem = {
        itemId: item.id,
        itemIndex: item.itemIndex,
        loopNodeId: item.loopNodeId,
        mappedPayload: item.mappedPayload,
        requestUrl: failingStep?.requestUrl ?? item.requestUrl ?? null,
        requestBody: failingStep?.requestBody ?? item.requestBody ?? null,
        responseBody: failingStep?.responseBody ?? item.responseBody ?? null,
        errorMessage: failingStep?.errorMessage ?? item.errorMessage ?? null,
        failedStepIndex: failedStepIdx >= 0 ? failedStepIdx : null,
        succeededStepsCount,
        patchCount: item.patches?.length ?? 0,
      };
      group.sampleItems.push(sample);
    }
  }

  const groups = Array.from(groupMap.values())
    .sort((a, b) => b.count - a.count)
    .map((g) => {
      const statusLabel = g.httpStatus !== null ? `${g.httpStatus}` : 'ERR';
      const codePart = g.errorCode ? ` ${g.errorCode}` : '';
      const fieldPart = g.field ? ` [${g.field}]` : '';
      const rowWord = g.count === 1 ? 'row' : 'rows';
      const desc = normalizeFailureMessage(g.sampleMessage) || g.sampleMessage;
      return {
        ...g,
        summary: `${statusLabel}${codePart}${fieldPart} (${g.count} ${rowWord}) — ${desc}`,
      };
    });

  return {
    executionId: detail.id,
    workflowId: detail.workflowId,
    workflowName: detail.workflowName,
    env: detail.env,
    mode: detail.mode,
    status: detail.status,
    totalItems: detail.totalItems,
    successCount: detail.successCount,
    failedCount: detail.failedCount,
    stoppedCount,
    skippedCount: detail.skippedCount,
    totalFailedItems: activeFailed.length,
    groupCount: groups.length,
    groups,
    pausedReason: detail.status === 'paused' ? detail.error : null,
  };
}
