import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import Fastify from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  compactLoopOutputForStorage,
  isExternalizedLoopOutput,
  type ExecutionDetail,
  type ExecutionItemLog,
  type ExecutionStreamEvent,
  type ExportExcelConfig,
  type WorkflowGraph,
  type WorkflowNode,
} from '@api-ops/shared';
import { buildApp } from './server.js';
import { DEMO_CONNECTION_ID } from './db/seed.js';
import { runRegistry } from './engine/executor.js';
import {
  hydrateLoopOutputIfExternalized,
  insertItemLog,
  iterateExecutionItemLogPages,
  iterateLoopItemPages,
  reconstructLoopItemsFromItemLogs,
} from './engine/executionStore.js';
import { loopNeedsInMemoryItems, planWorkflowExecutionGraph } from './engine/graphPlanner.js';
import {
  generateDataExport,
  generateExportReport,
  generateFlatDataExportFromPages,
  neutralizeSpreadsheetFormula,
} from './services/excelService.js';

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out;
}

const VOLATILE_COL = /(duration|createdAt|startedAt|finishedAt|^id$|executionId|_ms$|requestUrl|^steps)/i;

/** CSV rows with volatile columns (ids, timings) removed, in file order. */
function readNormalizedCsv(filePath: string): { header: string[]; rows: string[][] } {
  const text = fs.readFileSync(filePath, 'utf8').replace(/^﻿/, '');
  const lines = text.split('\r\n');
  const header = parseCsvLine(lines[0]);
  const keep = header.map((h, i) => (VOLATILE_COL.test(h) ? -1 : i)).filter((i) => i >= 0);
  return {
    header: keep.map((i) => header[i]),
    rows: lines.slice(1).map((l) => {
      const cells = parseCsvLine(l);
      return keep.map((i) => cells[i] ?? '');
    }),
  };
}

const VOLATILE_KEYS = new Set(['id', 'executionId', '_executionId', 'createdAt', 'durationMs', 'date']);
function stripVolatile(val: unknown): unknown {
  if (Array.isArray(val)) return val.map(stripVolatile);
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (!VOLATILE_KEYS.has(k)) out[k] = stripVolatile(v);
    }
    return out;
  }
  return val;
}

function node(
  id: string,
  type: WorkflowNode['type'],
  config: Record<string, unknown>,
  label = id,
  x = 0
): WorkflowNode {
  return { id, type, position: { x, y: 0 }, data: { label, config } } as WorkflowNode;
}

// ---------------------------------------------------------------------------------------------
// Pure units
// ---------------------------------------------------------------------------------------------

