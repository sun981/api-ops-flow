// Excel(ROWS x 30) -> Code(all_items). VARIANT: map (returns all rows) | count (returns a number)
const BASE = process.env.BASE, ROWS = Number(process.env.ROWS ?? 30000), VARIANT = process.env.VARIANT ?? 'map';
const thai = ['สมชาย ใจดี', 'บริษัท ตัวอย่าง จำกัด', 'กรุงเทพมหานคร', 'ฝ่ายบัญชีและการเงิน', 'รอดำเนินการ'];
const cols = ['id', ...Array.from({ length: 29 }, (_, c) => `field_${String(c + 1).padStart(2, '0')}_name`)];
const rows = Array.from({ length: ROWS }, (_, i) => Object.fromEntries(cols.map((k, c) => [k, c === 0 ? `REC-${i}` : c % 4 === 0 ? i * 13 + c : c % 4 === 1 ? `${thai[(i + c) % 5]} ${i}` : c % 4 === 2 ? '2026-12-07' : `CODE-${(i * c) % 9973}`])));
const code = VARIANT === 'count' ? 'return { count: items.length };' : 'return items.map((it) => ({ ...it, status: "migrated" }));';
const graph = {
  nodes: [
    { id: 'excel_1', type: 'excel_input', position: { x: 0, y: 0 }, data: { label: 'Excel', config: { fileName: 'x.xlsx', sheetName: 'Sheet1', sheets: ['Sheet1'], columns: cols, rows, hasHeader: true } } },
    { id: 'code_1', type: 'code', position: { x: 300, y: 0 }, data: { label: 'Transform', config: { language: 'javascript', mode: 'all_items', timeoutMs: Number(process.env.TIMEOUT ?? 10000), inputs: [], code } } },
  ],
  edges: [{ id: 'e1', source: 'excel_1', target: 'code_1' }],
};
const create = await fetch(BASE + '/api/workflows', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: `code ${ROWS} ${VARIANT}`, graph }) });
const cj = await create.json();
if (create.status >= 300) { console.log('create failed', create.status, JSON.stringify(cj).slice(0, 200)); process.exit(1); }
const wfId = (cj.item ?? cj).id;
const t0 = Date.now();
const run = await (await fetch(BASE + '/api/executions/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workflowId: wfId, env: 'DEV', mode: 'full' }) })).json();
const id = run.execution.id;
let d;
for (;;) {
  await new Promise((r) => setTimeout(r, 1000));
  d = (await (await fetch(`${BASE}/api/executions/${id}?outputs=none&items=none`)).json()).item;
  if (!['running', 'pending'].includes(d.status)) break;
}
const codeRun = d.nodeRuns.find((n) => n.nodeId === 'code_1');
console.log(JSON.stringify({ rows: ROWS, variant: VARIANT, status: d.status, secs: (Date.now() - t0) / 1000, codeStatus: codeRun?.status, codeMs: codeRun?.durationMs, error: (codeRun?.error ?? d.error ?? '').slice(0, 160) }));
