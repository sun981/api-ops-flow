import { EventEmitter } from 'node:events';
import path from 'node:path';
import { and, asc, eq, inArray, sql as drizzleSql } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import {
  analyzeLoopScopes,
  applyFieldMappings,
  applyMultiTableFieldMappings,
  buildExecutionFailureSummary,
  buildExportTablesFromItems,
  CodeNodeConfigSchema,
  ComponentInputConfigSchema,
  ComponentOutputConfigSchema,
  computeSqlQueryDiagnostics,
  CustomNodeInstanceConfigSchema,
  DbOperationConfigSchema,
  deriveFlowOutput,
  evaluateIfCondition,
  evaluateSwitchNode,
  ExcelInputConfigSchema,
  ExportExcelConfigSchema,
  FieldMapperConfigSchema,
  HttpRequestConfigSchema,
  IfConditionConfigSchema,
  isMutatingDbOperation,
  isMutatingDbSql,
  LoopConfigSchema,
  ManualFormConfigSchema,
  MergeConfigSchema,
  resolveExpressionValue,
  resolveJsonTemplate,
  resolveNodeNumbers,
  resolveTemplatePreservingType,
  resolveTemplateString,
  sanitizeSqlAlias,
  SetFieldsConfigSchema,
  SqlQueryConfigSchema,
  SwitchConfigSchema,
  WaitConfigSchema,
  type ActiveExecutionSnapshot,
  type ActiveTasksStreamEvent,
  type CustomNodeDefinition,
  type DbDialect,
  type DbOperationConfig,
  type DbOperationType,
  type EnvType,
  type ExecutionDetail,
  type ExecutionDetailViewOptions,
  type ExecutionFailureSummary,
  type ExecutionItemLog,
  type ExecutionItemLogPage,
  type ExecutionItemLogPageQuery,
  type ExecutionItemPatch,
  type ExecutionMode,
  type ExecutionNodeRun,
  type ExecutionStepLog,
  type ExecutionStreamEvent,
  type ExecutionSummary,
  type HttpRequestConfig,
  type ItemStatus,
  type MapperTableInput,
  type SetFieldsConfig,
  type SqlTableInput,
  type TriggerType,
  type WorkflowGraph,
  type WorkflowNode,
} from '@api-ops/shared';
import type { DbContext } from '../db/index.js';
import {
  customNodes as customNodesTable,
  executionItemLogs,
  executionNodeRuns,
  executions,
  workflows,
} from '../db/schema.js';
import {
  buildFullUrl,
  resolveConnectionForExecution,
  resolveDbConnectionForExecution,
} from '../services/connectionService.js';
import { buildParameterizedSql, executeSqlAgainstDatabase } from '../services/dbDriverService.js';
import { runUserCode } from '../services/codeRunner.js';
import { runSandboxedSqlQuery } from '../services/sqlQueryRunner.js';
import { verifyApprovalFingerprintForExecution } from '../services/draftReviewService.js';
import { getCustomNodeById, resolveCustomNodeParams } from '../services/customNodeService.js';
import { generateDataExport, generateExportReport } from '../services/excelService.js';
import {
  decodeBase64Payload,
  inferMimeType,
  inspectLocalFilePath,
  MAX_UPLOAD_BYTES,
  readSafeLocalFile,
  readUploadedFile,
} from '../services/fileStorageService.js';
import { sendExecutionNotification } from '../services/schedulerService.js';
import { getPatchedItemLogIds, listPatchesByExecutionId } from '../services/executionPatchService.js';
import { maskHeadersForAudit } from '../security/crypto.js';

export type PauseResumeDecision =
  | { action: 'resume'; retryFailed: boolean }
  | { action: 'stop' };

interface ActiveRunHandle {
  emitter: EventEmitter;
  abortController: AbortController;
  /** SSE replay buffer (event index = SSE id). Emptied EVENTS_RELEASE_AFTER_FINISH_MS after finish. */
  events: ExecutionStreamEvent[];
  /** True once `events` was dropped after finish; late subscribers get only the terminal summary. */
  eventsReleased: boolean;
  finished: boolean;
  paused: boolean;
  pauseReason: string | null;
  pauseResolve: ((decision: PauseResumeDecision) => void) | null;
  pauseTimer: ReturnType<typeof setTimeout> | null;
  snapshot: ActiveExecutionSnapshot;
  itemLoggedCount: number;
  itemSuccessCount: number;
  itemFailedCount: number;
  lastBroadcastMs: number;
  throttleTimer: ReturnType<typeof setTimeout> | null;
  cleanupTimer: ReturnType<typeof setTimeout> | null;
  releaseEventsTimer: ReturnType<typeof setTimeout> | null;
}

/**
 * How long a finished run keeps its full SSE replay buffer. The buffer holds every item:logged event
 * (full request/response bodies) plus full node outputs, i.e. ~5 KB per bulk row. Clients reconnect
 * with exponential backoff capped at 10s, so 30s covers a reconnect around finish; after that a
 * subscriber gets only `execution:finished` and loads details from the DB like any past run.
 */
const EVENTS_RELEASE_AFTER_FINISH_MS = 30 * 1000;
/** How long a finished run stays in the Current Tasks "recent" list (snapshot only). */
const FINISHED_TASK_RETENTION_MS = 5 * 60 * 1000;

function cloneSnapshot(s: ActiveExecutionSnapshot): ActiveExecutionSnapshot {
  return {
    ...s,
    execution: { ...s.execution },
  };
}

class RunRegistry {
  private runs = new Map<string, ActiveRunHandle>();
  private globalEmitter = new EventEmitter();

  constructor() {
    this.globalEmitter.setMaxListeners(100);
  }

  create(summary: ExecutionSummary): ActiveRunHandle {
    const now = new Date().toISOString();
    const handle: ActiveRunHandle = {
      emitter: new EventEmitter(),
      abortController: new AbortController(),
      events: [],
      eventsReleased: false,
      finished: false,
      paused: false,
      pauseReason: null,
      pauseResolve: null,
      pauseTimer: null,
      snapshot: {
        execution: { ...summary },
        currentNodeId: null,
        currentNodeLabel: null,
        currentRowText: null,
        currentDataPreview: null,
        completedItems: 0,
        totalItems: summary.totalItems,
        successCount: summary.successCount,
        failedCount: summary.failedCount,
        updatedAt: now,
      },
      itemLoggedCount: 0,
      itemSuccessCount: 0,
      itemFailedCount: 0,
      lastBroadcastMs: 0,
      throttleTimer: null,
      cleanupTimer: null,
      releaseEventsTimer: null,
    };
    handle.emitter.setMaxListeners(50);
    this.runs.set(summary.id, handle);
    return handle;
  }

  private broadcastUpsert(handle: ActiveRunHandle, immediate: boolean): void {
    const nowMs = Date.now();
    const minIntervalMs = 100;

    if (immediate || nowMs - handle.lastBroadcastMs >= minIntervalMs) {
      if (handle.throttleTimer) {
        clearTimeout(handle.throttleTimer);
        handle.throttleTimer = null;
      }
      handle.lastBroadcastMs = nowMs;
      this.globalEmitter.emit('global', {
        type: 'active:upsert',
        task: cloneSnapshot(handle.snapshot),
      } satisfies ActiveTasksStreamEvent);
      return;
    }

    if (!handle.throttleTimer) {
      const waitMs = Math.max(10, minIntervalMs - (nowMs - handle.lastBroadcastMs));
      handle.throttleTimer = setTimeout(() => {
        handle.throttleTimer = null;
        handle.lastBroadcastMs = Date.now();
        this.globalEmitter.emit('global', {
          type: 'active:upsert',
          task: cloneSnapshot(handle.snapshot),
        } satisfies ActiveTasksStreamEvent);
      }, waitMs);
      handle.throttleTimer.unref?.();
    }
  }

  emit(executionId: string, event: ExecutionStreamEvent): void {
    const handle = this.runs.get(executionId);
    if (!handle) return;
    handle.events.push(event);
    handle.emitter.emit('event', event);

    const now = new Date().toISOString();
    const snap = handle.snapshot;
    let immediate = false;

    switch (event.type) {
      case 'execution:started':
        snap.execution = { ...event.execution };
        snap.totalItems = event.execution.totalItems;
        snap.successCount = event.execution.successCount;
        snap.failedCount = event.execution.failedCount;
        snap.updatedAt = now;
        immediate = true;
        break;
      case 'node:started':
        snap.currentNodeId = event.nodeId;
        snap.currentNodeLabel = event.nodeLabel;
        snap.currentRowText = null;
        snap.currentDataPreview = null;
        snap.updatedAt = now;
        immediate = true;
        break;
      case 'node:completed':
        if (snap.currentNodeId === event.nodeId) {
          snap.currentDataPreview = event.dataPreview ?? `${event.itemCount} item(s)`;
        }
        snap.updatedAt = now;
        immediate = true;
        break;
      case 'loop:node_step':
        snap.currentNodeId = event.nodeId;
        snap.currentNodeLabel = event.nodeLabel;
        snap.currentRowText = event.iterationPath || `Row ${event.itemIndex + 1}/${event.total}`;
        snap.currentDataPreview = event.dataPreview ?? null;
        if ((event.loopDepth ?? 0) === 0) {
          snap.totalItems = Math.max(snap.totalItems, event.total);
          snap.execution.totalItems = snap.totalItems;
        }
        snap.updatedAt = now;
        break;
      case 'loop:progress':
        if ((event.loopDepth ?? 0) === 0) {
          handle.itemSuccessCount = event.successCount;
          handle.itemFailedCount = event.failedCount;
          snap.completedItems = Math.max(snap.completedItems, event.completed);
          snap.totalItems = Math.max(
            snap.totalItems,
            event.total,
            event.successCount + event.failedCount
          );
          snap.successCount = event.successCount;
          snap.failedCount = event.failedCount;
          snap.execution.totalItems = snap.totalItems;
          snap.execution.successCount = snap.successCount;
          snap.execution.failedCount = snap.failedCount;
        }
        snap.updatedAt = now;
        break;
      case 'item:logged':
        if (
          (event.loopDepth ?? 0) === 0 &&
          (event.item.status === 'success' || event.item.status === 'failed')
        ) {
          handle.itemLoggedCount += 1;
          if (event.item.status === 'success') handle.itemSuccessCount += 1;
          else if (event.item.status === 'failed') handle.itemFailedCount += 1;
          snap.completedItems = Math.max(snap.completedItems, handle.itemLoggedCount);
          snap.totalItems = Math.max(snap.totalItems, handle.itemLoggedCount);
          snap.successCount = Math.max(snap.successCount, handle.itemSuccessCount);
          snap.failedCount = Math.max(snap.failedCount, handle.itemFailedCount);
          snap.execution.totalItems = snap.totalItems;
          snap.execution.successCount = snap.successCount;
          snap.execution.failedCount = snap.failedCount;
        }
        snap.updatedAt = now;
        break;
      case 'execution:paused':
        handle.paused = true;
        handle.pauseReason = event.reason;
        snap.execution = { ...event.execution };
        snap.totalItems = event.execution.totalItems;
        snap.successCount = event.execution.successCount;
        snap.failedCount = event.execution.failedCount;
        snap.currentDataPreview = event.reason;
        snap.updatedAt = now;
        immediate = true;
        break;
      case 'execution:resumed':
        handle.paused = false;
        handle.pauseReason = null;
        snap.execution = { ...event.execution };
        snap.currentDataPreview = event.retryFailed
          ? 'Resumed (retrying failed rows)'
          : 'Resumed (continuing remaining rows)';
        snap.updatedAt = now;
        immediate = true;
        break;
      case 'execution:finished':
        handle.finished = true;
        handle.paused = false;
        handle.pauseReason = null;
        if (handle.pauseTimer) {
          clearTimeout(handle.pauseTimer);
          handle.pauseTimer = null;
        }
        snap.execution = { ...event.execution };
        snap.totalItems = event.execution.totalItems;
        snap.successCount = event.execution.successCount;
        snap.failedCount = event.execution.failedCount;
        snap.completedItems = Math.max(
          snap.completedItems,
          event.execution.successCount + event.execution.failedCount
        );
        snap.updatedAt = now;
        immediate = true;
        break;
    }

    this.broadcastUpsert(handle, immediate);

    if (event.type === 'execution:finished') {
      if (handle.releaseEventsTimer) clearTimeout(handle.releaseEventsTimer);
      handle.releaseEventsTimer = setTimeout(() => {
        handle.releaseEventsTimer = null;
        handle.events = [];
        handle.eventsReleased = true;
      }, EVENTS_RELEASE_AFTER_FINISH_MS);
      handle.releaseEventsTimer.unref?.();

      if (handle.cleanupTimer) clearTimeout(handle.cleanupTimer);
      handle.cleanupTimer = setTimeout(() => {
        if (handle.throttleTimer) {
          clearTimeout(handle.throttleTimer);
          handle.throttleTimer = null;
        }
        if (handle.releaseEventsTimer) {
          clearTimeout(handle.releaseEventsTimer);
          handle.releaseEventsTimer = null;
        }
        handle.events = [];
        handle.eventsReleased = true;
        this.runs.delete(executionId);
        this.globalEmitter.emit('global', {
          type: 'active:removed',
          executionId,
        } satisfies ActiveTasksStreamEvent);
      }, FINISHED_TASK_RETENTION_MS);
      handle.cleanupTimer.unref?.();
    }
  }

  get(executionId: string): ActiveRunHandle | undefined {
    return this.runs.get(executionId);
  }

  getSnapshot(executionId: string): ActiveExecutionSnapshot | undefined {
    const handle = this.runs.get(executionId);
    return handle ? cloneSnapshot(handle.snapshot) : undefined;
  }

  listTasks(): { active: ActiveExecutionSnapshot[]; recent: ActiveExecutionSnapshot[] } {
    const active: ActiveExecutionSnapshot[] = [];
    const recent: ActiveExecutionSnapshot[] = [];
    for (const handle of this.runs.values()) {
      const snap = cloneSnapshot(handle.snapshot);
      if (handle.finished) recent.push(snap);
      else active.push(snap);
    }
    active.sort((a, b) => b.execution.startedAt.localeCompare(a.execution.startedAt));
    recent.sort((a, b) =>
      (b.execution.finishedAt ?? b.updatedAt).localeCompare(a.execution.finishedAt ?? a.updatedAt)
    );
    return { active, recent: recent.slice(0, 20) };
  }

  subscribeGlobal(listener: (event: ActiveTasksStreamEvent) => void): () => void {
    this.globalEmitter.on('global', listener);
    return () => {
      this.globalEmitter.off('global', listener);
    };
  }

  waitForPauseDecision(executionId: string, timeoutMs = 30 * 60 * 1000): Promise<PauseResumeDecision> {
    const handle = this.runs.get(executionId);
    if (!handle || handle.finished || handle.abortController.signal.aborted) {
      return Promise.resolve({ action: 'stop' });
    }
    return new Promise<PauseResumeDecision>((resolve) => {
      let settled = false;
      const finish = (decision: PauseResumeDecision) => {
        if (settled) return;
        settled = true;
        if (handle.pauseTimer) {
          clearTimeout(handle.pauseTimer);
          handle.pauseTimer = null;
        }
        handle.pauseResolve = null;
        resolve(decision);
      };
      handle.pauseResolve = finish;
      const safeTimeout = Math.max(100, Math.min(24 * 60 * 60 * 1000, timeoutMs));
      handle.pauseTimer = setTimeout(() => {
        handle.abortController.abort();
        finish({ action: 'stop' });
      }, safeTimeout);
      handle.pauseTimer.unref?.();
    });
  }

  resume(executionId: string, options?: { retryFailed?: boolean }): boolean {
    const handle = this.runs.get(executionId);
    if (!handle || handle.finished || !handle.paused || !handle.pauseResolve) {
      return false;
    }
    const resolve = handle.pauseResolve;
    handle.paused = false;
    handle.pauseReason = null;
    resolve({ action: 'resume', retryFailed: options?.retryFailed !== false });
    return true;
  }

  stop(executionId: string): boolean {
    const handle = this.runs.get(executionId);
    if (!handle || handle.finished) return false;
    handle.abortController.abort();
    if (handle.pauseResolve) {
      const resolve = handle.pauseResolve;
      handle.paused = false;
      handle.pauseReason = null;
      resolve({ action: 'stop' });
    }
    return true;
  }
}

export const runRegistry = new RunRegistry();

export interface StartExecutionParams {
  workflowId: string;
  env: EnvType;
  mode: ExecutionMode;
  targetNodeId?: string;
  parentExecutionId?: string;
  confirmProd?: boolean;
  graphOverride?: WorkflowGraph;
  draftId?: string;
  requireApprovedDraft?: boolean;
  triggeredBy?: string | null;
  triggerType?: TriggerType;
  webhookPayload?: unknown;
  pauseOnError?: boolean;
  pauseAfterFailures?: number;
  pauseTimeoutMs?: number;
}

function setNestedPathValue(target: Record<string, unknown>, pathStr: string, value: unknown): void {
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

function applySetFields(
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

interface ItemInputEntry {
  itemIndex: number;
  item: unknown;
  originalRow: Record<string, unknown> | null;
  priorSteps?: ExecutionStepLog[];
}

function safeJsonStringify(val: unknown): string {
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

function summarizeDataPreview(val: unknown): string {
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

function makePreview(val: unknown): unknown {
  if (val === null || val === undefined) return val;
  if (Array.isArray(val)) return val.slice(0, 5);
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    const preview: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (Array.isArray(v)) {
        preview[k] = v.slice(0, 5);
        preview[`_${k}Total`] = v.length;
      } else {
        preview[k] = v;
      }
    }
    return preview;
  }
  return val;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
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

function getUpstreamAncestors(graph: WorkflowGraph, targetNodeId: string): Set<string> {
  const included = new Set<string>([targetNodeId]);
  const queue = [targetNodeId];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    for (const edge of graph.edges) {
      if (edge.target === curr && !included.has(edge.source)) {
        included.add(edge.source);
        queue.push(edge.source);
      }
    }
  }
  return included;
}

function topologicalOrder(nodes: WorkflowNode[], edges: WorkflowGraph['edges']): WorkflowNode[] {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();

  for (const n of nodes) {
    inDegree.set(n.id, 0);
    adj.set(n.id, []);
  }

  for (const e of edges) {
    if (nodeMap.has(e.source) && nodeMap.has(e.target) && e.source !== e.target) {
      adj.get(e.source)!.push(e.target);
      inDegree.set(e.target, (inDegree.get(e.target) ?? 0) + 1);
    }
  }

  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }

  const ordered: WorkflowNode[] = [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    const node = nodeMap.get(id);
    if (node) ordered.push(node);
    for (const next of adj.get(id) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) queue.push(next);
    }
  }

  // Fallback for any disconnected/cyclic remnants
  for (const n of nodes) {
    if (!ordered.some((o) => o.id === n.id)) ordered.push(n);
  }
  return ordered;
}

export interface ProdRiskAction {
  nodeId: string;
  label: string;
  method: string;
  path: string;
}

export function inspectProdRisk(graph: WorkflowGraph, mode: ExecutionMode, targetNodeId?: string) {
  if (mode === 'dry_run') {
    return {
      hasMutatingRequests: false,
      mutatingActions: [] as ProdRiskAction[],
      estimatedRows: 0,
    };
  }
  let activeIds = new Set(
    graph.nodes.filter((n) => n.type !== 'sticky_note' && !n.data.disabled).map((n) => n.id)
  );
  if (mode === 'run_to_node' && targetNodeId) {
    const ancestors = getUpstreamAncestors(graph, targetNodeId);
    activeIds = new Set(Array.from(ancestors).filter((id) => activeIds.has(id)));
  }

  const mutatingActions: ProdRiskAction[] = [];
  for (const n of graph.nodes) {
    if (!activeIds.has(n.id)) continue;
    if (n.type === 'http_request') {
      const cfg = HttpRequestConfigSchema.parse(n.data.config);
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(cfg.method)) {
        mutatingActions.push({
          nodeId: n.id,
          label: n.data.label,
          method: cfg.method,
          path: cfg.path,
        });
      }
    } else if (n.type === 'db_operation') {
      const cfg = DbOperationConfigSchema.parse(n.data.config);
      if (isMutatingDbOperation(cfg)) {
        mutatingActions.push({
          nodeId: n.id,
          label: n.data.label,
          method: `DB ${cfg.operation.toUpperCase()}`,
          path:
            cfg.operation === 'raw_sql'
              ? cfg.rawSql.replace(/\s+/g, ' ').slice(0, 64)
              : cfg.table || '(table)',
        });
      }
    }
  }

  const excelNode = graph.nodes.find((n) => activeIds.has(n.id) && n.type === 'excel_input');
  let estimatedRows = 1;
  if (excelNode) {
    const cfg = ExcelInputConfigSchema.parse(excelNode.data.config);
    estimatedRows = mode === 'test_first_row' ? Math.min(1, cfg.rows.length) : cfg.rows.length;
  }

  return {
    hasMutatingRequests: mutatingActions.length > 0,
    mutatingActions,
    estimatedRows,
  };
}

/**
 * Deep async PROD risk inspector: inspects top-level HTTP & DB mutations AND
 * recursively inspects inside every Composite Component's `subGraph` so mutating
 * actions can never be hidden inside a Component to bypass the PROD 409 guard.
 */
export async function inspectProdRiskDeep(
  ctx: DbContext,
  graph: WorkflowGraph,
  mode: ExecutionMode,
  targetNodeId?: string
): Promise<{
  hasMutatingRequests: boolean;
  mutatingActions: ProdRiskAction[];
  estimatedRows: number;
}> {
  const base = inspectProdRisk(graph, mode, targetNodeId);
  if (mode === 'dry_run') return base;

  let activeIds = new Set(
    graph.nodes.filter((n) => n.type !== 'sticky_note' && !n.data.disabled).map((n) => n.id)
  );
  if (mode === 'run_to_node' && targetNodeId) {
    const ancestors = getUpstreamAncestors(graph, targetNodeId);
    activeIds = new Set(Array.from(ancestors).filter((id) => activeIds.has(id)));
  }

  const actions: ProdRiskAction[] = [...base.mutatingActions];

  const scanCompositeGraph = async (
    subGraph: WorkflowGraph,
    labelPrefix: string,
    visitedIds: Set<string>,
    depth: number
  ) => {
    if (depth > 6) return;
    for (const inner of subGraph.nodes) {
      if (inner.type === 'sticky_note' || inner.data.disabled) continue;
      if (inner.type === 'http_request') {
        const cfg = HttpRequestConfigSchema.parse(inner.data.config);
        if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(cfg.method)) {
          actions.push({
            nodeId: `${labelPrefix}:${inner.id}`,
            label: `${labelPrefix} › ${inner.data.label}`,
            method: cfg.method,
            path: cfg.path,
          });
        }
      } else if (inner.type === 'db_operation') {
        const cfg = DbOperationConfigSchema.parse(inner.data.config);
        if (isMutatingDbOperation(cfg)) {
          actions.push({
            nodeId: `${labelPrefix}:${inner.id}`,
            label: `${labelPrefix} › ${inner.data.label}`,
            method: `DB ${cfg.operation.toUpperCase()}`,
            path:
              cfg.operation === 'raw_sql'
                ? cfg.rawSql.replace(/\s+/g, ' ').slice(0, 64)
                : cfg.table || '(table)',
          });
        }
      } else if (inner.type === 'custom_node') {
        const inst = CustomNodeInstanceConfigSchema.parse(inner.data.config);
        if (inst.customNodeId && !visitedIds.has(inst.customNodeId)) {
          const def = await getCustomNodeById(ctx, inst.customNodeId);
          if (def?.kind === 'composite' && def.subGraph) {
            const nextVisited = new Set(visitedIds);
            nextVisited.add(def.id);
            await scanCompositeGraph(
              def.subGraph,
              `${labelPrefix} › ${inner.data.label}`,
              nextVisited,
              depth + 1
            );
          }
        }
      }
    }
  };

  for (const n of graph.nodes) {
    if (!activeIds.has(n.id) || n.type !== 'custom_node') continue;
    const inst = CustomNodeInstanceConfigSchema.parse(n.data.config);
    if (!inst.customNodeId) continue;
    const def = await getCustomNodeById(ctx, inst.customNodeId);
    if (def?.kind === 'composite' && def.subGraph) {
      await scanCompositeGraph(def.subGraph, n.data.label, new Set([def.id]), 1);
    }
  }

  return {
    hasMutatingRequests: actions.length > 0,
    mutatingActions: actions,
    estimatedRows: base.estimatedRows,
  };
}

async function assertCustomNodesApprovedRecursive(
  ctx: DbContext,
  graph: WorkflowGraph,
  visited = new Set<string>(),
  depth = 0
): Promise<void> {
  if (depth > 8) return;
  for (const n of graph.nodes) {
    if (n.type !== 'custom_node' || n.data.disabled) continue;
    const cfg = CustomNodeInstanceConfigSchema.parse(n.data.config);
    if (!cfg.customNodeId || visited.has(cfg.customNodeId)) continue;
    visited.add(cfg.customNodeId);
    const def = await getCustomNodeById(ctx, cfg.customNodeId);
    if (!def) {
      throw new Error(`Custom node "${cfg.customNodeId}" not found.`);
    }
    if (def.reviewStatus !== 'approved') {
      throw new Error(
        `Custom node "${def.name}" is "${def.reviewStatus}" and cannot run on PROD until approved by a human.`
      );
    }
    if (def.kind === 'composite' && def.subGraph) {
      await assertCustomNodesApprovedRecursive(ctx, def.subGraph, visited, depth + 1);
    }
  }
}

