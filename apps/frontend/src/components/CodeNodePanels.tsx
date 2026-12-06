import { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Braces,
  Code2,
  FileText,
  FlaskConical,
  Loader2,
  Maximize2,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  Table2,
  Terminal,
  Trash2,
  Wand2,
  XCircle,
} from 'lucide-react';
import type { Completion } from '@codemirror/autocomplete';
import {
  DEFAULT_JS_CODE,
  DEFAULT_PY_CODE,
  formatCodeInputAccessor,
  formatCodePreviewSampleValue,
  getCodeValueTypeLabel,
  isDefaultCodeTemplate,
  isLegacyPerItemCodeConfig,
  parseCodePreviewSampleValue,
  resolveCodeInputs,
  type CodeExecutionErrorDetails,
  type CodeInputBinding,
  type CodeLanguage,
  type CodeNodeConfig,
  type UpstreamAnalysisResult,
} from '@api-ops/shared';
import { api } from '../api/client';
import { ExpressionInput } from './ExpressionInput';
import { SyntaxEditor, type SyntaxEditorHandle } from './SyntaxEditor';
import { buildSdkCompletions, buildSdkHoverDocs } from '../lib/sdkCompletions';

export const PREVIEW_ARRAY_LIMIT_OPTIONS = [1, 3, 5, 10] as const;

export interface CodePreviewResult {
  result: unknown;
  logs: string[];
  durationMs: number;
  language: CodeLanguage;
  inputKeys: string[];
  usedLegacyPerItem: boolean;
}

