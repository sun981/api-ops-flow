import { spawn, spawnSync } from 'node:child_process';
import type { CodeExecutionMode, CodeLanguage } from '@api-ops/shared';

const RESULT_MARKER = '__API_OPS_RESULT__:';
const MAX_OUTPUT_BYTES = 15 * 1024 * 1024;

export interface CodeRunInput {
  language: CodeLanguage;
  mode: CodeExecutionMode;
  code: string;
  timeoutMs?: number;
  items?: unknown[];
  originalRows?: Array<Record<string, unknown> | null>;
  item?: unknown;
  index?: number;
  originalRow?: Record<string, unknown> | null;
  nodes?: Record<string, unknown>;
  context?: Record<string, unknown>;
  params?: Record<string, unknown>;
  singleItemMode?: boolean;
  signal?: AbortSignal;
}

export interface CodeRunResult {
  result: unknown;
  logs: string[];
  durationMs: number;
  language: CodeLanguage;
}

const JS_RUNNER_SCRIPT = `
const fs = require('node:fs');
const util = require('node:util');

async function main() {
  const raw = fs.readFileSync(0, 'utf8');
  const payload = JSON.parse(raw);
  const logs = [];
  const pushLog = (level, args) => {
    const line = args.map((a) => (typeof a === 'string' ? a : util.inspect(a, { depth: 4, colors: false }))).join(' ');
    logs.push(level === 'log' ? line : '[' + level + '] ' + line);
  };
  const capturedConsole = {
    log: (...a) => pushLog('log', a),
    info: (...a) => pushLog('info', a),
    warn: (...a) => pushLog('warn', a),
    error: (...a) => pushLog('error', a),
  };

  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const items = Array.isArray(payload.items) ? payload.items : [];
  const originalRows = Array.isArray(payload.originalRows) ? payload.originalRows : [];
  const nodes = payload.nodes || {};
  const context = payload.context || {};
  const params = payload.params || {};

  try {
    let result;
    if (payload.mode === 'all_items') {
      const fn = new AsyncFunction('items', 'rows', 'nodes', 'context', 'params', 'console', payload.code);
      result = await fn(items, items, nodes, context, params, capturedConsole);
    } else if (payload.singleItemMode) {
      const fn = new AsyncFunction('item', 'index', 'originalRow', 'nodes', 'context', 'params', 'console', payload.code);
      result = await fn(payload.item, payload.index ?? 0, payload.originalRow ?? null, nodes, context, params, capturedConsole);
    } else {
      const fn = new AsyncFunction('item', 'index', 'originalRow', 'nodes', 'context', 'params', 'console', payload.code);
      const out = [];
      for (let i = 0; i < items.length; i++) {
        const res = await fn(items[i], i, originalRows[i] ?? items[i] ?? null, nodes, context, params, capturedConsole);
        if (res !== null && res !== undefined) {
          out.push(res);
        }
      }
      result = out;
    }

    process.stdout.write('${RESULT_MARKER}' + JSON.stringify({ ok: true, result, logs }));
  } catch (err) {
    const message = err && err.stack ? String(err.stack) : String(err);
    process.stdout.write('${RESULT_MARKER}' + JSON.stringify({ ok: false, error: message, logs }));
  }
}

main().catch((err) => {
  process.stdout.write('${RESULT_MARKER}' + JSON.stringify({ ok: false, error: String(err), logs: [] }));
});
`;

const PYTHON_RUNNER_SCRIPT = `
import sys, json, io, traceback, contextlib

def indent_code(code_str):
    lines = code_str.splitlines()
    if not lines:
        return "    return None"
    return "\\n".join(("    " + line) if line.strip() else "" for line in lines)

def main():
    raw = sys.stdin.read()
    payload = json.loads(raw)
    code = payload.get("code", "")
    mode = payload.get("mode", "all_items")
    single_item = bool(payload.get("singleItemMode", False))
    items = payload.get("items") or []
    original_rows = payload.get("originalRows") or []
    nodes = payload.get("nodes") or {}
    context = payload.get("context") or {}
    params = payload.get("params") or {}

    log_buf = io.StringIO()
    ns = {"__builtins__": __builtins__}

    try:
        if mode == "all_items":
            wrapped = "def __user_fn__(items, rows, nodes, context, params):\\n" + indent_code(code) + "\\n"
            exec(compile(wrapped, "<code_node>", "exec"), ns)
            with contextlib.redirect_stdout(log_buf), contextlib.redirect_stderr(log_buf):
                result = ns["__user_fn__"](items, items, nodes, context, params)
        elif single_item:
            wrapped = "def __user_fn__(item, index, original_row, nodes, context, params):\\n" + indent_code(code) + "\\n"
            exec(compile(wrapped, "<code_node>", "exec"), ns)
            with contextlib.redirect_stdout(log_buf), contextlib.redirect_stderr(log_buf):
                result = ns["__user_fn__"](
                    payload.get("item"),
                    payload.get("index", 0),
                    payload.get("originalRow"),
                    nodes,
                    context,
                    params,
                )
        else:
            wrapped = "def __user_fn__(item, index, original_row, nodes, context, params):\\n" + indent_code(code) + "\\n"
            exec(compile(wrapped, "<code_node>", "exec"), ns)
            out = []
            with contextlib.redirect_stdout(log_buf), contextlib.redirect_stderr(log_buf):
                for idx, it in enumerate(items):
                    orig = original_rows[idx] if idx < len(original_rows) else it
                    res = ns["__user_fn__"](it, idx, orig, nodes, context, params)
                    if res is not None:
                        out.append(res)
            result = out

        logs = [line for line in log_buf.getvalue().splitlines()]
        sys.stdout.write("${RESULT_MARKER}" + json.dumps({"ok": True, "result": result, "logs": logs}, ensure_ascii=False, default=str))
    except Exception:
        logs = [line for line in log_buf.getvalue().splitlines()]
        err_text = traceback.format_exc()
        sys.stdout.write("${RESULT_MARKER}" + json.dumps({"ok": False, "error": err_text, "logs": logs}, ensure_ascii=False, default=str))

if __name__ == "__main__":
    main()
`;