export async function startWorkflowExecution(
  ctx: DbContext,
  params: StartExecutionParams
): Promise<ExecutionSummary> {
  const wfRow = await ctx.db
    .select()
    .from(workflows)
    .where(eq(workflows.id, params.workflowId))
    .get();

  if (!wfRow) {
    throw new Error(`Workflow "${params.workflowId}" not found`);
  }

  // Validate parentExecutionId for retry_failed and resume_incomplete
  let parentExecutionMode: ExecutionMode | null = null;
  if (params.mode === 'retry_failed' || params.mode === 'resume_incomplete') {
    const parentId = params.parentExecutionId?.trim();
    if (!parentId) {
      throw new Error(`parentExecutionId is required when mode is "${params.mode}"`);
    }
    const parentExec = await ctx.db
      .select()
      .from(executions)
      .where(eq(executions.id, parentId))
      .get();
    if (!parentExec) {
      throw new Error(`Parent execution "${parentId}" not found`);
    }
    if (parentExec.workflowId !== params.workflowId) {
      throw new Error(
        `Parent execution "${parentId}" belongs to workflow "${parentExec.workflowId}", not "${params.workflowId}"`
      );
    }
    parentExecutionMode = parentExec.mode as ExecutionMode;
  }

  let graph: WorkflowGraph = params.graphOverride ?? (JSON.parse(wfRow.graphJson) as WorkflowGraph);

  // Guardrail: Verify draft / workflow approval fingerprint (blocks reusing stale approvals after changes!)
  const approvalCheck = await verifyApprovalFingerprintForExecution(ctx, {
    wfRow,
    graph,
    env: params.env,
    draftId: params.draftId,
    requireApprovedDraft: params.requireApprovedDraft,
  });
  if (approvalCheck.draftSnapshot && !params.graphOverride) {
    graph = approvalCheck.draftSnapshot.graph;
  }

  // Guardrail: Unapproved AI Draft workflows or unapproved Custom Nodes (including nested Composites) cannot run on PROD!
  if (params.env === 'PROD') {
    if (!params.draftId && wfRow.reviewStatus !== 'approved') {
      throw new Error(
        `Workflow "${wfRow.name}" is currently "${wfRow.reviewStatus}" and cannot run on PROD until approved by a human.`
      );
    }
    await assertCustomNodesApprovedRecursive(ctx, graph);
  }

  // Enforce PROD confirmation on backend as well (skip for dry_run since no HTTP/DB requests are sent)
  if (params.env === 'PROD' && !params.confirmProd && params.mode !== 'dry_run') {
    const risk = await inspectProdRiskDeep(ctx, graph, params.mode, params.targetNodeId);
    if (risk.hasMutatingRequests) {
      const err = new Error('Production execution requires explicit confirmation') as Error & {
        statusCode?: number;
        prodRisk?: unknown;
      };
      err.statusCode = 409;
      err.prodRisk = risk;
      throw err;
    }
  }

  const executionId = `exec_${nanoid(12)}`;
  const startedAt = new Date().toISOString();
  const triggeredBy = params.triggeredBy ?? 'human';
  const triggerType: TriggerType = params.triggerType ?? 'manual';

  const summary: ExecutionSummary = {
    id: executionId,
    workflowId: wfRow.id,
    workflowName: wfRow.name,
    env: params.env,
    mode: params.mode,
    targetNodeId: params.targetNodeId ?? null,
    parentExecutionId: params.parentExecutionId ?? null,
    triggeredBy,
    triggerType,
    status: 'running',
    totalItems: 0,
    successCount: 0,
    failedCount: 0,
    skippedCount: 0,
    exportFileName: null,
    error: null,
    startedAt,
    finishedAt: null,
  };

  await ctx.db
    .insert(executions)
    .values({
      id: summary.id,
      workflowId: summary.workflowId,
      workflowName: summary.workflowName,
      env: summary.env,
      mode: summary.mode,
      targetNodeId: summary.targetNodeId,
      parentExecutionId: summary.parentExecutionId,
      triggeredBy,
      triggerType,
      status: summary.status,
      totalItems: 0,
      successCount: 0,
      failedCount: 0,
      skippedCount: 0,
      exportFileName: null,
      error: null,
      startedAt,
      finishedAt: null,
    })
    .run();

  const handle = runRegistry.create(summary);
  runRegistry.emit(executionId, { type: 'execution:started', execution: summary });

  // Fire async execution loop in background while immediately returning executionId for SSE subscription
  void executeGraphAsync(
    ctx,
    graph,
    summary,
    handle.abortController,
    params.webhookPayload,
    Boolean(params.confirmProd),
    {
      pauseOnError: Boolean(params.pauseOnError),
      pauseAfterFailures: params.pauseAfterFailures,
      pauseTimeoutMs: params.pauseTimeoutMs,
      parentExecutionMode,
    }
  );

  return summary;
}

async function executeHttpRequestNode(
  ctx: DbContext,
  node: WorkflowNode,
  env: EnvType,
  runtimeContext: Record<string, unknown>,
  signal: AbortSignal,
  dryRun = false
): Promise<{
  ok: boolean;
  status: number | null;
  body: unknown;
  headers: Record<string, string>;
  durationMs: number;
  method: string;
  url: string;
  maskedHeaders: Record<string, string>;
  requestBody: unknown;
  errorMessage: string | null;
}> {
  const cfg: HttpRequestConfig = HttpRequestConfigSchema.parse(node.data.config);
  const resolvedConn = await resolveConnectionForExecution(ctx, cfg.connectionId, env);

  const resolvedPath = resolveTemplateString(cfg.path, runtimeContext);
  let url = buildFullUrl(resolvedConn.baseUrl, resolvedPath);

  const queryEntries = cfg.queryParams.filter((q) => q.enabled && q.key.trim());
  if (queryEntries.length > 0) {
    const urlObj = new URL(url);
    for (const q of queryEntries) {
      urlObj.searchParams.set(q.key.trim(), resolveTemplateString(q.value, runtimeContext));
    }
    url = urlObj.toString();
  }

  const finalHeaders: Record<string, string> = {
    Accept: 'application/json',
    ...resolvedConn.headers,
  };
  for (const h of cfg.headers) {
    if (!h.enabled || !h.key.trim()) continue;
    finalHeaders[h.key.trim()] = resolveTemplateString(h.value, runtimeContext);
  }

  type ResolvedMultipartPart =
    | { key: string; type: 'text'; text: string }
    | { key: string; type: 'file'; buffer: Buffer; fileName: string; mimeType: string };

  let requestBody: unknown = undefined;
  let multipartParts: ResolvedMultipartPart[] | null = null;

  if (cfg.method !== 'GET' && cfg.bodyMode !== 'none') {
    if (cfg.bodyMode === 'mapped') {
      const expr = cfg.bodyExpression?.trim() || '{{input}}';
      requestBody = resolveExpressionValue(expr, runtimeContext);
      if (requestBody === undefined) {
        const loopObj = runtimeContext.loop as { item?: unknown } | undefined;
        requestBody = runtimeContext.input ?? loopObj?.item;
      }
    } else if (cfg.bodyMode === 'json') {
      requestBody = resolveJsonTemplate(cfg.rawBody, runtimeContext);
    } else if (cfg.bodyMode === 'multipart') {
      // Strip any manual Content-Type so fetch(FormData) emits the exact multipart boundary
      for (const hKey of Object.keys(finalHeaders)) {
        if (hKey.toLowerCase() === 'content-type') {
          delete finalHeaders[hKey];
        }
      }

      const maskedHeadersForError = maskHeadersForAudit(finalHeaders, resolvedConn.secretHeaderKeys);
      const summaryFields: Array<Record<string, unknown>> = [];
      const resolvedParts: ResolvedMultipartPart[] = [];

      try {
        for (const field of cfg.multipartFields ?? []) {
          if (!field.enabled || !field.key.trim()) continue;
          const fieldKey = field.key.trim();

          if (field.type === 'text') {
            const val = resolveTemplateString(field.value ?? '', runtimeContext);
            resolvedParts.push({ key: fieldKey, type: 'text', text: val });
            summaryFields.push({ key: fieldKey, type: 'text', value: val });
            continue;
          }

          // type === 'file'
          const fileNameOverride = field.fileName
            ? resolveTemplateString(field.fileName, runtimeContext).trim()
            : '';
          const mimeOverride = field.mimeType
            ? resolveTemplateString(field.mimeType, runtimeContext).trim()
            : '';
          const source = field.fileSource ?? 'uploaded';

          if (source === 'uploaded') {
            const resolvedFileId = resolveTemplateString(field.fileId ?? '', runtimeContext).trim();
            if (!resolvedFileId) {
              throw new Error(`Multipart file field "${fieldKey}" is missing a fileId`);
            }
            const { meta, buffer } = await readUploadedFile(ctx, resolvedFileId);
            const finalName = fileNameOverride || meta.originalName;
            const finalMime = mimeOverride || meta.mimeType || inferMimeType(finalName);
            resolvedParts.push({
              key: fieldKey,
              type: 'file',
              buffer,
              fileName: finalName,
              mimeType: finalMime,
            });
            summaryFields.push({
              key: fieldKey,
              type: 'file',
              fileSource: 'uploaded',
              fileId: meta.id,
              fileName: finalName,
              mimeType: finalMime,
              sizeBytes: buffer.length,
            });
          } else if (source === 'base64') {
            const resolvedB64 = resolveTemplateString(field.base64Data ?? '', runtimeContext).trim();
            if (!resolvedB64) {
              throw new Error(`Multipart file field "${fieldKey}" has empty base64 data`);
            }
            const { buffer, dataUriMime } = decodeBase64Payload(resolvedB64);
            const finalName = fileNameOverride || 'attachment.bin';
            const finalMime = mimeOverride || dataUriMime || inferMimeType(finalName);
            resolvedParts.push({
              key: fieldKey,
              type: 'file',
              buffer,
              fileName: finalName,
              mimeType: finalMime,
            });
            summaryFields.push({
              key: fieldKey,
              type: 'file',
              fileSource: 'base64',
              fileName: finalName,
              mimeType: finalMime,
              sizeBytes: buffer.length,
            });
          } else if (source === 'local_path') {
            const resolvedLocalPath = resolveTemplateString(
              field.localPath ?? '',
              runtimeContext
            ).trim();
            if (!resolvedLocalPath) {
              throw new Error(`Multipart file field "${fieldKey}" has empty localPath`);
            }
            if (dryRun) {
              const inspected = await inspectLocalFilePath(ctx, resolvedLocalPath);
              const finalName =
                fileNameOverride || inspected.fileName || path.basename(resolvedLocalPath);
              const finalMime = mimeOverride || inspected.mimeType || inferMimeType(finalName);
              summaryFields.push({
                key: fieldKey,
                type: 'file',
                fileSource: 'local_path',
                localPath: resolvedLocalPath,
                resolvedPath: inspected.resolvedPath || undefined,
                fileName: finalName,
                mimeType: finalMime,
                sizeBytes: inspected.sizeBytes,
                exists: inspected.exists,
                ...(inspected.error ? { error: inspected.error } : {}),
              });
              if (!inspected.ok || !inspected.exists) {
                throw new Error(
                  inspected.error || `Local file not found: "${resolvedLocalPath}"`
                );
              }
            } else {
              const loaded = await readSafeLocalFile(ctx, resolvedLocalPath);
              const finalName = fileNameOverride || loaded.fileName;
              const finalMime = mimeOverride || loaded.mimeType || inferMimeType(finalName);
              resolvedParts.push({
                key: fieldKey,
                type: 'file',
                buffer: loaded.buffer,
                fileName: finalName,
                mimeType: finalMime,
              });
              summaryFields.push({
                key: fieldKey,
                type: 'file',
                fileSource: 'local_path',
                localPath: resolvedLocalPath,
                resolvedPath: loaded.resolvedPath,
                fileName: finalName,
                mimeType: finalMime,
                sizeBytes: loaded.sizeBytes,
              });
            }
          } else {
            // source === 'url'
            const resolvedFileUrl = resolveTemplateString(field.fileUrl ?? '', runtimeContext).trim();
            if (!/^https?:\/\//i.test(resolvedFileUrl)) {
              throw new Error(
                `Multipart file field "${fieldKey}" URL must start with http:// or https:// (got "${resolvedFileUrl}")`
              );
            }
            if (dryRun) {
              let guessedName = fileNameOverride;
              if (!guessedName) {
                try {
                  guessedName = path.basename(new URL(resolvedFileUrl).pathname) || 'attachment.bin';
                } catch {
                  guessedName = 'attachment.bin';
                }
              }
              summaryFields.push({
                key: fieldKey,
                type: 'file',
                fileSource: 'url',
                fileUrl: resolvedFileUrl,
                fileName: guessedName,
                mimeType: mimeOverride || inferMimeType(guessedName),
              });
            } else {
              const dlController = new AbortController();
              const dlTimer = setTimeout(() => dlController.abort(), cfg.timeoutMs);
              const onAbort = () => dlController.abort();
              signal.addEventListener('abort', onAbort, { once: true });
              try {
                const dlRes = await fetch(resolvedFileUrl, { signal: dlController.signal });
                if (!dlRes.ok) {
                  throw new Error(
                    `Failed to download file for field "${fieldKey}" from ${resolvedFileUrl}: HTTP ${dlRes.status}`
                  );
                }
                const arrBuf = await dlRes.arrayBuffer();
                const buffer = Buffer.from(arrBuf);
                if (buffer.length > MAX_UPLOAD_BYTES) {
                  throw new Error(
                    `Downloaded file for "${fieldKey}" exceeds ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB limit`
                  );
                }
                let inferredName = fileNameOverride;
                if (!inferredName) {
                  const cd = dlRes.headers.get('content-disposition') ?? '';
                  const cdMatch = /filename\*?=(?:UTF-8''|")?([^";\r\n]+)/i.exec(cd);
                  if (cdMatch?.[1]) {
                    try {
                      inferredName = path.basename(decodeURIComponent(cdMatch[1].replace(/"/g, '')));
                    } catch {
                      inferredName = path.basename(cdMatch[1].replace(/"/g, ''));
                    }
                  }
                }
                if (!inferredName) {
                  try {
                    inferredName = path.basename(new URL(resolvedFileUrl).pathname) || 'attachment.bin';
                  } catch {
                    inferredName = 'attachment.bin';
                  }
                }
                const dlContentType = dlRes.headers.get('content-type')?.split(';')[0]?.trim();
                const finalMime = mimeOverride || inferMimeType(inferredName, dlContentType);
                resolvedParts.push({
                  key: fieldKey,
                  type: 'file',
                  buffer,
                  fileName: inferredName,
                  mimeType: finalMime,
                });
                summaryFields.push({
                  key: fieldKey,
                  type: 'file',
                  fileSource: 'url',
                  fileUrl: resolvedFileUrl,
                  fileName: inferredName,
                  mimeType: finalMime,
                  sizeBytes: buffer.length,
                });
              } finally {
                clearTimeout(dlTimer);
                signal.removeEventListener('abort', onAbort);
              }
            }
          }
        }
      } catch (prepErr) {
        return {
          ok: false,
          status: null,
          body: null,
          headers: {},
          durationMs: 0,
          method: cfg.method,
          url,
          maskedHeaders: maskedHeadersForError,
          requestBody: { _multipart: true, fields: summaryFields },
          errorMessage: prepErr instanceof Error ? prepErr.message : String(prepErr),
        };
      }

      multipartParts = resolvedParts;
      requestBody = {
        _multipart: true,
        fields: summaryFields,
      };
    }

    if (
      cfg.bodyMode !== 'multipart' &&
      requestBody !== undefined &&
      !Object.keys(finalHeaders).some((k) => k.toLowerCase() === 'content-type')
    ) {
      finalHeaders['Content-Type'] = 'application/json';
    }
  }

  const maskedHeaders = maskHeadersForAudit(finalHeaders, resolvedConn.secretHeaderKeys);

  // Dry-Run Preview Mode: resolve everything cleanly WITHOUT sending any HTTP request!
  if (dryRun) {
    return {
      ok: true,
      status: 0,
      body: {
        _dryRun: true,
        wouldSend: {
          method: cfg.method,
          url,
          headers: maskedHeaders,
          body: requestBody ?? null,
        },
      },
      headers: {},
      durationMs: 0,
      method: cfg.method,
      url,
      maskedHeaders,
      requestBody,
      errorMessage: null,
    };
  }

  const maxAttempts = 1 + (cfg.retries ?? 0);

  let lastResult = {
    ok: false,
    status: null as number | null,
    body: null as unknown,
    headers: {} as Record<string, string>,
    durationMs: 0,
    method: cfg.method,
    url,
    maskedHeaders,
    requestBody,
    errorMessage: null as string | null,
  };

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (signal.aborted) {
      lastResult.errorMessage = 'Execution stopped by user';
      return lastResult;
    }

    const started = Date.now();
    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(), cfg.timeoutMs);
    const onParentAbort = () => timeoutController.abort();
    signal.addEventListener('abort', onParentAbort, { once: true });

    try {
      let fetchBody: FormData | string | undefined;
      if (multipartParts !== null) {
        const fd = new FormData();
        for (const part of multipartParts) {
          if (part.type === 'text') {
            fd.append(part.key, part.text);
          } else {
            fd.append(
              part.key,
              new Blob([new Uint8Array(part.buffer)], { type: part.mimeType }),
              part.fileName
            );
          }
        }
        fetchBody = fd;
      } else if (requestBody !== undefined) {
        fetchBody = JSON.stringify(requestBody);
      }

      const res = await fetch(url, {
        method: cfg.method,
        headers: finalHeaders,
        body: fetchBody,
        signal: timeoutController.signal,
      });

      const durationMs = Date.now() - started;
      const rawText = await res.text();
      let parsedBody: unknown = rawText;
      try {
        parsedBody = rawText ? JSON.parse(rawText) : null;
      } catch {
        // leave as raw string
      }

      const responseHeaders: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        responseHeaders[k] = v;
      });

      const errorMessage = res.ok
        ? null
        : typeof parsedBody === 'object' && parsedBody !== null && 'message' in parsedBody
          ? String((parsedBody as { message: unknown }).message)
          : `HTTP ${res.status} ${res.statusText}`;

      lastResult = {
        ok: res.ok,
        status: res.status,
        body: parsedBody,
        headers: responseHeaders,
        durationMs,
        method: cfg.method,
        url,
        maskedHeaders,
        requestBody,
        errorMessage,
      };

      if (res.ok) return lastResult;
    } catch (err) {
      const durationMs = Date.now() - started;
      const msg = signal.aborted
        ? 'Execution stopped by user'
        : err instanceof Error
          ? err.message
          : String(err);
      lastResult = {
        ...lastResult,
        ok: false,
        status: null,
        durationMs,
        errorMessage: msg,
      };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onParentAbort);
    }

    // Smart Retry: only retry on transient network errors, HTTP 429, or 5xx server errors
    const isTransient =
      lastResult.status === null || lastResult.status === 429 || lastResult.status >= 500;
    if (!isTransient) break;

    if (attempt < maxAttempts - 1 && !signal.aborted) {
      let waitMs = Math.min(
        30000,
        (cfg.retryDelayMs ?? 1000) * Math.pow(2, attempt) + Math.floor(Math.random() * 200)
      );
      const retryAfter = lastResult.headers['retry-after'] ?? lastResult.headers['Retry-After'];
      if (retryAfter) {
        const asSec = Number(retryAfter);
        if (!Number.isNaN(asSec) && asSec >= 0) {
          waitMs = Math.min(30000, asSec * 1000);
        } else {
          const parsedDate = Date.parse(retryAfter);
          if (!Number.isNaN(parsedDate)) {
            waitMs = Math.max(0, Math.min(30000, parsedDate - Date.now()));
          }
        }
      }
      await sleep(waitMs, signal);
    }
  }

  return lastResult;
}

interface DbOperationExecOutput {
  ok: boolean;
  operation: DbOperationType;
  dialect: DbDialect;
  table: string;
  sql: string;
  params: unknown[];
  rows: Record<string, unknown>[];
  items: Record<string, unknown>[];
  item: Record<string, unknown> | null;
  rowCount: number;
  affectedRows: number;
  lastInsertId: string | number | null;
  durationMs: number;
  error: string | null;
  _dryRun?: boolean;
}

