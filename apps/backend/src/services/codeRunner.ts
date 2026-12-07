import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import type {
  CodeExecutionErrorDetails,
  CodeExecutionMode,
  CodeLanguage,
} from '@api-ops/shared';
import { decodeSharedJson, encodeSharedJson } from './codePayloadCodec.js';

const RESULT_MARKER = '__API_OPS_RESULT__:';
const DEFAULT_MAX_OUTPUT_MB = 128;

/**
 * Max bytes of child stdout (the JSON result). Env `CODE_MAX_OUTPUT_MB`: integer MB, default 128,
 * clamped to [1, 1024]. Read on every call so tests / operators can change it without a reload.
 */
export function getCodeMaxOutputBytes(): number {
  const parsed = Number(process.env.CODE_MAX_OUTPUT_MB);
  const mb = Number.isFinite(parsed) && process.env.CODE_MAX_OUTPUT_MB?.trim()
    ? Math.min(1024, Math.max(1, Math.floor(parsed)))
    : DEFAULT_MAX_OUTPUT_MB;
  return mb * 1024 * 1024;
}

/**
 * File URL of the built Code SDK (`@api-ops/shared/code-sdk` → shared `dist/codeSdk/index.js`).
 * The JS sandbox child `import()`s it and exposes `createSdk()` as `globalThis.sdk`.
 * Resolved once; `null` means the child gets a Proxy that throws "Code SDK unavailable".
 */
function resolveCodeSdkModuleUrl(): string | null {
  try {
    const url = import.meta.resolve('@api-ops/shared/code-sdk');
    if (url.startsWith('file:')) return url;
  } catch {
    // fall through to createRequire
  }
  try {
    return pathToFileURL(createRequire(import.meta.url).resolve('@api-ops/shared/code-sdk')).href;
  } catch {
    console.warn(
      '[codeRunner] Could not resolve @api-ops/shared/code-sdk (is packages/shared built?); Code node `sdk` will be unavailable.'
    );
    return null;
  }
}

export const CODE_SDK_MODULE_URL: string | null = resolveCodeSdkModuleUrl();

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
  inputs?: Record<string, unknown>;
  singleItemMode?: boolean;
  signal?: AbortSignal;
  /** Override of the Code SDK module URL (tests). Defaults to CODE_SDK_MODULE_URL; null disables it. */
  sdkModuleUrl?: string | null;
}

export interface CodeRunResult {
  result: unknown;
  logs: string[];
  durationMs: number;
  language: CodeLanguage;
}

export class CodeExecutionError extends Error {
  readonly details: CodeExecutionErrorDetails;

  constructor(summaryMessage: string, details: CodeExecutionErrorDetails) {
    super(summaryMessage);
    this.name = 'CodeExecutionError';
    this.details = details;
  }
}

