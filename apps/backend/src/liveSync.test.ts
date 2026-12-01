import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LIVE_EVENT_FORBIDDEN_KEYS, type WorkflowLiveEvent } from '@api-ops/shared';
import { buildApp } from './server.js';
import { emitWorkflowEvent, nowIso, subscribeWorkflowEvents } from './services/workflowEvents.js';

type Backend = Awaited<ReturnType<typeof buildApp>>;

function simpleGraph(label: string) {
  return {
    nodes: [
      {
        id: 'excel_1',
        type: 'excel_input',
        position: { x: 40, y: 100 },
        data: { label, config: { columns: [], rows: [], sheets: [], hasHeader: true } },
      },
    ],
    edges: [],
  };
}

describe('live workflow sync: revision & conflict guard', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-live-'));
  let backend: Backend;
  let mcpToken = '';

  beforeAll(async () => {
    backend = await buildApp({ dataDir: tempDir, serveStatic: false });
    const settingsRes = await backend.app.inject({ method: 'GET', url: '/api/mcp/settings' });
    mcpToken = settingsRes.json().token as string;
  });

  afterAll(async () => {
    await backend.app.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const callTool = async (name: string, args: Record<string, unknown>) => {
    const res = await backend.app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${mcpToken}` },
      payload: { jsonrpc: '2.0', id: Date.now(), method: 'tools/call', params: { name, arguments: args } },
    });
    const result = res.json().result as { isError: boolean; content: Array<{ text: string }> };
    expect(result.isError).toBe(false);
    return JSON.parse(result.content[0].text) as Record<string, unknown>;
  };

  const createWorkflow = async (name = 'Live Sync WF') => {
    const res = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: { name, defaultEnv: 'DEV', graph: simpleGraph('Sheet A') },
    });
    expect(res.statusCode).toBe(201);
    return res.json().item as { id: string; revision: number };
  };

  const getRevision = async (id: string) => {
    const res = await backend.app.inject({ method: 'GET', url: `/api/workflows/${id}` });
    return (res.json().item as { revision: number }).revision;
  };

  const put = (id: string, payload: Record<string, unknown>) =>
    backend.app.inject({ method: 'PUT', url: `/api/workflows/${id}`, payload });

  it('PUT with stale expectedRevision returns 409 workflow_conflict', async () => {
    const wf = await createWorkflow();
    expect(wf.revision).toBe(1);

    const ok = await put(wf.id, { graph: simpleGraph('Sheet B'), expectedRevision: 1 });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().item.revision).toBe(2);

    const stale = await put(wf.id, { graph: simpleGraph('Sheet C'), expectedRevision: 1 });
    expect(stale.statusCode).toBe(409);
    const body = stale.json();
    expect(body.error).toBe('workflow_conflict');
    expect(body.current.revision).toBe(2);
    expect(typeof body.current.updatedAt).toBe('string');
    expect(body.current.reviewStatus).toBeDefined();
    expect(body.current.graph).toBeUndefined();
    expect(await getRevision(wf.id)).toBe(2);
  });

  it('PUT with force overwrites despite stale revision', async () => {
    const wf = await createWorkflow();
    await put(wf.id, { graph: simpleGraph('Sheet B'), expectedRevision: 1 });
    const forced = await put(wf.id, { graph: simpleGraph('Sheet F'), expectedRevision: 1, force: true });
    expect(forced.statusCode).toBe(200);
    expect(forced.json().item.revision).toBe(3);
    expect(forced.json().item.graph.nodes[0].data.label).toBe('Sheet F');
  });

  it('PUT without expectedRevision stays last-write-wins', async () => {
    const wf = await createWorkflow();
    await put(wf.id, { graph: simpleGraph('Sheet B') });
    const res = await put(wf.id, { graph: simpleGraph('Sheet Z') });
    expect(res.statusCode).toBe(200);
    expect(res.json().item.revision).toBe(3);
  });

  it('PUT with no content change does not bump revision', async () => {
    const wf = await createWorkflow('Same Content');
    const res = await put(wf.id, { name: 'Same Content', graph: simpleGraph('Sheet A'), expectedRevision: 1 });
    expect(res.statusCode).toBe(200);
    expect(res.json().item.revision).toBe(1);
  });

  it('concurrent PUTs with same expectedRevision: exactly one wins', async () => {
    const wf = await createWorkflow();
    const [a, b] = await Promise.all([
      put(wf.id, { graph: simpleGraph('Tab A'), expectedRevision: 1 }),
      put(wf.id, { graph: simpleGraph('Tab B'), expectedRevision: 1 }),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    expect(await getRevision(wf.id)).toBe(2);
  });

  it('review and rotate-token do not bump revision', async () => {
    const wf = await createWorkflow();
    const review = await backend.app.inject({
      method: 'POST',
      url: `/api/workflows/${wf.id}/review`,
      payload: { status: 'approved', reviewNote: 'ok' },
    });
    expect(review.statusCode).toBe(200);
    const rotate = await backend.app.inject({
      method: 'POST',
      url: `/api/workflows/${wf.id}/automation/rotate-webhook-token`,
    });
    expect(rotate.statusCode).toBe(200);
    expect(await getRevision(wf.id)).toBe(1);
  });

  it('draft approval, rollback, and MCP upload_spreadsheet_to_node bump revision', async () => {
    const wf = await createWorkflow();

    // Draft approval
    const draft = await callTool('create_or_update_workflow_draft', {
      id: wf.id,
      name: 'Live Sync WF',
      aiSummary: 'rename sheet',
      graph: simpleGraph('Sheet From AI'),
    });
    const before1 = await getRevision(wf.id);
    const decide = await backend.app.inject({
      method: 'POST',
      url: `/api/workflows/${wf.id}/drafts/${String(draft.draftId)}/decision`,
      payload: { decision: 'approved', note: 'lgtm' },
    });
    expect(decide.statusCode).toBe(200);
    expect(await getRevision(wf.id)).toBe(before1 + 1);

    // Rollback to v1
    const versions = await backend.app.inject({ method: 'GET', url: `/api/workflows/${wf.id}/versions` });
    const items = versions.json().items as Array<{ id: string; versionNumber: number }>;
    const v1 = items.find((v) => v.versionNumber === 1)!;
    const before2 = await getRevision(wf.id);
    const rb = await backend.app.inject({
      method: 'POST',
      url: `/api/workflows/${wf.id}/versions/${v1.id}/rollback`,
    });
    expect(rb.statusCode).toBe(200);
    expect(await getRevision(wf.id)).toBe(before2 + 1);

    // MCP spreadsheet upload
    const before3 = await getRevision(wf.id);
    await callTool('upload_spreadsheet_to_node', {
      workflowId: wf.id,
      fileName: 'batch.csv',
      csvText: 'email\nalice@corp.th\n',
    });
    expect(await getRevision(wf.id)).toBe(before3 + 1);
  });

  it('existing DB without revision column migrates to revision 1', async () => {
    const oldDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-oldschema-'));
    const raw = new DatabaseSync(path.join(oldDir, 'api-ops.db'));
    raw.exec(`
      CREATE TABLE workflows (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        graph_json TEXT NOT NULL,
        is_locked INTEGER NOT NULL DEFAULT 0,
        default_env TEXT NOT NULL DEFAULT 'DEV',
        created_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    const now = new Date().toISOString();
    raw
      .prepare('INSERT INTO workflows (id, name, graph_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run('wf_legacy', 'Legacy', JSON.stringify(simpleGraph('Legacy')), now, now);
    raw.close();

    const legacy = await buildApp({ dataDir: oldDir, serveStatic: false });
    try {
      const res = await legacy.app.inject({ method: 'GET', url: '/api/workflows/wf_legacy' });
      expect(res.statusCode).toBe(200);
      expect(res.json().item.revision).toBe(1);
    } finally {
      await legacy.app.close();
      fs.rmSync(oldDir, { recursive: true, force: true });
    }
  });
});

describe('live workflow sync: event bus & stream', () => {
  it('workflow event bus isolates listener errors', () => {
    const received: unknown[] = [];
    const offThrow = subscribeWorkflowEvents(() => {
      throw new Error('listener boom');
    });
    const offCollect = subscribeWorkflowEvents((ev) => received.push(ev));
    try {
      expect(() =>
        emitWorkflowEvent({ type: 'workflow.deleted', workflowId: 'wf_bus', at: nowIso(), actorType: 'human' })
      ).not.toThrow();
      expect(received).toEqual([
        expect.objectContaining({ type: 'workflow.deleted', workflowId: 'wf_bus' }),
      ]);
    } finally {
      offThrow();
      offCollect();
    }
  });

  it('events stream sends hello then forwarded events', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-stream-'));
    const srv = await buildApp({ dataDir: dir, serveStatic: false });
    const controller = new AbortController();
    try {
      const address = await srv.app.listen({ port: 0, host: '127.0.0.1' });
      const res = await fetch(`${address}/api/events/stream`, { signal: controller.signal });
      expect(res.headers.get('content-type') ?? '').toMatch(/^text\/event-stream/);
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let text = '';
      const readUntil = async (needle: string) => {
        const deadline = Date.now() + 5000;
        while (!text.includes(needle)) {
          if (Date.now() > deadline) throw new Error(`timed out waiting for ${needle}; got: ${text}`);
          const { value, done } = await reader.read();
          if (done) throw new Error(`stream ended before ${needle}`);
          text += decoder.decode(value, { stream: true });
        }
      };
      await readUntil('"type":"hello"');
      // Single multiplexed stream per tab: active-task events ride the same connection
      await readUntil('"type":"active:snapshot"');
      emitWorkflowEvent({ type: 'workflow.deleted', workflowId: 'wf_x', at: nowIso(), actorType: 'human' });
      await readUntil('"workflowId":"wf_x"');
    } finally {
      controller.abort();
      await srv.app.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('live workflow sync: emit sites', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-emit-'));
  let backend: Backend;
  let mcpToken = '';

  beforeAll(async () => {
    backend = await buildApp({ dataDir: tempDir, serveStatic: false });
    const settingsRes = await backend.app.inject({ method: 'GET', url: '/api/mcp/settings' });
    mcpToken = settingsRes.json().token as string;
  });

  afterAll(async () => {
    await backend.app.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  async function collect(fn: () => Promise<void>): Promise<WorkflowLiveEvent[]> {
    const events: WorkflowLiveEvent[] = [];
    const off = subscribeWorkflowEvents((ev) => events.push(ev));
    try {
      await fn();
    } finally {
      off();
    }
    return events;
  }

  const callTool = async (name: string, args: Record<string, unknown>) => {
    const res = await backend.app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${mcpToken}` },
      payload: { jsonrpc: '2.0', id: Date.now(), method: 'tools/call', params: { name, arguments: args } },
    });
    const result = res.json().result as { isError: boolean; content: Array<{ text: string }> };
    expect(result.isError).toBe(false);
    return JSON.parse(result.content[0].text) as Record<string, unknown>;
  };

  const createWorkflow = async () => {
    const res = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: { name: 'Emit WF', defaultEnv: 'DEV', graph: simpleGraph('Sheet A') },
    });
    return res.json().item as { id: string; revision: number };
  };

  const SECRET = 'Bearer SUPER_SECRET_TOKEN_123';

  function secretGraph() {
    return {
      nodes: [
        ...simpleGraph('Sheet A').nodes,
        {
          id: 'http_1',
          type: 'http_request',
          position: { x: 400, y: 100 },
          data: {
            label: 'POST thing',
            config: {
              method: 'POST',
              url: 'https://example.invalid/api',
              headers: [{ key: 'Authorization', value: SECRET, enabled: true }],
              bodyMode: 'raw',
              rawBody: '{}',
            },
          },
        },
      ],
      edges: [{ id: 'e1', source: 'excel_1', target: 'http_1' }],
    };
  }

  function expectSecretFree(ev: WorkflowLiveEvent) {
    for (const key of LIVE_EVENT_FORBIDDEN_KEYS) {
      expect(Object.keys(ev)).not.toContain(key);
    }
    expect(JSON.stringify(ev)).not.toContain('SUPER_SECRET_TOKEN_123');
  }

  it('MCP draft submit emits secret-free draft.updated', async () => {
    const wf = await createWorkflow();
    let draftId = '';
    const events = await collect(async () => {
      const out = await callTool('create_or_update_workflow_draft', {
        id: wf.id,
        name: 'Emit WF',
        aiSummary: 'add http',
        graph: secretGraph(),
      });
      draftId = String(out.draftId);
    });
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'draft.updated',
        workflowId: wf.id,
        draftId,
        draftRevision: 1,
        status: 'pending_review',
        actorType: 'agent',
      })
    );
    for (const e of events) expectSecretFree(e);
  });

  it('MCP upload_spreadsheet_to_node emits workflow.updated as agent with bumped revision', async () => {
    const wf = await createWorkflow();
    const events = await collect(async () => {
      await callTool('upload_spreadsheet_to_node', {
        workflowId: wf.id,
        fileName: 'b.csv',
        csvText: 'email\nbob@corp.th\n',
      });
    });
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'workflow.updated', workflowId: wf.id, actorType: 'agent', revision: 2 })
    );
    for (const e of events) expectSecretFree(e);
  });

  it('draft approval emits draft.updated and workflow.updated', async () => {
    const wf = await createWorkflow();
    const out = await callTool('create_or_update_workflow_draft', {
      id: wf.id,
      name: 'Emit WF',
      graph: simpleGraph('Approved Sheet'),
    });
    const events = await collect(async () => {
      const res = await backend.app.inject({
        method: 'POST',
        url: `/api/workflows/${wf.id}/drafts/${String(out.draftId)}/decision`,
        payload: { decision: 'approved', note: 'ok' },
      });
      expect(res.statusCode).toBe(200);
    });
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'draft.updated', draftId: out.draftId, status: 'approved', actorType: 'human' })
    );
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'workflow.updated', workflowId: wf.id, revision: 2 })
    );
  });

  it('comment create/update/delete emit comments.changed with nodeId', async () => {
    const wf = await createWorkflow();
    let commentId = '';
    const created = await collect(async () => {
      const res = await backend.app.inject({
        method: 'POST',
        url: `/api/workflows/${wf.id}/comments`,
        payload: { nodeId: 'excel_1', body: 'check this sheet' },
      });
      commentId = res.json().item.id as string;
    });
    const updated = await collect(async () => {
      await backend.app.inject({
        method: 'PATCH',
        url: `/api/workflows/${wf.id}/comments/${commentId}`,
        payload: { resolved: true },
      });
    });
    const deleted = await collect(async () => {
      await backend.app.inject({ method: 'DELETE', url: `/api/workflows/${wf.id}/comments/${commentId}` });
    });
    for (const batch of [created, updated, deleted]) {
      expect(batch).toContainEqual(
        expect.objectContaining({ type: 'comments.changed', workflowId: wf.id, nodeId: 'excel_1' })
      );
      for (const e of batch) {
        expect(JSON.stringify(e)).not.toContain('check this sheet');
      }
    }
  });

  it('workflow create, PUT, review, and DELETE emit created/updated/updated/deleted', async () => {
    let id = '';
    const createdEvents = await collect(async () => {
      id = (await createWorkflow()).id;
    });
    expect(createdEvents).toContainEqual(
      expect.objectContaining({ type: 'workflow.created', workflowId: id, revision: 1, actorType: 'human' })
    );

    const putEvents = await collect(async () => {
      await backend.app.inject({ method: 'PUT', url: `/api/workflows/${id}`, payload: { graph: simpleGraph('B') } });
    });
    expect(putEvents).toContainEqual(expect.objectContaining({ type: 'workflow.updated', workflowId: id, revision: 2 }));

    const reviewEvents = await collect(async () => {
      await backend.app.inject({
        method: 'POST',
        url: `/api/workflows/${id}/review`,
        payload: { status: 'approved' },
      });
    });
    expect(reviewEvents).toContainEqual(
      expect.objectContaining({ type: 'workflow.updated', workflowId: id, revision: 2, reviewStatus: 'approved' })
    );

    const deleteEvents = await collect(async () => {
      await backend.app.inject({ method: 'DELETE', url: `/api/workflows/${id}` });
    });
    expect(deleteEvents).toContainEqual(expect.objectContaining({ type: 'workflow.deleted', workflowId: id }));
  });

  it('project delete emits workflow.updated for unassigned workflows', async () => {
    const proj = await backend.app.inject({ method: 'POST', url: '/api/projects', payload: { name: 'Temp Project' } });
    const projectId = proj.json().item.id as string;
    const wfRes = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: { name: 'In Project', defaultEnv: 'DEV', projectId, graph: simpleGraph('P') },
    });
    const wfId = wfRes.json().item.id as string;
    const events = await collect(async () => {
      await backend.app.inject({ method: 'DELETE', url: `/api/projects/${projectId}` });
    });
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'workflow.updated', workflowId: wfId, projectId: null, revision: 1 })
    );
  });
});
