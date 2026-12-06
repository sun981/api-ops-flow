import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './server.js';

describe('MCP Handbook tools', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-mcp-handbook-'));
  let backend: Awaited<ReturnType<typeof buildApp>>;
  let mcpToken = '';

  async function rpc(method: string, params: Record<string, unknown> = {}) {
    const res = await backend.app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${mcpToken}` },
      payload: { jsonrpc: '2.0', id: `hb_${Math.random()}`, method, params },
    });
    expect(res.statusCode).toBe(200);
    return res.json() as {
      result?: {
        isError?: boolean;
        content?: Array<{ type: string; text: string }>;
        tools?: Array<{ name: string; description: string }>;
      };
      error?: { message: string };
    };
  }

  async function callMcp(name: string, args: Record<string, unknown>) {
    const body = await rpc('tools/call', { name, arguments: args });
    const text = body.result?.content?.[0]?.text ?? body.error?.message ?? '';
    let data: unknown = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { isError: Boolean(body.result?.isError || body.error), text, data };
  }

  beforeAll(async () => {
    backend = await buildApp({ dataDir: tempDir, serveStatic: false });
    await backend.app.inject({ method: 'PUT', url: '/api/mcp/settings', payload: { enabled: true } });
    const rot = await backend.app.inject({ method: 'POST', url: '/api/mcp/settings/rotate-token' });
    mcpToken = rot.json().token as string;
  });

  afterAll(async () => {
    await backend.app.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('tools/list includes the Handbook tools and points Code-node authors to sdk', async () => {
    const tools = (await rpc('tools/list')).result?.tools ?? [];
    const names = tools.map((t) => t.name);
    expect(names).toContain('list_handbook_pages');
    expect(names).toContain('get_handbook_page');
    for (const tool of ['create_or_update_workflow_draft', 'create_custom_node_draft', 'update_custom_node_draft']) {
      expect(tools.find((t) => t.name === tool)?.description, tool).toContain("get_handbook_page('sdk/overview')");
    }
  });

  it('get_handbook_page returns SDK reference markdown', async () => {
    const r = await callMcp('get_handbook_page', { id: 'sdk/date' });
    expect(r.isError).toBe(false);
    const page = r.data as { id: string; title: string; markdown: string };
    expect(page.id).toBe('sdk/date');
    expect(page.title).toContain('sdk.date');
    expect(page.markdown).toContain('parse(');
  });

  it('unknown Handbook id lists valid ids (Review Focus 5)', async () => {
    const r = await callMcp('get_handbook_page', { id: 'nope' });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('Valid ids:');
    expect(r.text).toContain('sdk/overview');
  });

  it('list_handbook_pages filters by group', async () => {
    const r = await callMcp('list_handbook_pages', { group: 'Code SDK' });
    const items = (r.data as { items: Array<{ id: string; group: string }> }).items;
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((p) => p.group === 'Code SDK')).toBe(true);
    const all = await callMcp('list_handbook_pages', {});
    expect((all.data as { items: unknown[] }).items.length).toBeGreaterThan(items.length);
  });

  it('server instructions mention the sdk', async () => {
    const init = await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    expect(JSON.stringify(init.result)).toContain("get_handbook_page('sdk/overview')");
  });
});
