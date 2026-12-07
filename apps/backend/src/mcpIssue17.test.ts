import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SDK_MANIFEST } from '@api-ops/shared';
import { buildApp } from './server.js';
import { DEMO_CONNECTION_ID, DEMO_DB_CONNECTION_ID } from './db/seed.js';
import { detectInnerTruncation } from './services/mcpAuditService.js';

describe('Issue #17 — MCP Round-Trip & Context Optimization Suite', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-issue17-'));
  const mockApi = Fastify({ logger: false });
  let mockPort = 0;
  let backend: Awaited<ReturnType<typeof buildApp>>;
  let mcpToken = '';

  async function rpc(method: string, params: Record<string, unknown> = {}) {
    const res = await backend.app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${mcpToken}` },
      payload: {
        jsonrpc: '2.0',
        id: `i17_${Date.now()}_${Math.random()}`,
        method,
        params,
      },
    });
    expect(res.statusCode).toBe(200);
    return res.json() as {
      result?: {
        isError?: boolean;
        content?: Array<{ type: string; text: string }>;
        tools?: Array<{ name: string; description: string; inputSchema: unknown }>;
        instructions?: string;
      };
      error?: { message: string };
    };
  }

  async function callMcp(toolName: string, args: Record<string, unknown> = {}) {
    const body = await rpc('tools/call', { name: toolName, arguments: args });
    const text = body.result?.content?.[0]?.text ?? body.error?.message ?? '';
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return {
      isError: Boolean(body.result?.isError || body.error),
      text,
      data,
    };
  }

  beforeAll(async () => {
    const users = new Map<string, Record<string, unknown>>();
    mockApi.get('/api/v1/users', async (req) => {
      const q = (req.query as { search?: string }).search?.toLowerCase() ?? '';
      const matched = Array.from(users.values()).filter(
        (u) => !q || String(u.email ?? '').toLowerCase().includes(q)
      );
      return { status: 'ok', data: { items: matched, total: matched.length } };
    });

    mockApi.post('/api/v1/users', async (req, reply) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const id = `u_${users.size + 1}`;
      const record = {
        id,
        email: body.email,
        firstName: body.firstName ?? 'Test',
        departmentCode: body.departmentCode ?? 'ENG',
        version: 1,
        createdAt: '2026-12-07T00:00:00Z',
      };
      users.set(id, record);
      return reply.code(201).send({ status: 'ok', data: record });
    });

    await mockApi.listen({ port: 0, host: '127.0.0.1' });
    const addr = mockApi.server.address();
    mockPort = typeof addr === 'object' && addr ? addr.port : 0;
    process.env.DEMO_API_BASE_URL = `http://127.0.0.1:${mockPort}`;

    backend = await buildApp({ dataDir: tempDir, serveStatic: false, enableScheduler: false });
    await backend.app.inject({ method: 'PUT', url: '/api/mcp/settings', payload: { enabled: true } });
    const rot = await backend.app.inject({ method: 'POST', url: '/api/mcp/settings/rotate-token' });
    mcpToken = rot.json().token as string;
  });

  afterAll(async () => {
    await backend.app.close();
    await mockApi.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('1. tools/list schema is strictly < 20,000 chars with all 37 tools including get_workspace_context & patch_workflow_draft', async () => {
    const listRes = await rpc('tools/list');
    const tools = listRes.result?.tools ?? [];
    const serialized = JSON.stringify({ tools });

    expect(tools.length).toBe(37);
    expect(serialized.length).toBeLessThan(20_000);

    const names = tools.map((t) => t.name);
    expect(names).toContain('get_workspace_context');
    expect(names).toContain('patch_workflow_draft');

    // Initialize instructions point to get_workspace_context, sdk/cheatsheet, nodes/reference, patch_workflow_draft, inspectNodeIds
    const initRes = await rpc('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'issue17-test', version: '1.0' },
    });
    const instr = initRes.result?.instructions ?? '';
    expect(instr).toContain('get_workspace_context');
    expect(instr).toContain('sdk/cheatsheet');
    expect(instr).toContain('nodes/reference');
    expect(instr).toContain('patch_workflow_draft');
    expect(instr).toContain('inspectNodeIds');
  });

  it('2. sdk/cheatsheet is auto-generated from SDK_MANIFEST, covers all 36 functions, and is < 3,500 chars', async () => {
    const res = await callMcp('get_handbook_page', { id: 'sdk/cheatsheet' });
    expect(res.isError).toBe(false);
    const page = res.data as { id: string; title: string; markdown: string };
    expect(page.id).toBe('sdk/cheatsheet');
    expect(page.markdown.length).toBeLessThan(3_500);
    expect(page.markdown.length).toBeGreaterThan(1_000);

    // Every single function in SDK_MANIFEST must appear in sdk/cheatsheet
    expect(SDK_MANIFEST.length).toBe(36);
    for (const fn of SDK_MANIFEST) {
      expect(page.markdown, `Missing ${fn.ns}.${fn.name}`).toContain(`${fn.name}(`);
    }

    // Verify metadata says generated: true
    const list = await callMcp('list_handbook_pages', { group: 'Code SDK' });
    const items = (list.data as { items: Array<{ id: string; generated: boolean }> }).items;
    expect(items.find((p) => p.id === 'sdk/cheatsheet')?.generated).toBe(true);
  });

  it('3. get_handbook_page and get_wiki_page support single id, batch ids[], missingIds without crashing, and batch limit <= 10', async () => {
    // Batch Handbook read with 1 missing id
    const hbBatch = await callMcp('get_handbook_page', {
      ids: ['nodes/reference', 'sdk/cheatsheet', 'does/not-exist'],
    });
    expect(hbBatch.isError).toBe(false);
    const hbData = hbBatch.data as {
      pages: Array<{ id: string; title: string; markdown: string }>;
      count: number;
      missingIds: string[];
      validIds: string[];
    };
    expect(hbData.count).toBe(2);
    expect(hbData.pages.map((p) => p.id)).toEqual(['nodes/reference', 'sdk/cheatsheet']);
    expect(hbData.missingIds).toEqual(['does/not-exist']);
    expect(hbData.validIds).toContain('sdk/cheatsheet');

    // Batch > 10 rejected cleanly
    const tooManyHb = await callMcp('get_handbook_page', {
      ids: Array.from({ length: 11 }, (_, i) => `id_${i}`),
    });
    expect(tooManyHb.isError).toBe(true);
    expect(tooManyHb.text).toMatch(/at most 10/i);

    // Batch Wiki read with 1 missing id (and usages omitted by default)
    const wikiBatch = await callMcp('get_wiki_page', {
      ids: ['wiki_page_demo_create_user', 'wiki_page_demo_update_user_quirk', 'wiki_missing_xyz'],
    });
    expect(wikiBatch.isError).toBe(false);
    const wikiData = wikiBatch.data as {
      pages: Array<{ id: string; title: string; usages?: unknown }>;
      count: number;
      missingIds: string[];
    };
    expect(wikiData.count).toBe(2);
    expect(wikiData.pages.map((p) => p.id)).toEqual([
      'wiki_page_demo_create_user',
      'wiki_page_demo_update_user_quirk',
    ]);
    expect(wikiData.pages.every((p) => p.usages === undefined)).toBe(true);
    expect(wikiData.missingIds).toEqual(['wiki_missing_xyz']);

    // Single id backward compatibility still works
    const singleWiki = await callMcp('get_wiki_page', { id: 'wiki_page_demo_create_user' });
    expect(singleWiki.isError).toBe(false);
    expect((singleWiki.data as { page: { id: string } }).page.id).toBe('wiki_page_demo_create_user');
  });

  it('4. get_workspace_context bootstraps connections (zero secrets), shelves+pages, handbook index & customNodes in 1 call', async () => {
    // Add a DB connection with secret password + connectionString to verify ZERO secret leakage
    const dbSecretPass = 'super-secret-pg-pass-98765';
    const httpSecretHeader = 'secret-bearer-token-abcde12345';
    await backend.app.inject({
      method: 'POST',
      url: '/api/connections',
      payload: {
        name: 'Secret Check HTTP',
        kind: 'http',
        envs: {
          DEV: {
            baseUrl: 'https://dev.example.com',
            headers: [{ key: 'Authorization', value: `Bearer ${httpSecretHeader}`, isSecret: true, enabled: true }],
          },
          UAT: { baseUrl: 'https://uat.example.com', headers: [] },
          PROD: { baseUrl: 'https://prod.example.com', headers: [] },
        },
      },
    });
    await backend.app.inject({
      method: 'POST',
      url: '/api/connections',
      payload: {
        name: 'Secret Check DB',
        kind: 'database',
        envs: {
          DEV: {
            baseUrl: '',
            headers: [],
            dbConfig: {
              dialect: 'postgres',
              host: 'db.internal',
              port: 5432,
              database: 'hr',
              username: 'svc',
              password: dbSecretPass,
              connectionString: `postgres://svc:${dbSecretPass}@db.internal:5432/hr`,
            },
          },
          UAT: { baseUrl: '', headers: [] },
          PROD: { baseUrl: '', headers: [] },
        },
      },
    });

    const res = await callMcp('get_workspace_context', {});
    expect(res.isError).toBe(false);
    // Security invariant: NEVER leak any secret value, header secret, DB password, or connection string!
    expect(res.text).not.toContain('demo-secret-key-2026');
    expect(res.text).not.toContain(httpSecretHeader);
    expect(res.text).not.toContain(dbSecretPass);

    const ctx = res.data as {
      connections: Array<{ id: string; kind: string }>;
      wikiShelves: Array<{ id: string; name: string; pages: Array<{ id: string; title: string; httpMethod?: string; path?: string }> }>;
      handbookPages: Array<{ id: string; title: string; group: string }>;
      recommendedHandbookIds: string[];
      customNodes: unknown[];
      workflowCount: number;
      workflows?: unknown[];
    };

    expect(ctx.connections.some((c) => c.id === DEMO_CONNECTION_ID)).toBe(true);
    expect(ctx.connections.some((c) => c.id === DEMO_DB_CONNECTION_ID)).toBe(true);
    expect(ctx.wikiShelves.length).toBeGreaterThanOrEqual(1);
    expect(ctx.wikiShelves.some((s) => s.pages.some((p) => p.id === 'wiki_page_demo_create_user'))).toBe(true);
    expect(ctx.handbookPages.some((p) => p.id === 'sdk/cheatsheet')).toBe(true);
    expect(ctx.handbookPages.some((p) => p.id === 'nodes/reference')).toBe(true);
    expect(ctx.recommendedHandbookIds).toEqual(['nodes/reference', 'sdk/cheatsheet']);
    expect(typeof ctx.workflowCount).toBe('number');
    expect(ctx.workflows).toBeUndefined();
    expect(res.text.length).toBeLessThan(8_000);
  });

  it('5. create_or_update_workflow_draft & patch_workflow_draft auto-layout omitted positions/edge IDs, preserve excel rows, force pending_review & block PROD', async () => {
    const initialRows = [
      { id: 'E1', name: 'Somchai', salary: '฿50,000' },
      { id: 'E2', name: 'Suda', salary: '60,000 บาท' },
    ];

    // Create workflow WITHOUT any node.position or edge.id
    const createRes = await callMcp('create_or_update_workflow_draft', {
      name: 'Issue 17 AutoLayout & Patch Flow',
      graph: {
        nodes: [
          {
            id: 'ex_in',
            type: 'excel_input',
            data: {
              label: 'Employees',
              config: {
                fileName: 'emp.xlsx',
                columns: ['id', 'name', 'salary'],
                rows: initialRows,
                hasHeader: true,
              },
            },
          },
          {
            id: 'code_norm',
            type: 'code',
            data: {
              label: 'Normalize',
              config: {
                language: 'javascript',
                inputs: [{ name: 'rows', value: '{{ex_in.rows}}' }],
                code: "console.log('count=' + inputs.rows.length); return inputs.rows.map(r => ({ id: r.id, name: r.name, salary: sdk.num.parse(r.salary) }));",
              },
            },
          },
          {
            id: 'wait_old',
            type: 'wait',
            data: { label: 'Temp Wait', config: { delayMs: 10 } },
          },
        ],
        edges: [
          { source: 'ex_in', target: 'code_norm' },
          { source: 'code_norm', target: 'wait_old' },
        ],
      },
    });
    expect(createRes.isError).toBe(false);
    const created = createRes.data as { id: string; draftId: string; reviewStatus: string };
    expect(created.reviewStatus).toBe('pending_review');

    // Verify stored graph got valid non-overlapping positions and deterministic edge IDs
    const restWf = (await backend.app.inject({ method: 'GET', url: `/api/workflows/${created.id}` })).json().item;
    expect(restWf.graph.edges.map((e: { id: string }) => e.id)).toEqual([
      'e_ex_in_code_norm',
      'e_code_norm_wait_old',
    ]);
    const posEx = restWf.graph.nodes.find((n: { id: string }) => n.id === 'ex_in').position;
    const posCode = restWf.graph.nodes.find((n: { id: string }) => n.id === 'code_norm').position;
    expect(posEx.x).toBeLessThan(posCode.x);

    // Surgical patch via patch_workflow_draft: update code_norm, remove wait_old (auto-removes dangling edge), add code_summary without position
    const patchRes = await callMcp('patch_workflow_draft', {
      workflowId: created.id,
      draftId: created.draftId,
      changeSummary: 'Replace wait_old with code_summary and adjust log line',
      removeNodeIds: ['wait_old'],
      upsertNodes: [
        {
          id: 'code_norm',
          data: {
            config: {
              code: "console.log('patched_count=' + inputs.rows.length); return inputs.rows.map(r => ({ id: r.id, name: r.name, salary: sdk.num.parse(r.salary) }));",
            },
          },
        },
        {
          id: 'code_summary',
          type: 'code',
          data: {
            label: 'Total Salary',
            config: {
              language: 'javascript',
              inputs: [{ name: 'items', value: '{{code_norm}}' }],
              code: "const total = sdk.arr.sum(inputs.items, 'salary'); console.log('total=' + total); return { total, count: inputs.items.length };",
            },
          },
        },
      ],
      upsertEdges: [{ source: 'code_norm', target: 'code_summary' }],
    });
    expect(patchRes.isError).toBe(false);
    const patched = patchRes.data as {
      draftId: string;
      draftRevision: number;
      status: string;
      reviewStatus: string;
      activeWorkflowModified: boolean;
      patchSummary: {
        addedNodeIds: string[];
        updatedNodeIds: string[];
        removedNodeIds: string[];
        removedDanglingEdgeIds: string[];
        addedEdgeIds: string[];
      };
    };
    expect(patched.status).toBe('pending_review');
    expect(patched.reviewStatus).toBe('pending_review');
    expect(patched.activeWorkflowModified).toBe(false);
    expect(patched.patchSummary.removedNodeIds).toEqual(['wait_old']);
    expect(patched.patchSummary.removedDanglingEdgeIds).toEqual(['e_code_norm_wait_old']);
    expect(patched.patchSummary.updatedNodeIds).toEqual(['code_norm']);
    expect(patched.patchSummary.addedNodeIds).toEqual(['code_summary']);
    expect(patched.patchSummary.addedEdgeIds).toEqual(['e_code_norm_code_summary']);

    // Verify excel_input rows preserved in the patched draft & code_norm kept its inputs[]
    const draftDetail = (
      await backend.app.inject({ method: 'GET', url: `/api/workflows/${created.id}/drafts/${patched.draftId}` })
    ).json().item;
    const savedEx = draftDetail.draftSnapshot.graph.nodes.find((n: { id: string }) => n.id === 'ex_in');
    const savedNorm = draftDetail.draftSnapshot.graph.nodes.find((n: { id: string }) => n.id === 'code_norm');
    const savedSum = draftDetail.draftSnapshot.graph.nodes.find((n: { id: string }) => n.id === 'code_summary');
    expect(savedEx.data.config.rows).toEqual(initialRows);
    expect(savedNorm.data.config.inputs).toEqual([{ name: 'rows', value: '{{ex_in.rows}}' }]);
    expect(savedSum.position.x).toBeGreaterThan(savedNorm.position.x);

    // Run patched draft with inspectNodeIds[] -> returns BOTH outputs + Code logs[] in 1 turn!
    const runRes = await callMcp('run_workflow_dev', {
      workflowId: created.id,
      draftId: patched.draftId,
      env: 'DEV',
      mode: 'full',
      inspectNodeIds: ['code_norm', 'code_summary'],
    });
    expect(runRes.isError).toBe(false);
    const runData = runRes.data as {
      execution: {
        status: string;
        outputIncludedForNodeIds: string[];
        nodeRuns: Array<{ nodeId: string; output?: unknown; logs?: string[]; outputOmitted?: boolean }>;
      };
    };
    expect(runData.execution.status).toBe('completed');
    expect(runData.execution.outputIncludedForNodeIds).toEqual(['code_norm', 'code_summary']);

    const nrEx = runData.execution.nodeRuns.find((n) => n.nodeId === 'ex_in')!;
    const nrNorm = runData.execution.nodeRuns.find((n) => n.nodeId === 'code_norm')!;
    const nrSum = runData.execution.nodeRuns.find((n) => n.nodeId === 'code_summary')!;
    expect(nrEx.outputOmitted).toBe(true);
    expect(nrNorm.logs).toEqual(['patched_count=2']);
    expect(nrSum.output).toEqual({ total: 110000, count: 2 });
    expect(nrSum.logs).toEqual(['total=110000']);

    // Guardrail: PROD execution still blocked!
    const prodBlocked = await callMcp('run_workflow_dev', {
      workflowId: created.id,
      draftId: patched.draftId,
      env: 'PROD',
      mode: 'full',
    });
    expect(prodBlocked.isError).toBe(true);
    expect(prodBlocked.text).toMatch(/PROD|guardrail/i);
  });

  it('6. get_execution_detail(nodeId=<loop>) on 8 items has innerTruncated=false and itemView="summary" returns compact items', async () => {
    const rows = Array.from({ length: 8 }, (_, i) => ({
      empCode: `EMP-00${i + 1}`,
      email: `emp${i + 1}@thai-corp.co.th`,
      firstName: `Employee${i + 1}`,
      departmentCode: i % 2 === 0 ? 'ENG' : 'HR',
    }));

    const wfRes = await callMcp('create_or_update_workflow_draft', {
      name: 'Issue 17 8-Item Loop Compaction Flow',
      graph: {
        nodes: [
          {
            id: 'ex_8',
            type: 'excel_input',
            data: { label: '8 Employees', config: { columns: ['empCode', 'email', 'firstName', 'departmentCode'], rows } },
          },
          {
            id: 'lp_8',
            type: 'loop',
            data: { label: 'Sync Loop', config: { concurrency: 2, delayMs: 0 } },
          },
          {
            id: 'http_get',
            type: 'http_request',
            data: {
              label: 'Lookup User',
              config: {
                connectionId: DEMO_CONNECTION_ID,
                method: 'GET',
                path: '/api/v1/users?search={{loop.item.email}}',
                bodyMode: 'none',
              },
            },
          },
          {
            id: 'http_post',
            type: 'http_request',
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
          {
            id: 'merge_8',
            type: 'merge',
            data: {
              label: 'Collect Result',
              config: {
                mode: 'collect',
                includeOriginalRow: false,
                extraFields: [
                  { key: 'email', expression: '{{loop.item.email}}' },
                  { key: 'userId', expression: '{{http_post.body.data.id}}' },
                ],
              },
            },
          },
        ],
        edges: [
          { source: 'ex_8', target: 'lp_8' },
          { source: 'lp_8', sourceHandle: 'item', target: 'http_get' },
          { source: 'http_get', target: 'http_post' },
          { source: 'http_post', target: 'merge_8' },
        ],
      },
    });
    expect(wfRes.isError).toBe(false);
    const wfId = (wfRes.data as { id: string }).id;

    const runRes = await callMcp('run_workflow_dev', {
      workflowId: wfId,
      env: 'DEV',
      mode: 'full',
      inspectNodeIds: ['ex_8', 'lp_8'],
    });
    expect(runRes.isError).toBe(false);
    // Multi-node inspectNodeIds with small upstream node + 8-item loop stays completely untruncated
    expect(detectInnerTruncation(runRes.data)).toBe(false);
    const execId = (runRes.data as { execution: { id: string } }).execution.id;

    // Inspect loop node directly via get_execution_detail(nodeId="lp_8")
    const loopDetailRes = await callMcp('get_execution_detail', {
      executionId: execId,
      nodeId: 'lp_8',
    });
    expect(loopDetailRes.isError).toBe(false);
    expect(detectInnerTruncation(loopDetailRes.data)).toBe(false);

    const loopNr = (
      loopDetailRes.data as {
        execution: {
          nodeRuns: Array<{
            nodeId: string;
            output: {
              items: Array<{
                itemIndex: number;
                steps: Array<Record<string, unknown>>;
                extra: Record<string, unknown>;
              }>;
            };
          }>;
        };
      }
    ).execution.nodeRuns[0];
    expect(loopNr.nodeId).toBe('lp_8');
    expect(loopNr.output.items).toHaveLength(8);
    // Steps inside loop output are condensed (no requestBody/responseBody/maskedHeaders bloat)
    const firstStep = loopNr.output.items[0].steps[0];
    expect(firstStep.nodeId).toBe('http_get');
    expect(firstStep.nodeType).toBe('http_request');
    expect(firstStep.ok).toBe(true);
    expect(firstStep.httpStatus).toBe(200);
    expect(firstStep.requestBody).toBeUndefined();
    expect(firstStep.responseBody).toBeUndefined();
    expect(firstStep.maskedHeaders).toBeUndefined();

    // Check mcp_audit_logs recorded innerTruncated === false for that get_execution_detail call
    const auditRes = await backend.app.inject({
      method: 'GET',
      url: `/api/mcp/audit?toolName=get_execution_detail&executionId=${execId}`,
    });
    expect(auditRes.statusCode).toBe(200);
    const auditRow = auditRes.json().items[0];
    expect(auditRow.wasTruncated).toBe(false);
    expect(auditRow.innerTruncated).toBe(false);

    // Compare itemView="summary" vs itemView="full"
    const fullItemsRes = await callMcp('get_execution_detail', {
      executionId: execId,
      itemFilter: 'all',
      itemLimit: 8,
      omitNodeRuns: true,
      itemView: 'full',
    });
    const summaryItemsRes = await callMcp('get_execution_detail', {
      executionId: execId,
      itemFilter: 'all',
      itemLimit: 8,
      omitNodeRuns: true,
      itemView: 'summary',
    });
    expect(summaryItemsRes.isError).toBe(false);
    expect(summaryItemsRes.text.length).toBeLessThan(fullItemsRes.text.length * 0.6);

    const summaryExec = (
      summaryItemsRes.data as {
        execution: {
          itemView: string;
          itemLogs: Array<Record<string, unknown>>;
        };
      }
    ).execution;
    expect(summaryExec.itemView).toBe('summary');
    expect(summaryExec.itemLogs).toHaveLength(8);
    const firstSummaryItem = summaryExec.itemLogs[0];
    expect(firstSummaryItem.itemIndex).toBe(0);
    expect(firstSummaryItem.status).toBe('success');
    expect(firstSummaryItem.httpStatus).toBe(201);
    expect(firstSummaryItem.requestBody).toBeUndefined();
    expect(firstSummaryItem.responseBody).toBeUndefined();
    expect(firstSummaryItem.originalRow).toBeUndefined();
  });
});
