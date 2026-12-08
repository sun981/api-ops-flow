// Bulk-run peak RAM benchmark (Issue #8). Runs against the BUILT backend (npm run build first).
//
// Usage (from apps/backend):
//   node --expose-gc scripts/bench-bulk-ram.mjs . <rows> [auto|execution_logs|upstream_items] [label]
// Env:
//   BENCH_NO_EXPORT=1   drop the export node
//   BENCH_DUMP=<file>   also write the raw export file there
//
// Graph: Excel(N) -> Loop(concurrency 5) -> HTTP POST -> Merge, with Export from the loop's "done".
// The mock API runs in a child process so its memory is not counted. Heap is sampled every 250 ms
// after gc(); a synchronous export can finish between samples, so to see export-time heap set
// globalThis.__expPeak from a temporary probe in dist (reported as exportPeakHeapMB).
// exportHash is a hash of the export with volatile columns (ids, timings, URLs, steps) removed and
// rows sorted, so equal hashes mean the export content did not change.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [backendDir, rowsArg = '20000', exportDataSource = 'auto', label = ''] = process.argv.slice(2);
const ROWS = Number(rowsArg);
if (typeof global.gc !== 'function') throw new Error('run with --expose-gc');

// Mock API in a child process so its memory is not counted.
const mock = spawn(
  process.execPath,
  [
    '-e',
    `const http=require('http');const s=http.createServer((q,r)=>{let b='';q.on('data',c=>b+=c);q.on('end',()=>{let j={};try{j=JSON.parse(b)}catch{};r.writeHead(200,{'content-type':'application/json'});r.end(JSON.stringify({ok:true,serverRef:'SRV-'+(j.code||'X'),echoedAmount:Number(j.amount||0)}))})});s.listen(0,'127.0.0.1',()=>console.log(s.address().port));`,
  ],
  { stdio: ['ignore', 'pipe', 'inherit'] }
);
const mockPort = await new Promise((res) => mock.stdout.once('data', (d) => res(Number(String(d).trim()))));
process.env.DEMO_API_BASE_URL = `http://127.0.0.1:${mockPort}`;

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-ops-bench8-'));
const imp = (rel) => import(pathToFileURL(path.join(backendDir, rel)).href);
const { buildApp } = await imp('dist/server.js');
const { DEMO_CONNECTION_ID } = await imp('dist/db/seed.js');
const { runRegistry } = await imp('dist/engine/runRegistry.js');
const { app } = await buildApp({ dataDir: tempDir, enableScheduler: false });

const rows = Array.from({ length: ROWS }, (_, i) => ({
  code: `ROW-${String(i + 1).padStart(6, '0')}`,
  name: `User ${i + 1}`,
  amount: (i + 1) * 10,
  email: `user${i + 1}@example.test`,
  dept: `Dept ${i % 17}`,
}));
const fullGraph = {
  nodes: [
    { id: 'excel_1', type: 'excel_input', position: { x: 0, y: 0 }, data: { label: 'Excel', config: { fileName: 'bulk.xlsx', columns: Object.keys(rows[0]), rows } } },
    { id: 'loop_1', type: 'loop', position: { x: 400, y: 0 }, data: { label: 'Loop', config: { concurrency: 5, delayMs: 0, stopOnConsecutiveErrors: 0, continueOnError: true } } },
    { id: 'http_1', type: 'http_request', position: { x: 600, y: -60 }, data: { label: 'POST', config: { connectionId: DEMO_CONNECTION_ID, method: 'POST', path: '/api/v1/bulk-items', bodyMode: 'mapped', bodyExpression: '{{loop.item}}' } } },
    { id: 'merge_1', type: 'merge', position: { x: 800, y: -60 }, data: { label: 'Merge', config: { mode: 'collect', includeOriginalRow: true, extraFields: [{ key: 'serverRef', expression: '{{http_1.body.serverRef}}' }] } } },
    { id: 'export_1', type: 'export_excel', position: { x: 620, y: 120 }, data: { label: 'Export', config: { format: 'csv', fileName: 'bench', dataSource: exportDataSource } } },
  ],
  edges: [
    { id: 'e2', source: 'excel_1', target: 'loop_1' },
    { id: 'e3', source: 'loop_1', sourceHandle: 'item', target: 'http_1' },
    { id: 'e4', source: 'http_1', target: 'merge_1' },
    { id: 'e5', source: 'loop_1', sourceHandle: 'done', target: 'export_1' },
  ],
};
const graph = process.env.BENCH_NO_EXPORT
  ? { nodes: fullGraph.nodes.filter((n) => n.type !== 'export_excel'), edges: fullGraph.edges.filter((e) => e.target !== 'export_1') }
  : fullGraph;