const JS_RUNNER_SCRIPT = `
const fs = require('node:fs');
const util = require('node:util');
const vm = require('node:vm');

const decodeSharedJson = ${decodeSharedJson.toString()};

function parseJsError(err) {
  const name = err && err.name ? String(err.name) : 'Error';
  const rawMessage = err && err.message !== undefined ? String(err.message) : String(err);
  const rawStack = err && err.stack ? String(err.stack) : '';
  const stackLines = rawStack.split(/\\r?\\n/);

  let line;
  let column;
  let snippet;

  // 1. Runtime frame: "at ... (code_node.js:LINE:COL)" or "at code_node.js:LINE:COL"
  for (const sLine of stackLines) {
    const m = sLine.match(/code_node\\.js:(\\d+):(\\d+)/);
    if (m) {
      line = Number(m[1]);
      column = Number(m[2]);
      break;
    }
  }

  // 2. SyntaxError header from vm.Script: "code_node.js:LINE\\n<source>\\n   ^"
  if (line === undefined && stackLines[0]) {
    const m = stackLines[0].match(/code_node\\.js:(\\d+)/);
    if (m) {
      line = Number(m[1]);
      const caretIdx = stackLines.findIndex((l, idx) => idx > 0 && /^\\s*\\^\\s*$/.test(l));
      if (caretIdx > 0) {
        snippet = stackLines.slice(1, caretIdx + 1).join('\\n');
        const caretPos = stackLines[caretIdx].indexOf('^');
        if (caretPos >= 0) column = caretPos + 1;
      }
    }
  }

  // Keep only user-relevant stack frames (strip internal runner / node:internal frames)
  const userFrames = stackLines.filter((l) => {
    const t = l.trim();
    if (!t.startsWith('at ')) return false;
    if (t.includes('code_node.js')) return true;
    return false;
  });

  const cleanStack = [
    snippet ? snippet : null,
    name + (rawMessage ? ': ' + rawMessage : ''),
    ...userFrames,
  ]
    .filter(Boolean)
    .join('\\n');

  const headline =
    name +
    (rawMessage ? ': ' + rawMessage : '') +
    (typeof line === 'number' && Number.isFinite(line) ? ' (line ' + line + ')' : '');

  return {
    headline,
    details: {
      name,
      message: rawMessage,
      ...(typeof line === 'number' && Number.isFinite(line) ? { line } : {}),
      ...(typeof column === 'number' && Number.isFinite(column) ? { column } : {}),
      ...(snippet ? { snippet } : {}),
      ...(cleanStack ? { stack: cleanStack } : {}),
    },
  };
}

async function main() {
  const raw = fs.readFileSync(0, 'utf8');
  const payload = decodeSharedJson(raw);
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

  const items = Array.isArray(payload.items) ? payload.items : [];
  const originalRows = Array.isArray(payload.originalRows) ? payload.originalRows : [];
  const nodes = payload.nodes || {};
  const context = payload.context || {};
  const params = payload.params || {};
  const inputs =
    payload.inputs && typeof payload.inputs === 'object' && !Array.isArray(payload.inputs)
      ? payload.inputs
      : {};

  // Expose legacy variables on globalThis inside this isolated child process so:
  // 1) Legacy scripts reading items/rows/item/index/originalRow/nodes/context/params keep working 100%.
  // 2) Modern scripts declaring \`const rows = ...\` or \`const items = ...\` NEVER hit
  //    "SyntaxError: Identifier 'rows' has already been declared"!
  globalThis.require = require;
  globalThis.items = items;
  globalThis.rows = items;
  globalThis.nodes = nodes;
  globalThis.context = context;
  globalThis.params = params;

  // Code SDK: a global (not a wrapper parameter) so user code may still declare its own \`sdk\`.
  // If the module cannot load, \`sdk\` throws on first use only, so code that ignores it still runs.
  const unavailableSdk = (reason) =>
    new Proxy({}, { get() { throw new Error('Code SDK unavailable: ' + reason); } });
  let sdk;
  try {
    sdk = payload.sdkModuleUrl
      ? (await import(payload.sdkModuleUrl)).createSdk()
      : unavailableSdk('module not resolved');
  } catch (e) {
    sdk = unavailableSdk(String((e && e.message) || e));
  }
  globalThis.sdk = sdk;

  try {
    const fn = new vm.Script(
      '(async function(inputs, console) {\\n' + String(payload.code ?? '') + '\\n})',
      {
        filename: 'code_node.js',
        lineOffset: -1,
        importModuleDynamically: vm.constants?.USE_MAIN_CONTEXT_DEFAULT_LOADER,
      }
    ).runInThisContext();

    let result;
    if (payload.mode === 'all_items') {
      result = await fn(inputs, capturedConsole);
    } else if (payload.singleItemMode) {
      globalThis.item = payload.item;
      globalThis.index = payload.index ?? 0;
      globalThis.originalRow = payload.originalRow ?? null;
      result = await fn(inputs, capturedConsole);
    } else {
      const out = [];
      for (let i = 0; i < items.length; i++) {
        globalThis.item = items[i];
        globalThis.index = i;
        globalThis.originalRow = originalRows[i] ?? items[i] ?? null;
        const res = await fn(inputs, capturedConsole);
        if (res !== null && res !== undefined) {
          out.push(res);
        }
      }
      result = out;
    }

    process.stdout.write('${RESULT_MARKER}' + JSON.stringify({ ok: true, result, logs }));
  } catch (err) {
    const parsed = parseJsError(err);
    process.stdout.write(
      '${RESULT_MARKER}' +
        JSON.stringify({
          ok: false,
          error: parsed.headline,
          errorDetails: parsed.details,
          logs,
        })
    );
  }
}

main().catch((err) => {
  const parsed = parseJsError(err);
  process.stdout.write(
    '${RESULT_MARKER}' +
      JSON.stringify({
        ok: false,
        error: parsed.headline,
        errorDetails: parsed.details,
        logs: [],
      })
  );
});
`;

