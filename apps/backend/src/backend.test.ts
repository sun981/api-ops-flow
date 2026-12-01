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
  STARTER_LOCAL_FILE_MATCHER_ID,
} from './db/seed.js';
import { matchesCronExpression } from './services/schedulerService.js';
import { parseSpreadsheetBuffer } from './services/excelService.js';
import { runSandboxedSqlQuery } from './services/sqlQueryRunner.js';
import { runRegistry } from './engine/executor.js';

describe('@api-ops/backend E2E integration', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-test-'));
  let mockPort = 0;
  const mockUsers: Array<Record<string, unknown>> = [];
  const mockMigrationPayloads: Array<Record<string, unknown>> = [];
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

    mockServer.post('/api/v1/migration/requests', async (req, reply) => {
      if (req.headers['x-api-key'] !== 'demo-secret-key-2026') {
        return reply.code(401).send({ message: 'Unauthorized' });
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (body.recipients !== undefined && !Array.isArray(body.recipients)) {
        return reply.code(400).send({ message: 'recipients must be a real JSON array' });
      }
      if (body.attachments !== undefined && !Array.isArray(body.attachments)) {
        return reply.code(400).send({ message: 'attachments must be a real JSON array' });
      }
      mockMigrationPayloads.push(body);
      return reply.code(201).send({
        status: 'ok',
        data: {
          referenceId: body.referenceId,
          recipientCount: Array.isArray(body.recipients) ? body.recipients.length : 0,
          attachmentCount: Array.isArray(body.attachments) ? body.attachments.length : 0,
        },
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

  it('serves slim execution detail views and a summary-only stream once the replay buffer is released', async () => {
    const runRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: DEMO_WORKFLOW_ID, env: 'DEV', mode: 'full' },
    });
    expect(runRes.statusCode).toBe(202);
    const execId = runRes.json().execution.id as string;
    const full = (await waitForExecutionDone(execId)) as {
      itemLogs: unknown[];
      nodeRuns: Array<{ nodeId: string; output: unknown; outputPreview: unknown }>;
      itemLogsOmitted?: boolean;
      nodeOutputsOmitted?: boolean;
    };
    // Default view keeps the original full contract
    expect(full.itemLogs.length).toBe(4);
    expect(full.itemLogsOmitted).toBeUndefined();
    expect(full.nodeOutputsOmitted).toBeUndefined();
    const loopRun = full.nodeRuns.find((n) => n.nodeId === 'loop_1')!;
    expect(loopRun.output).not.toBeNull();

    // items=none: same node outputs, no item logs
    const noItemsRes = await backend.app.inject({
      method: 'GET',
      url: `/api/executions/${execId}?items=none`,
    });
    expect(noItemsRes.statusCode).toBe(200);
    const noItems = noItemsRes.json().item as typeof full & { status: string; successCount: number };
    expect(noItems.itemLogs).toEqual([]);
    expect(noItems.itemLogsOmitted).toBe(true);
    expect(noItems.nodeOutputsOmitted).toBeUndefined();
    expect(noItems.successCount).toBeGreaterThanOrEqual(0);
    expect(noItems.nodeRuns.find((n) => n.nodeId === 'loop_1')!.output).toEqual(loopRun.output);

    // outputs=none: previews kept, full output blobs dropped
    const statusOnlyRes = await backend.app.inject({
      method: 'GET',
      url: `/api/executions/${execId}?items=none&outputs=none`,
    });
    expect(statusOnlyRes.statusCode).toBe(200);
    const statusOnly = statusOnlyRes.json().item as typeof full & { status: string };
    expect(statusOnly.status).toBe('completed');
    expect(statusOnly.nodeOutputsOmitted).toBe(true);
    expect(statusOnly.nodeRuns.length).toBe(full.nodeRuns.length);
    expect(statusOnly.nodeRuns.every((n) => n.output === null)).toBe(true);
    expect(statusOnly.nodeRuns.find((n) => n.nodeId === 'loop_1')!.outputPreview).toEqual(
      loopRun.outputPreview
    );

    const badViewRes = await backend.app.inject({
      method: 'GET',
      url: `/api/executions/${execId}?items=some`,
    });
    expect(badViewRes.statusCode).toBe(400);

    // Within the grace window the finished run still replays every event (reconnect safety)
    const replayRes = await backend.app.inject({
      method: 'GET',
      url: `/api/executions/${execId}/stream`,
    });
    expect(replayRes.body).toContain('"type":"item:logged"');
    expect(replayRes.body).toContain('"type":"execution:finished"');

    // After the buffer is released, a late subscriber gets only the terminal summary (no item logs)
    const handle = runRegistry.get(execId)!;
    expect(handle.finished).toBe(true);
    expect(handle.eventsReleased).toBe(false);
    handle.events = [];
    handle.eventsReleased = true;
    const lateRes = await backend.app.inject({
      method: 'GET',
      url: `/api/executions/${execId}/stream`,
    });
    const dataLines = lateRes.body.split('\n').filter((l) => l.startsWith('data: '));
    expect(dataLines.length).toBe(1);
    const finishedEv = JSON.parse(dataLines[0].slice('data: '.length)) as {
      type: string;
      execution: Record<string, unknown>;
    };
    expect(finishedEv.type).toBe('execution:finished');
    expect(finishedEv.execution.id).toBe(execId);
    expect(finishedEv.execution.status).toBe('completed');
    expect(finishedEv.execution).not.toHaveProperty('itemLogs');
  });

  it('pages item logs with status filter and counts, matching full-detail ordering', async () => {
    const runRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: DEMO_WORKFLOW_ID, env: 'DEV', mode: 'full' },
    });
    const execId = runRes.json().execution.id as string;
    const full = (await waitForExecutionDone(execId)) as {
      itemLogs: Array<{ id: string; status: string; itemIndex: number }>;
    };
    expect(full.itemLogs.length).toBe(4);

    type Page = {
      items: Array<{ id: string; status: string; itemIndex: number; maskedHeaders: Record<string, string> }>;
      total: number;
      totalAll: number;
      offset: number;
      limit: number;
      statusCounts: Record<string, number>;
    };
    const getPage = async (qs: string) => {
      const res = await backend.app.inject({ method: 'GET', url: `/api/executions/${execId}/items${qs}` });
      return { status: res.statusCode, body: res.json() as Page };
    };

    // Two pages of 3 + 1 reproduce the full-detail order exactly
    const p1 = await getPage('?offset=0&limit=3');
    const p2 = await getPage('?offset=3&limit=3');
    expect(p1.status).toBe(200);
    expect(p1.body.items.length).toBe(3);
    expect(p2.body.items.length).toBe(1);
    expect([...p1.body.items, ...p2.body.items].map((i) => i.id)).toEqual(full.itemLogs.map((i) => i.id));
    expect(p1.body.total).toBe(4);
    expect(p1.body.totalAll).toBe(4);
    const expectedCounts: Record<string, number> = {};
    for (const it of full.itemLogs) expectedCounts[it.status] = (expectedCounts[it.status] ?? 0) + 1;
    expect(p1.body.statusCounts).toEqual(expectedCounts);
    // Secrets stay masked on the paged path too
    expect(p1.body.items[0].maskedHeaders['X-API-Key']).toContain('****');

    // Status filter: total reflects the filter, counts stay global
    const failed = await getPage('?status=failed&limit=1000');
    const expectedFailed = full.itemLogs.filter((i) => i.status === 'failed').map((i) => i.id);
    expect(failed.body.items.map((i) => i.id)).toEqual(expectedFailed);
    expect(failed.body.total).toBe(expectedFailed.length);
    expect(failed.body.totalAll).toBe(4);

    // Defaults + validation
    const def = await getPage('');
    expect(def.body.offset).toBe(0);
    expect(def.body.limit).toBe(200);
    expect((await getPage('?limit=5000')).status).toBe(400);
    expect((await getPage('?status=bogus')).status).toBe(400);
    const missing = await backend.app.inject({ method: 'GET', url: '/api/executions/exec_does_not_exist/items' });
    expect(missing.statusCode).toBe(404);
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

  it('supports Project CRUD, workflow assignment, Audit Log filtering, MCP list_projects, and safe project deletion', async () => {
    // 1. Create projects (and reject duplicate name)
    const p1Res = await backend.app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'HR Migration', description: 'CSV migration flows', color: 'emerald' },
    });
    expect(p1Res.statusCode).toBe(201);
    const proj1 = p1Res.json().item as { id: string; name: string; color: string };
    expect(proj1.name).toBe('HR Migration');
    expect(proj1.color).toBe('emerald');

    const dupProjRes = await backend.app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'hr migration' },
    });
    expect(dupProjRes.statusCode).toBe(409);

    const p2Res = await backend.app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'ERP Sync', color: 'sky' },
    });
    expect(p2Res.statusCode).toBe(201);
    const proj2 = p2Res.json().item as { id: string; name: string };

    // 2. Create workflow inside Project 1
    const wfRes = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: {
        name: 'HR Onboarding Sync',
        projectId: proj1.id,
        graph: {
          nodes: [
            {
              id: 'm1',
              type: 'manual_form',
              position: { x: 0, y: 0 },
              data: { label: 'Form', config: { mode: 'json', rawJson: '{"ok":true}' } },
            },
          ],
          edges: [],
        },
      },
    });
    expect(wfRes.statusCode).toBe(201);
    const wf = wfRes.json().item as { id: string; projectId: string | null };
    expect(wf.projectId).toBe(proj1.id);

    // Filter workflows by projectId
    const wfInProj1 = await backend.app.inject({
      method: 'GET',
      url: `/api/workflows?projectId=${proj1.id}`,
    });
    expect(wfInProj1.json().items.some((w: { id: string }) => w.id === wf.id)).toBe(true);

    const wfUnassigned = await backend.app.inject({
      method: 'GET',
      url: '/api/workflows?projectId=__unassigned__',
    });
    expect(wfUnassigned.json().items.some((w: { id: string }) => w.id === wf.id)).toBe(false);

    // 3. Run workflow and verify Audit Logs filter by projectId
    const runRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: wf.id, env: 'DEV', mode: 'full' },
    });
    expect(runRes.statusCode).toBe(202);
    const execId = runRes.json().execution.id as string;
    for (let i = 0; i < 40; i++) {
      const st = await backend.app.inject({ method: 'GET', url: `/api/executions/${execId}` });
      if (st.json().item.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 30));
    }

    const execProj1 = await backend.app.inject({
      method: 'GET',
      url: `/api/executions?projectId=${proj1.id}`,
    });
    expect(execProj1.json().items.some((e: { id: string }) => e.id === execId)).toBe(true);
    const execProj2 = await backend.app.inject({
      method: 'GET',
      url: `/api/executions?projectId=${proj2.id}`,
    });
    expect(execProj2.json().items.some((e: { id: string }) => e.id === execId)).toBe(false);

    // 4. Move workflow to Project 2 & verify MCP list_projects
    const moveRes = await backend.app.inject({
      method: 'PUT',
      url: `/api/workflows/${wf.id}`,
      payload: { projectId: proj2.id },
    });
    expect(moveRes.statusCode).toBe(200);
    expect(moveRes.json().item.projectId).toBe(proj2.id);

    const mcpSettings = await backend.app.inject({ method: 'GET', url: '/api/mcp/settings' });
    const mcpToken = mcpSettings.json().token as string;
    const mcpProjs = await backend.app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { Authorization: `Bearer ${mcpToken}` },
      payload: {
        jsonrpc: '2.0',
        id: 77,
        method: 'tools/call',
        params: { name: 'list_projects', arguments: {} },
      },
    });
    expect(mcpProjs.statusCode).toBe(200);
    const mcpProjData = JSON.parse(mcpProjs.json().result.content[0].text) as {
      items: Array<{ id: string; workflowCount: number }>;
    };
    expect(mcpProjData.items.find((p) => p.id === proj2.id)?.workflowCount).toBe(1);

    // 5. Delete Project 2 safely moves workflow back to Unassigned without deleting the workflow
    const delProj2 = await backend.app.inject({
      method: 'DELETE',
      url: `/api/projects/${proj2.id}`,
    });
    expect(delProj2.statusCode).toBe(200);
    expect(delProj2.json().unassignedWorkflowCount).toBe(1);

    const wfAfterDel = await backend.app.inject({ method: 'GET', url: `/api/workflows/${wf.id}` });
    expect(wfAfterDel.statusCode).toBe(200);
    expect(wfAfterDel.json().item.projectId).toBeNull();

    // Cleanup
    await backend.app.inject({ method: 'DELETE', url: `/api/workflows/${wf.id}` });
    await backend.app.inject({ method: 'DELETE', url: `/api/projects/${proj1.id}` });
  });

  it('executes a 5-CSV multi-port Field Mapper -> Loop -> HTTP Request workflow preserving real JSON arrays, leading-zero keys, zero-HTTP preview, and strict key validation', async () => {
    mockMigrationPayloads.length = 0;

    const buildFiveCsvGraph = (opts?: {
      requestRows?: Array<Record<string, unknown>>;
      failOnOrphanChildRows?: boolean;
    }) => ({
      nodes: [
        {
          id: 'csv_req',
          type: 'excel_input',
          position: { x: 0, y: 0 },
          data: {
            label: 'Requests CSV',
            config: {
              fileName: 'requests.csv',
              columns: ['Reference ID', 'Title'],
              rows: opts?.requestRows ?? [
                { 'Reference ID': 'REF-001', Title: 'Access request' },
                { 'Reference ID': '00127', Title: 'Leading zero request' },
              ],
            },
          },
        },
        {
          id: 'csv_rec',
          type: 'excel_input',
          position: { x: 0, y: 120 },
          data: {
            label: 'Recipients CSV',
            config: {
              fileName: 'recipients.csv',
              columns: ['Reference ID', 'Name', 'Email'],
              rows: [
                { 'Reference ID': 'REF-001', Name: 'A', Email: 'a@example.com' },
                { 'Reference ID': 'REF-001', Name: 'B', Email: 'b@example.com' },
                { 'Reference ID': 'REF-001', Name: 'C', Email: 'c@example.com' },
                { 'Reference ID': '00127', Name: 'Z', Email: 'z@example.com' },
                { 'Reference ID': 'REF-ORPHAN', Name: 'Orphan', Email: 'orphan@example.com' },
              ],
            },
          },
        },
        {
          id: 'csv_att',
          type: 'excel_input',
          position: { x: 0, y: 240 },
          data: {
            label: 'Attachments CSV',
            config: {
              fileName: 'attachments.csv',
              columns: ['Reference ID', 'FileName'],
              rows: [
                { 'Reference ID': 'REF-001', FileName: 'request.pdf' },
                { 'Reference ID': 'REF-001', FileName: 'approval.pdf' },
              ],
            },
          },
        },
        {
          id: 'csv_contacts',
          type: 'excel_input',
          position: { x: 0, y: 360 },
          data: {
            label: 'Contacts CSV',
            config: {
              fileName: 'contacts.csv',
              columns: ['Reference ID', 'Role', 'Email'],
              rows: [
                { 'Reference ID': 'REF-001', Role: 'APPROVER', Email: 'approver@example.com' },
                { 'Reference ID': 'REF-001', Role: 'CC', Email: 'cc@example.com' },
              ],
            },
          },
        },
        {
          id: 'csv_tags',
          type: 'excel_input',
          position: { x: 0, y: 480 },
          data: {
            label: 'Tags CSV',
            config: {
              fileName: 'tags.csv',
              columns: ['Reference ID', 'Tag'],
              rows: [
                { 'Reference ID': 'REF-001', Tag: 'urgent' },
                { 'Reference ID': 'REF-001', Tag: 'it' },
              ],
            },
          },
        },
        {
          id: 'mapper_multi',
          type: 'field_mapper',
          position: { x: 350, y: 200 },
          data: {
            label: 'Multi-CSV Mapper',
            config: {
              inputPorts: [
                { id: 'requests', label: 'Requests', color: 'emerald' },
                { id: 'recipients', label: 'Recipients', color: 'violet' },
                { id: 'attachments', label: 'Attachments', color: 'sky' },
                { id: 'contacts', label: 'Contacts', color: 'amber' },
                { id: 'tags', label: 'Tags', color: 'cyan' },
              ],
              primaryPortId: 'requests',
              primaryKeyColumn: 'Reference ID',
              failOnOrphanChildRows: Boolean(opts?.failOnOrphanChildRows),
              targetFields: [
                { path: 'referenceId', type: 'string', required: true, included: true },
                { path: 'title', type: 'string', required: true, included: true },
                {
                  path: 'recipients',
                  type: 'array',
                  required: false,
                  included: true,
                  itemType: 'object',
                  itemFields: [
                    { path: 'name', type: 'string', included: true },
                    { path: 'email', type: 'string', included: true },
                  ],
                },
                {
                  path: 'attachments',
                  type: 'array',
                  required: false,
                  included: true,
                  itemType: 'object',
                  itemFields: [{ path: 'fileName', type: 'string', included: true }],
                },
                {
                  path: 'approvers',
                  type: 'array',
                  required: false,
                  included: true,
                  itemType: 'object',
                  itemFields: [{ path: 'email', type: 'string', included: true }],
                },
                {
                  path: 'cc',
                  type: 'array',
                  required: false,
                  included: true,
                  itemType: 'object',
                  itemFields: [{ path: 'email', type: 'string', included: true }],
                },
                {
                  path: 'tags',
                  type: 'array',
                  required: false,
                  included: true,
                  itemType: 'primitive',
                },
              ],
              mappings: [
                { targetPath: 'referenceId', sourceMode: 'column', sourceColumn: 'Reference ID' },
                { targetPath: 'title', sourceMode: 'column', sourceColumn: 'Title' },
              ],
              arrayMappings: [
                {
                  targetPath: 'recipients',
                  childPortId: 'recipients',
                  childKeyColumn: 'Reference ID',
                  emptyBehavior: 'empty_array',
                  itemMode: 'object',
                  itemMappings: [
                    { targetPath: 'name', sourceMode: 'column', sourceColumn: 'Name' },
                    { targetPath: 'email', sourceMode: 'column', sourceColumn: 'Email' },
                  ],
                },
                {
                  targetPath: 'attachments',
                  childPortId: 'attachments',
                  childKeyColumn: 'Reference ID',
                  emptyBehavior: 'omit',
                  itemMode: 'object',
                  itemMappings: [{ targetPath: 'fileName', sourceMode: 'column', sourceColumn: 'FileName' }],
                },
                {
                  targetPath: 'approvers',
                  childPortId: 'contacts',
                  childKeyColumn: 'Reference ID',
                  emptyBehavior: 'empty_array',
                  itemMode: 'object',
                  filters: [{ column: 'Role', operator: 'eq', value: 'APPROVER' }],
                  itemMappings: [{ targetPath: 'email', sourceMode: 'column', sourceColumn: 'Email' }],
                },
                {
                  targetPath: 'cc',
                  childPortId: 'contacts',
                  childKeyColumn: 'Reference ID',
                  emptyBehavior: 'omit',
                  itemMode: 'object',
                  filters: [{ column: 'Role', operator: 'eq', value: 'CC' }],
                  itemMappings: [{ targetPath: 'email', sourceMode: 'column', sourceColumn: 'Email' }],
                },
                {
                  targetPath: 'tags',
                  childPortId: 'tags',
                  childKeyColumn: 'Reference ID',
                  emptyBehavior: 'empty_array',
                  itemMode: 'primitive',
                  primitiveRule: { targetPath: 'tags', sourceMode: 'column', sourceColumn: 'Tag' },
                },
              ],
            },
          },
        },
        {
          id: 'loop_mig',
          type: 'loop',
          position: { x: 700, y: 200 },
          data: { label: 'Loop Payloads', config: { concurrency: 1, delayMs: 0 } },
        },
        {
          id: 'http_mig',
          type: 'http_request',
          position: { x: 1000, y: 200 },
          data: {
            label: 'POST Migration',
            config: {
              connectionId: DEMO_CONNECTION_ID,
              method: 'POST',
              path: '/api/v1/migration/requests',
              bodyMode: 'mapped',
              bodyExpression: '{{input}}',
            },
          },
        },
      ],
      edges: [
        { id: 'e_req', source: 'csv_req', target: 'mapper_multi', targetHandle: 'requests' },
        { id: 'e_rec', source: 'csv_rec', target: 'mapper_multi', targetHandle: 'recipients' },
        { id: 'e_att', source: 'csv_att', target: 'mapper_multi', targetHandle: 'attachments' },
        { id: 'e_con', source: 'csv_contacts', target: 'mapper_multi', targetHandle: 'contacts' },
        { id: 'e_tag', source: 'csv_tags', target: 'mapper_multi', targetHandle: 'tags' },
        { id: 'e_loop', source: 'mapper_multi', target: 'loop_mig' },
        { id: 'e_http', source: 'loop_mig', sourceHandle: 'item', target: 'http_mig' },
      ],
    });

    const createWf = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: { name: '5-CSV Migration Pipeline', graph: buildFiveCsvGraph() },
    });
    expect(createWf.statusCode).toBe(201);
    const wfId = createWf.json().item.id as string;

    const waitExec = async (execId: string) => {
      for (let i = 0; i < 60; i++) {
        const res = await backend.app.inject({ method: 'GET', url: `/api/executions/${execId}` });
        const detail = res.json().item;
        if (detail.status !== 'running') return detail;
        await new Promise((r) => setTimeout(r, 30));
      }
      throw new Error('Execution timed out');
    };

    // 1. Preview via run_to_node on mapper_multi MUST NOT call HTTP API!
    const previewRun = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: wfId, env: 'DEV', mode: 'run_to_node', targetNodeId: 'mapper_multi' },
    });
    expect(previewRun.statusCode).toBe(202);
    const previewDetail = await waitExec(previewRun.json().execution.id);
    expect(previewDetail.status).toBe('completed');
    expect(mockMigrationPayloads).toHaveLength(0);

    const mapperRun = previewDetail.nodeRuns.find((n: { nodeId: string }) => n.nodeId === 'mapper_multi');
    expect(mapperRun.itemCount).toBe(2);
    expect(mapperRun.output.diagnostics.orphanChildRows).toHaveLength(1);
    expect(mapperRun.output.diagnostics.orphanChildRows[0].key).toBe('REF-ORPHAN');

    // 2. Full run sends real JSON arrays to HTTP endpoint
    const fullRun = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: wfId, env: 'DEV', mode: 'full' },
    });
    expect(fullRun.statusCode).toBe(202);
    const fullDetail = await waitExec(fullRun.json().execution.id);
    expect(fullDetail.status).toBe('completed');
    expect(fullDetail.successCount).toBe(2);
    expect(fullDetail.failedCount).toBe(0);
    expect(mockMigrationPayloads).toHaveLength(2);

    expect(mockMigrationPayloads[0]).toEqual({
      referenceId: 'REF-001',
      title: 'Access request',
      recipients: [
        { name: 'A', email: 'a@example.com' },
        { name: 'B', email: 'b@example.com' },
        { name: 'C', email: 'c@example.com' },
      ],
      attachments: [{ fileName: 'request.pdf' }, { fileName: 'approval.pdf' }],
      approvers: [{ email: 'approver@example.com' }],
      cc: [{ email: 'cc@example.com' }],
      tags: ['urgent', 'it'],
    });
    expect(mockMigrationPayloads[1]).toEqual({
      referenceId: '00127',
      title: 'Leading zero request',
      recipients: [{ name: 'Z', email: 'z@example.com' }],
      approvers: [],
      tags: [],
    });
    expect('attachments' in mockMigrationPayloads[1]).toBe(false);

    // 3. Strict failure on duplicate primary key (no HTTP calls sent!)
    mockMigrationPayloads.length = 0;
    const dupRun = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: {
        workflowId: wfId,
        env: 'DEV',
        mode: 'full',
        graphOverride: buildFiveCsvGraph({
          requestRows: [
            { 'Reference ID': 'REF-001', Title: 'One' },
            { 'Reference ID': 'REF-001', Title: 'Duplicate' },
          ],
        }),
      },
    });
    const dupDetail = await waitExec(dupRun.json().execution.id);
    expect(dupDetail.status).toBe('failed');
    expect(dupDetail.error).toContain('Duplicate primary key');
    expect(mockMigrationPayloads).toHaveLength(0);

    // 4. Strict failure on empty primary key (no HTTP calls sent!)
    const emptyRun = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: {
        workflowId: wfId,
        env: 'DEV',
        mode: 'full',
        graphOverride: buildFiveCsvGraph({
          requestRows: [{ 'Reference ID': '  ', Title: 'Missing key' }],
        }),
      },
    });
    const emptyDetail = await waitExec(emptyRun.json().execution.id);
    expect(emptyDetail.status).toBe('failed');
    expect(emptyDetail.error).toContain('Empty primary key');
    expect(mockMigrationPayloads).toHaveLength(0);

    // 5. Optional failOnOrphanChildRows=true fails immediately on orphan child rows
    const orphanFailRun = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: {
        workflowId: wfId,
        env: 'DEV',
        mode: 'full',
        graphOverride: buildFiveCsvGraph({ failOnOrphanChildRows: true }),
      },
    });
    const orphanFailDetail = await waitExec(orphanFailRun.json().execution.id);
    expect(orphanFailDetail.status).toBe('failed');
    expect(orphanFailDetail.error).toContain('orphan child row');
    expect(mockMigrationPayloads).toHaveLength(0);

    // 6. MCP create_project, preview_field_mapper (by referenceId, zero HTTP calls), and run_workflow_dev dry_run
    const mcpSettingsRes = await backend.app.inject({ method: 'GET', url: '/api/mcp/settings' });
    const mcpToken = mcpSettingsRes.json().token as string;
    const callMcp = (method: string, params?: Record<string, unknown>) =>
      backend.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { Authorization: `Bearer ${mcpToken}` },
        payload: { jsonrpc: '2.0', id: Math.floor(Math.random() * 10000), method, params },
      });

    const mcpToolsList = await callMcp('tools/list');
    const toolNames = (mcpToolsList.json().result.tools as Array<{ name: string; inputSchema?: { properties?: { mode?: { enum?: string[] } } } }>);
    expect(toolNames.some((t) => t.name === 'create_project')).toBe(true);
    expect(toolNames.some((t) => t.name === 'preview_field_mapper')).toBe(true);
    const runDevTool = toolNames.find((t) => t.name === 'run_workflow_dev');
    expect(runDevTool?.inputSchema?.properties?.mode?.enum).toContain('dry_run');

    const mcpCreateProj = await callMcp('tools/call', {
      name: 'create_project',
      arguments: { name: 'MCP Migration Project', description: 'Created by AI Agent', color: 'violet' },
    });
    expect(mcpCreateProj.json().result.isError).toBe(false);
    const mcpProjId = JSON.parse(mcpCreateProj.json().result.content[0].text).created.id as string;

    // Preview exact Reference ID "00127" via MCP preview_field_mapper (zero HTTP calls!)
    const mcpPreviewZero = await callMcp('tools/call', {
      name: 'preview_field_mapper',
      arguments: { workflowId: wfId, referenceId: '00127' },
    });
    expect(mcpPreviewZero.json().result.isError).toBe(false);
    const previewZeroData = JSON.parse(mcpPreviewZero.json().result.content[0].text);
    expect(previewZeroData.totalPayloads).toBe(2);
    expect(previewZeroData.returnedCount).toBe(1);
    expect(previewZeroData.items[0].referenceId).toBe('00127');
    expect(previewZeroData.items[0].payload.referenceId).toBe('00127');
    expect(previewZeroData.items[0].payload.recipients).toEqual([{ name: 'Z', email: 'z@example.com' }]);
    expect('attachments' in previewZeroData.items[0].payload).toBe(false);
    expect(previewZeroData.diagnostics.orphanChildRows).toHaveLength(1);
    expect(mockMigrationPayloads).toHaveLength(0);

    // MCP run_workflow_dev with mode=dry_run resolves full HTTP requests with ZERO actual calls
    const mcpDryRun = await callMcp('tools/call', {
      name: 'run_workflow_dev',
      arguments: { workflowId: wfId, env: 'DEV', mode: 'dry_run' },
    });
    expect(mcpDryRun.json().result.isError).toBe(false);
    expect(mockMigrationPayloads).toHaveLength(0);

    await backend.app.inject({ method: 'DELETE', url: `/api/projects/${mcpProjId}` });
    await backend.app.inject({ method: 'DELETE', url: `/api/workflows/${wfId}` });
  });

  it('exports Multi-CSV Field Mapper directly to Multi-Sheet XLSX, Multi-CSV ZIP, and flat CSV without API calls', async () => {
    const createWf = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: {
        name: 'Pure Mapping Export (No HTTP)',
        defaultEnv: 'DEV',
        graph: {
          nodes: [
            {
              id: 'csv_req',
              type: 'excel_input',
              position: { x: 40, y: 40 },
              data: {
                label: 'Requests CSV',
                config: {
                  fileName: 'requests.csv',
                  columns: ['REQUEST_NO', 'TOPIC', 'HEAD_ID', 'SUPERVISORS'],
                  rows: [
                    { REQUEST_NO: 'LGC-01', TOPIC: 'ขอความเห็นสัญญา', HEAD_ID: '01069638', SUPERVISORS: '["Joy","Chanida"]' },
                    { REQUEST_NO: 'LGC-02', TOPIC: 'Tax Review', HEAD_ID: '00127', SUPERVISORS: '["Kititat"]' },
                  ],
                },
              },
            },
            {
              id: 'csv_files',
              type: 'excel_input',
              position: { x: 40, y: 220 },
              data: {
                label: 'Files CSV',
                config: {
                  fileName: 'files.csv',
                  columns: ['REQUEST_NO', 'SEQ', 'FILE_NAME'],
                  rows: [
                    { REQUEST_NO: 'LGC-01', SEQ: '20181127114939663', FILE_NAME: 'contract_th.docx' },
                    { REQUEST_NO: 'LGC-01', SEQ: '20181127114939664', FILE_NAME: 'appendix.pdf' },
                  ],
                },
              },
            },
            {
              id: 'mapper_1',
              type: 'field_mapper',
              position: { x: 340, y: 120 },
              data: {
                label: 'Join 2 CSVs',
                config: {
                  inputPorts: [
                    { id: 'req', label: 'Requests', color: 'emerald' },
                    { id: 'files', label: 'Files', color: 'sky' },
                  ],
                  primaryPortId: 'req',
                  primaryKeyColumn: 'REQUEST_NO',
                  targetFields: [
                    { path: 'RequestNumber', type: 'string', required: true, included: true },
                    { path: 'Topic', type: 'string', included: true },
                    { path: 'ProjectHead._id', type: 'string', included: true },
                    { path: 'LegalSupervisors', type: 'array', itemType: 'primitive', included: true },
                    {
                      path: 'Files',
                      type: 'array',
                      itemType: 'object',
                      included: true,
                      itemFields: [
                        { path: 'Seq', type: 'string', included: true },
                        { path: 'FileName', type: 'string', included: true },
                      ],
                    },
                  ],
                  mappings: [
                    { targetPath: 'RequestNumber', sourceMode: 'column', sourceColumn: 'REQUEST_NO' },
                    { targetPath: 'Topic', sourceMode: 'column', sourceColumn: 'TOPIC' },
                    { targetPath: 'ProjectHead._id', sourceMode: 'column', sourceColumn: 'HEAD_ID' },
                    {
                      targetPath: 'LegalSupervisors',
                      sourceMode: 'column',
                      sourceColumn: 'SUPERVISORS',
                      transforms: { trim: true, caseMode: 'none', castType: 'array', lookupTable: [] },
                    },
                  ],
                  arrayMappings: [
                    {
                      targetPath: 'Files',
                      childPortId: 'files',
                      parentKeyColumn: 'REQUEST_NO',
                      childKeyColumn: 'REQUEST_NO',
                      emptyBehavior: 'empty_array',
                      itemMode: 'object',
                      itemMappings: [
                        { targetPath: 'Seq', sourceMode: 'column', sourceColumn: 'SEQ' },
                        { targetPath: 'FileName', sourceMode: 'column', sourceColumn: 'FILE_NAME' },
                      ],
                    },
                  ],
                },
              },
            },
            {
              id: 'exp_xlsx',
              type: 'export_excel',
              position: { x: 660, y: 20 },
              data: {
                label: 'Export Multi-Sheet Excel',
                config: {
                  dataSource: 'auto',
                  format: 'xlsx',
                  fileName: 'Legal_Review',
                  arrayMode: 'multi_sheet',
                  parentKeyField: 'RequestNumber',
                  preserveLeadingZeros: true,
                },
              },
            },
            {
              id: 'exp_zip',
              type: 'export_excel',
              position: { x: 660, y: 150 },
              data: {
                label: 'Export Multi-CSV ZIP',
                config: {
                  dataSource: 'upstream_items',
                  format: 'csv_zip',
                  fileName: 'Legal_Import_Bundle',
                  parentKeyField: 'RequestNumber',
                },
              },
            },
            {
              id: 'exp_csv',
              type: 'export_excel',
              position: { x: 660, y: 280 },
              data: {
                label: 'Export Flat CSV',
                config: {
                  dataSource: 'upstream_items',
                  format: 'csv',
                  fileName: 'Legal_Flat',
                  arrayMode: 'delimiter',
                  arrayDelimiter: '; ',
                },
              },
            },
          ],
          edges: [
            { id: 'e1', source: 'csv_req', target: 'mapper_1', targetHandle: 'req' },
            { id: 'e2', source: 'csv_files', target: 'mapper_1', targetHandle: 'files' },
            { id: 'e3', source: 'mapper_1', target: 'exp_xlsx' },
            { id: 'e4', source: 'mapper_1', target: 'exp_zip' },
            { id: 'e5', source: 'mapper_1', target: 'exp_csv' },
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
      itemLogs: unknown[];
      nodeRuns: Array<{ nodeId: string; output: Record<string, unknown> }>;
    } | null = null;
    for (let i = 0; i < 40; i++) {
      const r = await backend.app.inject({ method: 'GET', url: `/api/executions/${execId}` });
      detail = r.json().item;
      if (detail && detail.status !== 'running') break;
      await new Promise((res) => setTimeout(res, 60));
    }
    expect(detail?.status).toBe('completed');
    expect(detail?.itemLogs).toHaveLength(0); // Zero HTTP/DB calls!

    const xlsxOut = detail!.nodeRuns.find((n) => n.nodeId === 'exp_xlsx')?.output as {
      fileName: string;
      downloadUrl: string;
      sheets: Array<{ name: string; rowCount: number }>;
    };
    const zipOut = detail!.nodeRuns.find((n) => n.nodeId === 'exp_zip')?.output as {
      fileName: string;
      downloadUrl: string;
      sheets: Array<{ csvFileName: string; rowCount: number }>;
    };
    const csvOut = detail!.nodeRuns.find((n) => n.nodeId === 'exp_csv')?.output as {
      fileName: string;
      downloadUrl: string;
      rowCount: number;
    };

    expect(xlsxOut.fileName).toMatch(/\.xlsx$/);
    expect(xlsxOut.sheets.map((s) => s.name)).toEqual(['Legal_Review', 'Files']);
    expect(zipOut.fileName).toMatch(/\.zip$/);
    expect(zipOut.sheets.map((s) => s.csvFileName)).toEqual(['01_Legal_Import_Bundle.csv', '02_Files.csv']);
    expect(csvOut.fileName).toMatch(/\.csv$/);
    expect(csvOut.rowCount).toBe(2);

    // 1. Download & parse Multi-Sheet XLSX back with ExcelJS
    const dlXlsx = await backend.app.inject({ method: 'GET', url: xlsxOut.downloadUrl });
    expect(dlXlsx.statusCode).toBe(200);
    expect(dlXlsx.headers['content-type']).toContain('spreadsheetml.sheet');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(dlXlsx.rawPayload as unknown as ExcelJS.Buffer);
    expect(wb.worksheets.map((ws) => ws.name)).toEqual(['Legal_Review', 'Files']);
    const mainWs = wb.getWorksheet('Legal_Review')!;
    const mainHeaders = (mainWs.getRow(1).values as unknown[]).slice(1);
    const headIdCol = mainHeaders.indexOf('ProjectHead._id') + 1;
    expect(mainWs.getRow(2).getCell(headIdCol).value).toBe('01069638');
    expect(mainWs.getRow(2).getCell(headIdCol).numFmt).toBe('@');
    expect(mainWs.getRow(3).getCell(headIdCol).value).toBe('00127');
    const filesWs = wb.getWorksheet('Files')!;
    expect(filesWs.rowCount).toBe(3); // 1 header + 2 rows
    expect(filesWs.getRow(2).getCell(1).value).toBe('LGC-01');
    expect(filesWs.getRow(2).getCell(2).numFmt).toBe('@'); // 17-digit Seq protected as Text!

    // 2. Download Multi-CSV ZIP and verify PKZIP magic header & entries
    const dlZip = await backend.app.inject({ method: 'GET', url: zipOut.downloadUrl });
    expect(dlZip.statusCode).toBe(200);
    expect(dlZip.headers['content-type']).toBe('application/zip');
    expect(dlZip.rawPayload.subarray(0, 4).toString('hex')).toBe('504b0304');
    expect(dlZip.rawPayload.includes(Buffer.from('01_Legal_Import_Bundle.csv'))).toBe(true);
    expect(dlZip.rawPayload.includes(Buffer.from('02_Files.csv'))).toBe(true);

    // 3. Download Flat CSV and verify UTF-8 BOM + Thai + Delimiter join
    const dlCsv = await backend.app.inject({ method: 'GET', url: csvOut.downloadUrl });
    expect(dlCsv.statusCode).toBe(200);
    expect(dlCsv.headers['content-type']).toContain('text/csv');
    expect(dlCsv.body.startsWith('\uFEFF')).toBe(true);
    expect(dlCsv.body).toContain('ขอความเห็นสัญญา');
    expect(dlCsv.body).toContain('contract_th.docx; appendix.pdf');
    expect(dlCsv.body).toContain('Joy; Chanida');

    // 4. Security check: path traversal or foreign file query MUST be rejected with 404
    const badFile = await backend.app.inject({
      method: 'GET',
      url: `/api/executions/${execId}/export?file=..%2F.secret.key`,
    });
    expect(badFile.statusCode).toBe(404);

    // Reveal endpoint rejects foreign/traversal files (404) and non-loopback callers (403)
    const badRevealFile = await backend.app.inject({
      method: 'POST',
      url: `/api/executions/${execId}/export/reveal`,
      payload: { file: '../.secret.key' },
    });
    expect(badRevealFile.statusCode).toBe(404);

    const remoteReveal = await backend.app.inject({
      method: 'POST',
      url: `/api/executions/${execId}/export/reveal`,
      remoteAddress: '10.0.0.55',
      payload: { file: xlsxOut.fileName },
    });
    expect(remoteReveal.statusCode).toBe(403);

    await backend.app.inject({ method: 'DELETE', url: `/api/workflows/${wfId}` });
  });

  it('supports sandboxed Local Path (fileSource=local_path) multipart uploads with allowlist security, Dry-Run missing-file audit, and real binary upload', async () => {
    // 1. Prepare a local folder with Thai-named attachment + an outside secret file
    const localRoot = path.join(tempDir, 'legal-local-files');
    const ctcDir = path.join(localRoot, 'ctc');
    fs.mkdirSync(ctcDir, { recursive: true });
    const sampleFilePath = path.join(ctcDir, 'R181100419_สัญญา.doc');
    fs.writeFileSync(sampleFilePath, 'BINARY_DOC_PAYLOAD_2026', 'utf8');
    // Also place a protected filename inside root to confirm sensitive denylist
    fs.writeFileSync(path.join(localRoot, '.secret.key'), 'TOP_SECRET_DO_NOT_READ', 'utf8');
    const outsideFile = path.join(tempDir, 'outside-secret.txt');
    fs.writeFileSync(outsideFile, 'OUTSIDE_ROOT_SECRET', 'utf8');

    // 2. Reject relative & bare root paths in PUT /api/files/local-roots
    const badRel = await backend.app.inject({
      method: 'PUT',
      url: '/api/files/local-roots',
      payload: { roots: ['./relative-dir'] },
    });
    expect(badRel.statusCode).toBe(400);

    const driveRoot = path.parse(localRoot).root;
    const badDrive = await backend.app.inject({
      method: 'PUT',
      url: '/api/files/local-roots',
      payload: { roots: [driveRoot] },
    });
    expect(badDrive.statusCode).toBe(400);

    // 3. Configure Allowed Local Folder (including quoted Windows Explorer style paste)
    const putRoots = await backend.app.inject({
      method: 'PUT',
      url: '/api/files/local-roots',
      payload: { roots: [`"${localRoot}"`] },
    });
    expect(putRoots.statusCode).toBe(200);
    expect(putRoots.json().effectiveRoots.some((r: { path: string; exists: boolean }) => r.path === path.resolve(localRoot) && r.exists)).toBe(true);

    // 4. Test POST /api/files/local-check — valid relative, valid absolute, traversal blocked, outside blocked, sensitive blocked
    const chkRel = await backend.app.inject({
      method: 'POST',
      url: '/api/files/local-check',
      payload: { localPath: 'ctc/R181100419_สัญญา.doc' },
    });
    expect(chkRel.json().ok).toBe(true);
    expect(chkRel.json().exists).toBe(true);
    expect(chkRel.json().mimeType).toBe('application/msword');
    expect(chkRel.json().sizeBytes).toBe(Buffer.byteLength('BINARY_DOC_PAYLOAD_2026'));

    const chkAbs = await backend.app.inject({
      method: 'POST',
      url: '/api/files/local-check',
      payload: { localPath: sampleFilePath },
    });
    expect(chkAbs.json().ok).toBe(true);

    const chkTrav = await backend.app.inject({
      method: 'POST',
      url: '/api/files/local-check',
      payload: { localPath: '../outside-secret.txt' },
    });
    expect(chkTrav.json().ok).toBe(false);
    expect(chkTrav.json().error).toContain('Access denied');

    const chkOutside = await backend.app.inject({
      method: 'POST',
      url: '/api/files/local-check',
      payload: { localPath: outsideFile },
    });
    expect(chkOutside.json().ok).toBe(false);
    expect(chkOutside.json().error).toContain('Access denied');

    const chkSensitive = await backend.app.inject({
      method: 'POST',
      url: '/api/files/local-check',
      payload: { localPath: '.secret.key' },
    });
    expect(chkSensitive.json().ok).toBe(false);
    expect(chkSensitive.json().error).toContain('protected application file');

    // 5. Create workflow: Excel (1 existing file + 1 missing file) -> Loop -> HTTP POST multipart (local_path)
    const createWf = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: {
        name: 'Local Path Attachment Upload Test',
        defaultEnv: 'DEV',
        graph: {
          nodes: [
            {
              id: 'excel_files',
              type: 'excel_input',
              position: { x: 40, y: 100 },
              data: {
                label: 'Attachments CSV',
                config: {
                  columns: ['Path', 'RefFile', 'FileName'],
                  rows: [
                    { Path: 'ctc', RefFile: 'R181100419_สัญญา.doc', FileName: 'Clean_Contract.doc' },
                    { Path: 'ctc', RefFile: 'missing_file_999.pdf', FileName: 'Missing.pdf' },
                  ],
                },
              },
            },
            {
              id: 'loop_files',
              type: 'loop',
              position: { x: 300, y: 100 },
              data: { label: 'Loop Files', config: { concurrency: 1, delayMs: 0, continueOnError: true } },
            },
            {
              id: 'http_attach',
              type: 'http_request',
              position: { x: 560, y: 100 },
              data: {
                label: 'Upload Attachment',
                config: {
                  connectionId: DEMO_CONNECTION_ID,
                  method: 'POST',
                  path: '/api/v1/attachments',
                  bodyMode: 'multipart',
                  multipartFields: [
                    {
                      key: 'file',
                      type: 'file',
                      enabled: true,
                      fileSource: 'local_path',
                      localPath: '{{loop.item.Path}}/{{loop.item.RefFile}}',
                      fileName: '{{loop.item.FileName}}',
                    },
                  ],
                },
              },
            },
          ],
          edges: [
            { id: 'e1', source: 'excel_files', target: 'loop_files' },
            { id: 'e2', source: 'loop_files', sourceHandle: 'item', target: 'http_attach' },
          ],
        },
      },
    });
    expect(createWf.statusCode).toBe(201);
    const wfId = createWf.json().item.id as string;

    const waitExec = async (execId: string) => {
      for (let i = 0; i < 40; i++) {
        const r = await backend.app.inject({ method: 'GET', url: `/api/executions/${execId}` });
        const d = r.json().item;
        if (d.status !== 'running') return d;
        await new Promise((res) => setTimeout(res, 50));
      }
      throw new Error('Timed out waiting for execution');
    };

    // 6. Dry-Run scans disk: Row 0 succeeds (exists=true), Row 1 fails cleanly (missing file), ZERO HTTP calls
    const dryRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: wfId, env: 'DEV', mode: 'dry_run' },
    });
    expect(dryRes.statusCode).toBe(202);
    const dryDetail = await waitExec(dryRes.json().execution.id);
    expect(dryDetail.itemLogs).toHaveLength(2);
    expect(dryDetail.itemLogs[0].status).toBe('success');
    expect(dryDetail.itemLogs[0].requestBody.fields[0].exists).toBe(true);
    expect(dryDetail.itemLogs[0].requestBody.fields[0].fileName).toBe('Clean_Contract.doc');
    expect(dryDetail.itemLogs[1].status).toBe('failed');
    expect(dryDetail.itemLogs[1].errorMessage).toContain('Local file not found on disk');

    // 7. Live Run uploads real binary blob to mock /api/v1/attachments with overridden filename & MIME type
    const liveRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: wfId, env: 'DEV', mode: 'full' },
    });
    expect(liveRes.statusCode).toBe(202);
    const liveDetail = await waitExec(liveRes.json().execution.id);
    expect(liveDetail.successCount).toBe(1);
    expect(liveDetail.failedCount).toBe(1);
    expect(liveDetail.itemLogs[0].httpStatus).toBe(201);
    expect(liveDetail.itemLogs[0].responseBody.files[0]).toEqual({
      fieldname: 'file',
      filename: 'Clean_Contract.doc',
      mimetype: 'application/msword',
      size: Buffer.byteLength('BINARY_DOC_PAYLOAD_2026'),
      contentUtf8: 'BINARY_DOC_PAYLOAD_2026',
    });
    // Audit log stores compact metadata only (never raw binary buffer)
    expect(liveDetail.itemLogs[0].requestBody._multipart).toBe(true);
    expect(liveDetail.itemLogs[0].requestBody.fields[0].fileSource).toBe('local_path');

    // Reset allowed roots & cleanup workflow
    await backend.app.inject({
      method: 'PUT',
      url: '/api/files/local-roots',
      payload: { roots: [] },
    });
    await backend.app.inject({ method: 'DELETE', url: `/api/workflows/${wfId}` });
  });

  it('auto-seeds default Local Folder File Matcher custom node and matches + routes disk files cleanly', async () => {
    // 1. Verify default custom node is seeded and approved on boot
    const listRes = await backend.app.inject({ method: 'GET', url: '/api/custom-nodes' });
    expect(listRes.statusCode).toBe(200);
    const items = listRes.json().items as Array<{ id: string; name: string; reviewStatus: string }>;
    const matcher = items.find((c) => c.id === STARTER_LOCAL_FILE_MATCHER_ID);
    expect(matcher).toBeDefined();
    expect(matcher!.name).toBe('Local Folder File Matcher');
    expect(matcher!.reviewStatus).toBe('approved');

    // 2. Prepare temp folder with nested files + sensitive file that MUST be ignored
    const scanDir = path.join(tempDir, 'starter-file-matcher');
    fs.mkdirSync(path.join(scanDir, 'ctc'), { recursive: true });
    fs.mkdirSync(path.join(scanDir, 'other'), { recursive: true });
    fs.writeFileSync(path.join(scanDir, 'ctc', 'R181100419_สัญญา.doc'), 'CONTRACT_DOC', 'utf8');
    fs.writeFileSync(path.join(scanDir, 'other', 'R181100420_appendix.pdf'), 'PDF_APPENDIX', 'utf8');
    fs.writeFileSync(path.join(scanDir, '.secret.key'), 'IGNORE_ME', 'utf8');

    // 3. Test match_upstream mode with routingRulesJson
    const matchRes = await backend.app.inject({
      method: 'POST',
      url: `/api/custom-nodes/${STARTER_LOCAL_FILE_MATCHER_ID}/test`,
      payload: {
        params: {
          folderPath: `"${scanDir}"`,
          operationMode: 'match_upstream',
          matchColumn: 'REFERENCE_FILE_SERVER',
          subFolderColumn: 'path',
          matchMode: 'exact',
          recursive: true,
          onlyMatched: false,
          defaultRoute: 'Attachment_File',
          routingRulesJson: JSON.stringify([
            { keyword: 'สัญญา', route: 'Contract_Attachment' },
            { ext: '.pdf', route: 'PDF_Attachment' },
          ]),
        },
        sampleInput: [
          { REQUEST_NO: 'LGC-1', REFERENCE_FILE_SERVER: 'R181100419_สัญญา.doc', path: 'ctc' },
          { REQUEST_NO: 'LGC-2', REFERENCE_FILE_SERVER: 'R181100420_appendix.pdf', path: 'other' },
          { REQUEST_NO: 'LGC-3', REFERENCE_FILE_SERVER: 'does_not_exist.docx', path: 'ctc' },
        ],
      },
    });
    expect(matchRes.statusCode).toBe(200);
    const matchBody = matchRes.json() as {
      result: Array<{
        REQUEST_NO: string;
        matched: boolean;
        matchedRelativePath: string;
        targetRoute: string;
        matchedSizeBytes: number;
      }>;
      logs: string[];
    };
    expect(matchBody.result).toHaveLength(3);
    expect(matchBody.result[0]).toMatchObject({
      REQUEST_NO: 'LGC-1',
      matched: true,
      matchedRelativePath: 'ctc/R181100419_สัญญา.doc',
      targetRoute: 'Contract_Attachment',
    });
    expect(matchBody.result[1]).toMatchObject({
      REQUEST_NO: 'LGC-2',
      matched: true,
      matchedRelativePath: 'other/R181100420_appendix.pdf',
      targetRoute: 'PDF_Attachment',
    });
    expect(matchBody.result[2]).toMatchObject({
      REQUEST_NO: 'LGC-3',
      matched: false,
      matchedRelativePath: '',
      targetRoute: 'Attachment_File',
    });

    // 4. Test list_folder_only mode (protected .secret.key MUST NOT be listed)
    const listModeRes = await backend.app.inject({
      method: 'POST',
      url: `/api/custom-nodes/${STARTER_LOCAL_FILE_MATCHER_ID}/test`,
      payload: {
        params: {
          folderPath: scanDir,
          operationMode: 'list_folder_only',
          recursive: true,
          defaultRoute: 'Attachment_File',
          routingRulesJson: JSON.stringify([{ ext: '.pdf', route: 'PDF_Only' }]),
        },
        sampleInput: [],
      },
    });
    expect(listModeRes.statusCode).toBe(200);
    const listed = listModeRes.json().result as Array<{ fileName: string; targetRoute: string }>;
    expect(listed).toHaveLength(2);
    expect(listed.some((f) => f.fileName === '.secret.key')).toBe(false);
    expect(listed.find((f) => f.fileName === 'R181100420_appendix.pdf')?.targetRoute).toBe('PDF_Only');
  });

  it('supports API Wiki Bookshelves (Starter Shelf, DevTools cURL secret masking, MCP AI Draft + Revisions/Revert, Workflow Usages, and Secret-Safe Export/Import)', async () => {
    const settingsRes = await backend.app.inject({ method: 'GET', url: '/api/mcp/settings' });
    const mcpToken = settingsRes.json().token as string;
    const callMcp = async (method: string, params?: Record<string, unknown>) =>
      backend.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: `Bearer ${mcpToken}` },
        payload: { jsonrpc: '2.0', id: Date.now(), method, params },
      });

    // 1. Starter Wiki Shelf should be auto-seeded on boot
    const shelvesRes = await backend.app.inject({ method: 'GET', url: '/api/wiki/shelves' });
    expect(shelvesRes.statusCode).toBe(200);
    const starterShelves = shelvesRes.json().items as Array<{ id: string; name: string; pageCount: number }>;
    const demoShelf = starterShelves.find((s) => s.name.includes('Mock Enterprise API'));
    expect(demoShelf).toBeDefined();
    expect(demoShelf!.pageCount).toBeGreaterThanOrEqual(4);

    // 2. Verify all 7 new MCP Wiki & Comments tools are exposed (and NO wiki delete tool!)
    const listToolsRes = await callMcp('tools/list');
    const toolNames = (listToolsRes.json().result.tools as Array<{ name: string }>).map((t) => t.name);
    expect(toolNames).toEqual(
      expect.arrayContaining([
        'list_wiki_shelves',
        'create_wiki_shelf',
        'search_wiki_pages',
        'get_wiki_page',
        'create_or_update_wiki_page',
        'list_node_comments',
        'add_node_comment',
      ])
    );
    expect(toolNames.some((n) => n.includes('delete_wiki'))).toBe(false);

    // 3. Agent creates a dedicated vendor shelf ("Kissflow API") via MCP
    const createShelfMcp = await callMcp('tools/call', {
      name: 'create_wiki_shelf',
      arguments: {
        name: 'Kissflow API',
        description: 'Kissflow official + reverse-engineered Network Tab endpoints',
        color: 'amber',
        overviewNotes: 'Requires X-Access-Key-Id + X-Access-Key-Secret headers.',
      },
    });
    expect(createShelfMcp.json().result.isError).toBe(false);
    const kfShelf = JSON.parse(createShelfMcp.json().result.content[0].text).shelf as {
      id: string;
      name: string;
    };
    expect(kfShelf.name).toBe('Kissflow API');

    // 4. Agent creates an undocumented endpoint via MCP using rawDevToolsSnippet with a secret token
    const createPageMcp = await callMcp('tools/call', {
      name: 'create_or_update_wiki_page',
      arguments: {
        shelfId: kfShelf.id,
        title: 'Approve PO Item (Internal Network API)',
        section: 'Process',
        tags: ['kissflow', 'po', 'network-capture'],
        rawDevToolsSnippet: `curl 'https://app.kissflow.com/process/2/Ac123/admin/PO/item/approve?notify=true' -X POST -H 'Authorization: Bearer kf-super-secret-jwt-999' -H 'Content-Type: application/json' --data-raw '{"ItemId":"PO-001","Action":"Approve"}'`,
        content: 'Undocumented endpoint discovered via Chrome DevTools Network Tab.',
      },
    });
    expect(createPageMcp.json().result.isError).toBe(false);
    const createdPageRes = JSON.parse(createPageMcp.json().result.content[0].text) as {
      page: {
        id: string;
        verificationStatus: string;
        source: string;
        httpMethod: string;
        path: string;
        requiredHeaders: Array<{ key: string; sampleValue: string }>;
      };
      redactedHeaders: string[];
    };
    expect(createdPageRes.page.verificationStatus).toBe('ai_draft');
    expect(createdPageRes.page.source).toBe('network_capture');
    expect(createdPageRes.page.httpMethod).toBe('POST');
    expect(createdPageRes.page.path).toBe('/process/2/Ac123/admin/PO/item/approve');
    expect(JSON.stringify(createdPageRes.page)).not.toContain('kf-super-secret-jwt-999');

    // 5. Immediately searchable by Agent via search_wiki_pages & readable via get_wiki_page
    const searchMcp = await callMcp('tools/call', {
      name: 'search_wiki_pages',
      arguments: { shelfId: kfShelf.id, query: 'Approve PO' },
    });
    const searchBody = JSON.parse(searchMcp.json().result.content[0].text) as {
      items: Array<{ id: string; verificationStatus: string }>;
    };
    expect(searchBody.items.some((p) => p.id === createdPageRes.page.id)).toBe(true);

    // 6. Human verifies the AI Draft page
    const verifyRes = await backend.app.inject({
      method: 'POST',
      url: `/api/wiki/pages/${createdPageRes.page.id}/verify`,
    });
    expect(verifyRes.statusCode).toBe(200);
    expect(verifyRes.json().item.verificationStatus).toBe('verified');

    // 7. Agent updates the verified page -> status becomes updated_by_ai & previous snapshot saved in revisions!
    const updatePageMcp = await callMcp('tools/call', {
      name: 'create_or_update_wiki_page',
      arguments: {
        id: createdPageRes.page.id,
        content: 'Updated by AI: Also requires `_version` field in payload.',
        changeSummary: 'Added _version gotcha found during DEV test',
      },
    });
    expect(updatePageMcp.json().result.isError).toBe(false);
    const updatedPage = JSON.parse(updatePageMcp.json().result.content[0].text).page as {
      verificationStatus: string;
      content: string;
    };
    expect(updatedPage.verificationStatus).toBe('updated_by_ai');
    expect(updatedPage.content).toContain('_version');

    const revRes = await backend.app.inject({
      method: 'GET',
      url: `/api/wiki/pages/${createdPageRes.page.id}/revisions`,
    });
    expect(revRes.statusCode).toBe(200);
    const revisions = revRes.json().items as Array<{ id: string; revisionNumber: number; authorType: string }>;
    expect(revisions.length).toBe(1);
    expect(revisions[0].authorType).toBe('agent');

    // 8. Human reverts back to Rev #1
    const revertRes = await backend.app.inject({
      method: 'POST',
      url: `/api/wiki/pages/${createdPageRes.page.id}/revert/${revisions[0].id}`,
    });
    expect(revertRes.statusCode).toBe(200);
    expect(revertRes.json().item.verificationStatus).toBe('verified');
    expect(revertRes.json().item.content).toContain('Chrome DevTools Network Tab');

    // 9. Workflow Usage Reverse Lookup (http_request node linked via wikiPageId)
    const wfCreate = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: {
        name: 'Kissflow PO Approval Flow',
        defaultEnv: 'DEV',
        graph: {
          nodes: [
            {
              id: 'http_kf_approve',
              type: 'http_request',
              position: { x: 100, y: 100 },
              data: {
                label: 'Approve PO',
                note: 'Calls internal Kissflow approve API',
                showNoteOnCanvas: true,
                config: {
                  wikiPageId: createdPageRes.page.id,
                  method: 'POST',
                  path: '/process/2/Ac123/admin/PO/item/approve',
                },
              },
            },
          ],
          edges: [],
        },
      },
    });
    expect(wfCreate.statusCode).toBe(201);
    const wfId = wfCreate.json().item.id as string;

    const pageDetailRes = await backend.app.inject({
      method: 'GET',
      url: `/api/wiki/pages/${createdPageRes.page.id}`,
    });
    expect(pageDetailRes.statusCode).toBe(200);
    const usages = pageDetailRes.json().item.usages as Array<{
      workflowId: string;
      nodeId: string;
      matchType: string;
    }>;
    expect(usages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          workflowId: wfId,
          nodeId: 'http_kf_approve',
          matchType: 'linked',
        }),
      ])
    );

    // 10. Secret-safe Export & Import (.wiki.json)
    const expRes = await backend.app.inject({
      method: 'GET',
      url: `/api/wiki/export?shelfId=${kfShelf.id}`,
    });
    expect(expRes.statusCode).toBe(200);
    const bundle = expRes.json() as { schemaVersion: string; shelves: Array<{ name: string; pages: unknown[] }> };
    expect(bundle.schemaVersion).toBe('1.0');
    expect(bundle.shelves).toHaveLength(1);
    expect(JSON.stringify(bundle)).not.toContain('kf-super-secret-jwt-999');

    // Delete shelf and re-import from bundle
    const delShelfRes = await backend.app.inject({
      method: 'DELETE',
      url: `/api/wiki/shelves/${kfShelf.id}`,
    });
    expect(delShelfRes.statusCode).toBe(200);

    const impRes = await backend.app.inject({
      method: 'POST',
      url: '/api/wiki/import',
      payload: { bundle, overwriteExistingPages: false },
    });
    expect(impRes.statusCode).toBe(201);
    expect(impRes.json().createdShelves).toBe(1);
    expect(impRes.json().createdPages).toBe(1);

    // Cleanup workflow
    await backend.app.inject({ method: 'DELETE', url: `/api/workflows/${wfId}` });
  });

  it('supports Hybrid Node Notes + Threaded Comments on Locked/Approved workflows, MCP add_node_comment without invalidating PROD approval, and Export/Import roundtrip', async () => {
    const settingsRes = await backend.app.inject({ method: 'GET', url: '/api/mcp/settings' });
    const mcpToken = settingsRes.json().token as string;
    const callMcp = async (method: string, params?: Record<string, unknown>) =>
      backend.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: `Bearer ${mcpToken}` },
        payload: { jsonrpc: '2.0', id: Date.now(), method, params },
      });

    // 1. Create a LOCKED and PROD-APPROVED workflow with Node Note inside graphJson
    const wfCreate = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: {
        name: 'Locked PROD Payment Sync',
        defaultEnv: 'PROD',
        isLocked: true,
        reviewStatus: 'approved',
        graph: {
          nodes: [
            {
              id: 'http_sync',
              type: 'http_request',
              position: { x: 80, y: 80 },
              data: {
                label: 'Sync Payment',
                note: 'ห้ามเปลี่ยนจาก PATCH เป็น PUT เพราะจะล้างข้อมูลฟิลด์อื่นหายหมด',
                showNoteOnCanvas: true,
                config: {
                  method: 'PATCH',
                  path: '/api/v1/payments/{{input.id}}',
                },
              },
            },
          ],
          edges: [],
        },
      },
    });
    expect(wfCreate.statusCode).toBe(201);
    const wfId = wfCreate.json().item.id as string;

    // 2. Human adds comment on the LOCKED workflow -> works immediately without unlocking!
    const postCommentRes = await backend.app.inject({
      method: 'POST',
      url: `/api/workflows/${wfId}/comments`,
      payload: {
        nodeId: 'http_sync',
        body: 'ตรวจสอบล่าสุด 29/11 — ใช้งานได้ปกติบน PROD',
        pinned: true,
      },
    });
    expect(postCommentRes.statusCode).toBe(201);
    const humanCommentId = postCommentRes.json().item.id as string;

    // 3. AI Agent posts comment via MCP add_node_comment -> MUST NOT reset reviewStatus!
    const mcpCommentRes = await callMcp('tools/call', {
      name: 'add_node_comment',
      arguments: {
        workflowId: wfId,
        nodeId: 'http_sync',
        body: 'AI verified DEV endpoint returns 429 after 60 req/min; keep wait=200ms.',
        pinned: false,
      },
    });
    expect(mcpCommentRes.json().result.isError).toBe(false);
    const agentComment = JSON.parse(mcpCommentRes.json().result.content[0].text).comment as {
      id: string;
      authorType: string;
    };
    expect(agentComment.authorType).toBe('agent');

    // Confirm workflow stays approved & locked!
    const wfAfter = await backend.app.inject({ method: 'GET', url: `/api/workflows/${wfId}` });
    expect(wfAfter.json().item.reviewStatus).toBe('approved');
    expect(wfAfter.json().item.isLocked).toBe(true);

    // 4. MCP get_workflow includes BOTH node.data.note AND grouped nodeComments!
    const getWfMcp = await callMcp('tools/call', {
      name: 'get_workflow',
      arguments: { id: wfId },
    });
    const mcpWf = JSON.parse(getWfMcp.json().result.content[0].text) as {
      graph: { nodes: Array<{ id: string; data: { note?: string; showNoteOnCanvas?: boolean } }> };
      nodeComments: Record<string, Array<{ authorType: string; body: string }>>;
    };
    expect(mcpWf.graph.nodes[0].data.note).toContain('ห้ามเปลี่ยนจาก PATCH เป็น PUT');
    expect(mcpWf.graph.nodes[0].data.showNoteOnCanvas).toBe(true);
    expect(mcpWf.nodeComments['http_sync']).toHaveLength(2);
    expect(mcpWf.nodeComments['http_sync'].some((c) => c.authorType === 'agent')).toBe(true);

    // 5. Resolve human comment via PATCH & check summary counts
    const patchRes = await backend.app.inject({
      method: 'PATCH',
      url: `/api/workflows/${wfId}/comments/${humanCommentId}`,
      payload: { resolved: true },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().item.resolved).toBe(true);

    const listCmtRes = await backend.app.inject({
      method: 'GET',
      url: `/api/workflows/${wfId}/comments`,
    });
    expect(listCmtRes.json().summaryByNode['http_sync'].total).toBe(2);
    expect(listCmtRes.json().summaryByNode['http_sync'].unresolved).toBe(1);

    // 6. Export & Import .workflow.json preserves BOTH node.data.note AND nodeComments!
    const expWfRes = await backend.app.inject({
      method: 'GET',
      url: `/api/workflows/${wfId}/export`,
    });
    expect(expWfRes.statusCode).toBe(200);
    const wfBundle = expWfRes.json() as { nodeComments: Array<{ nodeId: string; body: string }> };
    expect(wfBundle.nodeComments).toHaveLength(2);

    const impWfRes = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows/import',
      payload: { bundle: wfBundle, nameOverride: 'Imported Copy With Comments' },
    });
    expect(impWfRes.statusCode).toBe(201);
    const importedWfId = impWfRes.json().item.id as string;
    expect(impWfRes.json().importedCommentsCount).toBe(2);

    const importedCmtsRes = await backend.app.inject({
      method: 'GET',
      url: `/api/workflows/${importedWfId}/comments`,
    });
    expect(importedCmtsRes.json().items).toHaveLength(2);

    // Cleanup
    await backend.app.inject({ method: 'DELETE', url: `/api/workflows/${wfId}` });
    await backend.app.inject({ method: 'DELETE', url: `/api/workflows/${importedWfId}` });
  });

  it('supports Wiki Markdown (.md) Auto-Mirror to disk, Pull from hand-edited & new .md files, and Markdown .zip export', async () => {
    // 1. Check MD sync settings (isolated inside tempDir for tests)
    const cfgRes = await backend.app.inject({ method: 'GET', url: '/api/wiki/md-sync/settings' });
    expect(cfgRes.statusCode).toBe(200);
    const mdDir = cfgRes.json().settings.resolvedDir as string;
    expect(mdDir.startsWith(tempDir)).toBe(true);

    // 2. Push DB -> .md folder
    const pushRes = await backend.app.inject({ method: 'POST', url: '/api/wiki/md-sync/push' });
    expect(pushRes.statusCode).toBe(200);
    expect(pushRes.json().writtenCount).toBeGreaterThanOrEqual(5); // INDEX.md + _shelf.md + 4 starter pages
    expect(fs.existsSync(path.join(mdDir, 'INDEX.md'))).toBe(true);

    // 3. Drop a brand-new hand-written vendor folder & .md file with a raw secret header -> Pull .md -> DB
    const customShelfDir = path.join(mdDir, 'custom-erp-api', 'orders');
    fs.mkdirSync(customShelfDir, { recursive: true });
    fs.writeFileSync(
      path.join(customShelfDir, 'cancel-order.md'),
      [
        '---',
        'title: "Cancel ERP Order"',
        'section: "Orders"',
        'pageType: "endpoint"',
        'source: "network_capture"',
        'httpMethod: "POST"',
        'path: "/erp/v2/orders/{{input.orderId}}/cancel"',
        'tags: ["erp", "cancel"]',
        '---',
        '',
        '# Cancel ERP Order',
        '',
        '## Notes & Gotchas',
        '',
        'ต้องส่ง `reason` ทุกครั้งและ **ห้าม** ยิงซ้ำเกิน 1 รอบ',
        '',
        '## Headers',
        '',
        '| Key | Required | Sample | Description |',
        '| :--- | :---: | :--- | :--- |',
        '| `Authorization` | yes | `Bearer live-secret-erp-token` | Auth header |',
        '',
        '## Request Sample JSON',
        '',
        '```json',
        '{ "reason": "Customer requested" }',
        '```',
      ].join('\n'),
      'utf8'
    );

    const pullRes = await backend.app.inject({ method: 'POST', url: '/api/wiki/md-sync/pull' });
    expect(pullRes.statusCode).toBe(200);
    const pullBody = pullRes.json() as {
      createdShelves: number;
      createdPages: number;
      updatedPages: number;
      errors: string[];
    };
    expect(pullBody.errors).toEqual([]);
    expect(pullBody.createdShelves).toBe(1);
    expect(pullBody.createdPages).toBe(1);

    // Verify imported page exists in DB AND raw secret was auto-masked!
    const pagesRes = await backend.app.inject({
      method: 'GET',
      url: '/api/wiki/pages?q=Cancel%20ERP%20Order',
    });
    const found = (pagesRes.json().items as Array<{ id: string; path: string }>)[0];
    expect(found).toBeDefined();
    expect(found.path).toBe('/erp/v2/orders/{{input.orderId}}/cancel');

    const fullPageRes = await backend.app.inject({ method: 'GET', url: `/api/wiki/pages/${found.id}` });
    const fullPage = fullPageRes.json().item as {
      content: string;
      requiredHeaders: Array<{ key: string; sampleValue: string }>;
    };
    expect(fullPage.content).toContain('**ห้าม**');
    expect(fullPage.requiredHeaders[0].sampleValue).toBe('Bearer <REDACTED_SECRET>');
    expect(JSON.stringify(fullPage)).not.toContain('live-secret-erp-token');

    // 4. Re-pulling unchanged files creates 0 spurious updates
    const pullAgain = await backend.app.inject({ method: 'POST', url: '/api/wiki/md-sync/pull' });
    expect(pullAgain.statusCode).toBe(200);
    expect(pullAgain.json().updatedPages).toBe(0);
    expect(pullAgain.json().createdPages).toBe(0);

    // 5. Export Markdown .zip returns a valid PKZIP archive
    const zipRes = await backend.app.inject({ method: 'GET', url: '/api/wiki/export-md' });
    expect(zipRes.statusCode).toBe(200);
    expect(zipRes.headers['content-type']).toContain('application/zip');
    expect(zipRes.rawPayload.subarray(0, 2).toString('ascii')).toBe('PK');
  });

  it('enforces read-only in-memory SQLite sandbox isolation, timeouts, and row limits for sql_query', async () => {
    const sampleTables = [
      {
        portId: 'p_req',
        alias: 'requests',
        label: 'Requests',
        columns: ['reference_id', 'title'],
        rows: [
          { reference_id: '00127', title: 'Old Access Request' },
        ],
      },
    ];

    // 1. Legitimate SELECT using scalar REPLACE() and preserving leading-zero TEXT key works cleanly
    const okRes = await runSandboxedSqlQuery({
      sql: `SELECT reference_id AS referenceId, REPLACE(title, 'Old', 'New') AS title FROM requests`,
      tables: sampleTables,
    });
    expect(okRes.items).toEqual([{ referenceId: '00127', title: 'New Access Request' }]);

    // 2. Write/DDL/PRAGMA/ATTACH/catalog/multi-statement/app-DB access MUST all fail
    const blockedQueries = [
      `INSERT INTO requests VALUES ('999', 'Injected')`,
      `UPDATE requests SET title = 'Hacked'`,
      `DELETE FROM requests`,
      `DROP TABLE requests`,
      `ATTACH DATABASE ':memory:' AS evil`,
      `PRAGMA table_info(requests)`,
      `SELECT * FROM sqlite_master`,
      `SELECT 1; DROP TABLE requests`,
      `SELECT load_extension('evil.so')`,
      `SELECT * FROM workflows`, // App SQLite DB table must NOT exist in isolated :memory: DB
    ];
    for (const badSql of blockedQueries) {
      await expect(
        runSandboxedSqlQuery({ sql: badSql, tables: sampleTables })
      ).rejects.toThrow();
    }

    // 3. Infinite recursive CTE hits timeout cleanly
    await expect(
      runSandboxedSqlQuery({
        sql: `WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM cnt) SELECT COUNT(*) AS total FROM cnt`,
        tables: sampleTables,
        timeoutMs: 600,
      })
    ).rejects.toThrow(/timed out/i);

    // 4. Max row limit protects against runaway output
    await expect(
      runSandboxedSqlQuery({
        sql: `WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM cnt WHERE x < 200) SELECT x FROM cnt`,
        tables: sampleTables,
        maxRows: 25,
      })
    ).rejects.toThrow(/maximum output row limit/i);
  });

  it('assembles 5-CSV migration payloads via SQL Query matching Visual Mapping, previews with 0 HTTP calls, and preserves real JSON arrays through Field Mapper -> Loop -> HTTP', async () => {
    const { applyMultiTableFieldMappings, FieldMapperConfigSchema } = await import('@api-ops/shared');

    const requestsRows = [
      { reference_id: 'REF-001', title: 'Access request' },
      { reference_id: '00127', title: 'Zero-padded request' },
      { reference_id: 'REF-EMPTY', title: 'Request without children' },
    ];
    const recipientsRows = [
      { reference_id: 'REF-001', name: 'A', email: 'a@example.com' },
      { reference_id: 'REF-001', name: 'B', email: 'b@example.com' },
      { reference_id: 'REF-001', name: 'C', email: 'c@example.com' },
      { reference_id: '00127', name: 'LeadZero', email: 'lz@example.com' },
      { reference_id: 'REF-ORPHAN', name: 'Ghost', email: 'ghost@example.com' },
    ];
    const attachmentsRows = [
      { reference_id: 'REF-001', file_name: 'request.pdf' },
      { reference_id: 'REF-001', file_name: 'approval.pdf' },
      { reference_id: '00127', file_name: 'id_00127.pdf' },
    ];
    const approversRows = [
      { reference_id: 'REF-001', approver: 'Mgr1', level: '1' },
      { reference_id: 'REF-001', approver: 'Dir2', level: '2' },
    ];
    const tagsRows = [
      { reference_id: 'REF-001', tag: 'urgent' },
      { reference_id: 'REF-001', tag: 'security' },
      { reference_id: '00127', tag: 'legacy' },
    ];

    const sqlText = `
      WITH rec AS (
        SELECT
          TRIM(reference_id) AS ref_key,
          json_group_array(json_object('name', name, 'email', email)) AS recipients
        FROM recipients
        WHERE TRIM(COALESCE(reference_id, '')) <> ''
        GROUP BY TRIM(reference_id)
      ),
      att AS (
        SELECT
          TRIM(reference_id) AS ref_key,
          json_group_array(json_object('fileName', file_name)) AS attachments
        FROM attachments
        WHERE TRIM(COALESCE(reference_id, '')) <> ''
        GROUP BY TRIM(reference_id)
      ),
      appv AS (
        SELECT
          TRIM(reference_id) AS ref_key,
          json_group_array(json_object('approver', approver, 'level', level)) AS approvers
        FROM approvers
        WHERE TRIM(COALESCE(reference_id, '')) <> ''
        GROUP BY TRIM(reference_id)
      ),
      tg AS (
        SELECT
          TRIM(reference_id) AS ref_key,
          json_group_array(tag) AS tags
        FROM tags
        WHERE TRIM(COALESCE(reference_id, '')) <> ''
        GROUP BY TRIM(reference_id)
      )
      SELECT
        r.reference_id AS referenceId,
        r.title AS title,
        COALESCE(rec.recipients, json('[]')) AS recipients,
        COALESCE(att.attachments, json('[]')) AS attachments,
        COALESCE(appv.approvers, json('[]')) AS approvers,
        COALESCE(tg.tags, json('[]')) AS tags
      FROM requests r
      LEFT JOIN rec ON rec.ref_key = TRIM(r.reference_id)
      LEFT JOIN att ON att.ref_key = TRIM(r.reference_id)
      LEFT JOIN appv ON appv.ref_key = TRIM(r.reference_id)
      LEFT JOIN tg ON tg.ref_key = TRIM(r.reference_id)
    `;

    // 1. Compare Visual Mapping (Field Mapper) vs SQL Query on identical 5-CSV inputs
    const visualCfg = FieldMapperConfigSchema.parse({
      inputPorts: [
        { id: 'p_req', label: 'Requests', color: 'emerald' },
        { id: 'p_rec', label: 'Recipients', color: 'violet' },
        { id: 'p_att', label: 'Attachments', color: 'sky' },
        { id: 'p_appv', label: 'Approvers', color: 'amber' },
        { id: 'p_tags', label: 'Tags', color: 'cyan' },
      ],
      primaryPortId: 'p_req',
      primaryKeyColumn: 'reference_id',
      targetFields: [
        { path: 'referenceId', type: 'string', required: true, included: true },
        { path: 'title', type: 'string', required: true, included: true },
        {
          path: 'recipients',
          type: 'array',
          included: true,
          itemType: 'object',
          itemFields: [
            { path: 'name', type: 'string', included: true },
            { path: 'email', type: 'string', included: true },
          ],
        },
        {
          path: 'attachments',
          type: 'array',
          included: true,
          itemType: 'object',
          itemFields: [{ path: 'fileName', type: 'string', included: true }],
        },
        {
          path: 'approvers',
          type: 'array',
          included: true,
          itemType: 'object',
          itemFields: [
            { path: 'approver', type: 'string', included: true },
            { path: 'level', type: 'string', included: true },
          ],
        },
        { path: 'tags', type: 'array', included: true, itemType: 'primitive' },
      ],
      mappings: [
        { targetPath: 'referenceId', sourceMode: 'column', sourceColumn: 'reference_id' },
        { targetPath: 'title', sourceMode: 'column', sourceColumn: 'title' },
      ],
      arrayMappings: [
        {
          targetPath: 'recipients',
          childPortId: 'p_rec',
          parentKeyColumn: 'reference_id',
          childKeyColumn: 'reference_id',
          emptyBehavior: 'empty_array',
          itemMode: 'object',
          itemMappings: [
            { targetPath: 'name', sourceMode: 'column', sourceColumn: 'name' },
            { targetPath: 'email', sourceMode: 'column', sourceColumn: 'email' },
          ],
        },
        {
          targetPath: 'attachments',
          childPortId: 'p_att',
          parentKeyColumn: 'reference_id',
          childKeyColumn: 'reference_id',
          emptyBehavior: 'empty_array',
          itemMode: 'object',
          itemMappings: [{ targetPath: 'fileName', sourceMode: 'column', sourceColumn: 'file_name' }],
        },
        {
          targetPath: 'approvers',
          childPortId: 'p_appv',
          parentKeyColumn: 'reference_id',
          childKeyColumn: 'reference_id',
          emptyBehavior: 'empty_array',
          itemMode: 'object',
          itemMappings: [
            { targetPath: 'approver', sourceMode: 'column', sourceColumn: 'approver' },
            { targetPath: 'level', sourceMode: 'column', sourceColumn: 'level' },
          ],
        },
        {
          targetPath: 'tags',
          childPortId: 'p_tags',
          parentKeyColumn: 'reference_id',
          childKeyColumn: 'reference_id',
          emptyBehavior: 'empty_array',
          itemMode: 'primitive',
          primitiveRule: { targetPath: 'value', sourceMode: 'column', sourceColumn: 'tag' },
        },
      ],
    });

    const visualOut = applyMultiTableFieldMappings(
      {
        p_req: { portId: 'p_req', label: 'Requests', columns: ['reference_id', 'title'], rows: requestsRows },
        p_rec: { portId: 'p_rec', label: 'Recipients', columns: ['reference_id', 'name', 'email'], rows: recipientsRows },
        p_att: { portId: 'p_att', label: 'Attachments', columns: ['reference_id', 'file_name'], rows: attachmentsRows },
        p_appv: { portId: 'p_appv', label: 'Approvers', columns: ['reference_id', 'approver', 'level'], rows: approversRows },
        p_tags: { portId: 'p_tags', label: 'Tags', columns: ['reference_id', 'tag'], rows: tagsRows },
      },
      visualCfg
    );

    const beforeHttpCount = mockMigrationPayloads.length;

    // 2. Preview via POST /api/sql/preview (zero HTTP calls!)
    const previewRes = await backend.app.inject({
      method: 'POST',
      url: '/api/sql/preview',
      payload: {
        dialect: 'sqlite',
        sql: sqlText,
        primaryPortId: 'p_req',
        primaryKeyColumn: 'reference_id',
        tables: [
          { portId: 'p_req', alias: 'requests', label: 'Requests', columns: ['reference_id', 'title'], rows: requestsRows },
          { portId: 'p_rec', alias: 'recipients', label: 'Recipients', columns: ['reference_id', 'name', 'email'], rows: recipientsRows, joinKeyColumn: 'reference_id' },
          { portId: 'p_att', alias: 'attachments', label: 'Attachments', columns: ['reference_id', 'file_name'], rows: attachmentsRows, joinKeyColumn: 'reference_id' },
          { portId: 'p_appv', alias: 'approvers', label: 'Approvers', columns: ['reference_id', 'approver', 'level'], rows: approversRows, joinKeyColumn: 'reference_id' },
          { portId: 'p_tags', alias: 'tags', label: 'Tags', columns: ['reference_id', 'tag'], rows: tagsRows, joinKeyColumn: 'reference_id' },
        ],
      },
    });
    expect(previewRes.statusCode).toBe(200);
    const previewBody = previewRes.json() as {
      items: Array<Record<string, unknown>>;
      totalCount: number;
      availableReferenceIds: string[];
      diagnostics: {
        payloadCount: number;
        orphanChildRows: Array<{ key: string }>;
        parentsWithoutChildren: Array<{ key: string; targetPath: string }>;
      };
    };

    // Exact parity between Visual Mapping and SQL Query for all 3 payloads (including REF-001 3+2, 00127, and REF-EMPTY [])!
    expect(previewBody.totalCount).toBe(3);
    expect(previewBody.items).toEqual(visualOut.items);
    expect(previewBody.items[0].recipients).toHaveLength(3);
    expect(previewBody.items[0].attachments).toHaveLength(2);
    expect(previewBody.items[1].referenceId).toBe('00127');
    expect(previewBody.items[2].recipients).toEqual([]);
    expect(previewBody.items[2].attachments).toEqual([]);
    expect(previewBody.diagnostics.orphanChildRows.map((o) => o.key)).toEqual(['REF-ORPHAN']);
    expect(previewBody.diagnostics.parentsWithoutChildren.some((p) => p.key === 'REF-EMPTY')).toBe(true);
    expect(mockMigrationPayloads.length).toBe(beforeHttpCount); // 0 HTTP requests during preview

    // 3. Build full 5-CSV workflow: 5 excel_inputs -> sql_query -> field_mapper -> loop -> http_request
    const createWf = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: {
        name: '5-CSV SQL Query -> Field Mapper -> HTTP Migration',
        graph: {
          nodes: [
            { id: 'ex_req', type: 'excel_input', position: { x: 0, y: 0 }, data: { label: 'Requests', config: { columns: ['reference_id', 'title'], rows: requestsRows } } },
            { id: 'ex_rec', type: 'excel_input', position: { x: 0, y: 120 }, data: { label: 'Recipients', config: { columns: ['reference_id', 'name', 'email'], rows: recipientsRows } } },
            { id: 'ex_att', type: 'excel_input', position: { x: 0, y: 240 }, data: { label: 'Attachments', config: { columns: ['reference_id', 'file_name'], rows: attachmentsRows } } },
            { id: 'ex_appv', type: 'excel_input', position: { x: 0, y: 360 }, data: { label: 'Approvers', config: { columns: ['reference_id', 'approver', 'level'], rows: approversRows } } },
            { id: 'ex_tags', type: 'excel_input', position: { x: 0, y: 480 }, data: { label: 'Tags', config: { columns: ['reference_id', 'tag'], rows: tagsRows } } },
            {
              id: 'sql_join',
              type: 'sql_query',
              position: { x: 320, y: 200 },
              data: {
                label: 'Join 5 CSVs SQL',
                config: {
                  dialect: 'sqlite',
                  inputPorts: [
                    { id: 'p_req', alias: 'requests', label: 'Requests', color: 'emerald' },
                    { id: 'p_rec', alias: 'recipients', label: 'Recipients', color: 'cyan', joinKeyColumn: 'reference_id' },
                    { id: 'p_att', alias: 'attachments', label: 'Attachments', color: 'sky', joinKeyColumn: 'reference_id' },
                    { id: 'p_appv', alias: 'approvers', label: 'Approvers', color: 'amber', joinKeyColumn: 'reference_id' },
                    { id: 'p_tags', alias: 'tags', label: 'Tags', color: 'violet', joinKeyColumn: 'reference_id' },
                  ],
                  primaryPortId: 'p_req',
                  primaryKeyColumn: 'reference_id',
                  failOnKeyErrors: true,
                  failOnOrphanChildRows: false,
                  parseJsonColumns: true,
                  omitNullFields: false,
                  sql: sqlText,
                },
              },
            },
            {
              id: 'fm_shape',
              type: 'field_mapper',
              position: { x: 640, y: 200 },
              data: {
                label: 'Shape Final Payload',
                config: {
                  targetFields: [
                    { path: 'referenceId', type: 'string', required: true, included: true },
                    { path: 'title', type: 'string', required: true, included: true },
                    { path: 'recipients', type: 'array', included: true },
                    { path: 'attachments', type: 'array', included: true },
                    { path: 'approvers', type: 'array', included: true },
                    { path: 'tags', type: 'array', included: true },
                  ],
                  mappings: [
                    { targetPath: 'referenceId', sourceMode: 'column', sourceColumn: 'referenceId', transforms: { trim: true, caseMode: 'none', castType: 'string', lookupTable: [] } },
                    { targetPath: 'title', sourceMode: 'column', sourceColumn: 'title', transforms: { trim: true, caseMode: 'none', castType: 'none', lookupTable: [] } },
                    { targetPath: 'recipients', sourceMode: 'column', sourceColumn: 'recipients', transforms: { trim: false, caseMode: 'none', castType: 'array', lookupTable: [] } },
                    { targetPath: 'attachments', sourceMode: 'column', sourceColumn: 'attachments', transforms: { trim: false, caseMode: 'none', castType: 'array', lookupTable: [] } },
                    { targetPath: 'approvers', sourceMode: 'column', sourceColumn: 'approvers', transforms: { trim: false, caseMode: 'none', castType: 'json', lookupTable: [] } },
                    { targetPath: 'tags', sourceMode: 'column', sourceColumn: 'tags', transforms: { trim: false, caseMode: 'none', castType: 'none', lookupTable: [] } },
                  ],
                },
              },
            },
            { id: 'loop_mig', type: 'loop', position: { x: 940, y: 200 }, data: { label: 'Loop Payloads', config: { sourceExpression: '', concurrency: 1, delayMs: 0, continueOnError: true } } },
            {
              id: 'http_mig',
              type: 'http_request',
              position: { x: 1220, y: 200 },
              data: {
                label: 'POST Migration',
                config: {
                  connectionId: DEMO_CONNECTION_ID,
                  method: 'POST',
                  path: '/api/v1/migration/requests',
                  bodyMode: 'mapped',
                  bodyExpression: '{{input}}',
                },
              },
            },
          ],
          edges: [
            { id: 'es1', source: 'ex_req', target: 'sql_join', targetHandle: 'p_req' },
            { id: 'es2', source: 'ex_rec', target: 'sql_join', targetHandle: 'p_rec' },
            { id: 'es3', source: 'ex_att', target: 'sql_join', targetHandle: 'p_att' },
            { id: 'es4', source: 'ex_appv', target: 'sql_join', targetHandle: 'p_appv' },
            { id: 'es5', source: 'ex_tags', target: 'sql_join', targetHandle: 'p_tags' },
            { id: 'es6', source: 'sql_join', target: 'fm_shape' },
            { id: 'es7', source: 'fm_shape', target: 'loop_mig' },
            { id: 'es8', source: 'loop_mig', sourceHandle: 'item', target: 'http_mig' },
          ],
        },
      },
    });
    expect(createWf.statusCode).toBe(201);
    const wfId = createWf.json().item.id as string;

    // 4. Test MCP tool preview_sql_query filtered by Reference ID = 'REF-001' (0 HTTP requests)
    const mcpSettings = await backend.app.inject({ method: 'GET', url: '/api/mcp/settings' });
    const mcpToken = mcpSettings.json().token as string;
    const mcpPreview = await backend.app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${mcpToken}` },
      payload: {
        jsonrpc: '2.0',
        id: 'sql-preview-1',
        method: 'tools/call',
        params: {
          name: 'preview_sql_query',
          arguments: { workflowId: wfId, referenceId: 'REF-001' },
        },
      },
    });
    expect(mcpPreview.statusCode).toBe(200);
    expect(mcpPreview.json().result.isError).toBe(false);
    const mcpData = JSON.parse(mcpPreview.json().result.content[0].text) as {
      totalPayloads: number;
      returnedCount: number;
      items: Array<{ referenceId: string; recipients: unknown[]; attachments: unknown[] }>;
      diagnostics: { orphanChildRows: Array<{ key: string }> };
    };
    expect(mcpData.totalPayloads).toBe(3);
    expect(mcpData.returnedCount).toBe(1);
    expect(mcpData.items[0].referenceId).toBe('REF-001');
    expect(mcpData.items[0].recipients).toHaveLength(3);
    expect(mcpData.items[0].attachments).toHaveLength(2);
    expect(mcpData.diagnostics.orphanChildRows).toHaveLength(1);
    expect(mockMigrationPayloads.length).toBe(beforeHttpCount); // Still 0 HTTP requests!

    // 5. Execute workflow end-to-end and verify real JSON arrays reached HTTP server!
    const runRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: wfId, env: 'DEV', mode: 'full' },
    });
    expect(runRes.statusCode).toBe(202);
    const detail = (await waitForExecutionDone(runRes.json().execution.id)) as {
      status: string;
      successCount: number;
      failedCount: number;
    };
    expect(detail.status).toBe('completed');
    expect(detail.successCount).toBe(3);
    expect(detail.failedCount).toBe(0);

    const received = mockMigrationPayloads.slice(beforeHttpCount);
    expect(received).toHaveLength(3);
    const ref001 = received.find((p) => p.referenceId === 'REF-001')!;
    expect(Array.isArray(ref001.recipients)).toBe(true);
    expect((ref001.recipients as unknown[]).length).toBe(3);
    expect(Array.isArray(ref001.attachments)).toBe(true);
    expect((ref001.attachments as unknown[]).length).toBe(2);
    expect((ref001.approvers as unknown[]).length).toBe(2);
    expect(ref001.tags).toEqual(['urgent', 'security']);

    const ref00127 = received.find((p) => p.referenceId === '00127')!;
    expect(ref00127.referenceId).toBe('00127');
    expect(Array.isArray(ref00127.recipients)).toBe(true);
    expect((ref00127.recipients as unknown[]).length).toBe(1);

    const refEmpty = received.find((p) => p.referenceId === 'REF-EMPTY')!;
    expect(refEmpty.recipients).toEqual([]);
    expect(refEmpty.attachments).toEqual([]);

    // 6. Strict key validation fails execution when primary CSV has duplicate or empty key
    const dupWf = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: {
        name: 'SQL Duplicate Key Failure Test',
        graph: {
          nodes: [
            {
              id: 'ex_dup',
              type: 'excel_input',
              position: { x: 0, y: 0 },
              data: {
                label: 'Requests',
                config: {
                  columns: ['reference_id', 'title'],
                  rows: [
                    { reference_id: '00127', title: 'Row 1' },
                    { reference_id: '00127', title: 'Row 2 dup' },
                    { reference_id: '', title: 'Row 3 empty' },
                  ],
                },
              },
            },
            {
              id: 'sql_strict',
              type: 'sql_query',
              position: { x: 260, y: 0 },
              data: {
                label: 'Strict SQL',
                config: {
                  dialect: 'sqlite',
                  inputPorts: [{ id: 'p_req', alias: 'requests', label: 'Requests', color: 'emerald' }],
                  primaryPortId: 'p_req',
                  primaryKeyColumn: 'reference_id',
                  failOnKeyErrors: true,
                  sql: 'SELECT reference_id, title FROM requests',
                },
              },
            },
          ],
          edges: [{ id: 'ed1', source: 'ex_dup', target: 'sql_strict', targetHandle: 'p_req' }],
        },
      },
    });
    const dupRun = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: dupWf.json().item.id, env: 'DEV', mode: 'full' },
    });
    expect(dupRun.statusCode).toBe(202);
    const dupDetail = (await waitForExecutionDone(dupRun.json().execution.id)) as {
      status: string;
      error?: string | null;
    };
    expect(dupDetail.status).toBe('failed');
    expect(dupDetail.error).toContain('key validation failed');
  });

  it('supports Issue #3 Review AI Changes end-to-end: separate drafts, canvas diff, 0-HTTP Reference ID trace (3+2 arrays), PROD escalation, secret masking, Request Changes, Approve (no auto-run), approval invalidation & refresh persistence', async () => {
    // Setup a separate PROD-named connection containing a real secret header to verify secret masking & connection-only PROD escalation
    const createProdConn = await backend.app.inject({
      method: 'POST',
      url: '/api/connections',
      payload: {
        name: 'ERP PROD Gateway',
        description: 'Production target',
        kind: 'http',
        envs: {
          DEV: {
            baseUrl: `http://127.0.0.1:${mockPort}`,
            headers: [{ key: 'X-API-Key', value: 'top-secret-prod-9988', isSecret: true, enabled: true }],
          },
          UAT: {
            baseUrl: `http://127.0.0.1:${mockPort}`,
            headers: [{ key: 'X-API-Key', value: 'top-secret-prod-9988', isSecret: true, enabled: true }],
          },
          PROD: {
            baseUrl: 'https://prod.erp-gateway.internal',
            headers: [{ key: 'X-API-Key', value: 'top-secret-prod-9988', isSecret: true, enabled: true }],
          },
        },
      },
    });
    expect(createProdConn.statusCode).toBe(201);
    const prodConnId = createProdConn.json().item.id as string;

    // 1. Create active base workflow (UAT) with Issue #2 migration data (REF-001: 3 recipients, 2 attachments)
    const baseGraph = {
      nodes: [
        {
          id: 'ex_req',
          type: 'excel_input',
          position: { x: 0, y: 0 },
          data: {
            label: 'Requests CSV',
            config: {
              fileName: 'requests.csv',
              columns: ['reference_id', 'ref_key_v2', 'title'],
              rows: [
                { reference_id: 'REF-001', ref_key_v2: 'REF-001', title: 'Access request' },
                { reference_id: '00127', ref_key_v2: '00127', title: 'Zero-padded request' },
              ],
            },
          },
        },
        {
          id: 'ex_rec',
          type: 'excel_input',
          position: { x: 0, y: 140 },
          data: {
            label: 'Recipients CSV',
            config: {
              fileName: 'recipients.csv',
              columns: ['reference_id', 'ref_key_v2', 'name', 'email'],
              rows: [
                { reference_id: 'REF-001', ref_key_v2: 'REF-001', name: 'A', email: 'a@example.com' },
                { reference_id: 'REF-001', ref_key_v2: 'REF-001', name: 'B', email: 'b@example.com' },
                { reference_id: 'REF-001', ref_key_v2: 'REF-001', name: 'C', email: 'c@example.com' },
                { reference_id: '00127', ref_key_v2: '00127', name: 'LeadZero', email: 'lz@example.com' },
              ],
            },
          },
        },
        {
          id: 'ex_att',
          type: 'excel_input',
          position: { x: 0, y: 280 },
          data: {
            label: 'Attachments CSV',
            config: {
              fileName: 'attachments.csv',
              columns: ['reference_id', 'ref_key_v2', 'file_name'],
              rows: [
                { reference_id: 'REF-001', ref_key_v2: 'REF-001', file_name: 'request.pdf' },
                { reference_id: 'REF-001', ref_key_v2: 'REF-001', file_name: 'approval.pdf' },
              ],
            },
          },
        },
        {
          id: 'fm_mig',
          type: 'field_mapper',
          position: { x: 320, y: 120 },
          data: {
            label: 'Migration Mapper',
            config: {
              inputPorts: [
                { id: 'p_req', label: 'Requests', color: 'emerald' },
                { id: 'p_rec', label: 'Recipients', color: 'violet' },
                { id: 'p_att', label: 'Attachments', color: 'sky' },
              ],
              primaryPortId: 'p_req',
              primaryKeyColumn: 'reference_id',
              targetFields: [
                { path: 'referenceId', type: 'string', required: true, included: true },
                { path: 'title', type: 'string', required: true, included: true },
                {
                  path: 'recipients',
                  type: 'array',
                  included: true,
                  itemType: 'object',
                  itemFields: [
                    { path: 'name', type: 'string', included: true },
                    { path: 'email', type: 'string', included: true },
                  ],
                },
                {
                  path: 'attachments',
                  type: 'array',
                  included: true,
                  itemType: 'object',
                  itemFields: [{ path: 'fileName', type: 'string', included: true }],
                },
              ],
              mappings: [
                { targetPath: 'referenceId', sourceMode: 'column', sourceColumn: 'reference_id' },
                { targetPath: 'title', sourceMode: 'column', sourceColumn: 'title' },
              ],
              arrayMappings: [
                {
                  targetPath: 'recipients',
                  childPortId: 'p_rec',
                  parentKeyColumn: 'reference_id',
                  childKeyColumn: 'reference_id',
                  emptyBehavior: 'empty_array',
                  itemMode: 'object',
                  itemMappings: [
                    { targetPath: 'name', sourceMode: 'column', sourceColumn: 'name' },
                    { targetPath: 'email', sourceMode: 'column', sourceColumn: 'email' },
                  ],
                },
                {
                  targetPath: 'attachments',
                  childPortId: 'p_att',
                  parentKeyColumn: 'reference_id',
                  childKeyColumn: 'reference_id',
                  emptyBehavior: 'empty_array',
                  itemMode: 'object',
                  itemMappings: [{ targetPath: 'fileName', sourceMode: 'column', sourceColumn: 'file_name' }],
                },
              ],
            },
          },
        },
        {
          id: 'loop_mig',
          type: 'loop',
          position: { x: 640, y: 120 },
          data: {
            label: 'Loop Requests',
            config: { sourceExpression: '', concurrency: 1, delayMs: 0, continueOnError: true },
          },
        },
      ],
      edges: [
        { id: 'eb1', source: 'ex_req', target: 'fm_mig', targetHandle: 'p_req' },
        { id: 'eb2', source: 'ex_rec', target: 'fm_mig', targetHandle: 'p_rec' },
        { id: 'eb3', source: 'ex_att', target: 'fm_mig', targetHandle: 'p_att' },
        { id: 'eb4', source: 'fm_mig', target: 'loop_mig' },
      ],
    };

    const createBaseWf = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: {
        name: 'Migration Review Demo',
        defaultEnv: 'UAT',
        reviewStatus: 'approved',
        graph: baseGraph,
      },
    });
    expect(createBaseWf.statusCode).toBe(201);
    const wfId = createBaseWf.json().item.id as string;

    // 2. Agent submits a draft via existing MCP tool changing join key (reference_id -> ref_key_v2),
    //    adding a new HTTP node, AND escalating UAT -> PROD with a secret header
    const mcpSettings = await backend.app.inject({ method: 'GET', url: '/api/mcp/settings' });
    const mcpToken = mcpSettings.json().token as string;

    const draftGraphRev1 = structuredClone(baseGraph) as {
      nodes: Array<Record<string, unknown>>;
      edges: Array<Record<string, unknown>>;
    };
    const fmNode = draftGraphRev1.nodes.find((n) => n.id === 'fm_mig') as {
      data: { config: { primaryKeyColumn: string; arrayMappings: Array<{ parentKeyColumn: string; childKeyColumn: string }> } };
    };
    fmNode.data.config.primaryKeyColumn = 'ref_key_v2';
    fmNode.data.config.arrayMappings[0].parentKeyColumn = 'ref_key_v2';
    fmNode.data.config.arrayMappings[0].childKeyColumn = 'ref_key_v2';
    fmNode.data.config.arrayMappings[1].parentKeyColumn = 'ref_key_v2';
    fmNode.data.config.arrayMappings[1].childKeyColumn = 'ref_key_v2';
    draftGraphRev1.nodes.push({
      id: 'http_submit',
      type: 'http_request',
      position: { x: 920, y: 120 },
      data: {
        label: 'POST Migration API',
        config: {
          connectionId: prodConnId,
          method: 'POST',
          path: '/api/v1/migration/requests',
          bodyMode: 'mapped',
          bodyExpression: '{{input}}',
          headers: [
            { key: 'Authorization', value: 'Bearer raw-inline-secret-4242', isSecret: true, enabled: true },
          ],
        },
      },
    });
    draftGraphRev1.edges.push({
      id: 'ed_http',
      source: 'loop_mig',
      sourceHandle: 'item',
      target: 'http_submit',
    });

    const mcpDraftRes = await backend.app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${mcpToken}` },
      payload: {
        jsonrpc: '2.0',
        id: 'draft-submit-1',
        method: 'tools/call',
        params: {
          name: 'create_or_update_workflow_draft',
          arguments: {
            id: wfId,
            name: 'Migration Review Demo',
            defaultEnv: 'PROD',
            aiSummary: 'Updated join key to ref_key_v2 and added POST Migration API node targeting PROD.',
            graph: draftGraphRev1,
          },
        },
      },
    });
    expect(mcpDraftRes.statusCode).toBe(200);
    expect(mcpDraftRes.json().result.isError).toBe(false);
    const mcpDraftOut = JSON.parse(mcpDraftRes.json().result.content[0].text) as {
      draftId: string;
      draftRevision: number;
      activeWorkflowModified: boolean;
      status: string;
    };
    expect(mcpDraftOut.activeWorkflowModified).toBe(false);
    expect(mcpDraftOut.draftRevision).toBe(1);
    expect(mcpDraftOut.status).toBe('pending_review');
    const draftId = mcpDraftOut.draftId;

    // Criterion 1 & 4: Active workflow MUST remain 100% untouched!
    const activeWfBefore = (await backend.app.inject({ method: 'GET', url: `/api/workflows/${wfId}` })).json().item;
    expect(activeWfBefore.defaultEnv).toBe('UAT');
    expect(activeWfBefore.graph.nodes).toHaveLength(5);
    expect(activeWfBefore.graph.nodes.find((n: { id: string }) => n.id === 'fm_mig').data.config.primaryKeyColumn).toBe(
      'reference_id'
    );

    // Criterion 1 & 3: Reviewer fetches draft -> sees join key change, added HTTP node, UAT -> PROD escalation, separated AI summary, and ZERO secrets!
    const draftDetailRes = await backend.app.inject({
      method: 'GET',
      url: `/api/workflows/${wfId}/drafts/${draftId}`,
    });
    expect(draftDetailRes.statusCode).toBe(200);
    const draftDetail = draftDetailRes.json().item as {
      aiSummary: string;
      status: string;
      diff: {
        envChange: { from: string; to: string; isProdEscalation: boolean };
        riskAlerts: Array<{ code: string; severity: string }>;
        nodeDiffs: Array<{
          id: string;
          status: string;
          isProdEscalation: boolean;
          fieldDiffs: Array<{ category: string; before: unknown; after: unknown }>;
        }>;
      };
    };
    expect(draftDetail.aiSummary).toContain('ref_key_v2');
    expect(draftDetail.diff.envChange).toEqual({
      from: 'UAT',
      to: 'PROD',
      changed: true,
      isProdEscalation: true,
    });
    expect(draftDetail.diff.riskAlerts.some((a) => a.code === 'env_prod_escalation')).toBe(true);
    expect(draftDetail.diff.riskAlerts.some((a) => a.code === 'connection_prod_escalation')).toBe(true);

    const fmDiffNode = draftDetail.diff.nodeDiffs.find((n) => n.id === 'fm_mig')!;
    expect(fmDiffNode.status).toBe('modified');
    expect(
      fmDiffNode.fieldDiffs.some(
        (f) => f.category === 'join_key' && f.before === 'reference_id' && f.after === 'ref_key_v2'
      )
    ).toBe(true);
    const httpDiffNode = draftDetail.diff.nodeDiffs.find((n) => n.id === 'http_submit')!;
    expect(httpDiffNode.status).toBe('added');
    expect(httpDiffNode.isProdEscalation).toBe(true);

    // Secret masking invariant: NO secret may appear anywhere in diff response
    const draftRawStr = JSON.stringify(draftDetail);
    expect(draftRawStr).not.toContain('top-secret-prod-9988');
    expect(draftRawStr).not.toContain('raw-inline-secret-4242');
    expect(draftRawStr).toContain('<REDACTED_SECRET>');

    // Criterion 2: Zero-HTTP Reference ID Trace Preview for REF-001 -> arrays 3 & 2, 0 outbound HTTP calls, 0 secrets!
    const httpCountBefore = mockMigrationPayloads.length;
    const previewRes = await backend.app.inject({
      method: 'POST',
      url: `/api/workflows/${wfId}/drafts/${draftId}/preview`,
      payload: { referenceId: 'REF-001', env: 'UAT' },
    });
    expect(previewRes.statusCode).toBe(200);
    const preview = previewRes.json() as {
      outboundHttpRequestsSent: number;
      outboundDbWritesSent: number;
      selectedReferenceId: string;
      sourceTables: Array<{ nodeId: string; matchedRowCount: number }>;
      finalPayloads: Array<{
        nodeId: string;
        payload: { referenceId: string; recipients: unknown[]; attachments: unknown[] };
        arrayLengths: Record<string, number>;
      }>;
      untestedNodes: Array<{ nodeId: string; reason: string }>;
    };
    expect(preview.outboundHttpRequestsSent).toBe(0);
    expect(preview.outboundDbWritesSent).toBe(0);
    expect(mockMigrationPayloads.length).toBe(httpCountBefore); // Mock HTTP server confirms 0 requests!
    expect(preview.selectedReferenceId).toBe('REF-001');
    expect(preview.sourceTables.find((t) => t.nodeId === 'ex_rec')?.matchedRowCount).toBe(3);
    expect(preview.sourceTables.find((t) => t.nodeId === 'ex_att')?.matchedRowCount).toBe(2);
    expect(preview.finalPayloads).toHaveLength(1);
    expect(preview.finalPayloads[0].payload.referenceId).toBe('REF-001');
    expect(preview.finalPayloads[0].payload.recipients).toHaveLength(3);
    expect(preview.finalPayloads[0].payload.attachments).toHaveLength(2);
    expect(preview.finalPayloads[0].arrayLengths).toEqual({ recipients: 3, attachments: 2 });
    expect(preview.untestedNodes.some((u) => u.nodeId === 'http_submit')).toBe(true);
    expect(JSON.stringify(preview)).not.toContain('top-secret-prod-9988');
    expect(JSON.stringify(preview)).not.toContain('raw-inline-secret-4242');

    // Criterion 4a: Request Changes does NOT touch the active workflow
    const reqChangesRes = await backend.app.inject({
      method: 'POST',
      url: `/api/workflows/${wfId}/drafts/${draftId}/decision`,
      payload: { decision: 'changes_requested', note: 'Keep target env on UAT first' },
    });
    expect(reqChangesRes.statusCode).toBe(200);
    expect(reqChangesRes.json().item.status).toBe('changes_requested');
    const activeAfterReqChanges = (await backend.app.inject({ method: 'GET', url: `/api/workflows/${wfId}` })).json().item;
    expect(activeAfterReqChanges.graph.nodes).toHaveLength(5);
    expect(activeAfterReqChanges.defaultEnv).toBe('UAT');

    // Criterion 4b: Approve promotes draft, does NOT auto-execute, and preserves PROD 409 confirmation guard!
    const execsBeforeApprove = (
      await backend.app.inject({ method: 'GET', url: `/api/executions?workflowId=${wfId}` })
    ).json().items.length;

    const approveRes = await backend.app.inject({
      method: 'POST',
      url: `/api/workflows/${wfId}/drafts/${draftId}/decision`,
      payload: { decision: 'approved', note: 'Verified REF-001 3+2 payload and PROD endpoint' },
    });
    expect(approveRes.statusCode).toBe(200);
    expect(approveRes.json().item.status).toBe('approved');
    expect(approveRes.json().item.isApprovalValid).toBe(true);
    expect(approveRes.json().item.approvedRevision).toBe(1);
    expect(approveRes.json().item.approvedBy).toBe('human');

    const execsAfterApprove = (
      await backend.app.inject({ method: 'GET', url: `/api/executions?workflowId=${wfId}` })
    ).json().items.length;
    expect(execsAfterApprove).toBe(execsBeforeApprove); // Approve NEVER auto-runs!
    expect(mockMigrationPayloads.length).toBe(httpCountBefore);

    // PROD execution still enforces existing confirmProd 409 guard
    const unconfirmedProd = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: wfId, env: 'PROD', mode: 'full', confirmProd: false },
    });
    expect(unconfirmedProd.statusCode).toBe(409);

    // Criterion 4c: Modifying the draft AFTER approval immediately invalidates prior approval & blocks reusing it!
    const draftGraphRev2 = structuredClone(draftGraphRev1);
    const httpNodeRev2 = draftGraphRev2.nodes.find((n) => n.id === 'http_submit') as {
      data: { config: { path: string } };
    };
    httpNodeRev2.data.config.path = '/api/v1/migration/requests?force=true';

    const rev2Res = await backend.app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${mcpToken}` },
      payload: {
        jsonrpc: '2.0',
        id: 'draft-submit-2',
        method: 'tools/call',
        params: {
          name: 'create_or_update_workflow_draft',
          arguments: {
            id: wfId,
            draftId,
            name: 'Migration Review Demo',
            defaultEnv: 'PROD',
            aiSummary: 'Added ?force=true query parameter',
            graph: draftGraphRev2,
          },
        },
      },
    });
    expect(rev2Res.statusCode).toBe(200);
    const rev2Out = JSON.parse(rev2Res.json().result.content[0].text) as {
      draftRevision: number;
      status: string;
    };
    expect(rev2Out.draftRevision).toBe(2);
    expect(rev2Out.status).toBe('needs_re_review');

    // Trying to execute the modified draft using the stale approval MUST be rejected!
    const staleRunRes = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: {
        workflowId: wfId,
        draftId,
        env: 'PROD',
        mode: 'full',
        confirmProd: true,
        requireApprovedDraft: true,
      },
    });
    expect(staleRunRes.statusCode).toBe(400);
    expect(staleRunRes.json().error).toContain('Prior approval cannot be reused');

    // Also test dependency invalidation: changing the PROD connection URL after approval invalidates active workflow PROD execution!
    await backend.app.inject({
      method: 'PUT',
      url: `/api/connections/${prodConnId}`,
      payload: {
        name: 'ERP PROD Gateway',
        description: 'URL mutated after approval',
        kind: 'http',
        envs: {
          DEV: { baseUrl: `http://127.0.0.1:${mockPort}`, headers: [] },
          UAT: { baseUrl: `http://127.0.0.1:${mockPort}`, headers: [] },
          PROD: { baseUrl: 'https://different-prod-host.internal', headers: [] },
        },
      },
    });
    const mutatedConnRun = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: wfId, env: 'PROD', mode: 'full', confirmProd: true },
    });
    expect(mutatedConnRun.statusCode).toBe(400);
    expect(mutatedConnRun.json().error).toContain('Approval for workflow');

    // Criterion 5: Fresh reload (GET /api/workflows/:id/drafts) preserves draft, revisions, and full decision history
    const reloadRes = await backend.app.inject({
      method: 'GET',
      url: `/api/workflows/${wfId}/drafts`,
    });
    expect(reloadRes.statusCode).toBe(200);
    const reloadedDraft = reloadRes.json().items.find((d: { id: string }) => d.id === draftId) as {
      draftRevision: number;
      approvedRevision: number;
      status: string;
      isApprovalValid: boolean;
      decisions: Array<{ decision: string }>;
    };
    expect(reloadedDraft.draftRevision).toBe(2);
    expect(reloadedDraft.approvedRevision).toBe(1);
    expect(reloadedDraft.status).toBe('needs_re_review');
    expect(reloadedDraft.isApprovalValid).toBe(false);
    const decisionTypes = reloadedDraft.decisions.map((d) => d.decision);
    expect(decisionTypes).toEqual(
      expect.arrayContaining(['submitted', 'changes_requested', 'approved', 'invalidated'])
    );
  });
});
