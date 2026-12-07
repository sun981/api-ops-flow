import { useEffect, useMemo, useRef, useState } from 'react';
import { BookMarked, Check, Code2, Loader2, Sparkles } from 'lucide-react';
import type { Completion } from '@codemirror/autocomplete';
import {
  DEFAULT_JS_CODE,
  DEFAULT_PY_CODE,
  formatCodeInputAccessor,
  isDefaultCodeTemplate,
  isLegacyPerItemCodeConfig,
  type CodeInputBinding,
  type CodeLanguage,
  type CodeNodeConfig,
  type UpstreamAnalysisResult,
} from '@api-ops/shared';
import { api } from '../api/client';
import { SyntaxEditor, type SyntaxEditorHandle } from './SyntaxEditor';
import { buildSdkCompletions, buildSdkHoverDocs } from '../lib/sdkCompletions';
import {
  CodeInputsSection,
  CodeNodeNoteBanner,
  CodeOutputSection,
  LegacyPerItemNotice,
  useCodePreviewRunner,
} from './CodeNodePanels';

interface CodeEditorModalProps {
  open: boolean;
  onClose: () => void;
  config: CodeNodeConfig;
  onChange: (next: CodeNodeConfig) => void;
  nodeLabel?: string;
  nodeNote?: string;
  upstreamItems: unknown[];
  upstreamNodes: Record<string, unknown>;
  upstreamAnalysis?: UpstreamAnalysisResult;
  loadingFullUpstream?: boolean;
  onRunUpstreamNode?: (nodeId: string) => void;
  onHoverNode?: (nodeId: string | null) => void;
  isLocked?: boolean;
  /** Opens a built-in Handbook page (e.g. 'sdk/overview') in the Handbook peek modal. */
  onOpenHandbook?: (id: string) => void;
}

interface SnippetDef {
  id: string;
  label: string;
  language: CodeLanguage;
  suggestedInputs: CodeInputBinding[];
  code: string;
}