let cachedPythonBin: string | null | undefined;

export function detectPythonBinary(): string | null {
  if (cachedPythonBin !== undefined) return cachedPythonBin;

  const candidates = [process.env.PYTHON_BIN, 'python3', 'python'].filter(Boolean) as string[];
  for (const bin of candidates) {
    try {
      const check = spawnSync(bin, ['--version'], {
        timeout: 3000,
        encoding: 'utf8',
        windowsHide: true,
      });
      if (check.status === 0 && (check.stdout || check.stderr).toLowerCase().includes('python 3')) {
        cachedPythonBin = bin;
        return cachedPythonBin;
      }
    } catch {
      // try next
    }
  }
  cachedPythonBin = null;
  return null;
}

export async function runUserCode(input: CodeRunInput): Promise<CodeRunResult> {
  const timeoutMs = Math.min(60000, Math.max(500, input.timeoutMs ?? 10000));
  const started = Date.now();

  let command: string;
  let args: string[];
  let env: Record<string, string>;

  if (input.language === 'javascript') {
    command = process.execPath;
    args = ['-e', JS_RUNNER_SCRIPT];
    env = {
      NODE_NO_WARNINGS: '1',
      TZ: process.env.TZ ?? 'UTC',
    };
  } else {
    const pyBin = detectPythonBinary();
    if (!pyBin) {
      throw new Error(
        'Python 3 runtime not found on this host. Run inside Docker (which bundles python3) or install Python 3.'
      );
    }
    command = pyBin;
    args = ['-I', '-c', PYTHON_RUNNER_SCRIPT];
    env = {
      PYTHONIOENCODING: 'utf-8',
      PATH: process.env.PATH ?? '',
    };
  }

  return new Promise<CodeRunResult>((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
      windowsHide: true,
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const finishErr = (msg: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      input.signal?.removeEventListener('abort', onAbort);
      reject(new Error(msg));
    };

    const finishOk = (res: CodeRunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      input.signal?.removeEventListener('abort', onAbort);
      resolve(res);
    };

    const onAbort = () => {
      child.kill();
      finishErr('Code execution stopped by user');
    };

    if (input.signal) {
      if (input.signal.aborted) {
        child.kill();
        return finishErr('Code execution stopped by user');
      }
      input.signal.addEventListener('abort', onAbort, { once: true });
    }

    const timer = setTimeout(() => {
      child.kill();
      finishErr(`Code execution timed out after ${timeoutMs}ms`);
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
      if (stdout.length > MAX_OUTPUT_BYTES) {
        child.kill();
        finishErr('Code execution output exceeded maximum size limit (15 MB)');
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      finishErr(`Failed to start ${input.language} runtime: ${err.message}`);
    });

    child.on('close', (exitCode) => {
      if (settled) return;
      const durationMs = Date.now() - started;
      const markerIdx = stdout.lastIndexOf(RESULT_MARKER);
      if (markerIdx === -1) {
        const detail = stderr.trim() || stdout.trim() || `Process exited with code ${exitCode}`;
        return finishErr(`${input.language} execution failed: ${detail}`);
      }

      const jsonStr = stdout.slice(markerIdx + RESULT_MARKER.length).trim();
      try {
        const parsed = JSON.parse(jsonStr) as {
          ok: boolean;
          result?: unknown;
          error?: string;
          logs?: string[];
        };
        if (!parsed.ok) {
          const logSuffix =
            parsed.logs && parsed.logs.length > 0 ? `\n\nLogs:\n${parsed.logs.join('\n')}` : '';
          return finishErr(`${parsed.error || 'Unknown error'}${logSuffix}`);
        }
        return finishOk({
          result: parsed.result,
          logs: parsed.logs ?? [],
          durationMs,
          language: input.language,
        });
      } catch (parseErr) {
        return finishErr(
          `Failed to parse ${input.language} result JSON: ${
            parseErr instanceof Error ? parseErr.message : String(parseErr)
          }`
        );
      }
    });

    const stdinPayload = JSON.stringify({
      code: input.code,
      mode: input.mode,
      singleItemMode: Boolean(input.singleItemMode),
      items: input.items ?? [],
      originalRows: input.originalRows ?? [],
      item: input.item,
      index: input.index ?? 0,
      originalRow: input.originalRow ?? null,
      nodes: input.nodes ?? {},
      context: input.context ?? {},
      params: input.params ?? {},
    });

    child.stdin.write(stdinPayload, 'utf8');
    child.stdin.end();
  });
}
