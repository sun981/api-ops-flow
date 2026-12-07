import type {
  ActiveExecutionSnapshot,
  ActiveTasksStreamEvent,
  ArrayFieldMappingRule,
  CodeExecutionMode,
  CodeLanguage,
  ComponentPort,
  Connection,
  ConnectionKind,
  CustomNodeDefinition,
  CustomNodeKind,
  CustomNodeParam,
  DbConnectionEnvConfig,
  DbDialect,
  DraftTracePreviewResult,
  EnvType,
  ExecutionDetail,
  ExecutionDetailViewOptions,
  ExecutionItemLogPage,
  ExecutionItemLogPageQuery,
  ExecutionFailureSummary,
  ExecutionItemPatch,
  ExecutionMode,
  ExecutionNodeOutputResponse,
  ExecutionStepLog,
  ExecutionStreamEvent,
  ExecutionSummary,
  FieldMappingRule,
  HandbookPage,
  HandbookPageSummary,
  HeaderEntry,
  LocalFileRootsConfig,
  MappingPreset,
  McpAuditLogDetail,
  McpAuditLogSummary,
  McpAuditStats,
  McpAuditStatus,
  NodeCommentSummary,
  NotifyOn,
  ParsedDevToolsSnippet,
  Project,
  ProjectColor,
  ReviewStatus,
  SqlQueryConfig,
  SqlQueryPreviewResult,
  SqlTableInput,
  TargetField,
  UploadedFileMeta,
  UserAccount,
  UserRole,
  WikiExportBundle,
  WikiHeaderSpec,
  WikiHttpMethod,
  WikiPage,
  WikiPageRevision,
  WikiPageSummary,
  WikiPageType,
  WikiQueryParamSpec,
  WikiShelf,
  WikiSource,
  WikiVerificationStatus,
  Workflow,
  WorkflowListItem,
  WorkflowAutomationSettings,
  WorkflowChangeDraft,
  WorkflowExportBundle,
  WorkflowGraph,
  WorkflowLiveEvent,
  WorkflowNodeComment,
  WorkflowStreamMessage,
  WorkflowVersionSummary,
  WorkflowVersionDiff,
} from '@api-ops/shared';

/** Thrown by `api.updateWorkflow` when the server's workflow revision moved on (HTTP 409). */
export class WorkflowConflictError extends Error {
  current: { revision: number; updatedAt: string; reviewStatus: ReviewStatus };

  constructor(current: { revision: number; updatedAt: string; reviewStatus: ReviewStatus }) {
    super('Workflow was changed elsewhere');
    this.name = 'WorkflowConflictError';
    this.current = current;
  }
}

type LiveStreamMessage = WorkflowStreamMessage | ActiveTasksStreamEvent;

interface LiveStreamSubscriber {
  onMessage: (msg: LiveStreamMessage) => void;
  /** Stream (re)connected. `isResync`: after a drop. `joinedOpenStream`: subscribed to an already-open stream. */
  onHello?: (isResync: boolean, joinedOpenStream: boolean) => void;
  onDrop?: () => void;
}

/**
 * ONE ref-counted EventSource per tab for `/api/events/stream` (workflow live-sync AND
 * active-task events). HTTP/1.1 allows ~6 connections per host across all tabs, so each tab
 * must not hold several permanent streams. Reconnects with backoff when the browser gives up
 * (e.g. 401 before login or after session expiry — EventSource never retries non-200s itself).
 */
const liveStream = (() => {
  const subs = new Set<LiveStreamSubscriber>();
  let es: EventSource | null = null;
  let connected = false;
  let droppedSinceHello = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryDelayMs = 1000;

  const connect = () => {
    retryTimer = null;
    if (es || subs.size === 0) return;
    const source = new EventSource('/api/events/stream');
    es = source;
    source.onmessage = (raw) => {
      let msg: LiveStreamMessage;
      try {
        msg = JSON.parse(raw.data) as LiveStreamMessage;
      } catch {
        return;
      }
      if (msg.type === 'hello') {
        const isResync = droppedSinceHello;
        connected = true;
        droppedSinceHello = false;
        retryDelayMs = 1000;
        for (const s of [...subs]) s.onHello?.(isResync, false);
        return;
      }
      for (const s of [...subs]) s.onMessage(msg);
    };
    source.onerror = () => {
      connected = false;
      droppedSinceHello = true;
      for (const s of [...subs]) s.onDrop?.();
      if (source.readyState === EventSource.CLOSED) {
        source.close();
        if (es === source) es = null;
        if (subs.size > 0 && !retryTimer) {
          retryTimer = setTimeout(connect, retryDelayMs);
          retryDelayMs = Math.min(retryDelayMs * 2, 30_000);
        }
      }
    };
  };

  return {
    subscribe(sub: LiveStreamSubscriber): () => void {
      subs.add(sub);
      if (es && connected) {
        queueMicrotask(() => {
          if (subs.has(sub)) sub.onHello?.(false, true);
        });
      } else if (!es && !retryTimer) {
        connect();
      }
      return () => {
        subs.delete(sub);
        if (subs.size === 0) {
          if (retryTimer) clearTimeout(retryTimer);
          retryTimer = null;
          es?.close();
          es = null;
          connected = false;
          droppedSinceHello = false;
          retryDelayMs = 1000;
        }
      };
    },
  };
})();

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const hasBody = init?.body !== undefined && init?.body !== null;
  const res = await fetch(url, {
    credentials: 'include',
    ...init,
    headers: {
      ...(hasBody && !(init?.body instanceof FormData)
        ? { 'Content-Type': 'application/json' }
        : {}),
      ...(init?.headers ?? {}),
    },
  });

  if (!res.ok) {
    let payload: Record<string, unknown> = {};
    try {
      payload = (await res.json()) as Record<string, unknown>;
    } catch {
      // ignore
    }
    const err = new Error(
      typeof payload.error === 'string'
        ? payload.error
        : typeof payload.message === 'string'
          ? payload.message
          : `Request failed (${res.status})`
    ) as Error & { status?: number; payload?: Record<string, unknown> };
    err.status = res.status;
    err.payload = payload;
    throw err;
  }
  return (await res.json()) as T;
}

export interface WorkflowUpdateInput {
  name?: string;
  description?: string;
  projectId?: string | null;
  defaultEnv?: EnvType;
  isLocked?: boolean;
  graph?: WorkflowGraph;
  /** Optimistic-concurrency guard: server answers 409 if its revision differs. */
  expectedRevision?: number;
  /** Explicit human overwrite of a newer server revision. */
  force?: boolean;
}

