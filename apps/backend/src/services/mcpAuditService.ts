import { nanoid } from 'nanoid';
import type {
  McpAuditLogDetail,
  McpAuditLogSummary,
  McpAuditStats,
  McpAuditStatus,
  McpAuditToolStats,
  McpCapStage,
} from '@api-ops/shared';
import type { DbContext } from '../db/index.js';
import { capMcpPayload, truncateStringWithNote } from '../routes/mcpContextHelpers.js';

export const MCP_AUDIT_MAX_ROWS = 5_000;
export const MCP_AUDIT_MAX_REQUEST_ARGS_CHARS = 16_000;
export const MCP_AUDIT_MAX_RESPONSE_BODY_CHARS = 36_500;
const MCP_AUDIT_PRUNE_CHECK_EVERY = 25;

let insertCounter = 0;

const SENSITIVE_KEY_RE =
  /^(authorization|x-mcp-token|x-api-key|api[_-]?key|secret|client[_-]?secret|password|passwd|pwd|token|access[_-]?token|refresh[_-]?token|private[_-]?key|cookie|set-cookie|headers_encrypted|db_config_encrypted|webhook_token_encrypted|bearer)$/i;
const BASE64_KEY_RE = /base64/i;
const DATA_URI_BASE64_RE = /^data:[^;,\s]+;base64,/i;
const BEARER_VALUE_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}\b/gi;
const THAI_CHAR_RE = /[\u0E00-\u0E7F]/g;

/**
 * Estimates LLM token count for mixed JSON/English + Thai text.
 * English/JSON averages ~4 chars/token; Thai Unicode typically tokenizes at ~1.8 chars/token.
 */
export function estimateMcpTokens(text: string): number {
  if (!text) return 0;
  const thaiMatches = text.match(THAI_CHAR_RE);
  const thaiChars = thaiMatches ? thaiMatches.length : 0;
  const otherChars = Math.max(0, text.length - thaiChars);
  return Math.ceil(thaiChars / 1.8 + otherChars / 4);
}

/**
 * Recursively redacts secrets, Bearer tokens, and large base64 payloads from MCP request args
 * and caps the serialized JSON so audit storage stays safe and bounded.
 */
export function sanitizeMcpArgsForAudit(args: unknown): {
  sanitizedJson: string | null;
  originalChars: number;
} {
  if (args === undefined || args === null) {
    return { sanitizedJson: null, originalChars: 0 };
  }

  let originalChars = 0;
  try {
    originalChars = (JSON.stringify(args) ?? '').length;
  } catch {
    originalChars = String(args).length;
  }

  const seen = new WeakSet<object>();

  const walk = (value: unknown, depth: number, keyName?: string): unknown => {
    if (value === null || value === undefined) return value;

    if (keyName && SENSITIVE_KEY_RE.test(keyName)) {
      return '[REDACTED]';
    }

    if (typeof value === 'string') {
      if (keyName && BASE64_KEY_RE.test(keyName) && value.length > 64) {
        return `[BASE64_OMITTED: ${value.length} chars]`;
      }
      if (DATA_URI_BASE64_RE.test(value) && value.length > 128) {
        return `[DATA_URI_BASE64_OMITTED: ${value.length} chars]`;
      }
      const redacted = value.replace(BEARER_VALUE_RE, 'Bearer [REDACTED]');
      if (redacted.length > 4_000) {
        return truncateStringWithNote(redacted, 4_000);
      }
      return redacted;
    }

    if (typeof value !== 'object') return value;

    if (seen.has(value as object)) return '[CIRCULAR]';
    if (depth >= 8) return '[MAX_DEPTH]';

    seen.add(value as object);
    try {
      if (Array.isArray(value)) {
        const limit = 50;
        const out = value.slice(0, limit).map((item) => walk(item, depth + 1));
        if (value.length > limit) {
          out.push({ _omittedItems: value.length - limit });
        }
        return out;
      }

      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        out[k] = walk(v, depth + 1, k);
      }
      return out;
    } finally {
      seen.delete(value as object);
    }
  };

  const sanitized = walk(args, 0);
  const capped = capMcpPayload(sanitized, {
    maxChars: MCP_AUDIT_MAX_REQUEST_ARGS_CHARS,
    toolName: 'audit_args',
  });
  return {
    sanitizedJson: capped.text,
    originalChars,
  };
}

