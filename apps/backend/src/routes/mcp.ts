import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import {
  applyFieldMappings,
  applyMultiTableFieldMappings,
  CodeExecutionModeSchema,
  CodeLanguageSchema,
  ComponentPortSchema,
  CustomNodeKindSchema,
  CustomNodeParamSchema,
  EnvTypeSchema,
  ExcelInputConfigSchema,
  FieldMapperConfigSchema,
  ManualFormConfigSchema,
  McpAuditStatusSchema,
  normalizeJoinKey,
  parseDevToolsSnippet,
  ProjectColorSchema,
  sanitizeSqlAlias,
  SqlQueryConfigSchema,
  WikiHeaderSpecSchema,
  WikiHttpMethodSchema,
  WikiPageTypeSchema,
  WikiQueryParamSpecSchema,
  WikiSourceSchema,
  WikiVerificationStatusSchema,
  WorkflowGraphSchema,
  type EnvType,
  type ItemStatus,
  type MapperTableInput,
  type SqlTableInput,
  type WorkflowGraph,
} from '@api-ops/shared';
import type { DbContext } from '../db/index.js';
import {
  executionItemLogs,
  executionNodeRuns,
  executions,
  projects,
  workflowChangeDrafts,
  workflows,
} from '../db/schema.js';
import {
  fetchSchemaSampleViaGet,
  listConnections,
  resolveDbConnectionForExecution,
} from '../services/connectionService.js';
import { introspectDatabaseSchema } from '../services/dbDriverService.js';
import { parseSpreadsheetBuffer } from '../services/excelService.js';
import {
  decodeBase64Payload,
  listUploadedFiles,
  saveUploadedFile,
} from '../services/fileStorageService.js';
import {
  createCustomNode,
  getCustomNodeById,
  listCustomNodes,
  testCustomNode,
  updateCustomNode,
} from '../services/customNodeService.js';
import {
  getMcpSettings,
  rotateMcpToken,
  setMcpEnabled,
} from '../services/mcpSettingsService.js';
import {
  getExecutionDetail,
  getExecutionFailureSummary,
  listExecutionItemLogs,
  resumePausedExecution,
  runRegistry,
  startWorkflowExecution,
  testCompositeCustomNode,
  waitForExecutionProgress,
} from '../engine/executor.js';
import { runSqlQueryPreview } from '../services/sqlQueryRunner.js';
import { submitWorkflowChangeDraft } from '../services/draftReviewService.js';
import { emitWorkflowEventById } from '../services/workflowEvents.js';
import { patchExecutionItems } from '../services/executionPatchService.js';
import {
  capDiagnosticArray,
  capMcpPayload,
  compactExecutionItemLogForMcp,
  compactExecutionNodeRunForMcp,
  compactFailureSummaryForMcp,
  compactSchemaSampleResponse,
  MCP_DB_SCHEMA_COMPACT_THRESHOLD,
  MCP_DB_SCHEMA_SAMPLE_COLUMNS,
  MCP_DEFAULT_MAX_RESPONSE_CHARS,
  MCP_DEFAULT_PREVIEW_LIMIT,
  MCP_DEFAULT_SAMPLE_ROW_LIMIT,
  MCP_MAX_DIAGNOSTIC_ITEMS,
  MCP_MAX_PREVIEW_LIMIT,
  MCP_MAX_SAMPLE_ROW_LIMIT,
  MCP_NODE_OUTPUT_ALL_MAX_CHARS,
  MCP_NODE_OUTPUT_SINGLE_MAX_CHARS,
  restoreWorkflowGraphFromActive,
  sanitizeWorkflowGraphForMcp,
  sanitizeWorkflowNodeForMcp,
  truncateStringWithNote,
} from './mcpContextHelpers.js';
import {
  createWikiPage,
  createWikiShelf,
  getWikiPageById,
  listWikiShelves,
  searchWikiPages,
  updateWikiPage,
} from '../services/wikiService.js';
import { triggerAutoMirrorIfEnabled } from '../services/wikiMarkdownService.js';
import {
  createWorkflowNodeComment,
  listWorkflowNodeComments,
} from '../services/nodeCommentService.js';
import { getHandbookPage, listHandbookPages } from '../services/handbookService.js';
import {
  clearMcpAuditLogs,
  detectInnerTruncation,
  estimateMcpTokens,
  exportMcpAuditLogs,
  extractMcpTraceIds,
  getMcpAuditLogDetail,
  getMcpAuditStats,
  listMcpAuditLogs,
  recordMcpAuditLog,
  sanitizeMcpArgsForAudit,
  type McpAuditListFilter,
} from '../services/mcpAuditService.js';

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export const MCP_TOOLS_CATALOG = [
  {
    name: 'list_connections',
    description:
      'List available HTTP API and Database connections with non-secret metadata (Base URLs, header key names, DB dialect/host/database). Secret values and DB passwords are NEVER exposed.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'inspect_db_schema',
    description:
      'Introspect database tables and columns on DEV or UAT ONLY (PROD is blocked for MCP) using a Database connection ID from list_connections. When table is omitted and >20 tables exist, returns compact table summaries; pass table="<name>" for full column details.',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: { type: 'string', description: 'Database Connection ID from list_connections' },
        env: { type: 'string', enum: ['DEV', 'UAT'], default: 'DEV' },
        table: { type: 'string', description: 'Optional specific table name to inspect in full' },
      },
      required: ['connectionId'],
    },
  },
  {
    name: 'fetch_schema_sample',
    description:
      'Safely execute a GET request against DEV or UAT to discover real API target fields and JSON data paths (PROD is blocked for MCP). sampleResponse arrays are trimmed to 2 items for context efficiency.',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: { type: 'string', description: 'Connection ID from list_connections' },
        env: { type: 'string', enum: ['DEV', 'UAT'], default: 'DEV' },
        path: { type: 'string', description: 'GET path, e.g. /api/v1/users?limit=1' },
        dataPath: { type: 'string', description: 'Optional JSON path, e.g. data.items[0]' },
      },
      required: ['path'],
    },
  },
  {
    name: 'list_custom_nodes',
    description:
      'List reusable Custom Nodes (approved and pending_review drafts). Returns slim metadata by default (omitting raw code, subGraph, and sampleInput); call get_custom_node(id) or pass includeDetails=true to inspect full code/subGraph.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['pending_review', 'approved', 'rejected'] },
        includeDetails: {
          type: 'boolean',
          default: false,
          description: 'If true, include full code, subGraph, and sampleInput (default false)',
        },
      },
    },
  },
  {
    name: 'get_custom_node',
    description:
      'Get full details of a single Custom Node or Composite Component by ID (including full code, subGraph, paramsSchema, ports, and sampleInput).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Custom Node ID from list_custom_nodes' },
      },
      required: ['id'],
    },
  },
  {
    name: 'create_custom_node_draft',
    description:
      'Create a new reusable Custom Node — either kind="code" (JS/Python sandbox script) OR kind="composite" (ComfyUI-style multi-node Component with inputPorts, outputPorts, paramsSchema, and internal subGraph containing DB/HTTP/If/Code nodes). Always created as pending_review for human approval. JavaScript Code nodes have a built-in `sdk` global (dates incl. Buddhist era/Excel serials, numbers, strings, arrays, objects); call get_handbook_page(\'sdk/overview\') before writing Code nodes and prefer sdk.* over hand-written helpers. Python Code nodes do not have sdk yet.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        description: { type: 'string' },
        kind: { type: 'string', enum: ['code', 'composite'], default: 'code' },
        category: { type: 'string', enum: ['Input', 'Transform', 'Control', 'Action', 'Output'] },
        color: { type: 'string' },
        language: { type: 'string', enum: ['javascript', 'python'], default: 'javascript' },
        mode: { type: 'string', enum: ['all_items', 'per_item'], default: 'all_items' },
        timeoutMs: { type: 'number', default: 15000 },
        paramsSchema: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              label: { type: 'string' },
              type: { type: 'string', enum: ['string', 'number', 'boolean', 'select', 'json'] },
              required: { type: 'boolean' },
              defaultValue: { type: 'string' },
              description: { type: 'string' },
              options: { type: 'array', items: { type: 'string' } },
            },
            required: ['name'],
          },
        },
        code: {
          type: 'string',
          description:
            'Required for kind="code". Handler body with `return ...`. Available variables: items/item, params, nodes, context.',
        },
        inputPorts: {
          type: 'array',
          description: 'Named input ports for kind="composite" (default: [{ id: "in", label: "In" }])',
          items: { type: 'object' },
        },
        outputPorts: {
          type: 'array',
          description:
            'Named output ports for kind="composite" (e.g. [{ id: "success", label: "Inserted" }, { id: "error", label: "Error" }])',
          items: { type: 'object' },
        },
        subGraph: {
          type: 'object',
          description: 'Internal WorkflowGraph (nodes & edges) for kind="composite"',
        },
        sampleInput: { type: 'array', items: {} },
      },
      required: ['name'],
    },
  },
  {
    name: 'update_custom_node_draft',
    description:
      'Update an existing Custom Node or Composite Component (code, subGraph, ports, description, or paramsSchema). Automatically resets reviewStatus to pending_review for human verification. JavaScript Code nodes have a built-in `sdk` global (dates incl. Buddhist era/Excel serials, numbers, strings, arrays, objects); call get_handbook_page(\'sdk/overview\') before writing Code nodes and prefer sdk.* over hand-written helpers. Python Code nodes do not have sdk yet.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        description: { type: 'string' },
        kind: { type: 'string', enum: ['code', 'composite'] },
        language: { type: 'string', enum: ['javascript', 'python'] },
        mode: { type: 'string', enum: ['all_items', 'per_item'] },
        paramsSchema: { type: 'array', items: { type: 'object' } },
        code: { type: 'string' },
        inputPorts: { type: 'array', items: { type: 'object' } },
        outputPorts: { type: 'array', items: { type: 'object' } },
        subGraph: { type: 'object' },
        sampleInput: { type: 'array', items: {} },
      },
      required: ['id'],
    },
  },
  {
    name: 'test_custom_node',
    description:
      'Run a Custom Node (JS/Python sandbox) or Composite Component (on DEV/UAT only, or dryRun=true) against sample items and params to self-verify before human review.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        sampleInput: { type: 'array', items: {} },
        params: { type: 'object' },
        nodes: { type: 'object' },
        env: { type: 'string', enum: ['DEV', 'UAT'], default: 'DEV' },
        dryRun: { type: 'boolean', default: false },
      },
      required: ['id'],
    },
  },
  {
    name: 'list_projects',
    description: 'List workflow projects (folders/groups) with their IDs, names, colors, and workflow counts.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'create_project',
    description:
      'Create a new workflow Project (folder/group) to organize workflows and filter audit logs. Connections and Custom Nodes remain globally shared.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Unique project name (1-80 chars)' },
        description: { type: 'string', description: 'Optional project description' },
        color: {
          type: 'string',
          enum: ['indigo', 'emerald', 'sky', 'amber', 'rose', 'violet', 'cyan', 'slate'],
          default: 'indigo',
        },
      },
      required: ['name'],
    },
  },
  {
    name: 'list_workflows',
    description: 'List saved workflows with their IDs, names, projectId, defaultEnv, and reviewStatus.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: {
          type: 'string',
          description: 'Optional project ID filter (use "__unassigned__" for workflows without a project)',
        },
      },
    },
  },
  {
    name: 'get_workflow',
    description:
      'Get Workflow Graph JSON (nodes & edges, including per-node data.note) AND threaded nodeComments grouped by nodeId. By default (includeDataRows=false), excel_input rows are omitted (returning _rowsOmitted, _rowCount, _sampleRows) and large pinnedOutput/sampleResponse fields are summarized to save context; pass summaryOnly=true to survey nodes/edges/comment counts without config blobs, nodeId to inspect a single node + its edges, draftId to inspect a specific change draft, or includeDataRows=true for raw rows.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        draftId: {
          type: 'string',
          description:
            'Optional change draft ID (must belong to workflow id) to inspect that draft graph instead of the active workflow',
        },
        summaryOnly: {
          type: 'boolean',
          default: false,
          description:
            'If true, return workflow metadata, slim nodes ([{ id, type, label, note, disabled }]), edges, and nodeCommentCounts with zero node config blobs',
        },
        nodeId: {
          type: 'string',
          description: 'Optional node ID to return only that single node in detail plus incoming/outgoing edges',
        },
        includeDataRows: {
          type: 'boolean',
          default: false,
          description: 'If true, include full excel_input rows and unsummarized pinnedOutput/sampleResponse (default false)',
        },
        sampleRowLimit: {
          type: 'number',
          default: 3,
          description: 'Number of _sampleRows included per excel_input when includeDataRows=false (0-20, default 3)',
        },
      },
      required: ['id'],
    },
  },
  {
    name: 'create_or_update_workflow_draft',
    description:
      'Create a new workflow or submit/update an AI Change Draft (reviewStatus=pending_review, defaultEnv=DEV; PROD blocked until human approval). Updating with id auto-preserves existing excel_input rows when _rowsOmitted=true or rows is empty (unless clearRows=true). BEFORE AUTHORING: call get_handbook_page(\'nodes/reference\') for exact config & output schemas of all node types (http_request, db_operation, excel_input, field_mapper, sql_query, export_excel, etc.) instead of reverse-engineering old workflows; check API Wiki (search_wiki_pages/get_wiki_page) and set config.wikiPageId on http_request; call get_handbook_page(\'sdk/overview\') before writing JS Code nodes (prefer sdk.*). Key rules: Code nodes declare explicit config.inputs: [{ name, value: "{{...}}" }], read inputs.<name> (JS) / inputs.get("<name>") (Python), return plain JSON object/array, and document fields in node.data.note. Loop uses sourceHandle="item" (body) and sourceHandle="done" (post-loop); if_condition uses sourceHandle="true"|"false"; collect per-iteration outputs via merge ({ mode: "collect", includeOriginalRow: false, extraFields: [{ key, expression }] }) and read {{loop_id.items}} (each entry has .extra; filter empty {}).',
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description:
            'Optional existing workflow ID to propose changes for. IMPORTANT: Passing id creates/updates a SEPARATE reviewable AI Draft without mutating the active workflow until a human approves it.',
        },
        draftId: {
          type: 'string',
          description: 'Optional existing change draft ID to revise when updating an existing workflow draft',
        },
        name: { type: 'string' },
        description: { type: 'string' },
        aiSummary: {
          type: 'string',
          description: 'Short explanation from the AI describing what changed and why (shown separately from the system-verified diff)',
        },
        changeSummary: {
          type: 'string',
          description: 'Alias for aiSummary',
        },
        defaultEnv: {
          type: 'string',
          enum: ['DEV', 'UAT', 'PROD'],
          description: 'Optional target default environment proposed by the draft (PROD still requires human approval & confirmation; MCP can never run PROD)',
        },
        projectId: {
          type: ['string', 'null'],
          description: 'Optional Project ID to assign this workflow to (null for Unassigned)',
        },
        graph: {
          type: 'object',
          description: 'Valid WorkflowGraph with nodes[] and edges[]',
          properties: {
            nodes: { type: 'array', items: { type: 'object' } },
            edges: { type: 'array', items: { type: 'object' } },
          },
          required: ['nodes', 'edges'],
        },
      },
      required: ['name', 'graph'],
    },
  },
  {
    name: 'preview_field_mapper',
    description:
      'Pure zero-HTTP preview of a field_mapper node (including Multi-CSV joins by Reference ID) without creating an execution log or calling any external API. Returns up to limit payloads (default 5, max 50) or a single referenceId, plus capped diagnostics (max 20 per array with total counts), fatalKeyErrors, and validationErrors.',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string', description: 'Target workflow ID' },
        nodeId: {
          type: 'string',
          description: 'Optional field_mapper node ID (auto-detected if the workflow has exactly one field_mapper node)',
        },
        referenceId: {
          type: 'string',
          description: 'Optional exact primary key / Reference ID (e.g. "REF-001" or "00127") to inspect one payload in full',
        },
        limit: {
          type: 'number',
          default: 5,
          description: 'Maximum number of preview payloads returned when referenceId is omitted (1-50, default 5)',
        },
      },
      required: ['workflowId'],
    },
  },
  {
    name: 'preview_sql_query',
    description:
      'Pure zero-HTTP preview of a sql_query node in an isolated read-only in-memory SQLite sandbox without creating an execution log or calling any external API. Returns up to limit payloads (default 5, max 50) or a single referenceId, plus capped availableReferenceIds & diagnostics (max 20 per array with total counts) and fatalKeyErrors.',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string', description: 'Target workflow ID' },
        nodeId: {
          type: 'string',
          description: 'Optional sql_query node ID (auto-detected if the workflow has exactly one sql_query node)',
        },
        referenceId: {
          type: 'string',
          description: 'Optional exact primary key / Reference ID (e.g. "REF-001" or "00127") to inspect one payload in full',
        },
        limit: {
          type: 'number',
          default: 5,
          description: 'Maximum number of preview payloads returned when referenceId is omitted (1-50, default 5)',
        },
      },
      required: ['workflowId'],
    },
  },
  {
    name: 'run_workflow_dev',
    description:
      'Execute a workflow or specific node on DEV or UAT ONLY (PROD is strictly blocked, including PROD parentExecutionId). Supports modes: run_to_node, test_first_row, full, retry_failed (replays leading succeeded HTTP/DB steps before the failing node to avoid duplicate POSTs), resume_incomplete (skips already-succeeded rows across ancestor runs), dry_run (zero HTTP calls). Optional pauseOnError=true pauses in-place when failures occur. Waits by default and returns an ultra-compact summary (slim nodeRuns without outputPreview; omits itemLogs when 0 failures, or includes failureSummary + up to 3 compact failed items when paused/failed); drill into specific nodes/items via get_execution_detail.',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string' },
        draftId: {
          type: 'string',
          description: 'Optional change draft ID to test on DEV/UAT without touching the active workflow',
        },
        env: { type: 'string', enum: ['DEV', 'UAT'], default: 'DEV' },
        mode: {
          type: 'string',
          enum: ['run_to_node', 'test_first_row', 'full', 'retry_failed', 'dry_run', 'resume_incomplete'],
          default: 'run_to_node',
        },
        targetNodeId: { type: 'string', description: 'Required when mode=run_to_node' },
        parentExecutionId: {
          type: 'string',
          description: 'Required when mode=retry_failed or mode=resume_incomplete (must be a non-PROD execution of the same workflow)',
        },
        pauseOnError: {
          type: 'boolean',
          default: false,
          description: 'If true, pause execution in-place (status="paused") when failures reach pauseAfterFailures so you can patch failed rows and call resume_execution.',
        },
        pauseAfterFailures: {
          type: 'number',
          default: 1,
          description: 'Number of failed rows before pausing when pauseOnError=true (default: 1)',
        },
        waitForCompletion: { type: 'boolean', default: true },
      },
      required: ['workflowId'],
    },
  },
  {
    name: 'get_execution_detail',
    description:
      'Inspect a compact result of a DEV/UAT workflow execution (PROD is blocked). Pass nodeId to return ONLY that single node with its capped output (plus Code console.log lines if any) and no sibling previews. When paginating itemLogs via itemFilter ("failed"|"sample"|"all"), nodeRuns are automatically slimmed (no outputPreview bloat), or pass omitNodeRuns=true to skip nodeRuns completely. For grouped error analysis on large runs, prefer get_failure_summary.',
    inputSchema: {
      type: 'object',
      properties: {
        executionId: { type: 'string' },
        nodeId: {
          type: 'string',
          description:
            'Optional node ID to return ONLY that single node in nodeRuns with its capped output & logs (omitting sibling previews; defaults itemFilter to "none" unless explicitly set)',
        },
        includeNodeOutputs: {
          type: 'boolean',
          default: false,
          description: 'If true, include capped outputs for all nodeRuns (default false)',
        },
        omitNodeRuns: {
          type: 'boolean',
          default: false,
          description: 'If true, omit nodeRuns completely (useful when paginating itemLogs to minimize context)',
        },
        itemFilter: {
          type: 'string',
          enum: ['none', 'failed', 'sample', 'all'],
          default: 'failed',
          description:
            'Which itemLogs to return: "failed" (default when nodeId is omitted; falls back to sample items if 0 failed), "sample", "all" (paginated), or "none" (default when nodeId is specified)',
        },
        itemLimit: {
          type: 'number',
          default: 5,
          description: 'Maximum itemLogs returned (1-50, default 5)',
        },
        itemOffset: {
          type: 'number',
          default: 0,
          description: 'Offset for paginating itemLogs (default 0)',
        },
      },
      required: ['executionId'],
    },
  },
  {
    name: 'get_failure_summary',
    description:
      'Return a compact, token-efficient grouped summary of failed items for a DEV/UAT execution (PROD is blocked). Groups errors by failing node, HTTP status, error code/field, and normalized message (e.g. "400 INVALID_EMAIL (5 rows) — Invalid email \\"<value>\\""), returning all itemIds per group and sample items for quick root-cause analysis and batch patching.',
    inputSchema: {
      type: 'object',
      properties: {
        executionId: { type: 'string' },
        sampleSize: {
          type: 'number',
          default: 3,
          description: 'Number of sample failed items included per error group (1-20, default 3)',
        },
        maxItemIdsPerGroup: {
          type: 'number',
          default: 200,
          description: 'Maximum itemIds listed per group (1-1000, default 200)',
        },
      },
      required: ['executionId'],
    },
  },
  {
    name: 'wait_for_execution',
    description:
      'Wait (event-driven, no busy polling) until a DEV/UAT execution finishes, pauses (pauseOnError), hits stopOnFailCount failures, or times out — then immediately returns status and a grouped failureSummary in one call. Strictly rejects PROD executions.',
    inputSchema: {
      type: 'object',
      properties: {
        executionId: { type: 'string' },
        timeoutMs: {
          type: 'number',
          default: 30000,
          description: 'Max milliseconds to wait (100-120000, default 30000)',
        },
        stopOnFailCount: {
          type: 'number',
          description: 'Optional failure count threshold to wake up early while still running (e.g. 5)',
        },
        stopExecutionOnThreshold: {
          type: 'boolean',
          default: false,
          description: 'If true and stopOnFailCount is reached, also send stop signal to the execution',
        },
        sampleSize: {
          type: 'number',
          default: 3,
          description: 'Number of sample failed items per failure group (1-20, default 3)',
        },
      },
      required: ['executionId'],
    },
  },
  {
    name: 'list_active_executions',
    description:
      'List currently running, paused, and recently finished non-PROD workflow executions with live node progress, row counters, and trigger source.',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string', description: 'Optional workflow ID filter' },
      },
    },
  },
  {
    name: 'patch_execution_item',
    description:
      'Fix a single failed DEV/UAT execution item prior to calling run_workflow_dev(mode="retry_failed") or resume_execution. IMPORTANT: mappedPayload / setFields edits the LOOP ITEM INPUT (`loop.item` / `{{input}}` entering the loop body), NOT the raw rendered HTTP requestBody — if the error comes from a node expression/mapping bug rather than row data, fix the workflow draft instead. Requires a non-empty reason and permanently records previousPayload, nextPayload, changedPaths, reason, and patchedBy="mcp" in audit history. Blocks PROD and already-succeeded items.',
    inputSchema: {
      type: 'object',
      properties: {
        executionId: { type: 'string' },
        itemId: { type: 'string' },
        mappedPayload: {
          type: 'object',
          description: 'Full replacement object for the loop item input (`loop.item`). Mutually exclusive with setFields.',
        },
        setFields: {
          type: 'object',
          description: 'Partial field updates merged into the existing loop item input (`loop.item`), supporting dot-paths like {"profile.firstName": "Somchai"}. Mutually exclusive with mappedPayload.',
        },
        reason: {
          type: 'string',
          description: 'REQUIRED explanation of why this payload was changed (stored permanently in audit history).',
        },
      },
      required: ['executionId', 'itemId', 'reason'],
    },
  },
  {
    name: 'patch_execution_items',
    description:
      'Atomically fix multiple failed DEV/UAT execution items (1-500 rows) in a single call before retry_failed or resume_execution. IMPORTANT: mappedPayload / setFields edits the LOOP ITEM INPUT (`loop.item` / `{{input}}` entering the loop body), NOT the raw rendered HTTP requestBody. Requires a non-empty reason and permanently records previousPayload, nextPayload, changedPaths, reason, and patchedBy="mcp" for every row in audit history. Blocks PROD and already-succeeded items.',
    inputSchema: {
      type: 'object',
      properties: {
        executionId: { type: 'string' },
        reason: {
          type: 'string',
          description: 'REQUIRED shared reason explaining why these rows are being patched (can be overridden per item).',
        },
        patches: {
          type: 'array',
          minItems: 1,
          maxItems: 500,
          items: {
            type: 'object',
            properties: {
              itemId: { type: 'string', description: 'Failed item ID from get_failure_summary or get_execution_detail' },
              mappedPayload: {
                type: 'object',
                description: 'Full replacement loop item input (`loop.item`). Mutually exclusive with setFields.',
              },
              setFields: {
                type: 'object',
                description: 'Partial field updates (supports dot-paths) merged into existing loop item input (`loop.item`). Mutually exclusive with mappedPayload.',
              },
              reason: {
                type: 'string',
                description: 'Optional per-item reason overriding the batch reason',
              },
            },
            required: ['itemId'],
          },
        },
      },
      required: ['executionId', 'reason', 'patches'],
    },
  },
  {
    name: 'resume_execution',
    description:
      'Resume a DEV/UAT execution currently in status="paused" (started with pauseOnError=true) in-place within the same execution. By default retries the failed row(s) that triggered the pause (loading any patched payloads and replaying leading succeeded HTTP/DB steps to avoid duplicate POSTs) before continuing remaining rows. Strictly blocks PROD executions.',
    inputSchema: {
      type: 'object',
      properties: {
        executionId: { type: 'string' },
        retryFailed: {
          type: 'boolean',
          default: true,
          description: 'If true (default), retry the failed item(s) that triggered the pause using their latest patched payloads before continuing remaining rows.',
        },
        waitForCompletion: {
          type: 'boolean',
          default: true,
          description: 'If true (default), wait until the execution finishes or pauses again and return failureSummary.',
        },
        timeoutMs: {
          type: 'number',
          default: 60000,
          description: 'Max milliseconds to wait when waitForCompletion=true (100-120000, default 60000)',
        },
      },
      required: ['executionId'],
    },
  },
  {
    name: 'upload_spreadsheet_to_node',
    description:
      'Parse and upload a spreadsheet (.xlsx, .xls, .csv, .tsv) directly into a workflow excel_input node via base64 content or raw csvText. Supports optional sheet selection and append mode for multi-batch data loading. Automatically sets reviewStatus=pending_review.',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string', description: 'Target workflow ID' },
        nodeId: {
          type: 'string',
          description: 'Optional excel_input node ID (auto-detected if the workflow has exactly one excel_input node)',
        },
        fileName: { type: 'string', description: 'Spreadsheet file name, e.g. users_batch1.xlsx or data.csv' },
        contentBase64: {
          type: 'string',
          description: 'Base64-encoded file bytes (or data URI). Use for .xlsx/.xls or binary-encoded CSV.',
        },
        csvText: {
          type: 'string',
          description: 'Raw UTF-8 CSV or TSV text string (alternative to contentBase64 for text files).',
        },
        sheet: { type: 'string', description: 'Optional Excel worksheet name' },
        append: {
          type: 'boolean',
          default: false,
          description: 'If true, append parsed rows to existing rows in the node instead of replacing.',
        },
      },
      required: ['workflowId', 'fileName'],
    },
  },
  {
    name: 'upload_file',
    description:
      'Upload a binary or text file (PDF, image, Excel, ZIP, etc.) into the API Ops Flow file vault and return its fileId for use in http_request multipart/form-data file uploads.',
    inputSchema: {
      type: 'object',
      properties: {
        fileName: { type: 'string', description: 'Original file name with extension, e.g. invoice.pdf' },
        contentBase64: { type: 'string', description: 'Base64-encoded file bytes (or data:mime;base64,... URI)' },
        mimeType: { type: 'string', description: 'Optional MIME type (auto-inferred from fileName if omitted)' },
      },
      required: ['fileName', 'contentBase64'],
    },
  },
  {
    name: 'list_uploaded_files',
    description:
      'List files currently stored in the server uploaded file vault (id, originalName, mimeType, sizeBytes, uploadedBy) for attaching to http_request multipart uploads.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', default: 50 },
      },
    },
  },
  {
    name: 'list_wiki_shelves',
    description:
      'List all API Wiki bookshelves (vendor/system categories such as "Kissflow API", "ERP Internal") with page counts, unverified counts, linked connectionId, and global overviewNotes. Call this FIRST to scope API documentation lookups without burning context tokens.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'create_wiki_shelf',
    description:
      'Create a new API Wiki bookshelf (vendor/system category) to isolate endpoints and guides for a specific API provider. Optionally link to an existing Connection ID. Deleting shelves via MCP is blocked.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Unique shelf name, e.g. "Kissflow API"' },
        description: { type: 'string' },
        color: {
          type: 'string',
          enum: ['indigo', 'emerald', 'sky', 'amber', 'rose', 'violet', 'cyan', 'slate'],
          default: 'indigo',
        },
        connectionId: {
          type: ['string', 'null'],
          description: 'Optional Connection ID from list_connections to link Base URL & headers',
        },
        overviewNotes: {
          type: 'string',
          description: 'Short high-level notes for this API vendor (auth, rate limits, global gotchas)',
        },
      },
      required: ['name'],
    },
  },
  {
    name: 'search_wiki_pages',
    description:
      'Search API Wiki pages (both official docs and reverse-engineered Network Capture endpoints) and return lightweight summaries (id, shelfId, title, section, method, path, source, verificationStatus, tags). Follow up with get_wiki_page(id) for full payload samples & Markdown notes.',
    inputSchema: {
      type: 'object',
      properties: {
        shelfId: { type: 'string', description: 'Filter by bookshelf ID from list_wiki_shelves' },
        query: { type: 'string', description: 'Keyword search across title, path, tags, and notes' },
        section: { type: 'string', description: 'Optional section/subgroup name, e.g. "Process", "Users"' },
        pageType: { type: 'string', enum: ['guide', 'endpoint'] },
        source: { type: 'string', enum: ['official_docs', 'network_capture', 'agent_discovered', 'other'] },
        method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] },
        tag: { type: 'string' },
        verificationStatus: { type: 'string', enum: ['verified', 'ai_draft', 'updated_by_ai'] },
        limit: { type: 'number', default: 50 },
      },
    },
  },
  {
    name: 'get_wiki_page',
    description:
      'Read the full API Wiki page including Markdown notes/gotchas, HTTP method, path, queryParams, requiredHeaders (secret-masked), requestSampleJson, and responseSampleJson. Omits usages[] by default for context efficiency (pass includeUsages=true if you need referencing workflows).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Wiki page ID from search_wiki_pages' },
        includeUsages: {
          type: 'boolean',
          default: false,
          description: 'If true, include up to 15 workflows referencing this Wiki page (default false)',
        },
      },
      required: ['id'],
    },
  },
  {
    name: 'list_handbook_pages',
    description:
      'List the built-in, read-only Handbook: Workflow Nodes config/output reference (nodes/reference), generated Code SDK reference (sdk/overview, sdk/str, sdk/num, sdk/to, sdk/date, sdk/arr, sdk/obj), and Code node guides (code-node/getting-started, code-node/sdk-recipes). Read pages with get_handbook_page.',
    inputSchema: {
      type: 'object',
      properties: {
        group: {
          type: 'string',
          description: 'Optional group filter, e.g. "Workflow Nodes", "Code SDK", or "Code Node"',
        },
      },
    },
  },
  {
    name: 'get_handbook_page',
    description:
      'Read one built-in Handbook page as Markdown. Common ids: sdk/overview, sdk/str, sdk/num, sdk/to, sdk/date, sdk/arr, sdk/obj, code-node/getting-started, code-node/sdk-recipes. Every SDK example shown is executed as a test, so it is safe to copy.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Handbook page id, e.g. "sdk/date"' },
      },
      required: ['id'],
    },
  },
  {
    name: 'create_or_update_wiki_page',
    description:
      'Create a new API Wiki page (Guide or Endpoint Spec) or update an existing page (provide id). Immediately searchable with verificationStatus="ai_draft" (new) or "updated_by_ai" (edit, previous snapshot auto-saved for human review/revert). Sensitive credential headers are auto-masked. Deleting pages via MCP is blocked. Optionally pass rawDevToolsSnippet (Copy as cURL or Copy as fetch) to auto-extract method/path/headers/body.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Optional existing Wiki page ID to update' },
        shelfId: { type: 'string', description: 'Required when creating a new page' },
        title: { type: 'string', description: 'Page title (required when creating unless rawDevToolsSnippet is given)' },
        section: { type: 'string', description: 'Optional subgroup inside shelf, e.g. "Process", "Users"' },
        pageType: { type: 'string', enum: ['guide', 'endpoint'], default: 'endpoint' },
        source: {
          type: 'string',
          enum: ['official_docs', 'network_capture', 'agent_discovered', 'other'],
          default: 'agent_discovered',
        },
        httpMethod: { type: ['string', 'null'], enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', null] },
        path: { type: 'string', description: 'Endpoint path, e.g. /api/v1/users/{{input.id}}' },
        queryParams: { type: 'array', items: { type: 'object' } },
        requiredHeaders: { type: 'array', items: { type: 'object' } },
        requestSampleJson: { type: 'string', description: 'Pretty JSON string of sample request body' },
        responseSampleJson: { type: 'string', description: 'Pretty JSON string of sample response body' },
        tags: { type: 'array', items: { type: 'string' } },
        content: { type: 'string', description: 'Markdown guide, gotchas, prerequisites, and field notes' },
        rawDevToolsSnippet: {
          type: 'string',
          description: 'Optional Chrome DevTools "Copy as cURL" or "Copy as fetch" snippet to auto-parse (secrets auto-redacted)',
        },
        changeSummary: { type: 'string', description: 'Short explanation of what changed (recorded in revision history)' },
      },
    },
  },
  {
    name: 'list_node_comments',
    description:
      'List threaded Human and AI Agent comments attached to nodes in a workflow (optionally filtered to a single nodeId).',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string' },
        nodeId: { type: 'string', description: 'Optional specific node ID to filter comments' },
      },
      required: ['workflowId'],
    },
  },
  {
    name: 'add_node_comment',
    description:
      'Post an AI Agent comment on a specific workflow node (explaining behavior, quirks, or DEV debugging findings). Stored in workflow_node_comments — does NOT modify executable graphJson and does NOT invalidate PROD approval status.',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string' },
        nodeId: { type: 'string', description: 'Node ID inside the workflow graph' },
        body: { type: 'string', description: 'Clear, concise comment explaining what the node does or important warnings' },
        pinned: { type: 'boolean', default: false },
        author: { type: 'string', default: 'AI Agent' },
      },
      required: ['workflowId', 'nodeId', 'body'],
    },
  },
];

