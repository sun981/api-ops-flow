import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './server.js';

// Plan suggested 3,000 rows; each row spawns a child process (~45 ms), so 1,000 keeps the suite fast
// while the context/loop payload is still far above what the old per-row payload could sustain.
const ROW_COUNT = 1000;

describe('Code node with large Excel input (payload slimming E2E)', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-code-large-'));
  let backend: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    backend = await buildApp({ dataDir: tempDir, serveStatic: false });
  });

  afterAll(async () => {
    await backend.app.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const columns = ['id', ...Array.from({ length: 29 }, (_, c) => `col${c}`)];
  const rows = Array.from({ length: ROW_COUNT }, (_, i) =>
    Object.fromEntries(columns.map((c) => [c, c === 'id' ? `R${i}` : `ข้อมูล ${i}-${c}`]))
  );

  async function runCodeInLoop(code: string, inputs: Array<{ name: string; value: string }>, mode: string) {
    const wf = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: {
        name: `Large input ${mode}`,
        defaultEnv: 'DEV',
        graph: {
          nodes: [
            {
              id: 'excel_1',
              type: 'excel_input',
              position: { x: 0, y: 0 },
              data: { label: 'Rows', config: { columns, rows } },
            },
            {
              id: 'lp1',
              type: 'loop',
              position: { x: 200, y: 0 },
              data: { label: 'Loop', config: { concurrency: 4, delayMs: 0, stopOnConsecutiveErrors: 5 } },
            },
            {
              id: 'code1',
              type: 'code',
              position: { x: 400, y: 0 },
              data: { label: 'Code', config: { language: 'javascript', inputs, code } },
            },
          ],
          edges: [
            { id: 'e1', source: 'excel_1', target: 'lp1' },
            { id: 'e2', source: 'lp1', sourceHandle: 'item', target: 'code1' },
          ],
        },
      },
    });
    expect(wf.statusCode).toBe(201);
    const start = await backend.app.inject({
      method: 'POST',
      url: '/api/executions/run',
      payload: { workflowId: wf.json().item.id, env: 'DEV', mode },
    });
    expect(start.statusCode).toBe(202);
    const execId = start.json().execution.id as string;
    for (let i = 0; i < 1500; i++) {
      const res = await backend.app.inject({ method: 'GET', url: `/api/executions/${execId}` });
      const item = res.json().item as {
        status: string;
        successCount: number;
        nodeRuns: Array<{ nodeId: string; output: Record<string, unknown> }>;
      };
      if (item.status !== 'running') return item;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('execution timed out');
  }

  it('per-row Code that reads only inputs completes for every row', async () => {
    const item = await runCodeInLoop(
      'return { id: inputs.id };',
      [{ name: 'id', value: '{{loop.item.id}}' }],
      'full'
    );
    expect(item.status).toBe('completed');
    expect(item.successCount).toBe(ROW_COUNT);
  }, 240_000);

  it('context is still sent when the code references it', async () => {
    const item = await runCodeInLoop(
      'return { n: context.excel_1.rows.length };',
      [],
      'test_first_row'
    );
    expect(item.status).toBe('completed');
    const run = item.nodeRuns.find((r) => r.nodeId === 'code1');
    expect(JSON.stringify(run?.output)).toContain(`"n":${ROW_COUNT}`);
  }, 120_000);
});