async function executeDbOperationNode(
  ctx: DbContext,
  node: WorkflowNode,
  env: EnvType,
  runtimeContext: Record<string, unknown>,
  signal: AbortSignal,
  dryRun = false,
  confirmProd = false
): Promise<DbOperationExecOutput> {
  const cfg: DbOperationConfig = DbOperationConfigSchema.parse(node.data.config);
  const started = Date.now();
  let dialect: DbDialect = 'sqlite';
  let table = cfg.table || '';
  let sql = '';
  let params: unknown[] = [];

  try {
    const { dbConfig } = await resolveDbConnectionForExecution(ctx, cfg.connectionId, env);
    dialect = dbConfig.dialect;
    const built = buildParameterizedSql(cfg, dialect, runtimeContext);
    table = built.table;
    sql = built.sql;
    params = built.params;

    // Defense-in-depth: verify resolved SQL cannot mutate PROD without explicit confirmation
    if (
      env === 'PROD' &&
      !confirmProd &&
      !dryRun &&
      (cfg.operation !== 'select' && (cfg.operation !== 'raw_sql' || isMutatingDbSql(sql)))
    ) {
      throw new Error('Production DB mutation requires explicit confirmation');
    }

    if (dryRun) {
      return {
        ok: true,
        operation: cfg.operation,
        dialect,
        table,
        sql,
        params,
        rows: [],
        items: [],
        item: null,
        rowCount: 0,
        affectedRows: 0,
        lastInsertId: null,
        durationMs: 0,
        error: null,
        _dryRun: true,
      };
    }

    const res = await executeSqlAgainstDatabase(dbConfig, sql, params, {
      dataDir: ctx.dataDir,
      timeoutMs: cfg.timeoutMs,
      returnsRows: built.returnsRows,
      signal,
    });

    return {
      ok: true,
      operation: cfg.operation,
      dialect,
      table,
      sql,
      params,
      rows: res.rows,
      items: res.rows,
      item: res.rows[0] ?? null,
      rowCount: res.rowCount,
      affectedRows: res.affectedRows,
      lastInsertId: res.lastInsertId,
      durationMs: res.durationMs,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      operation: cfg.operation,
      dialect,
      table,
      sql,
      params,
      rows: [],
      items: [],
      item: null,
      rowCount: 0,
      affectedRows: 0,
      lastInsertId: null,
      durationMs: Date.now() - started,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function dbOutToStepLog(
  node: WorkflowNode,
  dbOut: DbOperationExecOutput,
  componentPath?: string
): ExecutionStepLog {
  return {
    nodeId: node.id,
    nodeLabel: componentPath ? `${componentPath} › ${node.data.label}` : node.data.label,
    nodeType: 'db_operation',
    ok: dbOut.ok,
    httpMethod: `DB ${dbOut.operation.toUpperCase()}`,
    requestUrl: `${dbOut.dialect}://${dbOut.table}`,
    maskedHeaders: null,
    requestBody: { sql: dbOut.sql, params: dbOut.params },
    httpStatus: dbOut.ok ? 200 : 500,
    responseBody: {
      rowCount: dbOut.rowCount,
      affectedRows: dbOut.affectedRows,
      lastInsertId: dbOut.lastInsertId,
      rows: dbOut.rows.slice(0, 20),
      ...(dbOut._dryRun ? { _dryRun: true } : {}),
    },
    errorMessage: dbOut.error,
    durationMs: dbOut.durationMs,
    dbDialect: dbOut.dialect,
    dbOperation: dbOut.operation,
    dbTable: dbOut.table,
    sql: dbOut.sql,
    affectedRows: dbOut.affectedRows,
    componentPath: componentPath ?? null,
  };
}

function buildDuplicateLabelHelper(nodes: WorkflowNode[], edges: WorkflowGraph['edges']) {
  const labelCounts = new Map<string, number>();
  const labelById = new Map<string, string>();
  for (const n of nodes) {
    labelById.set(n.id, n.data.label);
    labelCounts.set(n.data.label, (labelCounts.get(n.data.label) ?? 0) + 1);
  }
  const duplicateLabels = new Set<string>();
  for (const [lbl, cnt] of labelCounts.entries()) {
    if (cnt > 1) duplicateLabels.add(lbl);
  }
  const upstreamCache = new Map<string, string[]>();
  const getNearestUpstreamIds = (targetId: string): string[] => {
    const cached = upstreamCache.get(targetId);
    if (cached) return cached;
    const ordered: string[] = [];
    const visited = new Set<string>([targetId]);
    const queue: string[] = [targetId];
    while (queue.length > 0) {
      const curr = queue.shift()!;
      for (const e of edges) {
        if (e.target === curr && !visited.has(e.source)) {
          visited.add(e.source);
          ordered.push(e.source);
          queue.push(e.source);
        }
      }
    }
    upstreamCache.set(targetId, ordered);
    return ordered;
  };
  const scopeDollarNode = (
    targetNodeId: string,
    baseDollarNode: Record<string, unknown>,
    outputsByNodeId: Record<string, unknown>
  ): Record<string, unknown> => {
    if (duplicateLabels.size === 0) return baseDollarNode;
    const scoped: Record<string, unknown> = { ...baseDollarNode };
    const nearestUpstream = getNearestUpstreamIds(targetNodeId);
    for (const dupLabel of duplicateLabels) {
      let resolved: unknown = undefined;
      for (const uid of nearestUpstream) {
        if (labelById.get(uid) === dupLabel && uid in outputsByNodeId) {
          resolved = outputsByNodeId[uid];
          break;
        }
      }
      if (resolved !== undefined) {
        scoped[dupLabel] = resolved;
      } else {
        delete scoped[dupLabel];
      }
    }
    return scoped;
  };
  return { duplicateLabels, scopeDollarNode };
}

const MAX_COMPONENT_DEPTH = 6;

export interface CompositeComponentExecResult {
  ok: boolean;
  aborted?: boolean;
  componentId: string;
  componentName: string;
  activePorts: string[];
  portOutputs: Record<string, unknown>;
  primaryOutput: unknown;
  item: unknown;
  result: unknown;
  items: unknown[];
  rows: unknown[];
  steps: ExecutionStepLog[];
  stepsCount: number;
  innerNodeOutputs: Record<string, unknown>;
  durationMs: number;
  error: string | null;
}

async function executeCompositeComponentNode(
  ctx: DbContext,
  def: CustomNodeDefinition,
  options: {
    env: EnvType;
    dryRun: boolean;
    confirmProd?: boolean;
    signal: AbortSignal;
    inputValue: unknown;
    portInputs: Record<string, unknown>;
    resolvedParams: Record<string, unknown>;
    originalRow: Record<string, unknown> | null;
    componentPath: string;
    visitedComponentIds: Set<string>;
    depth: number;
  }
): Promise<CompositeComponentExecResult> {
  const started = Date.now();
  if (options.depth > MAX_COMPONENT_DEPTH) {
    throw new Error(
      `Maximum composite component nesting depth (${MAX_COMPONENT_DEPTH}) exceeded at "${def.name}"`
    );
  }
  if (options.visitedComponentIds.has(def.id)) {
    throw new Error(
      `Circular composite component reference detected: "${def.name}" (${def.id}) references itself`
    );
  }

  const subGraph = def.subGraph;
  if (!subGraph || subGraph.nodes.length === 0) {
    const defaultPort = def.outputPorts[0]?.id ?? 'out';
    return {
      ok: true,
      componentId: def.id,
      componentName: def.name,
      activePorts: [defaultPort],
      portOutputs: { [defaultPort]: options.inputValue },
      primaryOutput: options.inputValue,
      item: options.inputValue,
      result: options.inputValue,
      items: options.inputValue !== undefined ? [options.inputValue] : [],
      rows: options.inputValue !== undefined ? [options.inputValue] : [],
      steps: [],
      stepsCount: 0,
      innerNodeOutputs: {},
      durationMs: Date.now() - started,
      error: null,
    };
  }

  const nextVisited = new Set(options.visitedComponentIds);
  nextVisited.add(def.id);

  const subNodes = subGraph.nodes.filter((n) => n.type !== 'sticky_note');
  const subNodeIds = new Set(subNodes.map((n) => n.id));
  const subEdges = subGraph.edges.filter(
    (e) => subNodeIds.has(e.source) && subNodeIds.has(e.target)
  );
  const subDupHelper = buildDuplicateLabelHelper(subNodes, subEdges);
  const subNumMap = resolveNodeNumbers(
    subNodes.map((n) => ({
      id: n.id,
      type: n.type,
      position: n.position,
      nodeNumber: n.data.nodeNumber,
    })),
    subEdges
  );
  const orderedSubNodes = topologicalOrder(subNodes, subEdges);

  const subOutputs: Record<string, unknown> = {};
  const subDollarNode: Record<string, unknown> = {};
  const subFlowOutputs = new Map<string, unknown>();
  const subSkipped = new Set<string>();
  const subDisabledEdges = new Set<string>();
  const localSteps: ExecutionStepLog[] = [];
  const portOutputs: Record<string, unknown> = {};
  const activePorts: string[] = [];

  let lastExecutedOutput: unknown = options.inputValue;
  let lastError: string | null = null;
  let hadStepFailure = false;
  let aborted = false;

  const getSubEdgeFlow = (edge: WorkflowGraph['edges'][number]): unknown => {
    if (edge.sourceHandle && subFlowOutputs.has(`${edge.source}::${edge.sourceHandle}`)) {
      return subFlowOutputs.get(`${edge.source}::${edge.sourceHandle}`);
    }
    return subFlowOutputs.get(edge.source);
  };

  const recordSubOut = (sNode: WorkflowNode, outVal: unknown, flowVal: unknown) => {
    subOutputs[sNode.id] = outVal;
    subDollarNode[sNode.id] = outVal;
    subDollarNode[sNode.data.label] = outVal;
    subDollarNode[`#${subNumMap[sNode.id]}`] = outVal;
    subFlowOutputs.set(sNode.id, flowVal);
    lastExecutedOutput = outVal;
  };

  const buildSubContext = (flowInput: unknown, targetNodeId: string): Record<string, unknown> => ({
    ...subOutputs,
    $node: subDupHelper.scopeDollarNode(targetNodeId, subDollarNode, subOutputs),
    params: options.resolvedParams,
    ports: options.portInputs,
    input: flowInput,
    $input: flowInput,
    loop: {
      item: options.inputValue,
      index: 0,
      rowNumber: 1,
      total: 1,
      originalRow: options.originalRow ?? options.inputValue,
    },
  });

  for (const sNode of orderedSubNodes) {
    if (options.signal.aborted) {
      aborted = true;
      break;
    }
    if (subSkipped.has(sNode.id)) continue;

    const incoming = subEdges.filter((e) => e.target === sNode.id);
    const activeIncoming = incoming.filter(
      (e) => !subSkipped.has(e.source) && !subDisabledEdges.has(e.id)
    );
    if (incoming.length > 0 && activeIncoming.length === 0) {
      subSkipped.add(sNode.id);
      continue;
    }

    const primaryEdge = activeIncoming[0];
    const stepInput = primaryEdge ? getSubEdgeFlow(primaryEdge) : options.inputValue;
    const subCtx = buildSubContext(stepInput, sNode.id);

    if (sNode.data.disabled) {
      recordSubOut(sNode, stepInput ?? { muted: true }, stepInput);
      continue;
    }

    if (sNode.data.pinnedOutput !== undefined && options.env !== 'PROD') {
      const pinned = sNode.data.pinnedOutput;
      recordSubOut(sNode, pinned, deriveFlowOutput(sNode.type, pinned, { insideLoop: true }));
      continue;
    }

    switch (sNode.type) {
      case 'component_input': {
        const baseObj =
          options.inputValue &&
          typeof options.inputValue === 'object' &&
          !Array.isArray(options.inputValue)
            ? (options.inputValue as Record<string, unknown>)
            : {};
        const cinOut = {
          ...baseObj,
          input: options.inputValue,
          item: options.inputValue,
          ports: options.portInputs,
          params: options.resolvedParams,
        };
        recordSubOut(sNode, cinOut, options.inputValue);
        for (const p of def.inputPorts) {
          const pVal =
            p.id in options.portInputs ? options.portInputs[p.id] : options.inputValue;
          subFlowOutputs.set(`${sNode.id}::${p.id}`, pVal);
        }
        break;
      }

      case 'component_output': {
        const outCfg = ComponentOutputConfigSchema.parse(sNode.data.config);
        const expr = outCfg.outputExpression?.trim() || '{{input}}';
        let outVal = resolveTemplatePreservingType(expr, subCtx);
        if (outVal === undefined) outVal = stepInput;
        const pId = outCfg.portId?.trim() || def.outputPorts[0]?.id || 'out';
        portOutputs[pId] = outVal;
        if (!activePorts.includes(pId)) activePorts.push(pId);
        recordSubOut(sNode, { portId: pId, output: outVal }, outVal);
        break;
      }

      case 'manual_form': {
        const cfg = ManualFormConfigSchema.parse(sNode.data.config);
        let record: Record<string, unknown> = {};
        if (cfg.mode === 'json') {
          record = JSON.parse(cfg.rawJson || '{}') as Record<string, unknown>;
        } else {
          for (const f of cfg.fields) {
            if (!f.name.trim()) continue;
            if (f.type === 'number') record[f.name] = f.value === '' ? null : Number(f.value);
            else if (f.type === 'boolean') record[f.name] = f.value.toLowerCase() === 'true';
            else record[f.name] = f.value;
          }
        }
        const mfOut = { ...record, item: record, items: [record], rows: [record] };
        recordSubOut(sNode, mfOut, record);
        break;
      }

      case 'set_fields': {
        const sfCfg = SetFieldsConfigSchema.parse(sNode.data.config);
        const sfOut = applySetFields(sfCfg, stepInput, subCtx);
        recordSubOut(sNode, sfOut, sfOut);
        break;
      }

      case 'field_mapper': {
        const fmCfg = FieldMapperConfigSchema.parse(sNode.data.config);
        const srcRow: Record<string, unknown> =
          stepInput && typeof stepInput === 'object' && !Array.isArray(stepInput)
            ? (stepInput as Record<string, unknown>)
            : { value: stepInput };
        const mapped = applyFieldMappings([srcRow], fmCfg);
        const firstMapped = mapped.items[0] ?? {};
        const fmOut = { ...firstMapped, item: firstMapped, items: mapped.items };
        recordSubOut(sNode, fmOut, firstMapped);
        break;
      }

      case 'sql_query': {
        const sqlCfg = SqlQueryConfigSchema.parse(sNode.data.config);
        const rowsArr: unknown[] = Array.isArray(stepInput)
          ? stepInput
          : stepInput && typeof stepInput === 'object' && Array.isArray((stepInput as { items?: unknown }).items)
            ? ((stepInput as { items: unknown[] }).items)
            : stepInput && typeof stepInput === 'object' && Array.isArray((stepInput as { rows?: unknown }).rows)
              ? ((stepInput as { rows: unknown[] }).rows)
              : [];
        const srcRows: Record<string, unknown>[] =
          rowsArr.length > 0
            ? rowsArr.map((r: unknown) =>
                r && typeof r === 'object' && !Array.isArray(r)
                  ? (r as Record<string, unknown>)
                  : { value: r }
              )
            : stepInput && typeof stepInput === 'object' && !Array.isArray(stepInput)
              ? [stepInput as Record<string, unknown>]
              : [];
        const firstPort = sqlCfg.inputPorts[0];
        const alias = firstPort?.alias || 'requests';
        const cols = Array.from(new Set(srcRows.slice(0, 10).flatMap((r) => Object.keys(r))));
        const sqlRes = await runSandboxedSqlQuery({
          sql: sqlCfg.sql,
          tables: [
            {
              portId: firstPort?.id || 'in',
              alias,
              label: firstPort?.label || alias,
              columns: cols,
              rows: srcRows,
              joinKeyColumn: firstPort?.joinKeyColumn,
            },
          ],
          dialect: sqlCfg.dialect,
          parseJsonColumns: sqlCfg.parseJsonColumns,
          omitNullFields: sqlCfg.omitNullFields,
          timeoutMs: sqlCfg.timeoutMs,
          maxRows: sqlCfg.maxRows,
          signal: options.signal,
        });
        const firstRow = sqlRes.items[0];
        const sqlOut = {
          ...(firstRow ?? {}),
          item: firstRow,
          items: sqlRes.items,
          rows: sqlRes.items,
          columns: sqlRes.columns,
          rowCount: sqlRes.rowCount,
          durationMs: sqlRes.durationMs,
          dialect: sqlRes.dialect,
        };
        recordSubOut(sNode, sqlOut, firstRow ?? sqlOut);
        break;
      }

      case 'if_condition': {
        const ifCfg = IfConditionConfigSchema.parse(sNode.data.config);
        const passed = evaluateIfCondition(ifCfg, subCtx);
        const branch: 'true' | 'false' = passed ? 'true' : 'false';
        recordSubOut(sNode, { passed, branch }, stepInput);
        const disabledHandle = passed ? 'false' : 'true';
        for (const e of subEdges) {
          if (e.source === sNode.id && e.sourceHandle === disabledHandle) {
            subDisabledEdges.add(e.id);
          }
        }
        break;
      }

      case 'switch': {
        const swCfg = SwitchConfigSchema.parse(sNode.data.config);
        const swRes = evaluateSwitchNode(swCfg, subCtx);
        recordSubOut(sNode, swRes, stepInput);
        for (const e of subEdges) {
          if (e.source === sNode.id && (e.sourceHandle || 'default') !== swRes.matchedHandle) {
            subDisabledEdges.add(e.id);
          }
        }
        break;
      }

      case 'wait': {
        const wCfg = WaitConfigSchema.parse(sNode.data.config);
        const waitMs = options.dryRun ? 0 : wCfg.delayMs;
        if (waitMs > 0) await sleep(waitMs, options.signal);
        recordSubOut(sNode, { waitedMs: waitMs, note: wCfg.note }, stepInput);
        break;
      }

      case 'code': {
        const codeCfg = CodeNodeConfigSchema.parse(sNode.data.config);
        const codeRes = await runUserCode({
          language: codeCfg.language,
          mode: 'per_item',
          singleItemMode: true,
          code: codeCfg.code,
          timeoutMs: codeCfg.timeoutMs,
          item: stepInput,
          index: 0,
          originalRow: options.originalRow,
          params: options.resolvedParams,
          nodes: subCtx,
          context: subCtx,
          signal: options.signal,
        });
        const resObj =
          codeRes.result !== null &&
          typeof codeRes.result === 'object' &&
          !Array.isArray(codeRes.result)
            ? (codeRes.result as Record<string, unknown>)
            : {};
        recordSubOut(
          sNode,
          { ...resObj, item: codeRes.result, result: codeRes.result, logs: codeRes.logs },
          codeRes.result
        );
        break;
      }

      case 'http_request': {
        const res = await executeHttpRequestNode(
          ctx,
          sNode,
          options.env,
          subCtx,
          options.signal,
          options.dryRun
        );
        const httpOut = {
          ok: res.ok,
          status: res.status,
          body: res.body,
          headers: res.headers,
          durationMs: res.durationMs,
          url: res.url,
          method: res.method,
          error: res.errorMessage,
        };
        recordSubOut(sNode, httpOut, httpOut);
        localSteps.push({
          nodeId: sNode.id,
          nodeLabel: `${options.componentPath} › ${sNode.data.label}`,
          nodeType: 'http_request',
          ok: res.ok,
          httpMethod: res.method,
          requestUrl: res.url,
          maskedHeaders: res.maskedHeaders,
          requestBody: res.requestBody ?? null,
          httpStatus: res.status,
          responseBody: res.body ?? null,
          errorMessage: res.errorMessage,
          durationMs: res.durationMs,
          componentPath: options.componentPath,
        });
        if (!res.ok) {
          hadStepFailure = true;
          lastError = res.errorMessage ?? `HTTP ${res.status ?? 'ERROR'}`;
        }
        break;
      }

      case 'db_operation': {
        const dbOut = await executeDbOperationNode(
          ctx,
          sNode,
          options.env,
          subCtx,
          options.signal,
          options.dryRun,
          options.confirmProd
        );
        recordSubOut(sNode, dbOut, dbOut);
        localSteps.push(dbOutToStepLog(sNode, dbOut, options.componentPath));
        if (!dbOut.ok) {
          hadStepFailure = true;
          lastError = dbOut.error ?? 'Database operation failed';
        }
        break;
      }

      case 'merge': {
        const mCfg = MergeConfigSchema.parse(sNode.data.config);
        const extra: Record<string, unknown> = {};
        for (const ef of mCfg.extraFields) {
          if (ef.key.trim()) {
            extra[ef.key.trim()] = resolveTemplatePreservingType(ef.expression, subCtx);
          }
        }
        const merged = {
          ...(mCfg.includeOriginalRow && options.originalRow ? options.originalRow : {}),
          ...extra,
          status: hadStepFailure ? 'failed' : 'success',
        };
        recordSubOut(sNode, merged, merged);
        break;
      }

      case 'custom_node': {
        const instCfg = CustomNodeInstanceConfigSchema.parse(sNode.data.config);
        if (!instCfg.customNodeId) {
          throw new Error(`Nested custom node "${sNode.data.label}" is unbound`);
        }
        const nestedDef = await getCustomNodeById(ctx, instCfg.customNodeId);
        if (!nestedDef) {
          throw new Error(`Nested custom node "${instCfg.customNodeId}" not found`);
        }
        const nestedParams = resolveCustomNodeParams(
          nestedDef.paramsSchema,
          instCfg.params ?? {},
          subCtx
        );

        if (nestedDef.kind === 'composite') {
          const nestedPortInputs: Record<string, unknown> = {};
          for (const e of activeIncoming) {
            const pId = e.targetHandle || nestedDef.inputPorts[0]?.id || 'in';
            nestedPortInputs[pId] = getSubEdgeFlow(e);
          }
          const defaultInPort = nestedDef.inputPorts[0]?.id || 'in';
          if (!(defaultInPort in nestedPortInputs)) {
            nestedPortInputs[defaultInPort] = stepInput;
          }

          const nestedRes = await executeCompositeComponentNode(ctx, nestedDef, {
            env: options.env,
            dryRun: options.dryRun,
            confirmProd: options.confirmProd,
            signal: options.signal,
            inputValue: nestedPortInputs[defaultInPort] ?? stepInput,
            portInputs: nestedPortInputs,
            resolvedParams: nestedParams,
            originalRow: options.originalRow,
            componentPath: `${options.componentPath} › ${sNode.data.label}`,
            visitedComponentIds: nextVisited,
            depth: options.depth + 1,
          });
          localSteps.push(...nestedRes.steps);
          recordSubOut(sNode, nestedRes, nestedRes.primaryOutput);
          for (const [pId, pVal] of Object.entries(nestedRes.portOutputs)) {
            subFlowOutputs.set(`${sNode.id}::${pId}`, pVal);
          }
          // Prune inactive output handles of the nested component
          for (const e of subEdges) {
            if (
              e.source === sNode.id &&
              e.sourceHandle &&
              !nestedRes.activePorts.includes(e.sourceHandle)
            ) {
              subDisabledEdges.add(e.id);
            }
          }
          if (nestedRes.aborted) {
            aborted = true;
            lastError = 'Execution stopped by user';
            break;
          }
          if (!nestedRes.ok) {
            hadStepFailure = true;
            lastError = nestedRes.error ?? `Nested component "${nestedDef.name}" failed`;
          }
        } else {
          const codeRes = await runUserCode({
            language: nestedDef.language,
            mode: 'per_item',
            singleItemMode: true,
            code: nestedDef.code,
            timeoutMs: nestedDef.timeoutMs,
            item: stepInput,
            index: 0,
            originalRow: options.originalRow,
            params: nestedParams,
            nodes: subCtx,
            context: subCtx,
            signal: options.signal,
          });
          const resObj =
            codeRes.result !== null &&
            typeof codeRes.result === 'object' &&
            !Array.isArray(codeRes.result)
              ? (codeRes.result as Record<string, unknown>)
              : {};
          recordSubOut(
            sNode,
            { ...resObj, item: codeRes.result, result: codeRes.result, logs: codeRes.logs },
            codeRes.result
          );
        }
        break;
      }

      default: {
        throw new Error(
          `Node type "${sNode.type}" ("${sNode.data.label}") is not supported inside a Composite Component.`
        );
      }
    }

    if (options.signal.aborted) {
      aborted = true;
      break;
    }
  }

  // If no component_output was executed, emit on the first defined output port with lastExecutedOutput
  const hasExplicitOutputs = subNodes.some((n) => n.type === 'component_output');
  if (!aborted && !hasExplicitOutputs && activePorts.length === 0) {
    const defaultOut = def.outputPorts[0]?.id ?? 'out';
    activePorts.push(defaultOut);
    portOutputs[defaultOut] = lastExecutedOutput;
  }

  const firstActivePort = activePorts[0];
  const primaryOutput =
    firstActivePort !== undefined ? portOutputs[firstActivePort] : lastExecutedOutput;
  const primaryAsList = Array.isArray(primaryOutput)
    ? primaryOutput
    : primaryOutput !== undefined && primaryOutput !== null
      ? [primaryOutput]
      : [];

  // Determine overall `ok`: aborted is never `ok`; otherwise if a failure occurred and either no port fired OR only an `error` port fired
  const onlyErrorPortFired =
    activePorts.length > 0 && activePorts.every((p) => p.toLowerCase() === 'error');
  const ok = !aborted && (!hadStepFailure || (activePorts.length > 0 && !onlyErrorPortFired));

  return {
    ok,
    aborted,
    componentId: def.id,
    componentName: def.name,
    activePorts,
    portOutputs,
    primaryOutput,
    item: primaryOutput,
    result: primaryOutput,
    items: primaryAsList,
    rows: primaryAsList,
    steps: localSteps,
    stepsCount: localSteps.length,
    innerNodeOutputs: subOutputs,
    durationMs: Date.now() - started,
    error: aborted ? 'Execution stopped by user' : ok ? null : lastError,
  };
}

export async function testCompositeCustomNode(
  ctx: DbContext,
  def: CustomNodeDefinition,
  options?: {
    sampleInput?: unknown[];
    params?: Record<string, unknown>;
    env?: EnvType;
    dryRun?: boolean;
  }
) {
  const sampleArr = options?.sampleInput ?? def.sampleInput ?? [{}];
  const sampleItem = Array.isArray(sampleArr) && sampleArr.length > 0 ? sampleArr[0] : {};
  const resolvedParams = resolveCustomNodeParams(def.paramsSchema, options?.params ?? {}, {});
  const defaultInPort = def.inputPorts[0]?.id ?? 'in';
  const controller = new AbortController();

  const compRes = await executeCompositeComponentNode(ctx, def, {
    env: options?.env ?? 'DEV',
    dryRun: Boolean(options?.dryRun),
    signal: controller.signal,
    inputValue: sampleItem,
    portInputs: { [defaultInPort]: sampleItem },
    resolvedParams,
    originalRow:
      sampleItem && typeof sampleItem === 'object' && !Array.isArray(sampleItem)
        ? (sampleItem as Record<string, unknown>)
        : null,
    componentPath: def.name,
    visitedComponentIds: new Set(),
    depth: 0,
  });

  const logs = compRes.steps.map(
    (s) =>
      `[${s.ok ? 'OK' : 'FAIL'}] ${s.nodeLabel}: ${s.httpMethod ?? ''} ${s.requestUrl ?? ''} (${s.durationMs}ms)${s.errorMessage ? ` — ${s.errorMessage}` : ''}`
  );
  if (compRes.activePorts.length > 0) {
    logs.push(`Active Output Port(s): ${compRes.activePorts.join(', ')}`);
  }

  const savedTestRecord = {
    testedAt: new Date().toISOString(),
    durationMs: compRes.durationMs,
    logs,
    result: compRes,
  };

  await ctx.db
    .update(customNodesTable)
    .set({
      lastTestOutputJson: JSON.stringify(savedTestRecord),
      updatedAt: new Date().toISOString(),
    })
    .where(eq(customNodesTable.id, def.id))
    .run();

  return {
    result: compRes,
    activePorts: compRes.activePorts,
    portOutputs: compRes.portOutputs,
    steps: compRes.steps,
    innerNodeOutputs: compRes.innerNodeOutputs,
    logs,
    durationMs: compRes.durationMs,
    language: 'javascript' as const,
  };
}

async function collectAncestorExecutionIds(
  ctx: DbContext,
  startParentId: string,
  workflowId: string
): Promise<string[]> {
  const result: string[] = [];
  const visited = new Set<string>();
  let currId: string | null = startParentId;
  while (currId && !visited.has(currId) && result.length < 50) {
    visited.add(currId);
    const row = await ctx.db
      .select({
        id: executions.id,
        workflowId: executions.workflowId,
        parentExecutionId: executions.parentExecutionId,
      })
      .from(executions)
      .where(eq(executions.id, currId))
      .get();
    if (!row || row.workflowId !== workflowId) break;
    result.push(row.id);
    currId = row.parentExecutionId;
  }
  return result;
}

interface CollectionCarry {
  output: unknown;
  sourceNodeId: string;
}

interface ExecuteGraphOptions {
  pauseOnError?: boolean;
  pauseAfterFailures?: number;
  pauseTimeoutMs?: number;
  parentExecutionMode?: ExecutionMode | null;
}

async function executeGraphAsync(
  ctx: DbContext,
  graph: WorkflowGraph,
  summary: ExecutionSummary,
  abortController: AbortController,
  webhookPayload?: unknown,
  confirmProd = false,
  execOptions: ExecuteGraphOptions = {}
): Promise<void> {
  const signal = abortController.signal;
  const executionId = summary.id;
  const pauseOnErrorEnabled = Boolean(execOptions.pauseOnError) && summary.mode !== 'dry_run';
  const pauseAfterFailuresThreshold = Math.max(1, Math.floor(execOptions.pauseAfterFailures ?? 1));
  const pauseTimeoutMs = execOptions.pauseTimeoutMs ?? 30 * 60 * 1000;
  const parentExecutionMode = execOptions.parentExecutionMode ?? null;
  const nodeOutputs: Record<string, unknown> = {};
  const topDollarNode: Record<string, unknown> = {};
  const topFlowOutputs = new Map<string, unknown>();
  const topCollectionOutputs = new Map<string, CollectionCarry>();
  const nodeOriginalRows: Record<string, Record<string, unknown>[]> = {};
  const allItemLogs: ExecutionItemLog[] = [];
  const executableNodes = graph.nodes.filter((n) => n.type !== 'sticky_note');
  const executableNodeIds = new Set(executableNodes.map((n) => n.id));
  const executableEdges = graph.edges.filter(
    (e) => executableNodeIds.has(e.source) && executableNodeIds.has(e.target)
  );
  const execGraph: WorkflowGraph = { nodes: executableNodes, edges: executableEdges };
  const nodeById = new Map(executableNodes.map((n) => [n.id, n]));
  const graphDupHelper = buildDuplicateLabelHelper(executableNodes, executableEdges);
  const nodeNumberById = resolveNodeNumbers(
    executableNodes.map((n) => ({
      id: n.id,
      type: n.type,
      position: n.position,
      nodeNumber: n.data.nodeNumber,
    })),
    executableEdges
  );

  const buildTopContext = (flowInput: unknown, targetNodeId?: string): Record<string, unknown> => ({
    ...nodeOutputs,
    $node: targetNodeId
      ? graphDupHelper.scopeDollarNode(targetNodeId, topDollarNode, nodeOutputs)
      : topDollarNode,
    ...(webhookPayload !== undefined ? { webhook: webhookPayload, trigger: webhookPayload } : {}),
    ...(flowInput !== undefined ? { input: flowInput, $input: flowInput } : {}),
  });

  const extractArrayFromOutput = (srcOutput: unknown): unknown[] => {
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
  };

  try {
    // Load ancestor chain & prior top-level node outcomes for retry_failed / resume_incomplete
    const ancestorExecutionIds =
      summary.parentExecutionId &&
      (summary.mode === 'retry_failed' || summary.mode === 'resume_incomplete')
        ? await collectAncestorExecutionIds(ctx, summary.parentExecutionId, summary.workflowId)
        : [];
    const parentFailedTopNodeIds = new Set<string>();
    const ancestorSucceededTopNodeIds = new Set<string>();
    const savedParentNodeOutputs = new Map<string, unknown>();

    if (summary.mode === 'retry_failed' && summary.parentExecutionId) {
      const [parentNodeRuns, parentItems] = await Promise.all([
        ctx.db
          .select()
          .from(executionNodeRuns)
          .where(eq(executionNodeRuns.executionId, summary.parentExecutionId))
          .all(),
        ctx.db
          .select()
          .from(executionItemLogs)
          .where(eq(executionItemLogs.executionId, summary.parentExecutionId))
          .all(),
      ]);
      for (const nr of parentNodeRuns) {
        if (nr.status === 'failed') parentFailedTopNodeIds.add(nr.nodeId);
        if (nr.outputJson) {
          try {
            savedParentNodeOutputs.set(nr.nodeId, JSON.parse(nr.outputJson));
          } catch {
            // ignore malformed JSON
          }
        }
      }
      for (const it of parentItems) {
        if (it.status === 'failed') parentFailedTopNodeIds.add(it.loopNodeId);
      }
    } else if (summary.mode === 'resume_incomplete' && ancestorExecutionIds.length > 0) {
      const [ancNodeRuns, ancItems] = await Promise.all([
        ctx.db
          .select()
          .from(executionNodeRuns)
          .where(inArray(executionNodeRuns.executionId, ancestorExecutionIds))
          .all(),
        ctx.db
          .select()
          .from(executionItemLogs)
          .where(inArray(executionItemLogs.executionId, ancestorExecutionIds))
          .all(),
      ]);
      const itemStatusesByExecNode = new Map<string, Set<string>>();
      for (const it of ancItems) {
        const key = `${it.executionId}::${it.loopNodeId}`;
        const set = itemStatusesByExecNode.get(key) ?? new Set<string>();
        set.add(it.status);
        itemStatusesByExecNode.set(key, set);
      }
      // Process ancestors newest-first (ancestorExecutionIds[0] is direct parent)
      for (const ancId of ancestorExecutionIds) {
        for (const nr of ancNodeRuns) {
          if (nr.executionId !== ancId) continue;
          let parsedOut: unknown = undefined;
          if (nr.outputJson) {
            try {
              parsedOut = JSON.parse(nr.outputJson);
            } catch {
              // ignore
            }
          }
          if (!savedParentNodeOutputs.has(nr.nodeId) && parsedOut !== undefined) {
            savedParentNodeOutputs.set(nr.nodeId, parsedOut);
          }
          const itemStatuses = itemStatusesByExecNode.get(`${ancId}::${nr.nodeId}`);
          const hasSuccessItem = Boolean(itemStatuses?.has('success'));
          const hasBadItem = Boolean(itemStatuses?.has('failed') || itemStatuses?.has('stopped'));
          const outNotFailed =
            !parsedOut ||
            typeof parsedOut !== 'object' ||
            (parsedOut as { ok?: unknown }).ok !== false;
          if (
            hasSuccessItem ||
            (nr.status === 'success' && !hasBadItem && outNotFailed)
          ) {
            ancestorSucceededTopNodeIds.add(nr.nodeId);
            if (parsedOut !== undefined) {
              savedParentNodeOutputs.set(nr.nodeId, parsedOut);
            }
          }
        }
      }
    }
    // Analyze Loop scope hierarchy (supports both sequential and nested loops L0 -> L1 -> L2...)
    const loopScopes = analyzeLoopScopes(
      executableNodes.map((n) => ({
        id: n.id,
        type: n.type,
        label: n.data.label,
        config: n.data.config,
      })),
      executableEdges
    );
    const loopScopeMap = new Map(loopScopes.map((s) => [s.loopNodeId, s]));
    const allLoopBodyNodeIds = new Set<string>();
    for (const s of loopScopes) {
      for (const id of s.bodyNodeIds) {
        allLoopBodyNodeIds.add(id);
      }
    }

    // If run_to_node, compute allowed node set (works both top-level and inside loops!)
    const allowedNodeIds =
      summary.mode === 'run_to_node' && summary.targetNodeId
        ? getUpstreamAncestors(execGraph, summary.targetNodeId)
        : new Set(executableNodes.map((n) => n.id));

    // Track cumulative run counts and ACTUAL last output for each body node independently
    const nestedNodeStats = new Map<
      string,
      { count: number; failed: number; lastOutput: unknown }
    >();
    const bumpNestedStat = (nodeId: string, failed: boolean, output: unknown) => {
      const prev = nestedNodeStats.get(nodeId) ?? { count: 0, failed: 0, lastOutput: undefined };
      prev.count += 1;
      if (failed) prev.failed += 1;
      if (output !== undefined) prev.lastOutput = output;
      nestedNodeStats.set(nodeId, prev);
    };

    const MAX_LOOP_DEPTH = 4;

    const executeLoopRecursive = async (
      loopNode: WorkflowNode,
      parentContext: Record<string, unknown>,
      parentFlowOutputs: Map<string, unknown>,
      parentCollectionOutputs: Map<string, CollectionCarry>,
      primarySrcId: string | undefined,
      primarySrcOutput: unknown,
      depth: number,
      parentPathPrefix: string,
      loopStartedAt: string
    ): Promise<{
      items: unknown[];
      total: number;
      completed: number;
      successCount: number;
      failedCount: number;
      autoStoppedReason: string | null;
      aborted: boolean;
    }> => {
      if (depth > MAX_LOOP_DEPTH) {
        throw new Error(`Maximum nested loop depth (${MAX_LOOP_DEPTH}) exceeded at "${loopNode.data.label}"`);
      }

      const cfg = LoopConfigSchema.parse(loopNode.data.config);
      let entries: ItemInputEntry[] = [];

      if (depth === 0 && summary.mode === 'retry_failed' && summary.parentExecutionId) {
        const prevLogs = await ctx.db
          .select()
          .from(executionItemLogs)
          .where(eq(executionItemLogs.executionId, summary.parentExecutionId))
          .all();
        // Strictly match THIS loopNodeId and take the latest attempt per itemIndex
        // (so items retried & succeeded during an in-place paused run are not re-failed).
        const latestByIndex = new Map<number, (typeof prevLogs)[number]>();
        for (const r of prevLogs) {
          if (r.loopNodeId !== loopNode.id) continue;
          const prev = latestByIndex.get(r.itemIndex);
          if (!prev || r.createdAt >= prev.createdAt) {
            latestByIndex.set(r.itemIndex, r);
          }
        }
        const failedOnly = Array.from(latestByIndex.values())
          .filter((r) => r.status === 'failed')
          .sort((a, b) => a.itemIndex - b.itemIndex);

        entries = failedOnly.map((row) => ({
          itemIndex: row.itemIndex,
          item: row.mappedPayloadJson ? JSON.parse(row.mappedPayloadJson) : {},
          originalRow: row.originalRowJson ? JSON.parse(row.originalRowJson) : null,
          priorSteps:
            parentExecutionMode !== 'dry_run' && row.stepsJson
              ? (JSON.parse(row.stepsJson) as ExecutionStepLog[])
              : undefined,
        }));
      } else {
        let rawItems: unknown[] = [];
        let originalRows: Record<string, unknown>[] = [];

        if (cfg.sourceExpression.trim()) {
          const resolved = resolveExpressionValue(cfg.sourceExpression, parentContext);
          if (Array.isArray(resolved)) rawItems = resolved;
        } else {
          rawItems = extractArrayFromOutput(primarySrcOutput);
          if (primarySrcOutput && typeof primarySrcOutput === 'object' && !Array.isArray(primarySrcOutput)) {
            const src = primarySrcOutput as { originalRows?: Record<string, unknown>[] };
            originalRows =
              src.originalRows ??
              (primarySrcId ? nodeOriginalRows[primarySrcId] ?? [] : []);
          }
        }

        entries = rawItems.map((item, idx) => ({
          itemIndex: idx,
          item,
          originalRow:
            originalRows[idx] ??
            (typeof item === 'object' && item !== null
              ? (item as Record<string, unknown>)
              : { value: item }),
        }));

        // Checkpoint Resume: walk full ancestor execution chain and strictly match THIS loopNodeId
        if (depth === 0 && summary.mode === 'resume_incomplete' && ancestorExecutionIds.length > 0) {
          const [prevLogs, patchedLogIds] = await Promise.all([
            ctx.db
              .select()
              .from(executionItemLogs)
              .where(inArray(executionItemLogs.executionId, ancestorExecutionIds))
              .all(),
            getPatchedItemLogIds(ctx, ancestorExecutionIds),
          ]);
          const successRows = prevLogs.filter(
            (r) => r.status === 'success' && r.loopNodeId === loopNode.id
          );
          const doneIndices = new Set(successRows.map((r) => r.itemIndex));

          // For incomplete rows, capture latest prior log (newest ancestor first) to preserve
          // step-level replay and explicit patches made via patch_execution_item(s).
          const ancRank = new Map(ancestorExecutionIds.map((id, i) => [id, i]));
          const latestPriorByIndex = new Map<number, (typeof prevLogs)[number]>();
          for (const r of prevLogs) {
            if (r.loopNodeId !== loopNode.id || doneIndices.has(r.itemIndex)) continue;
            const prev = latestPriorByIndex.get(r.itemIndex);
            if (!prev) {
              latestPriorByIndex.set(r.itemIndex, r);
            } else {
              const rRank = ancRank.get(r.executionId) ?? 9999;
              const pRank = ancRank.get(prev.executionId) ?? 9999;
              if (rRank < pRank || (rRank === pRank && r.createdAt >= prev.createdAt)) {
                latestPriorByIndex.set(r.itemIndex, r);
              }
            }
          }

          const beforeCount = entries.length;
          entries = entries
            .filter((e) => !doneIndices.has(e.itemIndex))
            .map((e) => {
              const prior = latestPriorByIndex.get(e.itemIndex);
              if (!prior) return e;
              const priorSteps =
                parentExecutionMode !== 'dry_run' && prior.stepsJson
                  ? (JSON.parse(prior.stepsJson) as ExecutionStepLog[])
                  : undefined;
              const usePatchedPayload = patchedLogIds.has(prior.id) && prior.mappedPayloadJson;
              return {
                ...e,
                ...(usePatchedPayload ? { item: JSON.parse(prior.mappedPayloadJson!) } : {}),
                ...(priorSteps ? { priorSteps } : {}),
              };
            });
          const skippedNow = beforeCount - entries.length;
          if (skippedNow > 0) {
            summary.skippedCount += skippedNow;
            await ctx.db
              .update(executions)
              .set({ skippedCount: summary.skippedCount })
              .where(eq(executions.id, executionId))
              .run();
          }
        }
      }

      const scope = loopScopeMap.get(loopNode.id);
      const isDebugTargetInThisLoop =
        summary.mode === 'run_to_node' &&
        Boolean(summary.targetNodeId) &&
        Boolean(scope?.bodyNodeIds.includes(summary.targetNodeId!));

      if ((depth === 0 && summary.mode === 'test_first_row') || isDebugTargetInThisLoop) {
        entries = entries.slice(0, 1);
      }

      // Only depth-0 loops own execution-level totalItems (nested loops report sub-item totals in their own output)
      if (depth === 0) {
        summary.totalItems += entries.length;
        await ctx.db
          .update(executions)
          .set({ totalItems: summary.totalItems })
          .where(eq(executions.id, executionId))
          .run();
      }

      const directBodyIds = new Set(scope?.directBodyNodeIds ?? []);
      const bodyNodes = executableNodes.filter(
        (n) => directBodyIds.has(n.id) && allowedNodeIds.has(n.id)
      );
      const bodyEdges = executableEdges.filter(
        (e) =>
          directBodyIds.has(e.source) &&
          directBodyIds.has(e.target) &&
          allowedNodeIds.has(e.source) &&
          allowedNodeIds.has(e.target)
      );
      const orderedBodyNodes = topologicalOrder(bodyNodes, bodyEdges);

      const collectedResults: unknown[] = [];
      let completed = 0;
      let localSuccessCount = 0;
      let localFailedCount = 0;
      let consecutiveErrors = 0;
      let autoStoppedReason: string | null = null;

      const loopPauseActive = depth === 0 && pauseOnErrorEnabled;

      const processOneItem = async (
        entry: ItemInputEntry,
        isInPlaceRetry = false
      ): Promise<ExecutionItemLog | null> => {
        if (signal.aborted || autoStoppedReason) return null;

        // Build map of leading succeeded side-effect steps (HTTP/DB) strictly before the first failed
        // step in priorSteps so retrying a multi-step row (e.g. POST succeeded -> PUT failed)
        // replays POST's saved output instead of firing a duplicate POST!
        const replayablePriorStepsByNodeId = new Map<string, ExecutionStepLog>();
        if (
          depth === 0 &&
          (summary.mode === 'retry_failed' || summary.mode === 'resume_incomplete' || isInPlaceRetry) &&
          entry.priorSteps &&
          entry.priorSteps.length > 0
        ) {
          for (const st of entry.priorSteps) {
            if (!st.ok) break;
            if (st.httpStatus === 0) continue; // Never replay dry-run stub steps
            if (st.componentPath) continue; // Only replay direct loop-body nodes by nodeId
            if (st.nodeType === 'http_request' || st.nodeType === 'db_operation') {
              replayablePriorStepsByNodeId.set(st.nodeId, st);
            }
          }
        }

        const iterPath = `${parentPathPrefix}${depth === 0 ? 'Row' : 'Sub'} ${entry.itemIndex + 1}/${entries.length}`;
        const iterDollarNode: Record<string, unknown> = {
          ...((parentContext.$node as Record<string, unknown> | undefined) ?? {}),
        };
        const iterFlowOutputs = new Map<string, unknown>(parentFlowOutputs);
        const iterCollectionOutputs = new Map<string, CollectionCarry>(parentCollectionOutputs);

        const loopState = {
          item: entry.item,
          index: entry.itemIndex,
          rowNumber: entry.itemIndex + 1,
          total: entries.length,
          originalRow: entry.originalRow,
          depth,
        };
        iterDollarNode[loopNode.id] = loopState;
        iterDollarNode[loopNode.data.label] = loopState;
        iterDollarNode[`#${nodeNumberById[loopNode.id]}`] = loopState;
        iterFlowOutputs.set(loopNode.id, entry.item);
        iterCollectionOutputs.set(loopNode.id, { output: entry.item, sourceNodeId: loopNode.id });

        const iterContext: Record<string, unknown> = {
          ...parentContext,
          $node: iterDollarNode,
          ...(parentContext.loop ? { parentLoop: parentContext.loop } : {}),
          loop: loopState,
          [loopNode.id]: loopState,
          input: entry.item,
          $input: entry.item,
        };

        const recordIterOutput = (
          bNode: WorkflowNode,
          outVal: unknown,
          flowVal: unknown,
          passthroughCollection?: CollectionCarry
        ) => {
          iterContext[bNode.id] = outVal;
          iterDollarNode[bNode.id] = outVal;
          iterDollarNode[bNode.data.label] = outVal;
          iterDollarNode[`#${nodeNumberById[bNode.id]}`] = outVal;
          iterFlowOutputs.set(bNode.id, flowVal);
          if (passthroughCollection) {
            iterCollectionOutputs.set(bNode.id, passthroughCollection);
          } else {
            iterCollectionOutputs.set(bNode.id, { output: outVal, sourceNodeId: bNode.id });
          }
        };

        const iterSkipped = new Set<string>();
        const iterDisabledEdges = new Set<string>();
        const stepLogs: ExecutionStepLog[] = [];
        let lastHttp: Awaited<ReturnType<typeof executeHttpRequestNode>> | null = null;
        let itemFailed = false;
        let itemAborted = false;
        let itemError: string | null = null;
        const iterStarted = Date.now();
        let mergedExtra: Record<string, unknown> = {};

        for (const bNode of orderedBodyNodes) {
          if (signal.aborted) {
            itemAborted = true;
            break;
          }
          if (iterSkipped.has(bNode.id)) continue;

          // Transitive branch pruning: skip if not directly fed by Loop and ALL incoming body edges are skipped/disabled
          const directFromLoop = executableEdges.some(
            (e) => e.source === loopNode.id && e.sourceHandle !== 'done' && e.target === bNode.id
          );
          const incomingInBody = bodyEdges.filter((e) => e.target === bNode.id);
          const activeIncomingInBody = incomingInBody.filter(
            (e) => !iterSkipped.has(e.source) && !iterDisabledEdges.has(e.id)
          );
          if (
            !directFromLoop &&
            incomingInBody.length > 0 &&
            activeIncomingInBody.length === 0
          ) {
            iterSkipped.add(bNode.id);
            continue;
          }

          // Resolve flowing input (`{{input}}` / `{{$input}}`) from immediate active upstream node (handle-aware!)
          const getIterEdgeFlow = (edge: WorkflowGraph['edges'][number]) => {
            if (edge.sourceHandle && iterFlowOutputs.has(`${edge.source}::${edge.sourceHandle}`)) {
              return iterFlowOutputs.get(`${edge.source}::${edge.sourceHandle}`);
            }
            return iterFlowOutputs.get(edge.source);
          };
          const getIterEdgeCollection = (edge: WorkflowGraph['edges'][number]): CollectionCarry | undefined => {
            if (edge.sourceHandle && iterCollectionOutputs.has(`${edge.source}::${edge.sourceHandle}`)) {
              return iterCollectionOutputs.get(`${edge.source}::${edge.sourceHandle}`);
            }
            return iterCollectionOutputs.get(edge.source);
          };
          const activeSrcEdge = activeIncomingInBody[0];
          const activeSrcId = activeSrcEdge?.source ?? (directFromLoop ? loopNode.id : undefined);
          const activeSrcNode = activeSrcId ? nodeById.get(activeSrcId) : undefined;
          const stepInput = activeSrcEdge
            ? getIterEdgeFlow(activeSrcEdge) ?? entry.item
            : activeSrcId !== undefined && iterFlowOutputs.has(activeSrcId)
              ? iterFlowOutputs.get(activeSrcId)
              : entry.item;
          const stepCollection: CollectionCarry | undefined = activeSrcEdge
            ? getIterEdgeCollection(activeSrcEdge)
            : activeSrcId !== undefined
              ? iterCollectionOutputs.get(activeSrcId)
              : undefined;
          iterContext.input = stepInput;
          iterContext.$input = stepInput;
          iterContext.$node = graphDupHelper.scopeDollarNode(bNode.id, iterDollarNode, iterContext);

          // Muted / Disabled Node: bypass cleanly while forwarding stepInput & collection downstream
          if (bNode.data.disabled) {
            recordIterOutput(bNode, stepInput ?? { muted: true }, stepInput, stepCollection);
            bumpNestedStat(bNode.id, false, stepInput ?? { muted: true });
            runRegistry.emit(executionId, {
              type: 'loop:node_step',
              loopNodeId: loopNode.id,
              loopDepth: depth,
              iterationPath: iterPath,
              nodeId: bNode.id,
              nodeType: bNode.type,
              nodeLabel: bNode.data.label,
              itemIndex: entry.itemIndex,
              total: entries.length,
              phase: 'completed',
              status: 'success',
              durationMs: 0,
              dataPreview: 'Muted (bypassed)',
            });
            continue;
          }

          // Pinned Sample Data (DEV/UAT only — NEVER short-circuits PROD!)
          if (bNode.data.pinnedOutput !== undefined && summary.env !== 'PROD') {
            const pinned = bNode.data.pinnedOutput;
            const flowVal = deriveFlowOutput(bNode.type, pinned, { insideLoop: true });
            recordIterOutput(bNode, pinned, flowVal);
            bumpNestedStat(bNode.id, false, pinned);
            runRegistry.emit(executionId, {
              type: 'loop:node_step',
              loopNodeId: loopNode.id,
              loopDepth: depth,
              iterationPath: iterPath,
              nodeId: bNode.id,
              nodeType: bNode.type,
              nodeLabel: bNode.data.label,
              itemIndex: entry.itemIndex,
              total: entries.length,
              phase: 'completed',
              status: 'success',
              durationMs: 0,
              dataPreview: '📌 Pinned Data',
            });
            continue;
          }

          const stepStartedMs = Date.now();
          const currentItemHint = summarizeDataPreview(stepInput ?? entry.item);
          runRegistry.emit(executionId, {
            type: 'loop:node_step',
            loopNodeId: loopNode.id,
            loopDepth: depth,
            iterationPath: iterPath,
            nodeId: bNode.id,
            nodeType: bNode.type,
            nodeLabel: bNode.data.label,
            itemIndex: entry.itemIndex,
            total: entries.length,
            phase: 'started',
            dataPreview: currentItemHint,
          });

          try {
          if (bNode.type === 'loop') {
            // Recursive Nested Loop Execution! Uses collection-flow so If/Switch/Wait & direct Outer->Nested Loop work!
            const childPrimaryId = stepCollection?.sourceNodeId ?? activeSrcId;
            const childPrimaryOut = stepCollection?.output ?? stepInput;
            const childCfg = LoopConfigSchema.parse(bNode.data.config);
            const childRes = await executeLoopRecursive(
              bNode,
              iterContext,
              iterFlowOutputs,
              iterCollectionOutputs,
              childPrimaryId,
              childPrimaryOut,
              depth + 1,
              `${iterPath} › `,
              new Date().toISOString()
            );
            recordIterOutput(bNode, childRes, childRes);
            if (childRes.aborted || signal.aborted) {
              itemAborted = true;
              itemError = 'Execution stopped by user';
              runRegistry.emit(executionId, {
                type: 'loop:node_step',
                loopNodeId: loopNode.id,
                loopDepth: depth,
                iterationPath: iterPath,
                nodeId: bNode.id,
                nodeType: bNode.type,
                nodeLabel: bNode.data.label,
                itemIndex: entry.itemIndex,
                total: entries.length,
                phase: 'completed',
                status: 'failed',
                durationMs: Date.now() - stepStartedMs,
                dataPreview: 'Stopped by user',
                error: itemError,
              });
              break;
            }
            bumpNestedStat(bNode.id, childRes.failedCount > 0 && childRes.successCount === 0, childRes);
            if (childRes.failedCount > 0 && !childCfg.continueOnError) {
              itemFailed = true;
              itemError = `Nested loop "${bNode.data.label}" had ${childRes.failedCount} error(s)`;
            }
            runRegistry.emit(executionId, {
              type: 'loop:node_step',
              loopNodeId: loopNode.id,
              loopDepth: depth,
              iterationPath: iterPath,
              nodeId: bNode.id,
              nodeType: bNode.type,
              nodeLabel: bNode.data.label,
              itemIndex: entry.itemIndex,
              total: entries.length,
              phase: 'completed',
              status: childRes.failedCount > 0 && childRes.successCount === 0 ? 'failed' : 'success',
              durationMs: Date.now() - stepStartedMs,
              dataPreview: `${childRes.completed}/${childRes.total} sub-items (${childRes.successCount} OK)`,
              error: childRes.autoStoppedReason,
            });
          } else if (bNode.type === 'http_request') {
            const priorHttpStep = replayablePriorStepsByNodeId.get(bNode.id);
            if (priorHttpStep) {
              const replayedHeaders = priorHttpStep.responseHeaders ?? {};
              const replayedHttpOut = {
                ok: true,
                status: priorHttpStep.httpStatus,
                body: priorHttpStep.responseBody,
                headers: replayedHeaders,
                durationMs: 0,
                url: priorHttpStep.requestUrl ?? '',
                method: priorHttpStep.httpMethod ?? 'GET',
                error: null,
                _replayedFromStep: true,
              };
              recordIterOutput(bNode, replayedHttpOut, replayedHttpOut);
              lastHttp = {
                ok: true,
                status: priorHttpStep.httpStatus,
                body: priorHttpStep.responseBody,
                headers: replayedHeaders,
                durationMs: 0,
                method: priorHttpStep.httpMethod ?? 'GET',
                url: priorHttpStep.requestUrl ?? '',
                maskedHeaders: priorHttpStep.maskedHeaders ?? {},
                requestBody: priorHttpStep.requestBody,
                errorMessage: null,
              };
              stepLogs.push({
                ...priorHttpStep,
                durationMs: 0,
                replayed: true,
              });
              bumpNestedStat(bNode.id, false, replayedHttpOut);
              runRegistry.emit(executionId, {
                type: 'loop:node_step',
                loopNodeId: loopNode.id,
                loopDepth: depth,
                iterationPath: iterPath,
                nodeId: bNode.id,
                nodeType: bNode.type,
                nodeLabel: bNode.data.label,
                itemIndex: entry.itemIndex,
                total: entries.length,
                phase: 'completed',
                status: 'success',
                durationMs: 0,
                dataPreview: `Replayed ${priorHttpStep.httpMethod ?? 'HTTP'} ${priorHttpStep.httpStatus ?? 200} (skipped duplicate)`,
              });
              continue;
            }
            const res = await executeHttpRequestNode(
              ctx,
              bNode,
              summary.env,
              iterContext,
              signal,
              summary.mode === 'dry_run'
            );
            const httpOut = {
              ok: res.ok,
              status: res.status,
              body: res.body,
              headers: res.headers,
              durationMs: res.durationMs,
              url: res.url,
              method: res.method,
              error: res.errorMessage,
            };
            recordIterOutput(bNode, httpOut, httpOut);
            lastHttp = res;
            stepLogs.push({
              nodeId: bNode.id,
              nodeLabel: bNode.data.label,
              nodeType: bNode.type,
              ok: res.ok,
              httpMethod: res.method,
              requestUrl: res.url,
              maskedHeaders: res.maskedHeaders,
              requestBody: res.requestBody ?? null,
              httpStatus: res.status,
              responseBody: res.body ?? null,
              responseHeaders: res.headers,
              errorMessage: res.errorMessage,
              durationMs: res.durationMs,
            });
            if (!res.ok) {
              if (signal.aborted) {
                itemAborted = true;
                itemError = 'Execution stopped by user';
              } else {
                itemFailed = true;
                itemError = res.errorMessage ?? `HTTP ${res.status ?? 'ERROR'}`;
              }
            }
            bumpNestedStat(bNode.id, !res.ok && !signal.aborted, httpOut);
            runRegistry.emit(executionId, {
              type: 'loop:node_step',
              loopNodeId: loopNode.id,
              loopDepth: depth,
              iterationPath: iterPath,
              nodeId: bNode.id,
              nodeType: bNode.type,
              nodeLabel: bNode.data.label,
              itemIndex: entry.itemIndex,
              total: entries.length,
              phase: 'completed',
              status: res.ok ? 'success' : 'failed',
              durationMs: res.durationMs,
              dataPreview: signal.aborted
                ? 'Stopped by user'
                : summary.mode === 'dry_run'
                  ? `DRY-RUN ${res.method} ${res.url}`
                  : `${res.method} ${res.status ?? 'ERR'}${currentItemHint ? ` · ${currentItemHint}` : ''}`,
              error: res.errorMessage,
            });
            if (signal.aborted) {
              itemAborted = true;
              break;
            }
          } else if (bNode.type === 'if_condition') {
            const ifCfg = IfConditionConfigSchema.parse(bNode.data.config);
            const passed = evaluateIfCondition(ifCfg, iterContext);
            const branch: 'true' | 'false' = passed ? 'true' : 'false';
            const ifOut = { passed, branch };
            recordIterOutput(bNode, ifOut, stepInput, stepCollection);
            const disabledHandle = passed ? 'false' : 'true';
            for (const e of bodyEdges) {
              if (e.source === bNode.id && e.sourceHandle === disabledHandle) {
                iterDisabledEdges.add(e.id);
              }
            }
            bumpNestedStat(bNode.id, false, ifOut);
            runRegistry.emit(executionId, {
              type: 'loop:node_step',
              loopNodeId: loopNode.id,
              loopDepth: depth,
              iterationPath: iterPath,
              nodeId: bNode.id,
              nodeType: bNode.type,
              nodeLabel: bNode.data.label,
              itemIndex: entry.itemIndex,
              total: entries.length,
              phase: 'completed',
              status: 'success',
              branch,
              durationMs: Date.now() - stepStartedMs,
              dataPreview: `Branch: ${branch.toUpperCase()}`,
            });
          } else if (bNode.type === 'switch') {
            const swCfg = SwitchConfigSchema.parse(bNode.data.config);
            const swRes = evaluateSwitchNode(swCfg, iterContext);
            recordIterOutput(bNode, swRes, stepInput, stepCollection);
            for (const e of bodyEdges) {
              if (e.source === bNode.id && (e.sourceHandle || 'default') !== swRes.matchedHandle) {
                iterDisabledEdges.add(e.id);
              }
            }
            bumpNestedStat(bNode.id, false, swRes);
            runRegistry.emit(executionId, {
              type: 'loop:node_step',
              loopNodeId: loopNode.id,
              loopDepth: depth,
              iterationPath: iterPath,
              nodeId: bNode.id,
              nodeType: bNode.type,
              nodeLabel: bNode.data.label,
              itemIndex: entry.itemIndex,
              total: entries.length,
              phase: 'completed',
              status: 'success',
              durationMs: Date.now() - stepStartedMs,
              dataPreview: `Route: ${swRes.matchedLabel}`,
            });
          } else if (bNode.type === 'set_fields') {
            const sfCfg = SetFieldsConfigSchema.parse(bNode.data.config);
            const sfOut = applySetFields(sfCfg, stepInput, iterContext);
            recordIterOutput(bNode, sfOut, sfOut);
            bumpNestedStat(bNode.id, false, sfOut);
            runRegistry.emit(executionId, {
              type: 'loop:node_step',
              loopNodeId: loopNode.id,
              loopDepth: depth,
              iterationPath: iterPath,
              nodeId: bNode.id,
              nodeType: bNode.type,
              nodeLabel: bNode.data.label,
              itemIndex: entry.itemIndex,
              total: entries.length,
              phase: 'completed',
              status: 'success',
              durationMs: Date.now() - stepStartedMs,
              dataPreview: summarizeDataPreview(sfOut),
            });
          } else if (bNode.type === 'wait') {
            const wCfg = WaitConfigSchema.parse(bNode.data.config);
            const waitMs = summary.mode === 'dry_run' ? 0 : wCfg.delayMs;
            if (waitMs > 0) await sleep(waitMs, signal);
            if (signal.aborted) {
              itemAborted = true;
              itemError = 'Execution stopped by user';
              runRegistry.emit(executionId, {
                type: 'loop:node_step',
                loopNodeId: loopNode.id,
                loopDepth: depth,
                iterationPath: iterPath,
                nodeId: bNode.id,
                nodeType: bNode.type,
                nodeLabel: bNode.data.label,
                itemIndex: entry.itemIndex,
                total: entries.length,
                phase: 'completed',
                status: 'failed',
                durationMs: Date.now() - stepStartedMs,
                dataPreview: 'Stopped during wait',
                error: itemError,
              });
              break;
            }
            const waitOut = { waitedMs: waitMs, note: wCfg.note };
            recordIterOutput(bNode, waitOut, stepInput, stepCollection);
            bumpNestedStat(bNode.id, false, waitOut);
            runRegistry.emit(executionId, {
              type: 'loop:node_step',
              loopNodeId: loopNode.id,
              loopDepth: depth,
              iterationPath: iterPath,
              nodeId: bNode.id,
              nodeType: bNode.type,
              nodeLabel: bNode.data.label,
              itemIndex: entry.itemIndex,
              total: entries.length,
              phase: 'completed',
              status: 'success',
              durationMs: Date.now() - stepStartedMs,
              dataPreview: `Waited ${waitMs}ms`,
            });
          } else if (bNode.type === 'field_mapper') {
            const fmCfg = FieldMapperConfigSchema.parse(bNode.data.config);
            let rowObj: Record<string, unknown> = {};
            if (
              activeSrcNode?.type === 'http_request' &&
              stepInput &&
              typeof stepInput === 'object' &&
              'body' in (stepInput as Record<string, unknown>) &&
              (stepInput as { body?: unknown }).body &&
              typeof (stepInput as { body?: unknown }).body === 'object' &&
              !Array.isArray((stepInput as { body?: unknown }).body)
            ) {
              rowObj = (stepInput as { body: Record<string, unknown> }).body;
            } else if (stepInput && typeof stepInput === 'object' && !Array.isArray(stepInput)) {
              rowObj = stepInput as Record<string, unknown>;
            } else if (typeof entry.item === 'object' && entry.item !== null && !Array.isArray(entry.item)) {
              rowObj = entry.item as Record<string, unknown>;
            }
            const mapped = applyFieldMappings([rowObj], fmCfg);
            const mappedItem = mapped.items[0] ?? {};
            const fmOut = {
              ...mappedItem,
              item: mappedItem,
              items: mapped.items,
            };
            recordIterOutput(bNode, fmOut, mappedItem);
            bumpNestedStat(bNode.id, false, fmOut);
            runRegistry.emit(executionId, {
              type: 'loop:node_step',
              loopNodeId: loopNode.id,
              loopDepth: depth,
              iterationPath: iterPath,
              nodeId: bNode.id,
              nodeType: bNode.type,
              nodeLabel: bNode.data.label,
              itemIndex: entry.itemIndex,
              total: entries.length,
              phase: 'completed',
              status: 'success',
              durationMs: Date.now() - stepStartedMs,
              dataPreview: summarizeDataPreview(mappedItem),
            });
          } else if (bNode.type === 'sql_query') {
            const sqlCfg = SqlQueryConfigSchema.parse(bNode.data.config);
            try {
              const rowsArr = extractArrayFromOutput(stepInput);
              const srcRows: Record<string, unknown>[] =
                rowsArr.length > 0
                  ? rowsArr.map((r) =>
                      r && typeof r === 'object' && !Array.isArray(r)
                        ? (r as Record<string, unknown>)
                        : { value: r }
                    )
                  : stepInput && typeof stepInput === 'object' && !Array.isArray(stepInput)
                    ? [stepInput as Record<string, unknown>]
                    : [];
              const firstPort = sqlCfg.inputPorts[0];
              const alias = firstPort?.alias || 'requests';
              const cols = Array.from(new Set(srcRows.slice(0, 10).flatMap((r) => Object.keys(r))));
              const sqlRes = await runSandboxedSqlQuery({
                sql: sqlCfg.sql,
                tables: [
                  {
                    portId: firstPort?.id || 'in',
                    alias,
                    label: firstPort?.label || alias,
                    columns: cols,
                    rows: srcRows,
                    joinKeyColumn: firstPort?.joinKeyColumn,
                  },
                ],
                dialect: sqlCfg.dialect,
                parseJsonColumns: sqlCfg.parseJsonColumns,
                omitNullFields: sqlCfg.omitNullFields,
                timeoutMs: sqlCfg.timeoutMs,
                maxRows: sqlCfg.maxRows,
                signal,
              });
              const firstRow = sqlRes.items[0];
              const sqlOut = {
                ...(firstRow ?? {}),
                item: firstRow,
                items: sqlRes.items,
                rows: sqlRes.items,
                columns: sqlRes.columns,
                rowCount: sqlRes.rowCount,
                durationMs: sqlRes.durationMs,
                dialect: sqlRes.dialect,
              };
              recordIterOutput(bNode, sqlOut, firstRow ?? sqlOut);
              bumpNestedStat(bNode.id, false, sqlOut);
              runRegistry.emit(executionId, {
                type: 'loop:node_step',
                loopNodeId: loopNode.id,
                loopDepth: depth,
                iterationPath: iterPath,
                nodeId: bNode.id,
                nodeType: bNode.type,
                nodeLabel: bNode.data.label,
                itemIndex: entry.itemIndex,
                total: entries.length,
                phase: 'completed',
                status: 'success',
                durationMs: Date.now() - stepStartedMs,
                dataPreview: summarizeDataPreview(firstRow ?? sqlOut),
              });
            } catch (sqlErr) {
              if (signal.aborted) {
                itemAborted = true;
                itemError = 'Execution stopped by user';
                break;
              }
              const errMsg = sqlErr instanceof Error ? sqlErr.message : String(sqlErr);
              const errOut = { error: errMsg, items: [], rows: [], rowCount: 0 };
              recordIterOutput(bNode, errOut, errOut);
              stepLogs.push({
                nodeId: bNode.id,
                nodeLabel: bNode.data.label,
                nodeType: bNode.type,
                ok: false,
                httpMethod: null,
                requestUrl: null,
                maskedHeaders: null,
                requestBody: null,
                httpStatus: null,
                responseBody: null,
                errorMessage: errMsg,
                durationMs: Date.now() - stepStartedMs,
              });
              bumpNestedStat(bNode.id, true, errOut);
              runRegistry.emit(executionId, {
                type: 'loop:node_step',
                loopNodeId: loopNode.id,
                loopDepth: depth,
                iterationPath: iterPath,
                nodeId: bNode.id,
                nodeType: bNode.type,
                nodeLabel: bNode.data.label,
                itemIndex: entry.itemIndex,
                total: entries.length,
                phase: 'completed',
                status: 'failed',
                durationMs: Date.now() - stepStartedMs,
                error: errMsg,
              });
              itemFailed = true;
              itemError = errMsg;
              break;
            }
          } else if (bNode.type === 'code') {
            const codeCfg = CodeNodeConfigSchema.parse(bNode.data.config);
            try {
              const codeRes = await runUserCode({
                language: codeCfg.language,
                mode: 'per_item',
                singleItemMode: true,
                code: codeCfg.code,
                timeoutMs: codeCfg.timeoutMs,
                item: stepInput,
                index: entry.itemIndex,
                originalRow: entry.originalRow,
                nodes: iterContext,
                context: iterContext,
                signal,
              });
              const resObj =
                codeRes.result !== null &&
                typeof codeRes.result === 'object' &&
                !Array.isArray(codeRes.result)
                  ? (codeRes.result as Record<string, unknown>)
                  : {};
              const codeOut = {
                ...resObj,
                item: codeRes.result,
                result: codeRes.result,
                logs: codeRes.logs,
              };
              recordIterOutput(bNode, codeOut, codeRes.result);
              bumpNestedStat(bNode.id, false, codeOut);
              runRegistry.emit(executionId, {
                type: 'loop:node_step',
                loopNodeId: loopNode.id,
                loopDepth: depth,
                iterationPath: iterPath,
                nodeId: bNode.id,
                nodeType: bNode.type,
                nodeLabel: bNode.data.label,
                itemIndex: entry.itemIndex,
                total: entries.length,
                phase: 'completed',
                status: 'success',
                durationMs: codeRes.durationMs,
                dataPreview: summarizeDataPreview(codeRes.result),
              });
            } catch (codeErr) {
              if (signal.aborted) {
                itemAborted = true;
                itemError = 'Execution stopped by user';
                break;
              }
              itemFailed = true;
              itemError = codeErr instanceof Error ? codeErr.message : String(codeErr);
              stepLogs.push({
                nodeId: bNode.id,
                nodeLabel: bNode.data.label,
                nodeType: bNode.type,
                ok: false,
                httpMethod: null,
                requestUrl: null,
                maskedHeaders: null,
                requestBody: null,
                httpStatus: null,
                responseBody: null,
                errorMessage: itemError,
                durationMs: Date.now() - stepStartedMs,
              });
              bumpNestedStat(bNode.id, true, { error: itemError });
              runRegistry.emit(executionId, {
                type: 'loop:node_step',
                loopNodeId: loopNode.id,
                loopDepth: depth,
                iterationPath: iterPath,
                nodeId: bNode.id,
                nodeType: bNode.type,
                nodeLabel: bNode.data.label,
                itemIndex: entry.itemIndex,
                total: entries.length,
                phase: 'completed',
                status: 'failed',
                durationMs: Date.now() - stepStartedMs,
                error: itemError,
              });
              break;
            }
          } else if (bNode.type === 'db_operation') {
            const priorDbStep = replayablePriorStepsByNodeId.get(bNode.id);
            if (priorDbStep) {
              const rows = Array.isArray(priorDbStep.responseBody)
                ? (priorDbStep.responseBody as Record<string, unknown>[])
                : [];
              const reqObj =
                priorDbStep.requestBody && typeof priorDbStep.requestBody === 'object'
                  ? (priorDbStep.requestBody as { params?: unknown[] })
                  : null;
              const replayedDbOut = {
                ok: true,
                dialect: priorDbStep.dbDialect ?? 'sqlite',
                operation: priorDbStep.dbOperation ?? 'select',
                table: priorDbStep.dbTable ?? '',
                sql: priorDbStep.sql ?? '',
                params: Array.isArray(reqObj?.params) ? reqObj.params : [],
                rows,
                rowCount: rows.length,
                affectedRows: priorDbStep.affectedRows ?? 0,
                durationMs: 0,
                error: null,
                _replayedFromStep: true,
              };
              recordIterOutput(bNode, replayedDbOut, replayedDbOut);
              stepLogs.push({
                ...priorDbStep,
                durationMs: 0,
                replayed: true,
              });
              bumpNestedStat(bNode.id, false, replayedDbOut);
              runRegistry.emit(executionId, {
                type: 'loop:node_step',
                loopNodeId: loopNode.id,
                loopDepth: depth,
                iterationPath: iterPath,
                nodeId: bNode.id,
                nodeType: bNode.type,
                nodeLabel: bNode.data.label,
                itemIndex: entry.itemIndex,
                total: entries.length,
                phase: 'completed',
                status: 'success',
                durationMs: 0,
                dataPreview: `Replayed DB ${(priorDbStep.dbOperation ?? 'SQL').toUpperCase()} ${priorDbStep.dbTable ?? ''} (skipped duplicate)`,
              });
              continue;
            }
            const dbOut = await executeDbOperationNode(
              ctx,
              bNode,
              summary.env,
              iterContext,
              signal,
              summary.mode === 'dry_run',
              confirmProd
            );
            recordIterOutput(bNode, dbOut, dbOut);
            stepLogs.push(dbOutToStepLog(bNode, dbOut));
            if (!dbOut.ok) {
              if (signal.aborted) {
                itemAborted = true;
                itemError = 'Execution stopped by user';
              } else {
                itemFailed = true;
                itemError = dbOut.error ?? 'Database operation failed';
              }
            }
            bumpNestedStat(bNode.id, !dbOut.ok && !signal.aborted, dbOut);
            runRegistry.emit(executionId, {
              type: 'loop:node_step',
              loopNodeId: loopNode.id,
              loopDepth: depth,
              iterationPath: iterPath,
              nodeId: bNode.id,
              nodeType: bNode.type,
              nodeLabel: bNode.data.label,
              itemIndex: entry.itemIndex,
              total: entries.length,
              phase: 'completed',
              status: dbOut.ok ? 'success' : 'failed',
              durationMs: dbOut.durationMs,
              dataPreview: signal.aborted
                ? 'Stopped by user'
                : summary.mode === 'dry_run'
                  ? `DRY-RUN DB ${dbOut.operation.toUpperCase()} ${dbOut.table}`
                  : `DB ${dbOut.operation.toUpperCase()} ${dbOut.table} · ${
                      dbOut.operation === 'select'
                        ? `${dbOut.rowCount} row(s)`
                        : `${dbOut.affectedRows} affected`
                    }`,
              error: dbOut.error,
            });
            if (signal.aborted) {
              itemAborted = true;
              break;
            }
          } else if (bNode.type === 'custom_node') {
            const instCfg = CustomNodeInstanceConfigSchema.parse(bNode.data.config);
            try {
              const def = await getCustomNodeById(ctx, instCfg.customNodeId);
              if (!def) {
                throw new Error(`Custom node "${instCfg.customNodeId}" not found`);
              }
              const resolvedParams = resolveCustomNodeParams(
                def.paramsSchema,
                instCfg.params ?? {},
                iterContext
              );

              if (def.kind === 'composite') {
                const portInputs: Record<string, unknown> = {};
                for (const e of activeIncomingInBody) {
                  const pId = e.targetHandle || def.inputPorts[0]?.id || 'in';
                  portInputs[pId] = getIterEdgeFlow(e);
                }
                const defaultInPort = def.inputPorts[0]?.id || 'in';
                if (!(defaultInPort in portInputs)) {
                  portInputs[defaultInPort] = stepInput;
                }

                const compRes = await executeCompositeComponentNode(ctx, def, {
                  env: summary.env,
                  dryRun: summary.mode === 'dry_run',
                  confirmProd,
                  signal,
                  inputValue: portInputs[defaultInPort] ?? stepInput,
                  portInputs,
                  resolvedParams,
                  originalRow: entry.originalRow,
                  componentPath: bNode.data.label,
                  visitedComponentIds: new Set(),
                  depth: 0,
                });

                stepLogs.push(...compRes.steps);
                const compOut = {
                  ...(compRes.primaryOutput &&
                  typeof compRes.primaryOutput === 'object' &&
                  !Array.isArray(compRes.primaryOutput)
                    ? (compRes.primaryOutput as Record<string, unknown>)
                    : {}),
                  ...compRes,
                };
                recordIterOutput(bNode, compOut, compRes.primaryOutput);
                for (const [pId, pVal] of Object.entries(compRes.portOutputs)) {
                  iterFlowOutputs.set(`${bNode.id}::${pId}`, pVal);
                  iterCollectionOutputs.set(`${bNode.id}::${pId}`, {
                    output: pVal,
                    sourceNodeId: bNode.id,
                  });
                }
                if (compRes.aborted || signal.aborted) {
                  itemAborted = true;
                  itemError = 'Execution stopped by user';
                  runRegistry.emit(executionId, {
                    type: 'loop:node_step',
                    loopNodeId: loopNode.id,
                    loopDepth: depth,
                    iterationPath: iterPath,
                    nodeId: bNode.id,
                    nodeType: bNode.type,
                    nodeLabel: bNode.data.label,
                    itemIndex: entry.itemIndex,
                    total: entries.length,
                    phase: 'completed',
                    status: 'failed',
                    durationMs: compRes.durationMs,
                    dataPreview: 'Stopped by user',
                    error: itemError,
                  });
                  break;
                }
                // Multi-port branch pruning for outgoing edges of this Composite Component
                for (const e of bodyEdges) {
                  if (
                    e.source === bNode.id &&
                    e.sourceHandle &&
                    !compRes.activePorts.includes(e.sourceHandle)
                  ) {
                    iterDisabledEdges.add(e.id);
                  }
                }
                const hasErrorPortHandler = bodyEdges.some(
                  (e) => e.source === bNode.id && e.sourceHandle === 'error'
                );
                if (!compRes.ok && !hasErrorPortHandler) {
                  itemFailed = true;
                  itemError = compRes.error ?? `Component "${def.name}" failed`;
                }
                bumpNestedStat(bNode.id, !compRes.ok && !hasErrorPortHandler, compOut);
                runRegistry.emit(executionId, {
                  type: 'loop:node_step',
                  loopNodeId: loopNode.id,
                  loopDepth: depth,
                  iterationPath: iterPath,
                  nodeId: bNode.id,
                  nodeType: bNode.type,
                  nodeLabel: bNode.data.label,
                  itemIndex: entry.itemIndex,
                  total: entries.length,
                  phase: 'completed',
                  status: compRes.ok || hasErrorPortHandler ? 'success' : 'failed',
                  durationMs: compRes.durationMs,
                  dataPreview: `Ports: [${compRes.activePorts.join(', ')}] · ${compRes.stepsCount} step(s)`,
                  error: compRes.error,
                });
              } else {
                const codeRes = await runUserCode({
                  language: def.language,
                  mode: 'per_item',
                  singleItemMode: true,
                  code: def.code,
                  timeoutMs: def.timeoutMs,
                  item: stepInput,
                  index: entry.itemIndex,
                  originalRow: entry.originalRow,
                  params: resolvedParams,
                  nodes: iterContext,
                  context: iterContext,
                  signal,
                });
                const resObj =
                  codeRes.result !== null &&
                  typeof codeRes.result === 'object' &&
                  !Array.isArray(codeRes.result)
                    ? (codeRes.result as Record<string, unknown>)
                    : {};
                const customOut = {
                  ...resObj,
                  item: codeRes.result,
                  result: codeRes.result,
                  logs: codeRes.logs,
                };
                recordIterOutput(bNode, customOut, codeRes.result);
                bumpNestedStat(bNode.id, false, customOut);
                runRegistry.emit(executionId, {
                  type: 'loop:node_step',
                  loopNodeId: loopNode.id,
                  loopDepth: depth,
                  iterationPath: iterPath,
                  nodeId: bNode.id,
                  nodeType: bNode.type,
                  nodeLabel: bNode.data.label,
                  itemIndex: entry.itemIndex,
                  total: entries.length,
                  phase: 'completed',
                  status: 'success',
                  durationMs: codeRes.durationMs,
                  dataPreview: summarizeDataPreview(codeRes.result),
                });
              }
            } catch (codeErr) {
              if (signal.aborted) {
                itemAborted = true;
                itemError = 'Execution stopped by user';
                break;
              }
              itemFailed = true;
              itemError = codeErr instanceof Error ? codeErr.message : String(codeErr);
              stepLogs.push({
                nodeId: bNode.id,
                nodeLabel: bNode.data.label,
                nodeType: bNode.type,
                ok: false,
                httpMethod: null,
                requestUrl: null,
                maskedHeaders: null,
                requestBody: null,
                httpStatus: null,
                responseBody: null,
                errorMessage: itemError,
                durationMs: Date.now() - stepStartedMs,
              });
              bumpNestedStat(bNode.id, true, { error: itemError });
              runRegistry.emit(executionId, {
                type: 'loop:node_step',
                loopNodeId: loopNode.id,
                loopDepth: depth,
                iterationPath: iterPath,
                nodeId: bNode.id,
                nodeType: bNode.type,
                nodeLabel: bNode.data.label,
                itemIndex: entry.itemIndex,
                total: entries.length,
                phase: 'completed',
                status: 'failed',
                durationMs: Date.now() - stepStartedMs,
                error: itemError,
              });
              break;
            }
          } else if (bNode.type === 'merge') {
            const mCfg = MergeConfigSchema.parse(bNode.data.config);
            const extra: Record<string, unknown> = {};
            for (const ef of mCfg.extraFields) {
              if (ef.key.trim()) {
                extra[ef.key.trim()] = resolveTemplatePreservingType(ef.expression, iterContext);
              }
            }
            mergedExtra = extra;
            const mergeOut = {
              ...(mCfg.includeOriginalRow && entry.originalRow ? entry.originalRow : {}),
              ...extra,
              status: itemFailed ? 'failed' : 'success',
              httpStatus: lastHttp?.status ?? null,
            };
            recordIterOutput(bNode, mergeOut, mergeOut);
            bumpNestedStat(bNode.id, itemFailed, mergeOut);
            runRegistry.emit(executionId, {
              type: 'loop:node_step',
              loopNodeId: loopNode.id,
              loopDepth: depth,
              iterationPath: iterPath,
              nodeId: bNode.id,
              nodeType: bNode.type,
              nodeLabel: bNode.data.label,
              itemIndex: entry.itemIndex,
              total: entries.length,
              phase: 'completed',
              status: itemFailed ? 'failed' : 'success',
              durationMs: Date.now() - stepStartedMs,
              dataPreview: `Collected (${itemFailed ? 'FAIL' : 'OK'})`,
            });
          } else if (bNode.type === 'manual_form') {
            const mfCfg = ManualFormConfigSchema.parse(bNode.data.config);
            let record: Record<string, unknown> = {};
            if (mfCfg.mode === 'json') {
              record = JSON.parse(mfCfg.rawJson || '{}') as Record<string, unknown>;
            } else {
              for (const f of mfCfg.fields) {
                if (!f.name.trim()) continue;
                if (f.type === 'number') record[f.name] = f.value === '' ? null : Number(f.value);
                else if (f.type === 'boolean') record[f.name] = f.value.toLowerCase() === 'true';
                else record[f.name] = f.value;
              }
            }
            const mfOut = { ...record, item: record, items: [record], rows: [record] };
            recordIterOutput(bNode, mfOut, record);
            bumpNestedStat(bNode.id, false, mfOut);
            runRegistry.emit(executionId, {
              type: 'loop:node_step',
              loopNodeId: loopNode.id,
              loopDepth: depth,
              iterationPath: iterPath,
              nodeId: bNode.id,
              nodeType: bNode.type,
              nodeLabel: bNode.data.label,
              itemIndex: entry.itemIndex,
              total: entries.length,
              phase: 'completed',
              status: 'success',
              durationMs: Date.now() - stepStartedMs,
              dataPreview: summarizeDataPreview(record),
            });
          } else {
            throw new Error(
              `Node type "${bNode.type}" ("${bNode.data.label}") is not supported inside a Loop body. Place "${bNode.type}" outside the loop (e.g. after the Loop's "done" output).`
            );
          }
          } catch (bodyErr) {
            if (signal.aborted) {
              itemAborted = true;
              itemError = 'Execution stopped by user';
              runRegistry.emit(executionId, {
                type: 'loop:node_step',
                loopNodeId: loopNode.id,
                loopDepth: depth,
                iterationPath: iterPath,
                nodeId: bNode.id,
                nodeType: bNode.type,
                nodeLabel: bNode.data.label,
                itemIndex: entry.itemIndex,
                total: entries.length,
                phase: 'completed',
                status: 'failed',
                durationMs: Date.now() - stepStartedMs,
                dataPreview: 'Stopped by user',
                error: itemError,
              });
              break;
            }
            const errMsg = bodyErr instanceof Error ? bodyErr.message : String(bodyErr);
            itemFailed = true;
            itemError = errMsg;
            stepLogs.push({
              nodeId: bNode.id,
              nodeLabel: bNode.data.label,
              nodeType: bNode.type,
              ok: false,
              httpMethod: null,
              requestUrl: null,
              maskedHeaders: null,
              requestBody: null,
              httpStatus: null,
              responseBody: null,
              errorMessage: errMsg,
              durationMs: Date.now() - stepStartedMs,
            });
            bumpNestedStat(bNode.id, true, { error: errMsg });
            runRegistry.emit(executionId, {
              type: 'loop:node_step',
              loopNodeId: loopNode.id,
              loopDepth: depth,
              iterationPath: iterPath,
              nodeId: bNode.id,
              nodeType: bNode.type,
              nodeLabel: bNode.data.label,
              itemIndex: entry.itemIndex,
              total: entries.length,
              phase: 'completed',
              status: 'failed',
              durationMs: Date.now() - stepStartedMs,
              error: errMsg,
            });
            break;
          }
        }

        const durationMs = Math.max(lastHttp?.durationMs ?? 0, Date.now() - iterStarted);
        const lastStep = stepLogs.length > 0 ? stepLogs[stepLogs.length - 1] : null;
        const itemStatus: ItemStatus =
          itemAborted || signal.aborted ? 'stopped' : itemFailed ? 'failed' : 'success';
        const finalErrorMessage =
          itemStatus === 'stopped' ? (itemError ?? 'Execution stopped by user') : itemError;

        const itemLog: ExecutionItemLog = {
          id: `item_${nanoid(12)}`,
          executionId,
          loopNodeId: loopNode.id,
          itemIndex: entry.itemIndex,
          status: itemStatus,
          originalRow: entry.originalRow,
          mappedPayload: entry.item,
          httpMethod: lastHttp?.method ?? lastStep?.httpMethod ?? null,
          requestUrl: lastHttp?.url ?? lastStep?.requestUrl ?? null,
          maskedHeaders: lastHttp?.maskedHeaders ?? lastStep?.maskedHeaders ?? null,
          requestBody: lastHttp?.requestBody ?? lastStep?.requestBody ?? entry.item,
          httpStatus: lastHttp?.status ?? lastStep?.httpStatus ?? null,
          responseBody: lastHttp?.body ?? lastStep?.responseBody ?? null,
          errorMessage: finalErrorMessage,
          durationMs,
          steps: stepLogs.length > 0 ? stepLogs : undefined,
          createdAt: new Date().toISOString(),
        };

        await insertItemLog(ctx, itemLog);
        allItemLogs.push(itemLog);
        if (isInPlaceRetry) {
          const prevCollectedIdx = collectedResults.findIndex(
            (r) =>
              r &&
              typeof r === 'object' &&
              (r as { itemIndex?: number }).itemIndex === entry.itemIndex
          );
          if (prevCollectedIdx >= 0) {
            collectedResults[prevCollectedIdx] = { ...itemLog, extra: mergedExtra };
          } else {
            collectedResults.push({ ...itemLog, extra: mergedExtra });
          }
        } else {
          collectedResults.push({
            ...itemLog,
            extra: mergedExtra,
          });
        }

        if (isInPlaceRetry) {
          if (itemStatus === 'success') {
            localSuccessCount += 1;
            localFailedCount = Math.max(0, localFailedCount - 1);
            if (depth === 0) {
              summary.successCount += 1;
              summary.failedCount = Math.max(0, summary.failedCount - 1);
            }
            consecutiveErrors = 0;
          }
        } else if (itemStatus === 'failed') {
          completed += 1;
          localFailedCount += 1;
          if (depth === 0) summary.failedCount += 1;
          consecutiveErrors += 1;
          if (
            !loopPauseActive &&
            cfg.stopOnConsecutiveErrors > 0 &&
            consecutiveErrors >= cfg.stopOnConsecutiveErrors
          ) {
            autoStoppedReason = `Auto-stopped after ${consecutiveErrors} consecutive errors`;
          }
        } else if (itemStatus === 'success') {
          completed += 1;
          localSuccessCount += 1;
          if (depth === 0) summary.successCount += 1;
          consecutiveErrors = 0;
        }

        runRegistry.emit(executionId, { type: 'item:logged', item: itemLog, loopDepth: depth });
        runRegistry.emit(executionId, {
          type: 'loop:progress',
          loopNodeId: loopNode.id,
          loopDepth: depth,
          completed,
          total: entries.length,
          successCount: depth === 0 ? summary.successCount : localSuccessCount,
          failedCount: depth === 0 ? summary.failedCount : localFailedCount,
        });

        return itemLog;
      };

      let pendingPausedFailedLogs: ExecutionItemLog[] = [];

      const runPauseCycle = async (): Promise<'resume' | 'stop'> => {
        while (pendingPausedFailedLogs.length > 0 && !signal.aborted) {
          const failedSnap = [...pendingPausedFailedLogs];
          const reason =
            failedSnap.length === 1
              ? `Paused on error at row #${failedSnap[0].itemIndex + 1}: ${failedSnap[0].errorMessage ?? 'Item failed'}`
              : `Paused after ${failedSnap.length} failed item(s) (latest row #${failedSnap[failedSnap.length - 1].itemIndex + 1})`;
          summary.status = 'paused';
          summary.error = reason;
          await ctx.db
            .update(executions)
            .set({
              status: 'paused',
              error: reason,
              totalItems: summary.totalItems,
              successCount: summary.successCount,
              failedCount: summary.failedCount,
              skippedCount: summary.skippedCount,
            })
            .where(eq(executions.id, executionId))
            .run();
          runRegistry.emit(executionId, {
            type: 'execution:paused',
            execution: { ...summary },
            reason,
          });

          const decision = await runRegistry.waitForPauseDecision(executionId, pauseTimeoutMs);
          if (decision.action === 'stop' || signal.aborted) {
            summary.status = 'stopped';
            summary.error = null;
            return 'stop';
          }

          summary.status = 'running';
          summary.error = null;
          await ctx.db
            .update(executions)
            .set({ status: 'running', error: null })
            .where(eq(executions.id, executionId))
            .run();
          runRegistry.emit(executionId, {
            type: 'execution:resumed',
            execution: { ...summary },
            retryFailed: decision.retryFailed,
          });

          pendingPausedFailedLogs = [];
          consecutiveErrors = 0;

          if (decision.retryFailed) {
            for (const failedLog of failedSnap) {
              if (signal.aborted) return 'stop';
              const latestDbRow = await ctx.db
                .select()
                .from(executionItemLogs)
                .where(eq(executionItemLogs.id, failedLog.id))
                .get();
              const patchedItem = latestDbRow?.mappedPayloadJson
                ? JSON.parse(latestDbRow.mappedPayloadJson)
                : failedLog.mappedPayload;
              const patchedOrigRow = latestDbRow?.originalRowJson
                ? JSON.parse(latestDbRow.originalRowJson)
                : failedLog.originalRow;
              const retryEntry: ItemInputEntry = {
                itemIndex: failedLog.itemIndex,
                item: patchedItem,
                originalRow: patchedOrigRow,
                priorSteps: failedLog.steps,
              };
              const retriedLog = await processOneItem(retryEntry, true);
              if (!retriedLog || signal.aborted) return 'stop';
              if (retriedLog.status === 'failed') {
                pendingPausedFailedLogs.push(retriedLog);
              }
            }
          }
        }
        return signal.aborted ? 'stop' : 'resume';
      };

      const concurrency = Math.max(1, Math.min(20, cfg.concurrency ?? 1));
      if (concurrency === 1) {
        for (let i = 0; i < entries.length; i++) {
          if (signal.aborted || autoStoppedReason) break;
          const itemLog = await processOneItem(entries[i], false);
          if (loopPauseActive && itemLog?.status === 'failed') {
            pendingPausedFailedLogs.push(itemLog);
            if (pendingPausedFailedLogs.length >= pauseAfterFailuresThreshold) {
              const res = await runPauseCycle();
              if (res === 'stop') break;
            }
          }
          if (i < entries.length - 1 && cfg.delayMs > 0 && !signal.aborted && !autoStoppedReason) {
            await sleep(cfg.delayMs, signal);
          }
        }
      } else {
        let cursor = 0;
        let fatalWorkerError: unknown = null;
        let activeWorkers = 0;
        let pauseGate: Promise<'resume' | 'stop'> | null = null;
        let resolvePauseGate: ((res: 'resume' | 'stop') => void) | null = null;
        let pauseCycleInProgress = false;

        const workers = Array.from(
          { length: Math.min(concurrency, entries.length) },
          async () => {
            while (!signal.aborted && !autoStoppedReason) {
              if (pauseGate) {
                const gateRes = await pauseGate;
                if (gateRes === 'stop' || signal.aborted) break;
                continue;
              }
              if (cursor >= entries.length) break;
              const idx = cursor++;
              activeWorkers += 1;
              let itemLog: ExecutionItemLog | null = null;
              try {
                itemLog = await processOneItem(entries[idx], false);
              } catch (workerErr) {
                if (!fatalWorkerError) fatalWorkerError = workerErr;
                abortController.abort();
                if (resolvePauseGate) {
                  const wake = resolvePauseGate;
                  pauseGate = null;
                  resolvePauseGate = null;
                  wake('stop');
                }
                throw workerErr;
              } finally {
                activeWorkers -= 1;
              }

              if (loopPauseActive && itemLog?.status === 'failed') {
                pendingPausedFailedLogs.push(itemLog);
                if (pendingPausedFailedLogs.length >= pauseAfterFailuresThreshold && !pauseGate) {
                  pauseGate = new Promise<'resume' | 'stop'>((resolve) => {
                    resolvePauseGate = resolve;
                  });
                }
              }

              if (pauseGate && activeWorkers === 0 && !pauseCycleInProgress) {
                pauseCycleInProgress = true;
                try {
                  const res = await runPauseCycle();
                  const wake = resolvePauseGate;
                  pauseGate = null;
                  resolvePauseGate = null;
                  wake?.(res);
                  if (res === 'stop') break;
                } finally {
                  pauseCycleInProgress = false;
                }
              }

              if (
                cfg.delayMs > 0 &&
                !signal.aborted &&
                !autoStoppedReason &&
                !pauseGate &&
                cursor < entries.length
              ) {
                await sleep(cfg.delayMs, signal);
              }
            }
          }
        );
        await Promise.allSettled(workers);
        if (fatalWorkerError) {
          throw fatalWorkerError;
        }
      }

      // At top-level loop completion, persist EACH body node's own actual last output!
      if (depth === 0) {
        const allScopeBodyIds = (scope?.bodyNodeIds ?? []).filter((bId) => allowedNodeIds.has(bId));
        for (const bId of allScopeBodyIds) {
          const bNode = graph.nodes.find((n) => n.id === bId);
          if (!bNode) continue;
          const st = nestedNodeStats.get(bNode.id);
          if (!st) continue;
          const runCount = st.count;
          const bStatus = st.failed > 0 && st.failed === st.count ? 'failed' : 'success';
          const bOut = st.lastOutput !== undefined ? st.lastOutput : { processed: runCount };
          nodeOutputs[bNode.id] = bOut;
          topDollarNode[bNode.id] = bOut;
          topDollarNode[bNode.data.label] = bOut;
          topDollarNode[`#${nodeNumberById[bNode.id]}`] = bOut;

          await ctx.db
            .insert(executionNodeRuns)
            .values({
              id: `nr_${nanoid(10)}`,
              executionId,
              nodeId: bNode.id,
              nodeType: bNode.type,
              nodeLabel: bNode.data.label,
              status: bStatus,
              itemCount: runCount,
              outputPreviewJson: safeJsonStringify(makePreview(bOut)),
              outputJson: safeJsonStringify(bOut),
              startedAt: loopStartedAt,
              finishedAt: new Date().toISOString(),
            })
            .run();
          runRegistry.emit(executionId, {
            type: 'node:completed',
            nodeId: bNode.id,
            status: bStatus,
            itemCount: runCount,
            outputPreview: makePreview(bOut),
            output: bOut,
            dataPreview: summarizeDataPreview(bOut),
          });
        }
      }

      return {
        items: collectedResults,
        total: entries.length,
        completed,
        successCount: localSuccessCount,
        failedCount: localFailedCount,
        autoStoppedReason,
        aborted: signal.aborted,
      };
    };

    const topLevelNodes = executableNodes.filter(
      (n) => !allLoopBodyNodeIds.has(n.id) && allowedNodeIds.has(n.id)
    );
    const topLevelEdges = executableEdges.filter(
      (e) =>
        !allLoopBodyNodeIds.has(e.source) &&
        !allLoopBodyNodeIds.has(e.target) &&
        allowedNodeIds.has(e.source) &&
        allowedNodeIds.has(e.target)
    );

    const orderedTopNodes = topologicalOrder(topLevelNodes, topLevelEdges);

    // Track disabled branches from top-level If/Switch nodes (transitive branch pruning)
    const skippedNodeIds = new Set<string>();
    const disabledTopEdgeIds = new Set<string>();

    for (const node of orderedTopNodes) {
      if (signal.aborted) {
        summary.status = 'stopped';
        break;
      }
      if (skippedNodeIds.has(node.id)) continue;

      const incomingTop = topLevelEdges.filter((e) => e.target === node.id);
      if (
        incomingTop.length > 0 &&
        incomingTop.every((e) => skippedNodeIds.has(e.source) || disabledTopEdgeIds.has(e.id))
      ) {
        skippedNodeIds.add(node.id);
        continue;
      }

      const nodeRunId = `nr_${nanoid(10)}`;
      const nodeStartedMs = Date.now();
      const nodeStartedAt = new Date(nodeStartedMs).toISOString();

      await ctx.db
        .insert(executionNodeRuns)
        .values({
          id: nodeRunId,
          executionId,
          nodeId: node.id,
          nodeType: node.type,
          nodeLabel: node.data.label,
          status: 'running',
          itemCount: 0,
          startedAt: nodeStartedAt,
        })
        .run();

      runRegistry.emit(executionId, {
        type: 'node:started',
        nodeId: node.id,
        nodeType: node.type,
        nodeLabel: node.data.label,
      });

      try {
        let output: unknown = null;
        let itemCount = 0;

        const incomingEdges = executableEdges.filter(
          (e) =>
            e.target === node.id &&
            !skippedNodeIds.has(e.source) &&
            !disabledTopEdgeIds.has(e.id)
        );
        const getTopEdgeFlow = (edge: WorkflowGraph['edges'][number]) => {
          if (edge.sourceHandle && topFlowOutputs.has(`${edge.source}::${edge.sourceHandle}`)) {
            return topFlowOutputs.get(`${edge.source}::${edge.sourceHandle}`);
          }
          if (topFlowOutputs.has(edge.source)) {
            return topFlowOutputs.get(edge.source);
          }
          return nodeOutputs[edge.source];
        };
        const getTopEdgeCollection = (
          edge: WorkflowGraph['edges'][number]
        ): CollectionCarry | undefined => {
          if (edge.sourceHandle && topCollectionOutputs.has(`${edge.source}::${edge.sourceHandle}`)) {
            return topCollectionOutputs.get(`${edge.source}::${edge.sourceHandle}`);
          }
          if (topCollectionOutputs.has(edge.source)) {
            return topCollectionOutputs.get(edge.source);
          }
          if (nodeOutputs[edge.source] !== undefined) {
            return { output: nodeOutputs[edge.source], sourceNodeId: edge.source };
          }
          return undefined;
        };
        // Prefer an incoming source that carries an items/rows array when a node has multiple inputs (e.g. HTTP GET + Excel -> Code, even through If/Switch/Wait)
        const arrayEdge = incomingEdges.find((e) => {
          const colOut = getTopEdgeCollection(e)?.output;
          return extractArrayFromOutput(colOut).length > 0;
        });
        const primaryEdge = arrayEdge ?? incomingEdges[0];
        const primarySourceId = primaryEdge?.source;
        const primarySourceOutput = primarySourceId ? nodeOutputs[primarySourceId] : undefined;
        const primaryCollection = primaryEdge ? getTopEdgeCollection(primaryEdge) : undefined;
        const flowInput = primaryEdge ? getTopEdgeFlow(primaryEdge) : undefined;
        const nodeContext = buildTopContext(flowInput, node.id);

        // 1. Muted / Disabled node bypasses execution while passing flowInput & collection downstream cleanly
        if (node.data.disabled) {
          output = flowInput ?? { muted: true };
          nodeOutputs[node.id] = output;
          topDollarNode[node.id] = output;
          topDollarNode[node.data.label] = output;
          topDollarNode[`#${nodeNumberById[node.id]}`] = output;
          topFlowOutputs.set(node.id, flowInput);
          if (primaryCollection) {
            topCollectionOutputs.set(node.id, primaryCollection);
          }
          const preview = makePreview(output);
          await ctx.db
            .update(executionNodeRuns)
            .set({
              status: 'skipped',
              itemCount: 0,
              outputPreviewJson: safeJsonStringify(preview),
              outputJson: safeJsonStringify(output),
              finishedAt: new Date().toISOString(),
            })
            .where(eq(executionNodeRuns.id, nodeRunId))
            .run();
          runRegistry.emit(executionId, {
            type: 'node:completed',
            nodeId: node.id,
            status: 'success',
            itemCount: 0,
            outputPreview: preview,
            output,
            dataPreview: 'Muted (bypassed)',
            durationMs: 0,
          });
          continue;
        }

        // 1b. Retry Failed / Resume Incomplete: never re-fire top-level HTTP/DB/Composite side-effect nodes
        // that already succeeded (or did not fail in parent for retry_failed); replay saved output instead!
        if (
          (summary.mode === 'retry_failed' || summary.mode === 'resume_incomplete') &&
          summary.parentExecutionId &&
          (node.type === 'http_request' || node.type === 'db_operation' || node.type === 'custom_node')
        ) {
          let isSideEffectNode = node.type === 'http_request' || node.type === 'db_operation';
          if (node.type === 'custom_node') {
            const instCfg = CustomNodeInstanceConfigSchema.safeParse(node.data.config);
            if (instCfg.success && instCfg.data.customNodeId) {
              const maybeDef = await getCustomNodeById(ctx, instCfg.data.customNodeId);
              if (maybeDef?.kind === 'composite') isSideEffectNode = true;
            }
          }
          const shouldSkipReplay =
            isSideEffectNode &&
            (summary.mode === 'retry_failed'
              ? !parentFailedTopNodeIds.has(node.id)
              : ancestorSucceededTopNodeIds.has(node.id));
          if (shouldSkipReplay) {
            const replayed = savedParentNodeOutputs.has(node.id)
              ? savedParentNodeOutputs.get(node.id)
              : { skipped: true, reason: 'Skipped on retry/resume (no failure in parent execution)' };
            nodeOutputs[node.id] = replayed;
            topDollarNode[node.id] = replayed;
            topDollarNode[node.data.label] = replayed;
            topDollarNode[`#${nodeNumberById[node.id]}`] = replayed;
            topFlowOutputs.set(
              node.id,
              deriveFlowOutput(node.type, replayed, { insideLoop: false })
            );
            topCollectionOutputs.set(node.id, { output: replayed, sourceNodeId: node.id });
            if (
              node.type === 'db_operation' &&
              replayed &&
              typeof replayed === 'object' &&
              Array.isArray((replayed as { rows?: Record<string, unknown>[] }).rows)
            ) {
              nodeOriginalRows[node.id] = (replayed as { rows: Record<string, unknown>[] }).rows;
            }
            if (
              node.type === 'custom_node' &&
              replayed &&
              typeof replayed === 'object' &&
              'portOutputs' in replayed
            ) {
              const compSaved = replayed as {
                portOutputs?: Record<string, unknown>;
                activePorts?: string[];
              };
              if (compSaved.portOutputs && typeof compSaved.portOutputs === 'object') {
                for (const [pId, pVal] of Object.entries(compSaved.portOutputs)) {
                  topFlowOutputs.set(`${node.id}::${pId}`, pVal);
                  topCollectionOutputs.set(`${node.id}::${pId}`, {
                    output: pVal,
                    sourceNodeId: node.id,
                  });
                }
              }
              if (Array.isArray(compSaved.activePorts)) {
                for (const e of topLevelEdges) {
                  if (
                    e.source === node.id &&
                    e.sourceHandle &&
                    !compSaved.activePorts.includes(e.sourceHandle)
                  ) {
                    disabledTopEdgeIds.add(e.id);
                  }
                }
              }
            }
            const preview = makePreview(replayed);
            await ctx.db
              .update(executionNodeRuns)
              .set({
                status: 'skipped',
                itemCount: 0,
                outputPreviewJson: safeJsonStringify(preview),
                outputJson: safeJsonStringify(replayed),
                finishedAt: new Date().toISOString(),
              })
              .where(eq(executionNodeRuns.id, nodeRunId))
              .run();
            runRegistry.emit(executionId, {
              type: 'node:completed',
              nodeId: node.id,
              status: 'success',
              itemCount: 0,
              outputPreview: preview,
              output: replayed,
              dataPreview: 'Skipped (reused from parent)',
              durationMs: 0,
            });
            continue;
          }
        }

        // 2. Pinned Sample Data (honored in DEV/UAT only — NEVER short-circuits PROD!)
        if (node.data.pinnedOutput !== undefined && summary.env !== 'PROD') {
          output = node.data.pinnedOutput;
          if (Array.isArray(output)) {
            itemCount = output.length;
          } else if (
            output &&
            typeof output === 'object' &&
            Array.isArray((output as { items?: unknown[] }).items)
          ) {
            itemCount = (output as { items: unknown[] }).items.length;
          } else {
            itemCount = 1;
          }
          nodeOutputs[node.id] = output;
          topDollarNode[node.id] = output;
          topDollarNode[node.data.label] = output;
          topDollarNode[`#${nodeNumberById[node.id]}`] = output;
          topFlowOutputs.set(
            node.id,
            deriveFlowOutput(node.type, output, {
              viaHandle: node.type === 'loop' ? 'done' : undefined,
              insideLoop: false,
            })
          );
          topCollectionOutputs.set(node.id, { output, sourceNodeId: node.id });
          const preview = makePreview(output);
          await ctx.db
            .update(executionNodeRuns)
            .set({
              status: 'success',
              itemCount,
              outputPreviewJson: safeJsonStringify(preview),
              outputJson: safeJsonStringify(output),
              finishedAt: new Date().toISOString(),
            })
            .where(eq(executionNodeRuns.id, nodeRunId))
            .run();
          runRegistry.emit(executionId, {
            type: 'node:completed',
            nodeId: node.id,
            status: 'success',
            itemCount,
            outputPreview: preview,
            output,
            dataPreview: '📌 Pinned Data',
            durationMs: 0,
          });
          continue;
        }

        switch (node.type) {
          case 'excel_input': {
            const cfg = ExcelInputConfigSchema.parse(node.data.config);
            output = {
              fileName: cfg.fileName ?? 'manual-table',
              sheetName: cfg.sheetName ?? '',
              columns: cfg.columns,
              rows: cfg.rows,
              items: cfg.rows,
            };
            nodeOriginalRows[node.id] = cfg.rows;
            itemCount = cfg.rows.length;
            break;
          }

          case 'manual_form': {
            const cfg = ManualFormConfigSchema.parse(node.data.config);
            let record: Record<string, unknown> = {};
            if (cfg.mode === 'json') {
              record = JSON.parse(cfg.rawJson || '{}') as Record<string, unknown>;
            } else {
              for (const f of cfg.fields) {
                if (!f.name.trim()) continue;
                if (f.type === 'number') record[f.name] = f.value === '' ? null : Number(f.value);
                else if (f.type === 'boolean') record[f.name] = f.value.toLowerCase() === 'true';
                else record[f.name] = f.value;
              }
            }
            if (
              webhookPayload !== undefined &&
              typeof webhookPayload === 'object' &&
              webhookPayload !== null &&
              !Array.isArray(webhookPayload)
            ) {
              record = { ...record, ...(webhookPayload as Record<string, unknown>) };
            }
            output = {
              ...record,
              item: record,
              items: [record],
              rows: [record],
            };
            nodeOriginalRows[node.id] = [record];
            itemCount = 1;
            break;
          }

          case 'field_mapper': {
            const cfg = FieldMapperConfigSchema.parse(node.data.config);
            const extractTableFromOutput = (
              srcOut: unknown
            ): { rows: Record<string, unknown>[]; columns: string[] } => {
              const extractedArr = extractArrayFromOutput(srcOut);
              let extractedRows: Record<string, unknown>[] = [];
              if (extractedArr.length > 0) {
                extractedRows = extractedArr.map((r) =>
                  r && typeof r === 'object' && !Array.isArray(r)
                    ? (r as Record<string, unknown>)
                    : { value: r }
                );
              } else if (srcOut && typeof srcOut === 'object') {
                const srcObj = srcOut as Record<string, unknown>;
                if (srcObj.body && typeof srcObj.body === 'object' && !Array.isArray(srcObj.body)) {
                  extractedRows = [srcObj.body as Record<string, unknown>];
                } else if (srcObj.item && typeof srcObj.item === 'object' && !Array.isArray(srcObj.item)) {
                  extractedRows = [srcObj.item as Record<string, unknown>];
                }
              }
              const explicitCols =
                srcOut &&
                typeof srcOut === 'object' &&
                Array.isArray((srcOut as { columns?: unknown }).columns)
                  ? ((srcOut as { columns: unknown[] }).columns.map(String))
                  : Array.from(
                      new Set(extractedRows.slice(0, 10).flatMap((r) => Object.keys(r)))
                    );
              return { rows: extractedRows, columns: explicitCols };
            };

            const isMultiTableMode =
              cfg.inputPorts.length > 0 ||
              cfg.arrayMappings.length > 0 ||
              Boolean(cfg.primaryKeyColumn?.trim());

            if (isMultiTableMode) {
              const tables: Record<string, MapperTableInput> = {};
              for (const port of cfg.inputPorts) {
                tables[port.id] = {
                  portId: port.id,
                  label: port.label || port.id,
                  columns: [],
                  rows: [],
                };
              }

              for (const edge of incomingEdges) {
                const targetPortId =
                  (edge.targetHandle && edge.targetHandle !== '__add_port__'
                    ? edge.targetHandle
                    : undefined) ??
                  cfg.primaryPortId ??
                  cfg.inputPorts[0]?.id ??
                  edge.source;
                const srcOut = nodeOutputs[edge.source];
                const { rows: portRows, columns: portCols } = extractTableFromOutput(srcOut);
                const portMeta = cfg.inputPorts.find((p) => p.id === targetPortId);
                const srcNodeLabel = nodeById.get(edge.source)?.data.label;
                const existingTable = tables[targetPortId];
                if (existingTable) {
                  existingTable.rows = [...existingTable.rows, ...portRows];
                  existingTable.columns = Array.from(
                    new Set([...existingTable.columns, ...portCols])
                  );
                } else {
                  tables[targetPortId] = {
                    portId: targetPortId,
                    label: portMeta?.label || srcNodeLabel || targetPortId,
                    columns: portCols,
                    rows: portRows,
                  };
                }
              }

              const mapped = applyMultiTableFieldMappings(tables, cfg);
              if (mapped.fatalKeyErrors.length > 0) {
                const previewErrs = mapped.fatalKeyErrors.slice(0, 5).join('; ');
                throw new Error(
                  `Field Mapper key validation failed (${mapped.fatalKeyErrors.length} error(s)): ${previewErrs}`
                );
              }
              if (cfg.failOnOrphanChildRows && mapped.diagnostics.orphanChildRows.length > 0) {
                const sampleOrphans = mapped.diagnostics.orphanChildRows
                  .slice(0, 5)
                  .map(
                    (o) =>
                      `${o.childPortLabel}[row ${o.rowIndex + 1}] key="${o.key || '(empty)'}"`
                  )
                  .join(', ');
                throw new Error(
                  `Field Mapper found ${mapped.diagnostics.orphanChildRows.length} orphan child row(s) with no matching primary key: ${sampleOrphans}`
                );
              }

              output = {
                ...(mapped.items[0] ?? {}),
                item: mapped.items[0],
                items: mapped.items,
                rows: mapped.items,
                originalRows: mapped.primaryRows,
                validationErrors: mapped.validationErrors,
                diagnostics: mapped.diagnostics,
              };
              nodeOriginalRows[node.id] = mapped.primaryRows;
              itemCount = mapped.items.length;
              break;
            }

            const { rows } = extractTableFromOutput(primarySourceOutput);
            const mapped = applyFieldMappings(rows, cfg);
            output = {
              ...(mapped.items[0] ?? {}),
              item: mapped.items[0],
              items: mapped.items,
              rows: mapped.items,
              originalRows: rows,
              validationErrors: mapped.validationErrors,
            };
            nodeOriginalRows[node.id] = rows;
            itemCount = mapped.items.length;
            break;
          }

          case 'sql_query': {
            const cfg = SqlQueryConfigSchema.parse(node.data.config);
            const extractTableFromOutput = (
              srcOut: unknown
            ): { rows: Record<string, unknown>[]; columns: string[] } => {
              const extractedArr = extractArrayFromOutput(srcOut);
              let extractedRows: Record<string, unknown>[] = [];
              if (extractedArr.length > 0) {
                extractedRows = extractedArr.map((r) =>
                  r && typeof r === 'object' && !Array.isArray(r)
                    ? (r as Record<string, unknown>)
                    : { value: r }
                );
              } else if (srcOut && typeof srcOut === 'object') {
                const srcObj = srcOut as Record<string, unknown>;
                if (srcObj.body && typeof srcObj.body === 'object' && !Array.isArray(srcObj.body)) {
                  extractedRows = [srcObj.body as Record<string, unknown>];
                } else if (srcObj.item && typeof srcObj.item === 'object' && !Array.isArray(srcObj.item)) {
                  extractedRows = [srcObj.item as Record<string, unknown>];
                }
              }
              const explicitCols =
                srcOut &&
                typeof srcOut === 'object' &&
                Array.isArray((srcOut as { columns?: unknown }).columns)
                  ? (srcOut as { columns: unknown[] }).columns.map(String)
                  : Array.from(
                      new Set(extractedRows.slice(0, 10).flatMap((r) => Object.keys(r)))
                    );
              return { rows: extractedRows, columns: explicitCols };
            };

            const tablesByPort = new Map<string, SqlTableInput>();
            const usedAliases = new Set<string>();

            for (const port of cfg.inputPorts) {
              const alias = port.alias.trim() || sanitizeSqlAlias(port.label || port.id, usedAliases);
              usedAliases.add(alias.toLowerCase());
              tablesByPort.set(port.id, {
                portId: port.id,
                alias,
                label: port.label || alias,
                columns: [],
                rows: [],
                joinKeyColumn: port.joinKeyColumn,
              });
            }

            for (const edge of incomingEdges) {
              const targetPortId =
                (edge.targetHandle && edge.targetHandle !== '__add_port__'
                  ? edge.targetHandle
                  : undefined) ??
                cfg.primaryPortId ??
                cfg.inputPorts[0]?.id ??
                edge.source;
              const srcOut = nodeOutputs[edge.source];
              const { rows: portRows, columns: portCols } = extractTableFromOutput(srcOut);
              const srcNodeLabel = nodeById.get(edge.source)?.data.label;
              const existingTable = tablesByPort.get(targetPortId);
              if (existingTable) {
                existingTable.rows = [...existingTable.rows, ...portRows];
                existingTable.columns = Array.from(
                  new Set([...existingTable.columns, ...portCols])
                );
              } else {
                const derivedAlias = sanitizeSqlAlias(srcNodeLabel || targetPortId, usedAliases);
                usedAliases.add(derivedAlias.toLowerCase());
                tablesByPort.set(targetPortId, {
                  portId: targetPortId,
                  alias: derivedAlias,
                  label: srcNodeLabel || derivedAlias,
                  columns: portCols,
                  rows: portRows,
                });
              }
            }

            const tables = Array.from(tablesByPort.values());
            const sqlRes = await runSandboxedSqlQuery({
              sql: cfg.sql,
              tables,
              dialect: cfg.dialect,
              parseJsonColumns: cfg.parseJsonColumns,
              omitNullFields: cfg.omitNullFields,
              timeoutMs: cfg.timeoutMs,
              maxRows: cfg.maxRows,
              signal,
            });

            const { diagnostics, fatalKeyErrors } = computeSqlQueryDiagnostics(
              tables,
              cfg,
              sqlRes.items
            );

            if (cfg.failOnKeyErrors && fatalKeyErrors.length > 0) {
              const previewErrs = fatalKeyErrors.slice(0, 5).join('; ');
              throw new Error(
                `SQL Query key validation failed (${fatalKeyErrors.length} error(s)): ${previewErrs}`
              );
            }
            if (cfg.failOnOrphanChildRows && diagnostics.orphanChildRows.length > 0) {
              const sampleOrphans = diagnostics.orphanChildRows
                .slice(0, 5)
                .map(
                  (o) =>
                    `${o.childPortLabel}[row ${o.rowIndex + 1}] key="${o.key || '(empty)'}"`
                )
                .join(', ');
              throw new Error(
                `SQL Query found ${diagnostics.orphanChildRows.length} orphan child row(s) with no matching primary key: ${sampleOrphans}`
              );
            }

            const primaryTable =
              (cfg.primaryPortId ? tablesByPort.get(cfg.primaryPortId) : undefined) ?? tables[0];
            const firstItem = sqlRes.items[0];
            output = {
              ...(firstItem ?? {}),
              item: firstItem,
              items: sqlRes.items,
              rows: sqlRes.items,
              columns: sqlRes.columns,
              rowCount: sqlRes.rowCount,
              durationMs: sqlRes.durationMs,
              dialect: sqlRes.dialect,
              originalRows: primaryTable?.rows ?? sqlRes.items,
              diagnostics,
            };
            nodeOriginalRows[node.id] =
              primaryTable && primaryTable.rows.length === sqlRes.items.length
                ? primaryTable.rows
                : sqlRes.items;
            itemCount = sqlRes.items.length;
            break;
          }

          case 'code': {
            const cfg = CodeNodeConfigSchema.parse(node.data.config);
            const srcObj = (primarySourceOutput ?? {}) as {
              rows?: unknown[];
              items?: unknown[];
              item?: unknown;
              originalRows?: Record<string, unknown>[];
            };
            const inputItems = Array.isArray(srcObj.items)
              ? srcObj.items
              : Array.isArray(srcObj.rows)
                ? srcObj.rows
                : srcObj.item !== undefined
                  ? [srcObj.item]
                  : primarySourceOutput !== undefined
                    ? [primarySourceOutput]
                    : [];
            const origRows =
              srcObj.originalRows ??
              (primarySourceId ? nodeOriginalRows[primarySourceId] ?? [] : []);

            const codeRes = await runUserCode({
              language: cfg.language,
              mode: cfg.mode,
              code: cfg.code,
              timeoutMs: cfg.timeoutMs,
              items: inputItems,
              originalRows: origRows,
              nodes: nodeOutputs,
              context: nodeContext,
              signal,
            });

            if (Array.isArray(codeRes.result)) {
              const arr = codeRes.result;
              output = {
                items: arr,
                rows: arr,
                originalRows: origRows.length === arr.length ? origRows : undefined,
                logs: codeRes.logs,
                durationMs: codeRes.durationMs,
                language: codeRes.language,
              };
              if (origRows.length === arr.length) {
                nodeOriginalRows[node.id] = origRows;
              }
              itemCount = arr.length;
            } else if (
              codeRes.result !== null &&
              typeof codeRes.result === 'object' &&
              'items' in codeRes.result &&
              Array.isArray((codeRes.result as { items: unknown[] }).items)
            ) {
              const obj = codeRes.result as Record<string, unknown> & { items: unknown[] };
              output = {
                ...obj,
                rows: obj.items,
                logs: codeRes.logs,
                durationMs: codeRes.durationMs,
                language: codeRes.language,
              };
              itemCount = obj.items.length;
            } else {
              const singleList =
                codeRes.result !== undefined && codeRes.result !== null ? [codeRes.result] : [];
              const resObj =
                codeRes.result !== null &&
                typeof codeRes.result === 'object' &&
                !Array.isArray(codeRes.result)
                  ? (codeRes.result as Record<string, unknown>)
                  : {};
              output = {
                ...resObj,
                result: codeRes.result,
                item: codeRes.result,
                items: singleList,
                rows: singleList,
                logs: codeRes.logs,
                durationMs: codeRes.durationMs,
                language: codeRes.language,
              };
              itemCount = singleList.length;
            }
            break;
          }

          case 'custom_node': {
            const instCfg = CustomNodeInstanceConfigSchema.parse(node.data.config);
            if (!instCfg.customNodeId) {
              throw new Error('Custom node is not bound to a Custom Node definition');
            }
            const def = await getCustomNodeById(ctx, instCfg.customNodeId);
            if (!def) {
              throw new Error(`Custom node definition "${instCfg.customNodeId}" not found`);
            }
            const resolvedParams = resolveCustomNodeParams(
              def.paramsSchema,
              instCfg.params ?? {},
              nodeContext
            );

            if (def.kind === 'composite') {
              const portInputs: Record<string, unknown> = {};
              for (const e of incomingEdges) {
                const pId = e.targetHandle || def.inputPorts[0]?.id || 'in';
                portInputs[pId] = getTopEdgeFlow(e);
              }
              const defaultInPort = def.inputPorts[0]?.id || 'in';
              if (!(defaultInPort in portInputs)) {
                portInputs[defaultInPort] = flowInput;
              }
              const origRowObj =
                flowInput && typeof flowInput === 'object' && !Array.isArray(flowInput)
                  ? (flowInput as Record<string, unknown>)
                  : null;

              const compRes = await executeCompositeComponentNode(ctx, def, {
                env: summary.env,
                dryRun: summary.mode === 'dry_run',
                confirmProd,
                signal,
                inputValue: portInputs[defaultInPort] ?? flowInput,
                portInputs,
                resolvedParams,
                originalRow: origRowObj,
                componentPath: node.data.label,
                visitedComponentIds: new Set(),
                depth: 0,
              });

              output = {
                ...(compRes.primaryOutput &&
                typeof compRes.primaryOutput === 'object' &&
                !Array.isArray(compRes.primaryOutput)
                  ? (compRes.primaryOutput as Record<string, unknown>)
                  : {}),
                ...compRes,
                customNodeName: def.name,
              };
              itemCount = compRes.items.length || 1;

              // Store per-port outputs & prune inactive top-level outgoing handles
              for (const [pId, pVal] of Object.entries(compRes.portOutputs)) {
                topFlowOutputs.set(`${node.id}::${pId}`, pVal);
                topCollectionOutputs.set(`${node.id}::${pId}`, {
                  output: pVal,
                  sourceNodeId: node.id,
                });
              }
              for (const e of topLevelEdges) {
                if (
                  e.source === node.id &&
                  e.sourceHandle &&
                  !compRes.activePorts.includes(e.sourceHandle)
                ) {
                  disabledTopEdgeIds.add(e.id);
                }
              }

              // Log composite inner HTTP/DB steps to permanent audit log so Audit Logs & Dry-Run show them!
              if (compRes.steps.length > 0 || compRes.aborted) {
                const lastStep = compRes.steps[compRes.steps.length - 1];
                const compItemStatus: ItemStatus =
                  compRes.aborted || signal.aborted ? 'stopped' : compRes.ok ? 'success' : 'failed';
                const itemLog: ExecutionItemLog = {
                  id: `item_${nanoid(12)}`,
                  executionId,
                  loopNodeId: node.id,
                  itemIndex: 0,
                  status: compItemStatus,
                  originalRow: origRowObj,
                  mappedPayload: portInputs[defaultInPort] ?? null,
                  httpMethod: lastStep?.httpMethod ?? null,
                  requestUrl: lastStep?.requestUrl ?? null,
                  maskedHeaders: lastStep?.maskedHeaders ?? null,
                  requestBody: lastStep?.requestBody ?? null,
                  httpStatus: lastStep?.httpStatus ?? null,
                  responseBody: compRes.primaryOutput ?? lastStep?.responseBody ?? null,
                  errorMessage:
                    compItemStatus === 'stopped'
                      ? (compRes.error ?? 'Execution stopped by user')
                      : compRes.error,
                  durationMs: compRes.durationMs,
                  steps: compRes.steps.length > 0 ? compRes.steps : undefined,
                  createdAt: new Date().toISOString(),
                };
                await insertItemLog(ctx, itemLog);
                allItemLogs.push(itemLog);
                if (compItemStatus === 'success') {
                  summary.totalItems += 1;
                  summary.successCount += 1;
                } else if (compItemStatus === 'failed') {
                  summary.totalItems += 1;
                  summary.failedCount += 1;
                } else {
                  summary.status = 'stopped';
                }
                runRegistry.emit(executionId, { type: 'item:logged', item: itemLog });
              }
              break;
            }

            const srcObj = (primarySourceOutput ?? {}) as {
              rows?: unknown[];
              items?: unknown[];
              item?: unknown;
              originalRows?: Record<string, unknown>[];
            };
            const inputItems = Array.isArray(srcObj.items)
              ? srcObj.items
              : Array.isArray(srcObj.rows)
                ? srcObj.rows
                : srcObj.item !== undefined
                  ? [srcObj.item]
                  : primarySourceOutput !== undefined
                    ? [primarySourceOutput]
                    : [];
            const origRows =
              srcObj.originalRows ??
              (primarySourceId ? nodeOriginalRows[primarySourceId] ?? [] : []);

            const codeRes = await runUserCode({
              language: def.language,
              mode: def.mode,
              code: def.code,
              timeoutMs: def.timeoutMs,
              items: inputItems,
              originalRows: origRows,
              params: resolvedParams,
              nodes: nodeOutputs,
              context: nodeContext,
              signal,
            });

            if (Array.isArray(codeRes.result)) {
              const arr = codeRes.result;
              output = {
                items: arr,
                rows: arr,
                originalRows: origRows.length === arr.length ? origRows : undefined,
                logs: codeRes.logs,
                durationMs: codeRes.durationMs,
                customNodeName: def.name,
              };
              if (origRows.length === arr.length) {
                nodeOriginalRows[node.id] = origRows;
              }
              itemCount = arr.length;
            } else if (
              codeRes.result !== null &&
              typeof codeRes.result === 'object' &&
              'items' in codeRes.result &&
              Array.isArray((codeRes.result as { items: unknown[] }).items)
            ) {
              const obj = codeRes.result as Record<string, unknown> & { items: unknown[] };
              output = {
                ...obj,
                rows: obj.items,
                logs: codeRes.logs,
                durationMs: codeRes.durationMs,
                customNodeName: def.name,
              };
              itemCount = obj.items.length;
            } else {
              const singleList =
                codeRes.result !== undefined && codeRes.result !== null ? [codeRes.result] : [];
              const resObj =
                codeRes.result !== null &&
                typeof codeRes.result === 'object' &&
                !Array.isArray(codeRes.result)
                  ? (codeRes.result as Record<string, unknown>)
                  : {};
              output = {
                ...resObj,
                result: codeRes.result,
                item: codeRes.result,
                items: singleList,
                rows: singleList,
                logs: codeRes.logs,
                durationMs: codeRes.durationMs,
                customNodeName: def.name,
              };
              itemCount = singleList.length;
            }
            break;
          }

          case 'if_condition': {
            const cfg = IfConditionConfigSchema.parse(node.data.config);
            const passed = evaluateIfCondition(cfg, nodeContext);
            output = { passed, branch: passed ? 'true' : 'false' };
            itemCount = 1;
            const disabledHandle = passed ? 'false' : 'true';
            for (const e of topLevelEdges) {
              if (e.source === node.id && e.sourceHandle === disabledHandle) {
                disabledTopEdgeIds.add(e.id);
              }
            }
            break;
          }

          case 'switch': {
            const cfg = SwitchConfigSchema.parse(node.data.config);
            const swRes = evaluateSwitchNode(cfg, nodeContext);
            output = swRes;
            itemCount = 1;
            for (const e of topLevelEdges) {
              if (e.source === node.id && (e.sourceHandle || 'default') !== swRes.matchedHandle) {
                disabledTopEdgeIds.add(e.id);
              }
            }
            break;
          }

          case 'set_fields': {
            const cfg = SetFieldsConfigSchema.parse(node.data.config);
            const sourceForExtract = primaryCollection?.output ?? primarySourceOutput;
            const extractedArr = extractArrayFromOutput(sourceForExtract);
            if (extractedArr.length > 0) {
              const transformed = extractedArr.map((rowItem) => {
                const rowCtx = { ...nodeContext, input: rowItem, $input: rowItem };
                return applySetFields(cfg, rowItem, rowCtx);
              });
              output = {
                ...(transformed[0] ?? {}),
                item: transformed[0],
                items: transformed,
                rows: transformed,
              };
              itemCount = transformed.length;
            } else {
              const single = applySetFields(cfg, flowInput, nodeContext);
              output = single;
              itemCount = 1;
            }
            break;
          }

          case 'wait': {
            const cfg = WaitConfigSchema.parse(node.data.config);
            const waitMs = summary.mode === 'dry_run' ? 0 : cfg.delayMs;
            if (waitMs > 0) await sleep(waitMs, signal);
            output = { waitedMs: waitMs, note: cfg.note };
            itemCount = 1;
            break;
          }

          case 'merge': {
            const cfg = MergeConfigSchema.parse(node.data.config);
            const collected: unknown[] = [];
            for (const e of incomingEdges) {
              const srcVal = nodeOutputs[e.source];
              if (srcVal && typeof srcVal === 'object' && 'items' in srcVal && Array.isArray((srcVal as { items: unknown[] }).items)) {
                collected.push(...(srcVal as { items: unknown[] }).items);
              } else if (srcVal !== undefined) {
                collected.push(srcVal);
              }
            }
            const extra: Record<string, unknown> = {};
            for (const ef of cfg.extraFields) {
              if (ef.key.trim()) {
                extra[ef.key.trim()] = resolveTemplatePreservingType(ef.expression, nodeContext);
              }
            }
            output = { ...extra, items: collected, count: collected.length, mode: cfg.mode };
            itemCount = collected.length;
            break;
          }

          case 'http_request': {
            const singleContext: Record<string, unknown> = { ...nodeContext };
            // Backward compatibility: if upstream provided a single item (e.g. Manual Form -> HTTP directly with {{loop.item}})
            if (flowInput !== undefined) {
              singleContext.loop = { item: flowInput, index: 0, rowNumber: 1, total: 1, originalRow: flowInput };
            }

            const res = await executeHttpRequestNode(
              ctx,
              node,
              summary.env,
              singleContext,
              signal,
              summary.mode === 'dry_run'
            );
            output = {
              ok: res.ok,
              status: res.status,
              body: res.body,
              headers: res.headers,
              durationMs: res.durationMs,
              url: res.url,
              method: res.method,
              error: res.errorMessage,
            };
            itemCount = 1;

            // Log standalone HTTP request to permanent audit log too!
            const origRowObj =
              flowInput && typeof flowInput === 'object' && !Array.isArray(flowInput)
                ? (flowInput as Record<string, unknown>)
                : null;
            const httpItemStatus: ItemStatus =
              !res.ok && signal.aborted ? 'stopped' : res.ok ? 'success' : 'failed';
            const itemLog: ExecutionItemLog = {
              id: `item_${nanoid(12)}`,
              executionId,
              loopNodeId: node.id,
              itemIndex: 0,
              status: httpItemStatus,
              originalRow: origRowObj,
              mappedPayload: res.requestBody ?? null,
              httpMethod: res.method,
              requestUrl: res.url,
              maskedHeaders: res.maskedHeaders,
              requestBody: res.requestBody ?? null,
              httpStatus: res.status,
              responseBody: res.body ?? null,
              errorMessage:
                httpItemStatus === 'stopped'
                  ? (res.errorMessage ?? 'Execution stopped by user')
                  : res.errorMessage,
              durationMs: res.durationMs,
              steps: [
                {
                  nodeId: node.id,
                  nodeLabel: node.data.label,
                  nodeType: node.type,
                  ok: res.ok,
                  httpMethod: res.method,
                  requestUrl: res.url,
                  maskedHeaders: res.maskedHeaders,
                  requestBody: res.requestBody ?? null,
                  httpStatus: res.status,
                  responseBody: res.body ?? null,
                  errorMessage: res.errorMessage,
                  durationMs: res.durationMs,
                },
              ],
              createdAt: new Date().toISOString(),
            };
            await insertItemLog(ctx, itemLog);
            allItemLogs.push(itemLog);
            if (httpItemStatus === 'success') {
              summary.totalItems += 1;
              summary.successCount += 1;
            } else if (httpItemStatus === 'failed') {
              summary.totalItems += 1;
              summary.failedCount += 1;
            } else {
              summary.status = 'stopped';
            }
            runRegistry.emit(executionId, { type: 'item:logged', item: itemLog });
            break;
          }

          case 'db_operation': {
            const singleContext: Record<string, unknown> = { ...nodeContext };
            if (flowInput !== undefined) {
              singleContext.loop = {
                item: flowInput,
                index: 0,
                rowNumber: 1,
                total: 1,
                originalRow: flowInput,
              };
            }

            const dbOut = await executeDbOperationNode(
              ctx,
              node,
              summary.env,
              singleContext,
              signal,
              summary.mode === 'dry_run',
              confirmProd
            );
            output = dbOut;
            itemCount = dbOut.operation === 'select' ? dbOut.rowCount : dbOut.affectedRows || 1;
            if (dbOut.rows.length > 0) {
              nodeOriginalRows[node.id] = dbOut.rows;
            }

            const origRowObj =
              flowInput && typeof flowInput === 'object' && !Array.isArray(flowInput)
                ? (flowInput as Record<string, unknown>)
                : null;
            const stepLog = dbOutToStepLog(node, dbOut);
            const dbItemStatus: ItemStatus =
              !dbOut.ok && signal.aborted ? 'stopped' : dbOut.ok ? 'success' : 'failed';
            const itemLog: ExecutionItemLog = {
              id: `item_${nanoid(12)}`,
              executionId,
              loopNodeId: node.id,
              itemIndex: 0,
              status: dbItemStatus,
              originalRow: origRowObj,
              mappedPayload: { sql: dbOut.sql, params: dbOut.params },
              httpMethod: stepLog.httpMethod,
              requestUrl: stepLog.requestUrl,
              maskedHeaders: null,
              requestBody: stepLog.requestBody,
              httpStatus: stepLog.httpStatus,
              responseBody: stepLog.responseBody,
              errorMessage:
                dbItemStatus === 'stopped'
                  ? (dbOut.error ?? 'Execution stopped by user')
                  : dbOut.error,
              durationMs: dbOut.durationMs,
              steps: [stepLog],
              createdAt: new Date().toISOString(),
            };
            await insertItemLog(ctx, itemLog);
            allItemLogs.push(itemLog);
            if (dbItemStatus === 'success') {
              summary.totalItems += 1;
              summary.successCount += 1;
            } else if (dbItemStatus === 'failed') {
              summary.totalItems += 1;
              summary.failedCount += 1;
            } else {
              summary.status = 'stopped';
            }
            runRegistry.emit(executionId, { type: 'item:logged', item: itemLog });
            break;
          }

          case 'component_input': {
            const cfg = ComponentInputConfigSchema.parse(node.data.config);
            const sample = flowInput !== undefined ? flowInput : cfg.sampleInput;
            output = {
              ...(sample && typeof sample === 'object' && !Array.isArray(sample)
                ? (sample as Record<string, unknown>)
                : {}),
              input: sample,
              item: sample,
              ports: { in: sample },
            };
            itemCount = 1;
            break;
          }

          case 'component_output': {
            const cfg = ComponentOutputConfigSchema.parse(node.data.config);
            const expr = cfg.outputExpression?.trim() || '{{input}}';
            const val = resolveTemplatePreservingType(expr, nodeContext) ?? flowInput;
            output = { portId: cfg.portId, output: val };
            itemCount = 1;
            break;
          }

          case 'loop': {
            const loopSrcId = primaryCollection?.sourceNodeId ?? primarySourceId;
            const loopSrcOut = primaryCollection?.output ?? flowInput ?? primarySourceOutput;
            const loopRes = await executeLoopRecursive(
              node,
              nodeContext,
              topFlowOutputs,
              topCollectionOutputs,
              loopSrcId,
              loopSrcOut,
              0,
              '',
              nodeStartedAt
            );
            if (loopRes.autoStoppedReason) {
              summary.status = 'stopped';
              summary.error = loopRes.autoStoppedReason;
            } else if (loopRes.aborted) {
              summary.status = 'stopped';
            }
            output = loopRes;
            itemCount = loopRes.completed;
            break;
          }

          case 'export_excel': {
            const cfg = ExportExcelConfigSchema.parse(node.data.config);
            const extractUpstreamExportItems = (): unknown[] => {
              if (Array.isArray(flowInput)) return flowInput;
              if (primarySourceOutput && typeof primarySourceOutput === 'object') {
                const src = primarySourceOutput as Record<string, unknown>;
                if (Array.isArray(src.items)) return src.items;
                if (Array.isArray(src.rows)) return src.rows;
              }
              if (flowInput && typeof flowInput === 'object') {
                const f = flowInput as Record<string, unknown>;
                if (Array.isArray(f.items)) return f.items;
                if (Array.isArray(f.rows)) return f.rows;
                return [flowInput];
              }
              return [];
            };

            const upstreamItems = extractUpstreamExportItems();
            const resolvedDataSource: 'upstream_items' | 'execution_logs' =
              cfg.dataSource === 'upstream_items'
                ? 'upstream_items'
                : cfg.dataSource === 'execution_logs'
                  ? 'execution_logs'
                  : allItemLogs.length > 0
                    ? 'execution_logs'
                    : 'upstream_items';

            if (resolvedDataSource === 'upstream_items') {
              const itemsToExport =
                summary.mode === 'test_first_row' ? upstreamItems.slice(0, 1) : upstreamItems;

              if (summary.mode === 'dry_run') {
                const plan = buildExportTablesFromItems(itemsToExport, cfg);
                const ext = cfg.format === 'csv_zip' ? 'zip' : cfg.format;
                output = {
                  _dryRun: true,
                  dataSource: 'upstream_items',
                  fileName: `${cfg.fileName}.${ext}`,
                  format: cfg.format,
                  effectiveArrayMode: plan.effectiveArrayMode,
                  parentKeyField: plan.parentKeyField,
                  rowCount: plan.sheets[0]?.rows.length ?? 0,
                  sheets: plan.sheets.map((s) => ({
                    name: s.name,
                    kind: s.kind,
                    rowCount: s.rows.length,
                    columnCount: s.columns.length,
                  })),
                  warnings: plan.warnings,
                };
                itemCount = plan.sheets[0]?.rows.length ?? 0;
                break;
              }

              const exportDir = path.join(ctx.dataDir, 'exports');
              const exportNodesCount = graph.nodes.filter((n) => n.type === 'export_excel').length;
              const generated = await generateDataExport(
                itemsToExport,
                cfg,
                exportDir,
                executionId,
                exportNodesCount > 1 ? node.id : undefined
              );
              summary.exportFileName = generated.fileName;
              output = {
                dataSource: 'upstream_items',
                fileName: generated.fileName,
                downloadUrl: `/api/executions/${executionId}/export?file=${encodeURIComponent(generated.fileName)}`,
                format: generated.format,
                effectiveArrayMode: generated.effectiveArrayMode,
                parentKeyField: generated.parentKeyField,
                rowCount: generated.totalRows,
                sheets: generated.sheets,
                warnings: generated.warnings,
              };
              itemCount = generated.totalRows;
              break;
            }

            if (summary.mode === 'dry_run') {
              output = {
                _dryRun: true,
                dataSource: 'execution_logs',
                fileName: `${cfg.fileName}.${cfg.format === 'csv' ? 'csv' : 'xlsx'}`,
                rowCount: allItemLogs.length,
                format: cfg.format === 'csv' ? 'csv' : 'xlsx',
              };
              itemCount = allItemLogs.length;
              break;
            }
            const exportDir = path.join(ctx.dataDir, 'exports');
            const sortedLogs = [...allItemLogs].sort((a, b) => a.itemIndex - b.itemIndex);
            const generated = await generateExportReport(sortedLogs, cfg, exportDir, executionId);
            summary.exportFileName = generated.fileName;
            output = {
              dataSource: 'execution_logs',
              fileName: generated.fileName,
              downloadUrl: `/api/executions/${executionId}/export?file=${encodeURIComponent(generated.fileName)}`,
              rowCount: sortedLogs.length,
              format: cfg.format === 'csv' ? 'csv' : 'xlsx',
            };
            itemCount = sortedLogs.length;
            break;
          }
        }

        nodeOutputs[node.id] = output;
        topDollarNode[node.id] = output;
        topDollarNode[node.data.label] = output;
        topDollarNode[`#${nodeNumberById[node.id]}`] = output;
        if (node.type === 'if_condition' || node.type === 'switch' || node.type === 'wait') {
          topFlowOutputs.set(node.id, flowInput);
          if (primaryCollection) {
            topCollectionOutputs.set(node.id, primaryCollection);
          }
        } else {
          topFlowOutputs.set(
            node.id,
            deriveFlowOutput(node.type, output, {
              viaHandle: node.type === 'loop' ? 'done' : undefined,
              insideLoop: false,
            })
          );
          topCollectionOutputs.set(node.id, { output, sourceNodeId: node.id });
        }
        const preview = makePreview(output);
        const nodeFinishedAt = new Date().toISOString();

        await ctx.db
          .update(executionNodeRuns)
          .set({
            status: 'success',
            itemCount,
            outputPreviewJson: safeJsonStringify(preview),
            outputJson: safeJsonStringify(output),
            finishedAt: nodeFinishedAt,
          })
          .where(eq(executionNodeRuns.id, nodeRunId))
          .run();

        runRegistry.emit(executionId, {
          type: 'node:completed',
          nodeId: node.id,
          status: 'success',
          itemCount,
          outputPreview: preview,
          output,
          dataPreview: summarizeDataPreview(output),
          durationMs: Date.now() - nodeStartedMs,
        });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        await ctx.db
          .update(executionNodeRuns)
          .set({
            status: 'failed',
            error: errMsg,
            finishedAt: new Date().toISOString(),
          })
          .where(eq(executionNodeRuns.id, nodeRunId))
          .run();

        runRegistry.emit(executionId, {
          type: 'node:completed',
          nodeId: node.id,
          status: 'failed',
          itemCount: 0,
          outputPreview: null,
          error: errMsg,
        });

        if (signal.aborted) {
          summary.status = 'stopped';
        } else {
          abortController.abort();
          summary.status = 'failed';
          summary.error = `Node "${node.data.label}" failed: ${errMsg}`;
        }
        break;
      }
    }

    if (summary.status === 'running') {
      summary.status = signal.aborted ? 'stopped' : 'completed';
    }
  } catch (err) {
    if (!signal.aborted) {
      abortController.abort();
    }
    summary.status = 'failed';
    summary.error = err instanceof Error ? err.message : String(err);
  } finally {
    if (summary.status === 'failed' && !abortController.signal.aborted) {
      abortController.abort();
    }
    summary.finishedAt = new Date().toISOString();
    await ctx.db
      .update(executions)
      .set({
        status: summary.status,
        totalItems: summary.totalItems,
        successCount: summary.successCount,
        failedCount: summary.failedCount,
        skippedCount: summary.skippedCount,
        exportFileName: summary.exportFileName,
        error: summary.error,
        finishedAt: summary.finishedAt,
      })
      .where(eq(executions.id, executionId))
      .run();

    runRegistry.emit(executionId, { type: 'execution:finished', execution: summary });
    void sendExecutionNotification(ctx, summary);
  }
}

async function insertItemLog(ctx: DbContext, item: ExecutionItemLog): Promise<void> {
  await ctx.db
    .insert(executionItemLogs)
    .values({
      id: item.id,
      executionId: item.executionId,
      loopNodeId: item.loopNodeId,
      itemIndex: item.itemIndex,
      status: item.status,
      originalRowJson: item.originalRow ? safeJsonStringify(item.originalRow) : null,
      mappedPayloadJson: item.mappedPayload !== undefined ? safeJsonStringify(item.mappedPayload) : null,
      httpMethod: item.httpMethod,
      requestUrl: item.requestUrl,
      maskedHeadersJson: item.maskedHeaders ? safeJsonStringify(item.maskedHeaders) : null,
      requestBodyJson: item.requestBody !== undefined ? safeJsonStringify(item.requestBody) : null,
      httpStatus: item.httpStatus,
      responseBodyJson: item.responseBody !== undefined ? safeJsonStringify(item.responseBody) : null,
      errorMessage: item.errorMessage,
      durationMs: item.durationMs,
      stepsJson: item.steps && item.steps.length > 0 ? safeJsonStringify(item.steps) : null,
      createdAt: item.createdAt,
    })
    .run();
}

function rowToExecutionItemLog(
  r: typeof executionItemLogs.$inferSelect,
  patches: ExecutionItemPatch[] | undefined
): ExecutionItemLog {
  return {
    id: r.id,
    executionId: r.executionId,
    loopNodeId: r.loopNodeId,
    itemIndex: r.itemIndex,
    status: r.status as ExecutionItemLog['status'],
    originalRow: r.originalRowJson ? JSON.parse(r.originalRowJson) : null,
    mappedPayload: r.mappedPayloadJson ? JSON.parse(r.mappedPayloadJson) : null,
    ...(patches && patches.length > 0
      ? {
          originalMappedPayload: patches[0].previousPayload,
          patches,
        }
      : {}),
    httpMethod: r.httpMethod,
    requestUrl: r.requestUrl,
    maskedHeaders: r.maskedHeadersJson ? JSON.parse(r.maskedHeadersJson) : null,
    requestBody: r.requestBodyJson ? JSON.parse(r.requestBodyJson) : null,
    httpStatus: r.httpStatus,
    responseBody: r.responseBodyJson ? JSON.parse(r.responseBodyJson) : null,
    errorMessage: r.errorMessage,
    durationMs: r.durationMs,
    steps: r.stepsJson ? (JSON.parse(r.stepsJson) as ExecutionStepLog[]) : undefined,
    createdAt: r.createdAt,
  };
}

export const ITEM_LOG_PAGE_DEFAULT_LIMIT = 200;
export const ITEM_LOG_PAGE_MAX_LIMIT = 1000;

/**
 * One page of an execution's item logs (same ordering as `getExecutionDetail`: itemIndex, then createdAt),
 * optionally filtered by status, plus per-status counts over ALL item logs of the execution.
 * Lets the Drawer / Audit Logs show bulk runs without loading every row (20k rows ≈ 60 MB of JSON).
 * Returns null when the execution does not exist.
 */
export async function listExecutionItemLogs(
  ctx: DbContext,
  executionId: string,
  query: ExecutionItemLogPageQuery = {}
): Promise<ExecutionItemLogPage | null> {
  const execRow = await ctx.db
    .select({ id: executions.id })
    .from(executions)
    .where(eq(executions.id, executionId))
    .get();
  if (!execRow) return null;

  const offset = Math.max(0, Math.floor(query.offset ?? 0));
  const limit = Math.min(
    ITEM_LOG_PAGE_MAX_LIMIT,
    Math.max(1, Math.floor(query.limit ?? ITEM_LOG_PAGE_DEFAULT_LIMIT))
  );
  const where = query.status
    ? and(eq(executionItemLogs.executionId, executionId), eq(executionItemLogs.status, query.status))
    : eq(executionItemLogs.executionId, executionId);

  const [countRows, pageRows] = await Promise.all([
    ctx.db
      .select({ status: executionItemLogs.status, n: drizzleSql<number>`count(*)` })
      .from(executionItemLogs)
      .where(eq(executionItemLogs.executionId, executionId))
      .groupBy(executionItemLogs.status)
      .all(),
    ctx.db
      .select()
      .from(executionItemLogs)
      .where(where)
      .orderBy(asc(executionItemLogs.itemIndex), asc(executionItemLogs.createdAt))
      .limit(limit)
      .offset(offset)
      .all(),
  ]);

  const statusCounts: Partial<Record<ItemStatus, number>> = {};
  let totalAll = 0;
  for (const c of countRows) {
    const n = Number(c.n) || 0;
    statusCounts[c.status as ItemStatus] = n;
    totalAll += n;
  }
  const total = query.status ? (statusCounts[query.status] ?? 0) : totalAll;

  const patchesByItemId =
    pageRows.length > 0 ? await listPatchesByExecutionId(ctx, executionId) : new Map();

  return {
    items: pageRows.map((r) => rowToExecutionItemLog(r, patchesByItemId.get(r.id))),
    total,
    totalAll,
    offset,
    limit,
    statusCounts,
  };
}

export async function getExecutionDetail(
  ctx: DbContext,
  executionId: string,
  view: ExecutionDetailViewOptions = {}
): Promise<ExecutionDetail | null> {
  const includeItems = view.items !== 'none';
  const includeOutputs = view.outputs !== 'none';
  const execRow = await ctx.db
    .select()
    .from(executions)
    .where(eq(executions.id, executionId))
    .get();
  if (!execRow) return null;

  const [nodeRows, itemRows, patchesByItemId] = await Promise.all([
    includeOutputs
      ? ctx.db
          .select()
          .from(executionNodeRuns)
          .where(eq(executionNodeRuns.executionId, executionId))
          .all()
      : ctx.db
          .select({
            id: executionNodeRuns.id,
            executionId: executionNodeRuns.executionId,
            nodeId: executionNodeRuns.nodeId,
            nodeType: executionNodeRuns.nodeType,
            nodeLabel: executionNodeRuns.nodeLabel,
            status: executionNodeRuns.status,
            itemCount: executionNodeRuns.itemCount,
            outputPreviewJson: executionNodeRuns.outputPreviewJson,
            outputJson: drizzleSql<string | null>`NULL`,
            error: executionNodeRuns.error,
            startedAt: executionNodeRuns.startedAt,
            finishedAt: executionNodeRuns.finishedAt,
          })
          .from(executionNodeRuns)
          .where(eq(executionNodeRuns.executionId, executionId))
          .all(),
    includeItems
      ? ctx.db
          .select()
          .from(executionItemLogs)
          .where(eq(executionItemLogs.executionId, executionId))
          .all()
      : Promise.resolve([] as Array<typeof executionItemLogs.$inferSelect>),
    includeItems
      ? listPatchesByExecutionId(ctx, executionId)
      : Promise.resolve(new Map() as Awaited<ReturnType<typeof listPatchesByExecutionId>>),
  ]);

  const nodeRuns: ExecutionNodeRun[] = nodeRows.map((n) => ({
    id: n.id,
    executionId: n.executionId,
    nodeId: n.nodeId,
    nodeType: n.nodeType as ExecutionNodeRun['nodeType'],
    nodeLabel: n.nodeLabel,
    status: n.status as ExecutionNodeRun['status'],
    itemCount: n.itemCount,
    outputPreview: n.outputPreviewJson ? JSON.parse(n.outputPreviewJson) : null,
    output: n.outputJson ? JSON.parse(n.outputJson) : null,
    error: n.error,
    startedAt: n.startedAt,
    finishedAt: n.finishedAt,
  }));

  const itemLogs: ExecutionItemLog[] = itemRows
    .sort((a, b) => a.itemIndex - b.itemIndex || a.createdAt.localeCompare(b.createdAt))
    .map((r) => rowToExecutionItemLog(r, patchesByItemId.get(r.id)));

  return {
    id: execRow.id,
    workflowId: execRow.workflowId,
    workflowName: execRow.workflowName,
    env: execRow.env as EnvType,
    mode: execRow.mode as ExecutionMode,
    targetNodeId: execRow.targetNodeId,
    parentExecutionId: execRow.parentExecutionId,
    triggeredBy: execRow.triggeredBy,
    triggerType: (execRow.triggerType || 'manual') as TriggerType,
    status: execRow.status as ExecutionDetail['status'],
    totalItems: execRow.totalItems,
    successCount: execRow.successCount,
    failedCount: execRow.failedCount,
    skippedCount: execRow.skippedCount,
    exportFileName: execRow.exportFileName,
    error: execRow.error,
    startedAt: execRow.startedAt,
    finishedAt: execRow.finishedAt,
    nodeRuns,
    itemLogs,
    ...(includeItems ? {} : { itemLogsOmitted: true }),
    ...(includeOutputs ? {} : { nodeOutputsOmitted: true }),
  };
}

export async function getExecutionFailureSummary(
  ctx: DbContext,
  executionId: string,
  options: {
    forbidProd?: boolean;
    sampleSize?: number;
    maxItemIdsPerGroup?: number;
  } = {}
): Promise<ExecutionFailureSummary> {
  const detail = await getExecutionDetail(ctx, executionId);
  if (!detail) {
    throw new Error(`Execution "${executionId}" not found`);
  }
  if (options.forbidProd && detail.env === 'PROD') {
    throw new Error('MCP security guardrail: Cannot inspect PROD execution failures via MCP.');
  }
  return buildExecutionFailureSummary(detail, {
    sampleSize: options.sampleSize,
    maxItemIdsPerGroup: options.maxItemIdsPerGroup,
  });
}

export async function resumePausedExecution(
  ctx: DbContext,
  executionId: string,
  options: {
    retryFailed?: boolean;
    forbidProd?: boolean;
  } = {}
): Promise<{ ok: true; executionId: string; retryFailed: boolean }> {
  const execRow = await ctx.db
    .select()
    .from(executions)
    .where(eq(executions.id, executionId))
    .get();
  if (!execRow) {
    throw new Error(`Execution "${executionId}" not found`);
  }
  if (options.forbidProd && execRow.env === 'PROD') {
    throw new Error('MCP security guardrail: Cannot resume PROD executions via MCP.');
  }
  const retryFailed = options.retryFailed !== false;
  const resumed = runRegistry.resume(executionId, { retryFailed });
  if (!resumed) {
    if (execRow.status === 'paused') {
      throw new Error(
        `Execution "${executionId}" is marked paused in DB but is no longer live in memory (e.g. after server restart). Use mode="resume_incomplete" with parentExecutionId="${executionId}" to continue.`
      );
    }
    throw new Error(
      `Execution "${executionId}" is not paused (current status: "${execRow.status}").`
    );
  }
  return { ok: true, executionId, retryFailed };
}

export interface WaitForExecutionResult {
  executionId: string;
  status: ExecutionDetail['status'];
  done: boolean;
  paused: boolean;
  timedOut: boolean;
  triggeredCondition: 'completed' | 'paused' | 'fail_threshold' | 'timeout';
  liveSnapshot: ActiveExecutionSnapshot | null;
  failureSummary: ExecutionFailureSummary;
}

export async function waitForExecutionProgress(
  ctx: DbContext,
  executionId: string,
  options: {
    timeoutMs?: number;
    stopOnFailCount?: number;
    stopExecutionOnThreshold?: boolean;
    forbidProd?: boolean;
    sampleSize?: number;
    maxItemIdsPerGroup?: number;
  } = {}
): Promise<WaitForExecutionResult> {
  const execRow = await ctx.db
    .select()
    .from(executions)
    .where(eq(executions.id, executionId))
    .get();
  if (!execRow) {
    throw new Error(`Execution "${executionId}" not found`);
  }
  if (options.forbidProd && execRow.env === 'PROD') {
    throw new Error('MCP security guardrail: Cannot wait on PROD executions via MCP.');
  }

  const timeoutMs = Math.max(100, Math.min(120_000, Math.floor(options.timeoutMs ?? 30_000)));
  const stopOnFailCount =
    typeof options.stopOnFailCount === 'number' && options.stopOnFailCount > 0
      ? Math.floor(options.stopOnFailCount)
      : null;

  const handle = runRegistry.get(executionId);

  let triggeredCondition: WaitForExecutionResult['triggeredCondition'] = 'completed';

  if (!handle || handle.finished) {
    triggeredCondition = execRow.status === 'paused' ? 'paused' : 'completed';
  } else if (handle.paused) {
    triggeredCondition = 'paused';
  } else if (stopOnFailCount !== null && handle.snapshot.failedCount >= stopOnFailCount) {
    triggeredCondition = 'fail_threshold';
    if (options.stopExecutionOnThreshold) {
      runRegistry.stop(executionId);
    }
  } else {
    triggeredCondition = await new Promise<WaitForExecutionResult['triggeredCondition']>(
      (resolve) => {
        let settled = false;
        const finish = (cond: WaitForExecutionResult['triggeredCondition']) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          handle.emitter.off('event', onEvent);
          resolve(cond);
        };

        const onEvent = (ev: ExecutionStreamEvent) => {
          if (ev.type === 'execution:finished') {
            finish('completed');
            return;
          }
          if (ev.type === 'execution:paused') {
            finish('paused');
            return;
          }
          if (
            stopOnFailCount !== null &&
            ((ev.type === 'item:logged' && ev.item.status === 'failed') ||
              ev.type === 'loop:progress') &&
            handle.snapshot.failedCount >= stopOnFailCount
          ) {
            if (options.stopExecutionOnThreshold) {
              runRegistry.stop(executionId);
            }
            finish('fail_threshold');
          }
        };

        const timer = setTimeout(() => finish('timeout'), timeoutMs);
        timer.unref?.();
        handle.emitter.on('event', onEvent);

        // Re-check immediately after attaching listener to close any race window
        if (handle.finished) {
          finish('completed');
        } else if (handle.paused) {
          finish('paused');
        } else if (stopOnFailCount !== null && handle.snapshot.failedCount >= stopOnFailCount) {
          if (options.stopExecutionOnThreshold) {
            runRegistry.stop(executionId);
          }
          finish('fail_threshold');
        }
      }
    );
  }

  const detail = await getExecutionDetail(ctx, executionId);
  if (!detail) {
    throw new Error(`Execution "${executionId}" not found`);
  }
  const failureSummary = buildExecutionFailureSummary(detail, {
    sampleSize: options.sampleSize,
    maxItemIdsPerGroup: options.maxItemIdsPerGroup,
  });
  const done =
    detail.status === 'completed' || detail.status === 'failed' || detail.status === 'stopped';

  return {
    executionId,
    status: detail.status,
    done,
    paused: detail.status === 'paused',
    timedOut: triggeredCondition === 'timeout',
    triggeredCondition,
    liveSnapshot: runRegistry.getSnapshot(executionId) ?? null,
    failureSummary,
  };
}