type McpExecutionItemFilter = 'none' | 'failed' | 'sample' | 'all';

async function buildCompactExecutionForMcp(
  ctx: DbContext,
  executionId: string,
  options: {
    nodeId?: string;
    includeNodeOutputs?: boolean;
    /** When true (run_workflow_dev or itemLogs pagination), omit outputPreview on non-target nodeRuns. */
    slimNodeRuns?: boolean;
    /** When true (get_execution_detail with omitNodeRuns=true), return empty nodeRuns[]. */
    omitNodeRuns?: boolean;
    /** When true (get_execution_detail with nodeId), return ONLY the target node in nodeRuns. */
    singleNodeOnly?: boolean;
    itemFilter?: McpExecutionItemFilter;
    itemLimit?: number;
    itemOffset?: number;
  } = {}
): Promise<Record<string, unknown> | null> {
  const base = await getExecutionDetail(ctx, executionId, { items: 'none', outputs: 'none' });
  if (!base) return null;
  if (base.env === 'PROD') {
    throw new Error('MCP security guardrail: Cannot inspect PROD executions via MCP.');
  }

  const requestedNodeId = options.nodeId?.trim() || undefined;
  const includeNodeOutputs = options.includeNodeOutputs === true;
  const slimNodeRuns = options.slimNodeRuns === true;
  const omitNodeRuns = options.omitNodeRuns === true && !requestedNodeId && !includeNodeOutputs;
  const singleNodeOnly = options.singleNodeOnly === true && Boolean(requestedNodeId);

  // Targeted node output query ONLY when requested (never load unused huge output blobs)
  const outputByNodeId = new Map<string, unknown>();
  if (!omitNodeRuns && (includeNodeOutputs || requestedNodeId)) {
    const outRows = includeNodeOutputs
      ? await ctx.db
          .select({
            nodeId: executionNodeRuns.nodeId,
            outputJson: executionNodeRuns.outputJson,
          })
          .from(executionNodeRuns)
          .where(eq(executionNodeRuns.executionId, executionId))
          .all()
      : await ctx.db
          .select({
            nodeId: executionNodeRuns.nodeId,
            outputJson: executionNodeRuns.outputJson,
          })
          .from(executionNodeRuns)
          .where(
            and(
              eq(executionNodeRuns.executionId, executionId),
              eq(executionNodeRuns.nodeId, requestedNodeId!)
            )
          )
          .all();
    for (const r of outRows) {
      outputByNodeId.set(r.nodeId, r.outputJson ? JSON.parse(r.outputJson) : null);
    }
  }

  const maxOutputChars = includeNodeOutputs
    ? MCP_NODE_OUTPUT_ALL_MAX_CHARS
    : MCP_NODE_OUTPUT_SINGLE_MAX_CHARS;
  const sourceNodeRuns = omitNodeRuns
    ? []
    : singleNodeOnly
      ? base.nodeRuns.filter((nr) => nr.nodeId === requestedNodeId)
      : base.nodeRuns;
  const compactNodeRuns = sourceNodeRuns.map((nr) => {
    const includeThis =
      includeNodeOutputs || (Boolean(requestedNodeId) && nr.nodeId === requestedNodeId);
    return compactExecutionNodeRunForMcp(
      {
        ...nr,
        output: includeThis ? (outputByNodeId.get(nr.nodeId) ?? null) : null,
      },
      {
        includeOutput: includeThis,
        maxOutputChars,
        slim: slimNodeRuns,
      }
    );
  });

  // Bounded item logs via indexed SQL pagination
  const itemLimit = Math.min(50, Math.max(1, Math.floor(options.itemLimit ?? 5)));
  const itemOffset = Math.max(0, Math.floor(options.itemOffset ?? 0));
  const explicitFilter = options.itemFilter;

  let appliedFilter: McpExecutionItemFilter = explicitFilter ?? 'failed';
  let compactItems: Record<string, unknown>[] = [];
  let totalAll = 0;
  let matchingTotal = 0;
  let statusCounts: Partial<Record<ItemStatus, number>> = {};

  if (explicitFilter === 'none') {
    const countRows = await ctx.db
      .select({ status: executionItemLogs.status, n: sql<number>`count(*)` })
      .from(executionItemLogs)
      .where(eq(executionItemLogs.executionId, executionId))
      .groupBy(executionItemLogs.status)
      .all();
    for (const c of countRows) {
      const n = Number(c.n) || 0;
      statusCounts[c.status as ItemStatus] = n;
      totalAll += n;
    }
    matchingTotal = 0;
    compactItems = [];
  } else if (explicitFilter === 'sample' || explicitFilter === 'all') {
    const page = await listExecutionItemLogs(ctx, executionId, {
      offset: itemOffset,
      limit: itemLimit,
    });
    if (page) {
      totalAll = page.totalAll;
      matchingTotal = page.total;
      statusCounts = page.statusCounts;
      compactItems = page.items.map(compactExecutionItemLogForMcp);
    }
  } else if (explicitFilter === 'failed') {
    const page = await listExecutionItemLogs(ctx, executionId, {
      status: 'failed',
      offset: itemOffset,
      limit: itemLimit,
    });
    if (page) {
      totalAll = page.totalAll;
      matchingTotal = page.total;
      statusCounts = page.statusCounts;
      compactItems = page.items.map(compactExecutionItemLogForMcp);
    }
  } else {
    // Default ("failed", or if 0 failed, up to itemLimit sample items)
    const failedPage = await listExecutionItemLogs(ctx, executionId, {
      status: 'failed',
      offset: itemOffset,
      limit: itemLimit,
    });
    if (failedPage) {
      totalAll = failedPage.totalAll;
      statusCounts = failedPage.statusCounts;
      if ((failedPage.statusCounts.failed ?? 0) > 0) {
        appliedFilter = 'failed';
        matchingTotal = failedPage.total;
        compactItems = failedPage.items.map(compactExecutionItemLogForMcp);
      } else if (failedPage.totalAll > 0) {
        const samplePage = await listExecutionItemLogs(ctx, executionId, {
          offset: itemOffset,
          limit: itemLimit,
        });
        appliedFilter = 'sample';
        matchingTotal = samplePage?.total ?? 0;
        compactItems = (samplePage?.items ?? []).map(compactExecutionItemLogForMcp);
      } else {
        appliedFilter = 'failed';
        matchingTotal = 0;
        compactItems = [];
      }
    }
  }

  const hasMoreItems =
    appliedFilter === 'none'
      ? false
      : itemOffset + compactItems.length < matchingTotal;

  const { itemLogsOmitted: _io, nodeOutputsOmitted: _no, ...execHeader } = base;
  return {
    ...execHeader,
    nodeRuns: compactNodeRuns,
    ...(singleNodeOnly || omitNodeRuns ? { totalNodeRuns: base.nodeRuns.length } : {}),
    ...(omitNodeRuns ? { nodeRunsOmitted: true } : {}),
    itemLogs: compactItems,
    nodeOutputsOmitted: !includeNodeOutputs && !singleNodeOnly,
    ...(requestedNodeId ? { outputIncludedForNodeId: requestedNodeId } : {}),
    ...(appliedFilter === 'none' ? { itemLogsOmitted: true } : {}),
    itemFilter: appliedFilter,
    itemOffset,
    itemLimit,
    totalItemLogs: totalAll,
    filteredItemLogs: matchingTotal,
    returnedItemLogs: compactItems.length,
    hasMoreItems,
    itemStatusCounts: statusCounts,
  };
}

