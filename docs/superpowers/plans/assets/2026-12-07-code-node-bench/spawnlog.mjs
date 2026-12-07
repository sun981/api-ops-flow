// Preload: records how many bytes the backend writes to each child process's stdin.
import { createRequire, syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs';
const require = createRequire(import.meta.url);
const cp = require('node:child_process');
const orig = cp.spawn;
cp.spawn = function (...args) {
  const child = orig.apply(this, args);
  const w = child.stdin.write.bind(child.stdin);
  child.stdin.write = (data, ...rest) => {
    fs.appendFileSync(process.env.SPAWNLOG_FILE, JSON.stringify({ ts: Date.now(), stdinMB: +(Buffer.byteLength(data) / 1e6).toFixed(1) }) + '\n');
    return w(data, ...rest);
  };
  return child;
};
syncBuiltinESMExports();