const PYTHON_RUNNER_SCRIPT = `
import sys, json, io, traceback, contextlib

def indent_code(code_str):
    lines = code_str.splitlines()
    if not lines:
        return "    return None"
    return "\\n".join(("    " + line) if line.strip() else "" for line in lines)

def format_py_error(exc):
    err_name = type(exc).__name__
    err_msg = str(exc.msg) if isinstance(exc, SyntaxError) and getattr(exc, "msg", None) else str(exc)
    line = None
    col = None
    snippet = None

    if isinstance(exc, SyntaxError):
        if exc.lineno is not None:
            line = max(1, int(exc.lineno) - 1)
        if exc.offset is not None:
            col = max(1, int(exc.offset) - 4)
        if exc.text:
            clean_src = exc.text[4:] if exc.text.startswith("    ") else exc.text
            snippet = clean_src.rstrip("\\r\\n")
    else:
        tb_frames = traceback.extract_tb(exc.__traceback__)
        user_frames = [f for f in tb_frames if f.filename == "<code_node>"]
        if user_frames:
            last_f = user_frames[-1]
            line = max(1, int(last_f.lineno) - 1)

    headline = f"{err_name}: {err_msg}" if err_msg else err_name
    if line is not None:
        headline = f"{headline} (line {line})"

    details = {
        "name": err_name,
        "message": err_msg,
        "stack": traceback.format_exc(),
    }
    if line is not None:
        details["line"] = line
    if col is not None:
        details["column"] = col
    if snippet:
        details["snippet"] = snippet
    return headline, details

def decode_shared_json(raw):
    if not raw.startswith('{"$__enc'):
        return json.loads(raw)
    defs = {}
    def hook(d):
        if "$__ref" in d:
            return defs[d["$__ref"]]
        if "$__def" in d:
            defs[d["$__def"]] = d["$__val"]
            return d["$__val"]
        return d
    parsed = json.loads(raw, object_hook=hook)
    if isinstance(parsed, dict) and parsed.get("$__enc") == "shared-v1":
        return parsed["body"]
    return parsed

class _SdkUnavailable:
    def __getattr__(self, name):
        raise RuntimeError("sdk is JavaScript-only in this version. See Handbook: sdk/overview")

def main():
    raw = sys.stdin.read()
    payload = decode_shared_json(raw)
    code = payload.get("code", "")
    mode = payload.get("mode", "all_items")
    single_item = bool(payload.get("singleItemMode", False))
    items = payload.get("items") or []
    original_rows = payload.get("originalRows") or []
    nodes = payload.get("nodes") or {}
    context = payload.get("context") or {}
    params = payload.get("params") or {}
    inputs = payload.get("inputs") if isinstance(payload.get("inputs"), dict) else {}

    log_buf = io.StringIO()
    ns = {"__builtins__": __builtins__}
    ns["sdk"] = _SdkUnavailable()

    try:
        if mode == "all_items":
            wrapped = "def __user_fn__(inputs, items, rows, nodes, context, params):\\n" + indent_code(code) + "\\n"
            exec(compile(wrapped, "<code_node>", "exec"), ns)
            with contextlib.redirect_stdout(log_buf), contextlib.redirect_stderr(log_buf):
                result = ns["__user_fn__"](inputs, items, items, nodes, context, params)
        elif single_item:
            wrapped = "def __user_fn__(inputs, item, index, original_row, nodes, context, params):\\n" + indent_code(code) + "\\n"
            exec(compile(wrapped, "<code_node>", "exec"), ns)
            with contextlib.redirect_stdout(log_buf), contextlib.redirect_stderr(log_buf):
                result = ns["__user_fn__"](
                    inputs,
                    payload.get("item"),
                    payload.get("index", 0),
                    payload.get("originalRow"),
                    nodes,
                    context,
                    params,
                )
        else:
            wrapped = "def __user_fn__(inputs, item, index, original_row, nodes, context, params):\\n" + indent_code(code) + "\\n"
            exec(compile(wrapped, "<code_node>", "exec"), ns)
            out = []
            with contextlib.redirect_stdout(log_buf), contextlib.redirect_stderr(log_buf):
                for idx, it in enumerate(items):
                    orig = original_rows[idx] if idx < len(original_rows) else it
                    res = ns["__user_fn__"](inputs, it, idx, orig, nodes, context, params)
                    if res is not None:
                        out.append(res)
            result = out

        logs = [line for line in log_buf.getvalue().splitlines()]
        sys.stdout.write("${RESULT_MARKER}" + json.dumps({"ok": True, "result": result, "logs": logs}, ensure_ascii=False, default=str))
    except Exception as exc:
        logs = [line for line in log_buf.getvalue().splitlines()]
        headline, details = format_py_error(exc)
        sys.stdout.write("${RESULT_MARKER}" + json.dumps({"ok": False, "error": headline, "errorDetails": details, "logs": logs}, ensure_ascii=False, default=str))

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

/**
 * Whether the code can read the `nodes` / `context` globals. Only whole-line comments are stripped
 * (`//` for JS, `#` for Python); matches inside strings and inline comments count as "used" because a
 * false "used" only costs payload size while a false "unused" would break user code (e.g.
 * `globalThis['nodes']`). `eval` of a computed global name is not detected (documented limitation).
 */