async function executeMcpTool(
  ctx: DbContext,
  toolName: string,
  args: Record<string, unknown>
): Promise<unknown> {
  switch (toolName) {
    case 'list_connections': {
      const conns = await listConnections(ctx, true);
      const summarizeEnv = (envCfg: (typeof conns)[number]['envs']['DEV'], kind: string) =>
        kind === 'database'
          ? {
              dialect: envCfg.dbConfig?.dialect ?? null,
              host: envCfg.dbConfig?.host ?? '',
              port: envCfg.dbConfig?.port ?? null,
              database: envCfg.dbConfig?.database ?? '',
              ssl: Boolean(envCfg.dbConfig?.ssl),
            }
          : {
              baseUrl: envCfg.baseUrl,
              headerKeys: envCfg.headers.filter((h) => h.enabled).map((h) => h.key),
            };
      // Strip all secret values, DB passwords, and connectionStrings!
      return {
        connections: conns.map((c) => ({
          id: c.id,
          name: c.name,
          description: c.description,
          kind: c.kind ?? 'http',
          envs: {
            DEV: summarizeEnv(c.envs.DEV, c.kind ?? 'http'),
            UAT: summarizeEnv(c.envs.UAT, c.kind ?? 'http'),
            PROD: summarizeEnv(c.envs.PROD, c.kind ?? 'http'),
          },
        })),
      };
    }

    case 'inspect_db_schema': {
      const env = String(args.env ?? 'DEV').toUpperCase() as EnvType;
      if (env === 'PROD') {
        throw new Error('MCP security guardrail: inspect_db_schema is restricted to DEV and UAT only.');
      }
      const connectionId = String(args.connectionId ?? '').trim();
      if (!connectionId) throw new Error('connectionId is required');
      const { dbConfig } = await resolveDbConnectionForExecution(ctx, connectionId, env);
      const tableFilter =
        typeof args.table === 'string' && args.table.trim() ? args.table.trim() : undefined;
      const schemaRes = await introspectDatabaseSchema(dbConfig, ctx.dataDir, tableFilter);

      if (!tableFilter && schemaRes.tables.length > MCP_DB_SCHEMA_COMPACT_THRESHOLD) {
        return {
          dialect: schemaRes.dialect,
          durationMs: schemaRes.durationMs,
          compactMode: true,
          tableCount: schemaRes.tables.length,
          tables: schemaRes.tables.map((t) => {
            const dotIdx = t.name.indexOf('.');
            const schema =
              dotIdx > 0
                ? t.name.slice(0, dotIdx)
                : schemaRes.dialect === 'postgres'
                  ? 'public'
                  : schemaRes.dialect === 'mssql'
                    ? 'dbo'
                    : null;
            return {
              name: t.name,
              schema,
              columnCount: t.columns.length,
              sampleColumns: t.columns.slice(0, MCP_DB_SCHEMA_SAMPLE_COLUMNS).map((c) => c.name),
              ...(t.columns.length > MCP_DB_SCHEMA_SAMPLE_COLUMNS
                ? { moreColumns: t.columns.length - MCP_DB_SCHEMA_SAMPLE_COLUMNS }
                : {}),
            };
          }),
          hint: `Returned compact summaries for ${schemaRes.tables.length} tables. Pass table="<table_name>" to inspect full column definitions for a specific table.`,
        };
      }
      return schemaRes;
    }

    case 'fetch_schema_sample': {
      const env = (String(args.env ?? 'DEV').toUpperCase() as EnvType);
      if (env === 'PROD') {
        throw new Error('MCP security guardrail: fetch_schema_sample is restricted to DEV and UAT only.');
      }
      const res = await fetchSchemaSampleViaGet(ctx, {
        connectionId: typeof args.connectionId === 'string' ? args.connectionId : undefined,
        env,
        path: String(args.path ?? ''),
        dataPath: typeof args.dataPath === 'string' ? args.dataPath : undefined,
      });
      const compactedSample = compactSchemaSampleResponse(res.sampleResponse);
      return {
        url: res.url,
        httpStatus: res.httpStatus,
        durationMs: res.durationMs,
        dataPath: res.dataPath,
        candidatePaths: res.candidatePaths,
        targetFields: res.targetFields,
        sampleResponse: compactedSample.value,
        ...(compactedSample.truncated ? { sampleResponseTruncated: true } : {}),
      };
    }

    case 'list_custom_nodes': {
      const status =
        typeof args.status === 'string'
          ? (args.status as 'pending_review' | 'approved' | 'rejected')
          : undefined;
      const includeDetails = args.includeDetails === true;
      const items = await listCustomNodes(ctx, status);
      if (includeDetails) {
        return { items };
      }
      return {
        items: items.map((n) => ({
          id: n.id,
          name: n.name,
          description: n.description,
          kind: n.kind,
          category: n.category,
          language: n.language,
          mode: n.mode,
          paramsSchema: n.paramsSchema,
          inputPorts: n.inputPorts,
          outputPorts: n.outputPorts,
          reviewStatus: n.reviewStatus,
          updatedAt: n.updatedAt,
          codeLength: n.code ? n.code.length : 0,
          subGraphNodeCount: n.subGraph?.nodes?.length ?? 0,
        })),
      };
    }

    case 'get_custom_node': {
      const id = String(args.id ?? '').trim();
      if (!id) throw new Error('id is required');
      const item = await getCustomNodeById(ctx, id);
      if (!item) throw new Error(`Custom node "${id}" not found`);
      return { item };
    }

    case 'create_custom_node_draft': {
      const parsed = z
        .object({
          name: z.string().min(1),
          description: z.string().optional().default(''),
          kind: CustomNodeKindSchema.optional().default('code'),
          category: z.enum(['Input', 'Transform', 'Control', 'Action', 'Output']).optional().default('Transform'),
          color: z.string().optional().default('fuchsia'),
          language: CodeLanguageSchema.optional().default('javascript'),
          mode: CodeExecutionModeSchema.optional().default('all_items'),
          timeoutMs: z.number().int().min(500).max(60000).optional().default(15000),
          paramsSchema: z.array(CustomNodeParamSchema).optional().default([]),
          code: z.string().optional().default(''),
          inputPorts: z.array(ComponentPortSchema).optional(),
          outputPorts: z.array(ComponentPortSchema).optional(),
          subGraph: WorkflowGraphSchema.optional(),
          sampleInput: z.array(z.unknown()).optional().default([]),
        })
        .parse(args);

      if (parsed.kind === 'code' && !parsed.code.trim()) {
        throw new Error('code is required when kind="code"');
      }

      const created = await createCustomNode(ctx, {
        ...parsed,
        reviewStatus: 'pending_review',
        createdBy: 'mcp-agent',
        reviewNote: 'Created by AI Agent via MCP — awaiting human review',
      });
      return {
        created,
        nextStep: `Call test_custom_node(id="${created.id}") to self-verify, then ask a human to review & approve in the UI.`,
      };
    }

    case 'update_custom_node_draft': {
      const id = String(args.id ?? '');
      const parsed = z
        .object({
          name: z.string().min(1).optional(),
          description: z.string().optional(),
          kind: CustomNodeKindSchema.optional(),
          language: CodeLanguageSchema.optional(),
          mode: CodeExecutionModeSchema.optional(),
          paramsSchema: z.array(CustomNodeParamSchema).optional(),
          code: z.string().optional(),
          inputPorts: z.array(ComponentPortSchema).optional(),
          outputPorts: z.array(ComponentPortSchema).optional(),
          subGraph: WorkflowGraphSchema.optional(),
          sampleInput: z.array(z.unknown()).optional(),
        })
        .parse(args);
      const updated = await updateCustomNode(ctx, id, {
        ...parsed,
        reviewStatus: 'pending_review',
        reviewNote: 'Updated by AI Agent via MCP — awaiting human review',
      });
      if (!updated) throw new Error(`Custom node "${id}" not found`);
      return { updated };
    }

    case 'test_custom_node': {
      const id = String(args.id ?? '');
      const def = await getCustomNodeById(ctx, id);
      if (!def) throw new Error(`Custom node "${id}" not found`);
      if (def.kind === 'composite') {
        const env = String(args.env ?? 'DEV').toUpperCase() as EnvType;
        if (env === 'PROD') {
          throw new Error('MCP security guardrail: test_custom_node on composite components is restricted to DEV and UAT only.');
        }
        return await testCompositeCustomNode(ctx, def, {
          sampleInput: Array.isArray(args.sampleInput) ? args.sampleInput : undefined,
          params:
            args.params && typeof args.params === 'object'
              ? (args.params as Record<string, unknown>)
              : undefined,
          env,
          dryRun: args.dryRun === true,
        });
      }
      const res = await testCustomNode(ctx, id, {
        sampleInput: Array.isArray(args.sampleInput) ? args.sampleInput : undefined,
        params:
          args.params && typeof args.params === 'object'
            ? (args.params as Record<string, unknown>)
            : undefined,
        nodes:
          args.nodes && typeof args.nodes === 'object'
            ? (args.nodes as Record<string, unknown>)
            : undefined,
      });
      return res;
    }

    case 'list_projects': {
      const [projRows, wfRows] = await Promise.all([
        ctx.db.select().from(projects).orderBy(asc(projects.name)).all(),
        ctx.db.select({ projectId: workflows.projectId }).from(workflows).all(),
      ]);
      const counts = new Map<string, number>();
      let unassignedCount = 0;
      for (const w of wfRows) {
        if (w.projectId) counts.set(w.projectId, (counts.get(w.projectId) ?? 0) + 1);
        else unassignedCount += 1;
      }
      return {
        items: projRows.map((p) => ({
          id: p.id,
          name: p.name,
          description: p.description,
          color: p.color,
          workflowCount: counts.get(p.id) ?? 0,
        })),
        unassignedCount,
      };
    }

    case 'create_project': {
      const parsed = z
        .object({
          name: z.string().trim().min(1).max(80),
          description: z.string().max(400).optional().default(''),
          color: ProjectColorSchema.optional().default('indigo'),
        })
        .parse(args);

      const existingAll = await ctx.db.select().from(projects).all();
      const dup = existingAll.find(
        (p) => p.name.trim().toLowerCase() === parsed.name.trim().toLowerCase()
      );
      if (dup) {
        throw new Error(`Project "${parsed.name}" already exists (id: ${dup.id})`);
      }

      const now = new Date().toISOString();
      const id = `proj_${nanoid(10)}`;
      await ctx.db
        .insert(projects)
        .values({
          id,
          name: parsed.name,
          description: parsed.description,
          color: parsed.color,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      return {
        created: {
          id,
          name: parsed.name,
          description: parsed.description,
          color: parsed.color,
          workflowCount: 0,
          createdAt: now,
          updatedAt: now,
        },
      };
    }

    case 'list_workflows': {
      const projectFilter = typeof args.projectId === 'string' ? args.projectId.trim() : '';
      const rows = await ctx.db
        .select()
        .from(workflows)
        .orderBy(desc(workflows.updatedAt))
        .all();
      const filtered = rows.filter((r) => {
        if (!projectFilter || projectFilter === '__all__') return true;
        if (projectFilter === '__unassigned__') return !r.projectId;
        return r.projectId === projectFilter;
      });
      return {
        items: filtered.map((r) => ({
          id: r.id,
          name: r.name,
          description: r.description,
          projectId: r.projectId ?? null,
          defaultEnv: r.defaultEnv,
          reviewStatus: r.reviewStatus,
          createdBy: r.createdBy,
          updatedAt: r.updatedAt,
        })),
      };
    }

    case 'get_workflow': {
      const id = String(args.id ?? '').trim();
      if (!id) throw new Error('id is required');
      const row = await ctx.db.select().from(workflows).where(eq(workflows.id, id)).get();
      if (!row) throw new Error(`Workflow "${id}" not found`);

      const requestedDraftId =
        typeof args.draftId === 'string' && args.draftId.trim() ? args.draftId.trim() : undefined;
      const summaryOnly = args.summaryOnly === true;
      const requestedNodeId =
        typeof args.nodeId === 'string' && args.nodeId.trim() ? args.nodeId.trim() : undefined;
      const includeDataRows = args.includeDataRows === true;
      const rawSampleLimit =
        typeof args.sampleRowLimit === 'number' && Number.isFinite(args.sampleRowLimit)
          ? Math.floor(args.sampleRowLimit)
          : MCP_DEFAULT_SAMPLE_ROW_LIMIT;
      const sampleRowLimit = Math.max(0, Math.min(MCP_MAX_SAMPLE_ROW_LIMIT, rawSampleLimit));

      let wfName = row.name;
      let wfDescription = row.description;
      let wfDefaultEnv = row.defaultEnv;
      let fullGraph = JSON.parse(row.graphJson) as WorkflowGraph;
      let draftMeta: Record<string, unknown> = {};

      if (requestedDraftId) {
        const draftRow = await ctx.db
          .select()
          .from(workflowChangeDrafts)
          .where(eq(workflowChangeDrafts.id, requestedDraftId))
          .get();
        if (!draftRow || draftRow.workflowId !== id) {
          throw new Error(`Draft "${requestedDraftId}" not found for workflow "${id}"`);
        }
        const snap = JSON.parse(draftRow.draftSnapshotJson) as {
          name?: string;
          description?: string;
          defaultEnv?: string;
          graph: WorkflowGraph;
        };
        wfName = snap.name ?? row.name;
        wfDescription = snap.description ?? row.description;
        wfDefaultEnv = snap.defaultEnv ?? row.defaultEnv;
        fullGraph = snap.graph;
        draftMeta = {
          draftId: draftRow.id,
          draftRevision: draftRow.draftRevision,
          draftStatus: draftRow.status,
          aiSummary: draftRow.aiSummary,
        };
      }

      const comments = await listWorkflowNodeComments(ctx, id, requestedNodeId);
      const nodeComments: Record<string, typeof comments> = {};
      for (const c of comments) {
        if (!nodeComments[c.nodeId]) nodeComments[c.nodeId] = [];
        nodeComments[c.nodeId].push(c);
      }

      if (requestedNodeId) {
        const targetNode = fullGraph.nodes.find((n) => n.id === requestedNodeId);
        if (!targetNode) {
          throw new Error(
            requestedDraftId
              ? `Node "${requestedNodeId}" not found in draft "${requestedDraftId}" of workflow "${id}"`
              : `Node "${requestedNodeId}" not found in workflow "${id}"`
          );
        }
        const sanitizedNode = sanitizeWorkflowNodeForMcp(targetNode, {
          includeDataRows,
          sampleRowLimit,
        });
        const incomingEdges = fullGraph.edges.filter((e) => e.target === requestedNodeId);
        const outgoingEdges = fullGraph.edges.filter((e) => e.source === requestedNodeId);
        return {
          id: row.id,
          name: wfName,
          description: wfDescription,
          projectId: row.projectId ?? null,
          defaultEnv: wfDefaultEnv,
          reviewStatus: row.reviewStatus,
          reviewNote: row.reviewNote,
          createdBy: row.createdBy,
          ...draftMeta,
          nodeId: requestedNodeId,
          node: sanitizedNode,
          incomingEdges,
          outgoingEdges,
          totalNodes: fullGraph.nodes.length,
          totalEdges: fullGraph.edges.length,
          nodeComments,
        };
      }

      if (summaryOnly) {
        const nodeCommentCounts: Record<string, number> = {};
        for (const [nid, list] of Object.entries(nodeComments)) {
          nodeCommentCounts[nid] = list.length;
        }
        return {
          id: row.id,
          name: wfName,
          description: wfDescription,
          projectId: row.projectId ?? null,
          defaultEnv: wfDefaultEnv,
          reviewStatus: row.reviewStatus,
          reviewNote: row.reviewNote,
          createdBy: row.createdBy,
          ...draftMeta,
          summaryOnly: true,
          nodes: fullGraph.nodes.map((n) => ({
            id: n.id,
            type: n.type,
            label: n.data.label,
            note: n.data.note ? truncateStringWithNote(n.data.note, 300) : '',
            disabled: Boolean(n.data.disabled),
          })),
          edges: fullGraph.edges,
          nodeCommentCounts,
          hint: requestedDraftId
            ? `Pass nodeId="<id>" with draftId="${requestedDraftId}" to inspect a specific node config.`
            : 'Pass nodeId="<id>" to inspect a specific node config in detail.',
        };
      }

      const sanitizedGraph = sanitizeWorkflowGraphForMcp(fullGraph, {
        includeDataRows,
        sampleRowLimit,
      });

      return {
        id: row.id,
        name: wfName,
        description: wfDescription,
        projectId: row.projectId ?? null,
        defaultEnv: wfDefaultEnv,
        reviewStatus: row.reviewStatus,
        reviewNote: row.reviewNote,
        createdBy: row.createdBy,
        ...draftMeta,
        graph: sanitizedGraph,
        nodeComments,
      };
    }

    case 'create_or_update_workflow_draft': {
      const parsed = z
        .object({
          id: z.string().optional(),
          draftId: z.string().optional(),
          name: z.string().min(1),
          description: z.string().optional().default(''),
          aiSummary: z.string().optional(),
          changeSummary: z.string().optional(),
          defaultEnv: EnvTypeSchema.optional(),
          projectId: z.string().nullable().optional(),
          graph: WorkflowGraphSchema,
        })
        .parse(args);

      if (parsed.projectId) {
        const proj = await ctx.db
          .select({ id: projects.id })
          .from(projects)
          .where(eq(projects.id, parsed.projectId))
          .get();
        if (!proj) throw new Error(`Project "${parsed.projectId}" not found`);
      }

      const aiSummary = (parsed.aiSummary ?? parsed.changeSummary ?? '').trim();
      const now = new Date().toISOString();

      // Updating an EXISTING workflow: ALWAYS save as a separate Change Draft without modifying the active workflow!
      if (parsed.id) {
        const existing = await ctx.db
          .select()
          .from(workflows)
          .where(eq(workflows.id, parsed.id))
          .get();
        if (!existing) throw new Error(`Workflow "${parsed.id}" not found`);

        const activeGraph = JSON.parse(existing.graphJson) as WorkflowGraph;
        const { graph: normalizedGraph, restoredExcelRowCounts } = restoreWorkflowGraphFromActive(
          parsed.graph,
          activeGraph
        );

        const draft = await submitWorkflowChangeDraft(ctx, {
          workflowId: parsed.id,
          draftId: parsed.draftId,
          name: parsed.name,
          description: parsed.description,
          defaultEnv: parsed.defaultEnv,
          graph: normalizedGraph,
          aiSummary: aiSummary || 'Proposed changes by AI Agent via MCP',
          createdBy: 'mcp-agent',
          actorType: 'agent',
        });

        return {
          id: parsed.id,
          draftId: draft.id,
          draftRevision: draft.draftRevision,
          baseVersionNumber: draft.baseVersionNumber,
          status: draft.status,
          name: parsed.name,
          projectId: existing.projectId ?? null,
          reviewStatus: draft.status,
          aiSummary: draft.aiSummary,
          activeWorkflowModified: false,
          envChange: draft.diff?.envChange,
          riskAlerts: draft.diff?.riskAlerts ?? [],
          ...(Object.keys(restoredExcelRowCounts).length > 0
            ? { preservedExcelRowCounts: restoredExcelRowCounts }
            : {}),
          message:
            'AI Change Draft saved separately for human review (active workflow was NOT modified). Open "Review AI Changes" in API Ops Flow UI to inspect visual diff, preview trace, and approve or request changes.',
        };
      }

      const { graph: cleanNewGraph } = restoreWorkflowGraphFromActive(parsed.graph, null);
      const id = `wf_${nanoid(10)}`;
      const initialEnv: EnvType = parsed.defaultEnv ?? 'DEV';
      await ctx.db
        .insert(workflows)
        .values({
          id,
          name: parsed.name,
          description: parsed.description,
          projectId: parsed.projectId ?? null,
          graphJson: JSON.stringify(cleanNewGraph),
          isLocked: false,
          defaultEnv: initialEnv,
          reviewStatus: 'pending_review',
          reviewNote: aiSummary || 'Created by AI Agent via MCP — awaiting human review',
          createdBy: 'mcp-agent',
          createdAt: now,
          updatedAt: now,
        })
        .run();

      const initialDraft = await submitWorkflowChangeDraft(ctx, {
        workflowId: id,
        name: parsed.name,
        description: parsed.description,
        defaultEnv: initialEnv,
        graph: cleanNewGraph,
        aiSummary: aiSummary || 'Initial workflow created by AI Agent via MCP',
        createdBy: 'mcp-agent',
        actorType: 'agent',
        explicitBaseSnapshot: {
          name: '',
          description: '',
          defaultEnv: 'DEV',
          graph: { nodes: [], edges: [] },
        },
      });

      await emitWorkflowEventById(ctx, 'workflow.created', id, 'agent');

      return {
        id,
        draftId: initialDraft.id,
        draftRevision: initialDraft.draftRevision,
        name: parsed.name,
        projectId: parsed.projectId ?? null,
        reviewStatus: 'pending_review',
        message: 'Workflow created as AI Draft. Open API Ops Flow UI to visually inspect, test on DEV, and approve.',
      };
    }

    case 'preview_field_mapper': {
      const workflowId = String(args.workflowId ?? '').trim();
      if (!workflowId) throw new Error('workflowId is required');

      const wfRow = await ctx.db.select().from(workflows).where(eq(workflows.id, workflowId)).get();
      if (!wfRow) throw new Error(`Workflow "${workflowId}" not found`);

      const graph = JSON.parse(wfRow.graphJson) as WorkflowGraph;
      const mapperNodes = graph.nodes.filter((n) => n.type === 'field_mapper');
      const requestedNodeId = typeof args.nodeId === 'string' ? args.nodeId.trim() : '';

      const mapperNode = requestedNodeId
        ? graph.nodes.find((n) => n.id === requestedNodeId)
        : mapperNodes.length === 1
          ? mapperNodes[0]
          : undefined;

      if (!mapperNode) {
        throw new Error(
          mapperNodes.length === 0
            ? `Workflow "${workflowId}" has no field_mapper node`
            : `Workflow "${workflowId}" has ${mapperNodes.length} field_mapper nodes (${mapperNodes.map((n) => n.id).join(', ')}). Specify nodeId explicitly.`
        );
      }
      if (mapperNode.type !== 'field_mapper') {
        throw new Error(`Node "${mapperNode.id}" is "${mapperNode.type}", expected "field_mapper"`);
      }

      const cfg = FieldMapperConfigSchema.parse(mapperNode.data.config);
      const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
      const incomingEdges = graph.edges.filter((e) => e.target === mapperNode.id);

      const dynamicSourcesSkipped: Array<{ nodeId: string; type: string; label: string }> = [];
      const extractStaticTable = (
        srcNode: WorkflowGraph['nodes'][number] | undefined
      ): { columns: string[]; rows: Record<string, unknown>[] } => {
        if (!srcNode) return { columns: [], rows: [] };
        if (srcNode.type === 'excel_input') {
          const exCfg = ExcelInputConfigSchema.parse(srcNode.data.config);
          return { columns: exCfg.columns, rows: exCfg.rows };
        }
        if (srcNode.type === 'manual_form') {
          const mfCfg = ManualFormConfigSchema.parse(srcNode.data.config);
          let record: Record<string, unknown> = {};
          if (mfCfg.mode === 'json') {
            try {
              const parsed = JSON.parse(mfCfg.rawJson || '{}');
              if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                record = parsed as Record<string, unknown>;
              }
            } catch {
              record = {};
            }
          } else {
            for (const f of mfCfg.fields) {
              if (!f.name.trim()) continue;
              if (f.type === 'number') record[f.name] = f.value === '' ? null : Number(f.value);
              else if (f.type === 'boolean') record[f.name] = f.value.toLowerCase() === 'true';
              else record[f.name] = f.value;
            }
          }
          return { columns: Object.keys(record), rows: [record] };
        }
        dynamicSourcesSkipped.push({
          nodeId: srcNode.id,
          type: srcNode.type,
          label: srcNode.data.label,
        });
        return { columns: [], rows: [] };
      };

      const isMultiTableMode =
        cfg.inputPorts.length > 0 ||
        cfg.arrayMappings.length > 0 ||
        Boolean(cfg.primaryKeyColumn?.trim());

      const rawLimit = Number(args.limit ?? MCP_DEFAULT_PREVIEW_LIMIT);
      const limit = Math.min(
        MCP_MAX_PREVIEW_LIMIT,
        Math.max(1, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : MCP_DEFAULT_PREVIEW_LIMIT)
      );
      const requestedRefId =
        typeof args.referenceId === 'string' && args.referenceId.trim() !== ''
          ? normalizeJoinKey(args.referenceId)
          : null;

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
          const srcNode = nodeById.get(edge.source);
          const { columns, rows } = extractStaticTable(srcNode);
          const targetPortId =
            (edge.targetHandle && edge.targetHandle !== '__add_port__'
              ? edge.targetHandle
              : undefined) ??
            cfg.primaryPortId ??
            cfg.inputPorts[0]?.id ??
            edge.source;
          const portMeta = cfg.inputPorts.find((p) => p.id === targetPortId);
          const existing = tables[targetPortId];
          if (existing) {
            existing.rows = [...existing.rows, ...rows];
            existing.columns = Array.from(new Set([...existing.columns, ...columns]));
          } else {
            tables[targetPortId] = {
              portId: targetPortId,
              label: portMeta?.label || srcNode?.data.label || targetPortId,
              columns,
              rows,
            };
          }
        }

        const mapped = applyMultiTableFieldMappings(tables, cfg);
        const matchedEntries = requestedRefId
          ? mapped.results.filter((r) => r.primaryKey === requestedRefId)
          : mapped.results.slice(0, limit);

        const emptyPk = capDiagnosticArray(mapped.diagnostics.emptyPrimaryKeys, MCP_MAX_DIAGNOSTIC_ITEMS);
        const dupPk = capDiagnosticArray(mapped.diagnostics.duplicatePrimaryKeys, MCP_MAX_DIAGNOSTIC_ITEMS);
        const orphans = capDiagnosticArray(mapped.diagnostics.orphanChildRows, MCP_MAX_DIAGNOSTIC_ITEMS);
        const parentsWithout = capDiagnosticArray(
          mapped.diagnostics.parentsWithoutChildren,
          MCP_MAX_DIAGNOSTIC_ITEMS
        );
        const valErrs = capDiagnosticArray(mapped.validationErrors, MCP_MAX_DIAGNOSTIC_ITEMS);
        const fatalErrs = capDiagnosticArray(mapped.fatalKeyErrors, MCP_MAX_DIAGNOSTIC_ITEMS);
        const anyDiagTruncated =
          emptyPk.truncated || dupPk.truncated || orphans.truncated || parentsWithout.truncated;

        return {
          workflowId,
          nodeId: mapperNode.id,
          nodeLabel: mapperNode.data.label,
          mode: 'multi_table',
          referenceIdFilter: requestedRefId,
          totalPayloads: mapped.items.length,
          returnedCount: matchedEntries.length,
          items: matchedEntries.map((r) => {
            const rowErrs = capDiagnosticArray(r.validationErrors, MCP_MAX_DIAGNOSTIC_ITEMS);
            return {
              rowIndex: r.rowIndex,
              referenceId: r.primaryKey,
              arrayCounts: r.arrayCounts,
              validationErrors: rowErrs.items,
              ...(rowErrs.truncated
                ? { validationErrorsTotal: rowErrs.total, validationErrorsTruncated: true }
                : {}),
              payload: r.payload,
            };
          }),
          fatalKeyErrors: fatalErrs.items,
          ...(fatalErrs.truncated
            ? { fatalKeyErrorsTotal: fatalErrs.total, fatalKeyErrorsTruncated: true }
            : {}),
          validationErrors: valErrs.items,
          validationErrorsTotal: valErrs.total,
          ...(valErrs.truncated ? { validationErrorsTruncated: true } : {}),
          diagnostics: {
            ...mapped.diagnostics,
            emptyPrimaryKeys: emptyPk.items,
            duplicatePrimaryKeys: dupPk.items,
            orphanChildRows: orphans.items,
            parentsWithoutChildren: parentsWithout.items,
            counts: {
              emptyPrimaryKeys: emptyPk.total,
              duplicatePrimaryKeys: dupPk.total,
              orphanChildRows: orphans.total,
              parentsWithoutChildren: parentsWithout.total,
            },
            ...(anyDiagTruncated
              ? { truncated: true, maxEntriesPerArray: MCP_MAX_DIAGNOSTIC_ITEMS }
              : {}),
          },
          ...(dynamicSourcesSkipped.length > 0
            ? {
                warning:
                  'Some upstream nodes are dynamic and were not executed in static preview; use run_workflow_dev with mode=run_to_node to execute dynamic upstream nodes.',
                dynamicSourcesSkipped,
              }
            : {}),
        };
      }

      const firstIncoming = incomingEdges[0];
      const { rows } = extractStaticTable(firstIncoming ? nodeById.get(firstIncoming.source) : undefined);
      const mapped = applyFieldMappings(rows, cfg);
      const sliced = mapped.results.slice(0, limit);
      const valErrs = capDiagnosticArray(mapped.validationErrors, MCP_MAX_DIAGNOSTIC_ITEMS);
      return {
        workflowId,
        nodeId: mapperNode.id,
        nodeLabel: mapperNode.data.label,
        mode: 'single_table',
        totalPayloads: mapped.items.length,
        returnedCount: sliced.length,
        items: sliced.map((r) => {
          const rowErrs = capDiagnosticArray(r.validationErrors, MCP_MAX_DIAGNOSTIC_ITEMS);
          return {
            rowIndex: r.rowIndex,
            validationErrors: rowErrs.items,
            ...(rowErrs.truncated
              ? { validationErrorsTotal: rowErrs.total, validationErrorsTruncated: true }
              : {}),
            payload: r.payload,
          };
        }),
        fatalKeyErrors: [],
        validationErrors: valErrs.items,
        validationErrorsTotal: valErrs.total,
        ...(valErrs.truncated ? { validationErrorsTruncated: true } : {}),
        ...(dynamicSourcesSkipped.length > 0 ? { dynamicSourcesSkipped } : {}),
      };
    }

    case 'preview_sql_query': {
      const workflowId = String(args.workflowId ?? '').trim();
      if (!workflowId) throw new Error('workflowId is required');

      const wfRow = await ctx.db.select().from(workflows).where(eq(workflows.id, workflowId)).get();
      if (!wfRow) throw new Error(`Workflow "${workflowId}" not found`);

      const graph = JSON.parse(wfRow.graphJson) as WorkflowGraph;
      const sqlNodes = graph.nodes.filter((n) => n.type === 'sql_query');
      const requestedNodeId = typeof args.nodeId === 'string' ? args.nodeId.trim() : '';

      const sqlNode = requestedNodeId
        ? graph.nodes.find((n) => n.id === requestedNodeId)
        : sqlNodes.length === 1
          ? sqlNodes[0]
          : undefined;

      if (!sqlNode) {
        throw new Error(
          sqlNodes.length === 0
            ? `Workflow "${workflowId}" has no sql_query node`
            : `Workflow "${workflowId}" has ${sqlNodes.length} sql_query nodes (${sqlNodes.map((n) => n.id).join(', ')}). Specify nodeId explicitly.`
        );
      }
      if (sqlNode.type !== 'sql_query') {
        throw new Error(`Node "${sqlNode.id}" is "${sqlNode.type}", expected "sql_query"`);
      }

      const cfg = SqlQueryConfigSchema.parse(sqlNode.data.config);
      const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
      const incomingEdges = graph.edges.filter((e) => e.target === sqlNode.id);

      const dynamicSourcesSkipped: Array<{ nodeId: string; type: string; label: string }> = [];
      const extractStaticTable = (
        srcNode: WorkflowGraph['nodes'][number] | undefined
      ): { columns: string[]; rows: Record<string, unknown>[] } => {
        if (!srcNode) return { columns: [], rows: [] };
        if (srcNode.type === 'excel_input') {
          const exCfg = ExcelInputConfigSchema.parse(srcNode.data.config);
          return { columns: exCfg.columns, rows: exCfg.rows };
        }
        if (srcNode.type === 'manual_form') {
          const mfCfg = ManualFormConfigSchema.parse(srcNode.data.config);
          let record: Record<string, unknown> = {};
          if (mfCfg.mode === 'json') {
            try {
              const parsed = JSON.parse(mfCfg.rawJson || '{}');
              if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                record = parsed as Record<string, unknown>;
              }
            } catch {
              record = {};
            }
          } else {
            for (const f of mfCfg.fields) {
              if (!f.name.trim()) continue;
              if (f.type === 'number') record[f.name] = f.value === '' ? null : Number(f.value);
              else if (f.type === 'boolean') record[f.name] = f.value.toLowerCase() === 'true';
              else record[f.name] = f.value;
            }
          }
          return { columns: Object.keys(record), rows: [record] };
        }
        dynamicSourcesSkipped.push({
          nodeId: srcNode.id,
          type: srcNode.type,
          label: srcNode.data.label,
        });
        return { columns: [], rows: [] };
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
        const srcNode = nodeById.get(edge.source);
        const { columns, rows } = extractStaticTable(srcNode);
        const targetPortId =
          (edge.targetHandle && edge.targetHandle !== '__add_port__'
            ? edge.targetHandle
            : undefined) ??
          cfg.primaryPortId ??
          cfg.inputPorts[0]?.id ??
          edge.source;
        const existing = tablesByPort.get(targetPortId);
        if (existing) {
          existing.rows = [...existing.rows, ...rows];
          existing.columns = Array.from(new Set([...existing.columns, ...columns]));
        } else {
          const alias = sanitizeSqlAlias(srcNode?.data.label || targetPortId, usedAliases);
          usedAliases.add(alias.toLowerCase());
          tablesByPort.set(targetPortId, {
            portId: targetPortId,
            alias,
            label: srcNode?.data.label || alias,
            columns,
            rows,
          });
        }
      }

      const rawLimit = Number(args.limit ?? MCP_DEFAULT_PREVIEW_LIMIT);
      const limit = Math.min(
        MCP_MAX_PREVIEW_LIMIT,
        Math.max(1, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : MCP_DEFAULT_PREVIEW_LIMIT)
      );
      const requestedRefId =
        typeof args.referenceId === 'string' && args.referenceId.trim() !== ''
          ? normalizeJoinKey(args.referenceId)
          : null;

      const preview = await runSqlQueryPreview({
        config: cfg,
        tables: Array.from(tablesByPort.values()),
        referenceId: requestedRefId,
        limit,
      });

      const availRefs = capDiagnosticArray(preview.availableReferenceIds, MCP_MAX_DIAGNOSTIC_ITEMS);
      const emptyPk = capDiagnosticArray(preview.diagnostics.emptyPrimaryKeys, MCP_MAX_DIAGNOSTIC_ITEMS);
      const dupPk = capDiagnosticArray(preview.diagnostics.duplicatePrimaryKeys, MCP_MAX_DIAGNOSTIC_ITEMS);
      const dupOut = capDiagnosticArray(preview.diagnostics.duplicateOutputKeys, MCP_MAX_DIAGNOSTIC_ITEMS);
      const orphans = capDiagnosticArray(preview.diagnostics.orphanChildRows, MCP_MAX_DIAGNOSTIC_ITEMS);
      const parentsWithout = capDiagnosticArray(
        preview.diagnostics.parentsWithoutChildren,
        MCP_MAX_DIAGNOSTIC_ITEMS
      );
      const fatalErrs = capDiagnosticArray(preview.fatalKeyErrors, MCP_MAX_DIAGNOSTIC_ITEMS);
      const anyDiagTruncated =
        emptyPk.truncated ||
        dupPk.truncated ||
        dupOut.truncated ||
        orphans.truncated ||
        parentsWithout.truncated;

      return {
        workflowId,
        nodeId: sqlNode.id,
        nodeLabel: sqlNode.data.label,
        dialect: preview.dialect,
        columns: preview.columns,
        referenceIdFilter: preview.filteredReferenceId,
        totalPayloads: preview.totalCount,
        returnedCount: preview.items.length,
        durationMs: preview.durationMs,
        items: preview.items,
        availableReferenceIds: availRefs.items,
        availableReferenceIdsTotal: availRefs.total,
        ...(availRefs.truncated ? { availableReferenceIdsTruncated: true } : {}),
        fatalKeyErrors: fatalErrs.items,
        ...(fatalErrs.truncated
          ? { fatalKeyErrorsTotal: fatalErrs.total, fatalKeyErrorsTruncated: true }
          : {}),
        diagnostics: {
          ...preview.diagnostics,
          emptyPrimaryKeys: emptyPk.items,
          duplicatePrimaryKeys: dupPk.items,
          duplicateOutputKeys: dupOut.items,
          orphanChildRows: orphans.items,
          parentsWithoutChildren: parentsWithout.items,
          counts: {
            emptyPrimaryKeys: emptyPk.total,
            duplicatePrimaryKeys: dupPk.total,
            duplicateOutputKeys: dupOut.total,
            orphanChildRows: orphans.total,
            parentsWithoutChildren: parentsWithout.total,
          },
          ...(anyDiagTruncated
            ? { truncated: true, maxEntriesPerArray: MCP_MAX_DIAGNOSTIC_ITEMS }
            : {}),
        },
        ...(dynamicSourcesSkipped.length > 0
          ? {
              warning:
                'Some upstream nodes are dynamic and were not executed in static preview; use run_workflow_dev with mode=run_to_node to execute dynamic upstream nodes.',
              dynamicSourcesSkipped,
            }
          : {}),
      };
    }

    case 'run_workflow_dev': {
      const env = String(args.env ?? 'DEV').toUpperCase() as EnvType;
      if (env === 'PROD') {
        throw new Error(
          'MCP security guardrail: run_workflow_dev is strictly restricted to DEV and UAT. PROD execution is blocked for MCP agents.'
        );
      }
      if (env !== 'DEV' && env !== 'UAT') {
        throw new Error(`Invalid env "${env}". Allowed: DEV, UAT`);
      }

      const ALLOWED_MODES = [
        'run_to_node',
        'test_first_row',
        'full',
        'retry_failed',
        'dry_run',
        'resume_incomplete',
      ] as const;
      const rawMode = String(args.mode ?? 'run_to_node');
      if (!(ALLOWED_MODES as readonly string[]).includes(rawMode)) {
        throw new Error(`Invalid mode "${rawMode}". Allowed: ${ALLOWED_MODES.join(', ')}`);
      }
      const mode = rawMode as (typeof ALLOWED_MODES)[number];
      const workflowId = String(args.workflowId ?? '');
      if (!workflowId) throw new Error('workflowId is required');
      if (mode === 'run_to_node' && !args.targetNodeId) {
        throw new Error('targetNodeId is required when mode is run_to_node');
      }
      const parentExecutionId =
        typeof args.parentExecutionId === 'string' && args.parentExecutionId.trim()
          ? args.parentExecutionId.trim()
          : undefined;
      if ((mode === 'retry_failed' || mode === 'resume_incomplete') && !parentExecutionId) {
        throw new Error(`parentExecutionId is required when mode is ${mode}`);
      }
      if (parentExecutionId) {
        const parentRow = await ctx.db
          .select({ id: executions.id, env: executions.env })
          .from(executions)
          .where(eq(executions.id, parentExecutionId))
          .get();
        if (parentRow && parentRow.env === 'PROD') {
          throw new Error(
            'MCP security guardrail: Cannot reference a PROD parentExecutionId via MCP.'
          );
        }
      }

      const pauseOnError = args.pauseOnError === true;
      const pauseAfterFailures =
        typeof args.pauseAfterFailures === 'number' && Number.isFinite(args.pauseAfterFailures)
          ? Math.max(1, Math.min(1000, Math.floor(args.pauseAfterFailures)))
          : undefined;

      const summary = await startWorkflowExecution(ctx, {
        workflowId,
        draftId: typeof args.draftId === 'string' ? args.draftId : undefined,
        env,
        mode,
        targetNodeId: typeof args.targetNodeId === 'string' ? args.targetNodeId : undefined,
        parentExecutionId,
        pauseOnError,
        pauseAfterFailures,
        confirmProd: false,
        triggeredBy: 'mcp-agent',
        triggerType: 'mcp',
      });

      const shouldWait = args.waitForCompletion !== false;
      if (!shouldWait) {
        return {
          execution: summary,
          liveSnapshot: runRegistry.getSnapshot(summary.id) ?? null,
        };
      }

      const waited = await waitForExecutionProgress(ctx, summary.id, {
        timeoutMs: 60_000,
        forbidProd: true,
      });
      const hasGroupedFailureSummary = waited.failureSummary.totalFailedItems > 0;
      const needsFallbackFailedItems =
        !hasGroupedFailureSummary && (waited.paused || waited.status === 'failed');
      const detail = await buildCompactExecutionForMcp(ctx, summary.id, {
        nodeId:
          mode === 'run_to_node' && typeof args.targetNodeId === 'string'
            ? args.targetNodeId
            : undefined,
        includeNodeOutputs: false,
        slimNodeRuns: true,
        // Avoid duplicating failed items in BOTH execution.itemLogs and failureSummary.groups[].sampleItems
        itemFilter: needsFallbackFailedItems ? 'failed' : 'none',
        itemLimit: needsFallbackFailedItems ? 2 : 1,
        itemOffset: 0,
      });
      const compactFailureSummary = compactFailureSummaryForMcp(waited.failureSummary);
      if (waited.paused) {
        return {
          execution: detail ?? summary,
          paused: true,
          failureSummary: compactFailureSummary,
          liveSnapshot: waited.liveSnapshot,
        };
      }
      if (waited.timedOut) {
        return {
          execution: detail ?? summary,
          liveSnapshot: waited.liveSnapshot,
          timedOutWaiting: true,
          ...(waited.failureSummary.totalFailedItems > 0
            ? { failureSummary: compactFailureSummary }
            : {}),
        };
      }
      const failedCount =
        typeof detail?.failedCount === 'number' ? detail.failedCount : summary.failedCount;
      const status = typeof detail?.status === 'string' ? detail.status : summary.status;
      const hasFailures =
        failedCount > 0 || status === 'failed' || waited.failureSummary.totalFailedItems > 0;
      const targetNodeForHint =
        mode === 'run_to_node' && typeof args.targetNodeId === 'string' && args.targetNodeId.trim()
          ? args.targetNodeId.trim()
          : null;
      return {
        execution: detail ?? summary,
        ...(hasFailures
          ? { failureSummary: compactFailureSummary }
          : {
              hint: targetNodeForHint
                ? `Execution completed with 0 failures; target node "${targetNodeForHint}" output is included above (other node outputs and itemLogs omitted). Call get_execution_detail(executionId="${summary.id}", nodeId="<id>" | itemFilter="sample") to inspect other nodes.`
                : `Execution completed with 0 failures; node outputs and itemLogs omitted. Call get_execution_detail(executionId="${summary.id}", nodeId="<id>" | itemFilter="sample") to inspect details.`,
            }),
      };
    }

    case 'get_execution_detail': {
      const executionId = String(args.executionId ?? '').trim();
      if (!executionId) throw new Error('executionId is required');
      const rawFilter = typeof args.itemFilter === 'string' ? args.itemFilter.trim() : undefined;
      const ALLOWED_FILTERS: readonly McpExecutionItemFilter[] = ['none', 'failed', 'sample', 'all'];
      if (rawFilter !== undefined && !ALLOWED_FILTERS.includes(rawFilter as McpExecutionItemFilter)) {
        throw new Error(`Invalid itemFilter "${rawFilter}". Allowed: ${ALLOWED_FILTERS.join(', ')}`);
      }
      const itemLimit =
        typeof args.itemLimit === 'number' && Number.isFinite(args.itemLimit)
          ? Math.floor(args.itemLimit)
          : undefined;
      const itemOffset =
        typeof args.itemOffset === 'number' && Number.isFinite(args.itemOffset)
          ? Math.floor(args.itemOffset)
          : undefined;
      const requestedNodeId =
        typeof args.nodeId === 'string' && args.nodeId.trim() ? args.nodeId.trim() : undefined;

      const effectiveItemFilter: McpExecutionItemFilter | undefined =
        rawFilter !== undefined
          ? (rawFilter as McpExecutionItemFilter)
          : requestedNodeId
            ? 'none'
            : undefined;

      const isItemPaginationMode =
        !requestedNodeId &&
        args.includeNodeOutputs !== true &&
        (rawFilter === 'all' || rawFilter === 'failed' || rawFilter === 'sample');

      const detail = await buildCompactExecutionForMcp(ctx, executionId, {
        nodeId: requestedNodeId,
        includeNodeOutputs: args.includeNodeOutputs === true,
        omitNodeRuns: args.omitNodeRuns === true,
        slimNodeRuns: isItemPaginationMode,
        singleNodeOnly: Boolean(requestedNodeId),
        itemFilter: effectiveItemFilter,
        itemLimit,
        itemOffset,
      });
      if (!detail) throw new Error(`Execution "${executionId}" not found`);
      return { execution: detail };
    }

    case 'get_failure_summary': {
      const executionId = String(args.executionId ?? '').trim();
      if (!executionId) throw new Error('executionId is required');
      const sampleSize =
        typeof args.sampleSize === 'number' && Number.isFinite(args.sampleSize)
          ? Math.floor(args.sampleSize)
          : undefined;
      const maxItemIdsPerGroup =
        typeof args.maxItemIdsPerGroup === 'number' && Number.isFinite(args.maxItemIdsPerGroup)
          ? Math.floor(args.maxItemIdsPerGroup)
          : undefined;
      const summary = await getExecutionFailureSummary(ctx, executionId, {
        forbidProd: true,
        sampleSize,
        maxItemIdsPerGroup,
      });
      return { summary };
    }

    case 'wait_for_execution': {
      const executionId = String(args.executionId ?? '').trim();
      if (!executionId) throw new Error('executionId is required');
      const timeoutMs =
        typeof args.timeoutMs === 'number' && Number.isFinite(args.timeoutMs)
          ? Math.floor(args.timeoutMs)
          : undefined;
      const stopOnFailCount =
        typeof args.stopOnFailCount === 'number' && Number.isFinite(args.stopOnFailCount)
          ? Math.floor(args.stopOnFailCount)
          : undefined;
      const sampleSize =
        typeof args.sampleSize === 'number' && Number.isFinite(args.sampleSize)
          ? Math.floor(args.sampleSize)
          : undefined;
      return await waitForExecutionProgress(ctx, executionId, {
        timeoutMs,
        stopOnFailCount,
        stopExecutionOnThreshold: args.stopExecutionOnThreshold === true,
        forbidProd: true,
        sampleSize,
      });
    }

    case 'list_active_executions': {
      const wfFilter = typeof args.workflowId === 'string' ? args.workflowId : null;
      const tasks = runRegistry.listTasks();
      // Guardrail: never expose PROD executions to MCP tools
      const filterTask = (t: (typeof tasks.active)[number]) =>
        t.execution.env !== 'PROD' && (!wfFilter || t.execution.workflowId === wfFilter);
      return {
        active: tasks.active.filter(filterTask),
        recent: tasks.recent.filter(filterTask),
      };
    }

    case 'patch_execution_item': {
      const executionId = String(args.executionId ?? '').trim();
      const itemId = String(args.itemId ?? '').trim();
      const reason = typeof args.reason === 'string' ? args.reason : '';
      const result = await patchExecutionItems(ctx, {
        executionId,
        patches: [
          {
            itemId,
            mappedPayload: args.mappedPayload,
            setFields:
              args.setFields && typeof args.setFields === 'object' && !Array.isArray(args.setFields)
                ? (args.setFields as Record<string, unknown>)
                : undefined,
            reason,
          },
        ],
        defaultReason: reason,
        requireReason: true,
        forbidProd: true,
        forbidSucceededItems: true,
        patchedBy: 'mcp',
        actorType: 'mcp',
      });
      const patch = result.items[0];
      return {
        ok: true,
        executionId,
        itemId,
        mappedPayload: patch.nextPayload,
        patch,
      };
    }

    case 'patch_execution_items': {
      const executionId = String(args.executionId ?? '').trim();
      const reason = typeof args.reason === 'string' ? args.reason : '';
      const rawPatches = Array.isArray(args.patches) ? args.patches : [];
      const patches = rawPatches.map((p) => {
        const obj = (p && typeof p === 'object' ? p : {}) as Record<string, unknown>;
        return {
          itemId: String(obj.itemId ?? '').trim(),
          mappedPayload: obj.mappedPayload,
          setFields:
            obj.setFields && typeof obj.setFields === 'object' && !Array.isArray(obj.setFields)
              ? (obj.setFields as Record<string, unknown>)
              : undefined,
          reason: typeof obj.reason === 'string' ? obj.reason : undefined,
        };
      });
      const result = await patchExecutionItems(ctx, {
        executionId,
        patches,
        defaultReason: reason,
        requireReason: true,
        forbidProd: true,
        forbidSucceededItems: true,
        patchedBy: 'mcp',
        actorType: 'mcp',
      });
      return {
        ok: true,
        ...result,
      };
    }

    case 'resume_execution': {
      const executionId = String(args.executionId ?? '').trim();
      if (!executionId) throw new Error('executionId is required');
      const retryFailed = args.retryFailed !== false;
      const resumed = await resumePausedExecution(ctx, executionId, {
        retryFailed,
        forbidProd: true,
      });
      const shouldWait = args.waitForCompletion !== false;
      if (!shouldWait) {
        return {
          ...resumed,
          liveSnapshot: runRegistry.getSnapshot(executionId) ?? null,
        };
      }
      const timeoutMs =
        typeof args.timeoutMs === 'number' && Number.isFinite(args.timeoutMs)
          ? Math.floor(args.timeoutMs)
          : 60_000;
      const waited = await waitForExecutionProgress(ctx, executionId, {
        timeoutMs,
        forbidProd: true,
      });
      return {
        ...resumed,
        ...waited,
      };
    }

    case 'upload_spreadsheet_to_node': {
      const workflowId = String(args.workflowId ?? '').trim();
      const fileName = String(args.fileName ?? '').trim();
      if (!workflowId) throw new Error('workflowId is required');
      if (!fileName) throw new Error('fileName is required');

      const hasBase64 = typeof args.contentBase64 === 'string' && args.contentBase64.trim().length > 0;
      const hasCsvText = typeof args.csvText === 'string' && args.csvText.length > 0;
      if (!hasBase64 && !hasCsvText) {
        throw new Error('Either contentBase64 or csvText is required');
      }

      const wfRow = await ctx.db.select().from(workflows).where(eq(workflows.id, workflowId)).get();
      if (!wfRow) throw new Error(`Workflow "${workflowId}" not found`);

      const graph = JSON.parse(wfRow.graphJson) as WorkflowGraph;
      const excelNodes = graph.nodes.filter((n) => n.type === 'excel_input');
      const requestedNodeId = typeof args.nodeId === 'string' ? args.nodeId.trim() : '';

      let targetNode = requestedNodeId
        ? graph.nodes.find((n) => n.id === requestedNodeId)
        : excelNodes.length === 1
          ? excelNodes[0]
          : undefined;

      if (!targetNode) {
        if (requestedNodeId) {
          throw new Error(`Node "${requestedNodeId}" not found in workflow "${workflowId}"`);
        }
        throw new Error(
          excelNodes.length === 0
            ? `Workflow "${workflowId}" has no excel_input node`
            : `Workflow "${workflowId}" has ${excelNodes.length} excel_input nodes (${excelNodes.map((n) => n.id).join(', ')}); please specify nodeId`
        );
      }
      if (targetNode.type !== 'excel_input') {
        throw new Error(`Node "${targetNode.id}" is "${targetNode.type}", expected "excel_input"`);
      }

      const buffer = hasBase64
        ? decodeBase64Payload(String(args.contentBase64)).buffer
        : Buffer.from(String(args.csvText), 'utf8');

      const parsed = await parseSpreadsheetBuffer(
        buffer,
        fileName,
        typeof args.sheet === 'string' && args.sheet.trim() ? args.sheet.trim() : undefined
      );

      const existingCfg = ExcelInputConfigSchema.parse(targetNode.data.config ?? {});
      const shouldAppend = args.append === true;
      const mergedCols = shouldAppend
        ? Array.from(new Set([...existingCfg.columns, ...parsed.columns]))
        : parsed.columns;
      const mergedRows = shouldAppend
        ? [...existingCfg.rows, ...parsed.rows]
        : parsed.rows;

      targetNode.data.config = {
        ...existingCfg,
        fileName: parsed.fileName,
        sheetName: parsed.sheetName,
        sheets: parsed.sheets,
        columns: mergedCols,
        rows: mergedRows,
        hasHeader: true,
      };

      const now = new Date().toISOString();
      await ctx.db
        .update(workflows)
        .set({
          graphJson: JSON.stringify(graph),
          reviewStatus: 'pending_review',
          reviewNote: `Spreadsheet "${parsed.fileName}" uploaded by AI Agent via MCP — awaiting human review`,
          revision: sql`${workflows.revision} + 1`,
          updatedAt: now,
        })
        .where(eq(workflows.id, workflowId))
        .run();
      await emitWorkflowEventById(ctx, 'workflow.updated', workflowId, 'agent');

      return {
        workflowId,
        nodeId: targetNode.id,
        fileName: parsed.fileName,
        sheetName: parsed.sheetName,
        sheets: parsed.sheets,
        columns: mergedCols,
        uploadedRows: parsed.rows.length,
        totalRowsInNode: mergedRows.length,
        appended: shouldAppend,
        sampleRows: parsed.rows.slice(0, 5),
        reviewStatus: 'pending_review',
      };
    }

    case 'upload_file': {
      const fileName = String(args.fileName ?? '').trim();
      const contentBase64 = String(args.contentBase64 ?? '');
      if (!fileName) throw new Error('fileName is required');
      if (!contentBase64.trim()) throw new Error('contentBase64 is required');

      const { buffer, dataUriMime } = decodeBase64Payload(contentBase64);
      const saved = await saveUploadedFile(ctx, {
        originalName: fileName,
        buffer,
        mimeType: typeof args.mimeType === 'string' && args.mimeType.trim()
          ? args.mimeType.trim()
          : dataUriMime,
        uploadedBy: 'mcp-agent',
      });
      return {
        file: saved,
        hint: `Attach this file in an http_request node using bodyMode="multipart" and multipartFields=[{ key: "file", type: "file", fileSource: "uploaded", fileId: "${saved.id}", enabled: true }].`,
      };
    }

    case 'list_uploaded_files': {
      const limit = typeof args.limit === 'number' && Number.isFinite(args.limit) ? args.limit : 50;
      const items = await listUploadedFiles(ctx, limit);
      return { items };
    }

    case 'list_wiki_shelves': {
      const shelves = await listWikiShelves(ctx);
      return { shelves };
    }

    case 'create_wiki_shelf': {
      const parsed = z
        .object({
          name: z.string().trim().min(1).max(100),
          description: z.string().max(500).optional().default(''),
          color: ProjectColorSchema.optional().default('indigo'),
          connectionId: z.string().nullable().optional().default(null),
          overviewNotes: z.string().max(10000).optional().default(''),
        })
        .parse(args);

      const shelf = await createWikiShelf(ctx, {
        ...parsed,
        createdBy: 'mcp-agent',
      });
      await triggerAutoMirrorIfEnabled(ctx);
      return { shelf };
    }

    case 'search_wiki_pages': {
      const pageType = args.pageType ? WikiPageTypeSchema.safeParse(args.pageType) : null;
      const source = args.source ? WikiSourceSchema.safeParse(args.source) : null;
      const method =
        typeof args.method === 'string' && args.method.trim()
          ? WikiHttpMethodSchema.safeParse(args.method.trim().toUpperCase())
          : null;
      const verificationStatus = args.verificationStatus
        ? WikiVerificationStatusSchema.safeParse(args.verificationStatus)
        : null;

      const items = await searchWikiPages(ctx, {
        shelfId: typeof args.shelfId === 'string' && args.shelfId.trim() ? args.shelfId.trim() : undefined,
        query: typeof args.query === 'string' && args.query.trim() ? args.query.trim() : undefined,
        section: typeof args.section === 'string' && args.section.trim() ? args.section.trim() : undefined,
        pageType: pageType?.success ? pageType.data : undefined,
        source: source?.success ? source.data : undefined,
        method: method?.success ? method.data : undefined,
        tag: typeof args.tag === 'string' && args.tag.trim() ? args.tag.trim() : undefined,
        verificationStatus: verificationStatus?.success ? verificationStatus.data : undefined,
        limit:
          typeof args.limit === 'number' && Number.isFinite(args.limit)
            ? Math.min(200, Math.max(1, args.limit))
            : 50,
      });
      return { items, count: items.length };
    }

    case 'get_wiki_page': {
      const id = String(args.id ?? '').trim();
      if (!id) throw new Error('id is required');
      const includeUsages = args.includeUsages === true;
      const page = await getWikiPageById(ctx, id, { includeUsages });
      if (!page) throw new Error(`Wiki page "${id}" not found`);
      if (includeUsages && Array.isArray(page.usages) && page.usages.length > 15) {
        return {
          page: {
            ...page,
            usages: page.usages.slice(0, 15),
            totalUsages: page.usages.length,
            usagesTruncated: true,
          },
        };
      }
      return { page };
    }

    case 'list_handbook_pages': {
      const group = typeof args.group === 'string' ? args.group.trim() : '';
      const items = listHandbookPages().filter((p) => !group || p.group === group);
      return { items, count: items.length };
    }

    case 'get_handbook_page': {
      const id = String(args.id ?? '').trim();
      const page = id ? getHandbookPage(id) : null;
      if (!page) {
        const valid = listHandbookPages().map((p) => p.id).join(', ');
        throw new Error(`Handbook page "${id}" not found. Valid ids: ${valid}`);
      }
      return { id: page.id, title: page.title, markdown: page.markdown };
    }

    case 'create_or_update_wiki_page': {
      const rawSnippet =
        typeof args.rawDevToolsSnippet === 'string' && args.rawDevToolsSnippet.trim()
          ? parseDevToolsSnippet(args.rawDevToolsSnippet)
          : null;

      const id = typeof args.id === 'string' && args.id.trim() ? args.id.trim() : '';
      const parsedHeaders = Array.isArray(args.requiredHeaders)
        ? z.array(WikiHeaderSpecSchema).parse(args.requiredHeaders)
        : rawSnippet
          ? rawSnippet.headers
          : undefined;
      const parsedQueryParams = Array.isArray(args.queryParams)
        ? z.array(WikiQueryParamSpecSchema).parse(args.queryParams)
        : rawSnippet
          ? rawSnippet.queryParams
          : undefined;
      const parsedTags = Array.isArray(args.tags)
        ? args.tags.map((t) => String(t))
        : undefined;
      const parsedPageType = args.pageType ? WikiPageTypeSchema.parse(args.pageType) : undefined;
      const parsedSource = args.source
        ? WikiSourceSchema.parse(args.source)
        : rawSnippet
          ? 'network_capture'
          : undefined;
      const parsedMethod =
        args.httpMethod === null
          ? null
          : typeof args.httpMethod === 'string' && args.httpMethod.trim()
            ? WikiHttpMethodSchema.parse(args.httpMethod.trim().toUpperCase())
            : rawSnippet
              ? rawSnippet.method
              : undefined;

      if (id) {
        const res = await updateWikiPage(ctx, id, {
          shelfId: typeof args.shelfId === 'string' && args.shelfId.trim() ? args.shelfId.trim() : undefined,
          title: typeof args.title === 'string' ? args.title : undefined,
          section: typeof args.section === 'string' ? args.section : undefined,
          pageType: parsedPageType,
          source: parsedSource,
          httpMethod: parsedMethod,
          path: typeof args.path === 'string' ? args.path : rawSnippet?.path,
          queryParams: parsedQueryParams,
          requiredHeaders: parsedHeaders,
          requestSampleJson:
            typeof args.requestSampleJson === 'string'
              ? args.requestSampleJson
              : rawSnippet?.requestSampleJson,
          responseSampleJson:
            typeof args.responseSampleJson === 'string' ? args.responseSampleJson : undefined,
          tags: parsedTags,
          content: typeof args.content === 'string' ? args.content : undefined,
          changeSummary:
            typeof args.changeSummary === 'string' && args.changeSummary.trim()
              ? args.changeSummary.trim()
              : 'Updated by AI Agent via MCP',
          actor: 'mcp-agent',
          actorType: 'agent',
        });
        if (!res) throw new Error(`Wiki page "${id}" not found`);
        await triggerAutoMirrorIfEnabled(ctx);
        return {
          page: res.page,
          redactedHeaders: res.redactedHeaders,
          message:
            'Wiki page updated immediately and flagged as "updated_by_ai" (previous snapshot saved for human review/revert).',
        };
      }

      const shelfId = typeof args.shelfId === 'string' ? args.shelfId.trim() : '';
      if (!shelfId) throw new Error('shelfId is required when creating a new Wiki page');
      const title =
        typeof args.title === 'string' && args.title.trim()
          ? args.title.trim()
          : rawSnippet?.suggestedTitle || '';
      if (!title) throw new Error('title is required when creating a new Wiki page');

      const res = await createWikiPage(ctx, {
        shelfId,
        title,
        section: typeof args.section === 'string' ? args.section : rawSnippet?.suggestedSection ?? '',
        pageType: parsedPageType ?? 'endpoint',
        source: parsedSource ?? 'agent_discovered',
        httpMethod: parsedMethod ?? null,
        path: typeof args.path === 'string' ? args.path : rawSnippet?.path ?? '',
        queryParams: parsedQueryParams ?? [],
        requiredHeaders: parsedHeaders ?? [],
        requestSampleJson:
          typeof args.requestSampleJson === 'string'
            ? args.requestSampleJson
            : rawSnippet?.requestSampleJson ?? '',
        responseSampleJson:
          typeof args.responseSampleJson === 'string' ? args.responseSampleJson : '',
        tags: parsedTags ?? [],
        content: typeof args.content === 'string' ? args.content : '',
        actor: 'mcp-agent',
        actorType: 'agent',
      });
      await triggerAutoMirrorIfEnabled(ctx);
      return {
        page: res.page,
        redactedHeaders: res.redactedHeaders,
        message:
          'Wiki page created and immediately searchable (verificationStatus="ai_draft" until verified by a human).',
      };
    }

    case 'list_node_comments': {
      const workflowId = String(args.workflowId ?? '').trim();
      if (!workflowId) throw new Error('workflowId is required');
      const wf = await ctx.db
        .select({ id: workflows.id })
        .from(workflows)
        .where(eq(workflows.id, workflowId))
        .get();
      if (!wf) throw new Error(`Workflow "${workflowId}" not found`);
      const nodeId = typeof args.nodeId === 'string' && args.nodeId.trim() ? args.nodeId.trim() : undefined;
      const items = await listWorkflowNodeComments(ctx, workflowId, nodeId);
      return { workflowId, nodeId: nodeId ?? null, items };
    }

    case 'add_node_comment': {
      const workflowId = String(args.workflowId ?? '').trim();
      const nodeId = String(args.nodeId ?? '').trim();
      const body = String(args.body ?? '').trim();
      if (!workflowId) throw new Error('workflowId is required');
      if (!nodeId) throw new Error('nodeId is required');
      if (!body) throw new Error('body is required');

      const wfRow = await ctx.db
        .select({ id: workflows.id, graphJson: workflows.graphJson })
        .from(workflows)
        .where(eq(workflows.id, workflowId))
        .get();
      if (!wfRow) throw new Error(`Workflow "${workflowId}" not found`);

      const graph = JSON.parse(wfRow.graphJson) as WorkflowGraph;
      if (!graph.nodes.some((n) => n.id === nodeId)) {
        throw new Error(`Node "${nodeId}" not found in workflow "${workflowId}"`);
      }

      const comment = await createWorkflowNodeComment(ctx, {
        workflowId,
        nodeId,
        body,
        author: typeof args.author === 'string' && args.author.trim() ? args.author.trim() : 'AI Agent',
        authorType: 'agent',
        pinned: Boolean(args.pinned),
      });
      return {
        comment,
        message: 'Comment added to node (workflow graphJson and PROD reviewStatus unchanged).',
      };
    }

    default:
      throw new Error(`Unknown MCP tool "${toolName}"`);
  }
}