/**
 * Detects whether per-tool compactors truncated any nested field/array/string BEFORE
 * the outer `capMcpPayload` hard budget ran.
 */
export function detectInnerTruncation(output: unknown): boolean {
  if (output === null || output === undefined) return false;

  const seen = new WeakSet<object>();
  let visited = 0;
  const MAX_VISITS = 2_500;

  const walk = (value: unknown, depth: number): boolean => {
    if (visited >= MAX_VISITS || depth > 10 || value === null || value === undefined) {
      return false;
    }
    visited += 1;

    if (typeof value === 'string') {
      return value.includes('… [truncated:');
    }
    if (typeof value !== 'object') return false;
    if (seen.has(value as object)) return false;
    seen.add(value as object);

    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        if (walk(value[i], depth + 1)) return true;
      }
      return false;
    }

    const obj = value as Record<string, unknown>;
    if (
      obj._truncated === true ||
      obj.truncated === true ||
      obj.outputTruncated === true ||
      obj.sampleResponseTruncated === true ||
      obj.schemaTruncated === true ||
      (typeof obj._truncatedKeys === 'number' && obj._truncatedKeys > 0) ||
      (typeof obj._omitted === 'number' && obj._omitted > 0) ||
      (typeof obj.omittedRows === 'number' && obj.omittedRows > 0) ||
      (typeof obj.omittedItems === 'number' && obj.omittedItems > 0)
    ) {
      return true;
    }

    for (const v of Object.values(obj)) {
      if (walk(v, depth + 1)) return true;
    }
    return false;
  };

  return walk(output, 0);
}

/**
 * Extracts optional workflowId and executionId from MCP request args or tool output
 * for cross-referencing with workflows and executions tables.
 */
export function extractMcpTraceIds(
  args: Record<string, unknown> | undefined,
  output: unknown
): { workflowId: string | null; executionId: string | null } {
  const asNonEmptyString = (v: unknown): string | null =>
    typeof v === 'string' && v.trim().length > 0 ? v.trim() : null;

  let workflowId = asNonEmptyString(args?.workflowId);
  let executionId = asNonEmptyString(args?.executionId);

  if (output && typeof output === 'object' && !Array.isArray(output)) {
    const out = output as Record<string, unknown>;
    const wfObj =
      out.workflow && typeof out.workflow === 'object'
        ? (out.workflow as Record<string, unknown>)
        : null;
    const execObj =
      out.execution && typeof out.execution === 'object'
        ? (out.execution as Record<string, unknown>)
        : null;
    const itemObj =
      out.item && typeof out.item === 'object'
        ? (out.item as Record<string, unknown>)
        : null;

    if (!workflowId) {
      workflowId =
        asNonEmptyString(out.workflowId) ??
        asNonEmptyString(wfObj?.id) ??
        asNonEmptyString(itemObj?.workflowId) ??
        (typeof out.id === 'string' && out.id.startsWith('wf_') ? out.id : null) ??
        (typeof itemObj?.id === 'string' && itemObj.id.startsWith('wf_') ? itemObj.id : null);
    }
    if (!executionId) {
      executionId =
        asNonEmptyString(out.executionId) ??
        asNonEmptyString(execObj?.id) ??
        asNonEmptyString(itemObj?.executionId) ??
        (typeof out.id === 'string' && out.id.startsWith('exec_') ? out.id : null) ??
        (typeof itemObj?.id === 'string' && itemObj.id.startsWith('exec_') ? itemObj.id : null);
    }
  }

  return { workflowId, executionId };
}

export interface RecordMcpAuditInput {
  rpcId?: string | number | null;
  rpcMethod: string;
  toolName?: string | null;
  clientInfo?: string;
  status: McpAuditStatus;
  httpStatus?: number;
  durationMs: number;
  requestChars?: number;
  rawResponseChars?: number;
  responseChars?: number;
  estResponseTokens?: number;
  wasTruncated?: boolean;
  innerTruncated?: boolean;
  capStage?: McpCapStage;
  workflowId?: string | null;
  executionId?: string | null;
  requestArgsJson?: string | null;
  responseBody?: string | null;
  errorMessage?: string | null;
  createdAt?: string;
}

