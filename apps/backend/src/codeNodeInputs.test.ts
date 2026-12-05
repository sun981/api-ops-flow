import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './server.js';

describe('Kissflow-style Code node inputs & preview isolation', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-code-inputs-'));
  const downstreamServer = Fastify({ logger: false });
  let downstreamPort = 0;
  let downstreamHits: Array<Record<string, unknown>> = [];
  let backend: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    downstreamServer.post('/api/v1/sink', async (req) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      downstreamHits.push(body);
      return { ok: true, received: body };
    });
    const addr = await downstreamServer.listen({ port: 0, host: '127.0.0.1' });
    downstreamPort = Number(new URL(addr).port);

    backend = await buildApp({
      dataDir: tempDir,
      serveStatic: false,
    });
  });

  afterAll(async () => {
    await backend.app.close();
    await downstreamServer.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('POST /api/code/test passes explicit inputs and preserves leading-zero string IDs without running downstream', async () => {
    downstreamHits = [];
    const res = await backend.app.inject({
      method: 'POST',
      url: '/api/code/test',
      payload: {
        language: 'javascript',
        inputs: {
          id: '00127',
          name: '  Ada  ',
        },
        code: `
          console.log('testing mapping');
          return {
            id: String(inputs.id ?? ''),
            name: String(inputs.name ?? '').trim(),
          };
        `,
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      result: { id: unknown; name: unknown };
      logs: string[];
      durationMs: number;
    };
    expect(body.result).toEqual({ id: '00127', name: 'Ada' });
    expect(typeof body.result.id).toBe('string');
    expect(body.logs).toEqual(['testing mapping']);
    expect(downstreamHits).toHaveLength(0);
  });

  it('POST /api/code/test supports aggregate over inputs.rows and standalone empty inputs {}', async () => {
    const aggRes = await backend.app.inject({
      method: 'POST',
      url: '/api/code/test',
      payload: {
        language: 'javascript',
        inputs: {
          rows: [
            { department: 'Sales', amount: 1200 },
            { department: 'Sales', amount: 800 },
            { department: 'Ops', amount: 500 },
          ],
        },
        code: `
          const totals = new Map();
          for (const row of inputs.rows) {
            totals.set(row.department, (totals.get(row.department) ?? 0) + Number(row.amount));
          }
          return Array.from(totals, ([department, totalAmount]) => ({ department, totalAmount }));
        `,
      },
    });
    expect(aggRes.statusCode).toBe(200);
    expect(aggRes.json().result).toEqual([
      { department: 'Sales', totalAmount: 2000 },
      { department: 'Ops', totalAmount: 500 },
    ]);

    const standaloneRes = await backend.app.inject({
      method: 'POST',
      url: '/api/code/test',
      payload: {
        language: 'javascript',
        inputs: {},
        code: `return { keys: Object.keys(inputs), constant: 'READY' };`,
      },
    });
    expect(standaloneRes.statusCode).toBe(200);
    expect(standaloneRes.json().result).toEqual({ keys: [], constant: 'READY' });
  });

  it('executes Loop -> Code (explicit inputs) -> HTTP workflow over multiple rows preserving string IDs', async () => {
    downstreamHits = [];
    const createWf = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: {
        name: 'Loop Code Inputs E2E',
        defaultEnv: 'DEV',
        graph: {
          nodes: [
            {
              id: 'excel_1',
              type: 'excel_input',
              position: { x: 0, y: 0 },
              data: {
                label: 'Rows',
                config: {
                  columns: ['id', 'name'],
                  rows: [
                    { id: '00127', name: 'Ada' },
                    { id: '00128', name: 'Grace' },
                  ],
                },
              },
            },
            {
              id: 'loop_1',
              type: 'loop',
              position: { x: 250, y: 0 },
              data: {
                label: 'For Each Row',
                config: { delayMs: 0, concurrency: 1, errorPolicy: 'continue' },
              },
            },
            {
              id: 'code_1',
              type: 'code',
              position: { x: 500, y: 0 },
              data: {
                label: 'Format User',
                note: 'Input: id, name -> Output: employeeId, displayName',
                config: {
                  language: 'javascript',
                  inputs: [
                    { name: 'id', value: '{{loop.item.id}}' },
                    { name: 'name', value: '{{loop.item.name}}' },
                  ],
                  code: `return { employeeId: String(inputs.id), displayName: String(inputs.name).toUpperCase() };`,
                },
              },
            },
            {
              id: 'http_1',
              type: 'http_request',
              position: { x: 750, y: 0 },
              data: {
                label: 'Send Downstream',
                config: {
                  method: 'POST',
                  path: `http://127.0.0.1:${downstreamPort}/api/v1/sink`,
                  bodyMode: 'json',
                  rawBody: '{"employeeId": "{{code_1.employeeId}}", "displayName": "{{code_1.displayName}}"}',
                },
              },
            },
          ],
          edges: [
            { id: 'e1', source: 'excel_1', target: 'loop_1' },
            { id: 'e2', source: 'loop_1', sourceHandle: 'item', target: 'code_1' },
            { id: 'e3', source: 'code_1', target: 'http_1' },
          ],
        },
      },
    });
    expect(createWf.statusCode).toBe(201);
    const wfId = createWf.json().item.id as string;

    // Previewing the code node alone MUST NOT hit the downstream HTTP endpoint
    const previewRes = await backend.app.inject({
      method: 'POST',
      url: '/api/code/test',
      payload: {
        language: 'javascript',
        inputs: { id: '00127', name: 'Ada' },
        code: `return { employeeId: String(inputs.id), displayName: String(inputs.name).toUpperCase() };`,
      },
    });
    expect(previewRes.statusCode).toBe(200);
    expect(previewRes.json().result).toEqual({ employeeId: '00127', displayName: 'ADA' });
    expect(downstreamHits).toHaveLength(0);

    // Full DEV run executes both rows and delivers string IDs downstream
    const runRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: wfId, env: 'DEV', mode: 'full' },
    });
    expect(runRes.statusCode).toBe(202);
    const execId = runRes.json().execution.id as string;

    let detail: { status: string; nodeRuns?: Array<{ nodeId: string; output?: { items?: unknown[] } }> } = {
      status: 'running',
    };
    for (let i = 0; i < 40; i++) {
      const detRes = await backend.app.inject({ method: 'GET', url: `/api/executions/${execId}` });
      const body = detRes.json() as { item?: typeof detail; execution?: typeof detail } & typeof detail;
      detail = body.item ?? body.execution ?? body;
      if (detail.status !== 'running' && detail.status !== 'pending') break;
      await new Promise((r) => setTimeout(r, 50));
    }

    expect(detail.status).toBe('completed');
    expect(downstreamHits).toEqual([
      { employeeId: '00127', displayName: 'ADA' },
      { employeeId: '00128', displayName: 'GRACE' },
    ]);
    expect(typeof downstreamHits[0].employeeId).toBe('string');
  });

  it('preserves backward compatibility for legacy top-level per_item code nodes without inputs', async () => {
    const createWf = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: {
        name: 'Legacy Per-Item Compat',
        defaultEnv: 'DEV',
        graph: {
          nodes: [
            {
              id: 'excel_1',
              type: 'excel_input',
              position: { x: 0, y: 0 },
              data: {
                label: 'Rows',
                config: {
                  columns: ['id', 'name'],
                  rows: [
                    { id: '00127', name: 'Ada' },
                    { id: '00128', name: 'Grace' },
                  ],
                },
              },
            },
            {
              id: 'code_legacy',
              type: 'code',
              position: { x: 260, y: 0 },
              data: {
                label: 'Legacy Transform',
                config: {
                  language: 'javascript',
                  mode: 'per_item',
                  code: `return { id: String(item.id), upper: String(item.name).toUpperCase() };`,
                },
              },
            },
          ],
          edges: [{ id: 'e1', source: 'excel_1', target: 'code_legacy' }],
        },
      },
    });
    expect(createWf.statusCode).toBe(201);
    const wfId = createWf.json().item.id as string;

    const runRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: wfId, env: 'DEV', mode: 'full' },
    });
    expect(runRes.statusCode).toBe(202);
    const execId = runRes.json().execution.id as string;

    let detail: { status: string; nodeRuns?: Array<{ nodeId: string; output?: { items?: unknown[] } }> } = {
      status: 'running',
    };
    for (let i = 0; i < 40; i++) {
      const detRes = await backend.app.inject({ method: 'GET', url: `/api/executions/${execId}` });
      const body = detRes.json() as { item?: typeof detail; execution?: typeof detail } & typeof detail;
      detail = body.item ?? body.execution ?? body;
      if (detail.status !== 'running' && detail.status !== 'pending') break;
      await new Promise((r) => setTimeout(r, 50));
    }

    expect(detail.status).toBe('completed');
    const codeRun = detail.nodeRuns?.find((n) => n.nodeId === 'code_legacy');
    expect(codeRun?.output).toEqual([
      { id: '00127', upper: 'ADA' },
      { id: '00128', upper: 'GRACE' },
    ]);
  });

  it('executes top-level Code node with bound inputs.rows and standalone empty inputs without fallback', async () => {
    const createWf = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: {
        name: 'Top-Level Code Inputs & Standalone',
        defaultEnv: 'DEV',
        graph: {
          nodes: [
            {
              id: 'excel_1',
              type: 'excel_input',
              position: { x: 0, y: 0 },
              data: {
                label: 'Sales',
                config: {
                  columns: ['department', 'amount'],
                  rows: [
                    { department: 'Sales', amount: 1200 },
                    { department: 'Sales', amount: 800 },
                  ],
                },
              },
            },
            {
              id: 'code_agg',
              type: 'code',
              position: { x: 260, y: 0 },
              data: {
                label: 'Aggregate Sales',
                config: {
                  language: 'javascript',
                  inputs: [{ name: 'rows', value: '{{excel_1.rows}}' }],
                  code: `
                    const total = inputs.rows.reduce((sum, r) => sum + Number(r.amount), 0);
                    return { count: inputs.rows.length, total };
                  `,
                },
              },
            },
            {
              id: 'code_standalone',
              type: 'code',
              position: { x: 520, y: 0 },
              data: {
                label: 'Standalone Generator',
                config: {
                  language: 'javascript',
                  inputs: [],
                  code: `return { inputKeys: Object.keys(inputs), source: 'self-generated' };`,
                },
              },
            },
          ],
          edges: [
            { id: 'e1', source: 'excel_1', target: 'code_agg' },
            { id: 'e2', source: 'code_agg', target: 'code_standalone' },
          ],
        },
      },
    });
    expect(createWf.statusCode).toBe(201);
    const wfId = createWf.json().item.id as string;

    const runRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: wfId, env: 'DEV', mode: 'full' },
    });
    expect(runRes.statusCode).toBe(202);
    const execId = runRes.json().execution.id as string;

    let detail: {
      status: string;
      nodeRuns?: Array<{ nodeId: string; output?: Record<string, unknown> }>;
    } = { status: 'running' };
    for (let i = 0; i < 40; i++) {
      const detRes = await backend.app.inject({ method: 'GET', url: `/api/executions/${execId}` });
      const body = detRes.json() as { item?: typeof detail };
      detail = body.item ?? detail;
      if (detail.status !== 'running' && detail.status !== 'pending') break;
      await new Promise((r) => setTimeout(r, 50));
    }

    expect(detail.status).toBe('completed');
    const aggRun = detail.nodeRuns?.find((n) => n.nodeId === 'code_agg');
    // Output must be the exact returned object without duplicated result/item/items/rows/logs wrappers
    expect(aggRun?.output).toEqual({ count: 2, total: 2000 });
    const standaloneRun = detail.nodeRuns?.find((n) => n.nodeId === 'code_standalone');
    expect(standaloneRun?.output).toEqual({ inputKeys: [], source: 'self-generated' });
  });

  it('MCP create_or_update_workflow_draft documents inputs contract, creates multi-row Code draft, and preview does not trigger downstream', async () => {
    downstreamHits = [];
    const settingsRes = await backend.app.inject({ method: 'GET', url: '/api/mcp/settings' });
    expect(settingsRes.statusCode).toBe(200);
    const { token } = settingsRes.json() as { token: string };

    // Verify tools/list advertises the Kissflow inputs.<name> contract
    const toolsListRes = await backend.app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { Authorization: `Bearer ${token}` },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
    });
    expect(toolsListRes.statusCode).toBe(200);
    const tools = toolsListRes.json().result.tools as Array<{ name: string; description: string }>;
    const draftTool = tools.find((t) => t.name === 'create_or_update_workflow_draft');
    expect(draftTool?.description).toContain('config.inputs');
    expect(draftTool?.description).toContain('inputs.<name>');

    // Author an AI draft via MCP with explicit Code inputs inside a Loop (2 mock rows) + downstream HTTP
    const createDraftRes = await backend.app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { Authorization: `Bearer ${token}` },
      payload: {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'create_or_update_workflow_draft',
          arguments: {
            name: 'MCP Code Inputs Mapping Draft',
            aiSummary: 'Map employee rows via Kissflow-style Code inputs',
            graph: {
              nodes: [
                {
                  id: 'excel_mcp',
                  type: 'excel_input',
                  position: { x: 0, y: 0 },
                  data: {
                    label: 'Employees',
                    config: {
                      columns: ['id', 'name'],
                      rows: [
                        { id: '00127', name: 'Ada' },
                        { id: '00128', name: 'Grace' },
                      ],
                    },
                  },
                },
                {
                  id: 'loop_mcp',
                  type: 'loop',
                  position: { x: 250, y: 0 },
                  data: {
                    label: 'Loop Employees',
                    config: { delayMs: 0, concurrency: 1, errorPolicy: 'continue' },
                  },
                },
                {
                  id: 'code_mcp',
                  type: 'code',
                  position: { x: 500, y: 0 },
                  data: {
                    label: 'Map Employee',
                    note: 'Reads inputs.id, inputs.name -> returns { id, name }',
                    config: {
                      language: 'javascript',
                      inputs: [
                        { name: 'id', value: '{{loop.item.id}}' },
                        { name: 'name', value: '{{loop.item.name}}' },
                      ],
                      code: `return { id: String(inputs.id ?? ''), name: String(inputs.name ?? '').trim() };`,
                    },
                  },
                },
                {
                  id: 'http_mcp',
                  type: 'http_request',
                  position: { x: 750, y: 0 },
                  data: {
                    label: 'Downstream Sink',
                    config: {
                      method: 'POST',
                      path: `http://127.0.0.1:${downstreamPort}/api/v1/sink`,
                      bodyMode: 'mapped',
                      bodyExpression: '{{input}}',
                    },
                  },
                },
              ],
              edges: [
                { id: 'em1', source: 'excel_mcp', target: 'loop_mcp' },
                { id: 'em2', source: 'loop_mcp', sourceHandle: 'item', target: 'code_mcp' },
                { id: 'em3', source: 'code_mcp', target: 'http_mcp' },
              ],
            },
          },
        },
      },
    });
    expect(createDraftRes.statusCode).toBe(200);
    const created = JSON.parse(createDraftRes.json().result.content[0].text) as {
      id: string;
      reviewStatus: string;
    };
    expect(created.reviewStatus).toBe('pending_review');

    // Previewing code node alone must preserve string ID and NOT run downstream HTTP
    const previewRes = await backend.app.inject({
      method: 'POST',
      url: '/api/code/test',
      payload: {
        language: 'javascript',
        inputs: { id: '00127', name: 'Ada' },
        code: `return { id: String(inputs.id ?? ''), name: String(inputs.name ?? '').trim() };`,
      },
    });
    expect(previewRes.statusCode).toBe(200);
    expect(previewRes.json().result).toEqual({ id: '00127', name: 'Ada' });
    expect(typeof previewRes.json().result.id).toBe('string');
    expect(downstreamHits).toHaveLength(0);

    // Running draft via MCP run_workflow_dev executes both rows cleanly
    const runMcpRes = await backend.app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { Authorization: `Bearer ${token}` },
      payload: {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'run_workflow_dev',
          arguments: {
            workflowId: created.id,
            env: 'DEV',
            mode: 'full',
            waitForCompletion: true,
          },
        },
      },
    });
    expect(runMcpRes.statusCode).toBe(200);
    const runOut = JSON.parse(runMcpRes.json().result.content[0].text) as {
      execution: { status: string };
    };
    expect(runOut.execution.status).toBe('completed');
    expect(downstreamHits).toEqual([
      { id: '00127', name: 'Ada' },
      { id: '00128', name: 'Grace' },
    ]);
    expect(typeof downstreamHits[0].id).toBe('string');
  });

  it('allows declaring const rows/items/item/nodes/params without Identifier already declared SyntaxError', async () => {
    const res = await backend.app.inject({
      method: 'POST',
      url: '/api/code/test',
      payload: {
        language: 'javascript',
        inputs: {
          loopItems: [
            { id: '00127', salary: 45000 },
            { id: '00128', salary: 52000 },
          ],
        },
        code: `
const rows = inputs.loopItems;
const items = rows.map((r) => r.id);
const item = rows[0];
const nodes = { count: rows.length };
const params = { total: rows.reduce((s, r) => s + r.salary, 0) };
return { items, firstId: item.id, count: nodes.count, total: params.total };
        `.trim(),
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().result).toEqual({
      items: ['00127', '00128'],
      firstId: '00127',
      count: 2,
      total: 97000,
    });
  });

  it('returns structured errorDetails with exact 1-based line numbers and separated logs for runtime & syntax errors', async () => {
    // Runtime error on exact line 3, with console.log on line 1
    const rtRes = await backend.app.inject({
      method: 'POST',
      url: '/api/code/test',
      payload: {
        language: 'javascript',
        inputs: { id: '00127' },
        code: [
          `console.log('before crash', inputs.id);`,
          `const ok = 123;`,
          `return missingVariable + ok;`,
        ].join('\n'),
      },
    });
    expect(rtRes.statusCode).toBe(400);
    const rtBody = rtRes.json() as {
      error: string;
      errorDetails: {
        name: string;
        message: string;
        line?: number;
        column?: number;
        stack?: string;
        logs: string[];
      };
    };
    expect(rtBody.error).toContain('ReferenceError: missingVariable is not defined (line 3)');
    expect(rtBody.errorDetails.name).toBe('ReferenceError');
    expect(rtBody.errorDetails.line).toBe(3);
    expect(rtBody.errorDetails.logs).toEqual(['before crash 00127']);
    expect(rtBody.errorDetails.stack).not.toContain('node:internal');
    expect(rtBody.errorDetails.stack).not.toContain('[eval]');

    // Syntax error on exact line 2
    const synRes = await backend.app.inject({
      method: 'POST',
      url: '/api/code/test',
      payload: {
        language: 'javascript',
        inputs: {},
        code: [`const a = 1;`, `const = ;`].join('\n'),
      },
    });
    expect(synRes.statusCode).toBe(400);
    const synBody = synRes.json() as {
      error: string;
      errorDetails: { name: string; line?: number; snippet?: string };
    };
    expect(synBody.errorDetails.name).toBe('SyntaxError');
    expect(synBody.errorDetails.line).toBe(2);
    expect(synBody.errorDetails.snippet).toContain('const = ;');
  });
});