export function registerMcpRoutes(app: FastifyInstance, ctx: DbContext) {
  // UI Settings routes
  app.get('/api/mcp/settings', async (req) => {
    const settings = await getMcpSettings(ctx);
    const host = req.headers.host || `localhost:${process.env.PORT ?? 4000}`;
    const proto = (req.headers['x-forwarded-proto'] as string) || 'http';
    const endpointUrl = `${proto}://${host}/mcp`;

    return {
      enabled: settings.enabled,
      token: settings.token,
      endpointUrl,
      tools: MCP_TOOLS_CATALOG.map((t) => ({ name: t.name, description: t.description })),
      clientConfigSnippet: {
        mcpServers: {
          'api-ops-flow': {
            url: endpointUrl,
            headers: {
              Authorization: `Bearer ${settings.token}`,
            },
          },
        },
      },
    };
  });

  app.put('/api/mcp/settings', async (req, reply) => {
    const parsed = z.object({ enabled: z.boolean() }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const updated = await setMcpEnabled(ctx, parsed.data.enabled);
    return updated;
  });

  app.post('/api/mcp/settings/rotate-token', async () => {
    return rotateMcpToken(ctx);
  });

  // ---- MCP Audit & Context Telemetry APIs ----
  const parseAuditFilterQuery = (raw: Record<string, unknown>): McpAuditListFilter => {
    const asBool = (v: unknown): boolean | undefined => {
      if (v === 'true' || v === '1' || v === true) return true;
      if (v === 'false' || v === '0' || v === false) return false;
      return undefined;
    };
    const asNum = (v: unknown): number | undefined => {
      if (v === undefined || v === null || v === '') return undefined;
      const n = Number(v);
      return Number.isFinite(n) ? n : undefined;
    };
    const asStr = (v: unknown): string | undefined =>
      typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;

    const statusParsed = McpAuditStatusSchema.safeParse(raw.status);
    return {
      toolName: asStr(raw.toolName),
      rpcMethod: asStr(raw.rpcMethod),
      status: statusParsed.success ? statusParsed.data : undefined,
      truncatedOnly: asBool(raw.truncatedOnly),
      wasTruncated: asBool(raw.wasTruncated),
      innerTruncated: asBool(raw.innerTruncated),
      minChars: asNum(raw.minChars),
      workflowId: asStr(raw.workflowId),
      executionId: asStr(raw.executionId),
      search: asStr(raw.search),
      from: asStr(raw.from),
      to: asStr(raw.to),
      limit: asNum(raw.limit),
      offset: asNum(raw.offset),
    };
  };

  app.get('/api/mcp/audit', async (req) => {
    const query = parseAuditFilterQuery((req.query ?? {}) as Record<string, unknown>);
    return listMcpAuditLogs(ctx, query);
  });

  app.get('/api/mcp/audit/stats', async (req) => {
    const raw = (req.query ?? {}) as Record<string, unknown>;
    const query = parseAuditFilterQuery(raw);
    return getMcpAuditStats(ctx, MCP_TOOLS_CATALOG, {
      from: query.from,
      to: query.to,
      toolName: query.toolName,
    });
  });

  app.get('/api/mcp/audit/export', async (req, reply) => {
    const raw = (req.query ?? {}) as Record<string, unknown>;
    const query = parseAuditFilterQuery(raw);
    const format = raw.format === 'csv' ? 'csv' : 'jsonl';
    const exported = exportMcpAuditLogs(ctx, query, format);
    reply
      .header('Content-Type', exported.contentType)
      .header('Content-Disposition', `attachment; filename="${exported.fileName}"`)
      .header('X-Export-Row-Count', String(exported.rowCount));
    return exported.content;
  });

  app.get('/api/mcp/audit/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const item = getMcpAuditLogDetail(ctx, id);
    if (!item) return reply.code(404).send({ error: 'MCP audit log not found' });
    return { item };
  });

  app.delete('/api/mcp/audit', async (req) => {
    const raw = (req.query ?? {}) as Record<string, unknown>;
    const olderThanDays =
      raw.olderThanDays !== undefined && raw.olderThanDays !== ''
        ? Number(raw.olderThanDays)
        : undefined;
    return clearMcpAuditLogs(
      ctx,
      olderThanDays !== undefined && Number.isFinite(olderThanDays)
        ? { olderThanDays }
        : undefined
    );
  });

  // MCP Discovery GET
  app.get('/mcp', async () => ({
    name: 'api-ops-flow',
    version: '1.0.0',
    protocol: 'MCP Streamable HTTP (JSON-RPC 2.0)',
    endpoint: '/mcp',
    toolsCount: MCP_TOOLS_CATALOG.length,
  }));

  // MCP Streamable HTTP JSON-RPC 2.0 Endpoint
  app.post('/mcp', async (req, reply) => {
    const startedAt = Date.now();
    const userAgent = String(req.headers['user-agent'] ?? '').slice(0, 160);
    const body = (req.body ?? {}) as JsonRpcRequest;
    const id = body.id ?? null;
    const method = body.method ?? '';

    const settings = await getMcpSettings(ctx);
    if (!settings.enabled) {
      const errMsg = 'MCP server is currently disabled in API Ops Flow settings.';
      recordMcpAuditLog(ctx, {
        rpcId: id,
        rpcMethod: method || 'unknown',
        clientInfo: userAgent,
        status: 'rpc_error',
        httpStatus: 503,
        durationMs: Date.now() - startedAt,
        errorMessage: errMsg,
      });
      return reply.code(503).send({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32000, message: errMsg },
      });
    }

    const authHeader = String(req.headers.authorization ?? '');
    const altToken = String(req.headers['x-mcp-token'] ?? '');
    const providedToken = authHeader.toLowerCase().startsWith('bearer ')
      ? authHeader.slice(7).trim()
      : altToken.trim();

    if (!providedToken || providedToken !== settings.token) {
      const errMsg = 'Unauthorized: Missing or invalid MCP Bearer Token.';
      recordMcpAuditLog(ctx, {
        rpcId: id,
        rpcMethod: method || 'auth_check',
        clientInfo: userAgent,
        status: 'auth_error',
        httpStatus: 401,
        durationMs: Date.now() - startedAt,
        errorMessage: errMsg,
      });
      return reply.code(401).send({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32001, message: errMsg },
      });
    }

    if (method === 'notifications/initialized') {
      return reply.code(202).send({});
    }

    if (method === 'initialize') {
      const clientObj =
        body.params?.clientInfo && typeof body.params.clientInfo === 'object'
          ? (body.params.clientInfo as Record<string, unknown>)
          : null;
      const clientLabel = clientObj
        ? [clientObj.name, clientObj.version].filter(Boolean).join('/') || userAgent
        : userAgent;

      const initResult = {
        protocolVersion: '2024-11-05',
        capabilities: {
          tools: { listChanged: false },
        },
        serverInfo: {
          name: 'api-ops-flow',
          version: '1.0.0',
        },
        instructions:
          'API Ops Flow MCP Server: 1) Call get_handbook_page(\'nodes/reference\') for exact node config & output schemas instead of inspecting old workflows. 2) Browse API Wiki (list_wiki_shelves, search_wiki_pages, get_wiki_page) and discover DEV/UAT API & DB schemas BEFORE building workflows; contribute discoveries via create_or_update_wiki_page. 3) Call get_handbook_page(\'sdk/overview\') before writing JS Code nodes and prefer global sdk.* over hand-written helpers (Python has no sdk yet). 4) Author reusable Custom Nodes & Workflow drafts with node.data.note and self-test on DEV/UAT (all drafts require human approval before PROD).',
      };
      const initText = JSON.stringify(initResult);
      const { sanitizedJson: reqJson, originalChars: reqChars } = sanitizeMcpArgsForAudit(
        body.params ?? null
      );
      recordMcpAuditLog(ctx, {
        rpcId: id,
        rpcMethod: 'initialize',
        clientInfo: clientLabel,
        status: 'ok',
        httpStatus: 200,
        durationMs: Date.now() - startedAt,
        requestChars: reqChars,
        rawResponseChars: initText.length,
        responseChars: initText.length,
        estResponseTokens: estimateMcpTokens(initText),
        requestArgsJson: reqJson,
        responseBody: initText,
      });
      return {
        jsonrpc: '2.0',
        id,
        result: initResult,
      };
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'tools/list') {
      const fullCatalogJson = JSON.stringify({ tools: MCP_TOOLS_CATALOG });
      const catalogSummaryBody = JSON.stringify({
        toolsCount: MCP_TOOLS_CATALOG.length,
        totalSchemaChars: fullCatalogJson.length,
        estSchemaTokens: estimateMcpTokens(fullCatalogJson),
        tools: MCP_TOOLS_CATALOG.map((t) => ({
          name: t.name,
          schemaChars: JSON.stringify(t).length,
        })),
      });
      recordMcpAuditLog(ctx, {
        rpcId: id,
        rpcMethod: 'tools/list',
        clientInfo: userAgent,
        status: 'ok',
        httpStatus: 200,
        durationMs: Date.now() - startedAt,
        rawResponseChars: fullCatalogJson.length,
        responseChars: fullCatalogJson.length,
        estResponseTokens: estimateMcpTokens(fullCatalogJson),
        responseBody: catalogSummaryBody,
      });
      return {
        jsonrpc: '2.0',
        id,
        result: {
          tools: MCP_TOOLS_CATALOG,
        },
      };
    }

    if (method === 'tools/call') {
      const toolName = String(body.params?.name ?? '');
      const toolArgs =
        body.params?.arguments && typeof body.params.arguments === 'object'
          ? (body.params.arguments as Record<string, unknown>)
          : {};
      const { sanitizedJson: sanitizedArgsJson, originalChars: requestChars } =
        sanitizeMcpArgsForAudit(toolArgs);

      try {
        const output = await executeMcpTool(ctx, toolName, toolArgs);
        const innerTruncated = detectInnerTruncation(output);
        const { text, truncated, originalChars, capStage } = capMcpPayload(output, {
          maxChars: MCP_DEFAULT_MAX_RESPONSE_CHARS,
          toolName,
        });
        const { workflowId, executionId } = extractMcpTraceIds(toolArgs, output);

        recordMcpAuditLog(ctx, {
          rpcId: id,
          rpcMethod: 'tools/call',
          toolName,
          clientInfo: userAgent,
          status: 'ok',
          httpStatus: 200,
          durationMs: Date.now() - startedAt,
          requestChars,
          rawResponseChars: originalChars,
          responseChars: text.length,
          estResponseTokens: estimateMcpTokens(text),
          wasTruncated: truncated,
          innerTruncated,
          capStage,
          workflowId,
          executionId,
          requestArgsJson: sanitizedArgsJson,
          responseBody: text,
        });

        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text,
              },
            ],
            isError: false,
          },
        };
      } catch (err) {
        const errText = err instanceof Error ? err.message : String(err);
        const { workflowId, executionId } = extractMcpTraceIds(toolArgs, undefined);
        recordMcpAuditLog(ctx, {
          rpcId: id,
          rpcMethod: 'tools/call',
          toolName,
          clientInfo: userAgent,
          status: 'tool_error',
          httpStatus: 200,
          durationMs: Date.now() - startedAt,
          requestChars,
          rawResponseChars: errText.length,
          responseChars: errText.length,
          estResponseTokens: estimateMcpTokens(errText),
          workflowId,
          executionId,
          requestArgsJson: sanitizedArgsJson,
          responseBody: errText,
          errorMessage: errText,
        });
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: errText,
              },
            ],
            isError: true,
          },
        };
      }
    }

    const notFoundMsg = `Method not found: ${method}`;
    recordMcpAuditLog(ctx, {
      rpcId: id,
      rpcMethod: method || 'unknown',
      clientInfo: userAgent,
      status: 'rpc_error',
      httpStatus: 400,
      durationMs: Date.now() - startedAt,
      errorMessage: notFoundMsg,
    });

    return reply.code(400).send({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: notFoundMsg },
    });
  });
}
