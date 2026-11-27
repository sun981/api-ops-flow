import type { FastifyInstance } from 'fastify';
import { desc, eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import {
  CodeExecutionModeSchema,
  CodeLanguageSchema,
  CustomNodeParamSchema,
  WorkflowGraphSchema,
  type EnvType,
} from '@api-ops/shared';
import type { DbContext } from '../db/index.js';
import { workflows } from '../db/schema.js';
import { fetchSchemaSampleViaGet, listConnections } from '../services/connectionService.js';
import {
  createCustomNode,
  listCustomNodes,
  testCustomNode,
  updateCustomNode,
} from '../services/customNodeService.js';
import {
  getMcpSettings,
  rotateMcpToken,
  setMcpEnabled,
} from '../services/mcpSettingsService.js';
import { getExecutionDetail, runRegistry, startWorkflowExecution } from '../engine/executor.js';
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
      'List available platform connections with their Base URLs and header key names. Secret header values are NEVER exposed.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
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
      'Create a new reusable Custom Node (JavaScript or Python 3) with dynamic Form parameters (paramsSchema) and sample input. Always created as pending_review for human approval.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        description: { type: 'string' },
        category: { type: 'string', enum: ['Input', 'Transform', 'Control', 'Action', 'Output'] },
        color: { type: 'string' },
        language: { type: 'string', enum: ['javascript', 'python'], default: 'javascript' },
        mode: { type: 'string', enum: ['all_items', 'per_item'], default: 'all_items' },
        timeoutMs: { type: 'number', default: 10000 },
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
            'Handler body with `return ...`. Available variables: (all_items) items, rows, nodes, context, params; (per_item) item, index, originalRow/original_row, nodes, context, params.',
        },
        sampleInput: { type: 'array', items: {} },
      },
      required: ['name', 'code'],
    },
  },
  {
    name: 'update_custom_node_draft',
    description:
      'Update an existing Custom Node code, description, or paramsSchema. Automatically resets reviewStatus to pending_review for human verification.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        description: { type: 'string' },
        language: { type: 'string', enum: ['javascript', 'python'] },
        mode: { type: 'string', enum: ['all_items', 'per_item'] },
        paramsSchema: { type: 'array', items: { type: 'object' } },
        code: { type: 'string' },
        sampleInput: { type: 'array', items: {} },
      },
      required: ['id'],
    },
  },
  {
    name: 'test_custom_node',
    description:
      'Run a Custom Node in the isolated JS/Python sandbox against sample items and params to self-verify output and console logs before human review.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        sampleInput: { type: 'array', items: {} },
        params: { type: 'object' },
        nodes: { type: 'object' },
      },
      required: ['id'],
    },
  },
  {
    name: 'list_workflows',
    description: 'List saved workflows with their IDs, names, defaultEnv, and reviewStatus.',
    inputSchema: { type: 'object', properties: {} },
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
      'Create a new workflow or update an existing workflow graph as an AI Draft (reviewStatus=pending_review, defaultEnv=DEV). Cannot execute on PROD until a human approves it in the UI.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Optional existing workflow ID to update' },
        name: { type: 'string' },
        description: { type: 'string' },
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
    name: 'run_workflow_dev',
    description:
      'Execute a workflow or specific node on DEV or UAT ONLY (PROD is strictly blocked). Supports modes: run_to_node, test_first_row, full, retry_failed. Waits for completion by default and returns node outputs and masked item logs.',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string' },
        env: { type: 'string', enum: ['DEV', 'UAT'], default: 'DEV' },
        mode: {
          type: 'string',
          enum: ['run_to_node', 'test_first_row', 'full', 'retry_failed'],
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
];

async function executeMcpTool(
  ctx: DbContext,
  toolName: string,
  args: Record<string, unknown>
): Promise<unknown> {
  switch (toolName) {
    case 'list_connections': {
      const conns = await listConnections(ctx, true);
      // Strip all header values — expose ONLY header key names!
      return {
        connections: conns.map((c) => ({
          id: c.id,
          name: c.name,
          description: c.description,
          envs: {
            DEV: {
              baseUrl: c.envs.DEV.baseUrl,
              headerKeys: c.envs.DEV.headers.filter((h) => h.enabled).map((h) => h.key),
            },
            UAT: {
              baseUrl: c.envs.UAT.baseUrl,
              headerKeys: c.envs.UAT.headers.filter((h) => h.enabled).map((h) => h.key),
            },
            PROD: {
              baseUrl: c.envs.PROD.baseUrl,
              headerKeys: c.envs.PROD.headers.filter((h) => h.enabled).map((h) => h.key),
            },
          },
        })),
      };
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
          category: z.enum(['Input', 'Transform', 'Control', 'Action', 'Output']).optional().default('Transform'),
          color: z.string().optional().default('fuchsia'),
          language: CodeLanguageSchema.optional().default('javascript'),
          mode: CodeExecutionModeSchema.optional().default('all_items'),
          timeoutMs: z.number().int().min(500).max(60000).optional().default(10000),
          paramsSchema: z.array(CustomNodeParamSchema).optional().default([]),
          code: z.string().min(1),
          sampleInput: z.array(z.unknown()).optional().default([]),
        })
        .parse(args);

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
          language: CodeLanguageSchema.optional(),
          mode: CodeExecutionModeSchema.optional(),
          paramsSchema: z.array(CustomNodeParamSchema).optional(),
          code: z.string().min(1).optional(),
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

    case 'list_workflows': {
      const rows = await ctx.db
        .select()
        .from(workflows)
        .orderBy(desc(workflows.updatedAt))
        .all();
      return {
        items: rows.map((r) => ({
          id: r.id,
          name: r.name,
          description: r.description,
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
          graph: WorkflowGraphSchema,
        })
        .parse(args);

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
        reviewStatus: 'pending_review',
        message: 'Workflow created as AI Draft. Open API Ops Flow UI to visually inspect, test on DEV, and approve.',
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