describe('Issue #8 Stage 2 — loopNeedsInMemoryItems', () => {
  const base = (extraNodes: WorkflowNode[] = [], extraEdges: WorkflowGraph['edges'] = []) =>
    ({
      nodes: [
        node('excel_1', 'excel_input', {
          fileName: 'a.xlsx',
          columns: ['code'],
          rows: [{ code: 'loop_1 Main Loop #2 {{loop_1.items}}' }],
        }, 'Excel', 0),
        node('loop_1', 'loop', { concurrency: 2 }, 'Main Loop', 200),
        node('http_1', 'http_request', { method: 'POST', path: '/x', bodyExpression: '{{loop.item}}' }, 'POST', 400),
        node('export_1', 'export_excel', { format: 'csv', fileName: 'x' }, 'Export', 600),
        ...extraNodes,
      ],
      edges: [
        { id: 'e1', source: 'excel_1', target: 'loop_1' },
        { id: 'e2', source: 'loop_1', sourceHandle: 'item', target: 'http_1' },
        { id: 'e3', source: 'loop_1', sourceHandle: 'done', target: 'export_1' },
        ...extraEdges,
      ],
    }) as WorkflowGraph;
  const needs = (g: WorkflowGraph) =>
    loopNeedsInMemoryItems(planWorkflowExecutionGraph(g, { mode: 'full' }), 'loop_1');

  it('is false when only export_excel reads the loop (Excel cell text that names the loop is ignored)', () => {
    expect(needs(base())).toBe(false);
  });

  it('is false for a Code node that runs before the loop', () => {
    const g = base();
    g.nodes.push(node('code_0', 'code', { code: 'return items' }, 'Pre', 100));
    g.edges = [
      { id: 'e0', source: 'excel_1', target: 'code_0' },
      { id: 'e1', source: 'code_0', target: 'loop_1' },
      ...g.edges.filter((e) => e.id !== 'e1'),
    ];
    expect(needs(g)).toBe(false);
  });

  it('is true when a non-export node is reachable from the loop, even behind the export', () => {
    expect(
      needs(base([node('wait_1', 'wait', { delayMs: 0 }, 'Wait', 800)], [{ id: 'e4', source: 'export_1', target: 'wait_1' }]))
    ).toBe(true);
    expect(
      needs(base([node('set_1', 'set_fields', { fields: [] }, 'Set', 800)], [{ id: 'e4', source: 'loop_1', sourceHandle: 'done', target: 'set_1' }]))
    ).toBe(true);
  });

  it('is true when a later node mentions the loop by id, label or number, or is a Code/Custom node', () => {
    const later = (cfg: Record<string, unknown>, type: WorkflowNode['type'] = 'set_fields') =>
      base([node('n_9', type, cfg, 'Later', 900)], [{ id: 'e9', source: 'export_1', target: 'n_9' }]);
    // A node fed by the Excel node runs after the loop (Kahn order) without being reachable
    // from it, and still sees every node output through expressions.
    const unconnected = (n: WorkflowNode) =>
      base([n], [{ id: 'e8', source: 'excel_1', target: n.id }]);
    expect(
      loopNeedsInMemoryItems(
        planWorkflowExecutionGraph(unconnected(node('s0', 'set_fields', { fields: [] }, 'S', 900)), { mode: 'full' }),
        'loop_1'
      )
    ).toBe(false);
    expect(needs(unconnected(node('s1', 'set_fields', { fields: [{ key: 'a', value: '{{loop_1.total}}' }] }, 'S', 900)))).toBe(true);
    expect(needs(unconnected(node('s2', 'set_fields', { fields: [{ key: 'a', value: '{{$("Main Loop").items}}' }] }, 'S', 900)))).toBe(true);
    expect(needs(unconnected(node('c1', 'code', { code: 'return 1' }, 'C', 900)))).toBe(true);
    expect(needs(later({}, 'custom_node'))).toBe(true);

    // A label with a quote appears JSON-escaped in config text and must still match.
    const quoted = unconnected(node('s3', 'set_fields', { fields: [{ key: 'a', value: `{{$('Say "Hi" Loop').total}}` }] }, 'S', 900));
    quoted.nodes.find((n) => n.id === 'loop_1')!.data.label = 'Say "Hi" Loop';
    expect(needs(quoted)).toBe(true);
  });

  it('is true when a later loop body mentions the loop or contains a Code node', () => {
    const withLoop2 = (bodyType: WorkflowNode['type'], cfg: Record<string, unknown>) =>
      base(
        [
          node('loop_2', 'loop', { concurrency: 1, sourceExpression: '{{excel_1.rows}}' }, 'Second Loop', 800),
          node('b_2', bodyType, cfg, 'Body2', 1000),
        ],
        [
          // Fed by the Excel node, so loop_2 runs after loop_1 without being reachable from it.
          { id: 'e5', source: 'excel_1', target: 'loop_2' },
          { id: 'e6', source: 'loop_2', sourceHandle: 'item', target: 'b_2' },
        ]
      );
    expect(needs(withLoop2('set_fields', { fields: [{ key: 'a', value: '{{loop_1.total}}' }] }))).toBe(true);
    expect(needs(withLoop2('code', { code: 'return item' }))).toBe(true);
    expect(needs(withLoop2('set_fields', { fields: [{ key: 'a', value: '{{loop.item.code}}' }] }))).toBe(false);
  });
});