export function pruneMcpAuditLogs(ctx: DbContext, maxRows = MCP_AUDIT_MAX_ROWS): number {
  const safeMax = Math.max(1, Math.floor(maxRows));
  const res = ctx.sqlite
    .prepare(
      `DELETE FROM mcp_audit_logs
       WHERE rowid NOT IN (
         SELECT rowid FROM mcp_audit_logs
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?
       )`
    )
    .run(safeMax);
  return Number(res.changes ?? 0);
}

/**
 * Persists a single MCP audit record into SQLite and periodically enforces the 5,000-row
 * rolling retention window. Wrapped in try/catch so audit storage can never break live MCP traffic.
 */
export function recordMcpAuditLog(
  ctx: DbContext,
  input: RecordMcpAuditInput,
  options?: { maxRows?: number; forcePrune?: boolean }
): string | null {
  try {
    const id = `mcpa_${nanoid(12)}`;
    const createdAt = input.createdAt ?? new Date().toISOString();
    const responseBodyRaw = input.responseBody ?? null;
    const boundedResponseBody =
      responseBodyRaw !== null && responseBodyRaw.length > MCP_AUDIT_MAX_RESPONSE_BODY_CHARS
        ? truncateStringWithNote(responseBodyRaw, MCP_AUDIT_MAX_RESPONSE_BODY_CHARS)
        : responseBodyRaw;

    const responseChars = input.responseChars ?? (responseBodyRaw ? responseBodyRaw.length : 0);
    const rawResponseChars = input.rawResponseChars ?? responseChars;
    const estTokens =
      input.estResponseTokens ??
      (responseBodyRaw
        ? estimateMcpTokens(responseBodyRaw)
        : Math.ceil(responseChars / 4));

    const safeError = input.errorMessage
      ? truncateStringWithNote(
          input.errorMessage.replace(BEARER_VALUE_RE, 'Bearer [REDACTED]'),
          2_000
        )
      : null;

    ctx.sqlite
      .prepare(
        `INSERT INTO mcp_audit_logs (
          id, rpc_id, rpc_method, tool_name, client_info, status, http_status,
          duration_ms, request_chars, raw_response_chars, response_chars,
          est_response_tokens, was_truncated, inner_truncated, cap_stage,
          workflow_id, execution_id, request_args_json, response_body,
          error_message, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.rpcId !== undefined && input.rpcId !== null ? String(input.rpcId) : null,
        input.rpcMethod,
        input.toolName ?? null,
        (input.clientInfo ?? '').slice(0, 200),
        input.status,
        input.httpStatus ?? 200,
        Math.max(0, Math.round(input.durationMs)),
        Math.max(0, Math.round(input.requestChars ?? 0)),
        Math.max(0, Math.round(rawResponseChars)),
        Math.max(0, Math.round(responseChars)),
        Math.max(0, Math.round(estTokens)),
        input.wasTruncated ? 1 : 0,
        input.innerTruncated ? 1 : 0,
        input.capStage ?? 'none',
        input.workflowId ?? null,
        input.executionId ?? null,
        input.requestArgsJson ?? null,
        boundedResponseBody,
        safeError,
        createdAt
      );

    insertCounter += 1;
    if (
      options?.forcePrune ||
      options?.maxRows !== undefined ||
      insertCounter % MCP_AUDIT_PRUNE_CHECK_EVERY === 0
    ) {
      pruneMcpAuditLogs(ctx, options?.maxRows ?? MCP_AUDIT_MAX_ROWS);
    }

    return id;
  } catch {
    return null;
  }
}

interface RawAuditRow {
  id: string;
  rpc_id: string | null;
  rpc_method: string;
  tool_name: string | null;
  client_info: string;
  status: string;
  http_status: number;
  duration_ms: number;
  request_chars: number;
  raw_response_chars: number;
  response_chars: number;
  est_response_tokens: number;
  was_truncated: number;
  inner_truncated: number;
  cap_stage: string;
  workflow_id: string | null;
  execution_id: string | null;
  request_args_json?: string | null;
  response_body?: string | null;
  error_message: string | null;
  created_at: string;
}

function rowToSummary(r: RawAuditRow): McpAuditLogSummary {
  return {
    id: r.id,
    rpcId: r.rpc_id ?? null,
    rpcMethod: r.rpc_method,
    toolName: r.tool_name ?? null,
    clientInfo: r.client_info ?? '',
    status: r.status as McpAuditStatus,
    httpStatus: Number(r.http_status ?? 200),
    durationMs: Number(r.duration_ms ?? 0),
    requestChars: Number(r.request_chars ?? 0),
    rawResponseChars: Number(r.raw_response_chars ?? 0),
    responseChars: Number(r.response_chars ?? 0),
    estResponseTokens: Number(r.est_response_tokens ?? 0),
    wasTruncated: Boolean(r.was_truncated),
    innerTruncated: Boolean(r.inner_truncated),
    capStage: (r.cap_stage || 'none') as McpCapStage,
    workflowId: r.workflow_id ?? null,
    executionId: r.execution_id ?? null,
    errorMessage: r.error_message ?? null,
    createdAt: r.created_at,
  };
}

function rowToDetail(r: RawAuditRow): McpAuditLogDetail {
  return {
    ...rowToSummary(r),
    requestArgsJson: r.request_args_json ?? null,
    responseBody: r.response_body ?? null,
  };
}

export interface McpAuditListFilter {
  toolName?: string;
  rpcMethod?: string;
  status?: McpAuditStatus;
  truncatedOnly?: boolean;
  wasTruncated?: boolean;
  innerTruncated?: boolean;
  minChars?: number;
  workflowId?: string;
  executionId?: string;
  search?: string;
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
}

function buildWhereClause(filter: McpAuditListFilter): { whereSql: string; params: Array<string | number> } {
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (filter.toolName) {
    clauses.push('tool_name = ?');
    params.push(filter.toolName);
  }
  if (filter.rpcMethod) {
    clauses.push('rpc_method = ?');
    params.push(filter.rpcMethod);
  }
  if (filter.status) {
    clauses.push('status = ?');
    params.push(filter.status);
  }
  if (filter.truncatedOnly) {
    clauses.push('(was_truncated = 1 OR inner_truncated = 1)');
  }
  if (filter.wasTruncated !== undefined) {
    clauses.push('was_truncated = ?');
    params.push(filter.wasTruncated ? 1 : 0);
  }
  if (filter.innerTruncated !== undefined) {
    clauses.push('inner_truncated = ?');
    params.push(filter.innerTruncated ? 1 : 0);
  }
  if (filter.minChars !== undefined && Number.isFinite(filter.minChars) && filter.minChars > 0) {
    clauses.push('response_chars >= ?');
    params.push(Math.floor(filter.minChars));
  }
  if (filter.workflowId) {
    clauses.push('workflow_id = ?');
    params.push(filter.workflowId);
  }
  if (filter.executionId) {
    clauses.push('execution_id = ?');
    params.push(filter.executionId);
  }
  if (filter.from) {
    clauses.push('created_at >= ?');
    params.push(filter.from);
  }
  if (filter.to) {
    clauses.push('created_at <= ?');
    params.push(filter.to);
  }
  if (filter.search && filter.search.trim().length > 0) {
    const q = `%${filter.search.trim()}%`;
    clauses.push(
      '(tool_name LIKE ? OR rpc_method LIKE ? OR error_message LIKE ? OR workflow_id LIKE ? OR execution_id LIKE ? OR request_args_json LIKE ? OR response_body LIKE ?)'
    );
    params.push(q, q, q, q, q, q, q);
  }

  return {
    whereSql: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
  };
}

export function listMcpAuditLogs(
  ctx: DbContext,
  filter: McpAuditListFilter = {}
): { items: McpAuditLogSummary[]; total: number; limit: number; offset: number } {
  const limit = Math.max(1, Math.min(200, Math.floor(filter.limit ?? 50)));
  const offset = Math.max(0, Math.floor(filter.offset ?? 0));
  const { whereSql, params } = buildWhereClause(filter);

  const countRow = ctx.sqlite
    .prepare(`SELECT COUNT(*) AS cnt FROM mcp_audit_logs ${whereSql}`)
    .get(...params) as { cnt: number } | undefined;
  const total = Number(countRow?.cnt ?? 0);

  const rows = ctx.sqlite
    .prepare(
      `SELECT id, rpc_id, rpc_method, tool_name, client_info, status, http_status,
              duration_ms, request_chars, raw_response_chars, response_chars,
              est_response_tokens, was_truncated, inner_truncated, cap_stage,
              workflow_id, execution_id, error_message, created_at
       FROM mcp_audit_logs
       ${whereSql}
       ORDER BY created_at DESC, rowid DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset) as unknown as RawAuditRow[];

  return {
    items: rows.map(rowToSummary),
    total,
    limit,
    offset,
  };
}

export function getMcpAuditLogDetail(ctx: DbContext, id: string): McpAuditLogDetail | null {
  const row = ctx.sqlite
    .prepare(
      `SELECT id, rpc_id, rpc_method, tool_name, client_info, status, http_status,
              duration_ms, request_chars, raw_response_chars, response_chars,
              est_response_tokens, was_truncated, inner_truncated, cap_stage,
              workflow_id, execution_id, request_args_json, response_body,
              error_message, created_at
       FROM mcp_audit_logs
       WHERE id = ?`
    )
    .get(id) as unknown as RawAuditRow | undefined;

  return row ? rowToDetail(row) : null;
}

function computePercentile(sortedAscending: number[], percentile: number): number {
  if (sortedAscending.length === 0) return 0;
  const idx = Math.min(
    sortedAscending.length - 1,
    Math.max(0, Math.ceil((percentile / 100) * sortedAscending.length) - 1)
  );
  return sortedAscending[idx] ?? 0;
}

export function getMcpAuditStats(
  ctx: DbContext,
  catalog: ReadonlyArray<{ name: string; description: string; inputSchema: unknown }>,
  filter: Pick<McpAuditListFilter, 'from' | 'to' | 'toolName'> = {}
): McpAuditStats {
  const { whereSql, params } = buildWhereClause(filter);

  const rows = ctx.sqlite
    .prepare(
      `SELECT id, rpc_id, rpc_method, tool_name, client_info, status, http_status,
              duration_ms, request_chars, raw_response_chars, response_chars,
              est_response_tokens, was_truncated, inner_truncated, cap_stage,
              workflow_id, execution_id, error_message, created_at
       FROM mcp_audit_logs
       ${whereSql}
       ORDER BY created_at DESC, rowid DESC`
    )
    .all(...params) as unknown as RawAuditRow[];

  let toolCallCount = 0;
  let errorCount = 0;
  let truncatedCount = 0;
  let innerTruncatedCount = 0;
  let totalResponseChars = 0;
  let totalEstTokens = 0;
  let totalDurationMs = 0;
  let maxResponseChars = 0;
  let maxRawResponseChars = 0;

  const methodMap = new Map<
    string,
    { callCount: number; totalResponseChars: number; totalEstTokens: number }
  >();

  const toolMap = new Map<
    string,
    {
      callCount: number;
      errorCount: number;
      truncatedCount: number;
      innerTruncatedCount: number;
      totalRequestChars: number;
      totalRawResponseChars: number;
      totalResponseChars: number;
      maxRawResponseChars: number;
      maxResponseChars: number;
      responseSizes: number[];
      totalEstTokens: number;
      totalDurationMs: number;
      maxDurationMs: number;
    }
  >();

  const recentTruncations: McpAuditLogSummary[] = [];

  for (const r of rows) {
    const respChars = Number(r.response_chars ?? 0);
    const rawChars = Number(r.raw_response_chars ?? 0);
    const reqChars = Number(r.request_chars ?? 0);
    const tokens = Number(r.est_response_tokens ?? 0);
    const dur = Number(r.duration_ms ?? 0);
    const isErr = r.status !== 'ok';
    const isTrunc = Boolean(r.was_truncated);
    const isInner = Boolean(r.inner_truncated);

    if (r.rpc_method === 'tools/call') toolCallCount += 1;
    if (isErr) errorCount += 1;
    if (isTrunc) truncatedCount += 1;
    if (isInner) innerTruncatedCount += 1;

    totalResponseChars += respChars;
    totalEstTokens += tokens;
    totalDurationMs += dur;
    if (respChars > maxResponseChars) maxResponseChars = respChars;
    if (rawChars > maxRawResponseChars) maxRawResponseChars = rawChars;

    if ((isTrunc || isInner) && recentTruncations.length < 10) {
      recentTruncations.push(rowToSummary(r));
    }

    const mAgg = methodMap.get(r.rpc_method) ?? {
      callCount: 0,
      totalResponseChars: 0,
      totalEstTokens: 0,
    };
    mAgg.callCount += 1;
    mAgg.totalResponseChars += respChars;
    mAgg.totalEstTokens += tokens;
    methodMap.set(r.rpc_method, mAgg);

    if (r.tool_name) {
      const tAgg = toolMap.get(r.tool_name) ?? {
        callCount: 0,
        errorCount: 0,
        truncatedCount: 0,
        innerTruncatedCount: 0,
        totalRequestChars: 0,
        totalRawResponseChars: 0,
        totalResponseChars: 0,
        maxRawResponseChars: 0,
        maxResponseChars: 0,
        responseSizes: [],
        totalEstTokens: 0,
        totalDurationMs: 0,
        maxDurationMs: 0,
      };
      tAgg.callCount += 1;
      if (isErr) tAgg.errorCount += 1;
      if (isTrunc) tAgg.truncatedCount += 1;
      if (isInner) tAgg.innerTruncatedCount += 1;
      tAgg.totalRequestChars += reqChars;
      tAgg.totalRawResponseChars += rawChars;
      tAgg.totalResponseChars += respChars;
      if (rawChars > tAgg.maxRawResponseChars) tAgg.maxRawResponseChars = rawChars;
      if (respChars > tAgg.maxResponseChars) tAgg.maxResponseChars = respChars;
      tAgg.responseSizes.push(respChars);
      tAgg.totalEstTokens += tokens;
      tAgg.totalDurationMs += dur;
      if (dur > tAgg.maxDurationMs) tAgg.maxDurationMs = dur;
      toolMap.set(r.tool_name, tAgg);
    }
  }

  const totalCalls = rows.length;

  // Upfront tools/list catalog context overhead
  const catalogJson = JSON.stringify({ tools: catalog });
  const perToolCatalog = catalog
    .map((t) => {
      const s = JSON.stringify(t);
      return {
        name: t.name,
        schemaChars: s.length,
        estTokens: estimateMcpTokens(s),
      };
    })
    .sort((a, b) => b.schemaChars - a.schemaChars);

  const byMethod = Array.from(methodMap.entries())
    .map(([rpcMethod, m]) => ({
      rpcMethod,
      callCount: m.callCount,
      avgResponseChars: Math.round(m.totalResponseChars / Math.max(1, m.callCount)),
      totalEstTokens: m.totalEstTokens,
    }))
    .sort((a, b) => b.totalEstTokens - a.totalEstTokens);

  const byTool: McpAuditToolStats[] = Array.from(toolMap.entries())
    .map(([toolName, t]) => {
      const sorted = [...t.responseSizes].sort((a, b) => a - b);
      return {
        toolName,
        callCount: t.callCount,
        errorCount: t.errorCount,
        truncatedCount: t.truncatedCount,
        innerTruncatedCount: t.innerTruncatedCount,
        avgRequestChars: Math.round(t.totalRequestChars / Math.max(1, t.callCount)),
        avgRawResponseChars: Math.round(t.totalRawResponseChars / Math.max(1, t.callCount)),
        avgResponseChars: Math.round(t.totalResponseChars / Math.max(1, t.callCount)),
        maxRawResponseChars: t.maxRawResponseChars,
        maxResponseChars: t.maxResponseChars,
        p95ResponseChars: computePercentile(sorted, 95),
        totalResponseChars: t.totalResponseChars,
        totalEstTokens: t.totalEstTokens,
        avgDurationMs: Math.round(t.totalDurationMs / Math.max(1, t.callCount)),
        maxDurationMs: t.maxDurationMs,
      };
    })
    .sort((a, b) => b.totalEstTokens - a.totalEstTokens);

  return {
    totalCalls,
    toolCallCount,
    errorCount,
    truncatedCount,
    innerTruncatedCount,
    avgResponseChars: totalCalls > 0 ? Math.round(totalResponseChars / totalCalls) : 0,
    maxResponseChars,
    maxRawResponseChars,
    totalResponseChars,
    totalEstTokens,
    avgDurationMs: totalCalls > 0 ? Math.round(totalDurationMs / totalCalls) : 0,
    retentionMaxRows: MCP_AUDIT_MAX_ROWS,
    catalogStats: {
      toolsCount: catalog.length,
      totalSchemaChars: catalogJson.length,
      estSchemaTokens: estimateMcpTokens(catalogJson),
      topLargestTools: perToolCatalog.slice(0, 12),
    },
    byMethod,
    byTool,
    recentTruncations,
  };
}

function csvCell(value: unknown): string {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function exportMcpAuditLogs(
  ctx: DbContext,
  filter: McpAuditListFilter = {},
  format: 'jsonl' | 'csv' = 'jsonl'
): { content: string; contentType: string; fileName: string; rowCount: number } {
  const { whereSql, params } = buildWhereClause(filter);
  const limit = Math.max(1, Math.min(MCP_AUDIT_MAX_ROWS, Math.floor(filter.limit ?? MCP_AUDIT_MAX_ROWS)));

  const rows = ctx.sqlite
    .prepare(
      `SELECT id, rpc_id, rpc_method, tool_name, client_info, status, http_status,
              duration_ms, request_chars, raw_response_chars, response_chars,
              est_response_tokens, was_truncated, inner_truncated, cap_stage,
              workflow_id, execution_id, request_args_json, response_body,
              error_message, created_at
       FROM mcp_audit_logs
       ${whereSql}
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`
    )
    .all(...params, limit) as unknown as RawAuditRow[];

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

  if (format === 'csv') {
    const header = [
      'id',
      'created_at',
      'rpc_method',
      'tool_name',
      'status',
      'http_status',
      'duration_ms',
      'request_chars',
      'raw_response_chars',
      'response_chars',
      'est_response_tokens',
      'was_truncated',
      'inner_truncated',
      'cap_stage',
      'workflow_id',
      'execution_id',
      'client_info',
      'error_message',
    ].join(',');
    const lines = rows.map((r) =>
      [
        r.id,
        r.created_at,
        r.rpc_method,
        r.tool_name,
        r.status,
        r.http_status,
        r.duration_ms,
        r.request_chars,
        r.raw_response_chars,
        r.response_chars,
        r.est_response_tokens,
        r.was_truncated ? 'true' : 'false',
        r.inner_truncated ? 'true' : 'false',
        r.cap_stage,
        r.workflow_id,
        r.execution_id,
        r.client_info,
        r.error_message,
      ]
        .map(csvCell)
        .join(',')
    );
    return {
      content: '\uFEFF' + [header, ...lines].join('\r\n'),
      contentType: 'text/csv; charset=utf-8',
      fileName: `mcp-audit-logs-${stamp}.csv`,
      rowCount: rows.length,
    };
  }

  // JSONL — full metrics + sanitized args + response body for LLM/Python analysis
  const lines = rows.map((r) => {
    const detail = rowToDetail(r);
    let parsedArgs: unknown = detail.requestArgsJson;
    if (detail.requestArgsJson) {
      try {
        parsedArgs = JSON.parse(detail.requestArgsJson);
      } catch {
        parsedArgs = detail.requestArgsJson;
      }
    }
    return JSON.stringify({
      id: detail.id,
      createdAt: detail.createdAt,
      rpcId: detail.rpcId,
      rpcMethod: detail.rpcMethod,
      toolName: detail.toolName,
      clientInfo: detail.clientInfo,
      status: detail.status,
      httpStatus: detail.httpStatus,
      durationMs: detail.durationMs,
      requestChars: detail.requestChars,
      rawResponseChars: detail.rawResponseChars,
      responseChars: detail.responseChars,
      estResponseTokens: detail.estResponseTokens,
      wasTruncated: detail.wasTruncated,
      innerTruncated: detail.innerTruncated,
      capStage: detail.capStage,
      workflowId: detail.workflowId,
      executionId: detail.executionId,
      errorMessage: detail.errorMessage,
      requestArgs: parsedArgs,
      responseBody: detail.responseBody,
    });
  });

  return {
    content: lines.join('\n') + (lines.length > 0 ? '\n' : ''),
    contentType: 'application/x-ndjson; charset=utf-8',
    fileName: `mcp-audit-logs-${stamp}.jsonl`,
    rowCount: rows.length,
  };
}

export function clearMcpAuditLogs(
  ctx: DbContext,
  options?: { olderThanDays?: number }
): { deleted: number } {
  if (options?.olderThanDays !== undefined && Number.isFinite(options.olderThanDays)) {
    const cutoff = new Date(
      Date.now() - Math.max(0, options.olderThanDays) * 24 * 60 * 60 * 1000
    ).toISOString();
    const res = ctx.sqlite
      .prepare('DELETE FROM mcp_audit_logs WHERE created_at < ?')
      .run(cutoff);
    return { deleted: Number(res.changes ?? 0) };
  }
  const res = ctx.sqlite.prepare('DELETE FROM mcp_audit_logs').run();
  return { deleted: Number(res.changes ?? 0) };
}
