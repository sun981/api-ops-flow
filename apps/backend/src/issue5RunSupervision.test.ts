import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ExecutionDetail, ExecutionFailureSummary } from '@api-ops/shared';
import { buildApp } from './server.js';
import { DEMO_CONNECTION_ID } from './db/seed.js';

interface MockUserRecord {
  id: string;
  email: string;
  taxId: string;
  firstName: string;
  updateCount: number;
}

describe('Issue #5 — MCP Run Supervision E2E', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-issue5-'));
  const mockServer = Fastify({ logger: false });
  let mockPort = 0;
  let backend: Awaited<ReturnType<typeof buildApp>>;
  let mcpToken = '';

  // Stateful mock server matching :4100 semantics with explicit counters
  let users: MockUserRecord[] = [];
  let postUsersCount = 0;
  let putUsersCount = 0;
  let taxSubmitCount = 0;
  let resumePostCount = 0;
  let slowFailCount = 0;
  let userSeq = 1;

  async function callMcp(toolName: string, args: Record<string, unknown>) {
    const res = await backend.app.inject({
      method: 'POST',
      url: '/mcp',
      headers: {
        authorization: `Bearer ${mcpToken}`,
      },
      payload: {
        jsonrpc: '2.0',
        id: `req_${Date.now()}_${Math.random()}`,
        method: 'tools/call',
        params: {
          name: toolName,
          arguments: args,
        },
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      result?: { isError?: boolean; content?: Array<{ type: string; text: string }> };
      error?: { message: string };
    };
    const text = body.result?.content?.[0]?.text ?? '';
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }
    return {
      isError: Boolean(body.result?.isError || body.error),
      text,
      data: parsed,
    };
  }

  async function createWorkflow(name: string, graph: Record<string, unknown>) {
    const res = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: { name, defaultEnv: 'DEV', graph },
    });
    expect(res.statusCode).toBe(201);
    return res.json().item.id as string;
  }

  beforeAll(async () => {
    // Tax submission endpoint: validates 13-digit taxId (422 on invalid)
    mockServer.post('/api/v1/tax-records', async (req, reply) => {
      taxSubmitCount += 1;
      const body = (req.body ?? {}) as Record<string, unknown>;
      const taxId = String(body.taxId ?? '').trim();
      if (!/^\d{13}$/.test(taxId)) {
        return reply.code(422).send({
          status: 'error',
          code: 'INVALID_TAX_ID',
          field: 'taxId',
          message: `Invalid taxId "${taxId}" — must be 13 digits`,
        });
      }
      return reply.code(201).send({
        status: 'ok',
        id: `tax_${taxSubmitCount}`,
        taxId,
      });
    });

    // Stateful POST /api/v1/users (creates user even with placeholder email, returning id)
    mockServer.post('/api/v1/users', async (req, reply) => {
      postUsersCount += 1;
      const body = (req.body ?? {}) as Record<string, unknown>;
      const rec: MockUserRecord = {
        id: `usr_mock_${userSeq++}`,
        email: String(body.email ?? ''),
        taxId: String(body.taxId ?? ''),
        firstName: String(body.firstName ?? 'Pending'),
        updateCount: 0,
      };
      users.push(rec);
      return reply.code(201).send({
        status: 'ok',
        data: rec,
      });
    });

    // Stateful PUT /api/v1/users/:id (strictly validates email & firstName!)
    mockServer.put('/api/v1/users/:id', async (req, reply) => {
      putUsersCount += 1;
      const { id } = req.params as { id: string };
      const existing = users.find((u) => u.id === id);
      if (!existing) {
        return reply.code(404).send({ status: 'error', message: `User ${id} not found` });
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const email = String(body.email ?? '').trim();
      const firstName = String(body.firstName ?? '').trim();
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return reply.code(400).send({
          status: 'error',
          code: 'INVALID_EMAIL',
          field: 'email',
          message: `Invalid email "${email}"`,
        });
      }
      if (!firstName) {
        return reply.code(400).send({
          status: 'error',
          code: 'MISSING_FIRST_NAME',
          field: 'firstName',
          message: 'firstName is required',
        });
      }
      existing.email = email;
      existing.firstName = firstName;
      existing.updateCount += 1;
      return reply.code(200).send({ status: 'ok', data: existing });
    });

    // Resume-incomplete test endpoint
    mockServer.post('/api/v1/resume-items', async (req, reply) => {
      resumePostCount += 1;
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (body.shouldFail === true) {
        return reply.code(400).send({
          status: 'error',
          code: 'ITEM_REJECTED',
          message: `Item ${String(body.code ?? '')} rejected`,
        });
      }
      return reply.code(201).send({ ok: true, code: body.code });
    });

    // Slow failing endpoint for wait_for_execution stopOnFailCount test
    mockServer.post('/api/v1/slow-fail', async (req, reply) => {
      slowFailCount += 1;
      await new Promise((r) => setTimeout(r, 30));
      const body = (req.body ?? {}) as Record<string, unknown>;
      return reply.code(422).send({
        status: 'error',
        code: 'BAD_BATCH',
        message: `Row ${String(body.idx ?? '')} rejected`,
      });
    });

    await mockServer.listen({ port: 0, host: '127.0.0.1' });
    const addr = mockServer.server.address();
    mockPort = typeof addr === 'object' && addr ? addr.port : 0;
    process.env.DEMO_API_BASE_URL = `http://127.0.0.1:${mockPort}`;

    backend = await buildApp({ dataDir: tempDir, serveStatic: false });

    // Point DEMO_CONNECTION_ID PROD baseUrl to mockServer too so we can create a real PROD execution for guardrail tests
    const connGet = await backend.app.inject({ method: 'GET', url: `/api/connections/${DEMO_CONNECTION_ID}` });
    const conn = connGet.json().item;
    await backend.app.inject({
      method: 'PUT',
      url: `/api/connections/${DEMO_CONNECTION_ID}`,
      payload: {
        name: conn.name,
        description: conn.description,
        envs: {
          ...conn.envs,
          PROD: {
            baseUrl: `http://127.0.0.1:${mockPort}`,
            headers: conn.envs.DEV.headers,
          },
        },
      },
    });

    // Enable MCP and obtain Bearer token
    const mcpToggle = await backend.app.inject({
      method: 'PUT',
      url: '/api/mcp/settings',
      payload: { enabled: true },
    });
    expect(mcpToggle.statusCode).toBe(200);
    const rot = await backend.app.inject({ method: 'POST', url: '/api/mcp/settings/rotate-token' });
    expect(rot.statusCode).toBe(200);
    mcpToken = rot.json().token as string;
  });

  afterAll(async () => {
    await backend.app.close();
    await mockServer.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    users = [];
    postUsersCount = 0;
    putUsersCount = 0;
    taxSubmitCount = 0;
    resumePostCount = 0;
    slowFailCount = 0;
    userSeq = 1;
  });

  it('AC #1 & #2: 100-row DEV run with 5 same-cause failures -> 1 grouped summary -> batch patch with mandatory reason -> retry succeeds & audit history preserved', async () => {
    const badIndices = new Set([10, 25, 42, 77, 95]);
    const rows = Array.from({ length: 100 }, (_, i) => ({
      rowNo: i + 1,
      customerName: `Customer ${i + 1}`,
      taxId: badIndices.has(i) ? `BAD-${i}` : String(1000000000000 + i),
    }));

    const wfId = await createWorkflow('100-Row Tax Batch', {
      nodes: [
        {
          id: 'ex1',
          type: 'excel_input',
          position: { x: 0, y: 0 },
          data: { label: 'Tax Sheet', config: { columns: ['rowNo', 'customerName', 'taxId'], rows } },
        },
        {
          id: 'lp1',
          type: 'loop',
          position: { x: 240, y: 0 },
          data: {
            label: 'Loop Tax Rows',
            config: { concurrency: 5, delayMs: 0, stopOnConsecutiveErrors: 50 },
          },
        },
        {
          id: 'ht_tax',
          type: 'http_request',
          position: { x: 480, y: 0 },
          data: {
            label: 'POST Tax Record',
            config: {
              connectionId: DEMO_CONNECTION_ID,
              method: 'POST',
              path: '/api/v1/tax-records',
              bodyMode: 'mapped',
              bodyExpression: '{{loop.item}}',
            },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'ex1', target: 'lp1' },
        { id: 'e2', source: 'lp1', sourceHandle: 'item', target: 'ht_tax' },
      ],
    });

    // Start async run via MCP and wait with wait_for_execution
    const startRes = await callMcp('run_workflow_dev', {
      workflowId: wfId,
      env: 'DEV',
      mode: 'full',
      waitForCompletion: false,
    });
    expect(startRes.isError).toBe(false);
    const execId = (startRes.data as { execution: { id: string } }).execution.id;

    const waited = await callMcp('wait_for_execution', {
      executionId: execId,
      timeoutMs: 30_000,
    });
    expect(waited.isError).toBe(false);
    const waitData = waited.data as {
      done: boolean;
      status: string;
      failureSummary: ExecutionFailureSummary;
    };
    expect(waitData.done).toBe(true);
    expect(waitData.status).toBe('completed');
    expect(waitData.failureSummary.totalItems).toBe(100);
    expect(waitData.failureSummary.successCount).toBe(95);
    expect(waitData.failureSummary.failedCount).toBe(5);
    expect(waitData.failureSummary.groupCount).toBe(1);
    expect(waitData.failureSummary.groups[0].count).toBe(5);
    expect(waitData.failureSummary.groups[0].httpStatus).toBe(422);
    expect(waitData.failureSummary.groups[0].errorCode).toBe('INVALID_TAX_ID');
    expect(waitData.failureSummary.groups[0].field).toBe('taxId');
    expect(waitData.failureSummary.groups[0].itemIds).toHaveLength(5);

    // Also verify get_failure_summary returns the exact same single group directly
    const summaryRes = await callMcp('get_failure_summary', { executionId: execId });
    expect(summaryRes.isError).toBe(false);
    const summary = (summaryRes.data as { summary: ExecutionFailureSummary }).summary;
    expect(summary.groupCount).toBe(1);
    expect(summary.groups[0].itemIds).toHaveLength(5);

    const failedIds = summary.groups[0].itemIds;
    const failedIndices = summary.groups[0].itemIndices;

    // Guardrail check: omitting `reason` MUST be rejected!
    const missingReasonRes = await callMcp('patch_execution_items', {
      executionId: execId,
      reason: '   ',
      patches: failedIds.map((itemId, i) => ({
        itemId,
        setFields: { taxId: String(2000000000000 + i) },
      })),
    });
    expect(missingReasonRes.isError).toBe(true);
    expect(missingReasonRes.text).toMatch(/reason/i);

    // Guardrail check: patching an already-succeeded item MUST be rejected!
    const detailBefore = (
      await callMcp('get_execution_detail', {
        executionId: execId,
        itemFilter: 'sample',
        itemLimit: 5,
      })
    ).data as {
      execution: ExecutionDetail;
    };
    const okItem = detailBefore.execution.itemLogs.find((it) => it.status === 'success')!;
    const patchOkRes = await callMcp('patch_execution_item', {
      executionId: execId,
      itemId: okItem.id,
      setFields: { taxId: '9999999999999' },
      reason: 'Should be rejected',
    });
    expect(patchOkRes.isError).toBe(true);
    expect(patchOkRes.text).toMatch(/already succeeded/i);

    // Batch patch all 5 failed items in ONE tool call using setFields + mandatory reason
    const batchPatchRes = await callMcp('patch_execution_items', {
      executionId: execId,
      reason: 'Normalize 5 invalid taxId values to 13-digit format',
      patches: failedIds.map((itemId, i) => ({
        itemId,
        setFields: { taxId: String(2000000000000 + failedIndices[i]) },
      })),
    });
    expect(batchPatchRes.isError).toBe(false);
    const batchData = batchPatchRes.data as { ok: boolean; patchedCount: number };
    expect(batchData.ok).toBe(true);
    expect(batchData.patchedCount).toBe(5);

    // Retry failed via MCP -> all 5 MUST succeed!
    const retryRes = await callMcp('run_workflow_dev', {
      workflowId: wfId,
      env: 'DEV',
      mode: 'retry_failed',
      parentExecutionId: execId,
      waitForCompletion: true,
    });
    expect(retryRes.isError).toBe(false);
    const retryExec = (retryRes.data as { execution: ExecutionDetail }).execution;
    expect(retryExec.status).toBe('completed');
    expect(retryExec.totalItems).toBe(5);
    expect(retryExec.successCount).toBe(5);
    expect(retryExec.failedCount).toBe(0);

    // Verify Permanent Full Audit Trail on parent execution via get_execution_detail!
    const detailAfterRes = await callMcp('get_execution_detail', { executionId: execId });
    expect(detailAfterRes.isError).toBe(false);
    const detailAfter = (detailAfterRes.data as { execution: ExecutionDetail }).execution;
    for (let i = 0; i < failedIds.length; i++) {
      const item = detailAfter.itemLogs.find((it) => it.id === failedIds[i])!;
      expect(item.originalMappedPayload).toMatchObject({ taxId: `BAD-${failedIndices[i]}` });
      expect(item.mappedPayload).toMatchObject({
        taxId: String(2000000000000 + failedIndices[i]),
      });
      expect(item.patches).toHaveLength(1);
      expect(item.patches![0].previousPayload).toMatchObject({ taxId: `BAD-${failedIndices[i]}` });
      expect(item.patches![0].nextPayload).toMatchObject({
        taxId: String(2000000000000 + failedIndices[i]),
      });
      expect(item.patches![0].changedPaths).toEqual(['taxId']);
      expect(item.patches![0].reason).toBe('Normalize 5 invalid taxId values to 13-digit format');
      expect(item.patches![0].patchedBy).toBe('mcp');
      expect(item.patches![0].actorType).toBe('mcp');
      expect(item.patches![0].createdAt).toBeTruthy();
    }
  });

  it('AC #3: POST succeeds then PUT fails -> patch & retry_failed replays POST from stepsJson with ZERO duplicate POSTs (including chained retry-on-retry)', async () => {
    const wfId = await createWorkflow('POST then PUT User', {
      nodes: [
        {
          id: 'ex_u',
          type: 'excel_input',
          position: { x: 0, y: 0 },
          data: {
            label: 'Users',
            config: {
              columns: ['seedEmail', 'email', 'firstName'],
              rows: [{ seedEmail: 'seed@corp.local', email: 'not-valid', firstName: '' }],
            },
          },
        },
        {
          id: 'lp_u',
          type: 'loop',
          position: { x: 200, y: 0 },
          data: { label: 'Loop Users', config: { concurrency: 1, delayMs: 0, stopOnConsecutiveErrors: 5 } },
        },
        {
          id: 'http_post',
          type: 'http_request',
          position: { x: 420, y: 0 },
          data: {
            label: 'POST Create User',
            config: {
              connectionId: DEMO_CONNECTION_ID,
              method: 'POST',
              path: '/api/v1/users',
              bodyMode: 'json',
              rawBody: '{"email":"{{loop.item.seedEmail}}","firstName":"Draft"}',
            },
          },
        },
        {
          id: 'sf_prep',
          type: 'set_fields',
          position: { x: 640, y: 0 },
          data: {
            label: 'Prepare PUT Body',
            config: {
              keepExisting: false,
              fields: [
                { key: 'targetUserId', value: '{{http_post.body.data.id}}', valueType: 'string' },
                { key: 'email', value: '{{loop.item.email}}', valueType: 'string' },
                { key: 'firstName', value: '{{loop.item.firstName}}', valueType: 'string' },
              ],
            },
          },
        },
        {
          id: 'http_put',
          type: 'http_request',
          position: { x: 860, y: 0 },
          data: {
            label: 'PUT Finalize User',
            config: {
              connectionId: DEMO_CONNECTION_ID,
              method: 'PUT',
              path: '/api/v1/users/{{sf_prep.targetUserId}}',
              bodyMode: 'json',
              rawBody: '{"email":"{{sf_prep.email}}","firstName":"{{sf_prep.firstName}}"}',
            },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'ex_u', target: 'lp_u' },
        { id: 'e2', source: 'lp_u', sourceHandle: 'item', target: 'http_post' },
        { id: 'e3', source: 'http_post', target: 'sf_prep' },
        { id: 'e4', source: 'sf_prep', target: 'http_put' },
      ],
    });

    // Run 1: POST succeeds (201), PUT fails (400 INVALID_EMAIL)
    const run1 = await callMcp('run_workflow_dev', {
      workflowId: wfId,
      env: 'DEV',
      mode: 'full',
      waitForCompletion: true,
    });
    expect(run1.isError).toBe(false);
    const run1Payload = run1.data as {
      execution: ExecutionDetail;
      failureSummary: ExecutionFailureSummary;
    };
    const exec1 = run1Payload.execution;
    expect(exec1.failedCount).toBe(1);
    expect(postUsersCount).toBe(1);
    expect(putUsersCount).toBe(1);
    expect(users).toHaveLength(1);
    const createdUserId = users[0].id;

    // Fix ONLY email first (firstName still missing) -> Run 2 fails on MISSING_FIRST_NAME, STILL must NOT duplicate POST!
    const failedItem1Id = run1Payload.failureSummary.groups[0].itemIds[0];
    const patch1 = await callMcp('patch_execution_item', {
      executionId: exec1.id,
      itemId: failedItem1Id,
      setFields: { email: 'alice@corp.local' },
      reason: 'Fix invalid email format',
    });
    expect(patch1.isError).toBe(false);

    const run2 = await callMcp('run_workflow_dev', {
      workflowId: wfId,
      env: 'DEV',
      mode: 'retry_failed',
      parentExecutionId: exec1.id,
      waitForCompletion: true,
    });
    expect(run2.isError).toBe(false);
    const run2Payload = run2.data as {
      execution: ExecutionDetail;
      failureSummary: ExecutionFailureSummary;
    };
    const exec2 = run2Payload.execution;
    expect(exec2.failedCount).toBe(1);
    expect(postUsersCount).toBe(1); // ZERO duplicate POSTs!
    expect(putUsersCount).toBe(2);
    expect(users).toHaveLength(1);
    const exec2DetailRes = await callMcp('get_execution_detail', {
      executionId: exec2.id,
      itemFilter: 'failed',
      itemLimit: 5,
    });
    const exec2Detail = (exec2DetailRes.data as { execution: ExecutionDetail }).execution;
    expect(exec2Detail.itemLogs[0].steps?.[0].replayed).toBe(true);
    expect(exec2Detail.itemLogs[0].steps?.[1].ok).toBe(false);

    // Now fix firstName on Run 2 -> Run 3 (chained retry-on-retry!) MUST STILL replay POST and succeed on PUT!
    const failedItem2Id = run2Payload.failureSummary.groups[0].itemIds[0];
    const patch2 = await callMcp('patch_execution_item', {
      executionId: exec2.id,
      itemId: failedItem2Id,
      setFields: { firstName: 'Alice' },
      reason: 'Fill missing firstName',
    });
    expect(patch2.isError).toBe(false);

    const run3 = await callMcp('run_workflow_dev', {
      workflowId: wfId,
      env: 'DEV',
      mode: 'retry_failed',
      parentExecutionId: exec2.id,
      waitForCompletion: true,
    });
    expect(run3.isError).toBe(false);
    const exec3 = (run3.data as { execution: ExecutionDetail }).execution;
    expect(exec3.status).toBe('completed');
    expect(exec3.successCount).toBe(1);
    expect(exec3.failedCount).toBe(0);
    expect(postUsersCount).toBe(1); // STILL ONLY 1 POST across 3 executions!
    expect(putUsersCount).toBe(3);
    expect(users).toHaveLength(1);
    expect(users[0].id).toBe(createdUserId);
    expect(users[0].email).toBe('alice@corp.local');
    expect(users[0].firstName).toBe('Alice');
    const exec3Detail = (
      await callMcp('get_execution_detail', { executionId: exec3.id })
    ).data as { execution: ExecutionDetail };
    expect(exec3Detail.execution.itemLogs[0].steps?.[0].replayed).toBe(true);
    expect(exec3Detail.execution.itemLogs[0].steps?.[1].httpStatus).toBe(200);
  });

  it('AC #4: run_workflow_dev supports resume_incomplete via MCP, skips succeeded rows, and honors patched payloads', async () => {
    const wfId = await createWorkflow('MCP Resume Incomplete', {
      nodes: [
        {
          id: 'ex_r',
          type: 'excel_input',
          position: { x: 0, y: 0 },
          data: {
            label: 'Items',
            config: {
              columns: ['code', 'shouldFail'],
              rows: [
                { code: 'A1', shouldFail: false },
                { code: 'A2', shouldFail: true },
                { code: 'A3', shouldFail: false },
              ],
            },
          },
        },
        {
          id: 'lp_r',
          type: 'loop',
          position: { x: 220, y: 0 },
          data: {
            label: 'Loop',
            config: { concurrency: 1, delayMs: 0, stopOnConsecutiveErrors: 1 },
          },
        },
        {
          id: 'ht_r',
          type: 'http_request',
          position: { x: 440, y: 0 },
          data: {
            label: 'POST Item',
            config: {
              connectionId: DEMO_CONNECTION_ID,
              method: 'POST',
              path: '/api/v1/resume-items',
              bodyMode: 'mapped',
              bodyExpression: '{{loop.item}}',
            },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'ex_r', target: 'lp_r' },
        { id: 'e2', source: 'lp_r', sourceHandle: 'item', target: 'ht_r' },
      ],
    });

    // Run 1: A1 succeeds, A2 fails and auto-stops before A3
    const run1 = await callMcp('run_workflow_dev', {
      workflowId: wfId,
      env: 'DEV',
      mode: 'full',
      waitForCompletion: true,
    });
    expect(run1.isError).toBe(false);
    const run1Payload = run1.data as {
      execution: ExecutionDetail;
      failureSummary: ExecutionFailureSummary;
    };
    const exec1 = run1Payload.execution;
    expect(exec1.successCount).toBe(1);
    expect(exec1.failedCount).toBe(1);
    expect(resumePostCount).toBe(2); // A1 + A2 only

    // Patch failed A2 via MCP (using itemId directly from failureSummary!)
    const failedA2Id = run1Payload.failureSummary.groups[0].itemIds[0];
    const patchRes = await callMcp('patch_execution_item', {
      executionId: exec1.id,
      itemId: failedA2Id,
      setFields: { shouldFail: false },
      reason: 'Clear failure flag on A2 before resume_incomplete',
    });
    expect(patchRes.isError).toBe(false);

    // Call resume_incomplete via MCP -> must SKIP A1 and run ONLY A2 (patched) & A3!
    const resumeRes = await callMcp('run_workflow_dev', {
      workflowId: wfId,
      env: 'DEV',
      mode: 'resume_incomplete',
      parentExecutionId: exec1.id,
      waitForCompletion: true,
    });
    expect(resumeRes.isError).toBe(false);
    const exec2 = (resumeRes.data as { execution: ExecutionDetail }).execution;
    expect(exec2.status).toBe('completed');
    expect(exec2.skippedCount).toBe(1);
    expect(exec2.totalItems).toBe(2);
    expect(exec2.successCount).toBe(2);
    expect(exec2.failedCount).toBe(0);
    expect(resumePostCount).toBe(4); // 2 from run1 + 2 (A2, A3) from run2 — A1 never re-run!
  });

  it('Item 6: pauseOnError pauses execution in-place, agent patches & resumes in same execution (replaying POST), and stop while paused exits cleanly', async () => {
    const wfId = await createWorkflow('Pause On Error Multi-Step', {
      nodes: [
        {
          id: 'ex_p',
          type: 'excel_input',
          position: { x: 0, y: 0 },
          data: {
            label: 'Users',
            config: {
              columns: ['seedEmail', 'email', 'firstName'],
              rows: [
                { seedEmail: 'u1@corp.local', email: 'u1@corp.local', firstName: 'One' },
                { seedEmail: 'u2@corp.local', email: 'broken-email', firstName: 'Two' },
                { seedEmail: 'u3@corp.local', email: 'u3@corp.local', firstName: 'Three' },
              ],
            },
          },
        },
        {
          id: 'lp_p',
          type: 'loop',
          position: { x: 220, y: 0 },
          data: { label: 'Loop', config: { concurrency: 1, delayMs: 0, stopOnConsecutiveErrors: 5 } },
        },
        {
          id: 'post_p',
          type: 'http_request',
          position: { x: 440, y: 0 },
          data: {
            label: 'POST Create',
            config: {
              connectionId: DEMO_CONNECTION_ID,
              method: 'POST',
              path: '/api/v1/users',
              bodyMode: 'json',
              rawBody: '{"email":"{{loop.item.seedEmail}}","firstName":"Init"}',
            },
          },
        },
        {
          id: 'put_p',
          type: 'http_request',
          position: { x: 660, y: 0 },
          data: {
            label: 'PUT Update',
            config: {
              connectionId: DEMO_CONNECTION_ID,
              method: 'PUT',
              path: '/api/v1/users/{{post_p.body.data.id}}',
              bodyMode: 'json',
              rawBody: '{"email":"{{loop.item.email}}","firstName":"{{loop.item.firstName}}"}',
            },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'ex_p', target: 'lp_p' },
        { id: 'e2', source: 'lp_p', sourceHandle: 'item', target: 'post_p' },
        { id: 'e3', source: 'post_p', target: 'put_p' },
      ],
    });

    // Start with pauseOnError: true -> Row 1 succeeds, Row 2 POSTs OK then fails PUT -> PAUSES!
    const runRes = await callMcp('run_workflow_dev', {
      workflowId: wfId,
      env: 'DEV',
      mode: 'full',
      pauseOnError: true,
      waitForCompletion: false,
    });
    expect(runRes.isError).toBe(false);
    const execId = (runRes.data as { execution: { id: string } }).execution.id;

    const waited = await callMcp('wait_for_execution', {
      executionId: execId,
      timeoutMs: 15_000,
    });
    expect(waited.isError).toBe(false);
    const wData = waited.data as {
      paused: boolean;
      status: string;
      triggeredCondition: string;
      failureSummary: ExecutionFailureSummary;
    };
    expect(wData.paused).toBe(true);
    expect(wData.status).toBe('paused');
    expect(wData.triggeredCondition).toBe('paused');
    expect(wData.failureSummary.groupCount).toBe(1);
    expect(wData.failureSummary.groups[0].itemIds).toHaveLength(1);
    expect(postUsersCount).toBe(2); // Row 1 + Row 2 (Row 3 has NOT run yet!)
    expect(putUsersCount).toBe(2);

    // Patch Row 2 while execution is paused
    const failedItemId = wData.failureSummary.groups[0].itemIds[0];
    const patchRes = await callMcp('patch_execution_item', {
      executionId: execId,
      itemId: failedItemId,
      setFields: { email: 'u2.fixed@corp.local' },
      reason: 'Fix Row 2 email while paused',
    });
    expect(patchRes.isError).toBe(false);

    // Resume in-place in the SAME execution!
    const resumeRes = await callMcp('resume_execution', {
      executionId: execId,
      retryFailed: true,
      waitForCompletion: true,
    });
    expect(resumeRes.isError).toBe(false);
    const rData = resumeRes.data as {
      done: boolean;
      status: string;
      failureSummary: ExecutionFailureSummary;
    };
    expect(rData.done).toBe(true);
    expect(rData.status).toBe('completed');
    expect(rData.failureSummary.totalFailedItems).toBe(0);
    expect(rData.failureSummary.successCount).toBe(3);
    expect(rData.failureSummary.failedCount).toBe(0);

    // CRITICAL: POST ran ONLY 3 times (Row 1, Row 2 once, Row 3) — NO duplicate POST on Row 2!
    expect(postUsersCount).toBe(3);
    expect(putUsersCount).toBe(4); // Row 1 + Row 2 fail + Row 2 retry OK + Row 3
    expect(users).toHaveLength(3);
    expect(users[1].email).toBe('u2.fixed@corp.local');

    // Also verify stopping a paused execution exits cleanly as 'stopped'
    const runToStop = await callMcp('run_workflow_dev', {
      workflowId: wfId,
      env: 'DEV',
      mode: 'full',
      pauseOnError: true,
      waitForCompletion: true,
    });
    expect(runToStop.isError).toBe(false);
    const pausedId = (runToStop.data as { execution: { id: string }; paused: boolean }).execution.id;
    expect((runToStop.data as { paused: boolean }).paused).toBe(true);

    const stopRes = await backend.app.inject({ method: 'POST', url: `/api/executions/${pausedId}/stop` });
    expect(stopRes.statusCode).toBe(200);
    const afterStop = await callMcp('wait_for_execution', { executionId: pausedId, timeoutMs: 5000 });
    expect((afterStop.data as { status: string }).status).toBe('stopped');
  });

  it('Item 6 (concurrency > 1): pauseOnError quiesces in-flight workers cleanly before pausing and resumes remaining rows', async () => {
    const wfId = await createWorkflow('Pause On Error Concurrent', {
      nodes: [
        {
          id: 'ex_pc',
          type: 'excel_input',
          position: { x: 0, y: 0 },
          data: {
            label: 'Tax',
            config: {
              columns: ['taxId'],
              rows: [
                { taxId: '1000000000001' },
                { taxId: 'BAD-ROW-2' },
                { taxId: '1000000000003' },
                { taxId: '1000000000004' },
                { taxId: '1000000000005' },
              ],
            },
          },
        },
        {
          id: 'lp_pc',
          type: 'loop',
          position: { x: 220, y: 0 },
          data: { label: 'Loop Concurrent', config: { concurrency: 2, delayMs: 0, stopOnConsecutiveErrors: 5 } },
        },
        {
          id: 'ht_pc',
          type: 'http_request',
          position: { x: 440, y: 0 },
          data: {
            label: 'POST Tax',
            config: {
              connectionId: DEMO_CONNECTION_ID,
              method: 'POST',
              path: '/api/v1/tax-records',
              bodyMode: 'mapped',
              bodyExpression: '{{loop.item}}',
            },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'ex_pc', target: 'lp_pc' },
        { id: 'e2', source: 'lp_pc', sourceHandle: 'item', target: 'ht_pc' },
      ],
    });

    const start = await callMcp('run_workflow_dev', {
      workflowId: wfId,
      env: 'DEV',
      mode: 'full',
      pauseOnError: true,
      waitForCompletion: true,
    });
    expect(start.isError).toBe(false);
    const sData = start.data as {
      execution: ExecutionDetail;
      paused: boolean;
      failureSummary: ExecutionFailureSummary;
    };
    expect(sData.paused).toBe(true);
    expect(sData.execution.status).toBe('paused');
    expect(sData.failureSummary.groups[0].itemIds).toHaveLength(1);

    const patchRes = await callMcp('patch_execution_item', {
      executionId: sData.execution.id,
      itemId: sData.failureSummary.groups[0].itemIds[0],
      setFields: { taxId: '1000000000002' },
      reason: 'Fix Row 2 taxId in concurrent paused run',
    });
    expect(patchRes.isError).toBe(false);

    const resumed = await callMcp('resume_execution', {
      executionId: sData.execution.id,
      retryFailed: true,
      waitForCompletion: true,
    });
    expect(resumed.isError).toBe(false);
    const rData = resumed.data as {
      status: string;
      done: boolean;
      failureSummary: ExecutionFailureSummary;
    };
    expect(rData.done).toBe(true);
    expect(rData.status).toBe('completed');
    expect(rData.failureSummary.totalFailedItems).toBe(0);
    expect(rData.failureSummary.successCount).toBe(5);
    expect(rData.failureSummary.failedCount).toBe(0);
  });

  it('wait_for_execution wakes early on stopOnFailCount threshold and can stop the run', async () => {
    const rows = Array.from({ length: 12 }, (_, idx) => ({ idx }));
    const wfId = await createWorkflow('Slow Fail Threshold', {
      nodes: [
        {
          id: 'ex_sf',
          type: 'excel_input',
          position: { x: 0, y: 0 },
          data: { label: 'Rows', config: { columns: ['idx'], rows } },
        },
        {
          id: 'lp_sf',
          type: 'loop',
          position: { x: 200, y: 0 },
          data: { label: 'Loop', config: { concurrency: 1, delayMs: 0, stopOnConsecutiveErrors: 50 } },
        },
        {
          id: 'ht_sf',
          type: 'http_request',
          position: { x: 400, y: 0 },
          data: {
            label: 'Slow Fail',
            config: {
              connectionId: DEMO_CONNECTION_ID,
              method: 'POST',
              path: '/api/v1/slow-fail',
              bodyMode: 'mapped',
              bodyExpression: '{{loop.item}}',
            },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'ex_sf', target: 'lp_sf' },
        { id: 'e2', source: 'lp_sf', sourceHandle: 'item', target: 'ht_sf' },
      ],
    });

    const start = await callMcp('run_workflow_dev', {
      workflowId: wfId,
      env: 'DEV',
      mode: 'full',
      waitForCompletion: false,
    });
    const execId = (start.data as { execution: { id: string } }).execution.id;

    const waited = await callMcp('wait_for_execution', {
      executionId: execId,
      timeoutMs: 15_000,
      stopOnFailCount: 3,
      stopExecutionOnThreshold: true,
    });
    expect(waited.isError).toBe(false);
    const wData = waited.data as {
      triggeredCondition: string;
      failureSummary: ExecutionFailureSummary;
    };
    expect(wData.triggeredCondition).toBe('fail_threshold');
    expect(wData.failureSummary.totalFailedItems).toBeGreaterThanOrEqual(3);
    expect(wData.failureSummary.groupCount).toBe(1);
    expect(slowFailCount).toBeLessThan(12);
  });

  it('AC #5: EVERY MCP supervision tool strictly rejects PROD executions', async () => {
    const wfId = await createWorkflow('PROD Guardrail Flow', {
      nodes: [
        {
          id: 'ex_prod',
          type: 'excel_input',
          position: { x: 0, y: 0 },
          data: { label: 'Rows', config: { columns: ['taxId'], rows: [{ taxId: 'BAD-PROD' }] } },
        },
        {
          id: 'lp_prod',
          type: 'loop',
          position: { x: 200, y: 0 },
          data: { label: 'Loop', config: { concurrency: 1, delayMs: 0, stopOnConsecutiveErrors: 5 } },
        },
        {
          id: 'ht_prod',
          type: 'http_request',
          position: { x: 400, y: 0 },
          data: {
            label: 'POST Tax',
            config: {
              connectionId: DEMO_CONNECTION_ID,
              method: 'POST',
              path: '/api/v1/tax-records',
              bodyMode: 'mapped',
              bodyExpression: '{{loop.item}}',
            },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'ex_prod', target: 'lp_prod' },
        { id: 'e2', source: 'lp_prod', sourceHandle: 'item', target: 'ht_prod' },
      ],
    });

    // Trigger a legitimate human PROD execution with confirmProd: true via REST API
    const prodStart = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: wfId, env: 'PROD', mode: 'full', confirmProd: true },
    });
    expect(prodStart.statusCode).toBe(202);
    const prodExecId = prodStart.json().execution.id as string;

    // Wait for PROD run via REST API
    let prodItemId = '';
    for (let i = 0; i < 60; i++) {
      const det = (await backend.app.inject({ method: 'GET', url: `/api/executions/${prodExecId}` })).json()
        .item as ExecutionDetail;
      if (det.status !== 'running') {
        prodItemId = det.itemLogs[0]?.id ?? '';
        break;
      }
      await new Promise((r) => setTimeout(r, 30));
    }
    expect(prodItemId).toBeTruthy();

    // Verify ALL MCP tools reject PROD!
    const checks = [
      await callMcp('run_workflow_dev', { workflowId: wfId, env: 'PROD', mode: 'full' }),
      await callMcp('run_workflow_dev', {
        workflowId: wfId,
        env: 'DEV',
        mode: 'resume_incomplete',
        parentExecutionId: prodExecId,
      }),
      await callMcp('run_workflow_dev', {
        workflowId: wfId,
        env: 'DEV',
        mode: 'retry_failed',
        parentExecutionId: prodExecId,
      }),
      await callMcp('get_execution_detail', { executionId: prodExecId }),
      await callMcp('get_failure_summary', { executionId: prodExecId }),
      await callMcp('wait_for_execution', { executionId: prodExecId, timeoutMs: 2000 }),
      await callMcp('patch_execution_item', {
        executionId: prodExecId,
        itemId: prodItemId,
        setFields: { taxId: '1234567890123' },
        reason: 'Attempt PROD patch via MCP',
      }),
      await callMcp('patch_execution_items', {
        executionId: prodExecId,
        reason: 'Attempt PROD batch patch via MCP',
        patches: [{ itemId: prodItemId, setFields: { taxId: '1234567890123' } }],
      }),
      await callMcp('resume_execution', { executionId: prodExecId }),
    ];

    for (const c of checks) {
      expect(c.isError).toBe(true);
      expect(c.text).toMatch(/PROD|guardrail/i);
    }
  });
});
