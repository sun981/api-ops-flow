import type { FastifyInstance } from 'fastify';
import { asc, desc, eq } from 'drizzle-orm';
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
  ExcelInputConfigSchema,
  FieldMapperConfigSchema,
  ManualFormConfigSchema,
  normalizeJoinKey,
  ProjectColorSchema,
  WorkflowGraphSchema,
  type EnvType,
  type MapperTableInput,
  type WorkflowGraph,
} from '@api-ops/shared';
import type { DbContext } from '../db/index.js';
import { projects, workflows } from '../db/schema.js';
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
  runRegistry,
  startWorkflowExecution,
  testCompositeCustomNode,
} from '../engine/executor.js';
import { executionItemLogs } from '../db/schema.js';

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
      'Introspect database tables and columns on DEV or UAT ONLY (PROD is blocked for MCP) using a Database connection ID from list_connections.',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: { type: 'string', description: 'Database Connection ID from list_connections' },
        env: { type: 'string', enum: ['DEV', 'UAT'], default: 'DEV' },
        table: { type: 'string', description: 'Optional specific table name to inspect' },
      },
      required: ['connectionId'],
    },
  },
  {
    name: 'fetch_schema_sample',
    description:
      'Safely execute a GET request against DEV or UAT to discover real API target fields and JSON data paths (PROD is blocked for MCP).',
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
    description: 'List all reusable Custom Nodes (approved and pending_review drafts).',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['pending_review', 'approved', 'rejected'] },
      },
    },
  },
  {
    name: 'create_custom_node_draft',
    description:
      'Create a new reusable Custom Node — either kind="code" (JS/Python sandbox script) OR kind="composite" (ComfyUI-style multi-node Component with inputPorts, outputPorts, paramsSchema, and internal subGraph containing DB/HTTP/If/Code nodes). Always created as pending_review for human approval.',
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
      'Update an existing Custom Node or Composite Component (code, subGraph, ports, description, or paramsSchema). Automatically resets reviewStatus to pending_review for human verification.',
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
    description: 'Get full Workflow Graph JSON (nodes & edges) for inspection or editing.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    },
  },
  {
    name: 'create_or_update_workflow_draft',
    description:
      'Create a new workflow or update an existing workflow graph as an AI Draft (reviewStatus=pending_review, defaultEnv=DEV). Cannot execute on PROD until a human approves it in the UI. For Multi-CSV Field Mapper nodes: wire multiple excel_input nodes via edges[].targetHandle matching field_mapper config.inputPorts[].id, set primaryPortId & primaryKeyColumn (text-normalized, preserves leading zeros like "00127"), define array TargetFields with itemType ("object"|"primitive") & itemFields[], and configure arrayMappings[] ({ targetPath, childPortId, parentKeyColumn?, childKeyColumn, emptyBehavior: "empty_array"|"omit", itemMode: "object"|"primitive", itemMappings[], primitiveRule?, filters[] }). For pure mapping-to-file workflows (no API calls): wire field_mapper/code directly into export_excel with dataSource="upstream_items" (or "auto"), format="xlsx"|"csv"|"csv_zip", and arrayMode="multi_sheet"|"delimiter"|"json"|"explode" (supports multiple export_excel nodes in one flow).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Optional existing workflow ID to update' },
        name: { type: 'string' },
        description: { type: 'string' },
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
      'Pure zero-HTTP preview of a field_mapper node (including Multi-CSV joins by Reference ID) without creating an execution log or calling any external API. Returns assembled JSON payloads (optionally filtered to a single referenceId), key/orphan diagnostics (emptyPrimaryKeys, duplicatePrimaryKeys, orphanChildRows, parentsWithoutChildren), fatalKeyErrors, and validationErrors.',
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
          default: 20,
          description: 'Maximum number of preview payloads returned when referenceId is omitted (1-100)',
        },
      },
      required: ['workflowId'],
    },
  },
  {
    name: 'run_workflow_dev',
    description:
      'Execute a workflow or specific node on DEV or UAT ONLY (PROD is strictly blocked). Supports modes: run_to_node, test_first_row, full, retry_failed, dry_run (zero HTTP calls). Waits for completion by default and returns node outputs and masked item logs.',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string' },
        env: { type: 'string', enum: ['DEV', 'UAT'], default: 'DEV' },
        mode: {
          type: 'string',
          enum: ['run_to_node', 'test_first_row', 'full', 'retry_failed', 'dry_run'],
          default: 'run_to_node',
        },
        targetNodeId: { type: 'string', description: 'Required when mode=run_to_node' },
        parentExecutionId: { type: 'string', description: 'Required when mode=retry_failed' },
        waitForCompletion: { type: 'boolean', default: true },
      },
      required: ['workflowId'],
    },
  },
  {
    name: 'get_execution_detail',
    description:
      'Inspect the full result of a workflow execution including every node output and item-level HTTP request/response logs (API key headers are masked).',
    inputSchema: {
      type: 'object',
      properties: {
        executionId: { type: 'string' },
      },
      required: ['executionId'],
    },
  },
  {
    name: 'list_active_executions',
    description:
      'List currently running and recently finished non-PROD workflow executions with live node progress, row counters, and trigger source.',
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
      'Fix a failed execution item payload on DEV/UAT prior to calling run_workflow_dev with mode=retry_failed.',
    inputSchema: {
      type: 'object',
      properties: {
        executionId: { type: 'string' },
        itemId: { type: 'string' },
        mappedPayload: { type: 'object' },
      },
      required: ['executionId', 'itemId', 'mappedPayload'],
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
];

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
      return await introspectDatabaseSchema(
        dbConfig,
        ctx.dataDir,
        typeof args.table === 'string' && args.table.trim() ? args.table.trim() : undefined
      );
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
      return {
        url: res.url,
        httpStatus: res.httpStatus,
        durationMs: res.durationMs,
        dataPath: res.dataPath,
        candidatePaths: res.candidatePaths,
        targetFields: res.targetFields,
        sampleResponse: res.sampleResponse,
      };
    }

    case 'list_custom_nodes': {
      const status =
        typeof args.status === 'string'
          ? (args.status as 'pending_review' | 'approved' | 'rejected')
          : undefined;
      const items = await listCustomNodes(ctx, status);
      return { items };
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
      const id = String(args.id ?? '');
      const row = await ctx.db.select().from(workflows).where(eq(workflows.id, id)).get();
      if (!row) throw new Error(`Workflow "${id}" not found`);
      return {
        id: row.id,
        name: row.name,
        description: row.description,
        projectId: row.projectId ?? null,
        defaultEnv: row.defaultEnv,
        reviewStatus: row.reviewStatus,
        reviewNote: row.reviewNote,
        createdBy: row.createdBy,
        graph: JSON.parse(row.graphJson),
      };
    }

    case 'create_or_update_workflow_draft': {
      const parsed = z
        .object({
          id: z.string().optional(),
          name: z.string().min(1),
          description: z.string().optional().default(''),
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

      const now = new Date().toISOString();
      if (parsed.id) {
        const existing = await ctx.db
          .select()
          .from(workflows)
          .where(eq(workflows.id, parsed.id))
          .get();
        if (!existing) throw new Error(`Workflow "${parsed.id}" not found`);
        await ctx.db
          .update(workflows)
          .set({
            name: parsed.name,
            description: parsed.description,
            projectId: parsed.projectId !== undefined ? parsed.projectId : existing.projectId,
            graphJson: JSON.stringify(parsed.graph),
            reviewStatus: 'pending_review',
            reviewNote: 'Updated by AI Agent via MCP — awaiting human review',
            updatedAt: now,
          })
          .where(eq(workflows.id, parsed.id))
          .run();
        return {
          id: parsed.id,
          name: parsed.name,
          projectId: parsed.projectId !== undefined ? parsed.projectId : (existing.projectId ?? null),
          reviewStatus: 'pending_review',
          message: 'Workflow updated as AI Draft for human review.',
        };
      }

      const id = `wf_${nanoid(10)}`;
      await ctx.db
        .insert(workflows)
        .values({
          id,
          name: parsed.name,
          description: parsed.description,
          projectId: parsed.projectId ?? null,
          graphJson: JSON.stringify(parsed.graph),
          isLocked: false,
          defaultEnv: 'DEV',
          reviewStatus: 'pending_review',
          reviewNote: 'Created by AI Agent via MCP — awaiting human review',
          createdBy: 'mcp-agent',
          createdAt: now,
          updatedAt: now,
        })
        .run();

      return {
        id,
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

      const limit = Math.min(100, Math.max(1, Number(args.limit ?? 20)));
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

        return {
          workflowId,
          nodeId: mapperNode.id,
          nodeLabel: mapperNode.data.label,
          mode: 'multi_table',
          referenceIdFilter: requestedRefId,
          totalPayloads: mapped.items.length,
          returnedCount: matchedEntries.length,
          items: matchedEntries.map((r) => ({
            rowIndex: r.rowIndex,
            referenceId: r.primaryKey,
            arrayCounts: r.arrayCounts,
            validationErrors: r.validationErrors,
            payload: r.payload,
          })),
          fatalKeyErrors: mapped.fatalKeyErrors,
          validationErrors: mapped.validationErrors,
          diagnostics: mapped.diagnostics,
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
      return {
        workflowId,
        nodeId: mapperNode.id,
        nodeLabel: mapperNode.data.label,
        mode: 'single_table',
        totalPayloads: mapped.items.length,
        returnedCount: sliced.length,
        items: sliced.map((r) => ({
          rowIndex: r.rowIndex,
          validationErrors: r.validationErrors,
          payload: r.payload,
        })),
        fatalKeyErrors: [],
        validationErrors: mapped.validationErrors,
        ...(dynamicSourcesSkipped.length > 0 ? { dynamicSourcesSkipped } : {}),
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

      const mode = (String(args.mode ?? 'run_to_node') as
        | 'run_to_node'
        | 'test_first_row'
        | 'full'
        | 'retry_failed'
        | 'dry_run');
      const workflowId = String(args.workflowId ?? '');
      if (!workflowId) throw new Error('workflowId is required');
      if (mode === 'run_to_node' && !args.targetNodeId) {
        throw new Error('targetNodeId is required when mode is run_to_node');
      }
      if (mode === 'retry_failed' && !args.parentExecutionId) {
        throw new Error('parentExecutionId is required when mode is retry_failed');
      }

      const summary = await startWorkflowExecution(ctx, {
        workflowId,
        env,
        mode,
        targetNodeId: typeof args.targetNodeId === 'string' ? args.targetNodeId : undefined,
        parentExecutionId:
          typeof args.parentExecutionId === 'string' ? args.parentExecutionId : undefined,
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

      const deadline = Date.now() + 60000;
      while (Date.now() < deadline) {
        const detail = await getExecutionDetail(ctx, summary.id);
        if (detail && detail.status !== 'running') {
          return { execution: detail };
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      const latest = await getExecutionDetail(ctx, summary.id);
      return {
        execution: latest ?? summary,
        liveSnapshot: runRegistry.getSnapshot(summary.id) ?? null,
        timedOutWaiting: true,
      };
    }

    case 'get_execution_detail': {
      const executionId = String(args.executionId ?? '');
      const detail = await getExecutionDetail(ctx, executionId);
      if (!detail) throw new Error(`Execution "${executionId}" not found`);
      return { execution: detail };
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
      const executionId = String(args.executionId ?? '');
      const itemId = String(args.itemId ?? '');
      const detail = await getExecutionDetail(ctx, executionId);
      if (!detail) throw new Error(`Execution "${executionId}" not found`);
      if (detail.env === 'PROD') {
        throw new Error('MCP security guardrail: Cannot mutate PROD execution items via MCP.');
      }
      const existing = await ctx.db
        .select()
        .from(executionItemLogs)
        .where(eq(executionItemLogs.id, itemId))
        .get();
      if (!existing || existing.executionId !== executionId) {
        throw new Error(`Item "${itemId}" not found in execution "${executionId}"`);
      }
      await ctx.db
        .update(executionItemLogs)
        .set({ mappedPayloadJson: JSON.stringify(args.mappedPayload ?? {}) })
        .where(eq(executionItemLogs.id, itemId))
        .run();
      return { ok: true, executionId, itemId, mappedPayload: args.mappedPayload };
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
          updatedAt: now,
        })
        .where(eq(workflows.id, workflowId))
        .run();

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
    const settings = await getMcpSettings(ctx);
    if (!settings.enabled) {
      return reply.code(503).send({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32000, message: 'MCP server is currently disabled in API Ops Flow settings.' },
      });
    }

    const authHeader = String(req.headers.authorization ?? '');
    const altToken = String(req.headers['x-mcp-token'] ?? '');
    const providedToken = authHeader.toLowerCase().startsWith('bearer ')
      ? authHeader.slice(7).trim()
      : altToken.trim();

    if (!providedToken || providedToken !== settings.token) {
      return reply.code(401).send({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32001, message: 'Unauthorized: Missing or invalid MCP Bearer Token.' },
      });
    }

    const body = (req.body ?? {}) as JsonRpcRequest;
    const id = body.id ?? null;
    const method = body.method ?? '';

    if (method === 'notifications/initialized') {
      return reply.code(202).send({});
    }

    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: 'api-ops-flow',
            version: '1.0.0',
          },
          instructions:
            'API Ops Flow MCP Server: Discover DEV/UAT API schemas, author reusable JS/Python Custom Nodes and Workflow drafts, and self-test them. All created nodes and workflows require human approval in the UI before PROD use.',
        },
      };
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'tools/list') {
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

      try {
        const output = await executeMcpTool(ctx, toolName, toolArgs);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify(output, null, 2),
              },
            ],
            isError: false,
          },
        };
      } catch (err) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: err instanceof Error ? err.message : String(err),
              },
            ],
            isError: true,
          },
        };
      }
    }

    return reply.code(400).send({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  });
}
