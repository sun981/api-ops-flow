import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './server.js';
import type { WorkflowGraph } from '@api-ops/shared';
import {
  getLatestWorkflowVersionNumber,
  getWorkflowVersionKeep,
  isLayoutOnlyChange,
} from './services/versionService.js';

type Backend = Awaited<ReturnType<typeof buildApp>>;

function graph(label: string, rows: unknown[][] = []) {
  return {
    nodes: [
      {
        id: 'excel_1',
        type: 'excel_input',
        position: { x: 40, y: 100 },
        data: { label, config: { columns: [], rows, sheets: [], hasHeader: true } },
      },
    ],
    edges: [],
  };
}

describe('workflow versions: next number via max()', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-wfv-'));
  let backend: Backend;
  let mcpToken = '';

  beforeAll(async () => {
    backend = await buildApp({ dataDir: tempDir, serveStatic: false });
    mcpToken = (await backend.app.inject({ method: 'GET', url: '/api/mcp/settings' })).json()
      .token as string;
  });

  afterAll(async () => {
    await backend.app.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const createWorkflow = async (name: string) => {
    const res = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: { name, defaultEnv: 'DEV', graph: graph('Sheet A') },
    });
    expect(res.statusCode).toBe(201);
    return res.json().item as { id: string };
  };

  const rename = (id: string, name: string) =>
    backend.app.inject({ method: 'PUT', url: `/api/workflows/${id}`, payload: { name } });

  it('version numbers keep increasing', async () => {
    const wf = await createWorkflow('V0');
    for (const n of ['V1', 'V2', 'V3']) {
      expect((await rename(wf.id, n)).statusCode).toBe(200);
    }
    const res = await backend.app.inject({ method: 'GET', url: `/api/workflows/${wf.id}/versions` });
    const nums = (res.json().items as Array<{ versionNumber: number }>).map((v) => v.versionNumber);
    expect(nums).toEqual([4, 3, 2, 1]);
  });

  it('getLatestWorkflowVersionNumber', async () => {
    const wf = await createWorkflow('L0');
    await rename(wf.id, 'L1');
    await rename(wf.id, 'L2');
    await rename(wf.id, 'L3');
    expect(await getLatestWorkflowVersionNumber(backend.dbCtx, wf.id)).toBe(4);
    expect(await getLatestWorkflowVersionNumber(backend.dbCtx, 'wf_missing')).toBe(0);
  });

  it('draft base version', async () => {
    const wf = await createWorkflow('D0');
    await rename(wf.id, 'D1');
    await rename(wf.id, 'D2');
    await rename(wf.id, 'D3');
    const res = await backend.app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${mcpToken}` },
      payload: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'create_or_update_workflow_draft',
          arguments: { id: wf.id, name: 'D3', aiSummary: 'x', graph: graph('From AI') },
        },
      },
    });
    const out = JSON.parse(res.json().result.content[0].text) as { draftId: string };
    const row = backend.dbCtx.sqlite
      .prepare('SELECT base_version_number AS n FROM workflow_change_drafts WHERE id = ?')
      .get(out.draftId) as { n: number };
    expect(row.n).toBe(4);
  });
});

function bigRows(n: number, cols = 30): string[][] {
  return Array.from({ length: n }, (_, r) =>
    Array.from({ length: cols }, (_, c) => `r${r}c${c}-value`)
  );
}

describe('workflow versions: metadata-only list', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-wfv2-'));
  let backend: Backend;

  beforeAll(async () => {
    backend = await buildApp({ dataDir: tempDir, serveStatic: false });
  });

  afterAll(async () => {
    await backend.app.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const create = async (name: string, g: ReturnType<typeof graph>) => {
    const res = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: { name, defaultEnv: 'DEV', graph: g },
    });
    expect(res.statusCode).toBe(201);
    return res.json().item as { id: string };
  };

  it('versions list has no graph', async () => {
    const wf = await create('Big', graph('Big', bigRows(2000)));
    await backend.app.inject({ method: 'PUT', url: `/api/workflows/${wf.id}`, payload: { name: 'Big 2' } });
    await backend.app.inject({ method: 'PUT', url: `/api/workflows/${wf.id}`, payload: { name: 'Big 3' } });
    const res = await backend.app.inject({ method: 'GET', url: `/api/workflows/${wf.id}/versions` });
    expect(res.statusCode).toBe(200);
    expect(res.body.length).toBeLessThan(10_000);
    const items = res.json().items as Array<Record<string, unknown>>;
    expect(items).toHaveLength(3);
    for (const it of items) {
      expect('graph' in it).toBe(false);
      expect(it.nodeCount).toBe(1);
      expect(it.edgeCount).toBe(0);
    }
  });

  it('rollback returns a summary', async () => {
    const wf = await create('RB', graph('RB-A'));
    await backend.app.inject({ method: 'PUT', url: `/api/workflows/${wf.id}`, payload: { name: 'RB2', graph: graph('RB-B') } });
    const versions = (
      await backend.app.inject({ method: 'GET', url: `/api/workflows/${wf.id}/versions` })
    ).json().items as Array<{ id: string; versionNumber: number }>;
    const v1 = versions.find((v) => v.versionNumber === 1)!;
    const res = await backend.app.inject({
      method: 'POST',
      url: `/api/workflows/${wf.id}/versions/${v1.id}/rollback`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.version.graph).toBeUndefined();
    expect(body.version.nodeCount).toBe(1);
    expect(body.item.graph).toEqual(graph('RB-A'));
  });

  it('boot backfill fills counts once', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-wfv3-'));
    try {
      const b1 = await buildApp({ dataDir: dir, serveStatic: false });
      const res = await b1.app.inject({
        method: 'POST',
        url: '/api/workflows',
        payload: { name: 'BF', defaultEnv: 'DEV', graph: graph('BF') },
      });
      const id = res.json().item.id as string;
      b1.dbCtx.sqlite.exec('UPDATE workflow_versions SET node_count = NULL, edge_count = NULL');
      await b1.app.close();
      try { b1.dbCtx.sqlite.close(); } catch { /* already closed by hook */ }

      const counts = async () => {
        const b = await buildApp({ dataDir: dir, serveStatic: false });
        const r = await b.app.inject({ method: 'GET', url: `/api/workflows/${id}/versions` });
        const items = r.json().items as Array<{ nodeCount: number; edgeCount: number }>;
        await b.app.close();
        try { b.dbCtx.sqlite.close(); } catch { /* already closed by hook */ }
        return items.map((i) => [i.nodeCount, i.edgeCount]);
      };
      expect(await counts()).toEqual([[1, 0]]);
      expect(await counts()).toEqual([[1, 0]]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

function delayGraph(delayMs: number, x = 40): WorkflowGraph {
  return {
    nodes: [
      {
        id: 'wait_1',
        type: 'wait',
        position: { x, y: 100 },
        data: { label: 'Wait', config: { delayMs } },
      },
    ],
    edges: [],
  } as unknown as WorkflowGraph;
}

describe('workflow versions: layout-only skip + retention', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-wfv4-'));
  let backend: Backend;

  beforeAll(async () => {
    backend = await buildApp({ dataDir: tempDir, serveStatic: false });
  });

  afterEach(() => {
    delete process.env.WORKFLOW_VERSION_KEEP;
  });

  afterAll(async () => {
    await backend.app.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const create = async (name: string, g: WorkflowGraph) => {
    const res = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: { name, defaultEnv: 'DEV', graph: g },
    });
    expect(res.statusCode).toBe(201);
    return res.json().item as { id: string; revision: number };
  };
  const put = (id: string, payload: Record<string, unknown>) =>
    backend.app.inject({ method: 'PUT', url: `/api/workflows/${id}`, payload });
  const versions = async (id: string) =>
    (await backend.app.inject({ method: 'GET', url: `/api/workflows/${id}/versions` })).json()
      .items as Array<{ id: string; versionNumber: number }>;

  it('isLayoutOnlyChange', () => {
    const base = delayGraph(100);
    expect(isLayoutOnlyChange(base, delayGraph(100, 500))).toBe(true);
    expect(isLayoutOnlyChange(base, delayGraph(100))).toBe(true);
    expect(isLayoutOnlyChange(base, delayGraph(200))).toBe(false);
    const withEdge = { ...base, edges: [{ id: 'e1', source: 'a', target: 'b' }] } as unknown as WorkflowGraph;
    expect(isLayoutOnlyChange(base, withEdge)).toBe(false);
    const renamed = delayGraph(100);
    renamed.nodes[0].data.label = 'Renamed';
    expect(isLayoutOnlyChange(base, renamed)).toBe(false);
  });

  it('layout-only save makes no version but bumps revision', async () => {
    const wf = await create('Layout', delayGraph(100));
    const before = (await versions(wf.id)).length;
    const r1 = await put(wf.id, { graph: delayGraph(100, 300) });
    const r2 = await put(wf.id, { graph: delayGraph(100, 600) });
    expect(r2.json().item.revision).toBe(wf.revision + 2);
    expect(r1.statusCode).toBe(200);
    expect((await versions(wf.id)).length).toBe(before);
  });

  it('config change makes a version', async () => {
    const wf = await create('Config', delayGraph(100));
    const before = (await versions(wf.id)).length;
    await put(wf.id, { graph: delayGraph(250) });
    expect((await versions(wf.id)).length).toBe(before + 1);
  });

  it('retention keeps the newest N and rollback to a pruned version is 404', async () => {
    process.env.WORKFLOW_VERSION_KEEP = '5';
    const wf = await create('Retention', delayGraph(0));
    const v1 = (await versions(wf.id))[0];
    for (let i = 1; i <= 8; i += 1) await put(wf.id, { graph: delayGraph(i * 10) });
    const nums = (await versions(wf.id)).map((v) => v.versionNumber);
    expect(nums).toEqual([9, 8, 7, 6, 5]);
    const res = await backend.app.inject({
      method: 'POST',
      url: `/api/workflows/${wf.id}/versions/${v1.id}/rollback`,
    });
    expect(res.statusCode).toBe(404);
  });

  it('getWorkflowVersionKeep parsing', () => {
    expect(getWorkflowVersionKeep()).toBe(50);
    process.env.WORKFLOW_VERSION_KEEP = '0';
    expect(getWorkflowVersionKeep()).toBe(0);
    process.env.WORKFLOW_VERSION_KEEP = '2';
    expect(getWorkflowVersionKeep()).toBe(5);
    process.env.WORKFLOW_VERSION_KEEP = '99999';
    expect(getWorkflowVersionKeep()).toBe(10000);
    process.env.WORKFLOW_VERSION_KEEP = '12.9';
    expect(getWorkflowVersionKeep()).toBe(12);
    process.env.WORKFLOW_VERSION_KEEP = 'abc';
    expect(getWorkflowVersionKeep()).toBe(50);
  });

  it('keep=0 keeps all versions', async () => {
    process.env.WORKFLOW_VERSION_KEEP = '0';
    const wf = await create('KeepAll', delayGraph(0));
    for (let i = 1; i <= 8; i += 1) await put(wf.id, { graph: delayGraph(i * 10) });
    expect((await versions(wf.id)).length).toBe(9);
  });
});
