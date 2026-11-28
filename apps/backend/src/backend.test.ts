import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { buildApp } from './server.js';
import {
  DEMO_COMP_ADD_CUSTOMER_ID,
  DEMO_COMP_DELETE_CUSTOMER_ID,
  DEMO_CONNECTION_ID,
  DEMO_DB_CONNECTION_ID,
  DEMO_WORKFLOW_ID,
} from './db/seed.js';
import { matchesCronExpression } from './services/schedulerService.js';
import { parseSpreadsheetBuffer } from './services/excelService.js';
import { runRegistry } from './engine/executor.js';

describe('@api-ops/backend E2E integration', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-test-'));
  let mockPort = 0;
  const mockUsers: Array<Record<string, unknown>> = [];
  const mockServer = Fastify({ logger: false });
  let backend: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    mockUsers.push({
      id: 'usr_seed_001',
      email: 'seed@lowcode.local',
      profile: { firstName: 'Seed', lastName: 'Admin', phone: '080-000-0000' },
      roles: ['ROLE_ADMIN'],
      departmentCode: 'DEPT_IT',
      isActive: true,
      createdAt: '2026-01-01T00:00:00Z',
    });

    mockServer.get('/api/v1/users', async (req, reply) => {
      if (req.headers['x-api-key'] !== 'demo-secret-key-2026') {
        return reply.code(401).send({ message: 'Unauthorized' });
      }
      return { status: 'ok', data: { items: mockUsers } };
    });

    mockServer.post('/api/v1/users', async (req, reply) => {
      if (req.headers['x-api-key'] !== 'demo-secret-key-2026') {
        return reply.code(401).send({ message: 'Unauthorized' });
      }
      const body = req.body as Record<string, unknown>;
      const email = String(body.email ?? '');
      if (!email.includes('@')) {
        return reply.code(400).send({ message: `Invalid email: ${email}` });
      }
      if (mockUsers.some((u) => u.email === email)) {
        return reply.code(409).send({ message: `Duplicate email: ${email}` });
      }
      const created = { ...body, id: `usr_${mockUsers.length + 1}` };
      mockUsers.push(created);
      return reply.code(201).send({ status: 'ok', data: created });
    });

    mockServer.post('/api/v1/users/:id/roles', async (req, reply) => {
      if (req.headers['x-api-key'] !== 'demo-secret-key-2026') {
        return reply.code(401).send({ message: 'Unauthorized' });
      }
      const { id } = req.params as { id: string };
      const body = (req.body ?? {}) as Record<string, unknown>;
      return reply.code(200).send({
        status: 'ok',
        data: { userId: id, assignedRole: body.role, ownerEmail: body.ownerEmail, tag: body.tag },
      });
    });

    await mockServer.register(multipart, { limits: { fileSize: 20 * 1024 * 1024 } });

    mockServer.post('/api/v1/attachments', async (req, reply) => {
      if (req.headers['x-api-key'] !== 'demo-secret-key-2026') {
        return reply.code(401).send({ message: 'Unauthorized' });
      }
      const fields: Record<string, string> = {};
      const files: Array<{
        fieldname: string;
        filename: string;
        mimetype: string;
        size: number;
        contentUtf8: string;
      }> = [];
      for await (const part of req.parts()) {
        if (part.type === 'file') {
          const buf = await part.toBuffer();
          files.push({
            fieldname: part.fieldname,
            filename: part.filename,
            mimetype: part.mimetype,
            size: buf.length,
            contentUtf8: buf.toString('utf8'),
          });
        } else {
          fields[part.fieldname] = String(part.value ?? '');
        }
      }
      return reply.code(201).send({ status: 'ok', fields, files });
    });

    mockServer.get('/api/v1/sample-files/invoice.txt', async (_req, reply) => {
      reply.header('Content-Type', 'text/plain; charset=utf-8');
      return reply.send('REMOTE_INVOICE_DATA_2026');
    });

    await mockServer.listen({ port: 0, host: '127.0.0.1' });
    const addr = mockServer.server.address();
    mockPort = typeof addr === 'object' && addr ? addr.port : 0;
    process.env.DEMO_API_BASE_URL = `http://127.0.0.1:${mockPort}`;

    backend = await buildApp({ dataDir: tempDir, serveStatic: false });
  });

  afterAll(async () => {
    await backend.app.close();
    await mockServer.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  async function waitForExecutionDone(execId: string) {
    for (let i = 0; i < 60; i++) {
      const res = await backend.app.inject({ method: 'GET', url: `/api/executions/${execId}` });
      const data = res.json() as { item: { status: string; [k: string]: unknown } };
      if (data.item.status !== 'running') return data.item;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('Execution timed out');
  }

  it('fetches GET sample schema via backend proxy with encrypted header auth', async () => {
    const res = await backend.app.inject({
      method: 'POST',
      url: '/api/schema/fetch-sample',
      payload: {
        connectionId: DEMO_CONNECTION_ID,
        env: 'DEV',
        path: '/api/v1/users?limit=1',
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.dataPath).toBe('data.items[0]');
    expect(body.targetFields.some((f: { path: string }) => f.path === 'profile.firstName')).toBe(true);
    expect(body.maskedHeaders['X-API-Key']).not.toBe('demo-secret-key-2026');
    expect(body.maskedHeaders['X-API-Key']).toContain('****');
  });

  it('blocks unconfirmed PROD execution with 409 safety guard', async () => {
    const res = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: {
        workflowId: DEMO_WORKFLOW_ID,
        env: 'PROD',
        mode: 'full',
        confirmProd: false,
      },
    });
    expect(res.statusCode).toBe(409);
    const body = res.json();
    expect(body.requiresProdConfirmation).toBe(true);
  });

  it('runs run_to_node, full bulk run, masks secrets in audit log, inline-edits failed row, retries failed only, and exports xlsx', async () => {
    // 1. Run-to-node on field mapper (must NOT hit POST /api/v1/users)
    const beforeUsersCount = mockUsers.length;
    const dbgRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: {
        workflowId: DEMO_WORKFLOW_ID,
        env: 'DEV',
        mode: 'run_to_node',
        targetNodeId: 'mapper_1',
      },
    });
    expect(dbgRes.statusCode).toBe(202);
    const dbgDetail = await waitForExecutionDone(dbgRes.json().execution.id);
    expect(dbgDetail.status).toBe('completed');
    expect(mockUsers.length).toBe(beforeUsersCount);

    // 2. Full bulk run (4 rows: 3 valid, 1 invalid email -> 3 success, 1 failed)
    const runRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: {
        workflowId: DEMO_WORKFLOW_ID,
        env: 'DEV',
        mode: 'full',
      },
    });
    expect(runRes.statusCode).toBe(202);
    const execId = runRes.json().execution.id as string;
    const detail = (await waitForExecutionDone(execId)) as {
      status: string;
      totalItems: number;
      successCount: number;
      failedCount: number;
      exportFileName: string | null;
      itemLogs: Array<{
        id: string;
        status: string;
        mappedPayload: Record<string, unknown>;
        maskedHeaders: Record<string, string>;
      }>;
    };

    expect(detail.status).toBe('completed');
    expect(detail.totalItems).toBe(4);
    expect(detail.successCount).toBe(3);
    expect(detail.failedCount).toBe(1);
    expect(detail.exportFileName).toMatch(/\.xlsx$/);

    // Ensure secret header is masked in permanent audit log
    const firstLog = detail.itemLogs[0];
    expect(firstLog.maskedHeaders['X-API-Key']).toContain('****');
    expect(firstLog.maskedHeaders['X-API-Key']).not.toBe('demo-secret-key-2026');

    // 3. Inline edit failed row's email and retry failed only
    const failedItem = detail.itemLogs.find((i) => i.status === 'failed')!;
    expect(failedItem).toBeDefined();

    const patchRes = await backend.app.inject({
      method: 'PATCH',
      url: `/api/executions/${execId}/items/${failedItem.id}`,
      payload: {
        mappedPayload: {
          ...failedItem.mappedPayload,
          email: 'wichai.fixed@company.co.th',
        },
      },
    });
    expect(patchRes.statusCode).toBe(200);

    const retryRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: {
        workflowId: DEMO_WORKFLOW_ID,
        env: 'DEV',
        mode: 'retry_failed',
        parentExecutionId: execId,
      },
    });
    expect(retryRes.statusCode).toBe(202);
    const retryDetail = (await waitForExecutionDone(retryRes.json().execution.id)) as {
      status: string;
      totalItems: number;
      successCount: number;
      failedCount: number;
    };
    expect(retryDetail.status).toBe('completed');
    expect(retryDetail.totalItems).toBe(1);
    expect(retryDetail.successCount).toBe(1);
    expect(retryDetail.failedCount).toBe(0);

    // 4. Download Export Excel report
    const exportRes = await backend.app.inject({
      method: 'GET',
      url: `/api/executions/${execId}/export`,
    });
    expect(exportRes.statusCode).toBe(200);
    expect(exportRes.headers['content-type']).toContain('spreadsheetml');
    expect(exportRes.rawPayload.length).toBeGreaterThan(500);
  });

  it('executes JavaScript Code Node with logs, filtering, timeout, and env isolation', async () => {
    process.env.APP_SECRET_KEY = 'super-top-secret-test-key';

    // 1. Test JS all_items + console.log + env isolation
    const jsRes = await backend.app.inject({
      method: 'POST',
      url: '/api/code/test',
      payload: {
        language: 'javascript',
        mode: 'all_items',
        items: [
          { name: 'นายสมชาย ใจดี', email: 'a@test.com' },
          { name: 'นางสาวสุดา สุขใจ', email: 'invalid' },
        ],
        code: `
          console.log('secret leaked?', typeof process !== 'undefined' && process.env && process.env.APP_SECRET_KEY);
          return items
            .filter((x) => x.email.includes('@'))
            .map((x) => ({
              ...x,
              cleanName: x.name.replace(/^(นาย|นางสาว|นาง)\\s*/, ''),
              hasSecret: Boolean(process.env.APP_SECRET_KEY),
            }));
        `,
      },
    });
    expect(jsRes.statusCode).toBe(200);
    const body = jsRes.json();
    expect(body.result).toEqual([
      { name: 'นายสมชาย ใจดี', email: 'a@test.com', cleanName: 'สมชาย ใจดี', hasSecret: false },
    ]);
    expect(body.logs.some((l: string) => l.includes('secret leaked?'))).toBe(true);

    // 2. Test timeout guard
    const timeoutRes = await backend.app.inject({
      method: 'POST',
      url: '/api/code/test',
      payload: {
        language: 'javascript',
        mode: 'all_items',
        timeoutMs: 500,
        code: 'while (true) {}',
      },
    });
    expect(timeoutRes.statusCode).toBe(400);
    expect(timeoutRes.json().error).toContain('timed out');
  });

  it('supports MCP server authoring custom node + workflow draft, enforces human approval & zero secret leak, and exports/imports workflow JSON bundle', async () => {
    // 1. Unauthorized MCP request is rejected
    const unauth = await backend.app.inject({
      method: 'POST',
      url: '/mcp',
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    });
    expect(unauth.statusCode).toBe(401);

    // Get MCP token
    const settingsRes = await backend.app.inject({ method: 'GET', url: '/api/mcp/settings' });
    const mcpToken = settingsRes.json().token as string;
    expect(mcpToken).toMatch(/^mcp_/);

    const callMcp = async (method: string, params?: Record<string, unknown>) => {
      const res = await backend.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: `Bearer ${mcpToken}` },
        payload: { jsonrpc: '2.0', id: Date.now(), method, params },
      });
      return res;
    };

    // 2. Initialize & list tools
    const initRes = await callMcp('initialize');
    expect(initRes.statusCode).toBe(200);
    expect(initRes.json().result.serverInfo.name).toBe('api-ops-flow');

    const listToolsRes = await callMcp('tools/list');
    expect(listToolsRes.json().result.tools.length).toBeGreaterThanOrEqual(12);

    // 3. list_connections never leaks secret value
    const connsTool = await callMcp('tools/call', { name: 'list_connections', arguments: {} });
    const connsText = connsTool.json().result.content[0].text as string;
    expect(connsText).toContain('X-API-Key');
    expect(connsText).not.toContain('demo-secret-key-2026');

    // 4. fetch_schema_sample blocks PROD, allows DEV
    const prodBlocked = await callMcp('tools/call', {
      name: 'fetch_schema_sample',
      arguments: { connectionId: DEMO_CONNECTION_ID, env: 'PROD', path: '/api/v1/users' },
    });
    expect(prodBlocked.json().result.isError).toBe(true);

    const devFetch = await callMcp('tools/call', {
      name: 'fetch_schema_sample',
      arguments: { connectionId: DEMO_CONNECTION_ID, env: 'DEV', path: '/api/v1/users?limit=1' },
    });
    expect(devFetch.json().result.isError).toBe(false);

    // 5. Agent creates reusable Custom Node draft via MCP
    const createCnRes = await callMcp('tools/call', {
      name: 'create_custom_node_draft',
      arguments: {
        name: 'Thai User Normalizer',
        description: 'Strips Thai title and builds Low-code User payload',
        language: 'javascript',
        mode: 'per_item',
        paramsSchema: [
          { name: 'defaultDept', label: 'Default Dept', type: 'string', defaultValue: 'DEPT_OPS' },
        ],
        code: `
          const clean = String(item.fullName || '').replace(/^(นาย|นางสาว|นาง)\\s*/, '').trim();
          const [firstName = '', ...rest] = clean.split(/\\s+/);
          return {
            email: String(item.email || '').trim().toLowerCase(),
            profile: { firstName, lastName: rest.join(' ') },
            departmentCode: params.defaultDept || 'DEPT_GENERAL',
            roles: ['ROLE_USER'],
            isActive: true,
          };
        `,
        sampleInput: [{ fullName: 'นายธนพล เก่งมาก', email: 'Thanapol@Company.TH' }],
      },
    });
    const cnPayload = JSON.parse(createCnRes.json().result.content[0].text);
    const customNodeId = cnPayload.created.id as string;
    expect(cnPayload.created.reviewStatus).toBe('pending_review');
    expect(cnPayload.created.createdBy).toBe('mcp-agent');

    // 6. Agent self-tests Custom Node via MCP
    const testCnRes = await callMcp('tools/call', {
      name: 'test_custom_node',
      arguments: { id: customNodeId, params: { defaultDept: 'DEPT_ENG' } },
    });
    const testCnOut = JSON.parse(testCnRes.json().result.content[0].text);
    expect(testCnOut.result[0].profile.firstName).toBe('ธนพล');
    expect(testCnOut.result[0].departmentCode).toBe('DEPT_ENG');

    // 7. Agent drafts a complete Workflow using the Custom Node via MCP
    const createWfRes = await callMcp('tools/call', {
      name: 'create_or_update_workflow_draft',
      arguments: {
        name: 'AI Draft — Thai User Sync',
        description: 'Created by MCP agent for human review',
        graph: {
          nodes: [
            {
              id: 'excel_ai',
              type: 'excel_input',
              position: { x: 40, y: 120 },
              data: {
                label: 'Input Users',
                config: {
                  fileName: 'thai_users.xlsx',
                  columns: ['fullName', 'email'],
                  rows: [{ fullName: 'นางสาวพิมพ์ใจ รักดี', email: 'Pimjai@Company.TH' }],
                },
              },
            },
            {
              id: 'custom_1',
              type: 'custom_node',
              position: { x: 340, y: 120 },
              data: {
                label: 'Thai User Normalizer',
                config: {
                  customNodeId,
                  customNodeName: 'Thai User Normalizer',
                  params: { defaultDept: 'DEPT_AI' },
                },
              },
            },
            {
              id: 'loop_ai',
              type: 'loop',
              position: { x: 640, y: 120 },
              data: {
                label: 'Loop Users',
                config: { concurrency: 1, delayMs: 0, stopOnConsecutiveErrors: 3 },
              },
            },
            {
              id: 'http_ai',
              type: 'http_request',
              position: { x: 960, y: 120 },
              data: {
                label: 'Create User',
                config: {
                  connectionId: DEMO_CONNECTION_ID,
                  method: 'POST',
                  path: '/api/v1/users',
                  bodyMode: 'mapped',
                  bodyExpression: '{{loop.item}}',
                },
              },
            },
          ],
          edges: [
            { id: 'e1', source: 'excel_ai', target: 'custom_1' },
            { id: 'e2', source: 'custom_1', target: 'loop_ai' },
            { id: 'e3', source: 'loop_ai', sourceHandle: 'item', target: 'http_ai' },
          ],
        },
      },
    });
    const wfPayload = JSON.parse(createWfRes.json().result.content[0].text);
    const aiWfId = wfPayload.id as string;
    expect(wfPayload.reviewStatus).toBe('pending_review');

    // 8. Unapproved AI Draft MUST be blocked on PROD even with confirmProd: true
    const prodAttempt = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: aiWfId, env: 'PROD', mode: 'full', confirmProd: true },
    });
    expect(prodAttempt.statusCode).toBe(400);
    expect(prodAttempt.json().error).toContain('pending_review');

    // 8b. MCP run_workflow_dev MUST block PROD and allow DEV autonomous execution!
    const mcpProdRun = await callMcp('tools/call', {
      name: 'run_workflow_dev',
      arguments: { workflowId: aiWfId, env: 'PROD', mode: 'full' },
    });
    expect(mcpProdRun.json().result.isError).toBe(true);

    // 9. Running AI Draft safely on DEV via MCP run_workflow_dev works end-to-end!
    const mcpDevRun = await callMcp('tools/call', {
      name: 'run_workflow_dev',
      arguments: { workflowId: aiWfId, env: 'DEV', mode: 'full', waitForCompletion: true },
    });
    expect(mcpDevRun.json().result.isError).toBe(false);
    const devDetail = JSON.parse(mcpDevRun.json().result.content[0].text).execution;
    expect(devDetail.status).toBe('completed');
    expect(devDetail.successCount).toBe(1);
    expect(mockUsers.some((u) => u.email === 'pimjai@company.th')).toBe(true);

    // 10. Human approves Custom Node and Workflow
    const approveCn = await backend.app.inject({
      method: 'POST',
      url: `/api/custom-nodes/${customNodeId}/review`,
      payload: { status: 'approved', reviewNote: 'LGTM' },
    });
    expect(approveCn.statusCode).toBe(200);
    expect(approveCn.json().item.reviewStatus).toBe('approved');

    const approveWf = await backend.app.inject({
      method: 'POST',
      url: `/api/workflows/${aiWfId}/review`,
      payload: { status: 'approved', reviewNote: 'Tested on DEV' },
    });
    expect(approveWf.statusCode).toBe(200);
    expect(approveWf.json().item.reviewStatus).toBe('approved');

    // 11. Export Workflow JSON with stripRows=true (no PII, no secret keys, bundles customNodes)
    const exportRes = await backend.app.inject({
      method: 'GET',
      url: `/api/workflows/${aiWfId}/export?stripRows=true`,
    });
    expect(exportRes.statusCode).toBe(200);
    const exportBundle = exportRes.json();
    expect(exportBundle.schemaVersion).toBe('1.0');
    expect(exportBundle.strippedExcelRows).toBe(true);
    expect(exportBundle.customNodes).toHaveLength(1);
    expect(exportBundle.connectionRefs).toHaveLength(1);
    expect(JSON.stringify(exportBundle)).not.toContain('demo-secret-key-2026');
    const excelExportedNode = exportBundle.workflow.graph.nodes.find((n: { id: string }) => n.id === 'excel_ai');
    expect(excelExportedNode.data.config.rows).toEqual([]);

    // 12. Delete local custom node, then Import Workflow JSON bundle -> restores workflow + bundled custom node!
    await backend.app.inject({ method: 'DELETE', url: `/api/custom-nodes/${customNodeId}` });
    const importRes = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows/import',
      payload: { bundle: exportBundle, nameOverride: 'Imported Thai User Sync' },
    });
    expect(importRes.statusCode).toBe(201);
    const importData = importRes.json();
    expect(importData.item.name).toBe('Imported Thai User Sync');
    expect(importData.importedCustomNodesCount).toBe(1);
    expect(importData.remappedConnectionsCount).toBe(1);
  });

  it('chains nodes A -> B -> C both top-level and inside Loops with {{input}}, $("Label"), per-node outputs, and safe run_to_node inside loops', async () => {
    // 1. Top-level chain A (Manual Form) -> B (POST User) -> C (POST Role referencing A, B, $("..."), and {{input}})
    const createTopWf = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: {
        name: 'Chain A -> B -> C (Top-level)',
        defaultEnv: 'DEV',
        graph: {
          nodes: [
            {
              id: 'form_a',
              type: 'manual_form',
              position: { x: 40, y: 100 },
              data: {
                label: 'Node A Form',
                config: {
                  mode: 'form',
                  fields: [
                    { name: 'email', label: 'Email', type: 'string', value: 'chain.top@company.th' },
                    { name: 'targetRole', label: 'Role', type: 'string', value: 'ROLE_LEAD' },
                  ],
                },
              },
            },
            {
              id: 'http_b',
              type: 'http_request',
              position: { x: 340, y: 100 },
              data: {
                label: 'Node B Create User',
                config: {
                  connectionId: DEMO_CONNECTION_ID,
                  method: 'POST',
                  path: '/api/v1/users',
                  bodyMode: 'mapped',
                  bodyExpression: '{{input}}',
                },
              },
            },
            {
              id: 'http_c',
              type: 'http_request',
              position: { x: 640, y: 100 },
              data: {
                label: 'Node C Assign Role',
                config: {
                  connectionId: DEMO_CONNECTION_ID,
                  method: 'POST',
                  path: '/api/v1/users/{{#2.body.data.id}}/roles',
                  bodyMode: 'json',
                  rawBody: JSON.stringify({
                    role: '{{#1.targetRole}}',
                    ownerEmail: '{{$("Node A Form").email}}',
                    tag: '{{input.body.data.id}}',
                  }),
                },
              },
            },
          ],
          edges: [
            { id: 'e_ab', source: 'form_a', target: 'http_b' },
            { id: 'e_bc', source: 'http_b', target: 'http_c' },
          ],
        },
      },
    });
    expect(createTopWf.statusCode).toBe(201);
    const topWfId = createTopWf.json().item.id as string;

    const topRunRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: topWfId, env: 'DEV', mode: 'full' },
    });
    expect(topRunRes.statusCode).toBe(202);
    const topDetail = (await waitForExecutionDone(topRunRes.json().execution.id)) as {
      status: string;
      nodeRuns: Array<{ nodeId: string; output: Record<string, unknown> }>;
    };
    expect(topDetail.status).toBe('completed');
    const nodeBOut = topDetail.nodeRuns.find((r) => r.nodeId === 'http_b')!.output as {
      body: { data: { id: string } };
    };
    const nodeCOut = topDetail.nodeRuns.find((r) => r.nodeId === 'http_c')!.output as {
      status: number;
      body: { data: { userId: string; assignedRole: string; ownerEmail: string; tag: string } };
    };
    expect(nodeCOut.status).toBe(200);
    expect(nodeCOut.body.data.userId).toBe(nodeBOut.body.data.id);
    expect(nodeCOut.body.data.assignedRole).toBe('ROLE_LEAD');
    expect(nodeCOut.body.data.ownerEmail).toBe('chain.top@company.th');
    expect(nodeCOut.body.data.tag).toBe(nodeBOut.body.data.id);

    // 2. Inside-Loop chain: Excel (2 rows) -> Loop -> HTTP A -> Code B -> HTTP C
    const createLoopWf = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: {
        name: 'Loop Chain A -> B -> C',
        defaultEnv: 'DEV',
        graph: {
          nodes: [
            {
              id: 'excel_chain',
              type: 'excel_input',
              position: { x: 40, y: 100 },
              data: {
                label: 'Batch Users',
                config: {
                  columns: ['email', 'role'],
                  rows: [
                    { email: 'loop.one@company.th', role: 'ROLE_ADMIN' },
                    { email: 'loop.two@company.th', role: 'ROLE_USER' },
                  ],
                },
              },
            },
            {
              id: 'loop_chain',
              type: 'loop',
              position: { x: 300, y: 100 },
              data: {
                label: 'User Loop',
                config: { concurrency: 1, delayMs: 0, stopOnConsecutiveErrors: 5 },
              },
            },
            {
              id: 'http_step_a',
              type: 'http_request',
              position: { x: 560, y: 100 },
              data: {
                label: 'Step A Create User',
                config: {
                  connectionId: DEMO_CONNECTION_ID,
                  method: 'POST',
                  path: '/api/v1/users',
                  bodyMode: 'mapped',
                  bodyExpression: '{{input}}',
                },
              },
            },
            {
              id: 'code_step_b',
              type: 'code',
              position: { x: 820, y: 100 },
              data: {
                label: 'Step B Build Tag',
                config: {
                  language: 'javascript',
                  mode: 'per_item',
                  code: `
                    // item comes from immediate previous node (Step A HTTP output),
                    // while context.loop.item remains the untouched Loop item!
                    return {
                      userIdFromPrev: item.body.data.id,
                      loopEmailUntouched: context.loop.item.email,
                      computedTag: 'TAG_' + context.loop.item.role,
                    };
                  `,
                },
              },
            },
            {
              id: 'http_step_c',
              type: 'http_request',
              position: { x: 1080, y: 100 },
              data: {
                label: 'Step C Assign Role',
                config: {
                  connectionId: DEMO_CONNECTION_ID,
                  method: 'POST',
                  path: '/api/v1/users/{{http_step_a.body.data.id}}/roles',
                  bodyMode: 'json',
                  rawBody: JSON.stringify({
                    role: '{{loop.item.role}}',
                    ownerEmail: '{{input.loopEmailUntouched}}',
                    tag: '{{code_step_b.computedTag}}',
                  }),
                },
              },
            },
          ],
          edges: [
            { id: 'lc1', source: 'excel_chain', target: 'loop_chain' },
            { id: 'lc2', source: 'loop_chain', sourceHandle: 'item', target: 'http_step_a' },
            { id: 'lc3', source: 'http_step_a', target: 'code_step_b' },
            { id: 'lc4', source: 'code_step_b', target: 'http_step_c' },
          ],
        },
      },
    });
    expect(createLoopWf.statusCode).toBe(201);
    const loopWfId = createLoopWf.json().item.id as string;

    // 2a. run_to_node targeting Step A inside the Loop must run ONLY Row 1 and NOT execute Step B or Step C!
    const dbgLoopRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: {
        workflowId: loopWfId,
        env: 'DEV',
        mode: 'run_to_node',
        targetNodeId: 'http_step_a',
      },
    });
    expect(dbgLoopRes.statusCode).toBe(202);
    const dbgLoopDetail = (await waitForExecutionDone(dbgLoopRes.json().execution.id)) as {
      status: string;
      totalItems: number;
      nodeRuns: Array<{ nodeId: string; output: Record<string, unknown> }>;
    };
    expect(dbgLoopDetail.status).toBe('completed');
    expect(dbgLoopDetail.totalItems).toBe(1);
    expect(dbgLoopDetail.nodeRuns.some((r) => r.nodeId === 'http_step_a')).toBe(true);
    expect(dbgLoopDetail.nodeRuns.some((r) => r.nodeId === 'code_step_b')).toBe(false);
    expect(dbgLoopDetail.nodeRuns.some((r) => r.nodeId === 'http_step_c')).toBe(false);
    const stepADbgOut = dbgLoopDetail.nodeRuns.find((r) => r.nodeId === 'http_step_a')!.output as {
      status: number;
      body: { data: { email: string; id: string } };
    };
    expect(stepADbgOut.status).toBe(201);
    expect(stepADbgOut.body.data.email).toBe('loop.one@company.th');

    // 2b. Full run on row 2 (using fresh email so no 409) verifies distinct per-node outputs for Step A, B, and C!
    const fullLoopRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: {
        workflowId: loopWfId,
        env: 'DEV',
        mode: 'full',
        graphOverride: {
          ...createLoopWf.json().item.graph,
          nodes: createLoopWf.json().item.graph.nodes.map((n: { id: string; data: { config: Record<string, unknown> } }) =>
            n.id === 'excel_chain'
              ? {
                  ...n,
                  data: {
                    ...n.data,
                    config: {
                      columns: ['email', 'role'],
                      rows: [{ email: 'loop.full@company.th', role: 'ROLE_OPS' }],
                    },
                  },
                }
              : n
          ),
        },
      },
    });
    expect(fullLoopRes.statusCode).toBe(202);
    const fullLoopDetail = (await waitForExecutionDone(fullLoopRes.json().execution.id)) as {
      status: string;
      successCount: number;
      nodeRuns: Array<{ nodeId: string; output: Record<string, unknown> }>;
    };
    expect(fullLoopDetail.status).toBe('completed');
    expect(fullLoopDetail.successCount).toBe(1);

    const stepAOut = fullLoopDetail.nodeRuns.find((r) => r.nodeId === 'http_step_a')!.output as {
      status: number;
      body: { data: { id: string; email: string } };
    };
    const stepBOut = fullLoopDetail.nodeRuns.find((r) => r.nodeId === 'code_step_b')!.output as {
      userIdFromPrev: string;
      loopEmailUntouched: string;
      computedTag: string;
    };
    const stepCOut = fullLoopDetail.nodeRuns.find((r) => r.nodeId === 'http_step_c')!.output as {
      status: number;
      body: { data: { userId: string; assignedRole: string; ownerEmail: string; tag: string } };
    };

    // Every body node kept its OWN distinct real output!
    expect(stepAOut.status).toBe(201);
    expect(stepAOut.body.data.email).toBe('loop.full@company.th');
    expect(stepBOut.userIdFromPrev).toBe(stepAOut.body.data.id);
    expect(stepBOut.loopEmailUntouched).toBe('loop.full@company.th');
    expect(stepBOut.computedTag).toBe('TAG_ROLE_OPS');
    expect(stepCOut.status).toBe(200);
    expect(stepCOut.body.data.userId).toBe(stepAOut.body.data.id);
    expect(stepCOut.body.data.assignedRole).toBe('ROLE_OPS');
    expect(stepCOut.body.data.ownerEmail).toBe('loop.full@company.th');
    expect(stepCOut.body.data.tag).toBe('TAG_ROLE_OPS');

    // Verify Multi-Step Audit Timeline captured BOTH HTTP calls (Step A & Step C) in itemLogs[0].steps!
    const fullWithItems = fullLoopDetail as unknown as {
      itemLogs: Array<{ steps?: Array<{ nodeId: string; httpMethod: string; httpStatus: number }> }>;
    };
    expect(fullWithItems.itemLogs[0].steps).toHaveLength(2);
    expect(fullWithItems.itemLogs[0].steps![0].nodeId).toBe('http_step_a');
    expect(fullWithItems.itemLogs[0].steps![0].httpStatus).toBe(201);
    expect(fullWithItems.itemLogs[0].steps![1].nodeId).toBe('http_step_c');
    expect(fullWithItems.itemLogs[0].steps![1].httpStatus).toBe(200);
  });

  it('supports Switch, Set Fields with Pipe Filters, Wait, Sticky Note, Mute, Pin Data, Dry-Run, Resume Incomplete, Versions/Diff/Rollback, Webhook Trigger & Cron', async () => {
    // 1. Create workflow using Sticky Note + Set Fields + Wait + Switch + Muted HTTP + Pinned HTTP
    const createRes = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: {
        name: 'Power Nodes & Automation Pipeline',
        defaultEnv: 'DEV',
        graph: {
          nodes: [
            {
              id: 'note_doc',
              type: 'sticky_note',
              position: { x: 0, y: 0 },
              data: { label: 'Doc', config: { title: 'Note', text: 'Should never run', color: 'amber' } },
            },
            {
              id: 'form_in',
              type: 'manual_form',
              position: { x: 40, y: 120 },
              data: {
                label: 'Input Form',
                config: {
                  mode: 'form',
                  fields: [
                    { name: 'rawEmail', label: 'Email', type: 'string', value: '  Power.User@CORP.TH  ' },
                    { name: 'tier', label: 'Tier', type: 'string', value: 'VIP' },
                  ],
                },
              },
            },
            {
              id: 'set_norm',
              type: 'set_fields',
              position: { x: 260, y: 120 },
              data: {
                label: 'Normalize Fields',
                config: {
                  keepExisting: true,
                  fields: [
                    { key: 'email', value: '{{input.rawEmail | trim | lower}}', valueType: 'string' },
                    { key: 'tierUpper', value: '{{input.tier | upper}}', valueType: 'string' },
                    { key: 'dept', value: '{{input.missingDept | default("DEPT_VIP")}}', valueType: 'string' },
                  ],
                },
              },
            },
            {
              id: 'wait_short',
              type: 'wait',
              position: { x: 480, y: 120 },
              data: { label: 'Short Pause', config: { delayMs: 10, note: 'Rate limit' } },
            },
            {
              id: 'sw_tier',
              type: 'switch',
              position: { x: 700, y: 120 },
              data: {
                label: 'Route by Tier',
                config: {
                  valueExpression: '{{input.tierUpper}}',
                  cases: [
                    { id: 'case_vip', label: 'VIP', operator: 'eq', value: 'VIP' },
                    { id: 'case_std', label: 'Standard', operator: 'eq', value: 'STD' },
                  ],
                },
              },
            },
            {
              id: 'http_muted',
              type: 'http_request',
              position: { x: 920, y: 60 },
              data: {
                label: 'Muted Step',
                disabled: true,
                config: {
                  connectionId: DEMO_CONNECTION_ID,
                  method: 'POST',
                  path: '/api/v1/users',
                  bodyMode: 'mapped',
                  bodyExpression: '{{input}}',
                },
              },
            },
            {
              id: 'http_pinned',
              type: 'http_request',
              position: { x: 1140, y: 60 },
              data: {
                label: 'Pinned Step',
                pinnedOutput: { ok: true, status: 201, body: { data: { id: 'usr_pinned_999' } } },
                config: {
                  connectionId: DEMO_CONNECTION_ID,
                  method: 'POST',
                  path: '/api/v1/users',
                  bodyMode: 'mapped',
                  bodyExpression: '{{input}}',
                },
              },
            },
            {
              id: 'http_std_branch',
              type: 'http_request',
              position: { x: 920, y: 240 },
              data: {
                label: 'Standard Branch (Pruned)',
                config: {
                  connectionId: DEMO_CONNECTION_ID,
                  method: 'POST',
                  path: '/api/v1/users',
                  bodyMode: 'mapped',
                  bodyExpression: '{{input}}',
                },
              },
            },
          ],
          edges: [
            { id: 'e1', source: 'form_in', target: 'set_norm' },
            { id: 'e2', source: 'set_norm', target: 'wait_short' },
            { id: 'e3', source: 'wait_short', target: 'sw_tier' },
            { id: 'e4', source: 'sw_tier', sourceHandle: 'case_vip', target: 'http_muted' },
            { id: 'e5', source: 'http_muted', target: 'http_pinned' },
            { id: 'e6', source: 'sw_tier', sourceHandle: 'case_std', target: 'http_std_branch' },
          ],
        },
      },
    });
    expect(createRes.statusCode).toBe(201);
    const wfId = createRes.json().item.id as string;

    const usersBefore = mockUsers.length;
    const runRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: wfId, env: 'DEV', mode: 'full' },
    });
    expect(runRes.statusCode).toBe(202);
    const detail = (await waitForExecutionDone(runRes.json().execution.id)) as {
      status: string;
      nodeRuns: Array<{ nodeId: string; status: string; output: Record<string, unknown> }>;
    };
    expect(detail.status).toBe('completed');
    // Zero HTTP requests actually hit mockServer because http_muted is muted, http_pinned is pinned, and http_std_branch was pruned by Switch!
    expect(mockUsers.length).toBe(usersBefore);
    expect(detail.nodeRuns.some((r) => r.nodeId === 'note_doc')).toBe(false);
    expect(detail.nodeRuns.some((r) => r.nodeId === 'http_std_branch')).toBe(false);
    expect(detail.nodeRuns.find((r) => r.nodeId === 'set_norm')!.output.email).toBe('power.user@corp.th');
    expect(detail.nodeRuns.find((r) => r.nodeId === 'set_norm')!.output.dept).toBe('DEPT_VIP');
    expect(detail.nodeRuns.find((r) => r.nodeId === 'http_muted')!.status).toBe('skipped');
    expect(
      (detail.nodeRuns.find((r) => r.nodeId === 'http_pinned')!.output as { body: { data: { id: string } } }).body.data.id
    ).toBe('usr_pinned_999');

    // 2. Dry-Run Preview on PROD succeeds WITHOUT confirmProd and sends ZERO HTTP requests!
    const dryRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: DEMO_WORKFLOW_ID, env: 'PROD', mode: 'dry_run', confirmProd: false },
    });
    expect(dryRes.statusCode).toBe(202);
    const dryDetail = (await waitForExecutionDone(dryRes.json().execution.id)) as {
      status: string;
      totalItems: number;
      itemLogs: Array<{ httpStatus: number; requestUrl: string; maskedHeaders: Record<string, string> }>;
    };
    expect(dryDetail.status).toBe('completed');
    expect(dryDetail.totalItems).toBe(4);
    expect(dryDetail.itemLogs[0].httpStatus).toBe(0);
    expect(dryDetail.itemLogs[0].maskedHeaders['X-API-Key']).toContain('****');

    // 3. Checkpoint Resume (mode: 'resume_incomplete') skips previously succeeded itemIndex rows!
    const resumeWfRes = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: {
        name: 'Resume Checkpoint Test',
        defaultEnv: 'DEV',
        graph: {
          nodes: [
            {
              id: 'ex_r',
              type: 'excel_input',
              position: { x: 40, y: 100 },
              data: {
                label: 'Rows',
                config: {
                  columns: ['email'],
                  rows: [
                    { email: 'resume.ok1@corp.th' },
                    { email: 'not-an-email' },
                  ],
                },
              },
            },
            {
              id: 'lp_r',
              type: 'loop',
              position: { x: 260, y: 100 },
              data: { label: 'Loop', config: { concurrency: 1, delayMs: 0, stopOnConsecutiveErrors: 5 } },
            },
            {
              id: 'ht_r',
              type: 'http_request',
              position: { x: 480, y: 100 },
              data: {
                label: 'POST',
                config: {
                  connectionId: DEMO_CONNECTION_ID,
                  method: 'POST',
                  path: '/api/v1/users',
                  bodyMode: 'mapped',
                  bodyExpression: '{{input}}',
                },
              },
            },
          ],
          edges: [
            { id: 're1', source: 'ex_r', target: 'lp_r' },
            { id: 're2', source: 'lp_r', sourceHandle: 'item', target: 'ht_r' },
          ],
        },
      },
    });
    const resumeWfId = resumeWfRes.json().item.id as string;
    const firstPass = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: resumeWfId, env: 'DEV', mode: 'full' },
    });
    const firstExecId = firstPass.json().execution.id as string;
    const firstDetail = await waitForExecutionDone(firstExecId);
    expect(firstDetail.successCount).toBe(1);
    expect(firstDetail.failedCount).toBe(1);

    // Now fix row 2 in graph and run mode: 'resume_incomplete' -> must SKIP row 1 and ONLY execute row 2!
    const fixedGraph = structuredClone(resumeWfRes.json().item.graph);
    fixedGraph.nodes[0].data.config.rows[1].email = 'resume.ok2@corp.th';
    const resumePass = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: {
        workflowId: resumeWfId,
        env: 'DEV',
        mode: 'resume_incomplete',
        parentExecutionId: firstExecId,
        graphOverride: fixedGraph,
      },
    });
    expect(resumePass.statusCode).toBe(202);
    const resumeDetail = await waitForExecutionDone(resumePass.json().execution.id);
    expect(resumeDetail.status).toBe('completed');
    expect(resumeDetail.skippedCount).toBe(1);
    expect(resumeDetail.totalItems).toBe(1);
    expect(resumeDetail.successCount).toBe(1);

    // 4. Workflow Versioning, Diff & Rollback
    const updateRes = await backend.app.inject({
      method: 'PUT',
      url: `/api/workflows/${wfId}`,
      payload: {
        name: 'Power Nodes v2',
        changeSummary: 'Renamed workflow for v2',
      },
    });
    expect(updateRes.statusCode).toBe(200);

    const versRes = await backend.app.inject({ method: 'GET', url: `/api/workflows/${wfId}/versions` });
    const vers = versRes.json().items as Array<{ id: string; versionNumber: number; name: string }>;
    expect(vers.length).toBeGreaterThanOrEqual(2);
    const v1 = vers.find((v) => v.versionNumber === 1)!;
    const v2 = vers.find((v) => v.versionNumber === 2)!;

    const diffRes = await backend.app.inject({
      method: 'GET',
      url: `/api/workflows/${wfId}/versions/diff?from=${v1.id}&to=${v2.id}`,
    });
    expect(diffRes.statusCode).toBe(200);
    expect(diffRes.json().diff.fromVersion).toBe(1);
    expect(diffRes.json().diff.toVersion).toBe(2);

    const rbRes = await backend.app.inject({
      method: 'POST',
      url: `/api/workflows/${wfId}/versions/${v1.id}/rollback`,
    });
    expect(rbRes.statusCode).toBe(200);
    expect(rbRes.json().item.name).toBe('Power Nodes & Automation Pipeline');
    expect(rbRes.json().version.versionNumber).toBe(3);

    // 5. Cron Matcher + Incoming Webhook Trigger
    expect(matchesCronExpression('*/15 * * * *', new Date(2026, 5, 1, 10, 30))).toBe(true);
    expect(matchesCronExpression('*/15 * * * *', new Date(2026, 5, 1, 10, 31))).toBe(false);
    expect(matchesCronExpression('0 8 * * 1-5', new Date(2026, 5, 1, 8, 0))).toBe(true); // Mon

    const autoGet = await backend.app.inject({
      method: 'GET',
      url: `/api/workflows/${wfId}/automation`,
    });
    const whToken = autoGet.json().settings.webhookToken as string;
    expect(whToken).toMatch(/^whk_/);

    await backend.app.inject({
      method: 'PUT',
      url: `/api/workflows/${wfId}/automation`,
      payload: { webhookEnabled: true, scheduleEnabled: true, scheduleCron: '0 8 * * *' },
    });

    const badHook = await backend.app.inject({
      method: 'POST',
      url: `/api/hooks/${wfId}`,
      headers: { 'x-webhook-token': 'wrong-token' },
      payload: { rawEmail: 'hook@corp.th' },
    });
    expect(badHook.statusCode).toBe(401);

    const goodHook = await backend.app.inject({
      method: 'POST',
      url: `/api/hooks/${wfId}`,
      headers: { 'x-webhook-token': whToken },
      payload: { rawEmail: '  HOOK.CALL@CORP.TH  ' },
    });
    expect(goodHook.statusCode).toBe(202);
    const hookDetail = (await waitForExecutionDone(goodHook.json().execution.id)) as {
      triggerType: string;
      nodeRuns: Array<{ nodeId: string; output: Record<string, unknown> }>;
    };
    expect(hookDetail.triggerType).toBe('webhook');
    expect(hookDetail.nodeRuns.find((r) => r.nodeId === 'set_norm')!.output.email).toBe(
      'hook.call@corp.th'
    );
  });

  it('enforces opt-in Multi-User Auth & RBAC (401 unauth, operator 403 on mutations, admin full access)', async () => {
    // 1. Create an operator user while auth is still disabled
    const createOp = await backend.app.inject({
      method: 'POST',
      url: '/api/users',
      payload: {
        username: 'ops_user',
        displayName: 'Ops Runner',
        password: 'opspassword',
        role: 'operator',
      },
    });
    expect(createOp.statusCode).toBe(201);

    // 2. Enable Authentication & RBAC
    const enableRes = await backend.app.inject({
      method: 'PUT',
      url: '/api/auth/settings',
      payload: { authEnabled: true },
    });
    expect(enableRes.statusCode).toBe(200);

    try {
      // Unauthenticated API access -> 401
      const unauthWf = await backend.app.inject({ method: 'GET', url: '/api/workflows' });
      expect(unauthWf.statusCode).toBe(401);

      // Operator login -> can READ workflows (200), CANNOT create workflows (403)
      const opLogin = await backend.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'ops_user', password: 'opspassword' },
      });
      expect(opLogin.statusCode).toBe(200);
      const opToken = opLogin.json().token as string;

      const opRead = await backend.app.inject({
        method: 'GET',
        url: '/api/workflows',
        headers: { authorization: `Bearer ${opToken}` },
      });
      expect(opRead.statusCode).toBe(200);

      const opMutate = await backend.app.inject({
        method: 'POST',
        url: '/api/workflows',
        headers: { authorization: `Bearer ${opToken}` },
        payload: { name: 'Forbidden', graph: { nodes: [], edges: [] } },
      });
      expect(opMutate.statusCode).toBe(403);

      // Admin login -> full access (can manage users & create workflows)
      const adminLogin = await backend.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'admin', password: 'admin1234' },
      });
      expect(adminLogin.statusCode).toBe(200);
      const adminToken = adminLogin.json().token as string;

      const adminUsers = await backend.app.inject({
        method: 'GET',
        url: '/api/users',
        headers: { authorization: `Bearer ${adminToken}` },
      });
      expect(adminUsers.statusCode).toBe(200);
      expect(adminUsers.json().items.length).toBeGreaterThanOrEqual(2);

      // Disable auth back cleanly
      const disableRes = await backend.app.inject({
        method: 'PUT',
        url: '/api/auth/settings',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { authEnabled: false },
      });
      expect(disableRes.statusCode).toBe(200);
    } finally {
      // Ensure auth is disabled even if an assertion failed
      const adminLogin = await backend.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'admin', password: 'admin1234' },
      });
      const tok = adminLogin.json().token as string;
      await backend.app.inject({
        method: 'PUT',
        url: '/api/auth/settings',
        headers: { authorization: `Bearer ${tok}` },
        payload: { authEnabled: false },
      });
    }
  });

  it('parses CSV (UTF-8 BOM, multi-line quotes, mid-field quotes, Windows-874 Thai, UTF-16LE), TSV, and sparse XLSX cleanly', async () => {
    // 1. UTF-8 BOM CSV with multi-line quoted text & unquoted mid-field "
    const utf8Csv = Buffer.from(
      '\uFEFFcode,title,address,price\r\n' +
        'P01,TV 55" OLED,"99 ถ.พระราม 9\r\nห้วยขวาง, กทม.",29900\r\n' +
        'P02,"สายชาร์จ ""USB-C"" 2m","ชั้น 5, อาคาร A",490\r\n',
      'utf8'
    );
    const parsedCsv = await parseSpreadsheetBuffer(utf8Csv, 'kissflow-import.csv');
    expect(parsedCsv.columns).toEqual(['code', 'title', 'address', 'price']);
    expect(parsedCsv.rows).toEqual([
      { code: 'P01', title: 'TV 55" OLED', address: '99 ถ.พระราม 9\nห้วยขวาง, กทม.', price: '29900' },
      { code: 'P02', title: 'สายชาร์จ "USB-C" 2m', address: 'ชั้น 5, อาคาร A', price: '490' },
    ]);

    // 2. Legacy Thai Excel ANSI CSV (Windows-874 / TIS-620): "ชื่อ,เมือง\r\nกข,ขอนแก่น"
    // Windows-874 bytes: ช=0xAA, ื=0xD7, ่=0xE8, อ=0xCD ; ก=0xA1, ข=0xA2
    const win874Buf = Buffer.from([
      0xaa, 0xd7, 0xe8, 0xcd, 0x2c, 0x63, 0x6f, 0x64, 0x65, 0x0d, 0x0a,
      0xa1, 0xa2, 0x2c, 0x30, 0x31, 0x0d, 0x0a,
    ]);
    const parsed874 = await parseSpreadsheetBuffer(win874Buf, 'thai-excel.csv');
    expect(parsed874.columns).toEqual(['ชื่อ', 'code']);
    expect(parsed874.rows).toEqual([{ ชื่อ: 'กข', code: '01' }]);

    // 3. UTF-16LE BOM CSV
    const utf16Text = 'id,note\r\n1,"สวัสดี\r\nชาวโลก"\r\n';
    const utf16Buf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(utf16Text, 'utf16le')]);
    const parsedUtf16 = await parseSpreadsheetBuffer(utf16Buf, 'unicode.csv');
    expect(parsedUtf16.rows).toEqual([{ id: '1', note: 'สวัสดี\nชาวโลก' }]);

    // 4. TSV with quoted multi-line cell
    const tsvBuf = Buffer.from('id\tdesc\n1\t"Line A\nLine B"\n', 'utf8');
    const parsedTsv = await parseSpreadsheetBuffer(tsvBuf, 'export.tsv');
    expect(parsedTsv.sheetName).toBe('TSV');
    expect(parsedTsv.rows).toEqual([{ id: '1', desc: 'Line A\nLine B' }]);

    // 5. XLSX with blank header columns in the middle + duplicate header names (no column shift!)
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Sheet1');
    ws.getRow(1).getCell(1).value = 'id';
    ws.getRow(1).getCell(4).value = 'email';
    ws.getRow(1).getCell(5).value = 'email';
    ws.getRow(2).getCell(1).value = 'U1';
    ws.getRow(2).getCell(4).value = 'primary@corp.th';
    ws.getRow(2).getCell(5).value = 'backup@corp.th';
    const xlsxBuf = Buffer.from(await wb.xlsx.writeBuffer());
    const parsedXlsx = await parseSpreadsheetBuffer(xlsxBuf, 'sparse.xlsx');
    expect(parsedXlsx.columns).toEqual(['id', 'email', 'email_2']);
    expect(parsedXlsx.rows).toEqual([
      { id: 'U1', email: 'primary@corp.th', email_2: 'backup@corp.th' },
    ]);
  });

  it('tracks live Current Tasks across MCP & manual runs via /api/executions/active, global SSE events, and MCP list_active_executions (excluding PROD)', async () => {
    // 1. Create an approved workflow with a short Wait node so we can inspect active state mid-flight
    const createRes = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: {
        name: 'Active Task Monitor Workflow',
        defaultEnv: 'DEV',
        graph: {
          nodes: [
            {
              id: 'form_t',
              type: 'manual_form',
              position: { x: 40, y: 100 },
              data: {
                label: 'Seed Input',
                config: {
                  mode: 'form',
                  fields: [{ name: 'tag', label: 'Tag', type: 'string', value: 'mcp-live' }],
                },
              },
            },
            {
              id: 'wait_t',
              type: 'wait',
              position: { x: 260, y: 100 },
              data: { label: 'Slow Step', config: { delayMs: 250, note: 'Simulate work' } },
            },
            {
              id: 'set_t',
              type: 'set_fields',
              position: { x: 480, y: 100 },
              data: {
                label: 'Finalize Output',
                config: {
                  keepExisting: true,
                  fields: [{ key: 'done', value: 'yes', valueType: 'string' }],
                },
              },
            },
          ],
          edges: [
            { id: 'et1', source: 'form_t', target: 'wait_t' },
            { id: 'et2', source: 'wait_t', target: 'set_t' },
          ],
        },
      },
    });
    expect(createRes.statusCode).toBe(201);
    const wfId = createRes.json().item.id as string;

    const settingsRes = await backend.app.inject({ method: 'GET', url: '/api/mcp/settings' });
    const mcpToken = settingsRes.json().token as string;
    const callMcp = async (method: string, params?: Record<string, unknown>) =>
      backend.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: `Bearer ${mcpToken}` },
        payload: { jsonrpc: '2.0', id: Date.now(), method, params },
      });

    // Verify 13th tool list_active_executions is registered
    const listToolsRes = await callMcp('tools/list');
    const toolNames = (listToolsRes.json().result.tools as Array<{ name: string }>).map((t) => t.name);
    expect(toolNames).toContain('list_active_executions');

    // Subscribe to global RunRegistry events
    const observedEvents: Array<{ type: string; executionId?: string; status?: string; nodeLabel?: string | null }> = [];
    const unsubGlobal = runRegistry.subscribeGlobal((ev) => {
      if (ev.type === 'active:upsert') {
        observedEvents.push({
          type: ev.type,
          executionId: ev.task.execution.id,
          status: ev.task.execution.status,
          nodeLabel: ev.task.currentNodeLabel,
        });
      }
    });

    try {
      // 2. Start workflow via MCP with waitForCompletion: false
      const mcpStart = await callMcp('tools/call', {
        name: 'run_workflow_dev',
        arguments: {
          workflowId: wfId,
          env: 'DEV',
          mode: 'full',
          waitForCompletion: false,
        },
      });
      expect(mcpStart.json().result.isError).toBe(false);
      const mcpPayload = JSON.parse(mcpStart.json().result.content[0].text) as {
        execution: { id: string; triggerType: string; triggeredBy: string };
        liveSnapshot: { execution: { id: string } } | null;
      };
      const mcpExecId = mcpPayload.execution.id;
      expect(mcpPayload.execution.triggerType).toBe('mcp');
      expect(mcpPayload.execution.triggeredBy).toBe('mcp-agent');
      expect(mcpPayload.liveSnapshot?.execution.id).toBe(mcpExecId);

      // Also start a non-mutating PROD run directly (human) to verify MCP hides PROD tasks!
      const prodStart = await backend.app.inject({
        method: 'POST',
        url: '/api/executions/run',
        payload: { workflowId: wfId, env: 'PROD', mode: 'full', confirmProd: true },
      });
      expect(prodStart.statusCode).toBe(202);
      const prodExecId = prodStart.json().execution.id as string;

      // Give executor ~40ms to reach the 250ms wait node
      await new Promise((r) => setTimeout(r, 40));

      // 3. Human REST endpoint /api/executions/active shows BOTH active tasks with live node label
      const activeRest = await backend.app.inject({ method: 'GET', url: '/api/executions/active' });
      expect(activeRest.statusCode).toBe(200);
      const activeBody = activeRest.json() as {
        active: Array<{
          execution: { id: string; triggerType: string; env: string };
          currentNodeLabel: string | null;
        }>;
        recent: Array<{ execution: { id: string } }>;
      };
      const mcpActive = activeBody.active.find((t) => t.execution.id === mcpExecId);
      const prodActive = activeBody.active.find((t) => t.execution.id === prodExecId);
      expect(mcpActive).toBeDefined();
      expect(mcpActive!.execution.triggerType).toBe('mcp');
      expect(mcpActive!.currentNodeLabel).toBe('Slow Step');
      expect(prodActive).toBeDefined();

      // 4. MCP list_active_executions shows DEV MCP task and MUST exclude PROD task
      const mcpActiveRes = await callMcp('tools/call', {
        name: 'list_active_executions',
        arguments: { workflowId: wfId },
      });
      expect(mcpActiveRes.json().result.isError).toBe(false);
      const mcpActiveData = JSON.parse(mcpActiveRes.json().result.content[0].text) as {
        active: Array<{ execution: { id: string; env: string } }>;
        recent: Array<{ execution: { id: string; env: string } }>;
      };
      expect(mcpActiveData.active.some((t) => t.execution.id === mcpExecId)).toBe(true);
      expect(mcpActiveData.active.some((t) => t.execution.id === prodExecId)).toBe(false);
      expect(mcpActiveData.active.every((t) => t.execution.env !== 'PROD')).toBe(true);

      // 5. Stop the PROD run mid-flight and let MCP DEV run finish naturally
      const stopRes = await backend.app.inject({
        method: 'POST',
        url: `/api/executions/${prodExecId}/stop`,
      });
      expect(stopRes.statusCode).toBe(200);
      expect(stopRes.json().stopped).toBe(true);

      const mcpFinal = await waitForExecutionDone(mcpExecId);
      const prodFinal = await waitForExecutionDone(prodExecId);
      expect(mcpFinal.status).toBe('completed');
      expect(prodFinal.status).toBe('stopped');

      // 6. Both executions should now appear in `recent` and no longer in `active`
      const afterRest = await backend.app.inject({ method: 'GET', url: '/api/executions/active' });
      const afterBody = afterRest.json() as {
        active: Array<{ execution: { id: string } }>;
        recent: Array<{ execution: { id: string; status: string } }>;
      };
      expect(afterBody.active.some((t) => t.execution.id === mcpExecId)).toBe(false);
      expect(afterBody.recent.find((t) => t.execution.id === mcpExecId)?.execution.status).toBe('completed');
      expect(afterBody.recent.find((t) => t.execution.id === prodExecId)?.execution.status).toBe('stopped');

      // Global subscriber saw both live running node step and completion upsert for mcpExecId
      const mcpEvents = observedEvents.filter((e) => e.executionId === mcpExecId);
      expect(mcpEvents.some((e) => e.status === 'running' && e.nodeLabel === 'Slow Step')).toBe(true);
      expect(mcpEvents.some((e) => e.status === 'completed')).toBe(true);
    } finally {
      unsubGlobal();
    }
  });

  it('supports MCP upload_spreadsheet_to_node (CSV + XLSX append), upload_file vault, and HTTP multipart/form-data file uploads (uploaded + base64 + URL)', async () => {
    const settingsRes = await backend.app.inject({ method: 'GET', url: '/api/mcp/settings' });
    const mcpToken = settingsRes.json().token as string;
    const callMcp = async (method: string, params?: Record<string, unknown>) =>
      backend.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: `Bearer ${mcpToken}` },
        payload: { jsonrpc: '2.0', id: Date.now(), method, params },
      });

    // 1. Verify new MCP tools exist (16 tools total)
    const listToolsRes = await callMcp('tools/list');
    const toolNames = (listToolsRes.json().result.tools as Array<{ name: string }>).map((t) => t.name);
    expect(toolNames).toContain('upload_spreadsheet_to_node');
    expect(toolNames).toContain('upload_file');
    expect(toolNames).toContain('list_uploaded_files');

    // 2. Agent uploads a binary PDF-like file via MCP upload_file
    const pdfBytes = Buffer.from('%PDF-1.4 MOCK_CONTRACT_CONTENT', 'utf8');
    const uploadRes = await callMcp('tools/call', {
      name: 'upload_file',
      arguments: {
        fileName: 'contract_01.pdf',
        contentBase64: pdfBytes.toString('base64'),
      },
    });
    expect(uploadRes.json().result.isError).toBe(false);
    const uploadedMeta = JSON.parse(uploadRes.json().result.content[0].text).file as {
      id: string;
      originalName: string;
      mimeType: string;
      sizeBytes: number;
      uploadedBy: string;
    };
    expect(uploadedMeta.id).toMatch(/^file_/);
    expect(uploadedMeta.originalName).toBe('contract_01.pdf');
    expect(uploadedMeta.mimeType).toBe('application/pdf');
    expect(uploadedMeta.sizeBytes).toBe(pdfBytes.length);
    expect(uploadedMeta.uploadedBy).toBe('mcp-agent');

    // Verify list_uploaded_files & REST download endpoint
    const listFilesRes = await callMcp('tools/call', {
      name: 'list_uploaded_files',
      arguments: { limit: 20 },
    });
    const listedFiles = JSON.parse(listFilesRes.json().result.content[0].text).items as Array<{
      id: string;
    }>;
    expect(listedFiles.some((f) => f.id === uploadedMeta.id)).toBe(true);

    const dlRes = await backend.app.inject({
      method: 'GET',
      url: `/api/files/${uploadedMeta.id}/download`,
    });
    expect(dlRes.statusCode).toBe(200);
    expect(dlRes.body).toBe('%PDF-1.4 MOCK_CONTRACT_CONTENT');

    // 3. Create workflow with Excel Input -> Loop -> HTTP Request (multipart/form-data)
    const createWf = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: {
        name: 'Bulk Multipart File Migration',
        defaultEnv: 'DEV',
        graph: {
          nodes: [
            {
              id: 'excel_up',
              type: 'excel_input',
              position: { x: 40, y: 120 },
              data: { label: 'Migration Batch', config: { columns: [], rows: [] } },
            },
            {
              id: 'loop_up',
              type: 'loop',
              position: { x: 280, y: 120 },
              data: { label: 'Loop Rows', config: { concurrency: 1, delayMs: 0, stopOnConsecutiveErrors: 5 } },
            },
            {
              id: 'http_up',
              type: 'http_request',
              position: { x: 520, y: 120 },
              data: {
                label: 'POST Attachment',
                config: {
                  connectionId: DEMO_CONNECTION_ID,
                  method: 'POST',
                  path: '/api/v1/attachments',
                  bodyMode: 'multipart',
                  multipartFields: [
                    {
                      key: 'owner',
                      type: 'text',
                      enabled: true,
                      value: '{{loop.item.email}}',
                    },
                    {
                      key: 'contract',
                      type: 'file',
                      enabled: true,
                      fileSource: 'uploaded',
                      fileId: '{{loop.item.fileId}}',
                      fileName: '',
                      mimeType: '',
                    },
                    {
                      key: 'note_file',
                      type: 'file',
                      enabled: true,
                      fileSource: 'base64',
                      base64Data: 'data:text/plain;base64,SGVsbG8gQjY0',
                      fileName: '{{loop.item.tag}}.txt',
                      mimeType: '',
                    },
                    {
                      key: 'remote_invoice',
                      type: 'file',
                      enabled: true,
                      fileSource: 'url',
                      fileUrl: `http://127.0.0.1:${mockPort}/api/v1/sample-files/invoice.txt`,
                      fileName: '',
                      mimeType: '',
                    },
                  ],
                },
              },
            },
          ],
          edges: [
            { id: 'eu1', source: 'excel_up', target: 'loop_up' },
            { id: 'eu2', source: 'loop_up', sourceHandle: 'item', target: 'http_up' },
          ],
        },
      },
    });
    expect(createWf.statusCode).toBe(201);
    const wfId = createWf.json().item.id as string;

    // 4. Agent uploads Batch 1 via csvText (auto-detects single excel_input node)
    const csvUpload = await callMcp('tools/call', {
      name: 'upload_spreadsheet_to_node',
      arguments: {
        workflowId: wfId,
        fileName: 'batch1.csv',
        csvText: `email,fileId,tag\nalice@corp.th,${uploadedMeta.id},note_alice\n`,
      },
    });
    expect(csvUpload.json().result.isError).toBe(false);
    const csvSummary = JSON.parse(csvUpload.json().result.content[0].text) as {
      nodeId: string;
      uploadedRows: number;
      totalRowsInNode: number;
      reviewStatus: string;
    };
    expect(csvSummary.nodeId).toBe('excel_up');
    expect(csvSummary.uploadedRows).toBe(1);
    expect(csvSummary.totalRowsInNode).toBe(1);
    expect(csvSummary.reviewStatus).toBe('pending_review');

    // 5. Agent appends Batch 2 via real .xlsx contentBase64 + append=true
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Batch2');
    ws.addRow(['email', 'fileId', 'tag']);
    ws.addRow(['bob@corp.th', uploadedMeta.id, 'note_bob']);
    const xlsxBuf = Buffer.from(await wb.xlsx.writeBuffer());

    const xlsxAppend = await callMcp('tools/call', {
      name: 'upload_spreadsheet_to_node',
      arguments: {
        workflowId: wfId,
        fileName: 'batch2.xlsx',
        contentBase64: xlsxBuf.toString('base64'),
        append: true,
      },
    });
    expect(xlsxAppend.json().result.isError).toBe(false);
    const appendSummary = JSON.parse(xlsxAppend.json().result.content[0].text) as {
      uploadedRows: number;
      totalRowsInNode: number;
      appended: boolean;
    };
    expect(appendSummary.uploadedRows).toBe(1);
    expect(appendSummary.totalRowsInNode).toBe(2);
    expect(appendSummary.appended).toBe(true);

    // 6. Dry-Run preview resolves multipart metadata cleanly with zero HTTP calls
    const dryRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: wfId, env: 'DEV', mode: 'dry_run' },
    });
    expect(dryRes.statusCode).toBe(202);
    const dryDetail = (await waitForExecutionDone(dryRes.json().execution.id)) as {
      status: string;
      totalItems: number;
      itemLogs: Array<{
        httpStatus: number;
        requestBody: { _multipart: boolean; fields: Array<Record<string, unknown>> };
      }>;
    };
    expect(dryDetail.status).toBe('completed');
    expect(dryDetail.totalItems).toBe(2);
    expect(dryDetail.itemLogs[0].httpStatus).toBe(0);
    expect(dryDetail.itemLogs[0].requestBody._multipart).toBe(true);
    expect(dryDetail.itemLogs[0].requestBody.fields).toHaveLength(4);

    // 7. Real execution sends multipart/form-data with all 3 file sources + text field to mockServer!
    const runRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: wfId, env: 'DEV', mode: 'full' },
    });
    expect(runRes.statusCode).toBe(202);
    const runDetail = (await waitForExecutionDone(runRes.json().execution.id)) as {
      status: string;
      successCount: number;
      failedCount: number;
      itemLogs: Array<{
        httpStatus: number;
        requestBody: { _multipart: boolean; fields: Array<Record<string, unknown>> };
        responseBody: {
          fields: Record<string, string>;
          files: Array<{
            fieldname: string;
            filename: string;
            mimetype: string;
            size: number;
            contentUtf8: string;
          }>;
        };
      }>;
    };
    expect(runDetail.status).toBe('completed');
    expect(runDetail.successCount).toBe(2);
    expect(runDetail.failedCount).toBe(0);

    const row1Resp = runDetail.itemLogs[0].responseBody;
    expect(row1Resp.fields.owner).toBe('alice@corp.th');
    expect(row1Resp.files).toHaveLength(3);
    expect(row1Resp.files.find((f) => f.fieldname === 'contract')).toMatchObject({
      filename: 'contract_01.pdf',
      mimetype: 'application/pdf',
      contentUtf8: '%PDF-1.4 MOCK_CONTRACT_CONTENT',
    });
    expect(row1Resp.files.find((f) => f.fieldname === 'note_file')).toMatchObject({
      filename: 'note_alice.txt',
      mimetype: 'text/plain',
      contentUtf8: 'Hello B64',
    });
    expect(row1Resp.files.find((f) => f.fieldname === 'remote_invoice')).toMatchObject({
      filename: 'invoice.txt',
      contentUtf8: 'REMOTE_INVOICE_DATA_2026',
    });

    const row2Resp = runDetail.itemLogs[1].responseBody;
    expect(row2Resp.fields.owner).toBe('bob@corp.th');
    expect(row2Resp.files.find((f) => f.fieldname === 'note_file')?.filename).toBe('note_bob.txt');

    // Audit log stores structured summary (never raw binary)
    expect(runDetail.itemLogs[0].requestBody._multipart).toBe(true);
    expect(runDetail.itemLogs[0].requestBody.fields.find((f) => f.key === 'contract')?.sizeBytes).toBe(
      pdfBytes.length
    );

    // 8. Delete uploaded file cleanly via REST API
    const delRes = await backend.app.inject({
      method: 'DELETE',
      url: `/api/files/${uploadedMeta.id}`,
    });
    expect(delRes.statusCode).toBe(200);
  });

  it('supports Database Connections, SQLite CRUD/Raw SQL, ComfyUI Composite Components, deep PROD guards, export/import, and MCP DB tools', async () => {
    // 1. Seeded Demo SQLite DB Connection works for test-db & db-schema introspection
    const testDbRes = await backend.app.inject({
      method: 'POST',
      url: `/api/connections/${DEMO_DB_CONNECTION_ID}/test-db`,
      payload: { env: 'DEV' },
    });
    expect(testDbRes.statusCode).toBe(200);
    expect(testDbRes.json()).toMatchObject({ ok: true, dialect: 'sqlite' });

    const schemaRes = await backend.app.inject({
      method: 'POST',
      url: `/api/connections/${DEMO_DB_CONNECTION_ID}/db-schema`,
      payload: { env: 'DEV', table: 'demo_customers' },
    });
    expect(schemaRes.statusCode).toBe(200);
    const schemaBody = schemaRes.json() as {
      dialect: string;
      tables: Array<{ name: string; columns: Array<{ name: string }> }>;
    };
    expect(schemaBody.tables).toHaveLength(1);
    expect(schemaBody.tables[0].name).toBe('demo_customers');
    expect(schemaBody.tables[0].columns.some((c) => c.name === 'email')).toBe(true);

    // 2. Create a custom Database Connection with secret password & confirm zero secret leakage via MCP/export
    const saveDbConn = await backend.app.inject({
      method: 'POST',
      url: '/api/connections',
      payload: {
        name: 'Secret Test DB',
        description: 'Testing AES-256-GCM DB secret encryption',
        kind: 'database',
        envs: {
          DEV: {
            baseUrl: '',
            headers: [],
            dbConfig: {
              dialect: 'sqlite',
              database: 'custom-test.db',
              username: 'admin_user',
              password: 'super-secret-db-password-999',
              connectionString: 'postgres://admin:super-secret-cs@db.local/prod',
            },
          },
          UAT: { baseUrl: '', headers: [] },
          PROD: { baseUrl: '', headers: [] },
        },
      },
    });
    expect(saveDbConn.statusCode).toBe(201);
    const createdDbConnId = saveDbConn.json().item.id as string;

    // 3. Test MCP list_connections & inspect_db_schema (DEV allowed, PROD blocked!)
    const mcpSettingsRes = await backend.app.inject({ method: 'GET', url: '/api/mcp/settings' });
    const mcpToken = mcpSettingsRes.json().token as string;
    const callMcp = (method: string, params?: Record<string, unknown>) =>
      backend.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { Authorization: `Bearer ${mcpToken}` },
        payload: { jsonrpc: '2.0', id: 1, method, params },
      });

    const mcpConns = await callMcp('tools/call', { name: 'list_connections', arguments: {} });
    const mcpConnsText = mcpConns.json().result.content[0].text as string;
    expect(mcpConnsText).not.toContain('super-secret-db-password-999');
    expect(mcpConnsText).not.toContain('super-secret-cs');
    expect(mcpConnsText).toContain(DEMO_DB_CONNECTION_ID);

    const mcpDbSchemaDev = await callMcp('tools/call', {
      name: 'inspect_db_schema',
      arguments: { connectionId: DEMO_DB_CONNECTION_ID, env: 'DEV' },
    });
    expect(mcpDbSchemaDev.json().result.isError).toBe(false);
    expect(mcpDbSchemaDev.json().result.content[0].text).toContain('demo_customers');

    const mcpDbSchemaProd = await callMcp('tools/call', {
      name: 'inspect_db_schema',
      arguments: { connectionId: DEMO_DB_CONNECTION_ID, env: 'PROD' },
    });
    expect(mcpDbSchemaProd.json().result.isError).toBe(true);

    // 4. Build a Workflow wiring Excel Input -> Loop -> ComfyUI Composite Component ("DB: Add Customer (Safe)")
    //    with multi-port branching: `success` -> Set Fields (INSERTED), `duplicate` -> Set Fields (DUPLICATE)
    const compWfRes = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: {
        name: 'ComfyUI DB Component Pipeline Test',
        defaultEnv: 'DEV',
        graph: {
          nodes: [
            {
              id: 'excel_in',
              type: 'excel_input',
              position: { x: 40, y: 120 },
              data: {
                label: 'Customer Batch',
                config: {
                  columns: ['email', 'full_name', 'department'],
                  rows: [
                    {
                      email: 'brand.new@company.co.th',
                      full_name: 'ประวิทย์ ใหม่เอี่ยม',
                      department: 'DEPT_ENG',
                    },
                    {
                      email: 'somchai.demo@company.co.th', // already seeded -> Duplicate port!
                      full_name: 'สมชาย ซ้ำ',
                      department: 'DEPT_IT',
                    },
                  ],
                },
              },
            },
            {
              id: 'loop_cust',
              type: 'loop',
              position: { x: 320, y: 120 },
              data: {
                label: 'Loop Customers',
                config: { concurrency: 1, delayMs: 0, stopOnConsecutiveErrors: 5, continueOnError: true },
              },
            },
            {
              id: 'comp_add',
              type: 'custom_node',
              position: { x: 640, y: 80 },
              data: {
                label: 'Add Customer (Safe)',
                config: {
                  customNodeId: DEMO_COMP_ADD_CUSTOMER_ID,
                  customNodeName: 'DB: Add Customer (Safe)',
                  kind: 'composite',
                  params: { tableName: 'demo_customers', defaultRole: 'MANAGER' },
                },
              },
            },
            {
              id: 'set_ok',
              type: 'set_fields',
              position: { x: 960, y: 20 },
              data: {
                label: 'Mark Inserted',
                config: {
                  keepExisting: false,
                  fields: [
                    { key: 'outcome', value: 'INSERTED', valueType: 'string' },
                    { key: 'insertedEmail', value: '{{input.item.email}}', valueType: 'string' },
                  ],
                },
              },
            },
            {
              id: 'set_dup',
              type: 'set_fields',
              position: { x: 960, y: 180 },
              data: {
                label: 'Mark Duplicate',
                config: {
                  keepExisting: false,
                  fields: [
                    { key: 'outcome', value: 'DUPLICATE', valueType: 'string' },
                    { key: 'existingEmail', value: '{{input.email}}', valueType: 'string' },
                  ],
                },
              },
            },
            {
              id: 'db_verify',
              type: 'db_operation',
              position: { x: 640, y: 340 },
              data: {
                label: 'Verify Inserted Row (RAW SQL)',
                config: {
                  connectionId: DEMO_DB_CONNECTION_ID,
                  operation: 'raw_sql',
                  rawSql: 'SELECT email, full_name, role FROM demo_customers WHERE email = :targetEmail',
                  rawParams: [
                    { name: 'targetEmail', value: 'brand.new@company.co.th', valueType: 'string' },
                  ],
                },
              },
            },
          ],
          edges: [
            { id: 'e1', source: 'excel_in', target: 'loop_cust' },
            { id: 'e2', source: 'loop_cust', sourceHandle: 'item', target: 'comp_add' },
            { id: 'e3', source: 'comp_add', sourceHandle: 'success', target: 'set_ok' },
            { id: 'e4', source: 'comp_add', sourceHandle: 'duplicate', target: 'set_dup' },
            { id: 'e5', source: 'loop_cust', sourceHandle: 'done', target: 'db_verify' },
          ],
        },
      },
    });
    expect(compWfRes.statusCode).toBe(201);
    const compWfId = compWfRes.json().item.id as string;

    // 5. Deep PROD Safety Guard MUST catch the hidden DB INSERT inside the Composite Component!
    const prodGuardRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: compWfId, env: 'PROD', mode: 'full', confirmProd: false },
    });
    expect(prodGuardRes.statusCode).toBe(409);
    const prodGuardBody = prodGuardRes.json() as {
      requiresProdConfirmation: boolean;
      prodRisk: { mutatingActions: Array<{ method: string; label: string }> };
    };
    expect(prodGuardBody.requiresProdConfirmation).toBe(true);
    expect(
      prodGuardBody.prodRisk.mutatingActions.some(
        (a) => a.method === 'DB INSERT' && a.label.includes('Add Customer (Safe)')
      )
    ).toBe(true);

    // 6. Dry-Run executes with ZERO DB writes and logs planned parameterized SQL steps
    const dryRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: compWfId, env: 'DEV', mode: 'dry_run' },
    });
    expect(dryRes.statusCode).toBe(202);
    const dryDetail = (await waitForExecutionDone(dryRes.json().execution.id)) as {
      status: string;
      itemLogs: Array<{ steps?: Array<{ sql?: string }> }>;
    };
    expect(dryDetail.status).toBe('completed');
    expect(dryDetail.itemLogs.some((it) => (it.steps ?? []).some((s) => s.sql?.includes('SELECT')))).toBe(
      true
    );

    // 7. Live DEV Execution runs both rows, inserts Row 1 via `success` port, routes Row 2 to `duplicate` port!
    const liveRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: compWfId, env: 'DEV', mode: 'full' },
    });
    expect(liveRes.statusCode).toBe(202);
    const liveDetail = (await waitForExecutionDone(liveRes.json().execution.id)) as {
      status: string;
      successCount: number;
      failedCount: number;
      nodeRuns: Array<{ nodeId: string; output: Record<string, unknown> }>;
      itemLogs: Array<{ itemIndex: number; steps?: Array<{ dbOperation?: string; dbTable?: string }> }>;
    };
    expect(liveDetail.status).toBe('completed');
    expect(liveDetail.failedCount).toBe(0);

    const setOkRun = liveDetail.nodeRuns.find((nr) => nr.nodeId === 'set_ok');
    const setDupRun = liveDetail.nodeRuns.find((nr) => nr.nodeId === 'set_dup');
    const dbVerifyRun = liveDetail.nodeRuns.find((nr) => nr.nodeId === 'db_verify');
    expect(setOkRun?.output).toMatchObject({ outcome: 'INSERTED', insertedEmail: 'brand.new@company.co.th' });
    expect(setDupRun?.output).toMatchObject({ outcome: 'DUPLICATE', existingEmail: 'somchai.demo@company.co.th' });
    expect(dbVerifyRun?.output).toMatchObject({
      ok: true,
      rowCount: 1,
      item: { email: 'brand.new@company.co.th', full_name: 'ประวิทย์ ใหม่เอี่ยม', role: 'MANAGER' },
    });

    // 8. Standalone test of "DB: Delete Customer by Email" Component deletes our inserted customer cleanly!
    const delTestRes = await backend.app.inject({
      method: 'POST',
      url: `/api/custom-nodes/${DEMO_COMP_DELETE_CUSTOMER_ID}/test`,
      payload: {
        env: 'DEV',
        dryRun: false,
        sampleInput: [{ email: 'brand.new@company.co.th' }],
      },
    });
    expect(delTestRes.statusCode).toBe(200);
    expect(delTestRes.json().activePorts).toEqual(['deleted']);

    // Second delete hits `not_found` port!
    const delAgainRes = await backend.app.inject({
      method: 'POST',
      url: `/api/custom-nodes/${DEMO_COMP_DELETE_CUSTOMER_ID}/test`,
      payload: {
        env: 'DEV',
        dryRun: false,
        sampleInput: [{ email: 'brand.new@company.co.th' }],
      },
    });
    expect(delAgainRes.statusCode).toBe(200);
    expect(delAgainRes.json().activePorts).toEqual(['not_found']);

    // 9. Portable JSON Export bundles the Composite Component & DB ConnectionRef cleanly without secrets
    const exportRes = await backend.app.inject({
      method: 'GET',
      url: `/api/workflows/${compWfId}/export?stripRows=true`,
    });
    expect(exportRes.statusCode).toBe(200);
    const bundle = exportRes.json() as {
      customNodes: Array<{ id: string; kind: string; subGraph?: unknown }>;
      connectionRefs: Array<{ id: string; kind: string; dialect?: string }>;
    };
    expect(bundle.customNodes.some((c) => c.id === DEMO_COMP_ADD_CUSTOMER_ID && c.kind === 'composite')).toBe(true);
    expect(
      bundle.connectionRefs.some(
        (c) => c.id === DEMO_DB_CONNECTION_ID && c.kind === 'database' && c.dialect === 'sqlite'
      )
    ).toBe(true);

    // 10. MCP creates a Composite Component draft (forced pending_review) -> blocked on PROD until approved!
    const mcpCompRes = await callMcp('tools/call', {
      name: 'create_custom_node_draft',
      arguments: {
        name: 'AI Draft DB Lookup Component',
        kind: 'composite',
        category: 'Action',
        inputPorts: [{ id: 'in', label: 'In', color: 'indigo' }],
        outputPorts: [{ id: 'out', label: 'Out', color: 'emerald' }],
        subGraph: {
          nodes: [
            { id: 'cin', type: 'component_input', position: { x: 0, y: 0 }, data: { label: 'In', config: {} } },
            {
              id: 'db_sel',
              type: 'db_operation',
              position: { x: 250, y: 0 },
              data: {
                label: 'Select Customers',
                config: { connectionId: DEMO_DB_CONNECTION_ID, operation: 'select', table: 'demo_customers', limit: 5 },
              },
            },
            {
              id: 'cout',
              type: 'component_output',
              position: { x: 500, y: 0 },
              data: { label: 'Out', config: { portId: 'out', portLabel: 'Out', outputExpression: '{{db_sel}}' } },
            },
          ],
          edges: [
            { id: 'e_a', source: 'cin', target: 'db_sel' },
            { id: 'e_b', source: 'db_sel', target: 'cout' },
          ],
        },
      },
    });
    expect(mcpCompRes.json().result.isError).toBe(false);
    const aiComp = JSON.parse(mcpCompRes.json().result.content[0].text).created as {
      id: string;
      reviewStatus: string;
    };
    expect(aiComp.reviewStatus).toBe('pending_review');

    // MCP self-tests composite component on DEV (allowed), blocked on PROD!
    const mcpTestDev = await callMcp('tools/call', {
      name: 'test_custom_node',
      arguments: { id: aiComp.id, env: 'DEV' },
    });
    expect(mcpTestDev.json().result.isError).toBe(false);
    const mcpTestProd = await callMcp('tools/call', {
      name: 'test_custom_node',
      arguments: { id: aiComp.id, env: 'PROD' },
    });
    expect(mcpTestProd.json().result.isError).toBe(true);

    // Workflow referencing pending_review Composite Component is blocked on PROD with HTTP 400!
    const wfWithPendingComp = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: {
        name: 'WF Using Pending Composite',
        graph: {
          nodes: [
            {
              id: 'c1',
              type: 'custom_node',
              position: { x: 0, y: 0 },
              data: { label: 'AI Comp', config: { customNodeId: aiComp.id, kind: 'composite', params: {} } },
            },
          ],
          edges: [],
        },
      },
    });
    const blockedProd = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: wfWithPendingComp.json().item.id, env: 'PROD', mode: 'full', confirmProd: true },
    });
    expect(blockedProd.statusCode).toBe(400);
    expect(blockedProd.json().error).toContain('pending_review');

    // Delete composite custom node (including with Content-Type: application/json and empty body)
    const delCompRes = await backend.app.inject({
      method: 'DELETE',
      url: `/api/custom-nodes/${aiComp.id}`,
      headers: { 'content-type': 'application/json' },
    });
    expect(delCompRes.statusCode).toBe(200);
    expect(delCompRes.json().ok).toBe(true);
    const getDeletedComp = await backend.app.inject({
      method: 'GET',
      url: `/api/custom-nodes/${aiComp.id}`,
    });
    expect(getDeletedComp.statusCode).toBe(404);

    // Cleanup extra DB connection
    const delDbConn = await backend.app.inject({
      method: 'DELETE',
      url: `/api/connections/${createdDbConnId}`,
      headers: { 'content-type': 'application/json' },
    });
    expect(delDbConn.statusCode).toBe(200);
  });
});
