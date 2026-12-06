import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './server.js';
import { capMcpPayload } from './routes/mcpContextHelpers.js';
import {
  detectInnerTruncation,
  estimateMcpTokens,
  recordMcpAuditLog,
  sanitizeMcpArgsForAudit,
} from './services/mcpAuditService.js';
import { checkRbacPermission } from './services/authService.js';

describe('MCP Audit & Context Telemetry', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-mcp-audit-'));
  let backend: Awaited<ReturnType<typeof buildApp>>;
  let mcpToken = '';

  beforeAll(async () => {
    backend = await buildApp({ dataDir: tempDir, serveStatic: false, enableScheduler: false });
    await backend.app.inject({
      method: 'PUT',
      url: '/api/mcp/settings',
      payload: { enabled: true },
    });
    const rot = await backend.app.inject({
      method: 'POST',
      url: '/api/mcp/settings/rotate-token',
    });
    mcpToken = rot.json().token as string;
  });

  afterAll(async () => {
    await backend.app.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  describe('Sanitization, Token Estimation & Compaction Helpers', () => {
    it('redacts secret keys, Bearer strings, and large base64 payloads without mutating inputs', () => {
      const secretVal = 'super-secret-token-xyz-99999';
      const bigBase64 = 'A'.repeat(500);
      const input = {
        workflowId: 'wf_demo',
        password: 'my-db-password',
        headers: {
          Authorization: `Bearer ${secretVal}`,
          'X-API-Key': 'key-12345',
          'Content-Type': 'application/json',
        },
        note: `Captured header Authorization: Bearer ${secretVal}`,
        contentBase64: bigBase64,
        avatar: `data:image/png;base64,${bigBase64}`,
      };

      const { sanitizedJson, originalChars } = sanitizeMcpArgsForAudit(input);
      expect(originalChars).toBeGreaterThan(1_000);
      expect(sanitizedJson).toBeTruthy();
      expect(sanitizedJson).not.toContain(secretVal);
      expect(sanitizedJson).not.toContain('my-db-password');
      expect(sanitizedJson).not.toContain('key-12345');
      expect(sanitizedJson).not.toContain(bigBase64);
      expect(sanitizedJson).toContain('[REDACTED]');
      expect(sanitizedJson).toContain('[BASE64_OMITTED: 500 chars]');
      expect(sanitizedJson).toContain('[DATA_URI_BASE64_OMITTED:');
      expect(sanitizedJson).toContain('wf_demo');
      // Ensure original object was not mutated
      expect(input.password).toBe('my-db-password');
    });

    it('estimates tokens cleanly for English/JSON and Thai text', () => {
      expect(estimateMcpTokens('')).toBe(0);
      const enTokens = estimateMcpTokens('{"status":"ok","items":[1,2,3]}');
      expect(enTokens).toBeGreaterThan(4);
      const thTokens = estimateMcpTokens('ทดสอบระบบตรวจสอบบริบทของเอ็มซีพี');
      expect(thTokens).toBeGreaterThan(10);
    });

    it('detects inner truncation markers accurately', () => {
      expect(detectInnerTruncation({ ok: true, items: [1, 2, 3] })).toBe(false);
      expect(detectInnerTruncation({ items: [{ _truncated: true, _omitted: 5 }] })).toBe(true);
      expect(detectInnerTruncation({ note: 'hello… [truncated: 5000 chars total]' })).toBe(true);
      expect(detectInnerTruncation({ sampleResponseTruncated: true })).toBe(true);
    });

    it('returns capStage metadata from capMcpPayload', () => {
      const small = capMcpPayload({ ok: true }, { maxChars: 2_000 });
      expect(small.truncated).toBe(false);
      expect(small.capStage).toBe('none');

      const huge = capMcpPayload(
        {
          rows: Array.from({ length: 200 }, (_, i) => ({
            id: i,
            payload: 'X'.repeat(500),
          })),
        },
        { maxChars: 2_000, toolName: 'get_execution_detail' }
      );
      expect(huge.truncated).toBe(true);
      expect(huge.originalChars).toBeGreaterThan(50_000);
      expect(huge.text.length).toBeLessThanOrEqual(2_000);
      expect(['pass_1', 'pass_2', 'pass_3', 'pass_4', 'hard_fallback']).toContain(huge.capStage);
    });
  });

  describe('End-to-end /mcp Audit Logging, Analytics, Export & Pruning', () => {
    it('logs auth_error without leaking the wrong token, and skips ping', async () => {
      const badToken = 'wrong-secret-token-never-log-me-777';
      const unauth = await backend.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          authorization: `Bearer ${badToken}`,
          'user-agent': 'test-mcp-client/1.0',
        },
        payload: { jsonrpc: '2.0', id: 'auth_1', method: 'tools/list' },
      });
      expect(unauth.statusCode).toBe(401);

      // Ping should not create an audit log
      const pingRes = await backend.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: `Bearer ${mcpToken}` },
        payload: { jsonrpc: '2.0', id: 'ping_1', method: 'ping' },
      });
      expect(pingRes.statusCode).toBe(200);

      const listRes = await backend.app.inject({
        method: 'GET',
        url: '/api/mcp/audit?status=auth_error',
      });
      expect(listRes.statusCode).toBe(200);
      const listBody = listRes.json();
      expect(listBody.total).toBeGreaterThanOrEqual(1);
      const authItem = listBody.items[0];
      expect(authItem.httpStatus).toBe(401);
      expect(authItem.clientInfo).toContain('test-mcp-client');

      const detailRes = await backend.app.inject({
        method: 'GET',
        url: `/api/mcp/audit/${authItem.id}`,
      });
      expect(detailRes.statusCode).toBe(200);
      expect(JSON.stringify(detailRes.json())).not.toContain(badToken);

      const pingList = await backend.app.inject({
        method: 'GET',
        url: '/api/mcp/audit?rpcMethod=ping',
      });
      expect(pingList.json().total).toBe(0);
    });

    it('records initialize, tools/list, tools/call (ok + tool_error), redacts upload base64, and builds stats + exports', async () => {
      // 1. initialize
      const initRes = await backend.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: `Bearer ${mcpToken}` },
        payload: {
          jsonrpc: '2.0',
          id: 'init_1',
          method: 'initialize',
          params: { clientInfo: { name: 'antigravity-test', version: '2.0' } },
        },
      });
      expect(initRes.statusCode).toBe(200);

      // 2. tools/list
      const toolsListRes = await backend.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: `Bearer ${mcpToken}` },
        payload: { jsonrpc: '2.0', id: 'tl_1', method: 'tools/list' },
      });
      expect(toolsListRes.statusCode).toBe(200);

      // 3. tools/call ok (list_connections)
      const connCall = await backend.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: `Bearer ${mcpToken}` },
        payload: {
          jsonrpc: '2.0',
          id: 'tc_1',
          method: 'tools/call',
          params: { name: 'list_connections', arguments: {} },
        },
      });
      expect(connCall.statusCode).toBe(200);
      const connText = connCall.json().result.content[0].text as string;

      // 4. tools/call tool_error (unknown tool)
      const errCall = await backend.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: `Bearer ${mcpToken}` },
        payload: {
          jsonrpc: '2.0',
          id: 'tc_err',
          method: 'tools/call',
          params: { name: 'nonexistent_tool_xyz', arguments: { secret: 'hide-me' } },
        },
      });
      expect(errCall.statusCode).toBe(200);
      expect(errCall.json().result.isError).toBe(true);

      // 5. tools/call upload_file with base64 -> verify base64 omitted in audit args
      const sampleBase64 = Buffer.from('colA,colB\n1,2\n' + 'x'.repeat(200)).toString('base64');
      const uploadCall = await backend.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: `Bearer ${mcpToken}` },
        payload: {
          jsonrpc: '2.0',
          id: 'tc_up',
          method: 'tools/call',
          params: {
            name: 'upload_file',
            arguments: {
              fileName: 'audit-sample.csv',
              contentBase64: sampleBase64,
            },
          },
        },
      });
      expect(uploadCall.statusCode).toBe(200);

      // Verify list_connections audit log stores exact returned text & chars
      const connLogs = await backend.app.inject({
        method: 'GET',
        url: '/api/mcp/audit?toolName=list_connections',
      });
      expect(connLogs.statusCode).toBe(200);
      const connLogItem = connLogs.json().items[0];
      expect(connLogItem.status).toBe('ok');
      expect(connLogItem.responseChars).toBe(connText.length);
      expect(connLogItem.wasTruncated).toBe(false);
      expect(connLogItem.capStage).toBe('none');

      const connDetail = await backend.app.inject({
        method: 'GET',
        url: `/api/mcp/audit/${connLogItem.id}`,
      });
      expect(connDetail.json().item.responseBody).toBe(connText);

      // Verify upload_file base64 was omitted from stored requestArgsJson
      const upLogs = await backend.app.inject({
        method: 'GET',
        url: '/api/mcp/audit?toolName=upload_file',
      });
      const upDetail = await backend.app.inject({
        method: 'GET',
        url: `/api/mcp/audit/${upLogs.json().items[0].id}`,
      });
      expect(upDetail.json().item.requestArgsJson).toContain('[BASE64_OMITTED:');
      expect(upDetail.json().item.requestArgsJson).not.toContain(sampleBase64);

      // Verify tool_error secret redacted
      const errLogs = await backend.app.inject({
        method: 'GET',
        url: '/api/mcp/audit?toolName=nonexistent_tool_xyz',
      });
      const errDetail = await backend.app.inject({
        method: 'GET',
        url: `/api/mcp/audit/${errLogs.json().items[0].id}`,
      });
      expect(errDetail.json().item.status).toBe('tool_error');
      expect(errDetail.json().item.requestArgsJson).not.toContain('hide-me');

      // Verify stats endpoint
      const statsRes = await backend.app.inject({
        method: 'GET',
        url: '/api/mcp/audit/stats',
      });
      expect(statsRes.statusCode).toBe(200);
      const stats = statsRes.json();
      expect(stats.totalCalls).toBeGreaterThanOrEqual(5);
      expect(stats.toolCallCount).toBeGreaterThanOrEqual(3);
      expect(stats.errorCount).toBeGreaterThanOrEqual(2);
      expect(stats.retentionMaxRows).toBe(5000);
      expect(stats.catalogStats.toolsCount).toBeGreaterThan(20);
      expect(stats.catalogStats.totalSchemaChars).toBeGreaterThan(5_000);
      expect(stats.byTool.some((t: { toolName: string }) => t.toolName === 'list_connections')).toBe(true);

      // Verify JSONL export
      const jsonlRes = await backend.app.inject({
        method: 'GET',
        url: '/api/mcp/audit/export?format=jsonl',
      });
      expect(jsonlRes.statusCode).toBe(200);
      expect(jsonlRes.headers['content-type']).toContain('application/x-ndjson');
      const jsonlLines = jsonlRes.body.trim().split('\n');
      expect(jsonlLines.length).toBeGreaterThanOrEqual(5);
      const firstLine = JSON.parse(jsonlLines[0]);
      expect(firstLine).toHaveProperty('rpcMethod');
      expect(firstLine).toHaveProperty('responseChars');
      expect(firstLine).toHaveProperty('responseBody');

      // Verify CSV export
      const csvRes = await backend.app.inject({
        method: 'GET',
        url: '/api/mcp/audit/export?format=csv',
      });
      expect(csvRes.statusCode).toBe(200);
      expect(csvRes.headers['content-type']).toContain('text/csv');
      expect(csvRes.body).toContain('raw_response_chars');
      expect(csvRes.body).toContain('was_truncated');
    });

    it('enforces rolling auto-prune retention and Admin-only DELETE RBAC', async () => {
      // RBAC check
      expect(checkRbacPermission('admin', 'DELETE', '/api/mcp/audit')).toBeNull();
      expect(checkRbacPermission('builder', 'DELETE', '/api/mcp/audit')).toBeTruthy();
      expect(checkRbacPermission('operator', 'DELETE', '/api/mcp/audit')).toBeTruthy();
      expect(checkRbacPermission('operator', 'GET', '/api/mcp/audit')).toBeNull();

      // Clear first
      const clr = await backend.app.inject({ method: 'DELETE', url: '/api/mcp/audit' });
      expect(clr.statusCode).toBe(200);

      // Insert 15 synthetic rows with maxRows: 8 -> should retain only latest 8
      for (let i = 0; i < 15; i += 1) {
        recordMcpAuditLog(
          backend.dbCtx,
          {
            rpcMethod: 'tools/call',
            toolName: `tool_${String(i).padStart(2, '0')}`,
            status: 'ok',
            durationMs: 10 + i,
            rawResponseChars: 40_000,
            responseChars: 12_000,
            wasTruncated: true,
            capStage: 'pass_2',
            responseBody: `{"idx":${i}}`,
            createdAt: new Date(Date.UTC(2026, 11, 1, 0, 0, i)).toISOString(),
          },
          { maxRows: 8 }
        );
      }

      const listRes = await backend.app.inject({
        method: 'GET',
        url: '/api/mcp/audit?truncatedOnly=true',
      });
      expect(listRes.statusCode).toBe(200);
      const body = listRes.json();
      expect(body.total).toBe(8);
      expect(body.items[0].toolName).toBe('tool_14');
      expect(body.items[7].toolName).toBe('tool_07');
      expect(body.items[0].capStage).toBe('pass_2');
    });

    it('verifies blind-test-driven MCP improvements: nodes/reference, slim tools/list, Demo Wiki sync, bounded usages, Code logs, sdk.num บาท, omitNodeRuns & run_to_node hint', async () => {
      const rpc = async (method: string, params: Record<string, unknown> = {}) => {
        const res = await backend.app.inject({
          method: 'POST',
          url: '/mcp',
          headers: { authorization: `Bearer ${mcpToken}` },
          payload: { jsonrpc: '2.0', id: `imp_${Math.random()}`, method, params },
        });
        expect(res.statusCode).toBe(200);
        return res.json();
      };

      // 1. Slimmed tools/list + nodes/reference Handbook page
      const toolsList = await rpc('tools/list');
      const draftTool = toolsList.result.tools.find(
        (t: { name: string }) => t.name === 'create_or_update_workflow_draft'
      );
      expect(draftTool.description.length).toBeLessThan(1_800);
      expect(draftTool.description).toContain("get_handbook_page('nodes/reference')");

      const nodesRef = await rpc('tools/call', {
        name: 'get_handbook_page',
        arguments: { id: 'nodes/reference' },
      });
      expect(nodesRef.result.isError).toBe(false);
      const nodesRefData = JSON.parse(nodesRef.result.content[0].text);
      expect(nodesRefData.markdown).toContain('http_request');
      expect(nodesRefData.markdown).toContain('db_operation');
      expect(nodesRefData.markdown).toContain('excel_input');

      // 2. Demo Wiki matches Mock API schema (expectedVersion, departmentCode, roles) & omits usages by default
      const wikiRes = await rpc('tools/call', {
        name: 'get_wiki_page',
        arguments: { id: 'wiki_page_demo_update_user_quirk' },
      });
      expect(wikiRes.result.isError).toBe(false);
      const wikiData = JSON.parse(wikiRes.result.content[0].text);
      expect(wikiData.page.requestSampleJson).toContain('expectedVersion');
      expect(wikiData.page.requestSampleJson).toContain('departmentCode');
      expect(wikiData.page.requestSampleJson).not.toContain('"_version"');
      expect(wikiData.page.usages).toBeUndefined();

      const wikiWithUsages = await rpc('tools/call', {
        name: 'get_wiki_page',
        arguments: { id: 'wiki_page_demo_create_user', includeUsages: true },
      });
      expect(JSON.parse(wikiWithUsages.result.content[0].text).page.usages).toBeDefined();

      // 3. Code node console.log + sdk.num.parse('120,000 บาท') + run_to_node hint + omitNodeRuns
      const draftRes = await rpc('tools/call', {
        name: 'create_or_update_workflow_draft',
        arguments: {
          name: 'Code Logs & Baht Test',
          graph: {
            nodes: [
              {
                id: 'code_baht',
                type: 'code',
                position: { x: 0, y: 0 },
                data: {
                  label: 'Parse Baht',
                  config: {
                    language: 'javascript',
                    inputs: [],
                    code: "const amt = sdk.num.parse('120,000 บาท'); console.log('parsed_baht=' + amt); return { amt };",
                  },
                },
              },
            ],
            edges: [],
          },
        },
      });
      expect(draftRes.result.isError).toBe(false);
      const draftJson = JSON.parse(draftRes.result.content[0].text);
      const wfId = (draftJson.id ?? draftJson.workflowId ?? draftJson.workflow?.id) as string;
      expect(wfId).toBeTruthy();

      const runRes = await rpc('tools/call', {
        name: 'run_workflow_dev',
        arguments: {
          workflowId: wfId,
          env: 'DEV',
          mode: 'run_to_node',
          targetNodeId: 'code_baht',
        },
      });
      expect(runRes.result.isError).toBe(false);
      const runData = JSON.parse(runRes.result.content[0].text);
      expect(runData.hint).toContain('target node "code_baht" output is included');
      const targetNr = runData.execution.nodeRuns.find((n: { nodeId: string }) => n.nodeId === 'code_baht');
      expect(targetNr.output).toEqual({ amt: 120000 });
      expect(targetNr.logs).toEqual(['parsed_baht=120000']);

      const execId = runData.execution.id as string;
      const drillRes = await rpc('tools/call', {
        name: 'get_execution_detail',
        arguments: { executionId: execId, nodeId: 'code_baht' },
      });
      const drillData = JSON.parse(drillRes.result.content[0].text);
      expect(drillData.execution.nodeRuns[0].logs).toEqual(['parsed_baht=120000']);

      const omitRes = await rpc('tools/call', {
        name: 'get_execution_detail',
        arguments: { executionId: execId, itemFilter: 'all', omitNodeRuns: true },
      });
      const omitData = JSON.parse(omitRes.result.content[0].text);
      expect(omitData.execution.nodeRuns).toEqual([]);
      expect(omitData.execution.nodeRunsOmitted).toBe(true);
    });
  });
});