const CODE_SNIPPETS: SnippetDef[] = [
  {
    id: 'sdk-clean-dates',
    label: 'Clean dates with sdk.date.parse (JS)',
    language: 'javascript',
    suggestedInputs: [
      {
        name: 'rows',
        value: '[{"id":"001","date":"01/12/2568"},{"id":"002","date":45992},{"id":"003","date":"1/12/68"}]',
      },
    ],
    code: `// แปลงวันที่ปน พ.ศ./Excel serial/dd/MM/yyyy ให้เป็น ISO
const rows = Array.isArray(inputs.rows) ? inputs.rows : [];
return rows.map((r) => ({
  ...r,
  date: sdk.date.parse(r.date, { twoDigitYear: 'BE' }),
}));`,
  },
  {
    id: 'js_map_object',
    label: 'แปลงฟิลด์เป็น Object (JS)',
    language: 'javascript',
    suggestedInputs: [
      { name: 'id', value: '00127' },
      { name: 'name', value: 'Ada' },
    ],
    code: `// อ่านค่าจาก inputs.<name> แล้วคืน plain object
return {
  id: String(inputs.id ?? '').trim(),
  name: String(inputs.name ?? '').trim(),
};`,
  },
  {
    id: 'js_thai_name_split',
    label: 'ตัดคำนำหน้าไทย (นาย/นาง/น.ส.) & แยกชื่อ-สกุล (JS)',
    language: 'javascript',
    suggestedInputs: [
      { name: 'id', value: '00127' },
      { name: 'fullName', value: 'นายสมชาย ใจดี' },
    ],
    code: `// ตัดคำนำหน้าชื่อภาษาไทย/อังกฤษ และแยก firstName / lastName
const raw = String(inputs.fullName ?? '').trim();
const cleaned = raw.replace(/^(นาย|นางสาว|นาง|น\\.ส\\.|ดร\\.|Mr\\.|Ms\\.|Mrs\\.)\\s*/i, '');
const [firstName = '', ...rest] = cleaned.split(/\\s+/);
return {
  id: String(inputs.id ?? '').trim(),
  firstName,
  lastName: rest.join(' '),
};`,
  },
  {
    id: 'js_aggregate_rows',
    label: 'รวมยอดตามกลุ่มจาก Array (JS)',
    language: 'javascript',
    suggestedInputs: [
      {
        name: 'rows',
        value: '[{"department":"Sales","amount":1200},{"department":"Sales","amount":800},{"department":"Ops","amount":500}]',
      },
    ],
    code: `// รวมยอดจาก Array ที่ผูกไว้ใน inputs.rows
const list = Array.isArray(inputs.rows) ? inputs.rows : [];
const totals = new Map();
for (const row of list) {
  const dept = String(row.department ?? 'Unknown');
  const prev = totals.get(dept) ?? { department: dept, count: 0, totalAmount: 0 };
  prev.count += 1;
  prev.totalAmount += Number(row.amount ?? 0);
  totals.set(dept, prev);
}
console.log(\`Grouped \${list.length} rows into \${totals.size} groups\`);
return Array.from(totals.values());`,
  },
  {
    id: 'js_dedupe_rows',
    label: 'ตัดแถวที่ซ้ำกับรายการเดิม (JS)',
    language: 'javascript',
    suggestedInputs: [
      { name: 'rows', value: '' },
      { name: 'existingUsers', value: '' },
    ],
    code: `// เทียบ inputs.rows กับรายการเดิมใน inputs.existingUsers
const rows = Array.isArray(inputs.rows) ? inputs.rows : [];
const existing = Array.isArray(inputs.existingUsers) ? inputs.existingUsers : [];
const existingEmails = new Set(
  existing.map((u) => String(u.email ?? '').trim().toLowerCase())
);
const newOnly = rows.filter((row) => {
  const email = String(row.email ?? '').trim().toLowerCase();
  return email && !existingEmails.has(email);
});
console.log(\`Skipped \${rows.length - newOnly.length} existing rows\`);
return newOnly;`,
  },
  {
    id: 'py_map_object',
    label: 'แปลงฟิลด์เป็น Dict (Python)',
    language: 'python',
    suggestedInputs: [
      { name: 'id', value: '00127' },
      { name: 'name', value: 'Ada' },
    ],
    code: `# อ่านค่าจาก inputs.get("<name>") แล้วคืน dict
return {
    "id": str(inputs.get("id", "")).strip(),
    "name": str(inputs.get("name", "")).strip(),
}`,
  },
  {
    id: 'py_thai_name_split',
    label: 'ตัดคำนำหน้าไทย & แยกชื่อ-สกุล (Python)',
    language: 'python',
    suggestedInputs: [
      { name: 'id', value: '00127' },
      { name: 'fullName', value: 'นายสมชาย ใจดี' },
    ],
    code: `import re

raw = str(inputs.get("fullName", "")).strip()
cleaned = re.sub(r"^(นาย|นางสาว|นาง|น\\.ส\\.|ดร\\.|Mr\\.|Ms\\.|Mrs\\.)\\s*", "", raw, flags=re.I)
parts = cleaned.split()
first_name = parts[0] if len(parts) > 0 else ""
last_name = " ".join(parts[1:]) if len(parts) > 1 else ""

return {
    "id": str(inputs.get("id", "")).strip(),
    "firstName": first_name,
    "lastName": last_name,
}`,
  },
  {
    id: 'py_aggregate_rows',
    label: 'รวมยอดตามกลุ่มจาก List (Python)',
    language: 'python',
    suggestedInputs: [
      {
        name: 'rows',
        value: '[{"department":"Sales","amount":1200},{"department":"Sales","amount":800},{"department":"Ops","amount":500}]',
      },
    ],
    code: `rows = inputs.get("rows") or []
totals = {}
for row in rows:
    dept = str(row.get("department") or "Unknown")
    entry = totals.setdefault(dept, {"department": dept, "count": 0, "totalAmount": 0})
    entry["count"] += 1
    entry["totalAmount"] += float(row.get("amount") or 0)

print(f"Grouped {len(rows)} rows into {len(totals)} groups")
return list(totals.values())`,
  },
];

