// Phase 1 bench: a workflow with an Excel node of ROWS x 30 columns, then SAVES saves that alternate
// layout-only edits (move a node) and real edits (change the loop delay). Reports save time, the size of
// the versions list, the size of the workflow list (?graph=none), and the version count.
// Usage: BASE=http://127.0.0.1:4300 ROWS=30000 SAVES=16 node phase1bench.mjs
const BASE = process.env.BASE ?? 'http://127.0.0.1:4300';
const ROWS = Number(process.env.ROWS ?? 30000);
const SAVES = Number(process.env.SAVES ?? 16);
const thai = ['สมชาย ใจดี', 'บริษัท ตัวอย่าง จำกัด', 'กรุงเทพมหานคร', 'ฝ่ายบัญชีและการเงิน', 'รอดำเนินการ'];
const cols = ['id', ...Array.from({ length: 29 }, (_, c) => `field_${String(c + 1).padStart(2, '0')}_name`)];
const rows = Array.from({ length: ROWS }, (_, i) => Object.fromEntries(cols.map((k, c) => [k, c === 0 ? `REC-${i}` : c % 4 === 0 ? i * 13 + c : c % 4 === 1 ? `${thai[(i + c) % 5]} ${i}` : c % 4 === 2 ? '2026-12-07' : `CODE-${(i * c) % 9973}`])));
const graph = {
  nodes: [
    { id: 'excel_1', type: 'excel_input', position: { x: 0, y: 0 }, data: { label: 'Excel', config: { fileName: 'x.xlsx', sheetName: 'Sheet1', sheets: ['Sheet1'], columns: cols, rows, hasHeader: true } } },
    { id: 'loop_1', type: 'loop', position: { x: 300, y: 0 }, data: { label: 'Loop', config: { sourceExpression: '', concurrency: 1, delayMs: 0, stopOnConsecutiveErrors: 5, continueOnError: true } } },
  ],
  edges: [{ id: 'e1', source: 'excel_1', target: 'loop_1' }],
};
const timed = async (method, path, body) => {
  const t = Date.now();
  const res = await fetch(BASE + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  return { status: res.status, ms: Date.now() - t, bytes: Buffer.byteLength(text), json: (() => { try { return JSON.parse(text); } catch { return null; } })() };
};
const created = await timed('POST', '/api/workflows', { name: `phase1 bench ${ROWS}`, graph });
if (created.status >= 300) { console.log('create failed', created.status); process.exit(1); }
const id = created.json.item.id;
const saveTimes = [];
for (let s = 1; s <= SAVES; s++) {
  if (s % 2 === 1) graph.nodes[1].position = { x: 300 + s, y: 0 }; // layout-only
  else graph.nodes[1].data.config.delayMs = s; // real change
  const r = await timed('PUT', `/api/workflows/${id}?graph=none`, { graph, force: true });
  saveTimes.push(r.ms);
  console.log(`save ${String(s).padStart(2)} (${s % 2 === 1 ? 'layout' : 'config'}): ${r.status} ${r.ms} ms, response ${(r.bytes / 1e3).toFixed(1)} KB`);
}
const v = await timed('GET', `/api/workflows/${id}/versions`);
const list = await timed('GET', '/api/workflows?graph=none');
const listFull = await timed('GET', '/api/workflows');
console.log(JSON.stringify({
  firstSaveMs: saveTimes[0], lastSaveMs: saveTimes.at(-1),
  versionCount: v.json?.items?.length, versionsListKB: +(v.bytes / 1e3).toFixed(1), versionsMs: v.ms,
  listNoGraphKB: +(list.bytes / 1e3).toFixed(1), listFullMB: +(listFull.bytes / 1e6).toFixed(1),
}));