function sanitizeSuggestedName(raw: string, used: Set<string>): string {
  const leaf = raw.split('.').pop() ?? raw;
  let cleaned = leaf.replace(/[^A-Za-z0-9_$]/g, '_');
  if (!cleaned || /^[0-9]/.test(cleaned)) {
    cleaned = `field_${cleaned || 'val'}`;
  }
  let candidate = cleaned;
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${cleaned}_${suffix}`;
    suffix += 1;
  }
  used.add(candidate);
  return candidate;
}

export function suggestInputsFromUpstream(
  analysis?: UpstreamAnalysisResult
): CodeInputBinding[] {
  if (!analysis) return [];
  const used = new Set<string>();

  // 1. Inside a Loop: prefer leaf fields from `loop.item.*`
  const loopGroup = analysis.groups.find((g) => g.kind === 'loop');
  if (loopGroup) {
    const itemLeaves = loopGroup.suggestions
      .filter((s) => {
        const fp = s.fieldPath ?? '';
        return fp.startsWith('item.') && fp.split('.').length === 2;
      })
      .slice(0, 6);
    if (itemLeaves.length > 0) {
      return itemLeaves.map((s) => ({
        name: sanitizeSuggestedName((s.fieldPath ?? '').slice('item.'.length), used),
        value: s.expression,
      }));
    }
    return [{ name: 'item', value: '{{loop.item}}' }];
  }

  // 2. Immediate parent is a tabular source (Excel / Field Mapper / SQL Query)
  if (analysis.immediateParent) {
    const { id, type } = analysis.immediateParent;
    if (type === 'excel_input') {
      return [{ name: 'rows', value: `{{${id}.rows}}` }];
    }
    if (type === 'field_mapper' || type === 'sql_query') {
      return [{ name: 'rows', value: `{{${id}.items}}` }];
    }
  }

  // 3. Flowing {{input.*}} leaf fields
  const inputGroup = analysis.groups.find((g) => g.kind === 'input');
  if (inputGroup) {
    const leaves = inputGroup.suggestions
      .filter((s) => {
        const fp = s.fieldPath ?? '';
        return fp !== '' && !fp.includes('.') && fp !== '(whole item)';
      })
      .slice(0, 6);
    if (leaves.length > 0) {
      return leaves.map((s) => ({
        name: sanitizeSuggestedName(s.fieldPath ?? 'field', used),
        value: s.expression,
      }));
    }
  }

  // 4. First upstream node group
  const upstreamGroup = analysis.groups.find((g) => g.kind === 'upstream_node');
  if (upstreamGroup && upstreamGroup.suggestions.length > 0) {
    const picks = upstreamGroup.suggestions.slice(0, 4);
    return picks.map((s) => ({
      name: sanitizeSuggestedName(s.fieldPath || 'data', used),
      value: s.expression,
    }));
  }

  return [];
}

function formatCompactValueBadge(val: unknown): string {
  if (val === undefined) return 'undefined';
  if (val === null) return 'null';
  if (typeof val === 'string') {
    const short = val.length > 48 ? `${val.slice(0, 48)}…` : val;
    return JSON.stringify(short);
  }
  if (typeof val === 'number' || typeof val === 'boolean') {
    return String(val);
  }
  if (Array.isArray(val)) {
    if (val.length === 0) return '[]';
    try {
      const first = JSON.stringify(val[0]);
      const clipped = first.length > 42 ? `${first.slice(0, 42)}…` : first;
      return `[${clipped}${val.length > 1 ? `, +${val.length - 1}` : ''}]`;
    } catch {
      return `[${val.length} items]`;
    }
  }
  try {
    const s = JSON.stringify(val);
    return s.length > 56 ? `${s.slice(0, 56)}…` : s;
  } catch {
    return '{...}';
  }
}

export function useCodePreviewRunner(params: {
  config: CodeNodeConfig;
  upstreamItems: unknown[];
  upstreamNodes: Record<string, unknown>;
  upstreamAnalysis?: UpstreamAnalysisResult;
}) {
  const { config, upstreamItems, upstreamNodes, upstreamAnalysis } = params;
  const [arrayLimit, setArrayLimit] = useState<number>(3);
  const [sampleOverrides, setSampleOverrides] = useState<Record<number, string>>({});
  const [editingOverrides, setEditingOverrides] = useState<Record<number, boolean>>({});
  const [running, setRunning] = useState(false);
  const [previewResult, setPreviewResult] = useState<CodePreviewResult | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewErrorDetails, setPreviewErrorDetails] = useState<CodeExecutionErrorDetails | null>(
    null
  );

  const previewContext = useMemo(
    () => upstreamAnalysis?.previewContext ?? upstreamNodes ?? {},
    [upstreamAnalysis?.previewContext, upstreamNodes]
  );

  const baseResolved = useMemo(
    () => resolveCodeInputs(config.inputs ?? [], previewContext, { arrayItemLimit: arrayLimit }),
    [config.inputs, previewContext, arrayLimit]
  );

  const effectivePreview = useMemo(() => {
    const effectiveInputs: Record<string, unknown> = {};
    const rowDetails: Array<{
      index: number;
      name: string;
      resolvedValue: unknown;
      valueType: string;
      truncatedFrom?: number;
      isOverridden: boolean;
      overrideError?: string;
    }> = [];

    const bindings = config.inputs ?? [];
    const baseByIndex = new Map(baseResolved.entries.map((e) => [e.index, e]));

    bindings.forEach((binding, index) => {
      const name = String(binding.name ?? '').trim();
      const baseEntry = baseByIndex.get(index);
      const hasOverride = Object.prototype.hasOwnProperty.call(sampleOverrides, index);

      let value: unknown = baseEntry?.resolvedValue;
      let valueType = baseEntry?.valueType ?? getCodeValueTypeLabel(value);
      let truncatedFrom = baseEntry?.truncatedFrom;
      let overrideError: string | undefined;

      if (hasOverride) {
        const parsed = parseCodePreviewSampleValue(sampleOverrides[index] ?? '');
        value = parsed.value;
        valueType = parsed.valueType;
        overrideError = parsed.error;
        truncatedFrom = undefined;
        if (Array.isArray(value) && value.length > arrayLimit) {
          truncatedFrom = value.length;
          value = value.slice(0, arrayLimit);
          valueType = getCodeValueTypeLabel(value);
        }
      }

      if (name) {
        effectiveInputs[name] = value;
      }

      rowDetails.push({
        index,
        name,
        resolvedValue: value,
        valueType,
        truncatedFrom,
        isOverridden: hasOverride,
        overrideError,
      });
    });

    return {
      effectiveInputs,
      rowDetails,
      duplicateNames: baseResolved.duplicateNames,
      hasAnyArray: rowDetails.some((r) => Array.isArray(r.resolvedValue) || r.truncatedFrom !== undefined),
    };
  }, [arrayLimit, baseResolved, config.inputs, sampleOverrides]);

  const setOverrideForRow = (index: number, raw: string) => {
    setSampleOverrides((prev) => ({ ...prev, [index]: raw }));
  };

  const removeOverrideRow = (removedIndex: number) => {
    setSampleOverrides((prev) => {
      const next: Record<number, string> = {};
      for (const [k, v] of Object.entries(prev)) {
        const idx = Number(k);
        if (idx < removedIndex) next[idx] = v;
        else if (idx > removedIndex) next[idx - 1] = v;
      }
      return next;
    });
    setEditingOverrides((prev) => {
      const next: Record<number, boolean> = {};
      for (const [k, v] of Object.entries(prev)) {
        const idx = Number(k);
        if (idx < removedIndex) next[idx] = v;
        else if (idx > removedIndex) next[idx - 1] = v;
      }
      return next;
    });
  };

  const clearOverrideForRow = (index: number) => {
    setSampleOverrides((prev) => {
      const next = { ...prev };
      delete next[index];
      return next;
    });
    setEditingOverrides((prev) => ({ ...prev, [index]: false }));
  };

  const toggleOverrideEditor = (index: number, currentVal: unknown) => {
    setEditingOverrides((prev) => {
      const nextOpen = !prev[index];
      if (nextOpen && !Object.prototype.hasOwnProperty.call(sampleOverrides, index)) {
        setSampleOverrides((ov) => ({
          ...ov,
          [index]: formatCodePreviewSampleValue(currentVal),
        }));
      }
      return { ...prev, [index]: nextOpen };
    });
  };

  const clearPreviewOutput = () => {
    setPreviewResult(null);
    setPreviewError(null);
    setPreviewErrorDetails(null);
  };

  const handleRunPreview = async () => {
    const firstErr = effectivePreview.rowDetails.find((r) => r.overrideError);
    if (firstErr) {
      setPreviewError(`ค่าตัวอย่างของ inputs.${firstErr.name || `#${firstErr.index + 1}`} ไม่ถูกต้อง: ${firstErr.overrideError}`);
      setPreviewErrorDetails(null);
      setPreviewResult(null);
      return;
    }

    setRunning(true);
    setPreviewError(null);
    setPreviewErrorDetails(null);
    try {
      const legacyPerItem = isLegacyPerItemCodeConfig(config);
      const cappedItems =
        upstreamItems.length > 0
          ? upstreamItems.slice(0, arrayLimit)
          : legacyPerItem
            ? [
                { id: '00127', name: 'Ada' },
                { id: '00128', name: 'Grace' },
              ]
            : [];

      const res = await api.testCode({
        language: config.language,
        mode: legacyPerItem ? 'per_item' : 'all_items',
        code: config.code,
        timeoutMs: config.timeoutMs,
        inputs: effectivePreview.effectiveInputs,
        items: cappedItems,
        nodes: upstreamNodes,
      });

      setPreviewResult({
        result: res.result,
        logs: res.logs,
        durationMs: res.durationMs,
        language: res.language,
        inputKeys: Object.keys(effectivePreview.effectiveInputs),
        usedLegacyPerItem: legacyPerItem,
      });
    } catch (err) {
      setPreviewResult(null);
      setPreviewError(err instanceof Error ? err.message : String(err));
      const typed = err as Error & { payload?: { errorDetails?: CodeExecutionErrorDetails } };
      setPreviewErrorDetails(typed.payload?.errorDetails ?? null);
    } finally {
      setRunning(false);
    }
  };

  return {
    arrayLimit,
    setArrayLimit,
    sampleOverrides,
    editingOverrides,
    setOverrideForRow,
    clearOverrideForRow,
    removeOverrideRow,
    toggleOverrideEditor,
    effectivePreview,
    running,
    previewResult,
    previewError,
    previewErrorDetails,
    clearPreviewOutput,
    handleRunPreview,
  };
}

interface CodeInputsSectionProps {
  inputs: CodeInputBinding[];
  language: CodeLanguage;
  onChangeInputs: (next: CodeInputBinding[]) => void;
  upstreamAnalysis?: UpstreamAnalysisResult;
  onRunUpstreamNode?: (nodeId: string) => void;
  onHoverNode?: (nodeId: string | null) => void;
  disabled?: boolean;
  compact?: boolean;
  runner: ReturnType<typeof useCodePreviewRunner>;
  onInsertAccessor?: (accessor: string) => void;
}

export function CodeInputsSection({
  inputs,
  language,
  onChangeInputs,
  upstreamAnalysis,
  onRunUpstreamNode,
  onHoverNode,
  disabled = false,
  compact = false,
  runner,
  onInsertAccessor,
}: CodeInputsSectionProps) {
  const {
    arrayLimit,
    setArrayLimit,
    sampleOverrides,
    editingOverrides,
    setOverrideForRow,
    clearOverrideForRow,
    removeOverrideRow,
    toggleOverrideEditor,
    effectivePreview,
  } = runner;

  const canAutoFill = Boolean(
    upstreamAnalysis &&
      (upstreamAnalysis.groups.length > 0 || upstreamAnalysis.immediateParent)
  );

  const handleAddRow = () => {
    if (disabled) return;
    onChangeInputs([...inputs, { name: '', value: '' }]);
  };

  const handleAutoFill = () => {
    if (disabled || !upstreamAnalysis) return;
    const suggested = suggestInputsFromUpstream(upstreamAnalysis);
    if (suggested.length === 0) return;
    const existingNames = new Set(inputs.map((i) => i.name.trim()).filter(Boolean));
    const additions = suggested.filter((s) => !existingNames.has(s.name));
    if (additions.length > 0) {
      onChangeInputs([...inputs, ...additions]);
    }
  };

  const handleInsertSampleBindings = () => {
    if (disabled) return;
    onChangeInputs([
      { name: 'id', value: '00127' },
      { name: 'name', value: 'Ada' },
    ]);
  };

  const updateRow = (index: number, patch: Partial<CodeInputBinding>) => {
    if (disabled) return;
    onChangeInputs(inputs.map((row, idx) => (idx === index ? { ...row, ...patch } : row)));
  };

  const removeRow = (index: number) => {
    if (disabled) return;
    onChangeInputs(inputs.filter((_, idx) => idx !== index));
    removeOverrideRow(index);
  };

  const duplicateSet = new Set(effectivePreview.duplicateNames);

  return (
    <div className="flex flex-col gap-2">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] font-semibold text-slate-200">
            1. Inputs ({inputs.length})
          </span>
          <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
            {language === 'python' ? 'inputs["name"]' : 'inputs.name'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {effectivePreview.hasAnyArray && (
            <label className="flex items-center gap-1 text-[10px] text-slate-400">
              <span>Preview:</span>
              <select
                value={arrayLimit}
                onChange={(e) => setArrayLimit(Number(e.target.value))}
                className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 font-mono text-[10px] text-slate-200"
              >
                {PREVIEW_ARRAY_LIMIT_OPTIONS.map((n) => (
                  <option key={n} value={n}>
                    {n} แถว
                  </option>
                ))}
              </select>
            </label>
          )}
          {canAutoFill && !disabled && (
            <button
              type="button"
              onClick={handleAutoFill}
              className="inline-flex items-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-500/15 px-2 py-1 text-[10px] font-semibold text-indigo-200 hover:bg-indigo-500/25"
              title="ดึงฟิลด์จากโหนดก่อนหน้ามาสร้าง Input อัตโนมัติ"
            >
              <Wand2 className="h-3 w-3" />
              ดึงจากต้นน้ำ
            </button>
          )}
          {!disabled && (
            <button
              type="button"
              onClick={handleAddRow}
              className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/15 px-2 py-1 text-[10px] font-semibold text-amber-200 hover:bg-amber-500/25"
            >
              <Plus className="h-3 w-3" />
              เพิ่ม Input
            </button>
          )}
        </div>
      </div>

      {/* Empty state */}
      {inputs.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-700/80 bg-slate-950/60 p-3 text-[11px] text-slate-400">
          <p className="leading-relaxed">
            ยังไม่ได้กำหนด Input — โค้ดจะรับ <code className="text-amber-300">inputs = {'{}'}</code>{' '}
            (เขียนโค้ดสร้างค่าเองได้เลย หรือกด <strong className="text-slate-200">+ เพิ่ม Input</strong>{' '}
            เพื่อรับค่าจากโหนดก่อนหน้าอย่างชัดเจน)
          </p>
          {!disabled && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={handleInsertSampleBindings}
                className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800/80 px-2 py-1 text-[10px] font-medium text-slate-200 hover:bg-slate-700"
              >
                <FlaskConical className="h-3 w-3 text-amber-300" />
                ใส่ตัวอย่าง id=&quot;00127&quot;, name=&quot;Ada&quot;
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          {inputs.map((binding, idx) => {
            const detail = effectivePreview.rowDetails[idx];
            const trimmedName = binding.name.trim();
            const isDup = Boolean(trimmedName && duplicateSet.has(trimmedName));
            const isEditingOverride = Boolean(editingOverrides[idx]);
            const isOverridden = Boolean(detail?.isOverridden);
            const accessor = trimmedName ? formatCodeInputAccessor(trimmedName, language) : '';

            return (
              <div
                key={idx}
                className="space-y-1.5 rounded-xl border border-slate-800 bg-slate-950/90 p-2.5"
              >
                {/* Row 1: Variable name + Insert pill + Delete */}
                <div className="flex items-center gap-1.5">
                  <div className="flex min-w-0 flex-1 items-center rounded-lg border border-slate-700 bg-slate-900 focus-within:border-amber-500/60">
                    <span className="shrink-0 select-none pl-2 font-mono text-[10px] text-amber-400/80">
                      inputs.
                    </span>
                    <input
                      type="text"
                      value={binding.name}
                      disabled={disabled}
                      placeholder="ชื่อตัวแปร เช่น id, name, rows"
                      onChange={(e) => updateRow(idx, { name: e.target.value })}
                      className="min-w-0 flex-1 bg-transparent py-1 pr-2 font-mono text-[11px] text-slate-100 outline-none placeholder:text-slate-600"
                    />
                  </div>

                  {accessor && onInsertAccessor && !disabled && (
                    <button
                      type="button"
                      onClick={() => onInsertAccessor(accessor)}
                      title={`แทรก ${accessor} ลงในโค้ด`}
                      className="shrink-0 rounded-md border border-slate-700 bg-slate-800 px-1.5 py-1 font-mono text-[10px] text-amber-300 hover:border-amber-500/50 hover:bg-slate-700"
                    >
                      แทรก
                    </button>
                  )}

                  {!disabled && (
                    <button
                      type="button"
                      onClick={() => removeRow(idx)}
                      title="ลบ Input นี้"
                      className="shrink-0 rounded-md p-1 text-slate-500 hover:bg-rose-500/15 hover:text-rose-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                {isDup && (
                  <div className="flex items-center gap-1 text-[10px] text-amber-400">
                    <AlertTriangle className="h-3 w-3 shrink-0" />
                    ชื่อตัวแปรซ้ำ (`{trimmedName}`) — ค่าแถวล่างสุดจะถูกใช้
                  </div>
                )}

                {/* Row 2: Expression value from upstream */}
                <div>
                  {upstreamAnalysis ? (
                    <ExpressionInput
                      value={binding.value}
                      onChange={(val) => updateRow(idx, { value: val })}
                      analysis={upstreamAnalysis}
                      onRunUpstreamNode={onRunUpstreamNode}
                      onHoverNode={onHoverNode}
                      disabled={disabled}
                      showPreview={false}
                      placeholder="{{loop.item.id}} หรือค่าคงที่"
                      inputClassName={compact ? 'text-[11px]' : 'text-xs'}
                    />
                  ) : (
                    <input
                      type="text"
                      value={binding.value}
                      disabled={disabled}
                      onChange={(e) => updateRow(idx, { value: e.target.value })}
                      placeholder="{{loop.item.id}} หรือค่าคงที่"
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-indigo-500"
                    />
                  )}
                </div>

                {/* Row 3: Live preview + Test override toggle */}
                {detail && (
                  <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-lg bg-slate-900/80 px-2 py-1 text-[10px]">
                    <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
                      <span
                        className={`shrink-0 rounded px-1 py-0.2 font-mono text-[9.5px] ${
                          isOverridden
                            ? 'bg-fuchsia-500/20 text-fuchsia-300'
                            : 'bg-slate-800 text-slate-400'
                        }`}
                      >
                        {isOverridden ? `ลอง: ${detail.valueType}` : detail.valueType}
                      </span>
                      <span className="truncate font-mono text-slate-300" title={formatCodePreviewSampleValue(detail.resolvedValue)}>
                        {formatCompactValueBadge(detail.resolvedValue)}
                      </span>
                      {detail.truncatedFrom !== undefined && (
                        <span className="shrink-0 text-amber-300">
                          (ใช้ {arrayLimit}/{detail.truncatedFrom} แถว)
                        </span>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      {isOverridden && (
                        <button
                          type="button"
                          onClick={() => clearOverrideForRow(idx)}
                          className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                          title="กลับไปใช้ค่าจาก Expression จริง"
                        >
                          <RotateCcw className="h-2.5 w-2.5" />
                          รีเซ็ต
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => toggleOverrideEditor(idx, detail.resolvedValue)}
                        className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium transition ${
                          isEditingOverride
                            ? 'bg-fuchsia-500/25 text-fuchsia-200'
                            : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                        }`}
                        title="ใส่ค่าตัวอย่างชั่วคราวเพื่อลองทดสอบ (ไม่แก้ Expression จริง)"
                      >
                        <Pencil className="h-2.5 w-2.5" />
                        {isEditingOverride ? 'ซ่อน' : 'แก้ลอง'}
                      </button>
                    </div>
                  </div>
                )}

                {/* Optional inline override editor (preview-only, never saved to workflow) */}
                {isEditingOverride && (
                  <div className="space-y-1 rounded-lg border border-fuchsia-500/35 bg-fuchsia-950/15 p-2">
                    <div className="flex items-center justify-between text-[10px] text-fuchsia-200">
                      <span>ค่าตัวอย่างชั่วคราวสำหรับ Preview (ไม่ทับ Expression จริง)</span>
                    </div>
                    <textarea
                      rows={2}
                      value={sampleOverrides[idx] ?? ''}
                      onChange={(e) => setOverrideForRow(idx, e.target.value)}
                      placeholder='เช่น 00127, Ada, 34.5, {"a":1} หรือ [{"id":"00127"}]'
                      className="w-full rounded-md border border-fuchsia-500/30 bg-slate-950 px-2 py-1 font-mono text-[11px] text-slate-100 outline-none focus:border-fuchsia-400"
                    />
                    {detail?.overrideError && (
                      <div className="text-[10px] text-rose-300">
                        JSON ไม่ถูกต้อง: {detail.overrideError}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function getArrayTableData(val: unknown): { columns: string[]; rows: Record<string, unknown>[] } | null {
  if (!Array.isArray(val) || val.length === 0) return null;
  const rows: Record<string, unknown>[] = [];
  const colSet = new Set<string>();
  for (const item of val.slice(0, 50)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const obj = item as Record<string, unknown>;
    rows.push(obj);
    for (const k of Object.keys(obj)) colSet.add(k);
  }
  const columns = Array.from(colSet);
  return columns.length > 0 ? { columns, rows } : null;
}

interface CodeOutputSectionProps {
  runner: ReturnType<typeof useCodePreviewRunner>;
  compact?: boolean;
}

export function CodeOutputSection({ runner, compact = false }: CodeOutputSectionProps) {
  const { running, previewResult, previewError, previewErrorDetails, handleRunPreview } = runner;
  const [viewMode, setViewMode] = useState<'json' | 'table'>('json');
  const [showMeta, setShowMeta] = useState(true);
  const [showStack, setShowStack] = useState(false);

  const tableData = useMemo(
    () => (previewResult ? getArrayTableData(previewResult.result) : null),
    [previewResult]
  );

  const effectiveView = viewMode === 'table' && tableData ? 'table' : 'json';

  const resultSummaryLabel = useMemo(() => {
    if (!previewResult) return '';
    const val = previewResult.result;
    if (Array.isArray(val)) return `array · ${val.length} แถว`;
    if (val !== null && typeof val === 'object') {
      return `object · ${Object.keys(val as Record<string, unknown>).length} ฟิลด์`;
    }
    return getCodeValueTypeLabel(val);
  }, [previewResult]);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {/* Header + Run Preview button */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-200">
            <Terminal className="h-3.5 w-3.5 text-emerald-400" />
            3. Output ตัวอย่าง
          </div>
          <div className="text-[10px] text-slate-500">
            รันเฉพาะโค้ดนี้ใน sandbox · ไม่รันโหนดอื่นและไม่ยิง API
          </div>
        </div>

        <button
          type="button"
          disabled={running}
          onClick={() => void handleRunPreview()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-emerald-500 disabled:opacity-50"
        >
          {running ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Play className="h-3.5 w-3.5" />
          )}
          Preview โหนดนี้เท่านั้น
        </button>
      </div>

      {/* Body */}
      {previewError ? (
        <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">
          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto rounded-xl border border-rose-500/40 bg-rose-950/30 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-rose-300">
                <XCircle className="h-4 w-4 shrink-0" />
                <span>{previewErrorDetails?.name || 'Execution Error'}</span>
              </div>
              {previewErrorDetails?.line !== undefined && (
                <span className="rounded-md border border-rose-500/40 bg-rose-500/20 px-2 py-0.5 font-mono text-[10px] font-semibold text-rose-200">
                  บรรทัดที่ {previewErrorDetails.line}
                  {previewErrorDetails.column !== undefined
                    ? ` · คอลัมน์ ${previewErrorDetails.column}`
                    : ''}
                </span>
              )}
            </div>

            <div className="whitespace-pre-wrap font-mono text-[11.5px] leading-relaxed text-rose-100">
              {previewErrorDetails?.message || previewError}
            </div>

            {previewErrorDetails?.snippet && (
              <pre className="overflow-auto rounded-lg border border-rose-500/30 bg-slate-950/90 p-2 font-mono text-[11px] text-rose-200">
                {previewErrorDetails.snippet}
              </pre>
            )}

            {previewErrorDetails?.stack && (
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => setShowStack((v) => !v)}
                  className="text-[10px] font-medium text-rose-300/80 underline decoration-rose-400/40 hover:text-rose-200"
                >
                  {showStack ? 'ซ่อน Stack Trace' : 'ดู Stack Trace'}
                </button>
                {showStack && (
                  <pre className="mt-1.5 max-h-40 overflow-auto rounded-lg border border-rose-500/25 bg-slate-950/80 p-2 font-mono text-[10px] text-rose-200/85">
                    {previewErrorDetails.stack}
                  </pre>
                )}
              </div>
            )}
          </div>

          {previewErrorDetails && (
            <div className="shrink-0 overflow-hidden rounded-xl border border-slate-800 bg-slate-950/80">
              <div className="flex items-center justify-between px-3 py-1.5 text-[10px] text-slate-400">
                <span className="font-semibold text-slate-300">
                  Logs ก่อนเกิด Error ({previewErrorDetails.logs.length})
                </span>
                <span className="font-mono">
                  {previewErrorDetails.durationMs}ms ·{' '}
                  {previewErrorDetails.language === 'python' ? 'Python 3' : 'JS'}
                </span>
              </div>
              {previewErrorDetails.logs.length > 0 && (
                <div className="max-h-24 overflow-auto border-t border-slate-800/80 bg-slate-900/90 p-2 font-mono text-[10.5px] text-amber-300">
                  {previewErrorDetails.logs.map((line, i) => (
                    <div key={i}>{line}</div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      ) : previewResult ? (
        <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">
          {/* Section A: Pure Returned Value */}
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-emerald-500/30 bg-slate-950">
            <div className="flex items-center justify-between gap-2 border-b border-slate-800/90 bg-slate-900/70 px-3 py-1.5 text-[10px]">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-emerald-300">ค่าที่โค้ดคืน (Returned Output)</span>
                <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                  {resultSummaryLabel}
                </span>
              </div>

              {tableData && (
                <div className="flex rounded-md border border-slate-700 bg-slate-950 p-0.5">
                  <button
                    type="button"
                    onClick={() => setViewMode('json')}
                    className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] ${
                      effectiveView === 'json'
                        ? 'bg-slate-800 font-semibold text-slate-50'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Braces className="h-3 w-3" /> JSON
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('table')}
                    className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] ${
                      effectiveView === 'table'
                        ? 'bg-slate-800 font-semibold text-slate-50'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Table2 className="h-3 w-3" /> ตาราง
                  </button>
                </div>
              )}
            </div>

            {effectiveView === 'table' && tableData ? (
              <div className={`${compact ? 'max-h-56' : 'min-h-0 flex-1'} overflow-auto`}>
                <table className="w-full border-collapse text-left font-mono text-[11px]">
                  <thead className="sticky top-0 bg-slate-900 text-[10px] text-slate-400">
                    <tr>
                      <th className="border-b border-slate-800 px-2 py-1.5">#</th>
                      {tableData.columns.map((col) => (
                        <th key={col} className="border-b border-slate-800 px-2 py-1.5 font-semibold text-slate-300">
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {tableData.rows.map((row, rIdx) => (
                      <tr key={rIdx} className="border-b border-slate-800/60 hover:bg-slate-900/50">
                        <td className="px-2 py-1 text-slate-500">{rIdx + 1}</td>
                        {tableData.columns.map((col) => {
                          const cell = row[col];
                          const isStr = typeof cell === 'string';
                          const text =
                            cell === undefined
                              ? '—'
                              : isStr
                                ? JSON.stringify(cell)
                                : JSON.stringify(cell);
                          return (
                            <td
                              key={col}
                              className={`max-w-[200px] truncate px-2 py-1 ${
                                isStr ? 'text-emerald-300' : 'text-sky-300'
                              }`}
                              title={text}
                            >
                              {text}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <pre
                className={`${
                  compact ? 'max-h-56' : 'min-h-0 flex-1'
                } overflow-auto p-3 font-mono text-[11px] leading-relaxed text-emerald-300`}
              >
                {previewResult.result === undefined
                  ? 'undefined'
                  : JSON.stringify(previewResult.result, null, 2)}
              </pre>
            )}
          </div>

          {/* Section B: Strictly separated Logs & Metadata */}
          <div className="shrink-0 overflow-hidden rounded-xl border border-slate-800 bg-slate-950/80">
            <button
              type="button"
              onClick={() => setShowMeta((v) => !v)}
              className="flex w-full items-center justify-between px-3 py-1.5 text-[10px] text-slate-400 hover:bg-slate-900/70"
            >
              <span className="flex items-center gap-2 font-semibold text-slate-300">
                <span>Logs & Metadata (แยกจาก Output)</span>
                <span className="font-mono font-normal text-slate-400">
                  {previewResult.durationMs}ms · {previewResult.language === 'python' ? 'Python 3' : 'JS'}
                  {previewResult.logs.length > 0 ? ` · ${previewResult.logs.length} log(s)` : ''}
                </span>
              </span>
              <span className="text-slate-500">{showMeta ? 'ซ่อน' : 'แสดง'}</span>
            </button>

            {showMeta && (
              <div className="space-y-1.5 border-t border-slate-800/80 px-3 py-2 text-[10px]">
                <div className="flex flex-wrap items-center gap-1 text-slate-400">
                  <span>Inputs ที่ส่งเข้า:</span>
                  {previewResult.inputKeys.length > 0 ? (
                    previewResult.inputKeys.map((k) => (
                      <code key={k} className="rounded bg-slate-800 px-1.5 py-0.5 text-amber-300">
                        inputs.{k}
                      </code>
                    ))
                  ) : (
                    <code className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">
                      {'{}'} (ว่าง)
                    </code>
                  )}
                  {previewResult.usedLegacyPerItem && (
                    <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-amber-300">
                      Legacy Per-Item
                    </span>
                  )}
                </div>
                {previewResult.logs.length > 0 ? (
                  <div className="max-h-24 overflow-auto rounded-lg border border-slate-800 bg-slate-900/90 p-2 font-mono text-[10.5px] text-amber-300">
                    {previewResult.logs.map((line, i) => (
                      <div key={i}>{line}</div>
                    ))}
                  </div>
                ) : (
                  <div className="text-slate-500">ไม่มี console.log / print</div>
                )}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div
          className={`flex ${
            compact ? 'py-5' : 'flex-1'
          } flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-slate-800 px-4 text-center text-xs text-slate-500`}
        >
          <span>
            กด <strong className="text-emerald-400">Preview โหนดนี้เท่านั้น</strong> เพื่อดูค่าที่โค้ดคืน
          </span>
          <span className="text-[10px] text-slate-600">
            ระบบจะไม่รันโค้ดอัตโนมัติ และไม่รันโหนดปลายทาง
          </span>
        </div>
      )}
    </div>
  );
}

interface CodeNodeNoteBannerProps {
  note?: string;
}

export function CodeNodeNoteBanner({ note }: CodeNodeNoteBannerProps) {
  const trimmed = (note ?? '').trim();
  if (!trimmed) return null;
  return (
    <div className="flex items-start gap-2 rounded-xl border border-sky-500/30 bg-sky-950/25 px-3 py-2 text-[11px] text-sky-100">
      <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-400" />
      <div className="min-w-0">
        <span className="mr-1.5 font-semibold text-sky-300">Note:</span>
        <span className="whitespace-pre-wrap text-slate-200">{trimmed}</span>
      </div>
    </div>
  );
}

interface LegacyModeNoticeProps {
  config: CodeNodeConfig;
  disabled?: boolean;
  onConvertToInputsMode: () => void;
}

export function LegacyPerItemNotice({
  config,
  disabled = false,
  onConvertToInputsMode,
}: LegacyModeNoticeProps) {
  if (!isLegacyPerItemCodeConfig(config)) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-950/25 px-3 py-2 text-[11px] text-amber-200">
      <div className="flex items-center gap-1.5">
        <Sparkles className="h-3.5 w-3.5 shrink-0 text-amber-400" />
        <span>
          โหนดเดิมใช้โหมด <strong>Legacy Per-Item</strong> (วนลูป <code>item</code> อัตโนมัติ) — ยังรันได้เหมือนเดิม
        </span>
      </div>
      {!disabled && (
        <button
          type="button"
          onClick={onConvertToInputsMode}
          className="rounded-md border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-200 hover:bg-amber-500/25"
        >
          สลับไปใช้โหมด Inputs ใหม่
        </button>
      )}
    </div>
  );
}

interface CodeNodeInspectorSectionProps {
  config: CodeNodeConfig;
  onChangeConfig: (next: Record<string, unknown>) => void;
  note?: string;
  upstreamAnalysis: UpstreamAnalysisResult;
  onRunUpstreamNode: (targetNodeId: string) => void;
  onHoverNode?: (nodeId: string | null) => void;
  onOpenCodeEditor: () => void;
  readOnly: boolean;
}

export function CodeNodeInspectorSection({
  config,
  onChangeConfig,
  note,
  upstreamAnalysis,
  onRunUpstreamNode,
  onHoverNode,
  onOpenCodeEditor,
  readOnly,
}: CodeNodeInspectorSectionProps) {
  const editorRef = useRef<SyntaxEditorHandle | null>(null);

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

  const upstreamItems = useMemo(() => {
    const parentId = upstreamAnalysis.immediateParent?.id;
    const parentOut = parentId
      ? (upstreamAnalysis.previewContext[parentId] as
          | { items?: unknown[]; rows?: unknown[]; item?: unknown }
          | undefined)
      : undefined;
    if (parentOut) {
      if (Array.isArray(parentOut.items)) return parentOut.items;
      if (Array.isArray(parentOut.rows)) return parentOut.rows;
      if (parentOut.item !== undefined) return [parentOut.item];
    }
    const flowIn = upstreamAnalysis.previewContext.input;
    if (Array.isArray(flowIn)) return flowIn;
    if (flowIn !== undefined) return [flowIn];
    return [] as unknown[];
  }, [upstreamAnalysis]);

  const runner = useCodePreviewRunner({
    config: normalizedConfig,
    upstreamItems,
    upstreamNodes: upstreamAnalysis.previewContext,
    upstreamAnalysis,
  });

  const declaredInputs = normalizedConfig.inputs;
  const isLegacyPerItem = isLegacyPerItemCodeConfig(normalizedConfig);

  const completions = useMemo<Completion[]>(() => {
    const base: Completion[] = [
      { label: 'inputs', type: 'variable', detail: 'Object of bound Input variables' },
    ];
    for (const detail of runner.effectivePreview.rowDetails) {
      if (!detail.name) continue;
      base.push({
        label: formatCodeInputAccessor(detail.name, normalizedConfig.language),
        type: 'property',
        detail: detail.valueType,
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

  const handleLanguageChange = (nextLang: CodeLanguage) => {
    if (readOnly || nextLang === normalizedConfig.language) return;
    const nextCode = isDefaultCodeTemplate(normalizedConfig.code)
      ? nextLang === 'javascript'
        ? DEFAULT_JS_CODE
        : DEFAULT_PY_CODE
      : normalizedConfig.code;
    onChangeConfig({ ...normalizedConfig, language: nextLang, code: nextCode });
    runner.clearPreviewOutput();
  };

  const handleInputsChange = (nextInputs: CodeInputBinding[]) => {
    onChangeConfig({
      ...normalizedConfig,
      inputs: nextInputs,
      ...(nextInputs.length > 0 && normalizedConfig.mode === 'per_item' ? { mode: 'all_items' } : {}),
    });
  };

  return (
    <div className="space-y-3.5">
      {/* Top toolbar: Language + Expand 3-column Workbench */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex rounded-lg border border-slate-700 bg-slate-950 p-0.5 text-[11px]">
          <button
            type="button"
            disabled={readOnly}
            onClick={() => handleLanguageChange('javascript')}
            className={`rounded-md px-2.5 py-1 font-semibold transition ${
              normalizedConfig.language === 'javascript'
                ? 'bg-amber-500 text-slate-950'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            JavaScript
          </button>
          <button
            type="button"
            disabled={readOnly}
            onClick={() => handleLanguageChange('python')}
            className={`rounded-md px-2.5 py-1 font-semibold transition ${
              normalizedConfig.language === 'python'
                ? 'bg-sky-500 text-slate-950'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Python 3
          </button>
        </div>

        <button
          type="button"
          onClick={onOpenCodeEditor}
          className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-[11px] font-bold text-slate-950 shadow-sm transition hover:bg-amber-400"
        >
          <Maximize2 className="h-3.5 w-3.5" />
          ขยายเต็มจอ (3 คอลัมน์)
        </button>
      </div>

      <CodeNodeNoteBanner note={note} />
      <LegacyPerItemNotice
        config={normalizedConfig}
        disabled={readOnly}
        onConvertToInputsMode={() =>
          onChangeConfig({ ...normalizedConfig, mode: 'all_items' })
        }
      />

      {/* 1. Inputs Mapping */}
      <CodeInputsSection
        inputs={declaredInputs}
        language={normalizedConfig.language}
        onChangeInputs={handleInputsChange}
        upstreamAnalysis={upstreamAnalysis}
        onRunUpstreamNode={onRunUpstreamNode}
        onHoverNode={onHoverNode}
        disabled={readOnly}
        compact
        runner={runner}
        onInsertAccessor={(accessor) => editorRef.current?.insertAtCursor(accessor)}
      />

      {/* 2. Code Editor */}
      <div className="space-y-1.5 border-t border-slate-800/80 pt-3">
        <div className="flex items-center justify-between text-[11px]">
          <span className="inline-flex items-center gap-1.5 font-semibold text-slate-200">
            <Code2 className="h-3.5 w-3.5 text-amber-400" />
            2. โค้ด
          </span>
          <span className="text-[10px] text-slate-500">Ctrl+Enter เพื่อ Preview</span>
        </div>

        {declaredInputs.filter((i) => i.name.trim()).length > 0 && (
          <div className="flex flex-wrap items-center gap-1 text-[10px]">
            <span className="text-slate-500">คลิกแทรก:</span>
            {declaredInputs
              .filter((i) => i.name.trim())
              .map((inp, idx) => {
                const accessor = formatCodeInputAccessor(inp.name, normalizedConfig.language);
                return (
                  <button
                    key={`${inp.name}-${idx}`}
                    type="button"
                    disabled={readOnly}
                    onClick={() => editorRef.current?.insertAtCursor(accessor)}
                    className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-amber-300 ring-1 ring-amber-500/30 hover:bg-amber-500/25 disabled:opacity-60"
                  >
                    {accessor}
                  </button>
                );
              })}
          </div>
        )}

        <SyntaxEditor
          ref={editorRef}
          value={normalizedConfig.code}
          onChange={(next) => onChangeConfig({ ...normalizedConfig, code: next })}
          language={normalizedConfig.language}
          readOnly={readOnly}
          height="210px"
          completions={completions}
          hoverDocs={normalizedConfig.language === 'javascript' ? buildSdkHoverDocs() : undefined}
          onRunShortcut={() => void runner.handleRunPreview()}
          placeholder={
            normalizedConfig.language === 'javascript'
              ? 'return { id: String(inputs.id ?? ""), name: String(inputs.name ?? "") };'
              : 'return {"id": str(inputs.get("id", ""))}'
          }
        />
      </div>

      {/* 3. Output Preview */}
      <div className="border-t border-slate-800/80 pt-3">
        <CodeOutputSection runner={runner} compact />
      </div>
    </div>
  );
}
