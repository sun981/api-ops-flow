import { useMemo, useRef } from 'react';
import { AlertTriangle, Sparkles } from 'lucide-react';
import {
  describeExpressionReferences,
  formatSamplePreview,
  resolveExpressionValue,
  resolveTemplateString,
  type UpstreamAnalysisResult,
} from '@api-ops/shared';
import { VariablePickerPopover } from './VariablePickerPopover';

interface ExpressionInputProps {
  value: string;
  onChange: (value: string) => void;
  analysis: UpstreamAnalysisResult;
  onRunUpstreamNode?: (nodeId: string) => void;
  insertMode?: 'cursor' | 'replace';
  placeholder?: string;
  disabled?: boolean;
  buttonLabel?: string;
  className?: string;
  inputClassName?: string;
  showPreview?: boolean;
}

const SINGLE_EXPR_RE = /^\{\{\s*[^}]+\s*\}\}$/;

export function ExpressionInput({
  value,
  onChange,
  analysis,
  onRunUpstreamNode,
  insertMode = 'cursor',
  placeholder,
  disabled = false,
  buttonLabel = '{x}',
  className = '',
  inputClassName = '',
  showPreview = true,
}: ExpressionInputProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  const refs = useMemo(
    () => (showPreview && value.includes('{{') ? describeExpressionReferences(value, analysis) : []),
    [analysis, showPreview, value]
  );

  const resolvedPreview = useMemo(() => {
    if (!showPreview || refs.length === 0) return null;
    const trimmed = value.trim();
    if (SINGLE_EXPR_RE.test(trimmed)) {
      const val = resolveExpressionValue(trimmed, analysis.previewContext);
      return {
        hasValue: val !== undefined,
        text: val === undefined ? '(ยังไม่มีค่า — กด Run โหนดต้นน้ำเพื่อดูตัวอย่าง)' : formatSamplePreview(val, 80),
      };
    }
    const allResolved = refs.every((r) => r.isResolved);
    const rendered = resolveTemplateString(value, analysis.previewContext);
    return {
      hasValue: allResolved,
      text: rendered,
    };
  }, [analysis.previewContext, refs, showPreview, value]);

  const handleInsert = (expr: string) => {
    if (disabled) return;
    if (insertMode === 'replace') {
      onChange(expr);
      return;
    }
    const el = inputRef.current;
    if (!el) {
      onChange(`${value}${expr}`);
      return;
    }
    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? value.length;
    const next = `${value.slice(0, start)}${expr}${value.slice(end)}`;
    onChange(next);
    requestAnimationFrame(() => {
      el.focus();
      const caret = start + expr.length;
      el.setSelectionRange(caret, caret);
    });
  };

  return (
    <div className={`space-y-1 ${className}`}>
      <div className="flex items-center gap-1">
        <input
          ref={inputRef}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className={
            inputClassName ||
            'w-full flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-indigo-500 disabled:opacity-60'
          }
        />
        <VariablePickerPopover
          groups={analysis.groups}
          chainPath={analysis.chainPath}
          onInsert={handleInsert}
          onRunUpstreamNode={onRunUpstreamNode}
          buttonLabel={buttonLabel}
          disabled={disabled}
        />
      </div>

      {/* Live Source Attribution + Resolved Value Strip */}
      {showPreview && refs.length > 0 && (
        <div className="space-y-1 rounded-lg border border-slate-800/90 bg-slate-950/90 px-2 py-1.5 text-[10px]">
          <div className="flex flex-wrap items-center gap-1">
            {refs.map((r, i) => (
              <span
                key={`${r.raw}_${i}`}
                title={`{{${r.raw}}}`}
                className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.2 font-medium ${
                  r.isUnknownNode
                    ? 'border-rose-500/40 bg-rose-500/15 text-rose-300'
                    : r.isResolved
                      ? 'border-indigo-500/35 bg-indigo-500/15 text-indigo-200'
                      : 'border-amber-500/35 bg-amber-500/10 text-amber-200'
                }`}
              >
                {r.isUnknownNode && <AlertTriangle className="h-2.5 w-2.5 shrink-0" />}
                <span className="max-w-[130px] truncate">{r.sourceLabel}</span>
                <span className="text-slate-500">›</span>
                <span className="max-w-[110px] truncate font-mono text-[9.5px] opacity-90">
                  {r.fieldPath}
                </span>
              </span>
            ))}
          </div>

          {resolvedPreview && (
            <div className="flex items-center gap-1.5 font-mono text-[10px]">
              <Sparkles
                className={`h-2.5 w-2.5 shrink-0 ${
                  resolvedPreview.hasValue ? 'text-emerald-400' : 'text-amber-400'
                }`}
              />
              <span
                className={`truncate ${
                  resolvedPreview.hasValue ? 'text-emerald-300' : 'text-amber-300/80'
                }`}
                title={resolvedPreview.text}
              >
                {resolvedPreview.text}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
