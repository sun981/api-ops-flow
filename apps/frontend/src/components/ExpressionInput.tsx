import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Code2, Sparkles, X } from 'lucide-react';
import {
  describeExpressionReferences,
  formatSamplePreview,
  resolveExpressionValue,
  resolveTemplateString,
  splitTemplateSegments,
  type ExpressionRefInfo,
  type NodeType,
  type UpstreamAnalysisResult,
} from '@api-ops/shared';
import { DRAG_EXPR_MIME, VariablePickerPopover } from './VariablePickerPopover';

interface ExpressionInputProps {
  value: string;
  onChange: (value: string) => void;
  analysis: UpstreamAnalysisResult;
  onRunUpstreamNode?: (nodeId: string) => void;
  onHoverNode?: (nodeId: string | null) => void;
  insertMode?: 'cursor' | 'replace';
  placeholder?: string;
  disabled?: boolean;
  buttonLabel?: string;
  className?: string;
  inputClassName?: string;
  showPreview?: boolean;
  /** Render an auto-growing wrapped input & full wrapped preview — ideal for long URLs/endpoints with {{}} pills. */
  multiline?: boolean;
  /** Strip newlines on paste/Enter when `multiline` is used for single-line values like URLs. */
  stripNewlines?: boolean;
  /** Optional prefix prepended to the resolved preview strip (e.g. Connection Base URL for relative paths). */
  previewPrefix?: string;
}

const SINGLE_EXPR_RE = /^\{\{\s*[^}]+\s*\}\}$/;

function getPillTheme(refInfo: ExpressionRefInfo | undefined): string {
  if (!refInfo) return 'border-indigo-500/40 bg-indigo-500/20 text-indigo-200';
  if (refInfo.isUnknownNode) return 'border-rose-500/50 bg-rose-500/20 text-rose-200';

  const t: NodeType | 'input_scope' | 'unknown' = refInfo.sourceType;
  switch (t) {
    case 'input_scope':
      return 'border-cyan-500/45 bg-cyan-500/20 text-cyan-200';
    case 'loop':
      return 'border-amber-500/45 bg-amber-500/20 text-amber-200';
    case 'excel_input':
      return 'border-emerald-500/45 bg-emerald-500/20 text-emerald-200';
    case 'manual_form':
      return 'border-teal-500/45 bg-teal-500/20 text-teal-200';
    case 'field_mapper':
      return 'border-violet-500/45 bg-violet-500/20 text-violet-200';
    case 'sql_query':
      return 'border-cyan-500/45 bg-cyan-500/20 text-cyan-200';
    case 'http_request':
      return 'border-sky-500/45 bg-sky-500/20 text-sky-200';
    case 'code':
      return 'border-yellow-500/45 bg-yellow-500/20 text-yellow-200';
    case 'custom_node':
      return 'border-fuchsia-500/45 bg-fuchsia-500/20 text-fuchsia-200';
    case 'if_condition':
      return 'border-orange-500/45 bg-orange-500/20 text-orange-200';
    case 'merge':
      return 'border-cyan-500/45 bg-cyan-500/20 text-cyan-200';
    default:
      return 'border-indigo-500/45 bg-indigo-500/20 text-indigo-200';
  }
}

function getShortFieldLeaf(fieldPath: string): string {
  if (fieldPath.startsWith('(')) return fieldPath;
  const parts = fieldPath.split('.');
  if (parts.length <= 2) return fieldPath;
  return parts.slice(-2).join('.');
}

