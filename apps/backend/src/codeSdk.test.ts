import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './server.js';
import { CODE_SDK_MODULE_URL, detectPythonBinary, runUserCode } from './services/codeRunner.js';

describe('Code SDK inside the Code node sandbox', () => {
  it('resolves the SDK module URL to shared dist', () => {
    expect(CODE_SDK_MODULE_URL).toMatch(/^file:\/\/.*\/packages\/shared\/dist\/codeSdk\/index\.js$/);
  });

  it('JS all_items can use sdk', async () => {
    const r = await runUserCode({
      language: 'javascript',
      mode: 'all_items',
      code: "return { d: sdk.date.parse('01/12/2568'), v: sdk.version };",
    });
    expect(r.result).toEqual({ d: '2025-12-01', v: '1.0.0' });
  });

  it('JS per_item can use sdk', async () => {
    const r = await runUserCode({
      language: 'javascript',
      mode: 'per_item',
      items: ['01/12/2568', '45992'],
      code: 'return sdk.date.parse(item);',
    });
    expect(r.result).toEqual(['2025-12-01', '2025-12-01']);
  });

  it('user code may declare its own sdk', async () => {
    const r = await runUserCode({ language: 'javascript', mode: 'all_items', code: 'const sdk = 1; return sdk;' });
    expect(r.result).toBe(1);
  });

  it('code without sdk still runs when SDK fails to load', async () => {
    const r = await runUserCode({
      language: 'javascript',
      mode: 'all_items',
      code: 'return 2;',
      sdkModuleUrl: 'file:///nope/x.js',
    });
    expect(r.result).toBe(2);
  });

  it('code touching sdk gets a clear error when SDK fails to load', async () => {
    await expect(
      runUserCode({
        language: 'javascript',
        mode: 'all_items',
        code: 'return sdk.num.parse("1");',
        sdkModuleUrl: 'file:///nope/x.js',
      })
    ).rejects.toThrow(/Code SDK unavailable/);
    await expect(
      runUserCode({ language: 'javascript', mode: 'all_items', code: 'return sdk.str;', sdkModuleUrl: null })
    ).rejects.toThrow(/Code SDK unavailable: module not resolved/);
  });

  it.skipIf(!detectPythonBinary())('Python touching sdk gets the JS-only error', async () => {
    await expect(
      runUserCode({ language: 'python', mode: 'all_items', code: 'return sdk.date.parse("01/12/2568")' })
    ).rejects.toThrow(/sdk is JavaScript-only/);
    const ok = await runUserCode({ language: 'python', mode: 'all_items', code: 'sdk = 3\nreturn sdk' });
    expect(ok.result).toBe(3);
  });

  it('SDK load overhead is reported', async () => {
    const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    const time = async (sdkModuleUrl: string | null | undefined) => {
      const out: number[] = [];
      for (let i = 0; i < 20; i++) {
        const t = performance.now();
        await runUserCode({ language: 'javascript', mode: 'all_items', code: 'return 1;', sdkModuleUrl });
        out.push(performance.now() - t);
      }
      return median(out);
    };
    const without = await time(null);
    const withSdk = await time(undefined);
    const delta = withSdk - without;
    console.log(
      `[sdk-bench] median spawn without sdk ${without.toFixed(1)} ms, with sdk ${withSdk.toFixed(1)} ms, delta ${delta.toFixed(1)} ms`
    );
    if (process.env.SDK_BENCH_ASSERT === '1') expect(delta).toBeLessThanOrEqual(15);
  }, 60_000);
});

describe('Code SDK via the preview route', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-code-sdk-'));
  let backend: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    backend = await buildApp({ dataDir: tempDir, serveStatic: false });
  });

  afterAll(async () => {
    await backend.app.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('POST /api/code/test exposes sdk', async () => {
    const res = await backend.app.inject({
      method: 'POST',
      url: '/api/code/test',
      payload: { language: 'javascript', inputs: { amount: '1,200' }, code: 'return sdk.num.parse(inputs.amount);' },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { result: unknown }).result).toBe(1200);
  });

  it('workflow run exposes sdk to top-level (inputs), legacy per_item and loop-body Code nodes', async () => {
    const createWf = await backend.app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: {
        name: 'Code SDK in workflow run',
        defaultEnv: 'DEV',
        graph: {
          nodes: [
            {
              id: 'excel_1',
              type: 'excel_input',
              position: { x: 0, y: 0 },
              data: {
                label: 'Rows',
                config: {
                  columns: ['id', 'date'],
                  rows: [
                    { id: '001', date: '01/12/2568' },
                    { id: '002', date: '45992' },
                  ],
                },
              },
            },
            {
              id: 'code_bound',
              type: 'code',
              position: { x: 260, y: 0 },
              data: {
                label: 'Bound inputs',
                config: {
                  language: 'javascript',
                  inputs: [{ name: 'rows', value: '{{excel_1.rows}}' }],
                  code: 'return inputs.rows.map((r) => sdk.date.parse(r.date));',
                },
              },
            },
            {
              id: 'code_legacy',
              type: 'code',
              position: { x: 260, y: 200 },
              data: {
                label: 'Legacy per item',
                config: {
                  language: 'javascript',
                  mode: 'per_item',
                  code: 'return { id: item.id, date: sdk.date.parse(item.date) };',
                },
              },
            },
            {
              id: 'loop_1',
              type: 'loop',
              position: { x: 260, y: 400 },
              data: { label: 'Each row', config: { delayMs: 0, concurrency: 1, errorPolicy: 'continue' } },
            },
            {
              id: 'code_loop',
              type: 'code',
              position: { x: 520, y: 400 },
              data: {
                label: 'Loop body',
                config: {
                  language: 'javascript',
                  inputs: [{ name: 'date', value: '{{loop.item.date}}' }],
                  code: 'return { date: sdk.date.parse(inputs.date) };',
                },
              },
            },
          ],
          edges: [
            { id: 'e1', source: 'excel_1', target: 'code_bound' },
            { id: 'e2', source: 'excel_1', target: 'code_legacy' },
            { id: 'e3', source: 'excel_1', target: 'loop_1' },
            { id: 'e4', source: 'loop_1', sourceHandle: 'item', target: 'code_loop' },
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

    type Detail = { status: string; nodeRuns?: Array<{ nodeId: string; output?: unknown; error?: unknown }> };
    let detail: Detail = { status: 'running' };
    for (let i = 0; i < 100; i++) {
      const detRes = await backend.app.inject({ method: 'GET', url: `/api/executions/${execId}` });
      detail = (detRes.json() as { item?: Detail }).item ?? detail;
      if (detail.status !== 'running' && detail.status !== 'pending') break;
      await new Promise((r) => setTimeout(r, 50));
    }

    const out = (id: string) => detail.nodeRuns?.filter((n) => n.nodeId === id).map((n) => n.output);
    expect(detail.status, JSON.stringify(detail.nodeRuns?.map((n) => [n.nodeId, n.error]))).toBe('completed');
    expect(out('code_bound')).toEqual([['2025-12-01', '2025-12-01']]);
    expect(out('code_legacy')).toEqual([
      [
        { id: '001', date: '2025-12-01' },
        { id: '002', date: '2025-12-01' },
      ],
    ]);
    expect(JSON.stringify(out('code_loop'))).toContain('2025-12-01');
    expect(JSON.stringify(out('code_loop'))).not.toContain('unavailable');
  }, 30_000);
});