export function CodeEditorModal({
  open,
  onClose,
  config,
  onChange,
  nodeLabel,
  nodeNote,
  upstreamItems,
  upstreamNodes,
  upstreamAnalysis,
  loadingFullUpstream = false,
  onRunUpstreamNode,
  onHoverNode,
  isLocked = false,
  onOpenHandbook,
}: CodeEditorModalProps) {
  const editorRef = useRef<SyntaxEditorHandle | null>(null);
  const [pyAvailable, setPyAvailable] = useState<boolean | null>(null);

  const normalizedConfig: CodeNodeConfig = useMemo(
    () => ({
      language: config.language ?? 'javascript',
      inputs: Array.isArray(config.inputs) ? config.inputs : [],
      mode: config.mode ?? 'all_items',
      timeoutMs: config.timeoutMs ?? 10000,
      code: config.code ?? '',
    }),
    [config]
  );

  const runner = useCodePreviewRunner({
    config: normalizedConfig,
    upstreamItems,
    upstreamNodes,
    upstreamAnalysis,
  });

  useEffect(() => {
    if (!open) return;
    void api
      .getCodeRuntimes()
      .then((r) => setPyAvailable(r.python.available))
      .catch(() => setPyAvailable(null));
  }, [open]);

  const declaredInputs = normalizedConfig.inputs;
  const isLegacyPerItem = isLegacyPerItemCodeConfig(normalizedConfig);

  const editorCompletions = useMemo<Completion[]>(() => {
    const base: Completion[] = [
      { label: 'inputs', type: 'variable', detail: 'Object of bound Input variables' },
    ];

    for (const detail of runner.effectivePreview.rowDetails) {
      if (!detail.name) continue;
      base.push({
        label: formatCodeInputAccessor(detail.name, normalizedConfig.language),
        type: 'property',
        detail: `${detail.valueType}`,
      });
    }

    if (isLegacyPerItem) {
      base.push(
        { label: 'item', type: 'variable', detail: 'Legacy current row/item' },
        { label: 'index', type: 'variable', detail: 'Legacy 0-based row index' }
      );
    }

    if (normalizedConfig.language === 'javascript') base.push(...buildSdkCompletions());
    return base;
  }, [isLegacyPerItem, normalizedConfig.language, runner.effectivePreview.rowDetails]);

  if (!open) return null;

  const handleLanguageChange = (nextLang: CodeLanguage) => {
    if (isLocked || nextLang === normalizedConfig.language) return;
    const nextCode = isDefaultCodeTemplate(normalizedConfig.code)
      ? nextLang === 'javascript'
        ? DEFAULT_JS_CODE
        : DEFAULT_PY_CODE
      : normalizedConfig.code;
    onChange({ ...normalizedConfig, language: nextLang, code: nextCode });
    runner.clearPreviewOutput();
  };

  const handleInputsChange = (nextInputs: CodeInputBinding[]) => {
    onChange({
      ...normalizedConfig,
      inputs: nextInputs,
      ...(nextInputs.length > 0 && normalizedConfig.mode === 'per_item' ? { mode: 'all_items' } : {}),
    });
  };

  const handleConvertLegacyToInputs = () => {
    if (isLocked) return;
    onChange({
      ...normalizedConfig,
      mode: 'all_items',
    });
  };

  const matchingSnippets = CODE_SNIPPETS.filter((s) => s.language === normalizedConfig.language);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--modal-backdrop)] p-3 backdrop-blur-sm">
      <div className="flex h-[92vh] w-[96vw] max-w-[1600px] flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-950/80 px-5 py-3">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-amber-500/40 bg-amber-500/15 text-amber-300">
              <Code2 className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-50">
                {nodeLabel ? `${nodeLabel} — Code Workbench` : 'Code Node Workbench'}
              </h2>
              <p className="text-xs text-slate-400">
                กำหนด Inputs → เขียนโค้ดเรียก <code className="text-amber-300">inputs.&lt;name&gt;</code> → Preview Output ทันทีโดยไม่รันโหนดอื่น
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {loadingFullUpstream && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[11px] font-medium text-sky-200">
                <Loader2 className="h-3 w-3 animate-spin" />
                Loading full upstream data…
              </span>
            )}
            {/* Language Switch */}
            <div className="flex rounded-lg border border-slate-700 bg-slate-950 p-0.5 text-xs">
              <button
                type="button"
                disabled={isLocked}
                onClick={() => handleLanguageChange('javascript')}
                className={`rounded-md px-3 py-1 font-semibold transition ${
                  normalizedConfig.language === 'javascript'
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
                  normalizedConfig.language === 'python'
                    ? 'bg-sky-500 text-slate-950'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Python 3 {pyAvailable === false ? '(Docker only)' : ''}
              </button>
            </div>

            {/* Snippets */}
            <select
              value=""
              disabled={isLocked}
              onChange={(e) => {
                const sn = CODE_SNIPPETS.find((s) => s.id === e.target.value);
                if (sn) {
                  const nextInputs =
                    normalizedConfig.inputs.length > 0 ? normalizedConfig.inputs : sn.suggestedInputs;
                  onChange({
                    ...normalizedConfig,
                    language: sn.language,
                    mode: 'all_items',
                    inputs: nextInputs,
                    code: sn.code,
                  });
                }
              }}
              className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200 outline-none"
            >
              <option value="">แทรกตัวอย่างโค้ด...</option>
              {matchingSnippets.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>

            {normalizedConfig.language === 'javascript' && onOpenHandbook && (
              <button
                type="button"
                onClick={() => onOpenHandbook('sdk/overview')}
                title="Built-in Code SDK reference (sdk.str / num / to / date / arr / obj)"
                className="inline-flex items-center gap-1 rounded-lg border border-teal-500/40 bg-teal-500/10 px-2.5 py-1.5 text-xs font-semibold text-teal-200 hover:bg-teal-500/20"
              >
                <BookMarked className="h-3.5 w-3.5" />
                SDK
              </button>
            )}

            <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
              <span>Timeout:</span>
              <input
                type="number"
                min={500}
                max={60000}
                step={1000}
                disabled={isLocked}
                value={normalizedConfig.timeoutMs}
                onChange={(e) =>
                  onChange({ ...normalizedConfig, timeoutMs: Math.max(500, Number(e.target.value)) })
                }
                className="w-20 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100"
              />
              <span>ms</span>
            </div>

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

        {/* Main 3-Column Flow: 1. Inputs → 2. Code → 3. Output */}
        <div className="grid min-h-0 flex-1 grid-cols-12 overflow-hidden">
          {/* Column 1: Inputs Mapping (4/12) */}
          <div className="col-span-4 flex min-h-0 flex-col overflow-y-auto border-r border-slate-800 bg-slate-900/90 p-3.5">
            <CodeInputsSection
              inputs={declaredInputs}
              language={normalizedConfig.language}
              onChangeInputs={handleInputsChange}
              upstreamAnalysis={upstreamAnalysis}
              onRunUpstreamNode={onRunUpstreamNode}
              onHoverNode={onHoverNode}
              disabled={isLocked}
              runner={runner}
              onInsertAccessor={(accessor) => editorRef.current?.insertAtCursor(accessor)}
            />
          </div>

          {/* Column 2: Code Editor (4/12) */}
          <div className="col-span-4 flex min-h-0 flex-col gap-2 border-r border-slate-800 bg-[var(--surface-code)] p-3">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="text-[11px] font-semibold text-slate-200">
                2. โค้ด ({normalizedConfig.language === 'python' ? 'Python 3' : 'JavaScript'})
              </span>
              <span className="text-[10px] text-slate-500">Ctrl+Enter เพื่อ Preview</span>
            </div>

            <CodeNodeNoteBanner note={nodeNote} />
            <LegacyPerItemNotice
              config={normalizedConfig}
              disabled={isLocked}
              onConvertToInputsMode={handleConvertLegacyToInputs}
            />

            {/* Clickable input accessor pills */}
            <div className="flex flex-wrap items-center gap-1 rounded-lg border border-slate-800/90 bg-slate-950/70 px-2.5 py-1.5 text-[10px] text-slate-400">
              <Sparkles className="h-3 w-3 shrink-0 text-amber-400" />
              <span>ตัวแปร:</span>
              {declaredInputs.filter((i) => i.name.trim()).length > 0 ? (
                declaredInputs
                  .filter((i) => i.name.trim())
                  .map((inp, idx) => {
                    const accessor = formatCodeInputAccessor(inp.name, normalizedConfig.language);
                    return (
                      <button
                        key={`${inp.name}-${idx}`}
                        type="button"
                        disabled={isLocked}
                        onClick={() => editorRef.current?.insertAtCursor(accessor)}
                        className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-amber-300 ring-1 ring-amber-500/30 transition hover:bg-amber-500/25 disabled:opacity-60"
                        title={`คลิกเพื่อแทรก ${accessor}`}
                      >
                        {accessor}
                      </button>
                    );
                  })
              ) : (
                <code className="rounded bg-slate-800 px-1.5 py-0.5 text-amber-300">
                  inputs {'{}'}
                </code>
              )}
              <span className="ml-auto text-slate-500">
                {normalizedConfig.language === 'python' ? 'return dict/list' : 'return { ... }'}
              </span>
            </div>

            <SyntaxEditor
              ref={editorRef}
              value={normalizedConfig.code}
              onChange={(next) => onChange({ ...normalizedConfig, code: next })}
              language={normalizedConfig.language}
              readOnly={isLocked}
              height="100%"
              completions={editorCompletions}
              hoverDocs={normalizedConfig.language === 'javascript' ? buildSdkHoverDocs() : undefined}
              onRunShortcut={() => void runner.handleRunPreview()}
              placeholder={
                normalizedConfig.language === 'javascript'
                  ? 'return { id: String(inputs.id ?? ""), name: String(inputs.name ?? "") };'
                  : 'return {"id": str(inputs.get("id", ""))}'
              }
              className="min-h-0 flex-1 border-slate-800"
            />
          </div>

          {/* Column 3: Output Preview (4/12) */}
          <div className="col-span-4 flex min-h-0 flex-col bg-slate-900/95 p-3.5">
            <CodeOutputSection runner={runner} />
          </div>
        </div>
      </div>
    </div>
  );
}
