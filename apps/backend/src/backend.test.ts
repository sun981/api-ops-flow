import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './server.js';
import { DEMO_CONNECTION_ID, DEMO_WORKFLOW_ID } from './db/seed.js';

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
});