async function putWorkflow<T>(id: string, input: WorkflowUpdateInput, query: string): Promise<T> {
  try {
    const res = await apiFetch<{ item: T }>(`/api/workflows/${id}${query}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    });
    return res.item;
  } catch (err) {
    const e = err as Error & { status?: number; payload?: Record<string, unknown> };
    if (e.status === 409 && e.payload?.error === 'workflow_conflict') {
      throw new WorkflowConflictError(e.payload.current as WorkflowConflictError['current']);
    }
    throw err;
  }
}

const NODE_OUTPUT_CACHE_MAX = 20;
const nodeOutputCache = new Map<string, ExecutionNodeOutputResponse>();
const nodeOutputInflight = new Map<string, Promise<ExecutionNodeOutputResponse>>();

export function clearExecutionNodeOutputCache(): void {
  nodeOutputCache.clear();
}

export const api = {
  // Connections
  async listConnections(): Promise<Connection[]> {
    const res = await apiFetch<{ items: Connection[] }>('/api/connections');
    return res.items;
  },

  async saveConnection(input: {
    id?: string;
    name: string;
    description?: string;
    kind?: ConnectionKind;
    envs: Record<
      EnvType,
      { baseUrl?: string; headers?: HeaderEntry[]; dbConfig?: DbConnectionEnvConfig }
    >;
  }): Promise<Connection> {
    const method = input.id ? 'PUT' : 'POST';
    const url = input.id ? `/api/connections/${input.id}` : '/api/connections';
    const res = await apiFetch<{ item: Connection }>(url, {
      method,
      body: JSON.stringify(input),
    });
    return res.item;
  },

  async testDbConnection(
    connectionId: string,
    env: EnvType
  ): Promise<{ ok: true; dialect: DbDialect; version: string; durationMs: number }> {
    return apiFetch(`/api/connections/${connectionId}/test-db`, {
      method: 'POST',
      body: JSON.stringify({ env }),
    });
  },

  async inspectDbSchema(
    connectionId: string,
    env: EnvType,
    table?: string
  ): Promise<{
    dialect: DbDialect;
    tables: Array<{
      name: string;
      columns: Array<{ name: string; type: string; nullable: boolean; isPrimaryKey: boolean }>;
    }>;
    durationMs: number;
  }> {
    return apiFetch(`/api/connections/${connectionId}/db-schema`, {
      method: 'POST',
      body: JSON.stringify({ env, table }),
    });
  },

  async deleteConnection(id: string): Promise<void> {
    await apiFetch(`/api/connections/${id}`, { method: 'DELETE' });
  },

  // Schema Discovery via GET
  async fetchSchemaSample(params: {
    connectionId?: string;
    env: EnvType;
    path: string;
    dataPath?: string;
  }): Promise<{
    url: string;
    httpStatus: number;
    durationMs: number;
    maskedHeaders: Record<string, string>;
    sampleResponse: unknown;
    candidatePaths: string[];
    dataPath: string;
    targetFields: TargetField[];
    fetchedAt: string;
  }> {
    return apiFetch('/api/schema/fetch-sample', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  },

  // Projects
  async listProjects(): Promise<{
    items: Project[];
    unassignedCount: number;
    totalWorkflowCount: number;
  }> {
    return apiFetch('/api/projects');
  },

  async createProject(input: {
    name: string;
    description?: string;
    color?: ProjectColor;
  }): Promise<Project> {
    const res = await apiFetch<{ item: Project }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return res.item;
  },

  async updateProject(
    id: string,
    input: { name?: string; description?: string; color?: ProjectColor }
  ): Promise<Project> {
    const res = await apiFetch<{ item: Project }>(`/api/projects/${id}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    });
    return res.item;
  },

  async deleteProject(id: string): Promise<{ ok: boolean; unassignedWorkflowCount: number }> {
    return apiFetch(`/api/projects/${id}`, { method: 'DELETE' });
  },

  // Workflows
  /** List items carry node/edge counts but no graph; open one with `getWorkflow(id)`. */
  async listWorkflows(projectId?: string): Promise<WorkflowListItem[]> {
    const params = new URLSearchParams({ graph: 'none' });
    if (projectId) params.set('projectId', projectId);
    const res = await apiFetch<{ items: WorkflowListItem[] }>(`/api/workflows?${params.toString()}`);
    return res.items;
  },

  async createWorkflow(input: {
    name: string;
    description?: string;
    projectId?: string | null;
    defaultEnv?: EnvType;
    graph?: WorkflowGraph;
  }): Promise<Workflow> {
    const res = await apiFetch<{ item: Workflow }>('/api/workflows', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return res.item;
  },

  async updateWorkflow(id: string, input: WorkflowUpdateInput): Promise<Workflow> {
    return putWorkflow<Workflow>(id, input, '');
  },

  /** Same as `updateWorkflow` but the response omits the graph (`?graph=none`). */
  async saveWorkflow(id: string, input: WorkflowUpdateInput): Promise<WorkflowListItem> {
    return putWorkflow<WorkflowListItem>(id, input, '?graph=none');
  },

  async getWorkflow(id: string): Promise<Workflow> {
    const res = await apiFetch<{ item: Workflow }>(`/api/workflows/${id}`);
    return res.item;
  },

  async duplicateWorkflow(id: string): Promise<Workflow> {
    const res = await apiFetch<{ item: Workflow }>(`/api/workflows/${id}/duplicate`, {
      method: 'POST',
    });
    return res.item;
  },

  async deleteWorkflow(id: string): Promise<void> {
    await apiFetch(`/api/workflows/${id}`, { method: 'DELETE' });
  },

  // Excel upload/parse
  async parseSpreadsheet(
    file: File,
    sheet?: string
  ): Promise<{
    fileName: string;
    sheets: string[];
    sheetName: string;
    columns: string[];
    rows: Record<string, unknown>[];
  }> {
    const fd = new FormData();
    fd.append('file', file);
    const qs = sheet ? `?sheet=${encodeURIComponent(sheet)}` : '';
    return apiFetch(`/api/excel/parse${qs}`, {
      method: 'POST',
      body: fd,
    });
  },

  // Uploaded File Vault (for HTTP multipart/form-data file uploads & MCP)
  async listUploadedFiles(limit = 100): Promise<UploadedFileMeta[]> {
    const res = await apiFetch<{ items: UploadedFileMeta[] }>(`/api/files?limit=${limit}`);
    return res.items;
  },

  async uploadFile(file: File): Promise<UploadedFileMeta> {
    const fd = new FormData();
    fd.append('file', file);
    const res = await apiFetch<{ item: UploadedFileMeta }>('/api/files', {
      method: 'POST',
      body: fd,
    });
    return res.item;
  },

  async deleteUploadedFile(id: string): Promise<void> {
    await apiFetch(`/api/files/${id}`, { method: 'DELETE' });
  },

  getUploadedFileDownloadUrl(id: string): string {
    return `/api/files/${id}/download`;
  },

  // Local Path Allowed Folders (sandbox allowlist for HTTP multipart local_path)
  async getLocalFileRoots(): Promise<LocalFileRootsConfig> {
    return apiFetch<LocalFileRootsConfig>('/api/files/local-roots');
  },

  async updateLocalFileRoots(roots: string[]): Promise<LocalFileRootsConfig> {
    return apiFetch<LocalFileRootsConfig>('/api/files/local-roots', {
      method: 'PUT',
      body: JSON.stringify({ roots }),
    });
  },

  async checkLocalFilePath(localPath: string): Promise<{
    ok: boolean;
    exists: boolean;
    resolvedPath: string;
    matchedRoot: string | null;
    fileName: string;
    sizeBytes: number;
    mimeType: string;
    error?: string;
  }> {
    return apiFetch('/api/files/local-check', {
      method: 'POST',
      body: JSON.stringify({ localPath }),
    });
  },

  // Mapping Presets
  async listPresets(): Promise<MappingPreset[]> {
    const res = await apiFetch<{ items: MappingPreset[] }>('/api/presets');
    return res.items;
  },

  async savePreset(input: {
    name: string;
    description?: string;
    targetFields: TargetField[];
    mappings: FieldMappingRule[];
    arrayMappings?: ArrayFieldMappingRule[];
  }): Promise<MappingPreset> {
    const res = await apiFetch<{ item: MappingPreset }>('/api/presets', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return res.item;
  },

  async deletePreset(id: string): Promise<void> {
    await apiFetch(`/api/presets/${id}`, { method: 'DELETE' });
  },

  // Executions & Audit Logs
  async inspectRisk(params: {
    graph: WorkflowGraph;
    mode: ExecutionMode;
    targetNodeId?: string;
  }): Promise<{
    hasMutatingRequests: boolean;
    mutatingActions: Array<{ nodeId: string; label: string; method: string; path: string }>;
    estimatedRows: number;
  }> {
    return apiFetch('/api/executions/inspect-risk', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  },

  async startExecution(params: {
    workflowId: string;
    env: EnvType;
    mode: ExecutionMode;
    targetNodeId?: string;
    parentExecutionId?: string;
    confirmProd?: boolean;
    graphOverride?: WorkflowGraph;
  }): Promise<ExecutionSummary> {
    const res = await apiFetch<{ execution: ExecutionSummary }>('/api/executions/run', {
      method: 'POST',
      body: JSON.stringify(params),
    });
    return res.execution;
  },

  async stopExecution(executionId: string): Promise<void> {
    await apiFetch(`/api/executions/${executionId}/stop`, { method: 'POST' });
  },

  async resumeExecution(
    executionId: string,
    retryFailed = true
  ): Promise<{ ok: boolean; executionId: string; retryFailed: boolean }> {
    return apiFetch(`/api/executions/${executionId}/resume`, {
      method: 'POST',
      body: JSON.stringify({ retryFailed }),
    });
  },

  async getFailureSummary(executionId: string): Promise<ExecutionFailureSummary> {
    const res = await apiFetch<{ summary: ExecutionFailureSummary }>(
      `/api/executions/${executionId}/failure-summary`
    );
    return res.summary;
  },

  async listExecutions(filters?: {
    workflowId?: string;
    projectId?: string;
    env?: string;
    status?: string;
  }): Promise<ExecutionSummary[]> {
    const params = new URLSearchParams();
    if (filters?.workflowId) params.set('workflowId', filters.workflowId);
    if (filters?.projectId) params.set('projectId', filters.projectId);
    if (filters?.env) params.set('env', filters.env);
    if (filters?.status) params.set('status', filters.status);
    const qs = params.toString() ? `?${params.toString()}` : '';
    const res = await apiFetch<{ items: ExecutionSummary[] }>(`/api/executions${qs}`);
    return res.items;
  },

  /**
   * Full detail by default. Pass `{ items: 'none', outputs: 'capped' }` for lightweight canvas
   * hydration (or `{ items: 'none', outputs: 'none' }` for status-only probes) — a 20k-row bulk
   * run is ~76–135 MB of JSON in full.
   */
  async getExecutionDetail(id: string, view?: ExecutionDetailViewOptions): Promise<ExecutionDetail> {
    const params = new URLSearchParams();
    if (view?.items) params.set('items', view.items);
    if (view?.outputs) params.set('outputs', view.outputs);
    const qs = params.toString() ? `?${params.toString()}` : '';
    const res = await apiFetch<{ item: ExecutionDetail }>(`/api/executions/${id}${qs}`);
    return res.item;
  },

  /**
   * Lazily fetches the full output of a single node run (reconstructing full loop items + Merge
   * `extra` from `execution_item_logs` when externalized). Results are cached in-memory per
   * `(executionId, nodeId)` with bounded LRU eviction and in-flight request deduplication.
   */
  async getExecutionNodeOutput(
    executionId: string,
    nodeId: string
  ): Promise<ExecutionNodeOutputResponse> {
    const cacheKey = `${executionId}::${nodeId}`;
    const cached = nodeOutputCache.get(cacheKey);
    if (cached) {
      // Refresh LRU position
      nodeOutputCache.delete(cacheKey);
      nodeOutputCache.set(cacheKey, cached);
      return cached;
    }
    const inflight = nodeOutputInflight.get(cacheKey);
    if (inflight) return inflight;

    const req = apiFetch<ExecutionNodeOutputResponse>(
      `/api/executions/${encodeURIComponent(executionId)}/node-runs/${encodeURIComponent(nodeId)}/output`
    )
      .then((res) => {
        nodeOutputInflight.delete(cacheKey);
        if (nodeOutputCache.size >= NODE_OUTPUT_CACHE_MAX) {
          const oldestKey = nodeOutputCache.keys().next().value;
          if (oldestKey !== undefined) nodeOutputCache.delete(oldestKey);
        }
        nodeOutputCache.set(cacheKey, res);
        return res;
      })
      .catch((err) => {
        nodeOutputInflight.delete(cacheKey);
        throw err;
      });

    nodeOutputInflight.set(cacheKey, req);
    return req;
  },

  /** One page of item logs (+ per-status counts over the whole execution). Max `limit` is 1000. */
  async listExecutionItems(
    id: string,
    query: ExecutionItemLogPageQuery = {}
  ): Promise<ExecutionItemLogPage> {
    const params = new URLSearchParams();
    if (query.offset !== undefined) params.set('offset', String(query.offset));
    if (query.limit !== undefined) params.set('limit', String(query.limit));
    if (query.status) params.set('status', query.status);
    const qs = params.toString() ? `?${params.toString()}` : '';
    return apiFetch<ExecutionItemLogPage>(`/api/executions/${id}/items${qs}`);
  },

  async patchExecutionItem(
    executionId: string,
    itemId: string,
    payload: {
      mappedPayload?: unknown;
      setFields?: Record<string, unknown>;
      originalRow?: Record<string, unknown>;
      reason?: string;
    }
  ): Promise<{ patch?: ExecutionItemPatch | null }> {
    const res = await apiFetch<{ item?: { patch?: ExecutionItemPatch | null } }>(
      `/api/executions/${executionId}/items/${itemId}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    );
    return { patch: res.item?.patch ?? null };
  },

  async listActiveExecutions(): Promise<{
    active: ActiveExecutionSnapshot[];
    recent: ActiveExecutionSnapshot[];
  }> {
    return apiFetch('/api/executions/active');
  },

  /**
   * Global live-sync stream (workflow / draft / comment changes). `hello` is not forwarded;
   * it signals (re)connection — `isResync` is true when it follows a dropped connection.
   */
  subscribeWorkflowEvents(
    onEvent: (ev: WorkflowLiveEvent) => void,
    onStatus: (status: 'connected' | 'reconnecting', isResync: boolean) => void
  ): () => void {
    return liveStream.subscribe({
      onMessage: (msg) => {
        if (msg.type === 'hello' || msg.type.startsWith('active:')) return;
        onEvent(msg as WorkflowLiveEvent);
      },
      onHello: (isResync) => onStatus('connected', isResync),
      onDrop: () => onStatus('reconnecting', false),
    });
  },

  /** Active-task events share the single multiplexed live stream (see `liveStream`). */
  subscribeActiveTasks(
    onEvent: (ev: ActiveTasksStreamEvent) => void,
    onConnectionChange?: (connected: boolean) => void
  ): () => void {
    let closed = false;
    const unsubscribe = liveStream.subscribe({
      onMessage: (msg) => {
        if (msg.type.startsWith('active:')) onEvent(msg as ActiveTasksStreamEvent);
      },
      onHello: (_isResync, joinedOpenStream) => {
        onConnectionChange?.(true);
        // Joined an already-open stream: its `active:snapshot` was sent before we subscribed.
        if (joinedOpenStream) {
          void apiFetch<{ active: ActiveExecutionSnapshot[]; recent: ActiveExecutionSnapshot[] }>(
            '/api/executions/active'
          )
            .then((snap) => {
              if (!closed) onEvent({ type: 'active:snapshot', active: snap.active, recent: snap.recent });
            })
            .catch(() => undefined);
        }
      },
      onDrop: () => onConnectionChange?.(false),
    });
    return () => {
      closed = true;
      unsubscribe();
      onConnectionChange?.(false);
    };
  },

  subscribeExecutionStream(
    executionId: string,
    onEvent: (ev: ExecutionStreamEvent) => void,
    onDone?: () => void,
    onConnectionStateChange?: (state: 'connected' | 'reconnecting' | 'disconnected') => void
  ): () => void {
    let closed = false;
    let finished = false;
    let es: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let lastEventIndex = -1;
    let attempt = 0;

    const cleanup = () => {
      closed = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (es) {
        es.close();
        es = null;
      }
    };

    const scheduleReconnect = () => {
      if (closed || finished) return;
      attempt += 1;
      onConnectionStateChange?.(attempt >= 3 ? 'disconnected' : 'reconnecting');
      const delayMs = Math.min(10_000, 1_000 * Math.pow(2, Math.min(attempt - 1, 4)));
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        if (!closed && !finished) connect();
      }, delayMs);
    };

    const connect = () => {
      if (closed || finished) return;
      if (es) {
        es.close();
        es = null;
      }
      const qs = lastEventIndex >= 0 ? `?after=${lastEventIndex}` : '';
      const source = new EventSource(`/api/executions/${executionId}/stream${qs}`);
      es = source;

      source.onopen = () => {
        if (closed || finished || es !== source) return;
        attempt = 0;
        onConnectionStateChange?.('connected');
      };

      source.onmessage = (msg) => {
        if (closed || finished || es !== source) return;
        attempt = 0;
        if (msg.lastEventId) {
          const parsedId = Number(msg.lastEventId);
          if (Number.isInteger(parsedId) && parsedId > lastEventIndex) {
            lastEventIndex = parsedId;
          }
        }
        try {
          const parsed = JSON.parse(msg.data) as ExecutionStreamEvent;
          onEvent(parsed);
          if (parsed.type === 'execution:finished') {
            finished = true;
            cleanup();
            onDone?.();
          }
        } catch {
          // ignore parse error
        }
      };

      source.onerror = () => {
        if (closed || finished || es !== source) return;
        source.close();
        es = null;
        onConnectionStateChange?.(attempt >= 2 ? 'disconnected' : 'reconnecting');

        // Probe actual backend status before ever claiming the execution finished!
        // Status-only probe: skip item logs and node output blobs (can be 100+ MB on bulk runs).
        void fetch(`/api/executions/${executionId}?items=none&outputs=none`, {
          credentials: 'same-origin',
        })
          .then(async (res) => {
            if (closed || finished) return;
            if (res.status === 401 || res.status === 403) {
              onConnectionStateChange?.('disconnected');
              return;
            }
            if (res.ok) {
              const data = (await res.json()) as { item?: ExecutionDetail };
              if (
                data.item &&
                data.item.status !== 'running' &&
                data.item.status !== 'paused'
              ) {
                finished = true;
                cleanup();
                onEvent({ type: 'execution:finished', execution: data.item });
                onDone?.();
                return;
              }
            }
            scheduleReconnect();
          })
          .catch(() => {
            scheduleReconnect();
          });
      };
    };

    connect();
    return cleanup;
  },

  getExportDownloadUrl(executionId: string, format?: 'xlsx' | 'csv', file?: string): string {
    const qs = new URLSearchParams();
    if (format) qs.set('format', format);
    if (file) qs.set('file', file);
    const s = qs.toString();
    return s
      ? `/api/executions/${executionId}/export?${s}`
      : `/api/executions/${executionId}/export`;
  },

  async revealExportFile(
    executionId: string,
    file?: string
  ): Promise<{ ok: boolean; path: string; folder: string }> {
    return apiFetch(`/api/executions/${executionId}/export/reveal`, {
      method: 'POST',
      body: JSON.stringify(file ? { file } : {}),
    });
  },

  async revealExportByDownloadUrl(
    downloadUrl: string,
    fallbackFileName?: string
  ): Promise<{ ok: boolean; path: string; folder: string }> {
    const match = /^\/api\/executions\/([^/?]+)\/export(?:\?(.*))?$/.exec(downloadUrl);
    if (!match) throw new Error('Invalid export download URL');
    const execId = decodeURIComponent(match[1]);
    const params = new URLSearchParams(match[2] ?? '');
    const file = params.get('file') || fallbackFileName || undefined;
    return this.revealExportFile(execId, file);
  },

  // Code Node (JavaScript / Python)
  async getCodeRuntimes(): Promise<{
    javascript: { available: boolean; version: string };
    python: { available: boolean; binary: string | null };
  }> {
    return apiFetch('/api/code/runtimes');
  },

  async testCode(params: {
    language: CodeLanguage;
    mode?: CodeExecutionMode;
    code: string;
    timeoutMs?: number;
    inputs?: Record<string, unknown>;
    items?: unknown[];
    nodes?: Record<string, unknown>;
  }): Promise<{
    result: unknown;
    logs: string[];
    durationMs: number;
    language: CodeLanguage;
  }> {
    return apiFetch('/api/code/test', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  },

  async previewSqlQuery(params: {
    config: SqlQueryConfig;
    tables: SqlTableInput[];
    referenceId?: string | null;
    limit?: number;
  }): Promise<SqlQueryPreviewResult> {
    return apiFetch('/api/sql/preview', {
      method: 'POST',
      body: JSON.stringify({
        dialect: params.config.dialect,
        sql: params.config.sql,
        tables: params.tables,
        inputPorts: params.config.inputPorts,
        primaryPortId: params.config.primaryPortId,
        primaryKeyColumn: params.config.primaryKeyColumn,
        outputKeyColumn: params.config.outputKeyColumn,
        failOnKeyErrors: params.config.failOnKeyErrors,
        failOnOrphanChildRows: params.config.failOnOrphanChildRows,
        parseJsonColumns: params.config.parseJsonColumns,
        omitNullFields: params.config.omitNullFields,
        timeoutMs: params.config.timeoutMs,
        maxRows: params.config.maxRows,
        referenceId: params.referenceId ?? null,
        limit: params.limit ?? 50,
      }),
    });
  },

  // Workflow Review & Portable JSON Export/Import
  async reviewWorkflow(id: string, status: ReviewStatus, reviewNote = ''): Promise<Workflow> {
    const res = await apiFetch<{ item: Workflow }>(`/api/workflows/${id}/review`, {
      method: 'POST',
      body: JSON.stringify({ status, reviewNote }),
    });
    return res.item;
  },

  // Review AI Changes: Separate Drafts, Secret-Safe Diff, Trace Preview & Decisions
  async listWorkflowDrafts(workflowId: string): Promise<WorkflowChangeDraft[]> {
    const res = await apiFetch<{ items: WorkflowChangeDraft[] }>(
      `/api/workflows/${workflowId}/drafts`
    );
    return res.items;
  },

  async getWorkflowDraft(workflowId: string, draftId: string): Promise<WorkflowChangeDraft> {
    const res = await apiFetch<{ item: WorkflowChangeDraft }>(
      `/api/workflows/${workflowId}/drafts/${draftId}`
    );
    return res.item;
  },

  async previewWorkflowDraft(
    workflowId: string,
    draftId: string,
    params?: { referenceId?: string | null; env?: EnvType }
  ): Promise<DraftTracePreviewResult> {
    return apiFetch(`/api/workflows/${workflowId}/drafts/${draftId}/preview`, {
      method: 'POST',
      body: JSON.stringify(params ?? {}),
    });
  },

  async decideWorkflowDraft(
    workflowId: string,
    draftId: string,
    decision: 'approved' | 'changes_requested',
    note = ''
  ): Promise<{ item: WorkflowChangeDraft; workflow?: Workflow; appliedVersionNumber?: number }> {
    return apiFetch(`/api/workflows/${workflowId}/drafts/${draftId}/decision`, {
      method: 'POST',
      body: JSON.stringify({ decision, note }),
    });
  },

  async exportWorkflowJson(id: string, stripRows = true): Promise<WorkflowExportBundle> {
    return apiFetch<WorkflowExportBundle>(
      `/api/workflows/${id}/export?stripRows=${stripRows ? 'true' : 'false'}`
    );
  },

  async importWorkflowJson(params: {
    bundle: WorkflowExportBundle;
    nameOverride?: string;
    projectId?: string | null;
    connectionMap?: Record<string, string>;
    importCustomNodesAsApproved?: boolean;
  }): Promise<{
    item: Workflow;
    importedCustomNodesCount: number;
    remappedConnectionsCount: number;
  }> {
    return apiFetch('/api/workflows/import', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  },

  // Custom Nodes Registry & Review
  async listCustomNodes(status?: ReviewStatus): Promise<CustomNodeDefinition[]> {
    const qs = status ? `?status=${status}` : '';
    const res = await apiFetch<{ items: CustomNodeDefinition[] }>(`/api/custom-nodes${qs}`);
    return res.items;
  },

  async createCustomNode(input: {
    name: string;
    description?: string;
    kind?: CustomNodeKind;
    category?: CustomNodeDefinition['category'];
    color?: string;
    language?: CodeLanguage;
    mode?: CodeExecutionMode;
    timeoutMs?: number;
    paramsSchema?: CustomNodeParam[];
    code?: string;
    inputPorts?: ComponentPort[];
    outputPorts?: ComponentPort[];
    subGraph?: WorkflowGraph;
    sampleInput?: unknown[];
    reviewStatus?: ReviewStatus;
  }): Promise<CustomNodeDefinition> {
    const res = await apiFetch<{ item: CustomNodeDefinition }>('/api/custom-nodes', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return res.item;
  },

  async updateCustomNode(
    id: string,
    patch: Partial<{
      name: string;
      description: string;
      kind: CustomNodeKind;
      category: CustomNodeDefinition['category'];
      color: string;
      language: CodeLanguage;
      mode: CodeExecutionMode;
      timeoutMs: number;
      paramsSchema: CustomNodeParam[];
      code: string;
      inputPorts: ComponentPort[];
      outputPorts: ComponentPort[];
      subGraph: WorkflowGraph;
      sampleInput: unknown[];
      reviewStatus: ReviewStatus;
      reviewNote: string;
    }>
  ): Promise<CustomNodeDefinition> {
    const res = await apiFetch<{ item: CustomNodeDefinition }>(`/api/custom-nodes/${id}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
    return res.item;
  },

  async reviewCustomNode(
    id: string,
    status: ReviewStatus,
    reviewNote = ''
  ): Promise<CustomNodeDefinition> {
    const res = await apiFetch<{ item: CustomNodeDefinition }>(`/api/custom-nodes/${id}/review`, {
      method: 'POST',
      body: JSON.stringify({ status, reviewNote }),
    });
    return res.item;
  },

  async testCustomNode(
    id: string,
    overrides?: {
      sampleInput?: unknown[];
      params?: Record<string, unknown>;
      nodes?: Record<string, unknown>;
      env?: EnvType;
      dryRun?: boolean;
    }
  ): Promise<{
    result: unknown;
    logs: string[];
    durationMs: number;
    language: CodeLanguage;
    activePorts?: string[];
    portOutputs?: Record<string, unknown>;
    steps?: ExecutionStepLog[];
    innerNodeOutputs?: Record<string, unknown>;
    customNode: CustomNodeDefinition;
  }> {
    return apiFetch(`/api/custom-nodes/${id}/test`, {
      method: 'POST',
      body: JSON.stringify(overrides ?? {}),
    });
  },

  async deleteCustomNode(id: string): Promise<void> {
    await apiFetch(`/api/custom-nodes/${id}`, { method: 'DELETE' });
  },

  // MCP Server Settings
  async getMcpSettings(): Promise<{
    enabled: boolean;
    token: string;
    endpointUrl: string;
    tools: Array<{ name: string; description: string }>;
    clientConfigSnippet: Record<string, unknown>;
  }> {
    return apiFetch('/api/mcp/settings');
  },

  async setMcpEnabled(enabled: boolean): Promise<{ enabled: boolean; token: string }> {
    return apiFetch('/api/mcp/settings', {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    });
  },

  async rotateMcpToken(): Promise<{ enabled: boolean; token: string }> {
    return apiFetch('/api/mcp/settings/rotate-token', { method: 'POST' });
  },

  // MCP Audit & Context Telemetry
  async listMcpAuditLogs(query?: {
    toolName?: string;
    rpcMethod?: string;
    status?: McpAuditStatus;
    truncatedOnly?: boolean;
    minChars?: number;
    workflowId?: string;
    executionId?: string;
    search?: string;
    from?: string;
    to?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ items: McpAuditLogSummary[]; total: number; limit: number; offset: number }> {
    const params = new URLSearchParams();
    if (query?.toolName) params.set('toolName', query.toolName);
    if (query?.rpcMethod) params.set('rpcMethod', query.rpcMethod);
    if (query?.status) params.set('status', query.status);
    if (query?.truncatedOnly) params.set('truncatedOnly', 'true');
    if (query?.minChars !== undefined && query.minChars > 0) params.set('minChars', String(query.minChars));
    if (query?.workflowId) params.set('workflowId', query.workflowId);
    if (query?.executionId) params.set('executionId', query.executionId);
    if (query?.search) params.set('search', query.search);
    if (query?.from) params.set('from', query.from);
    if (query?.to) params.set('to', query.to);
    if (query?.limit !== undefined) params.set('limit', String(query.limit));
    if (query?.offset !== undefined) params.set('offset', String(query.offset));
    const qs = params.toString();
    return apiFetch(`/api/mcp/audit${qs ? `?${qs}` : ''}`);
  },

  async getMcpAuditStats(query?: {
    from?: string;
    to?: string;
    toolName?: string;
  }): Promise<McpAuditStats> {
    const params = new URLSearchParams();
    if (query?.from) params.set('from', query.from);
    if (query?.to) params.set('to', query.to);
    if (query?.toolName) params.set('toolName', query.toolName);
    const qs = params.toString();
    return apiFetch(`/api/mcp/audit/stats${qs ? `?${qs}` : ''}`);
  },

  async getMcpAuditLogDetail(id: string): Promise<McpAuditLogDetail> {
    const res = await apiFetch<{ item: McpAuditLogDetail }>(
      `/api/mcp/audit/${encodeURIComponent(id)}`
    );
    return res.item;
  },

  getMcpAuditExportUrl(
    query?: {
      toolName?: string;
      rpcMethod?: string;
      status?: McpAuditStatus;
      truncatedOnly?: boolean;
      search?: string;
      from?: string;
      to?: string;
    },
    format: 'jsonl' | 'csv' = 'jsonl'
  ): string {
    const params = new URLSearchParams();
    params.set('format', format);
    if (query?.toolName) params.set('toolName', query.toolName);
    if (query?.rpcMethod) params.set('rpcMethod', query.rpcMethod);
    if (query?.status) params.set('status', query.status);
    if (query?.truncatedOnly) params.set('truncatedOnly', 'true');
    if (query?.search) params.set('search', query.search);
    if (query?.from) params.set('from', query.from);
    if (query?.to) params.set('to', query.to);
    return `/api/mcp/audit/export?${params.toString()}`;
  },

  async clearMcpAuditLogs(olderThanDays?: number): Promise<{ deleted: number }> {
    const qs =
      olderThanDays !== undefined ? `?olderThanDays=${encodeURIComponent(String(olderThanDays))}` : '';
    return apiFetch(`/api/mcp/audit${qs}`, { method: 'DELETE' });
  },

  // Workflow Versioning, Diff & Rollback
  async listWorkflowVersions(workflowId: string): Promise<WorkflowVersionSummary[]> {
    const res = await apiFetch<{ items: WorkflowVersionSummary[] }>(
      `/api/workflows/${workflowId}/versions`
    );
    return res.items;
  },

  async diffWorkflowVersions(
    workflowId: string,
    fromVersionId: string,
    toVersionId: string
  ): Promise<WorkflowVersionDiff> {
    const qs = new URLSearchParams({ from: fromVersionId, to: toVersionId }).toString();
    const res = await apiFetch<{ diff: WorkflowVersionDiff }>(
      `/api/workflows/${workflowId}/versions/diff?${qs}`
    );
    return res.diff;
  },

  async rollbackWorkflowVersion(
    workflowId: string,
    versionId: string
  ): Promise<{ item: Workflow; version: WorkflowVersionSummary }> {
    return apiFetch(`/api/workflows/${workflowId}/versions/${versionId}/rollback`, {
      method: 'POST',
    });
  },

  // Workflow Automation (Cron / Webhook / Notifications)
  async getWorkflowAutomation(workflowId: string): Promise<{
    settings: WorkflowAutomationSettings;
    webhookUrl: string;
  }> {
    return apiFetch(`/api/workflows/${workflowId}/automation`);
  },

  async updateWorkflowAutomation(
    workflowId: string,
    patch: Partial<{
      scheduleEnabled: boolean;
      scheduleCron: string;
      webhookEnabled: boolean;
      notifyWebhookUrl: string;
      notifyOn: NotifyOn;
    }>
  ): Promise<{ settings: WorkflowAutomationSettings }> {
    return apiFetch(`/api/workflows/${workflowId}/automation`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  },

  async rotateWorkflowWebhookToken(workflowId: string): Promise<{ webhookToken: string }> {
    return apiFetch(`/api/workflows/${workflowId}/automation/rotate-webhook-token`, {
      method: 'POST',
    });
  },

  // Multi-User Auth & RBAC
  async getAuthStatus(): Promise<{ authEnabled: boolean; user: UserAccount | null }> {
    return apiFetch('/api/auth/status');
  },

  async login(
    username: string,
    password: string
  ): Promise<{ user: UserAccount; token: string; expiresAt: string }> {
    return apiFetch('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
  },

  async logout(): Promise<void> {
    await apiFetch('/api/auth/logout', { method: 'POST' });
  },

  async setAuthEnabled(authEnabled: boolean): Promise<{ authEnabled: boolean }> {
    return apiFetch('/api/auth/settings', {
      method: 'PUT',
      body: JSON.stringify({ authEnabled }),
    });
  },

  async listUsers(): Promise<UserAccount[]> {
    const res = await apiFetch<{ items: UserAccount[] }>('/api/users');
    return res.items;
  },

  async createUser(input: {
    username: string;
    displayName: string;
    password: string;
    role: UserRole;
  }): Promise<UserAccount> {
    const res = await apiFetch<{ item: UserAccount }>('/api/users', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return res.item;
  },

  async updateUser(
    id: string,
    input: {
      displayName?: string;
      role?: UserRole;
      isActive?: boolean;
      password?: string;
    }
  ): Promise<UserAccount> {
    const res = await apiFetch<{ item: UserAccount }>(`/api/users/${id}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    });
    return res.item;
  },

  async deleteUser(id: string): Promise<void> {
    await apiFetch(`/api/users/${id}`, { method: 'DELETE' });
  },

  // Built-in Handbook (read-only SDK reference + Code node guides)
  async listHandbookPages(): Promise<HandbookPageSummary[]> {
    const res = await apiFetch<{ items: HandbookPageSummary[] }>('/api/handbook');
    return res.items;
  },

  async getHandbookPage(id: string): Promise<HandbookPage> {
    const path = id.split('/').map(encodeURIComponent).join('/');
    const res = await apiFetch<{ page: HandbookPage }>(`/api/handbook/${path}`);
    return res.page;
  },

  // API Wiki (Knowledge Bookshelf)
  async listWikiShelves(): Promise<WikiShelf[]> {
    const res = await apiFetch<{ items: WikiShelf[] }>('/api/wiki/shelves');
    return res.items;
  },

  async createWikiShelf(input: {
    name: string;
    description?: string;
    color?: ProjectColor;
    icon?: string;
    connectionId?: string | null;
    overviewNotes?: string;
  }): Promise<WikiShelf> {
    const res = await apiFetch<{ item: WikiShelf }>('/api/wiki/shelves', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return res.item;
  },

  async updateWikiShelf(
    id: string,
    input: {
      name?: string;
      description?: string;
      color?: ProjectColor;
      icon?: string;
      connectionId?: string | null;
      overviewNotes?: string;
    }
  ): Promise<WikiShelf> {
    const res = await apiFetch<{ item: WikiShelf }>(`/api/wiki/shelves/${id}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    });
    return res.item;
  },

  async deleteWikiShelf(id: string): Promise<void> {
    await apiFetch(`/api/wiki/shelves/${id}`, { method: 'DELETE' });
  },

  async listWikiPages(filters?: {
    shelfId?: string;
    section?: string;
    pageType?: WikiPageType;
    source?: WikiSource;
    verificationStatus?: WikiVerificationStatus;
    method?: WikiHttpMethod;
    tag?: string;
    q?: string;
  }): Promise<WikiPageSummary[]> {
    const params = new URLSearchParams();
    if (filters?.shelfId) params.set('shelfId', filters.shelfId);
    if (filters?.section) params.set('section', filters.section);
    if (filters?.pageType) params.set('pageType', filters.pageType);
    if (filters?.source) params.set('source', filters.source);
    if (filters?.verificationStatus) params.set('verificationStatus', filters.verificationStatus);
    if (filters?.method) params.set('method', filters.method);
    if (filters?.tag) params.set('tag', filters.tag);
    if (filters?.q) params.set('q', filters.q);
    const qs = params.toString() ? `?${params.toString()}` : '';
    const res = await apiFetch<{ items: WikiPageSummary[] }>(`/api/wiki/pages${qs}`);
    return res.items;
  },

  async getWikiPage(id: string): Promise<WikiPage> {
    const res = await apiFetch<{ item: WikiPage }>(`/api/wiki/pages/${id}`);
    return res.item;
  },

  async createWikiPage(input: {
    shelfId: string;
    title: string;
    section?: string;
    pageType?: WikiPageType;
    source?: WikiSource;
    httpMethod?: WikiHttpMethod | null;
    path?: string;
    queryParams?: WikiQueryParamSpec[];
    requiredHeaders?: WikiHeaderSpec[];
    requestSampleJson?: string;
    responseSampleJson?: string;
    tags?: string[];
    content?: string;
  }): Promise<{ item: WikiPage; redactedHeaders: string[] }> {
    return apiFetch('/api/wiki/pages', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async updateWikiPage(
    id: string,
    input: {
      shelfId?: string;
      title?: string;
      section?: string;
      pageType?: WikiPageType;
      source?: WikiSource;
      httpMethod?: WikiHttpMethod | null;
      path?: string;
      queryParams?: WikiQueryParamSpec[];
      requiredHeaders?: WikiHeaderSpec[];
      requestSampleJson?: string;
      responseSampleJson?: string;
      tags?: string[];
      content?: string;
      changeSummary?: string;
    }
  ): Promise<{ item: WikiPage; redactedHeaders: string[] }> {
    return apiFetch(`/api/wiki/pages/${id}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  },

  async verifyWikiPage(id: string): Promise<WikiPage> {
    const res = await apiFetch<{ item: WikiPage }>(`/api/wiki/pages/${id}/verify`, {
      method: 'POST',
    });
    return res.item;
  },

  async deleteWikiPage(id: string): Promise<void> {
    await apiFetch(`/api/wiki/pages/${id}`, { method: 'DELETE' });
  },

  async listWikiPageRevisions(id: string): Promise<WikiPageRevision[]> {
    const res = await apiFetch<{ items: WikiPageRevision[] }>(`/api/wiki/pages/${id}/revisions`);
    return res.items;
  },

  async revertWikiPageRevision(pageId: string, revisionId: string): Promise<WikiPage> {
    const res = await apiFetch<{ item: WikiPage }>(
      `/api/wiki/pages/${pageId}/revert/${revisionId}`,
      { method: 'POST' }
    );
    return res.item;
  },

  async parseDevToolsSnippet(snippet: string): Promise<ParsedDevToolsSnippet> {
    const res = await apiFetch<{ parsed: ParsedDevToolsSnippet }>('/api/wiki/parse-snippet', {
      method: 'POST',
      body: JSON.stringify({ snippet }),
    });
    return res.parsed;
  },

  async exportWikiBundle(shelfId?: string): Promise<WikiExportBundle> {
    const qs = shelfId ? `?shelfId=${encodeURIComponent(shelfId)}` : '';
    return apiFetch(`/api/wiki/export${qs}`);
  },

  async importWikiBundle(
    bundle: WikiExportBundle,
    overwriteExistingPages = false
  ): Promise<{
    createdShelves: number;
    mergedShelves: number;
    createdPages: number;
    updatedPages: number;
    skippedPages: number;
  }> {
    return apiFetch('/api/wiki/import', {
      method: 'POST',
      body: JSON.stringify({ bundle, overwriteExistingPages }),
    });
  },

  async getWikiMdSyncSettings(): Promise<{
    enabled: boolean;
    dirPath: string;
    resolvedDir: string;
    exists: boolean;
    fileCount: number;
    lastSyncedAt: string | null;
  }> {
    const res = await apiFetch<{
      settings: {
        enabled: boolean;
        dirPath: string;
        resolvedDir: string;
        exists: boolean;
        fileCount: number;
        lastSyncedAt: string | null;
      };
    }>('/api/wiki/md-sync/settings');
    return res.settings;
  },

  async updateWikiMdSyncSettings(patch: {
    enabled?: boolean;
    dirPath?: string;
  }): Promise<{
    enabled: boolean;
    dirPath: string;
    resolvedDir: string;
    exists: boolean;
    fileCount: number;
    lastSyncedAt: string | null;
  }> {
    const res = await apiFetch<{
      settings: {
        enabled: boolean;
        dirPath: string;
        resolvedDir: string;
        exists: boolean;
        fileCount: number;
        lastSyncedAt: string | null;
      };
    }>('/api/wiki/md-sync/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
    return res.settings;
  },

  async pushWikiToMarkdown(): Promise<{
    resolvedDir: string;
    writtenCount: number;
    removedCount: number;
    settings: {
      enabled: boolean;
      dirPath: string;
      resolvedDir: string;
      exists: boolean;
      fileCount: number;
      lastSyncedAt: string | null;
    };
  }> {
    return apiFetch('/api/wiki/md-sync/push', { method: 'POST' });
  },

  async pullWikiFromMarkdown(): Promise<{
    createdShelves: number;
    updatedShelves: number;
    createdPages: number;
    updatedPages: number;
    unchangedPages: number;
    errors: string[];
    settings: {
      enabled: boolean;
      dirPath: string;
      resolvedDir: string;
      exists: boolean;
      fileCount: number;
      lastSyncedAt: string | null;
    };
  }> {
    return apiFetch('/api/wiki/md-sync/pull', { method: 'POST' });
  },

  getWikiMarkdownZipUrl(shelfId?: string): string {
    return shelfId
      ? `/api/wiki/export-md?shelfId=${encodeURIComponent(shelfId)}`
      : '/api/wiki/export-md';
  },

  // Workflow Node Comments
  async listWorkflowComments(
    workflowId: string,
    nodeId?: string
  ): Promise<{
    items: WorkflowNodeComment[];
    summaryByNode: Record<string, NodeCommentSummary>;
  }> {
    const qs = nodeId ? `?nodeId=${encodeURIComponent(nodeId)}` : '';
    return apiFetch(`/api/workflows/${workflowId}/comments${qs}`);
  },

  async createWorkflowNodeComment(
    workflowId: string,
    input: { nodeId: string; body: string; pinned?: boolean }
  ): Promise<WorkflowNodeComment> {
    const res = await apiFetch<{ item: WorkflowNodeComment }>(
      `/api/workflows/${workflowId}/comments`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      }
    );
    return res.item;
  },

  async updateWorkflowNodeComment(
    workflowId: string,
    commentId: string,
    input: { body?: string; pinned?: boolean; resolved?: boolean }
  ): Promise<WorkflowNodeComment> {
    const res = await apiFetch<{ item: WorkflowNodeComment }>(
      `/api/workflows/${workflowId}/comments/${commentId}`,
      {
        method: 'PATCH',
        body: JSON.stringify(input),
      }
    );
    return res.item;
  },

  async deleteWorkflowNodeComment(workflowId: string, commentId: string): Promise<void> {
    await apiFetch(`/api/workflows/${workflowId}/comments/${commentId}`, {
      method: 'DELETE',
    });
  },
};
