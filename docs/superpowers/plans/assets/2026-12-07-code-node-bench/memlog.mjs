import fs from 'node:fs';
const file = process.env.MEMLOG_FILE;
const doGc = process.env.MEMLOG_GC === '1' && typeof global.gc === 'function';
if (file) {
  fs.writeFileSync(file, '');
  const t0 = Date.now();
  const timer = setInterval(() => {
    if (doGc) global.gc();
    const m = process.memoryUsage();
    fs.appendFileSync(file, JSON.stringify({ t: Date.now() - t0, ts: Date.now(), rss: m.rss, heap: m.heapUsed, ext: m.external, ab: m.arrayBuffers }) + '\n');
  }, doGc ? 1000 : 250);
  timer.unref();
}
