import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Code2,
  Loader2,
  Play,
  Sparkles,
  Terminal,
  XCircle,
} from 'lucide-react';
import type { Completion } from '@codemirror/autocomplete';
import {
  DEFAULT_JS_ALL_ITEMS_CODE,
  DEFAULT_JS_PER_ITEM_CODE,
  DEFAULT_PY_ALL_ITEMS_CODE,
  DEFAULT_PY_PER_ITEM_CODE,
  parsePathSegments,
  type CodeExecutionMode,
  type CodeLanguage,
  type CodeNodeConfig,
  type UpstreamAnalysisResult,
} from '@api-ops/shared';
import { api } from '../api/client';
import { SyntaxEditor, type SyntaxEditorHandle } from './SyntaxEditor';
import { VariablePickerPopover } from './VariablePickerPopover';

interface CodeEditorModalProps {
  open: boolean;
  onClose: () => void;
  config: CodeNodeConfig;
  onChange: (next: CodeNodeConfig) => void;
  upstreamItems: unknown[];
  upstreamNodes: Record<string, unknown>;
  upstreamAnalysis?: UpstreamAnalysisResult;
  isLocked?: boolean;
}

interface SnippetDef {
  id: string;
  label: string;
  language: CodeLanguage;
  mode: CodeExecutionMode;
  code: string;
}

const CODE_SNIPPETS: SnippetDef[] = [
  {
    id: 'js_filter_valid',
    label: 'Filter valid email rows (JS)',
    language: 'javascript',
    mode: 'all_items',
    code: `// Filter rows with valid email & normalize lowercase
const valid = items.filter((item) => {
  const email = String(item.email || item['อีเมลบริษัท'] || '').trim();
  return /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email);
});
console.log(\`Kept \${valid.length} / \${items.length} valid rows\`);
return valid;`,
  },
  {
    id: 'js_thai_name_split',
    label: 'Strip Thai prefix (นาย/นาง/น.ส.) & split name (JS)',
    language: 'javascript',
    mode: 'per_item',
    code: `// Strip Thai titles and split into firstName / lastName
const raw = String(item['ชื่อ-นามสกุล'] || item.fullName || '').trim();
const cleaned = raw.replace(/^(นาย|นางสาว|นาง|น\\.ส\\.|ดร\\.|Mr\\.|Ms\\.|Mrs\\.)\\s*/i, '');
const [firstName = '', ...rest] = cleaned.split(/\\s+/);
return {
  ...item,
  firstName,
  lastName: rest.join(' '),
};`,
  },
  {
    id: 'js_dedupe_upstream',
    label: 'Deduplicate against upstream GET node (JS)',
    language: 'javascript',
    mode: 'all_items',
    code: `// Compare Excel rows against an upstream GET HTTP node (e.g. nodes.http_get)
const existingList = nodes.http_get?.body?.data?.items || [];
const existingEmails = new Set(
  existingList.map((u) => String(u.email || '').toLowerCase())
);
const newOnly = items.filter((item) => {
  const email = String(item.email || '').toLowerCase();
  return email && !existingEmails.has(email);
});
console.log(\`Skipped \${items.length - newOnly.length} existing users\`);
return newOnly;`,
  },
  {
    id: 'py_filter_valid',
    label: 'Filter valid email rows (Python)',
    language: 'python',
    mode: 'all_items',
    code: `import re

valid = []
for row in items:
    email = str(row.get("email") or row.get("อีเมลบริษัท") or "").strip()
    if re.match(r"^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$", email):
        valid.append({**row, "email": email.lower()})

print(f"Kept {len(valid)} / {len(items)} valid rows")
return valid`,
  },
  {
    id: 'py_thai_name_split',
    label: 'Strip Thai prefix (นาย/นาง/น.ส.) & split name (Python)',
    language: 'python',
    mode: 'per_item',
    code: `import re

raw = str(item.get("ชื่อ-นามสกุล") or item.get("fullName") or "").strip()
cleaned = re.sub(r"^(นาย|นางสาว|นาง|น\\.ส\\.|ดร\\.|Mr\\.|Ms\\.|Mrs\\.)\\s*", "", raw, flags=re.I)
parts = cleaned.split()
first_name = parts[0] if len(parts) > 0 else ""
last_name = " ".join(parts[1:]) if len(parts) > 1 else ""

return {
    **item,
    "firstName": first_name,
    "lastName": last_name,
}`,
  },
  {
    id: 'py_dedupe_upstream',
    label: 'Deduplicate against upstream GET node (Python)',
    language: 'python',
    mode: 'all_items',
    code: `existing = nodes.get("http_get", {}).get("body", {}).get("data", {}).get("items", [])
existing_emails = {str(u.get("email", "")).lower() for u in existing}

new_only = [
    row for row in items
    if str(row.get("email", "")).lower() not in existing_emails
]
print(f"Skipped {len(items) - len(new_only)} existing users")
return new_only`,
  },
];