/** The CSV writer as it was before Issue #8 Stage 2 (in-memory), kept as the byte-exact reference. */
function legacyExportReportCsv(items: ExecutionItemLog[]): string {
  const sanitize = (val: unknown): string | number | boolean => {
    if (val === null || val === undefined) return '';
    if (typeof val === 'number' || typeof val === 'boolean') return val;
    const str = typeof val === 'object' ? JSON.stringify(val) : String(val);
    return neutralizeSpreadsheetFormula(str);
  };
  const originalCols = Array.from(
    new Set(items.flatMap((it) => (it.originalRow ? Object.keys(it.originalRow) : [])))
  );
  const metaCols = ['_row_index', '_status', '_http_status', '_duration_ms', '_error_message'];
  const allColumns = [...originalCols, ...metaCols, 'serverRef'];
  const rows = items.map((item) => {
    const out: Record<string, unknown> = {};
    for (const col of originalCols) out[col] = sanitize(item.originalRow?.[col]);
    out._row_index = item.itemIndex + 1;
    out._status = item.status;
    out._http_status = item.httpStatus ?? '';
    out._duration_ms = item.durationMs;
    out._error_message = sanitize(item.errorMessage ?? '');
    out.serverRef = sanitize((item.responseBody as { serverRef?: unknown } | null)?.serverRef);
    return out;
  });
  const escapeCsv = (val: unknown) => {
    const raw = val === null || val === undefined ? '' : typeof val === 'string' ? val : String(val);
    if (raw.includes(',') || raw.includes('"') || raw.includes('\n') || raw.includes('\r')) {
      return `"${raw.replace(/"/g, '""')}"`;
    }
    return raw;
  };
  const lines = [
    allColumns.map((col) => escapeCsv(neutralizeSpreadsheetFormula(col))).join(','),
    ...rows.map((r) => allColumns.map((c) => escapeCsv(r[c])).join(',')),
  ];
  return '﻿' + lines.join('\r\n');
}

describe('Issue #8 Stage 2 — streaming generateExportReport', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-issue8-export-'));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  const logs: ExecutionItemLog[] = Array.from({ length: 7 }, (_, i) => ({
    id: `item_${i}`,
    executionId: 'exec_stream',
    loopNodeId: 'loop_1',
    itemIndex: i,
    status: i === 3 ? 'failed' : i === 5 ? 'stopped' : 'success',
    // Rows gain columns as they go, to check the header is the union over every page.
    originalRow: {
      code: `ROW-${i}`,
      note: i === 1 ? 'has, comma' : i === 2 ? 'has "quote"' : i === 4 ? 'multi\nline' : '=SUM(A1)',
      ...(i >= 4 ? { late: `L${i}` } : {}),
    },
    mappedPayload: { code: `ROW-${i}` },
    httpMethod: 'POST',
    requestUrl: 'http://x.test',
    maskedHeaders: null,
    requestBody: null,
    httpStatus: i === 3 ? 400 : 200,
    responseBody: { serverRef: `SRV-${i}` },
    errorMessage: i === 3 ? '-bad input' : null,
    durationMs: 10 + i,
    createdAt: '2026-12-08T00:00:00.000Z',
  }));
  const cfg = (format: 'csv' | 'xlsx', fileName: string) => ({
    format,
    fileName,
    extractResponseFields: [{ path: 'body.serverRef', columnName: 'serverRef' }],
  });
  const pagesOf = (size: number) => async function* () {
    for (let i = 0; i < logs.length; i += size) yield logs.slice(i, i + size);
  };

  it('CSV from pages is byte-identical to the pre-change in-memory writer', async () => {
    const fromPages = await generateExportReport(pagesOf(2), cfg('csv', 'paged'), dir, 'exec_stream');
    const fromArray = await generateExportReport(logs, cfg('csv', 'array'), dir, 'exec_stream');
    expect(fromPages.rowCount).toBe(logs.length);
    const pagedText = fs.readFileSync(fromPages.filePath, 'utf8');
    expect(pagedText).toBe(legacyExportReportCsv(logs));
    expect(fs.readFileSync(fromArray.filePath, 'utf8')).toBe(pagedText);
    expect(pagedText.startsWith('﻿')).toBe(true);
    expect(pagedText.endsWith('\r\n')).toBe(false);
  });

  it('XLSX from pages has the same cells, header style and status colours', async () => {
    const fromPages = await generateExportReport(pagesOf(3), cfg('xlsx', 'paged'), dir, 'exec_stream');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(fromPages.filePath);
    const ws = wb.getWorksheet('Execution Report')!;
    const header = (ws.getRow(1).values as unknown[]).slice(1);
    expect(header).toEqual(['code', 'note', 'late', '_row_index', '_status', '_http_status', '_duration_ms', '_error_message', 'serverRef']);
    expect(ws.getRow(1).getCell(1).font?.bold).toBe(true);
    expect((ws.getRow(1).getCell(1).fill as ExcelJS.FillPattern).fgColor?.argb).toBe('FF1E293B');
    expect(ws.rowCount).toBe(logs.length + 1);
    const row4 = ws.getRow(5); // itemIndex 3
    expect(row4.getCell(1).value).toBe('ROW-3');
    expect(row4.getCell(5).value).toBe('failed');
    expect(row4.getCell(5).font?.color?.argb).toBe('FFB91C1C');
    expect(row4.getCell(8).value).toBe("'-bad input");
    expect(ws.getRow(2).getCell(5).font?.color?.argb).toBe('FF15803D');
    expect(ws.getRow(7).getCell(5).font?.color?.argb).toBe('FFD97706');
    expect(ws.getRow(6).getCell(3).value).toBe('L4');
    expect(ws.getRow(2).getCell(2).value).toBe("'=SUM(A1)");
    expect(ws.getRow(2).getCell(9).value).toBe('SRV-0');
  });
});

