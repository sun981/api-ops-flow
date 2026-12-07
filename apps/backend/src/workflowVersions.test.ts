import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './server.js';
import { getLatestWorkflowVersionNumber } from './services/versionService.js';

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