const created = await app.inject({ method: 'POST', url: '/api/workflows', payload: { name: 'bench', defaultEnv: 'DEV', graph } });
const wfId = created.json().item.id;

const mb = (b) => Math.round((b / 1024 / 1024) * 10) / 10;
global.gc();
const idleHeap = process.memoryUsage().heapUsed;
let peakHeap = 0;
let peakRss = 0;
const sampler = setInterval(() => {
  global.gc();
  const m = process.memoryUsage();
  peakHeap = Math.max(peakHeap, m.heapUsed);
  peakRss = Math.max(peakRss, m.rss);
}, 250);

const t0 = Date.now();
const runRes = await app.inject({ method: 'POST', url: '/api/executions/run', payload: { workflowId: wfId, env: 'DEV', mode: 'full' } });
const execId = runRes.json().execution.id;
let detail;
for (;;) {
  const r = await app.inject({ method: 'GET', url: `/api/executions/${execId}?items=none&outputs=capped` });
  detail = r.json().item;
  if (detail.status !== 'running' && detail.status !== 'paused') break;
  await new Promise((r2) => setTimeout(r2, 200));
}
const elapsed = Date.now() - t0;
clearInterval(sampler);
global.gc();
const finishedHeap = process.memoryUsage().heapUsed;

const evStats = {};
for (const ev of runRegistry.get(execId)?.events ?? []) {
  const st = (evStats[ev.type] ??= { count: 0, kb: 0 });
  st.count += 1;
  st.kb += JSON.stringify(ev).length / 1024;
}
for (const st of Object.values(evStats)) st.kb = Math.round(st.kb);

const exportRun = detail.nodeRuns.find((n) => n.nodeId === 'export_1');
const exportFile = exportRun?.output?.fileName;
const exportPath = exportFile ? path.join(tempDir, 'exports', exportFile) : null;
const exportText = exportPath && fs.existsSync(exportPath) ? fs.readFileSync(exportPath, 'utf8') : '';

// Normalised export: drop volatile columns (ids, timings, timestamps) and sort rows.
const VOLATILE = /(duration|createdAt|startedAt|finishedAt|^id$|executionId|_ms$|requestUrl|^steps)/i;
function parseCsvLine(line) {
  const out = [];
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
function normalizeCsv(text) {
  const lines = text.replace(/\r\n/g, '\n').replace(/^﻿/, '').trimEnd().split('\n');
  if (!lines[0]) return { header: '', body: '' };
  const header = parseCsvLine(lines[0]);
  const keep = header.map((h, i) => (VOLATILE.test(h) ? -1 : i)).filter((i) => i >= 0);
  const body = lines
    .slice(1)
    .map((l) => {
      const cells = parseCsvLine(l);
      return keep.map((i) => cells[i] ?? '').join('\u0001');
    })
    .sort()
    .join('\n');
  return { header: keep.map((i) => header[i]).join(','), body };
}
if (process.env.BENCH_DUMP) fs.writeFileSync(process.env.BENCH_DUMP, exportText);
const norm = normalizeCsv(exportText);
const exportHash = crypto.createHash('sha256').update(`${norm.header}\n${norm.body}`).digest('hex').slice(0, 16);

console.log(
  JSON.stringify({
    label,
    rows: ROWS,
    exportDataSource,
    status: detail.status,
    success: detail.successCount,
    failed: detail.failedCount,
    elapsedMs: elapsed,
    idleHeapMB: mb(idleHeap),
    peakHeapMB: mb(peakHeap),
    peakRssMB: mb(peakRss),
    heapPerRowKB: Math.round(((peakHeap - idleHeap) / ROWS / 1024) * 100) / 100,
    finishedHeapMB: mb(finishedHeap),
    exportPeakHeapMB: globalThis.__expPeak ? mb(globalThis.__expPeak) : null,
    exportSource: exportRun?.output?.dataSource,
    exportRows: exportRun?.output?.rowCount,
    exportLines: exportText ? exportText.trimEnd().split('\n').length : 0,
    exportHash,
    exportHeader: norm.header,
    events: evStats,
  })
);
await app.close();
mock.kill();
fs.rmSync(tempDir, { recursive: true, force: true });
process.exit(0);