// ---------------------------------------------------------------------------------------------
// End to end
// ---------------------------------------------------------------------------------------------

describe('Issue #8 Stage 2 — item logs and loop items stay out of memory', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-issue8s2-'));
  const mockServer = Fastify({ logger: false });
  let backend: Awaited<ReturnType<typeof buildApp>>;
  let apiCalls = 0;

  beforeAll(async () => {
    mockServer.post('/api/v1/bulk-items', async (req, reply) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      apiCalls += 1;
      // Random latency so rows finish out of order with concurrency > 1.
      await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 6)));
      if (body.shouldFail === true || body.shouldFail === 'true') {
        return reply.code(400).send({ error: `Rejected ${String(body.code ?? '')}` });
      }
      return { ok: true, serverRef: `SRV-${String(body.code ?? 'X')}`, name: body.name };
    });
    await mockServer.listen({ port: 0, host: '127.0.0.1' });
    const addr = mockServer.server.address();
    process.env.DEMO_API_BASE_URL = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    backend = await buildApp({ dataDir: tempDir });
  });

  beforeEach(() => {
    apiCalls = 0;
  });

  afterAll(async () => {
    await backend.app.close();
    await mockServer.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const makeRows = (count: number, failIndices: Set<number> = new Set()) =>
    Array.from({ length: count }, (_, i) => ({
      code: `ROW-${String(i + 1).padStart(4, '0')}`,
      name: `User ${i + 1}`,
      amount: (i + 1) * 10,
      shouldFail: failIndices.has(i),
    }));

  /** Excel -> Loop -> HTTP -> Merge, with two exports (execution_logs + upstream_items) from "done". */
  function buildGraph(
    rows: Array<Record<string, unknown>>,
    opts: { concurrency?: number; keepItemsInMemory?: boolean } = {}
  ): WorkflowGraph {
    const nodes: WorkflowNode[] = [
      node('excel_1', 'excel_input', { fileName: 'bulk.xlsx', columns: Object.keys(rows[0]), rows }, 'Bulk Excel', 0),
      node('loop_1', 'loop', { concurrency: opts.concurrency ?? 5, delayMs: 0, stopOnConsecutiveErrors: 0, continueOnError: true }, 'Main Loop', 200),
      node('http_1', 'http_request', { connectionId: DEMO_CONNECTION_ID, method: 'POST', path: '/api/v1/bulk-items', bodyMode: 'mapped', bodyExpression: '{{loop.item}}' }, 'POST Item', 400),
      node('merge_1', 'merge', { mode: 'collect', includeOriginalRow: true, extraFields: [{ key: 'serverRef', expression: '{{http_1.body.serverRef}}' }] }, 'Collect', 600),
      node('export_logs', 'export_excel', { format: 'csv', fileName: 'logs', dataSource: 'execution_logs', extractResponseFields: [{ path: 'payload.name', columnName: 'payloadName' }] }, 'Export Logs', 400),
      node('export_items', 'export_excel', { format: 'csv', fileName: 'items', dataSource: 'upstream_items' }, 'Export Items', 450),
    ];
    const edges: WorkflowGraph['edges'] = [
      { id: 'e1', source: 'excel_1', target: 'loop_1' },
      { id: 'e2', source: 'loop_1', sourceHandle: 'item', target: 'http_1' },
      { id: 'e3', source: 'http_1', target: 'merge_1' },
      { id: 'e4', source: 'loop_1', sourceHandle: 'done', target: 'export_logs' },
      { id: 'e5', source: 'loop_1', sourceHandle: 'done', target: 'export_items' },
    ];
    if (opts.keepItemsInMemory) {
      // A node reachable from the loop that is not export_excel forces the in-memory path.
      nodes.push(node('wait_1', 'wait', { delayMs: 0 }, 'After', 800));
      edges.push({ id: 'e6', source: 'export_items', target: 'wait_1' });
    }
    return { nodes, edges } as WorkflowGraph;
  }

  async function createWorkflow(name: string, graph: WorkflowGraph): Promise<string> {
    const res = await backend.app.inject({ method: 'POST', url: '/api/workflows', payload: { name, defaultEnv: 'DEV', graph } });
    expect(res.statusCode).toBe(201);
    return res.json().item.id as string;
  }

  async function startRun(payload: Record<string, unknown>): Promise<string> {
    const res = await backend.app.inject({ method: 'POST', url: '/api/executions/run', payload: { env: 'DEV', ...payload } });
    expect(res.statusCode).toBe(202);
    return res.json().execution.id as string;
  }

  async function waitFor(execId: string, until: (d: ExecutionDetail) => boolean): Promise<ExecutionDetail> {
    for (let i = 0; i < 400; i++) {
      const res = await backend.app.inject({ method: 'GET', url: `/api/executions/${execId}` });
      const item = res.json().item as ExecutionDetail;
      if (until(item)) return item;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`Execution ${execId} timed out`);
  }
  const waitDone = (id: string) => waitFor(id, (d) => d.status !== 'running' && d.status !== 'paused');

  const exportPath = (detail: ExecutionDetail, nodeId: string) => {
    const nr = detail.nodeRuns.find((n) => n.nodeId === nodeId);
    const fileName = (nr?.output as { fileName?: string } | null)?.fileName;
    expect(fileName).toBeTruthy();
    return path.join(tempDir, 'exports', fileName!);
  };

  const rawLoopRun = (execId: string) =>
    backend.dbCtx.sqlite
      .prepare('SELECT output_json, output_preview_json FROM execution_node_runs WHERE execution_id = ? AND node_id = ?')
      .get(execId, 'loop_1') as { output_json: string; output_preview_json: string };

  const loopCompletedEvent = (execId: string) =>
    runRegistry
      .get(execId)!
      .events.find(
        (ev): ev is Extract<ExecutionStreamEvent, { type: 'node:completed' }> =>
          ev.type === 'node:completed' && ev.nodeId === 'loop_1'
      )!;

  it('iterateExecutionItemLogPages returns every attempt in itemIndex then insertion order, across loops and pages', async () => {
    const wfId = await createWorkflow('Paged order', buildGraph(makeRows(2), { concurrency: 1 }));
    const execId = await startRun({ workflowId: wfId, mode: 'full' });
    await waitDone(execId);
    // Add rows as a nested loop, a top-level HTTP node and in-place retries would, out of order.
    const extra: Array<[string, number, string]> = [
      ['loop_inner', 1, 'a'],
      ['http_top', 0, 'b'],
      ['loop_1', 1, 'c'], // retry of itemIndex 1
      ['loop_inner', 0, 'd'],
      ['loop_1', 1, 'e'], // second retry of itemIndex 1
      ['loop_1', 5, 'f'],
    ];
    for (const [loopNodeId, itemIndex, tag] of extra) {
      await insertItemLog(backend.dbCtx, {
        id: `item_extra_${tag}`,
        executionId: execId,
        loopNodeId,
        itemIndex,
        status: 'success',
        originalRow: { tag },
        mappedPayload: null,
        httpMethod: null,
        requestUrl: null,
        maskedHeaders: null,
        requestBody: null,
        httpStatus: null,
        responseBody: null,
        errorMessage: null,
        durationMs: 0,
        createdAt: '2000-01-01T00:00:00.000Z', // older than the real rows: order must not use it
      });
    }
    const seen: string[] = [];
    const pageSizes: number[] = [];
    for await (const page of iterateExecutionItemLogPages(backend.dbCtx, execId, 2)) {
      pageSizes.push(page.length);
      for (const it of page) seen.push(`${it.itemIndex}:${(it.originalRow as { tag?: string })?.tag ?? it.loopNodeId}`);
    }
    expect(seen).toEqual(['0:loop_1', '0:b', '0:d', '1:loop_1', '1:a', '1:c', '1:e', '5:f']);
    expect(pageSizes).toEqual([2, 2, 2, 2]);
  });

  it('a lean loop exports the same rows as the in-memory loop, in itemIndex order, and persists the same output', async () => {
    const rows = makeRows(75, new Set([3, 40]));
    const leanWf = await createWorkflow('Lean loop', buildGraph(rows));
    const memWf = await createWorkflow('In-memory loop', buildGraph(rows, { keepItemsInMemory: true }));
    const leanId = await startRun({ workflowId: leanWf, mode: 'full' });
    const lean = await waitDone(leanId);
    const memId = await startRun({ workflowId: memWf, mode: 'full' });
    const mem = await waitDone(memId);
    expect(lean.status).toBe('completed');
    expect(mem.status).toBe('completed');
    expect(lean.successCount).toBe(73);
    expect(lean.failedCount).toBe(2);

    for (const exportNode of ['export_items', 'export_logs']) {
      const a = readNormalizedCsv(exportPath(lean, exportNode));
      const b = readNormalizedCsv(exportPath(mem, exportNode));
      expect(a.header).toEqual(b.header);
      expect(a.rows).toEqual(b.rows);
      expect(a.rows).toHaveLength(75);
      // Unsorted file order is itemIndex order, although rows finished out of order.
      const idxCol = exportNode === 'export_items' ? a.header.indexOf('itemIndex') : a.header.indexOf('_row_index');
      const indices = a.rows.map((r) => Number(r[idxCol]));
      expect(indices).toEqual([...indices].sort((x, y) => x - y));
    }

    // The lean loop's stored output is exactly what compacting its full output would store.
    const leanRaw = rawLoopRun(leanId);
    const leanStored = JSON.parse(leanRaw.output_json);
    expect(isExternalizedLoopOutput(leanStored)).toBe(true);
    const hydrated = (await hydrateLoopOutputIfExternalized(backend.dbCtx, leanStored)) as {
      items: unknown[];
    } & Record<string, unknown>;
    expect(hydrated.items).toHaveLength(75);
    const { items, ...summaryFields } = hydrated;
    const recompacted = compactLoopOutputForStorage(
      { items, ...summaryFields },
      { executionId: leanId, loopNodeId: 'loop_1' }
    ).output;
    expect(leanStored).toEqual(JSON.parse(JSON.stringify(recompacted)));

    // ...and matches the in-memory loop's stored output, preview and SSE data preview.
    const memRaw = rawLoopRun(memId);
    expect(stripVolatile(leanStored)).toEqual(stripVolatile(JSON.parse(memRaw.output_json)));
    expect(stripVolatile(JSON.parse(leanRaw.output_preview_json))).toEqual(
      stripVolatile(JSON.parse(memRaw.output_preview_json))
    );
    expect(JSON.parse(leanRaw.output_preview_json)._itemsTotal).toBe(75);
    const ids = /(item|exec)_[A-Za-z0-9_-]+/g;
    const leanEv = loopCompletedEvent(leanId);
    const memEv = loopCompletedEvent(memId);
    expect(leanEv.dataPreview?.startsWith('75 item(s)')).toBe(true);
    expect(leanEv.dataPreview?.replace(ids, 'ID')).toBe(memEv.dataPreview?.replace(ids, 'ID'));
  });

  it('in-place pause/resume: execution_logs keeps both attempts, upstream_items has the retried row once, patched values are exported', async () => {
    const rows = makeRows(60, new Set([5]));
    const wfId = await createWorkflow('Pause and patch', buildGraph(rows, { concurrency: 1 }));

    for (const retryFailed of [true, false]) {
      const execId = await startRun({ workflowId: wfId, mode: 'full', pauseOnError: true });
      const paused = await waitFor(execId, (d) => d.status === 'paused');
      const failed = paused.itemLogs.find((it) => it.status === 'failed')!;
      expect(failed.itemIndex).toBe(5);
      const patchRes = await backend.app.inject({
        method: 'PATCH',
        url: `/api/executions/${execId}/items/${failed.id}`,
        payload: {
          setFields: { shouldFail: false, name: 'PATCHED NAME' },
          originalRow: { ...rows[5], name: 'PATCHED NAME' },
          reason: 'fix row 6',
        },
      });
      expect(patchRes.statusCode).toBe(200);
      const resumeRes = await backend.app.inject({
        method: 'POST',
        url: `/api/executions/${execId}/resume`,
        payload: { retryFailed },
      });
      expect(resumeRes.statusCode).toBe(200);
      const done = await waitDone(execId);
      expect(done.status).toBe('completed');
      expect(done.successCount).toBe(retryFailed ? 60 : 59);

      // execution_logs: every attempt, itemIndex then insertion order, patched values as stored.
      const logs = readNormalizedCsv(exportPath(done, 'export_logs'));
      const col = (name: string) => logs.header.indexOf(name);
      expect(logs.rows).toHaveLength(retryFailed ? 61 : 60);
      const row6 = logs.rows.filter((r) => r[col('_row_index')] === '6');
      expect(row6.map((r) => r[col('_status')])).toEqual(retryFailed ? ['failed', 'success'] : ['failed']);
      for (const r of row6) {
        expect(r[col('name')]).toBe('PATCHED NAME');
        expect(r[col('payloadName')]).toBe('PATCHED NAME');
      }

      // upstream_items: one row per itemIndex (the latest attempt), in itemIndex order.
      const items = readNormalizedCsv(exportPath(done, 'export_items'));
      const icol = (name: string) => items.header.indexOf(name);
      expect(items.rows).toHaveLength(60);
      expect(items.rows.map((r) => Number(r[icol('itemIndex')]))).toEqual(rows.map((_, i) => i));
      const item6 = items.rows[5];
      expect(item6[icol('status')]).toBe(retryFailed ? 'success' : 'failed');
      expect(item6[icol('mappedPayload.name')]).toBe('PATCHED NAME');
      expect(item6[icol('originalRow.name')]).toBe('PATCHED NAME');
      if (retryFailed) expect(item6[icol('extra.serverRef')]).toBe('SRV-ROW-0006');
    }
  });

  it('retry_failed and resume_incomplete export the same rows from SQLite', async () => {
    const rows = makeRows(60, new Set([7, 33]));
    const wfId = await createWorkflow('Retry and resume parity', buildGraph(rows));
    const runId = await startRun({ workflowId: wfId, mode: 'full' });
    const run = await waitDone(runId);
    expect(run.failedCount).toBe(2);
    for (const fi of run.itemLogs.filter((it) => it.status === 'failed')) {
      const res = await backend.app.inject({
        method: 'PATCH',
        url: `/api/executions/${runId}/items/${fi.id}`,
        payload: { setFields: { shouldFail: false }, reason: 'fix' },
      });
      expect(res.statusCode).toBe(200);
    }

    const retryId = await startRun({ workflowId: wfId, mode: 'retry_failed', parentExecutionId: runId });
    const retry = await waitDone(retryId);
    const resumeId = await startRun({ workflowId: wfId, mode: 'resume_incomplete', parentExecutionId: runId });
    const resume = await waitDone(resumeId);
    expect(retry.successCount).toBe(2);
    expect(resume.successCount).toBe(2);
    expect(resume.skippedCount).toBe(58);

    for (const exportNode of ['export_logs', 'export_items']) {
      const a = readNormalizedCsv(exportPath(retry, exportNode));
      const b = readNormalizedCsv(exportPath(resume, exportNode));
      expect(a.rows).toHaveLength(2);
      expect(a.header).toEqual(b.header);
      expect(a.rows).toEqual(b.rows);
    }
    const logs = readNormalizedCsv(exportPath(retry, 'export_logs'));
    expect(logs.rows.map((r) => r[logs.header.indexOf('_row_index')])).toEqual(['8', '34']);
    expect(logs.rows.map((r) => r[logs.header.indexOf('_status')])).toEqual(['success', 'success']);
  });

  it('step 5: iterateLoopItemPages returns the same items as reconstructLoopItemsFromItemLogs, across pages', async () => {
    const wfId = await createWorkflow('Loop item pages', buildGraph(makeRows(5), { concurrency: 1 }));
    const execId = await startRun({ workflowId: wfId, mode: 'full' });
    await waitDone(execId);
    // Retries of rows 1 and 3, one with the same createdAt as another attempt, and another loop.
    const extra: Array<[string, number, string, string]> = [
      ['loop_1', 1, 'r1a', '2099-01-01T00:00:00.000Z'],
      ['loop_1', 1, 'r1b', '2099-01-01T00:00:00.000Z'],
      ['loop_1', 3, 'r3', '2099-01-02T00:00:00.000Z'],
      ['loop_other', 2, 'x', '2099-01-03T00:00:00.000Z'],
    ];
    for (const [loopNodeId, itemIndex, tag, createdAt] of extra) {
      await insertItemLog(backend.dbCtx, {
        id: `item_step5_${tag}`,
        executionId: execId,
        loopNodeId,
        itemIndex,
        status: 'success',
        originalRow: { tag },
        mappedPayload: { tag },
        httpMethod: null,
        requestUrl: null,
        maskedHeaders: null,
        requestBody: null,
        httpStatus: 200,
        responseBody: null,
        errorMessage: null,
        durationMs: 0,
        extra: { tag },
        createdAt,
      });
    }
    const expected = await reconstructLoopItemsFromItemLogs(backend.dbCtx, execId, 'loop_1');
    for (const pageSize of [1, 2, 3, 1000]) {
      const got: unknown[] = [];
      for await (const page of iterateLoopItemPages(backend.dbCtx, execId, 'loop_1', pageSize)) got.push(...page);
      expect(got).toEqual(expected);
    }
    expect(expected.map((it) => (it.originalRow as { tag?: string }).tag ?? it.itemIndex)).toEqual([0, 'r1b', 2, 'r3', 4]);
  });
});

