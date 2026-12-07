import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import {
  applyFieldMappings,
  applyMultiTableFieldMappings,
  applyWorkflowGraphPatch,
  CodeExecutionModeSchema,
  CodeLanguageSchema,
  ComponentPortSchema,
  CustomNodeKindSchema,
  CustomNodeParamSchema,
  EnvTypeSchema,
  ExcelInputConfigSchema,
  FieldMapperConfigSchema,
  FlexibleWorkflowEdgeSchema,
  FlexibleWorkflowGraphSchema,
  ManualFormConfigSchema,
  McpAuditStatusSchema,
  normalizeFlexibleWorkflowGraph,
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
  WorkflowPatchNodeSchema,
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
  compactExecutionItemLogSummaryForMcp,
  compactExecutionNodeRunForMcp,
  compactFailureSummaryForMcp,
  compactLoopOutputForMcp,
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
  safeJsonLength,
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
    name: 'get_workspace_context',
    description:
      'Bootstrap workspace in 1 call: non-secret connections, API Wiki shelves with compact page lists (id, title, method, path), Handbook index (incl. sdk/cheatsheet & nodes/reference), custom nodes summary, and workflowCount.',
    inputSchema: {
      type: 'object',
      properties: {
        includeWorkflows: { type: 'boolean', default: false },
      },
    },
  },
  {
    name: 'list_connections',
    description: 'List HTTP API & Database connections (non-secret metadata only; secrets/passwords never exposed).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'inspect_db_schema',
    description:
      'Introspect DB tables/columns on DEV/UAT only (PROD blocked). Compact summary when >20 tables; pass table for full columns.',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: { type: 'string' },
        env: { type: 'string', enum: ['DEV', 'UAT'], default: 'DEV' },
        table: { type: 'string' },
      },
      required: ['connectionId'],
    },
  },
  {
    name: 'fetch_schema_sample',
    description:
      'Run GET on DEV/UAT (PROD blocked) to discover API target fields & dataPath (sampleResponse arrays trimmed to 2 items).',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: { type: 'string' },
        env: { type: 'string', enum: ['DEV', 'UAT'], default: 'DEV' },
        path: { type: 'string' },
        dataPath: { type: 'string' },
      },
      required: ['path'],
    },
  },
  {
    name: 'list_custom_nodes',
    description: 'List Custom Nodes (slim metadata by default; set includeDetails=true or use get_custom_node for code/subGraph).',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['pending_review', 'approved', 'rejected'] },
        includeDetails: { type: 'boolean', default: false },
      },
    },
  },
  {
    name: 'get_custom_node',
    description: 'Get full details (code, subGraph, ports, paramsSchema, sampleInput) of one Custom Node.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    },
  },
  {
    name: 'create_custom_node_draft',
    description:
      'Create Custom Node draft (kind="code" JS/Python or "composite" subGraph; always pending_review). JS has global sdk.*: read get_handbook_page(\'sdk/cheatsheet\') or get_handbook_page(\'sdk/overview\') first.',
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
        paramsSchema: { type: 'array', items: { type: 'object' } },
        code: { type: 'string', description: 'JS/Python body for kind="code" (return ...)' },
        inputPorts: { type: 'array', items: { type: 'object' } },
        outputPorts: { type: 'array', items: { type: 'object' } },
        subGraph: { type: 'object' },
        sampleInput: { type: 'array', items: {} },
      },
      required: ['name'],
    },
  },
  {
    name: 'update_custom_node_draft',
    description:
      'Update Custom Node/Composite draft (resets reviewStatus=pending_review). JS has global sdk.*: read get_handbook_page(\'sdk/cheatsheet\') or get_handbook_page(\'sdk/overview\').',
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
    description: 'Test a Custom Node (sandbox) or Composite Component (DEV/UAT only or dryRun=true) before human review.',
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
    description: 'List workflow projects with workflow counts.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'create_project',
    description: 'Create a workflow Project (folder/group).',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        description: { type: 'string' },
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
    description: 'List saved workflows (optional projectId or "__unassigned__" filter).',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string' } },
    },
  },
  {
    name: 'get_workflow',
    description:
      'Get Workflow Graph + nodeComments. Default omits excel_input rows (_sampleRows); use summaryOnly=true for slim overview, nodeId for 1 node, or draftId for a change draft.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        draftId: { type: 'string' },
        summaryOnly: { type: 'boolean', default: false },
        nodeId: { type: 'string' },
        includeDataRows: { type: 'boolean', default: false },
        sampleRowLimit: { type: 'number', default: 3 },
      },
      required: ['id'],
    },
  },
  {
    name: 'create_or_update_workflow_draft',
    description:
      'Create workflow or save AI Change Draft (pending_review; PROD blocked; preserves excel_input rows when omitted/empty unless clearRows=true). Omit node.position & edge.id for backend auto-layout. Read get_handbook_page(ids=[\'nodes/reference\',\'sdk/cheatsheet\']) (or get_handbook_page(\'nodes/reference\') & get_handbook_page(\'sdk/overview\')). Code: config.inputs -> inputs.<name>. Loop: sourceHandle="item" & sourceHandle="done"; collect via merge (mode: "collect", extraFields) -> {{loop_id.items}}[].extra.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Existing workflow ID (saves separate draft without mutating active)' },
        draftId: { type: 'string' },
        name: { type: 'string' },
        description: { type: 'string' },
        aiSummary: { type: 'string' },
        changeSummary: { type: 'string' },
        defaultEnv: { type: 'string', enum: ['DEV', 'UAT', 'PROD'] },
        projectId: { type: ['string', 'null'] },
        autoLayout: { type: 'boolean', default: false },
        graph: {
          type: 'object',
          description: '{ nodes, edges } (node.position & edge.id optional)',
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
    name: 'patch_workflow_draft',
    description:
      'Surgically patch an existing workflow or pending draftId without resending the full graph. Upserts/removes nodes & edges (auto-removes dangling edges, shallow-merges data/config on existing nodes, preserves excel_input rows, auto-fills missing position & edge.id), and saves as pending_review draft.',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string' },
        draftId: { type: 'string' },
        name: { type: 'string' },
        description: { type: 'string' },
        defaultEnv: { type: 'string', enum: ['DEV', 'UAT', 'PROD'] },
        aiSummary: { type: 'string' },
        changeSummary: { type: 'string' },
        upsertNodes: { type: 'array', items: { type: 'object' } },
        removeNodeIds: { type: 'array', items: { type: 'string' } },
        upsertEdges: { type: 'array', items: { type: 'object' } },
        removeEdgeIds: { type: 'array', items: { type: 'string' } },
        autoLayout: { type: 'boolean', default: false },
      },
      required: ['workflowId'],
    },
  },
  {
    name: 'preview_field_mapper',
    description: 'Zero-HTTP preview of a field_mapper node (incl. Multi-CSV joins) with capped diagnostics.',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string' },
        nodeId: { type: 'string' },
        referenceId: { type: 'string' },
        limit: { type: 'number', default: 5 },
      },
      required: ['workflowId'],
    },
  },
  {
    name: 'preview_sql_query',
    description: 'Zero-HTTP preview of a sql_query node in read-only in-memory SQLite sandbox with capped diagnostics.',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string' },
        nodeId: { type: 'string' },
        referenceId: { type: 'string' },
        limit: { type: 'number', default: 5 },
      },
      required: ['workflowId'],
    },
  },
  {
    name: 'run_workflow_dev',
    description:
      'Run workflow/draft on DEV/UAT only (PROD blocked). Pass inspectNodeIds[] to return capped outputs + Code logs[] directly in this response (saves a follow-up get_execution_detail turn).',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string' },
        draftId: { type: 'string' },
        env: { type: 'string', enum: ['DEV', 'UAT'], default: 'DEV' },
        mode: {
          type: 'string',
          enum: ['run_to_node', 'test_first_row', 'full', 'retry_failed', 'dry_run', 'resume_incomplete'],
          default: 'run_to_node',
        },
        targetNodeId: { type: 'string' },
        inspectNodeIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Node IDs to include capped output & Code logs[] directly in response',
        },
        parentExecutionId: { type: 'string' },
        pauseOnError: { type: 'boolean', default: false },
        pauseAfterFailures: { type: 'number', default: 1 },
        waitForCompletion: { type: 'boolean', default: true },
      },
      required: ['workflowId'],
    },
  },
  {
    name: 'get_execution_detail',
    description:
      'Inspect DEV/UAT execution (PROD blocked). Pass nodeId for 1 node output+logs; itemFilter/itemLimit/itemOffset + itemView="summary"|"full" to inspect itemLogs; omitNodeRuns=true to skip nodeRuns.',
    inputSchema: {
      type: 'object',
      properties: {
        executionId: { type: 'string' },
        nodeId: { type: 'string' },
        includeNodeOutputs: { type: 'boolean', default: false },
        omitNodeRuns: { type: 'boolean', default: false },
        itemFilter: { type: 'string', enum: ['none', 'failed', 'sample', 'all'], default: 'failed' },
        itemView: { type: 'string', enum: ['summary', 'full'], default: 'full' },
        itemLimit: { type: 'number', default: 5 },
        itemOffset: { type: 'number', default: 0 },
      },
      required: ['executionId'],
    },
  },
  {
    name: 'get_failure_summary',
    description: 'Grouped error summary (by node, HTTP status, code/field, message) with itemIds & samples for DEV/UAT.',
    inputSchema: {
      type: 'object',
      properties: {
        executionId: { type: 'string' },
        sampleSize: { type: 'number', default: 3 },
        maxItemIdsPerGroup: { type: 'number', default: 200 },
      },
      required: ['executionId'],
    },
  },
  {
    name: 'wait_for_execution',
    description: 'Event-driven wait until DEV/UAT execution finishes, pauses, hits stopOnFailCount, or times out.',
    inputSchema: {
      type: 'object',
      properties: {
        executionId: { type: 'string' },
        timeoutMs: { type: 'number', default: 30000 },
        stopOnFailCount: { type: 'number' },
        stopExecutionOnThreshold: { type: 'boolean', default: false },
        sampleSize: { type: 'number', default: 3 },
      },
      required: ['executionId'],
    },
  },
  {
    name: 'list_active_executions',
    description: 'List active, paused, and recently finished non-PROD executions.',
    inputSchema: {
      type: 'object',
      properties: { workflowId: { type: 'string' } },
    },
  },
  {
    name: 'patch_execution_item',
    description:
      'Patch 1 failed DEV/UAT loop item input (loop.item via mappedPayload or setFields) with audit reason before retry_failed/resume_execution. Blocks PROD & succeeded items.',
    inputSchema: {
      type: 'object',
      properties: {
        executionId: { type: 'string' },
        itemId: { type: 'string' },
        mappedPayload: { type: 'object' },
        setFields: { type: 'object' },
        reason: { type: 'string' },
      },
      required: ['executionId', 'itemId', 'reason'],
    },
  },
  {
    name: 'patch_execution_items',
    description:
      'Atomically patch 1-500 failed DEV/UAT loop item inputs (loop.item) with audit reason before retry_failed/resume_execution. Blocks PROD & succeeded items.',
    inputSchema: {
      type: 'object',
      properties: {
        executionId: { type: 'string' },
        reason: { type: 'string' },
        patches: {
          type: 'array',
          minItems: 1,
          maxItems: 500,
          items: {
            type: 'object',
            properties: {
              itemId: { type: 'string' },
              mappedPayload: { type: 'object' },
              setFields: { type: 'object' },
              reason: { type: 'string' },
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
    description: 'Resume a paused DEV/UAT execution in-place (retries patched failed items by default; PROD blocked).',
    inputSchema: {
      type: 'object',
      properties: {
        executionId: { type: 'string' },
        retryFailed: { type: 'boolean', default: true },
        waitForCompletion: { type: 'boolean', default: true },
        timeoutMs: { type: 'number', default: 60000 },
      },
      required: ['executionId'],
    },
  },
  {
    name: 'upload_spreadsheet_to_node',
    description:
      'Parse & load .xlsx/.xls/.csv/.tsv (contentBase64 or csvText) into an excel_input node (sets pending_review).',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string' },
        nodeId: { type: 'string' },
        fileName: { type: 'string' },
        contentBase64: { type: 'string' },
        csvText: { type: 'string' },
        sheet: { type: 'string' },
        append: { type: 'boolean', default: false },
      },
      required: ['workflowId', 'fileName'],
    },
  },
  {
    name: 'upload_file',
    description: 'Upload a file (contentBase64, max 50 MB) to File Vault and return fileId for multipart http_request.',
    inputSchema: {
      type: 'object',
      properties: {
        fileName: { type: 'string' },
        contentBase64: { type: 'string' },
        mimeType: { type: 'string' },
      },
      required: ['fileName', 'contentBase64'],
    },
  },
  {
    name: 'list_uploaded_files',
    description: 'List files in the File Vault.',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number', default: 50 } },
    },
  },
  {
    name: 'list_wiki_shelves',
    description: 'List API Wiki shelves (prefer get_workspace_context to fetch shelves + pages in 1 call).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'create_wiki_shelf',
    description: 'Create an API Wiki bookshelf (deleting shelves via MCP is blocked).',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        description: { type: 'string' },
        color: {
          type: 'string',
          enum: ['indigo', 'emerald', 'sky', 'amber', 'rose', 'violet', 'cyan', 'slate'],
          default: 'indigo',
        },
        connectionId: { type: ['string', 'null'] },
        overviewNotes: { type: 'string' },
      },
      required: ['name'],
    },
  },
  {
    name: 'search_wiki_pages',
    description: 'Search API Wiki pages by shelf, query, section, type, method, tag, or status.',
    inputSchema: {
      type: 'object',
      properties: {
        shelfId: { type: 'string' },
        query: { type: 'string' },
        section: { type: 'string' },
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
      'Read 1 Wiki page (id) or batch up to 10 pages (ids[]) with Markdown, samples, headers/params (usages omitted unless includeUsages=true).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        ids: { type: 'array', items: { type: 'string' }, maxItems: 10 },
        includeUsages: { type: 'boolean', default: false },
      },
    },
  },
  {
    name: 'list_handbook_pages',
    description: 'List Built-in Handbook pages (nodes/reference, sdk/cheatsheet, sdk/overview, sdk/<ns>, code-node/*).',
    inputSchema: {
      type: 'object',
      properties: { group: { type: 'string' } },
    },
  },
  {
    name: 'get_handbook_page',
    description:
      'Read 1 Handbook page (id) or batch up to 10 pages (ids[]), e.g. ids=["nodes/reference","sdk/cheatsheet"].',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        ids: { type: 'array', items: { type: 'string' }, maxItems: 10 },
      },
    },
  },
  {
    name: 'create_or_update_wiki_page',
    description:
      'Create/update API Wiki page (auto-masks secrets, flags ai_draft/updated_by_ai, supports rawDevToolsSnippet cURL/fetch; delete blocked).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        shelfId: { type: 'string' },
        title: { type: 'string' },
        section: { type: 'string' },
        pageType: { type: 'string', enum: ['guide', 'endpoint'], default: 'endpoint' },
        source: {
          type: 'string',
          enum: ['official_docs', 'network_capture', 'agent_discovered', 'other'],
          default: 'agent_discovered',
        },
        httpMethod: {
          type: ['string', 'null'],
          enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', null],
        },
        path: { type: 'string' },
        queryParams: { type: 'array', items: { type: 'object' } },
        requiredHeaders: { type: 'array', items: { type: 'object' } },
        requestSampleJson: { type: 'string' },
        responseSampleJson: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        content: { type: 'string' },
        rawDevToolsSnippet: { type: 'string' },
        changeSummary: { type: 'string' },
      },
    },
  },
  {
    name: 'list_node_comments',
    description: 'List comments on workflow nodes (optional nodeId filter).',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string' },
        nodeId: { type: 'string' },
      },
      required: ['workflowId'],
    },
  },
  {
    name: 'add_node_comment',
    description: 'Add an AI comment on a workflow node (does NOT modify graphJson or PROD approval).',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string' },
        nodeId: { type: 'string' },
        body: { type: 'string' },
        pinned: { type: 'boolean', default: false },
        author: { type: 'string', default: 'AI Agent' },
      },
      required: ['workflowId', 'nodeId', 'body'],
    },
  },
];

