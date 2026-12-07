import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './server.js';

type Backend = Awaited<ReturnType<typeof buildApp>>;

function bigGraph(label: string, rowCount: number, cols = 30) {
  const rows = Array.from({ length: rowCount }, (_, r) =>
    Array.from({ length: cols }, (_, c) => `r${r}c${c}-value`)
  );
  return {
    nodes: [
      {
        id: 'excel_1',
        type: 'excel_input',
        position: { x: 40, y: 100 },
        data: { label, config: { columns: [], rows, sheets: [], hasHeader: true } },
      },
      {
        id: 'wait_1',
        type: 'wait',
        position: { x: 300, y: 100 },
        data: { label: 'Wait', config: { delayMs: 10 } },
      },
    ],
    edges: [{ id: 'e1', source: 'excel_1', target: 'wait_1' }],
  };
}

describe('GET/PUT /api/workflows ?graph=none', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-wflist-'));
  let backend: Backend;
  let wfId = '';
  const graph = bigGraph('Big', 2000);

  beforeAll(async () => {
    backend = await buildApp({ dataDir: tempDir, serveStatic: false });
    const res = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: { name: 'Big List WF', defaultEnv: 'DEV', graph },
    });
    expect(res.statusCode).toBe(201);
    wfId = res.json().item.id as string;
  });

  afterAll(async () => {
    await backend.app.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('list without graph', async () => {
    const res = await backend.app.inject({ method: 'GET', url: '/api/workflows?graph=none' });
    expect(res.statusCode).toBe(200);
    expect(res.body.length).toBeLessThan(20_000);
    const items = res.json().items as Array<Record<string, unknown>>;
    expect(items.length).toBeGreaterThan(0);
    for (const it of items) expect('graph' in it).toBe(false);
    const mine = items.find((i) => i.id === wfId)!;
    expect(mine.nodeCount).toBe(2);
    expect(mine.edgeCount).toBe(1);
    expect(mine.revision).toBe(1);
  });

  it('list default unchanged', async () => {
    const res = await backend.app.inject({ method: 'GET', url: '/api/workflows' });
    const items = res.json().items as Array<{ id: string; graph: unknown }>;
    expect(items.find((i) => i.id === wfId)!.graph).toEqual(graph);
  });

  it('PUT graph=none returns an item without graph and persists the new graph', async () => {
    const next = bigGraph('Big edited', 5);
    const res = await backend.app.inject({
      method: 'PUT',
      url: `/api/workflows/${wfId}?graph=none`,
      payload: { graph: next },
    });
    expect(res.statusCode).toBe(200);
    const item = res.json().item as Record<string, unknown>;
    expect('graph' in item).toBe(false);
    expect(item.revision).toBe(2);
    expect(item.nodeCount).toBe(2);
    expect(item.edgeCount).toBe(1);
    const got = await backend.app.inject({ method: 'GET', url: `/api/workflows/${wfId}` });
    expect(got.json().item.graph).toEqual(next);
  });

  it('PUT default still echoes the graph', async () => {
    const res = await backend.app.inject({
      method: 'PUT',
      url: `/api/workflows/${wfId}`,
      payload: { description: 'd' },
    });
    expect(res.json().item.graph).toBeDefined();
  });

  it('bad graph value is 400', async () => {
    const list = await backend.app.inject({ method: 'GET', url: '/api/workflows?graph=bogus' });
    expect(list.statusCode).toBe(400);
    const put = await backend.app.inject({
      method: 'PUT',
      url: `/api/workflows/${wfId}?graph=bogus`,
      payload: { description: 'x' },
    });
    expect(put.statusCode).toBe(400);
  });

  it('MCP list_workflows shape is unchanged', async () => {
    const token = (await backend.app.inject({ method: 'GET', url: '/api/mcp/settings' })).json()
      .token as string;
    const res = await backend.app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'list_workflows', arguments: {} },
      },
    });
    const out = JSON.parse(res.json().result.content[0].text) as {
      items: Array<Record<string, unknown>>;
    };
    expect(Object.keys(out.items[0]).sort()).toEqual(
      [
        'createdBy',
        'defaultEnv',
        'description',
        'id',
        'name',
        'projectId',
        'reviewStatus',
        'updatedAt',
      ].sort()
    );
  });
});
