import { StickyNote, Trash2 } from 'lucide-react';
import type { NodeProps } from '@xyflow/react';
import type { StickyNoteColor, StickyNoteConfig } from '@api-ops/shared';
import type { CanvasNodeData } from './WorkflowNodeCard';

const NOTE_PALETTE: Record<
  StickyNoteColor,
  { bg: string; border: string; header: string; dot: string; text: string }
> = {
  amber: {
    bg: 'bg-amber-950/75',
    border: 'border-amber-400/50',
    header: 'bg-amber-500/15 border-amber-400/30 text-amber-200',
    dot: 'bg-amber-400',
    text: 'text-amber-50 placeholder:text-amber-200/40',
  },
  sky: {
    bg: 'bg-sky-950/75',
    border: 'border-sky-400/50',
    header: 'bg-sky-500/15 border-sky-400/30 text-sky-200',
    dot: 'bg-sky-400',
    text: 'text-sky-50 placeholder:text-sky-200/40',
  },
  emerald: {
    bg: 'bg-emerald-950/75',
    border: 'border-emerald-400/50',
    header: 'bg-emerald-500/15 border-emerald-400/30 text-emerald-200',
    dot: 'bg-emerald-400',
    text: 'text-emerald-50 placeholder:text-emerald-200/40',
  },
  rose: {
    bg: 'bg-rose-950/75',
    border: 'border-rose-400/50',
    header: 'bg-rose-500/15 border-rose-400/30 text-rose-200',
    dot: 'bg-rose-400',
    text: 'text-rose-50 placeholder:text-rose-200/40',
  },
  violet: {
    bg: 'bg-violet-950/75',
    border: 'border-violet-400/50',
    header: 'bg-violet-500/15 border-violet-400/30 text-violet-200',
    dot: 'bg-violet-400',
    text: 'text-violet-50 placeholder:text-violet-200/40',
  },
};

const COLORS: StickyNoteColor[] = ['amber', 'sky', 'emerald', 'rose', 'violet'];

export function StickyNoteNode({ id, data, selected }: NodeProps) {
  const nodeData = data as CanvasNodeData;
  const cfg = (nodeData.config ?? {}) as Partial<StickyNoteConfig>;
  const color: StickyNoteColor = cfg.color && NOTE_PALETTE[cfg.color] ? cfg.color : 'amber';
  const theme = NOTE_PALETTE[color];
  const width = Math.max(200, Math.min(640, Number(cfg.width ?? 280)));
  const height = Math.max(110, Math.min(480, Number(cfg.height ?? 160)));
  const locked = Boolean(nodeData.isLocked);

  const updateCfg = (patch: Partial<StickyNoteConfig>) => {
    nodeData.onInlineUpdateConfig?.(id, { ...nodeData.config, ...patch });
  };

  return (
    <div
      style={{ width, minHeight: height }}
      className={`flex flex-col overflow-hidden rounded-xl border backdrop-blur-sm shadow-xl transition ${theme.bg} ${theme.border} ${
        selected ? 'ring-2 ring-white/50' : ''
      }`}
    >
      {/* Header */}
      <div
        className={`flex items-center justify-between gap-2 border-b px-2.5 py-1.5 ${theme.header}`}
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <StickyNote className="h-3.5 w-3.5 shrink-0 opacity-85" />
          <input
            value={cfg.title ?? nodeData.label ?? 'Note'}
            disabled={locked}
            onChange={(e) => updateCfg({ title: e.target.value })}
            onMouseDown={(e) => e.stopPropagation()}
            className="nodrag min-w-0 flex-1 bg-transparent text-xs font-bold outline-none"
            placeholder="Note title..."
          />
        </div>
        {!locked && (
          <div className="nodrag flex shrink-0 items-center gap-1">
            {COLORS.map((c) => (
              <button
                key={c}
                type="button"
                title={`Color: ${c}`}
                onClick={(e) => {
                  e.stopPropagation();
                  updateCfg({ color: c });
                }}
                className={`h-2.5 w-2.5 rounded-full transition ${NOTE_PALETTE[c].dot} ${
                  color === c ? 'ring-2 ring-white/80 scale-110' : 'opacity-50 hover:opacity-100'
                }`}
              />
            ))}
            {nodeData.onDeleteSelf && (
              <button
                type="button"
                title="Delete Sticky Note"
                onClick={(e) => {
                  e.stopPropagation();
                  nodeData.onDeleteSelf?.(id);
                }}
                className="ml-1 rounded p-0.5 text-slate-300/70 hover:bg-black/20 hover:text-rose-300"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            )}
          </div>
        )}
      </div>

      {/* Inline Editable Textarea */}
      <textarea
        value={cfg.text ?? ''}
        disabled={locked}
        onChange={(e) => updateCfg({ text: e.target.value })}
        onMouseDown={(e) => e.stopPropagation()}
        placeholder="เขียนอธิบายขั้นตอน workflow, เงื่อนไข, หรือคำเตือนสำหรับทีม..."
        style={{ minHeight: Math.max(76, height - 40) }}
        className={`nodrag nowheel w-full flex-1 resize-none bg-transparent p-2.5 text-xs leading-relaxed outline-none ${theme.text}`}
      />
    </div>
  );
}