export function ExpressionInput({
  value,
  onChange,
  analysis,
  onRunUpstreamNode,
  onHoverNode,
  insertMode = 'cursor',
  placeholder,
  disabled = false,
  buttonLabel = '{x}',
  className = '',
  inputClassName = '',
  showPreview = true,
  multiline = false,
  stripNewlines = false,
  previewPrefix,
}: ExpressionInputProps) {
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);

  const [rawMode, setRawMode] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerInitialGroup, setPickerInitialGroup] = useState<string | null>(null);
  // Track replacing a specific pill segment (start..end) when user clicks an existing pill!
  const [replaceRange, setReplaceRange] = useState<{ start: number; end: number } | null>(null);

  const segments = useMemo(() => splitTemplateSegments(value), [value]);
  const hasExpressions = useMemo(() => segments.some((s) => s.type === 'expr'), [segments]);

  // Auto-size textarea height whenever multiline raw editor is visible or value changes
  useEffect(() => {
    if (!multiline) return;
    const el = inputRef.current;
    if (el && el.tagName === 'TEXTAREA') {
      el.style.height = 'auto';
      el.style.height = `${Math.min(180, Math.max(44, el.scrollHeight))}px`;
    }
  }, [multiline, rawMode, value, hasExpressions]);

  const refs = useMemo(
    () => (hasExpressions ? describeExpressionReferences(value, analysis) : []),
    [analysis, hasExpressions, value]
  );

  // Map segment index -> ExpressionRefInfo in order
  const refByExprIdx = useMemo(() => {
    const map = new Map<number, ExpressionRefInfo>();
    let exprOrder = 0;
    segments.forEach((seg, idx) => {
      if (seg.type === 'expr') {
        if (refs[exprOrder]) map.set(idx, refs[exprOrder]);
        exprOrder += 1;
      }
    });
    return map;
  }, [refs, segments]);

  const resolvedPreview = useMemo(() => {
    if (!showPreview) return null;
    if (refs.length === 0) {
      if (!previewPrefix || !value.trim()) return null;
      const trimmedVal = value.trim();
      if (/^https?:\/\//i.test(trimmedVal)) return null;
      const normalizedPath = trimmedVal.startsWith('/') ? trimmedVal : `/${trimmedVal}`;
      return {
        hasValue: true,
        text: `${previewPrefix.replace(/\/+$/, '')}${normalizedPath}`,
      };
    }
    const trimmed = value.trim();
    if (SINGLE_EXPR_RE.test(trimmed) && !previewPrefix) {
      const val = resolveExpressionValue(trimmed, analysis.previewContext);
      return {
        hasValue: val !== undefined,
        text:
          val === undefined
            ? 'ยังไม่มีค่า — กด ▶ Run โหนดต้นน้ำเพื่อดูค่าจริง'
            : formatSamplePreview(val, 84),
      };
    }
    const allResolved = refs.every((r) => r.isResolved);
    const rendered = resolveTemplateString(value, analysis.previewContext);
    const trimmedRendered = rendered.trim();
    const withPrefix =
      previewPrefix && trimmedRendered && !/^https?:\/\//i.test(trimmedRendered)
        ? `${previewPrefix.replace(/\/+$/, '')}${trimmedRendered.startsWith('/') ? trimmedRendered : `/${trimmedRendered}`}`
        : rendered;
    return {
      hasValue: allResolved,
      text: withPrefix,
    };
  }, [analysis.previewContext, previewPrefix, refs, showPreview, value]);

  const handleInsert = (expr: string) => {
    if (disabled) return;

    // 1. Replacing a clicked Pill directly
    if (replaceRange) {
      const next = `${value.slice(0, replaceRange.start)}${expr}${value.slice(replaceRange.end)}`;
      onChange(next);
      setReplaceRange(null);
      return;
    }

    // 2. Replace whole value mode (e.g. bodyExpression / If left / Loop source)
    if (insertMode === 'replace') {
      onChange(expr);
      setRawMode(false);
      return;
    }

    // 3. Cursor insertion (also strips an opening `{{` just typed before triggering the picker!)
    const el = inputRef.current;
    if (!el) {
      onChange(`${value}${expr}`);
      return;
    }
    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? value.length;
    const before = value.slice(0, start);
    const trimmedBefore = before.endsWith('{{') ? before.slice(0, -2) : before;
    const next = `${trimmedBefore}${expr}${value.slice(end)}`;
    onChange(next);
    requestAnimationFrame(() => {
      if (inputRef.current) {
        inputRef.current.focus();
        const caret = trimmedBefore.length + expr.length;
        inputRef.current.setSelectionRange(caret, caret);
      }
    });
  };

  const handleDeleteSegment = (start: number, end: number) => {
    if (disabled) return;
    const next = `${value.slice(0, start)}${value.slice(end)}`;
    onChange(next);
  };

  const handleRawInputChange = (rawNextVal: string, selectionStart: number | null) => {
    const nextVal = stripNewlines ? rawNextVal.replace(/[\r\n]+/g, '') : rawNextVal;
    onChange(nextVal);
    // Auto-open the 2-Pane Picker whenever the user types `{{`!
    const cursor = Math.min(selectionStart ?? nextVal.length, nextVal.length);
    if (cursor >= 2 && nextVal.slice(cursor - 2, cursor) === '{{') {
      setReplaceRange(null);
      setPickerInitialGroup(null);
      setPickerOpen(true);
    }
  };

  const handleDropExpr = (e: React.DragEvent) => {
    if (disabled) return;
    const dropped =
      e.dataTransfer.getData(DRAG_EXPR_MIME) || e.dataTransfer.getData('text/plain');
    if (!dropped || !dropped.includes('{{')) return;
    e.preventDefault();
    setDragOver(false);
    const sanitized = stripNewlines ? dropped.replace(/[\r\n]+/g, '') : dropped;
    if (insertMode === 'replace') {
      onChange(sanitized);
      setRawMode(false);
    } else {
      onChange(`${value}${sanitized}`);
    }
  };

  const showPillView = !rawMode && hasExpressions;

  return (
    <div
      className={`space-y-1 ${className}`}
      onDragOver={(e) => {
        if (disabled) return;
        if (
          e.dataTransfer.types.includes(DRAG_EXPR_MIME) ||
          e.dataTransfer.types.includes('text/plain')
        ) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          if (!dragOver) setDragOver(true);
        }
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDropExpr}
    >
      <div className="flex items-start gap-1">
        {/* Main Input or Visual Pill Box */}
        <div ref={boxRef} className="min-w-0 flex-1">
          {showPillView ? (
            <div
              onClick={() => {
                if (!disabled) {
                  setRawMode(true);
                  requestAnimationFrame(() => inputRef.current?.focus());
                }
              }}
              title="คลิกที่ช่องว่างเพื่อแก้ไขข้อความ, คลิกที่ Pill เพื่อเปลี่ยนฟิลด์, หรือลากตัวแปรมาวางที่นี่"
              className={`flex w-full flex-wrap items-center gap-1 rounded-lg border bg-slate-950 text-xs transition ${
                multiline ? 'min-h-[42px] px-2.5 py-1.5 leading-relaxed' : 'min-h-[30px] px-2 py-1'
              } ${
                dragOver
                  ? 'border-cyan-400 ring-2 ring-cyan-400/40'
                  : 'border-slate-700 hover:border-slate-500'
              } ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-text'}`}
            >
              {segments.map((seg, idx) => {
                if (seg.type === 'text') {
                  return (
                    <span
                      key={`t_${idx}`}
                      className="whitespace-pre-wrap break-all font-mono text-[11px] text-slate-200"
                    >
                      {seg.value}
                    </span>
                  );
                }

                const refInfo = refByExprIdx.get(idx);
                const pillTheme = getPillTheme(refInfo);
                const shortSource =
                  refInfo?.sourceType === 'input_scope'
                    ? 'Input'
                    : refInfo?.sourceType === 'loop'
                      ? refInfo.rootKey === 'parentLoop'
                        ? 'Outer Loop'
                        : 'Loop'
                      : refInfo?.sourceLabel ?? seg.raw;
                const shortField = refInfo ? getShortFieldLeaf(refInfo.fieldPath) : seg.raw;
                const liveTooltip = refInfo
                  ? `${seg.expression}\n${refInfo.sourceLabel} › ${refInfo.fieldPath}\n${
                      refInfo.isResolved
                        ? `Value: ${formatSamplePreview(refInfo.resolvedValue, 80)}`
                        : '(Run upstream node to see live value)'
                    }`
                  : seg.expression;

                return (
                  <span
                    key={`p_${idx}`}
                    title={liveTooltip}
                    onMouseEnter={() => {
                      if (refInfo?.sourceNodeId) onHoverNode?.(refInfo.sourceNodeId);
                    }}
                    onMouseLeave={() => onHoverNode?.(null)}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (disabled) return;
                      setReplaceRange({ start: seg.start, end: seg.end });
                      setPickerInitialGroup(
                        refInfo?.rootKey === 'input' || refInfo?.rootKey === '$input'
                          ? 'input'
                          : refInfo?.rootKey === 'loop'
                            ? 'loop'
                            : refInfo?.rootKey === 'parentLoop'
                              ? 'parentLoop'
                              : refInfo?.sourceNodeId ?? null
                      );
                      setPickerOpen(true);
                    }}
                    className={`inline-flex max-w-full cursor-pointer items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10.5px] font-medium leading-tight transition hover:brightness-125 ${pillTheme}`}
                  >
                    {refInfo?.isUnknownNode && (
                      <AlertTriangle className="h-2.5 w-2.5 shrink-0" />
                    )}
                    {refInfo?.sourceNodeNumber !== undefined && (
                      <span className="shrink-0 rounded bg-slate-950/60 px-1 py-0.2 font-mono text-[9.5px] font-bold">
                        #{refInfo.sourceNodeNumber}
                      </span>
                    )}
                    <span className="max-w-[96px] truncate">{shortSource}</span>
                    <span className="opacity-50">›</span>
                    <span
                      className={`${multiline ? 'max-w-[180px]' : 'max-w-[115px]'} truncate font-mono text-[10px] font-semibold`}
                    >
                      {shortField}
                    </span>
                    {!disabled && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onHoverNode?.(null);
                          handleDeleteSegment(seg.start, seg.end);
                        }}
                        title="Remove variable"
                        className="ml-0.5 rounded p-0.2 opacity-70 hover:bg-black/30 hover:opacity-100"
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                    )}
                  </span>
                );
              })}
            </div>
          ) : multiline ? (
            <textarea
              ref={(node) => {
                inputRef.current = node;
              }}
              rows={2}
              value={value}
              disabled={disabled}
              onChange={(e) => handleRawInputChange(e.target.value, e.target.selectionStart)}
              onBlur={() => {
                if (hasExpressions && !pickerOpen) setRawMode(false);
              }}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === ' ') {
                  e.preventDefault();
                  setReplaceRange(null);
                  setPickerInitialGroup(null);
                  setPickerOpen(true);
                } else if (e.key === 'Enter' && (stripNewlines || !e.shiftKey)) {
                  e.preventDefault();
                  if (hasExpressions) setRawMode(false);
                  else e.currentTarget.blur();
                }
              }}
              placeholder={placeholder}
              className={
                inputClassName ||
                `block w-full resize-y break-all rounded-lg border bg-slate-950 px-2.5 py-1.5 font-mono text-xs leading-relaxed text-slate-100 outline-none focus:border-indigo-500 disabled:opacity-60 ${
                  dragOver ? 'border-cyan-400 ring-2 ring-cyan-400/40' : 'border-slate-700'
                }`
              }
            />
          ) : (
            <input
              ref={(node) => {
                inputRef.current = node;
              }}
              value={value}
              disabled={disabled}
              onChange={(e) => handleRawInputChange(e.target.value, e.target.selectionStart)}
              onBlur={() => {
                if (hasExpressions && !pickerOpen) setRawMode(false);
              }}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === ' ') {
                  e.preventDefault();
                  setReplaceRange(null);
                  setPickerInitialGroup(null);
                  setPickerOpen(true);
                } else if (e.key === 'Enter' && hasExpressions) {
                  setRawMode(false);
                }
              }}
              placeholder={placeholder}
              className={
                inputClassName ||
                `w-full rounded-lg border bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-indigo-500 disabled:opacity-60 ${
                  dragOver ? 'border-cyan-400 ring-2 ring-cyan-400/40' : 'border-slate-700'
                }`
              }
            />
          )}
        </div>

        {/* Raw / Pill Toggle (when expressions exist) */}
        {hasExpressions && !disabled && (
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              const nextRaw = !rawMode;
              setRawMode(nextRaw);
              if (nextRaw) requestAnimationFrame(() => inputRef.current?.focus());
            }}
            title={rawMode ? 'Switch to Visual Pills' : 'Edit Raw {{expression}}'}
            className={`shrink-0 rounded-md border p-1.5 transition ${
              rawMode
                ? 'border-amber-500/50 bg-amber-500/20 text-amber-300'
                : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200'
            }`}
          >
            <Code2 className="h-3 w-3" />
          </button>
        )}

        {/* 2-Pane Smart Variable Picker */}
        <VariablePickerPopover
          groups={analysis.groups}
          chainPath={analysis.chainPath}
          onInsert={handleInsert}
          onRunUpstreamNode={onRunUpstreamNode}
          onHoverNode={onHoverNode}
          buttonLabel={buttonLabel}
          disabled={disabled}
          openExternal={pickerOpen}
          onOpenChangeExternal={(next) => {
            setPickerOpen(next);
            if (!next) {
              setReplaceRange(null);
              setPickerInitialGroup(null);
            }
          }}
          initialGroupId={pickerInitialGroup}
          anchorEl={boxRef.current}
        />
      </div>

      {/* Live Resolved Preview Strip */}
      {showPreview && resolvedPreview && (
        <div
          className={`flex gap-1.5 rounded-md border border-slate-800/80 bg-slate-950/80 px-2 py-1 font-mono text-[10px] ${
            multiline ? 'items-start' : 'items-center'
          }`}
        >
          <Sparkles
            className={`h-2.5 w-2.5 shrink-0 ${multiline ? 'mt-0.5' : ''} ${
              resolvedPreview.hasValue ? 'text-emerald-400' : 'text-amber-400'
            }`}
          />
          <span
            className={`${multiline ? 'break-all whitespace-pre-wrap leading-relaxed' : 'truncate'} ${
              resolvedPreview.hasValue ? 'text-emerald-300' : 'text-amber-300/80'
            }`}
            title={resolvedPreview.text}
          >
            {resolvedPreview.text}
          </span>
        </div>
      )}
    </div>
  );
}