type McpExecutionItemFilter = 'none' | 'failed' | 'sample' | 'all';
type McpExecutionItemView = 'summary' | 'full';

async function listSafeConnectionsForMcp(ctx: DbContext) {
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
  return conns.map((c) => ({
    id: c.id,
    name: c.name,
    description: c.description,
    kind: c.kind ?? 'http',
    envs: {
      DEV: summarizeEnv(c.envs.DEV, c.kind ?? 'http'),
      UAT: summarizeEnv(c.envs.UAT, c.kind ?? 'http'),
      PROD: summarizeEnv(c.envs.PROD, c.kind ?? 'http'),
    },
  }));
}

async function buildCompactExecutionForMcp(
  ctx: DbContext,
  executionId: string,
  options: {
    nodeId?: string;
    inspectNodeIds?: string[];
    includeNodeOutputs?: boolean;
    /** When true (run_workflow_dev or itemLogs pagination), omit outputPreview on non-target nodeRuns. */
    slimNodeRuns?: boolean;
    /** When true (get_execution_detail with omitNodeRuns=true), return empty nodeRuns[]. */
    omitNodeRuns?: boolean;
    /** When true (get_execution_detail with nodeId), return ONLY the target node in nodeRuns. */
    singleNodeOnly?: boolean;
    itemFilter?: McpExecutionItemFilter;
    itemView?: McpExecutionItemView;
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
  const inspectedIds = Array.from(
    new Set(
      [
        ...(requestedNodeId ? [requestedNodeId] : []),
        ...(options.inspectNodeIds ?? []).map((s) => s.trim()).filter(Boolean),
      ]
    )
  );
  const inspectedSet = new Set(inspectedIds);

  const includeNodeOutputs = options.includeNodeOutputs === true;
  const slimNodeRuns = options.slimNodeRuns === true;
  const omitNodeRuns = options.omitNodeRuns === true && inspectedSet.size === 0 && !includeNodeOutputs;
  const singleNodeOnly = options.singleNodeOnly === true && Boolean(requestedNodeId);

  // Targeted node output query ONLY when requested (never load unused huge output blobs)
  const outputByNodeId = new Map<string, unknown>();
  if (!omitNodeRuns && (includeNodeOutputs || inspectedIds.length > 0)) {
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
              inArray(executionNodeRuns.nodeId, inspectedIds)
            )
          )
          .all();
    for (const r of outRows) {
      outputByNodeId.set(r.nodeId, r.outputJson ? JSON.parse(r.outputJson) : null);
    }
  }

  const sourceNodeRuns = omitNodeRuns
    ? []
    : singleNodeOnly
      ? base.nodeRuns.filter((nr) => nr.nodeId === requestedNodeId)
      : base.nodeRuns;

  // Water-filling per-node output budget when inspecting multiple nodes via inspectNodeIds:
  // small nodes only consume their actual size so remaining budget flows to larger nodes
  // (e.g. a loop node alongside small code/db nodes) without spurious inner truncation.
  const maxOutputCharsByNodeId = new Map<string, number>();
  if (includeNodeOutputs) {
    for (const nr of sourceNodeRuns) {
      maxOutputCharsByNodeId.set(nr.nodeId, MCP_NODE_OUTPUT_ALL_MAX_CHARS);
    }
  } else if (inspectedIds.length <= 1) {
    for (const id of inspectedIds) {
      maxOutputCharsByNodeId.set(id, MCP_NODE_OUTPUT_SINGLE_MAX_CHARS);
    }
  } else {
    const TOTAL_INSPECT_BUDGET = 26_000;
    const measured = sourceNodeRuns
      .filter((nr) => inspectedSet.has(nr.nodeId))
      .map((nr) => {
        const rawOut = outputByNodeId.get(nr.nodeId) ?? null;
        const prepared = nr.nodeType === 'loop' ? compactLoopOutputForMcp(rawOut) : rawOut;
        const estChars = safeJsonLength(prepared);
        return { nodeId: nr.nodeId, estChars };
      })
      .sort((a, b) => a.estChars - b.estChars);

    let remainingBudget = TOTAL_INSPECT_BUDGET;
    let remainingCount = measured.length;
    for (const entry of measured) {
      const fairShare = Math.floor(remainingBudget / Math.max(1, remainingCount));
      const allowed = Math.min(MCP_NODE_OUTPUT_SINGLE_MAX_CHARS, Math.max(3_000, fairShare));
      const used = Math.min(entry.estChars, allowed);
      maxOutputCharsByNodeId.set(entry.nodeId, allowed);
      remainingBudget = Math.max(0, remainingBudget - used);
      remainingCount -= 1;
    }
  }

  const compactNodeRuns = sourceNodeRuns.map((nr) => {
    const includeThis = includeNodeOutputs || inspectedSet.has(nr.nodeId);
    return compactExecutionNodeRunForMcp(
      {
        ...nr,
        output: includeThis ? (outputByNodeId.get(nr.nodeId) ?? null) : null,
      },
      {
        includeOutput: includeThis,
        maxOutputChars: maxOutputCharsByNodeId.get(nr.nodeId) ?? MCP_NODE_OUTPUT_SINGLE_MAX_CHARS,
        slim: slimNodeRuns,
      }
    );
  });

  // Bounded item logs via indexed SQL pagination
  const itemLimit = Math.min(50, Math.max(1, Math.floor(options.itemLimit ?? 5)));
  const itemOffset = Math.max(0, Math.floor(options.itemOffset ?? 0));
  const explicitFilter = options.itemFilter;
  const itemView: McpExecutionItemView = options.itemView === 'summary' ? 'summary' : 'full';
  const formatItem =
    itemView === 'summary' ? compactExecutionItemLogSummaryForMcp : compactExecutionItemLogForMcp;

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
      compactItems = page.items.map(formatItem);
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
      compactItems = page.items.map(formatItem);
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
        compactItems = failedPage.items.map(formatItem);
      } else if (failedPage.totalAll > 0) {
        const samplePage = await listExecutionItemLogs(ctx, executionId, {
          offset: itemOffset,
          limit: itemLimit,
        });
        appliedFilter = 'sample';
        matchingTotal = samplePage?.total ?? 0;
        compactItems = (samplePage?.items ?? []).map(formatItem);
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
    ...(options.inspectNodeIds && options.inspectNodeIds.length > 0
      ? { outputIncludedForNodeIds: inspectedIds }
      : {}),
    ...(appliedFilter === 'none' ? { itemLogsOmitted: true } : {}),
    itemFilter: appliedFilter,
    ...(itemView === 'summary' ? { itemView } : {}),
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
    case 'get_workspace_context': {
      const includeWorkflows = args.includeWorkflows === true;
      const [safeConns, shelves, allWikiPages, customNodes, wfRows] = await Promise.all([
        listSafeConnectionsForMcp(ctx),
        listWikiShelves(ctx),
        searchWikiPages(ctx, { limit: 200 }),
        listCustomNodes(ctx),
        includeWorkflows
          ? ctx.db
              .select({
                id: workflows.id,
                name: workflows.name,
                projectId: workflows.projectId,
                defaultEnv: workflows.defaultEnv,
                reviewStatus: workflows.reviewStatus,
              })
              .from(workflows)
              .orderBy(desc(workflows.updatedAt))
              .all()
          : ctx.db.select({ id: workflows.id }).from(workflows).all(),
      ]);

      const pagesByShelf = new Map<string, typeof allWikiPages>();
      for (const p of allWikiPages) {
        const list = pagesByShelf.get(p.shelfId) ?? [];
        list.push(p);
        pagesByShelf.set(p.shelfId, list);
      }

      const MAX_PAGES_PER_SHELF = 50;
      const compactShelves = shelves.map((s) => {
        const shelfPages = pagesByShelf.get(s.id) ?? [];
        const sliced = shelfPages.slice(0, MAX_PAGES_PER_SHELF);
        return {
          id: s.id,
          name: s.name,
          connectionId: s.connectionId,
          connectionName: s.connectionName,
          ...(s.overviewNotes ? { overviewNotes: truncateStringWithNote(s.overviewNotes, 400) } : {}),
          pageCount: s.pageCount,
          unverifiedCount: s.unverifiedCount,
          pages: sliced.map((p) => ({
            id: p.id,
            title: p.title,
            ...(p.section ? { section: p.section } : {}),
            pageType: p.pageType,
            ...(p.httpMethod ? { httpMethod: p.httpMethod } : {}),
            ...(p.path ? { path: p.path } : {}),
            verificationStatus: p.verificationStatus,
          })),
          ...(shelfPages.length > MAX_PAGES_PER_SHELF
            ? { pagesTruncated: true, omittedPages: shelfPages.length - MAX_PAGES_PER_SHELF }
            : {}),
        };
      });

      const handbookPages = listHandbookPages().map((p) => ({
        id: p.id,
        title: p.title,
        group: p.group,
      }));

      const MAX_CUSTOM_NODES = 30;
      const compactCustomNodes = customNodes.slice(0, MAX_CUSTOM_NODES).map((n) => ({
        id: n.id,
        name: n.name,
        kind: n.kind,
        category: n.category,
        reviewStatus: n.reviewStatus,
      }));

      return {
        connections: safeConns,
        wikiShelves: compactShelves,
        handbookPages,
        recommendedHandbookIds: ['nodes/reference', 'sdk/cheatsheet'],
        customNodes: compactCustomNodes,
        totalCustomNodes: customNodes.length,
        workflowCount: wfRows.length,
        ...(includeWorkflows ? { workflows: wfRows.slice(0, 30) } : {}),
        nextStep:
          'Batch-read get_handbook_page({ ids: ["nodes/reference", "sdk/cheatsheet"] }) and get_wiki_page({ ids: [...] }) in parallel before authoring.',
      };
    }

    case 'list_connections': {
      return {
        connections: await listSafeConnectionsForMcp(ctx),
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
          autoLayout: z.boolean().optional().default(false),
          graph: FlexibleWorkflowGraphSchema,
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
        const activePosById = new Map(activeGraph.nodes.map((n) => [n.id, n.position]));
        const graphWithInheritedPos = parsed.autoLayout
          ? parsed.graph
          : {
              ...parsed.graph,
              nodes: parsed.graph.nodes.map((n) => ({
                ...n,
                position: n.position ?? activePosById.get(n.id),
              })),
            };
        const laidOutGraph = normalizeFlexibleWorkflowGraph(graphWithInheritedPos, {
          autoLayout: parsed.autoLayout,
        });
        const { graph: normalizedGraph, restoredExcelRowCounts } = restoreWorkflowGraphFromActive(
          laidOutGraph,
          activeGraph
        );
        const validatedGraph = WorkflowGraphSchema.parse(normalizedGraph);

        const draft = await submitWorkflowChangeDraft(ctx, {
          workflowId: parsed.id,
          draftId: parsed.draftId,
          name: parsed.name,
          description: parsed.description,
          defaultEnv: parsed.defaultEnv,
          graph: validatedGraph,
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
            'AI Change Draft saved separately for human review (active workflow was NOT modified). Test via run_workflow_dev(workflowId, draftId) or open "Review AI Changes" in API Ops Flow UI.',
        };
      }

      const laidOutNewGraph = normalizeFlexibleWorkflowGraph(parsed.graph, {
        autoLayout: parsed.autoLayout,
      });
      const { graph: cleanNewGraph } = restoreWorkflowGraphFromActive(laidOutNewGraph, null);
      const validatedNewGraph = WorkflowGraphSchema.parse(cleanNewGraph);
      const id = `wf_${nanoid(10)}`;
      const initialEnv: EnvType = parsed.defaultEnv ?? 'DEV';
      await ctx.db
        .insert(workflows)
        .values({
          id,
          name: parsed.name,
          description: parsed.description,
          projectId: parsed.projectId ?? null,
          graphJson: JSON.stringify(validatedNewGraph),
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
        graph: validatedNewGraph,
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

    case 'patch_workflow_draft': {
      const parsed = z
        .object({
          workflowId: z.string().trim().min(1),
          draftId: z.string().trim().min(1).optional(),
          name: z.string().trim().min(1).optional(),
          description: z.string().optional(),
          defaultEnv: EnvTypeSchema.optional(),
          aiSummary: z.string().optional(),
          changeSummary: z.string().optional(),
          upsertNodes: z.array(WorkflowPatchNodeSchema).optional().default([]),
          removeNodeIds: z.array(z.string()).optional().default([]),
          upsertEdges: z.array(FlexibleWorkflowEdgeSchema).optional().default([]),
          removeEdgeIds: z.array(z.string()).optional().default([]),
          autoLayout: z.boolean().optional().default(false),
        })
        .parse(args);

      const existing = await ctx.db
        .select()
        .from(workflows)
        .where(eq(workflows.id, parsed.workflowId))
        .get();
      if (!existing) throw new Error(`Workflow "${parsed.workflowId}" not found`);

      let baseName = existing.name;
      let baseDescription = existing.description;
      let baseDefaultEnv = (existing.defaultEnv || 'DEV') as EnvType;
      let baseGraph = JSON.parse(existing.graphJson) as WorkflowGraph;

      if (parsed.draftId) {
        const draftRow = await ctx.db
          .select()
          .from(workflowChangeDrafts)
          .where(eq(workflowChangeDrafts.id, parsed.draftId))
          .get();
        if (!draftRow || draftRow.workflowId !== parsed.workflowId) {
          throw new Error(`Draft "${parsed.draftId}" not found for workflow "${parsed.workflowId}"`);
        }
        const snap = JSON.parse(draftRow.draftSnapshotJson) as {
          name?: string;
          description?: string;
          defaultEnv?: EnvType;
          graph: WorkflowGraph;
        };
        baseName = snap.name ?? existing.name;
        baseDescription = snap.description ?? existing.description;
        baseDefaultEnv = (snap.defaultEnv ?? existing.defaultEnv ?? 'DEV') as EnvType;
        baseGraph = snap.graph;
      }

      const patchResult = applyWorkflowGraphPatch(baseGraph, {
        upsertNodes: parsed.upsertNodes,
        removeNodeIds: parsed.removeNodeIds,
        upsertEdges: parsed.upsertEdges,
        removeEdgeIds: parsed.removeEdgeIds,
        autoLayout: parsed.autoLayout,
      });

      const { graph: normalizedGraph, restoredExcelRowCounts } = restoreWorkflowGraphFromActive(
        patchResult.graph,
        baseGraph
      );
      const validatedGraph = WorkflowGraphSchema.parse(normalizedGraph);

      const nextName = parsed.name ?? baseName;
      const nextDescription = parsed.description ?? baseDescription;
      const nextDefaultEnv = parsed.defaultEnv ?? baseDefaultEnv;
      const aiSummary = (parsed.aiSummary ?? parsed.changeSummary ?? '').trim();

      const draft = await submitWorkflowChangeDraft(ctx, {
        workflowId: parsed.workflowId,
        draftId: parsed.draftId,
        name: nextName,
        description: nextDescription,
        defaultEnv: nextDefaultEnv,
        graph: validatedGraph,
        aiSummary: aiSummary || 'Surgical workflow patch by AI Agent via MCP',
        createdBy: 'mcp-agent',
        actorType: 'agent',
      });

      return {
        id: parsed.workflowId,
        draftId: draft.id,
        draftRevision: draft.draftRevision,
        baseVersionNumber: draft.baseVersionNumber,
        status: draft.status,
        reviewStatus: draft.status,
        name: nextName,
        projectId: existing.projectId ?? null,
        aiSummary: draft.aiSummary,
        activeWorkflowModified: false,
        patchSummary: {
          addedNodeIds: patchResult.addedNodeIds,
          updatedNodeIds: patchResult.updatedNodeIds,
          removedNodeIds: patchResult.removedNodeIds,
          addedEdgeIds: patchResult.addedEdgeIds,
          updatedEdgeIds: patchResult.updatedEdgeIds,
          removedEdgeIds: patchResult.removedEdgeIds,
          removedDanglingEdgeIds: patchResult.removedDanglingEdgeIds,
          totalNodes: validatedGraph.nodes.length,
          totalEdges: validatedGraph.edges.length,
        },
        envChange: draft.diff?.envChange,
        riskAlerts: draft.diff?.riskAlerts ?? [],
        ...(Object.keys(restoredExcelRowCounts).length > 0
          ? { preservedExcelRowCounts: restoredExcelRowCounts }
          : {}),
        message: `Surgical patch saved to Change Draft "${draft.id}" (rev #${draft.draftRevision}, active workflow unmodified). Test on DEV via run_workflow_dev(workflowId="${parsed.workflowId}", draftId="${draft.id}").`,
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

      const inspectNodeIds = Array.isArray(args.inspectNodeIds)
        ? Array.from(
            new Set(
              args.inspectNodeIds
                .map((x) => (typeof x === 'string' ? x.trim() : ''))
                .filter(Boolean)
            )
          ).slice(0, 10)
        : undefined;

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
        inspectNodeIds,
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
      const inspectedListText =
        inspectNodeIds && inspectNodeIds.length > 0 ? inspectNodeIds.join(', ') : null;
      return {
        execution: detail ?? summary,
        ...(hasFailures
          ? { failureSummary: compactFailureSummary }
          : {
              hint: targetNodeForHint
                ? `Execution completed with 0 failures; target node "${targetNodeForHint}" output is included above (other node outputs and itemLogs omitted). Call get_execution_detail(executionId="${summary.id}", nodeId="<id>" | itemFilter="sample") to inspect other nodes.`
                : inspectedListText
                  ? `Execution completed with 0 failures; inspected node outputs (${inspectedListText}) are included above (other node outputs and itemLogs omitted). Call get_execution_detail(executionId="${summary.id}", nodeId="<id>" | itemFilter="sample") for other details.`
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
      const rawItemView = typeof args.itemView === 'string' ? args.itemView.trim() : undefined;
      if (rawItemView !== undefined && rawItemView !== 'summary' && rawItemView !== 'full') {
        throw new Error(`Invalid itemView "${rawItemView}". Allowed: summary, full`);
      }
      const itemView: McpExecutionItemView = rawItemView === 'summary' ? 'summary' : 'full';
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
        itemView,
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
      const includeUsages = args.includeUsages === true;
      const capPageUsages = (page: NonNullable<Awaited<ReturnType<typeof getWikiPageById>>>) => {
        if (includeUsages && Array.isArray(page.usages) && page.usages.length > 15) {
          return {
            ...page,
            usages: page.usages.slice(0, 15),
            totalUsages: page.usages.length,
            usagesTruncated: true,
          };
        }
        return page;
      };

      if (Array.isArray(args.ids)) {
        const requestedIds = Array.from(
          new Set(args.ids.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean))
        );
        if (requestedIds.length === 0) throw new Error('ids must contain at least one wiki page id');
        if (requestedIds.length > 10) throw new Error('get_wiki_page accepts at most 10 ids per batch');
        const pages = [];
        const missingIds: string[] = [];
        for (const pid of requestedIds) {
          const p = await getWikiPageById(ctx, pid, { includeUsages });
          if (p) pages.push(capPageUsages(p));
          else missingIds.push(pid);
        }
        return {
          pages,
          count: pages.length,
          ...(missingIds.length > 0 ? { missingIds } : {}),
        };
      }

      const id = String(args.id ?? '').trim();
      if (!id) throw new Error('id or ids is required');
      const page = await getWikiPageById(ctx, id, { includeUsages });
      if (!page) throw new Error(`Wiki page "${id}" not found`);
      return { page: capPageUsages(page) };
    }

    case 'list_handbook_pages': {
      const group = typeof args.group === 'string' ? args.group.trim() : '';
      const items = listHandbookPages().filter((p) => !group || p.group === group);
      return { items, count: items.length };
    }

    case 'get_handbook_page': {
      if (Array.isArray(args.ids)) {
        const requestedIds = Array.from(
          new Set(args.ids.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean))
        );
        if (requestedIds.length === 0) throw new Error('ids must contain at least one handbook page id');
        if (requestedIds.length > 10) throw new Error('get_handbook_page accepts at most 10 ids per batch');
        const pages = [];
        const missingIds: string[] = [];
        for (const pid of requestedIds) {
          const p = getHandbookPage(pid);
          if (p) pages.push({ id: p.id, title: p.title, markdown: p.markdown });
          else missingIds.push(pid);
        }
        return {
          pages,
          count: pages.length,
          ...(missingIds.length > 0
            ? { missingIds, validIds: listHandbookPages().map((p) => p.id) }
            : {}),
        };
      }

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
          'API Ops Flow MCP: 1) Start with get_workspace_context() for connections, API Wiki shelves+pages, and Handbook index in 1 call. 2) Batch-read get_handbook_page({ids:[\'nodes/reference\',\'sdk/cheatsheet\']}) (or get_handbook_page(\'sdk/overview\') for rules) + get_wiki_page({ids:[...]}) in parallel before authoring; prefer global sdk.* in JS Code nodes (Python has no sdk yet). 3) Author with create_or_update_workflow_draft (omit node.position & edge.id for backend auto-layout) and fix surgically with patch_workflow_draft. 4) Self-test on DEV/UAT with run_workflow_dev({inspectNodeIds:[...]}) to run & verify outputs + Code logs[] in 1 turn (PROD requires human approval).',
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