describe('Issue #8 step 5 — streaming flat upstream_items export', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-issue8-flat-'));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  const items: unknown[] = [
    { code: '007', name: '=cmd', tags: ['a', 'b'], lines: [{ name: 'L1', qty: 1 }], meta: { a: 1, deep: { b: 2 } } },
    { code: '123456789012', name: 'two, "quoted"', tags: [], lines: [], meta: {}, late: 'x\ny' },
    'plain value',
    { code: 3, name: null, tags: ['c'], lines: [{ email: 'e@x.test' }], meta: { a: 3 }, big: 'Z'.repeat(40000) },
  ];
  const pagesOf = (list: unknown[], size: number) => async function* () {
    for (let i = 0; i < list.length; i += size) yield list.slice(i, i + size);
  };
  const configs: Array<Partial<ExportExcelConfig>> = [
    { format: 'csv' },
    { format: 'csv', arrayMode: 'delimiter', flattenNestedObjects: false },
    { format: 'xlsx', arrayMode: 'json' },
    { format: 'xlsx', arrayMode: 'delimiter', arrayDelimiter: ' | ', preserveLeadingZeros: false },
  ];

  it('writes the same file as generateDataExport for every flat config', async () => {
    for (const [i, cfg] of configs.entries()) {
      for (const list of [items, [] as unknown[]]) {
        const tag = `c${i}_${list.length}`;
        const mem = await generateDataExport(list, { ...cfg, fileName: tag }, path.join(dir, 'mem'), 'exec_flat');
        const paged = await generateFlatDataExportFromPages(pagesOf(list, 2), { ...cfg, fileName: tag }, path.join(dir, 'paged'), 'exec_flat');
        expect(paged).not.toBeNull();
        const strip = (g: typeof mem) => ({ ...g, fileName: '', filePath: '', sheets: g.sheets.map((s) => ({ ...s, csvFileName: '' })) });
        expect(strip(paged!)).toEqual(strip(mem));
        if (cfg.format === 'csv') {
          expect(fs.readFileSync(paged!.filePath, 'utf8')).toBe(fs.readFileSync(mem.filePath, 'utf8'));
        } else {
          const read = async (p: string) => {
            const wb = new ExcelJS.Workbook();
            await wb.xlsx.readFile(p);
            const ws = wb.worksheets[0];
            const width = (ws.getRow(1).values as unknown[]).length - 1;
            const rows: unknown[] = [];
            // The streaming writer uses inline strings, and ExcelJS reads an empty inline string
            // back as an empty cell; both show as empty in Excel, so compare them as equal.
            ws.eachRow({ includeEmpty: true }, (row) => {
              const cells = Array.from({ length: width }, (_, i) => row.getCell(i + 1));
              rows.push(cells.map((c) => [c.value === '' ? null : c.value, c.numFmt ?? null]));
            });
            return {
              name: ws.name,
              rows,
              headerFont: ws.getRow(1).getCell(1).font ?? null,
              headerFill: list.length ? (ws.getRow(1).getCell(1).fill as ExcelJS.FillPattern).fgColor : null,
              views: ws.views.map((v) => ({ state: v.state, ySplit: (v as { ySplit?: number }).ySplit })),
              autoFilter: ws.autoFilter ?? null,
            };
          };
          expect(await read(paged!.filePath)).toEqual(await read(mem.filePath));
        }
      }
    }
  });

  it('returns null without reading pages for multi_sheet, explode and csv_zip', async () => {
    let reads = 0;
    const counting = async function* () {
      reads += 1;
      yield items;
    };
    for (const cfg of [{ format: 'xlsx' }, { format: 'xlsx', arrayMode: 'explode' }, { format: 'csv_zip' }] as Array<Partial<ExportExcelConfig>>) {
      expect(await generateFlatDataExportFromPages(counting, cfg, dir, 'exec_flat')).toBeNull();
    }
    expect(reads).toBe(0);
  });
});
