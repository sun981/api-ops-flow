// Excel(ROWS x 30) -> Loop -> Code(per row). Runs test_first_row (1 row) and reports.
const BASE = process.env.BASE, ROWS = Number(process.env.ROWS ?? 30000);
const thai = ['สมชาย ใจดี', 'บริษัท ตัวอย่าง จำกัด', 'กรุงเทพมหานคร', 'ฝ่ายบัญชีและการเงิน', 'รอดำเนินการ'];
const cols = ['id', ...Array.from({ length: 29 }, (_, c) => `field_${String(c + 1).padStart(2, '0')}_name`)];
const rows = Array.from({ length: ROWS }, (_, i) => Object.fromEntries(cols.map((k, c) => [k, c === 0 ? `REC-${i}` : c % 4 === 0 ? i * 13 + c : c % 4 === 1 ? `${thai[(i + c) % 5]} ${i}` : c % 4 === 2 ? '2026-12-07' : `CODE-${(i * c) % 9973}`])));
const graph = {
  nodes: [
    { id: 'excel_1', type: 'excel_input', position: { x: 0, y: 0 }, data: { label: 'Excel', config: { fileName: 'x.xlsx', sheetName: 'Sheet1', sheets: ['Sheet1'], columns: cols, rows, hasHeader: true } } },
    { id: 'loop_1', type: 'loop', position: { x: 300, y: 0 }, data: { label: 'Loop', config: { sourceExpression: '', concurrency: 1, delayMs: 0, stopOnConsecutiveErrors: 0, continueOnError: true } } },
    { id: 'code_1', type: 'code', position: { x: 600, y: 0 }, data: { label: 'Transform', config: { language: 'javascript', mode: 'all_items', timeoutMs: 60000, inputs: [{ name: 'id', value: '{{loop.item.id}}' }], code: 'return { id: inputs.id, status: "migrated" };' } } },
  ],
  edges: [{ id: 'e1', source: 'excel_1', target: 'loop_1' }, { id: 'e2', source: 'loop_1', sourceHandle: 'item', target: 'code_1' }],
};
const cj = await (await fetch(BASE + '/api/workflows', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'loop code', graph }) })).json();
const t0 = Date.now();
const run = await (await fetch(BASE + '/api/executions/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workflowId: (cj.item ?? cj).id, env: 'DEV', mode: 'test_first_row' }) })).json();
let d;
for (;;) {
  await new Promise((r) => setTimeout(r, 1000));
  d = (await (await fetch(`${BASE}/api/executions/${run.execution.id}?outputs=none&items=none`)).json()).item;
  if (!['running', 'pending'].includes(d.status)) break;
}
console.log(JSON.stringify({ rows: ROWS, status: d.status, secsForOneRow: (Date.now() - t0) / 1000, error: (d.error ?? '').slice(0, 160) }));
