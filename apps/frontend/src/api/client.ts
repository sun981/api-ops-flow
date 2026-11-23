import type {
  CodeExecutionMode,
  CodeLanguage,
  Connection,
  CustomNodeDefinition,
  CustomNodeParam,
  EnvType,
  ExecutionDetail,
  ExecutionMode,
  ExecutionStreamEvent,
  ExecutionSummary,
  FieldMappingRule,
  HeaderEntry,
  MappingPreset,
  ReviewStatus,
  TargetField,
  Workflow,
  WorkflowExportBundle,
  WorkflowGraph,
} from '@api-ops/shared';

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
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
      typeof payload.error === 'string' ? payload.error : `Request failed (${res.status})`
    ) as Error & { status?: number; payload?: Record<string, unknown> };
    err.status = res.status;
    err.payload = payload;
    throw err;
  }
  return (await res.json()) as T;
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
    envs: Record<EnvType, { baseUrl: string; headers: HeaderEntry[] }>;
  }): Promise<Connection> {
    const method = input.id ? 'PUT' : 'POST';
    const url = input.id ? `/api/connections/${input.id}` : '/api/connections';
    const res = await apiFetch<{ item: Connection }>(url, {
      method,
      body: JSON.stringify(input),
    });
    return res.item;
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

  // Workflows
  async listWorkflows(): Promise<Workflow[]> {
    const res = await apiFetch<{ items: Workflow[] }>('/api/workflows');
    return res.items;
  },

  async createWorkflow(input: {
    name: string;
    description?: string;
    defaultEnv?: EnvType;
    graph?: WorkflowGraph;
  }): Promise<Workflow> {
    const res = await apiFetch<{ item: Workflow }>('/api/workflows', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return res.item;
  },

  async updateWorkflow(
    id: string,
    input: {
      name?: string;
      description?: string;
      defaultEnv?: EnvType;
      isLocked?: boolean;
      graph?: WorkflowGraph;
    }
  ): Promise<Workflow> {
    const res = await apiFetch<{ item: Workflow }>(`/api/workflows/${id}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    });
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

  async listExecutions(filters?: {
    workflowId?: string;
    env?: string;
    status?: string;
  }): Promise<ExecutionSummary[]> {
    const params = new URLSearchParams();
    if (filters?.workflowId) params.set('workflowId', filters.workflowId);
    if (filters?.env) params.set('env', filters.env);
    if (filters?.status) params.set('status', filters.status);
    const qs = params.toString() ? `?${params.toString()}` : '';
    const res = await apiFetch<{ items: ExecutionSummary[] }>(`/api/executions${qs}`);
    return res.items;
  },

  async getExecutionDetail(id: string): Promise<ExecutionDetail> {
    const res = await apiFetch<{ item: ExecutionDetail }>(`/api/executions/${id}`);
    return res.item;
  },

  async patchExecutionItem(
    executionId: string,
    itemId: string,
    payload: { mappedPayload?: unknown; originalRow?: Record<string, unknown> }
  ): Promise<void> {
    await apiFetch(`/api/executions/${executionId}/items/${itemId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  subscribeExecutionStream(
    executionId: string,
    onEvent: (ev: ExecutionStreamEvent) => void,
    onDone?: () => void
  ): () => void {
    const es = new EventSource(`/api/executions/${executionId}/stream`);
    es.onmessage = (msg) => {
      try {
        const parsed = JSON.parse(msg.data) as ExecutionStreamEvent;
        onEvent(parsed);
        if (parsed.type === 'execution:finished') {
          es.close();
          onDone?.();
        }
      } catch {
        // ignore parse error
      }
    };
    es.onerror = () => {
      es.close();
      onDone?.();
    };
    return () => es.close();
  },

  getExportDownloadUrl(executionId: string, format?: 'xlsx' | 'csv'): string {
    return format
      ? `/api/executions/${executionId}/export?format=${format}`
      : `/api/executions/${executionId}/export`;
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
    mode: CodeExecutionMode;
    code: string;
    timeoutMs?: number;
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

  // Workflow Review & Portable JSON Export/Import
  async reviewWorkflow(id: string, status: ReviewStatus, reviewNote = ''): Promise<Workflow> {
    const res = await apiFetch<{ item: Workflow }>(`/api/workflows/${id}/review`, {
      method: 'POST',
      body: JSON.stringify({ status, reviewNote }),
    });
    return res.item;
  },

  async exportWorkflowJson(id: string, stripRows = true): Promise<WorkflowExportBundle> {
    return apiFetch<WorkflowExportBundle>(
      `/api/workflows/${id}/export?stripRows=${stripRows ? 'true' : 'false'}`
    );
  },

  async importWorkflowJson(params: {
    bundle: WorkflowExportBundle;
    nameOverride?: string;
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
    category?: CustomNodeDefinition['category'];
    color?: string;
    language?: CodeLanguage;
    mode?: CodeExecutionMode;
    timeoutMs?: number;
    paramsSchema?: CustomNodeParam[];
    code: string;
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
      category: CustomNodeDefinition['category'];
      color: string;
      language: CodeLanguage;
      mode: CodeExecutionMode;
      timeoutMs: number;
      paramsSchema: CustomNodeParam[];
      code: string;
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
    }
  ): Promise<{
    result: unknown;
    logs: string[];
    durationMs: number;
    language: CodeLanguage;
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
};