export function CodeEditorModal({
  open,
  onClose,
  config,
  onChange,
  upstreamItems,
  upstreamNodes,
  upstreamAnalysis,
  isLocked = false,
}: CodeEditorModalProps) {
  const editorRef = useRef<SyntaxEditorHandle | null>(null);
  const [running, setRunning] = useState(false);
  const [testResult, setTestResult] = useState<{
    result: unknown;
    logs: string[];
    durationMs: number;
  } | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const [pyAvailable, setPyAvailable] = useState<boolean | null>(null);

  useEffect(() => {
    if (!open) return;
    void api
      .getCodeRuntimes()
      .then((r) => setPyAvailable(r.python.available))
      .catch(() => setPyAvailable(null));
  }, [open]);

  if (!open) return null;

  const isDefaultCode = (c: string) =>
    [
      DEFAULT_JS_ALL_ITEMS_CODE,
      DEFAULT_JS_PER_ITEM_CODE,
      DEFAULT_PY_ALL_ITEMS_CODE,
      DEFAULT_PY_PER_ITEM_CODE,
      '',
    ].includes(c.trim());

  const handleLanguageChange = (nextLang: CodeLanguage) => {
    if (isLocked || nextLang === config.language) return;
    let nextCode = config.code;
    if (isDefaultCode(config.code)) {
      nextCode =
        nextLang === 'javascript'
          ? config.mode === 'all_items'
            ? DEFAULT_JS_ALL_ITEMS_CODE
            : DEFAULT_JS_PER_ITEM_CODE
          : config.mode === 'all_items'
            ? DEFAULT_PY_ALL_ITEMS_CODE
            : DEFAULT_PY_PER_ITEM_CODE;
    }
    onChange({ ...config, language: nextLang, code: nextCode });
    setTestResult(null);
    setTestError(null);
  };

  const handleModeChange = (nextMode: CodeExecutionMode) => {
    if (isLocked || nextMode === config.mode) return;
    let nextCode = config.code;
    if (isDefaultCode(config.code)) {
      nextCode =
        config.language === 'javascript'
          ? nextMode === 'all_items'
            ? DEFAULT_JS_ALL_ITEMS_CODE
            : DEFAULT_JS_PER_ITEM_CODE
          : nextMode === 'all_items'
            ? DEFAULT_PY_ALL_ITEMS_CODE
            : DEFAULT_PY_PER_ITEM_CODE;
    }
    onChange({ ...config, mode: nextMode, code: nextCode });
  };

  const handleTestRun = async () => {
    setRunning(true);
    setTestError(null);
    try {
      const sampleItems =
        upstreamItems.length > 0
          ? upstreamItems
          : [{ email: 'sample@company.co.th', name: 'นายสมชาย ใจดี' }];
      const res = await api.testCode({
        language: config.language,
        mode: config.mode,
        code: config.code,
        timeoutMs: config.timeoutMs,
        items: sampleItems,
        nodes: upstreamNodes,
      });
      setTestResult({
        result: res.result,
        logs: res.logs,
        durationMs: res.durationMs,
      });
    } catch (err) {
      setTestResult(null);
      setTestError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  const matchingSnippets = CODE_SNIPPETS.filter((s) => s.language === config.language);

  const editorCompletions = useMemo<Completion[]>(() => {
    const base: Completion[] =
      config.mode === 'all_items'
        ? [
            { label: 'items', type: 'variable', detail: 'Array/List of upstream items' },
            { label: 'rows', type: 'variable', detail: 'Alias for items' },
            { label: 'nodes', type: 'variable', detail: 'Outputs of upstream nodes by ID' },
            { label: 'context', type: 'variable', detail: 'Full workflow context' },
          ]
        : [
            { label: 'item', type: 'variable', detail: 'Current row/item object' },
            { label: 'index', type: 'variable', detail: '0-based row index' },
            {
              label: config.language === 'python' ? 'original_row' : 'originalRow',
              type: 'variable',
              detail: 'Original Excel row',
            },
            { label: 'nodes', type: 'variable', detail: 'Outputs of upstream nodes by ID' },
            { label: 'context', type: 'variable', detail: 'Full workflow context' },
          ];

    // Add live upstream node IDs with their human-readable Labels to autocomplete!
    const seenNodeKeys = new Set<string>();
    const labelById = upstreamAnalysis?.nodeLabelById ?? {};
    for (const uid of upstreamAnalysis?.upstreamNodeIds ?? []) {
      seenNodeKeys.add(uid);
      base.push({
        label: `nodes.${uid}`,
        type: 'property',
        detail: `${labelById[uid] ?? uid} (Upstream)`,
      });
    }
    for (const nodeKey of Object.keys(upstreamNodes)) {
      if (seenNodeKeys.has(nodeKey)) continue;
      base.push({
        label: `nodes.${nodeKey}`,
        type: 'property',
        detail: `${labelById[nodeKey] ?? 'Upstream node'} output`,
      });
    }
    const sample = upstreamItems[0];
    if (sample && typeof sample === 'object' && !Array.isArray(sample)) {
      for (const k of Object.keys(sample as Record<string, unknown>)) {
        if (/^[a-zA-Z_$][\w$]*$/.test(k)) {
          base.push({
            label: config.mode === 'per_item' ? `item.${k}` : k,
            type: 'property',
            detail: 'Field from upstream row',
          });
        }
      }
    }
    return base;
  }, [config.language, config.mode, upstreamAnalysis, upstreamItems, upstreamNodes]);

  const expressionToCodeAccessor = (expr: string): string => {
    const raw = expr.replace(/^\{\{\s*|\s*\}\}$/g, '').trim();
    const segs = parsePathSegments(raw);
    if (segs.length === 0) return 'context';
    const root = String(segs[0]);
    const rest = segs.slice(1);

    if (config.language === 'python') {
      const pyBase =
        root === 'input' || root === '$input'
          ? 'context.get("input")'
          : root === 'loop' || root === 'parentLoop'
            ? `context.get(${JSON.stringify(root)}, {})`
            : `nodes.get(${JSON.stringify(root)}, {})`;
      if (rest.length === 0) return pyBase;
      return rest.reduce<string>(
        (acc, seg) =>
          typeof seg === 'number'
            ? `${acc}[${seg}]`
            : `${acc}.get(${JSON.stringify(seg)})`,
        pyBase
      );
    }

    const isJsIdent = (s: string) => /^[a-zA-Z_$][\w$]*$/.test(s);
    const jsBase =
      root === 'input' || root === '$input'
        ? 'context.input'
        : root === 'loop' || root === 'parentLoop'
          ? `context.${root}`
          : isJsIdent(root)
            ? `nodes.${root}`
            : `nodes[${JSON.stringify(root)}]`;
    return rest.reduce<string>(
      (acc, seg) =>
        typeof seg === 'number'
          ? `${acc}?.[${seg}]`
          : isJsIdent(seg)
            ? `${acc}?.${seg}`
            : `${acc}?.[${JSON.stringify(seg)}]`,
      jsBase
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 p-4 backdrop-blur-sm">
      <div className="flex h-[90vh] w-[94vw] max-w-[1440px] flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-950/80 px-5 py-3">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-yellow-500/40 bg-yellow-500/15 text-yellow-300">
              <Code2 className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-white">
                Code Node — JavaScript & Python Runner
              </h2>
              <p className="text-xs text-slate-400">
                เขียนสคริปต์แปลงข้อมูล กรองแถว หรือเทียบค่ากับโหนดต้นน้ำ (รันแยก Process + จำกัด Timeout)
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Language Switch */}
            <div className="flex rounded-lg border border-slate-700 bg-slate-950 p-0.5 text-xs">
              <button
                type="button"
                disabled={isLocked}
                onClick={() => handleLanguageChange('javascript')}
                className={`rounded-md px-3 py-1 font-semibold transition ${
                  config.language === 'javascript'
                    ? 'bg-amber-500 text-slate-950'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                JavaScript
              </button>
              <button
                type="button"
                disabled={isLocked}
                onClick={() => handleLanguageChange('python')}
                className={`rounded-md px-3 py-1 font-semibold transition ${
                  config.language === 'python'
                    ? 'bg-sky-500 text-slate-950'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Python 3 {pyAvailable === false ? '(Docker only)' : ''}
              </button>
            </div>

            {/* Mode Switch */}
            <div className="flex rounded-lg border border-slate-700 bg-slate-950 p-0.5 text-xs">
              <button
                type="button"
                disabled={isLocked}
                onClick={() => handleModeChange('all_items')}
                className={`rounded-md px-2.5 py-1 transition ${
                  config.mode === 'all_items'
                    ? 'bg-indigo-600 font-semibold text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                All Items
              </button>
              <button
                type="button"
                disabled={isLocked}
                onClick={() => handleModeChange('per_item')}
                className={`rounded-md px-2.5 py-1 transition ${
                  config.mode === 'per_item'
                    ? 'bg-indigo-600 font-semibold text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Per Item
              </button>
            </div>

            {/* Snippets */}
            <select
              value=""
              disabled={isLocked}
              onChange={(e) => {
                const sn = CODE_SNIPPETS.find((s) => s.id === e.target.value);
                if (sn) {
                  onChange({
                    ...config,
                    language: sn.language,
                    mode: sn.mode,
                    code: sn.code,
                  });
                }
              }}
              className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200 outline-none"
            >
              <option value="">Insert Snippet...</option>
              {matchingSnippets.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>

            <button
              type="button"
              disabled={running}
              onClick={() => void handleTestRun()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {running ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              Test Run (Ctrl+Enter)
            </button>

            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
            >
              <Check className="h-3.5 w-3.5" />
              Done
            </button>
          </div>
        </div>

        {/* Variable cheat-sheet bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900 px-5 py-2 text-[11px] text-slate-400">
          <div className="flex flex-wrap items-center gap-2">
            <Sparkles className="h-3.5 w-3.5 text-amber-400" />
            <span>Variables:</span>
            {config.mode === 'all_items' ? (
              <>
                <code className="rounded bg-slate-800 px-1.5 py-0.5 text-amber-300">items</code>
                <code className="rounded bg-slate-800 px-1.5 py-0.5 text-amber-300">rows</code>
                <code className="rounded bg-slate-800 px-1.5 py-0.5 text-sky-300">nodes</code>
                <code className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">context</code>
              </>
            ) : (
              <>
                <code className="rounded bg-slate-800 px-1.5 py-0.5 text-amber-300">item</code>
                <code className="rounded bg-slate-800 px-1.5 py-0.5 text-amber-300">index</code>
                <code className="rounded bg-slate-800 px-1.5 py-0.5 text-emerald-300">
                  {config.language === 'python' ? 'original_row' : 'originalRow'}
                </code>
                <code className="rounded bg-slate-800 px-1.5 py-0.5 text-sky-300">nodes</code>
              </>
            )}
            <span className="text-slate-500">
              · {config.language === 'javascript' ? 'console.log(...)' : 'print(...)'} captured below
            </span>
          </div>

          <div className="flex items-center gap-2">
            {upstreamAnalysis && upstreamAnalysis.groups.length > 0 && (
              <VariablePickerPopover
                groups={upstreamAnalysis.groups}
                chainPath={upstreamAnalysis.chainPath}
                disabled={isLocked}
                buttonLabel="Insert Upstream Var"
                onInsert={(expr) => {
                  const snippet = expressionToCodeAccessor(expr);
                  editorRef.current?.insertAtCursor(snippet);
                }}
              />
            )}
            <div className="flex items-center gap-1.5">
              <span>Timeout (ms):</span>
              <input
                type="number"
                min={500}
                max={60000}
                step={1000}
                disabled={isLocked}
                value={config.timeoutMs}
                onChange={(e) =>
                  onChange({ ...config, timeoutMs: Math.max(500, Number(e.target.value)) })
                }
                className="w-20 rounded border border-slate-700 bg-slate-950 px-2 py-0.5 font-mono text-xs text-slate-100"
              />
            </div>
          </div>
        </div>

        {/* Main Split Pane */}
        <div className="grid min-h-0 flex-1 grid-cols-12 overflow-hidden">
          {/* Code Editor */}
          <div className="col-span-7 flex min-h-0 flex-col border-r border-slate-800 bg-[#090f1d] p-2">
            <SyntaxEditor
              ref={editorRef}
              value={config.code}
              onChange={(next) => onChange({ ...config, code: next })}
              language={config.language}
              readOnly={isLocked}
              height="100%"
              completions={editorCompletions}
              onRunShortcut={() => void handleTestRun()}
              placeholder={
                config.language === 'javascript'
                  ? 'return items.map((item) => ({ ...item }));'
                  : 'return items'
              }
              className="min-h-0 flex-1 border-slate-800"
            />
          </div>

          {/* Right Pane: Input Sample + Live Test Output */}
          <div className="col-span-5 flex min-h-0 flex-col bg-slate-900">
            {/* Upstream Input Preview */}
            <div className="flex h-44 shrink-0 flex-col border-b border-slate-800 p-3">
              <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold text-slate-300">
                <span>
                  Upstream Input Preview ({upstreamItems.length} item
                  {upstreamItems.length === 1 ? '' : 's'})
                </span>
                {upstreamItems.length === 0 && (
                  <span className="text-amber-400">Using 1 mock sample row for test</span>
                )}
              </div>
              <pre className="min-h-0 flex-1 overflow-auto rounded-xl border border-slate-800 bg-slate-950 p-2.5 font-mono text-[11px] text-slate-300">
                {JSON.stringify(
                  upstreamItems.length > 0
                    ? upstreamItems.slice(0, 3)
                    : [{ email: 'sample@company.co.th', name: 'นายสมชาย ใจดี' }],
                  null,
                  2
                )}
              </pre>
            </div>

            {/* Live Test Output & Logs */}
            <div className="flex min-h-0 flex-1 flex-col p-3">
              <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold text-slate-300">
                <span className="inline-flex items-center gap-1.5">
                  <Terminal className="h-3.5 w-3.5 text-emerald-400" />
                  Test Result & Console Output
                </span>
                {testResult && (
                  <span className="font-mono text-[10px] text-emerald-400">
                    OK · {testResult.durationMs}ms
                    {Array.isArray(testResult.result) ? ` · ${testResult.result.length} item(s)` : ''}
                  </span>
                )}
              </div>

              {testError ? (
                <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto rounded-xl border border-rose-500/40 bg-rose-950/30 p-3">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-rose-300">
                    <XCircle className="h-4 w-4" /> Execution Error
                  </div>
                  <pre className="whitespace-pre-wrap font-mono text-[11px] text-rose-200">
                    {testError}
                  </pre>
                </div>
              ) : testResult ? (
                <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">
                  {testResult.logs.length > 0 && (
                    <div className="max-h-28 shrink-0 overflow-auto rounded-lg border border-slate-800 bg-slate-950 p-2 font-mono text-[11px] text-amber-300">
                      {testResult.logs.map((line, i) => (
                        <div key={i}>{line}</div>
                      ))}
                    </div>
                  )}
                  <pre className="min-h-0 flex-1 overflow-auto rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] text-emerald-300">
                    {JSON.stringify(testResult.result ?? null, null, 2)}
                  </pre>
                </div>
              ) : (
                <div className="flex flex-1 items-center justify-center rounded-xl border border-dashed border-slate-800 text-xs text-slate-500">
                  กด <strong className="mx-1 text-emerald-400">Test Run</strong> หรือ Ctrl+Enter เพื่อทดสอบโค้ดทันที
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