export function detectCodeContextUsage(
  code: string,
  language: CodeLanguage
): { nodes: boolean; context: boolean } {
  const commentPrefix = language === 'python' ? '#' : '//';
  const stripped = String(code ?? '')
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith(commentPrefix))
    .join('\n');
  return { nodes: /\bnodes\b/.test(stripped), context: /\bcontext\b/.test(stripped) };
}

/**
 * Exactly what is written to the sandbox child's stdin (reference-sharing JSON, see codePayloadCodec).
 * Fields the code cannot read are dropped: `nodes` / `context` unless referenced, and `originalRows`
 * unless this is legacy multi-item `per_item` mode (the only branch that reads it).
 */
export function buildCodeStdinPayload(input: CodeRunInput): string {
  const usage = detectCodeContextUsage(input.code, input.language);
  const readsOriginalRows = input.mode === 'per_item' && !input.singleItemMode;
  return encodeSharedJson({
    code: input.code,
    mode: input.mode,
    singleItemMode: Boolean(input.singleItemMode),
    items: input.items ?? [],
    originalRows: readsOriginalRows ? (input.originalRows ?? []) : [],
    item: input.item,
    index: input.index ?? 0,
    originalRow: input.originalRow ?? null,
    nodes: usage.nodes ? (input.nodes ?? {}) : {},
    context: usage.context ? (input.context ?? {}) : {},
    params: input.params ?? {},
    inputs: input.inputs ?? {},
    sdkModuleUrl: input.sdkModuleUrl === undefined ? CODE_SDK_MODULE_URL : input.sdkModuleUrl,
  });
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

    const outputLimitBytes = getCodeMaxOutputBytes();
    const stdoutChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stdout = '';
    let stderr = '';
    let settled = false;

    const finishErr = (err: Error | string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      input.signal?.removeEventListener('abort', onAbort);
      reject(typeof err === 'string' ? new Error(err) : err);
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
      const durationMs = Date.now() - started;
      const msg = `Code execution timed out after ${timeoutMs}ms`;
      finishErr(
        new CodeExecutionError(msg, {
          name: 'TimeoutError',
          message: msg,
          logs: [],
          durationMs,
          language: input.language,
        })
      );
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutChunks.push(chunk);
      stdoutBytes += chunk.length;
      if (stdoutBytes > outputLimitBytes) {
        child.kill();
        stdoutChunks.length = 0;
        finishErr(
          `Code execution output exceeded maximum size limit (${outputLimitBytes / (1024 * 1024)} MB)`
        );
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
      // Decode once so multi-byte characters split across pipe chunks stay intact.
      stdout = Buffer.concat(stdoutChunks).toString('utf8');
      stdoutChunks.length = 0;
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
          errorDetails?: {
            name?: string;
            message?: string;
            line?: number;
            column?: number;
            snippet?: string;
            stack?: string;
          };
          logs?: string[];
        };
        if (!parsed.ok) {
          const headline = parsed.error || 'Unknown execution error';
          const details: CodeExecutionErrorDetails = {
            name: parsed.errorDetails?.name || 'Error',
            message: parsed.errorDetails?.message || headline,
            ...(typeof parsed.errorDetails?.line === 'number'
              ? { line: parsed.errorDetails.line }
              : {}),
            ...(typeof parsed.errorDetails?.column === 'number'
              ? { column: parsed.errorDetails.column }
              : {}),
            ...(parsed.errorDetails?.snippet ? { snippet: parsed.errorDetails.snippet } : {}),
            ...(parsed.errorDetails?.stack ? { stack: parsed.errorDetails.stack } : {}),
            logs: parsed.logs ?? [],
            durationMs,
            language: input.language,
          };
          return finishErr(new CodeExecutionError(headline, details));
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

    const stdinPayload = buildCodeStdinPayload(input);

    child.stdin.write(stdinPayload, 'utf8');
    child.stdin.end();
  });
}
