import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  ClipboardCopy,
  CopyPlus,
  ExternalLink,
  Eye,
  FileText,
  GripVertical,
  LayoutTemplate,
  Link2,
  Lock,
  Maximize2,
  Pencil,
  SlidersHorizontal,
  Square,
  StickyNote,
  Trash2,
  Unlock,
  Wrench,
} from 'lucide-react';
import { NodeResizer, type NodeProps } from '@xyflow/react';
import type {
  StickyNoteBadge,
  StickyNoteColor,
  StickyNoteConfig,
  StickyNoteFontSize,
  StickyNoteVariant,
} from '@api-ops/shared';
import type { CanvasNodeData } from './WorkflowNodeCard';

export interface StickyPaletteTheme {
  bg: string;
  sectionBg: string;
  border: string;
  sectionBorder: string;
  header: string;
  sectionHeader: string;
  dot: string;
  text: string;
  muted: string;
  accent: string;
  resizerHex: string;
}

export const STICKY_PALETTE: Record<StickyNoteColor, StickyPaletteTheme> = {
  amber: {
    bg: 'bg-amber-950/80',
    sectionBg: 'bg-amber-500/[0.06]',
    border: 'border-amber-400/50',
    sectionBorder: 'border-amber-400/50',
    header: 'bg-amber-500/15 border-amber-400/30 text-amber-100',
    sectionHeader: 'bg-amber-950/90 border-amber-400/45 text-amber-100',
    dot: 'bg-amber-400',
    text: 'text-amber-50 placeholder:text-amber-200/40',
    muted: 'text-amber-200/70',
    accent: 'text-amber-300',
    resizerHex: '#fbbf24',
  },
  sky: {
    bg: 'bg-sky-950/80',
    sectionBg: 'bg-sky-500/[0.06]',
    border: 'border-sky-400/50',
    sectionBorder: 'border-sky-400/50',
    header: 'bg-sky-500/15 border-sky-400/30 text-sky-100',
    sectionHeader: 'bg-sky-950/90 border-sky-400/45 text-sky-100',
    dot: 'bg-sky-400',
    text: 'text-sky-50 placeholder:text-sky-200/40',
    muted: 'text-sky-200/70',
    accent: 'text-sky-300',
    resizerHex: '#38bdf8',
  },
  emerald: {
    bg: 'bg-emerald-950/80',
    sectionBg: 'bg-emerald-500/[0.06]',
    border: 'border-emerald-400/50',
    sectionBorder: 'border-emerald-400/50',
    header: 'bg-emerald-500/15 border-emerald-400/30 text-emerald-100',
    sectionHeader: 'bg-emerald-950/90 border-emerald-400/45 text-emerald-100',
    dot: 'bg-emerald-400',
    text: 'text-emerald-50 placeholder:text-emerald-200/40',
    muted: 'text-emerald-200/70',
    accent: 'text-emerald-300',
    resizerHex: '#34d399',
  },
  rose: {
    bg: 'bg-rose-950/80',
    sectionBg: 'bg-rose-500/[0.06]',
    border: 'border-rose-400/50',
    sectionBorder: 'border-rose-400/50',
    header: 'bg-rose-500/15 border-rose-400/30 text-rose-100',
    sectionHeader: 'bg-rose-950/90 border-rose-400/45 text-rose-100',
    dot: 'bg-rose-400',
    text: 'text-rose-50 placeholder:text-rose-200/40',
    muted: 'text-rose-200/70',
    accent: 'text-rose-300',
    resizerHex: '#fb7185',
  },
  violet: {
    bg: 'bg-violet-950/80',
    sectionBg: 'bg-violet-500/[0.06]',
    border: 'border-violet-400/50',
    sectionBorder: 'border-violet-400/50',
    header: 'bg-violet-500/15 border-violet-400/30 text-violet-100',
    sectionHeader: 'bg-violet-950/90 border-violet-400/45 text-violet-100',
    dot: 'bg-violet-400',
    text: 'text-violet-50 placeholder:text-violet-200/40',
    muted: 'text-violet-200/70',
    accent: 'text-violet-300',
    resizerHex: '#a78bfa',
  },
  cyan: {
    bg: 'bg-cyan-950/80',
    sectionBg: 'bg-cyan-500/[0.06]',
    border: 'border-cyan-400/50',
    sectionBorder: 'border-cyan-400/50',
    header: 'bg-cyan-500/15 border-cyan-400/30 text-cyan-100',
    sectionHeader: 'bg-cyan-950/90 border-cyan-400/45 text-cyan-100',
    dot: 'bg-cyan-400',
    text: 'text-cyan-50 placeholder:text-cyan-200/40',
    muted: 'text-cyan-200/70',
    accent: 'text-cyan-300',
    resizerHex: '#22d3ee',
  },
  slate: {
    bg: 'bg-slate-900/88',
    sectionBg: 'bg-slate-400/[0.055]',
    border: 'border-slate-500/55',
    sectionBorder: 'border-slate-400/45',
    header: 'bg-slate-800/85 border-slate-600/50 text-slate-100',
    sectionHeader: 'bg-slate-900/95 border-slate-500/55 text-slate-100',
    dot: 'bg-slate-400',
    text: 'text-slate-100 placeholder:text-slate-400/60',
    muted: 'text-slate-300/75',
    accent: 'text-slate-300',
    resizerHex: '#94a3b8',
  },
};

export const STICKY_COLORS: StickyNoteColor[] = [
  'amber',
  'sky',
  'emerald',
  'rose',
  'violet',
  'cyan',
  'slate',
];

export const STICKY_BADGES: Record<
  StickyNoteBadge,
  { label: string; shortLabel: string; pillCls: string; icon: React.ComponentType<{ className?: string }> }
> = {
  note: {
    label: 'Note',
    shortLabel: 'Note',
    pillCls: 'bg-amber-500/20 text-amber-200 border-amber-400/35',
    icon: StickyNote,
  },
  warning: {
    label: 'Warning',
    shortLabel: 'Warn',
    pillCls: 'bg-rose-500/25 text-rose-200 border-rose-400/45',
    icon: AlertTriangle,
  },
  done: {
    label: 'Done',
    shortLabel: 'Done',
    pillCls: 'bg-emerald-500/25 text-emerald-200 border-emerald-400/45',
    icon: CheckCircle2,
  },
  wip: {
    label: 'In Progress',
    shortLabel: 'WIP',
    pillCls: 'bg-sky-500/25 text-sky-200 border-sky-400/45',
    icon: Wrench,
  },
  spec: {
    label: 'Spec',
    shortLabel: 'Spec',
    pillCls: 'bg-violet-500/25 text-violet-200 border-violet-400/45',
    icon: FileText,
  },
  ref: {
    label: 'Docs / Ref',
    shortLabel: 'Ref',
    pillCls: 'bg-cyan-500/25 text-cyan-200 border-cyan-400/45',
    icon: Link2,
  },
  none: {
    label: 'No Badge',
    shortLabel: 'None',
    pillCls: 'bg-slate-800 text-slate-300 border-slate-600',
    icon: StickyNote,
  },
};

export const STICKY_BADGE_KEYS: StickyNoteBadge[] = [
  'note',
  'warning',
  'done',
  'wip',
  'spec',
  'ref',
  'none',
];

export interface StickyTemplatePreset {
  id: string;
  name: string;
  patch: Partial<StickyNoteConfig>;
}

export const STICKY_TEMPLATES: StickyTemplatePreset[] = [
  {
    id: 'migration_checklist',
    name: 'Migration Checklist',
    patch: {
      title: 'Pre-Run Migration Checklist',
      variant: 'note',
      badge: 'wip',
      color: 'emerald',
      fontSize: 'sm',
      collapsed: false,
      width: 330,
      height: 230,
      text: [
        '### ตรวจสอบก่อนรันจริง',
        '- [ ] ตรวจ CSV ทุกไฟล์ + จำนวนแถวครบ',
        '- [ ] กด `Run to Node` เช็ค Preview JSON ที่ #1',
        '- [ ] ตรวจ Orphan / Duplicate Keys = `0`',
        '- [ ] ทดสอบ **Test Row 1** บน `DEV` / `UAT`',
        '- [ ] Export Report หลังจบงาน',
      ].join('\n'),
    },
  },
  {
    id: 'prod_warning',
    name: 'PROD Warning',
    patch: {
      title: 'PROD Guardrail Warning',
      variant: 'note',
      badge: 'warning',
      color: 'rose',
      fontSize: 'sm',
      collapsed: false,
      width: 320,
      height: 195,
      text: [
        '> **ระวัง:** Workflow นี้มีการเขียนข้อมูลผ่าน API / DB',
        '- ตรวจ `Environment` ด้านบนก่อนกด Run ทุกครั้ง',
        '- ควรรัน `Dry-Run` เช็ค payload ก่อนยิงจริง',
      ].join('\n'),
    },
  },
  {
    id: 'section_frame',
    name: 'Section Group Frame',
    patch: {
      title: '1. Data Sources',
      variant: 'section',
      badge: 'spec',
      color: 'slate',
      fontSize: 'md',
      collapsed: false,
      width: 540,
      height: 360,
      text: 'ลากแถบหัวกรอบเพื่อย้ายโหนดข้างในยกชุด (กด `Alt` ค้างเพื่อย้ายเฉพาะกรอบ)',
    },
  },
  {
    id: 'api_spec',
    name: 'API Spec & Docs',
    patch: {
      title: 'API Integration Notes',
      variant: 'note',
      badge: 'ref',
      color: 'sky',
      fontSize: 'sm',
      collapsed: false,
      width: 340,
      height: 215,
      text: [
        '### Endpoint & Mapping Spec',
        '- ใช้ Key หลักเชื่อมตาราง: `REQUEST_NUMBER`',
        '- โหนดหลักที่ต้องตรวจ: #1 และ #2',
        '- เอกสารอ้างอิง: [API Docs](https://example.com/docs)',
      ].join('\n'),
    },
  },
];

const CHECKBOX_LINE_RE = /^(\s*[-*]\s+)\[([ xX])\](\s+)(.*)$/;

export function countChecklistStats(text: string): { checked: number; total: number } {
  let checked = 0;
  let total = 0;
  for (const line of text.split(/\r?\n/)) {
    const m = CHECKBOX_LINE_RE.exec(line);
    if (m) {
      total += 1;
      if (m[2].toLowerCase() === 'x') checked += 1;
    }
  }
  return { checked, total };
}

function toggleChecklistLineAt(text: string, lineIndex: number): string {
  const lines = text.split(/\r?\n/);
  const target = lines[lineIndex];
  if (target === undefined) return text;
  const m = CHECKBOX_LINE_RE.exec(target);
  if (!m) return text;
  const nextMark = m[2].toLowerCase() === 'x' ? ' ' : 'x';
  lines[lineIndex] = `${m[1]}[${nextMark}]${m[3]}${m[4]}`;
  return lines.join('\n');
}

const FONT_SIZE_CLS: Record<StickyNoteFontSize, { body: string; h1: string; h2: string; h3: string }> = {
  sm: { body: 'text-[11.5px] leading-relaxed', h1: 'text-sm font-bold', h2: 'text-xs font-bold', h3: 'text-[11.5px] font-semibold' },
  md: { body: 'text-[13px] leading-relaxed', h1: 'text-base font-bold', h2: 'text-sm font-bold', h3: 'text-[13px] font-semibold' },
  lg: { body: 'text-[15px] leading-relaxed', h1: 'text-lg font-bold', h2: 'text-base font-bold', h3: 'text-[15px] font-semibold' },
};

function renderInlineMarkdown(
  line: string,
  nodeLabelByNumber: Record<number, string> | undefined,
  onJumpToNodeNumber: ((num: number) => void) | undefined,
  keyPrefix: string
): ReactNode[] {
  // Token order: markdown link | inline code | bold | strikethrough | italic | bare URL | #N node ref
  const tokenRe =
    /(\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|`([^`]+)`|\*\*([^*]+)\*\*|~~([^~]+)~~|\*([^*]+)\*|(https?:\/\/[^\s<>()]+)|(?<![A-Za-z0-9_/])#(\d{1,3})\b)/g;

  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = tokenRe.exec(line)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(line.slice(lastIndex, match.index));
    }

    const k = `${keyPrefix}-${idx++}`;
    if (match[2] !== undefined && match[3] !== undefined) {
      // [label](https://...)
      nodes.push(
        <a
          key={k}
          href={match[3]}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          className="inline-flex items-center gap-0.5 underline decoration-current/60 underline-offset-2 hover:opacity-80"
        >
          {match[2]}
          <ExternalLink className="inline h-2.5 w-2.5 shrink-0 opacity-75" />
        </a>
      );
    } else if (match[4] !== undefined) {
      // `inline code`
      nodes.push(
        <code
          key={k}
          className="rounded bg-black/35 px-1 py-0.5 font-mono text-[0.9em] text-white/95"
        >
          {match[4]}
        </code>
      );
    } else if (match[5] !== undefined) {
      // **bold**
      nodes.push(
        <strong key={k} className="font-bold text-slate-50">
          {match[5]}
        </strong>
      );
    } else if (match[6] !== undefined) {
      // ~~strike~~
      nodes.push(
        <del key={k} className="opacity-65">
          {match[6]}
        </del>
      );
    } else if (match[7] !== undefined) {
      // *italic*
      nodes.push(
        <em key={k} className="italic opacity-95">
          {match[7]}
        </em>
      );
    } else if (match[8] !== undefined) {
      // bare https://...
      const url = match[8].replace(/[.,;!?]+$/, '');
      const trailing = match[8].slice(url.length);
      nodes.push(
        <a
          key={k}
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          className="inline-flex items-center gap-0.5 break-all underline decoration-current/60 underline-offset-2 hover:opacity-80"
        >
          {url}
          <ExternalLink className="inline h-2.5 w-2.5 shrink-0 opacity-75" />
        </a>
      );
      if (trailing) nodes.push(trailing);
    } else if (match[9] !== undefined) {
      // #N node jump chip
      const num = Number(match[9]);
      const targetLabel = nodeLabelByNumber?.[num];
      const exists = Boolean(targetLabel);
      nodes.push(
        <button
          key={k}
          type="button"
          title={exists ? `Jump to #${num} ${targetLabel}` : `Node #${num} not found on canvas`}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (exists) onJumpToNodeNumber?.(num);
          }}
          className={`nodrag mx-0.5 inline-flex items-center rounded border px-1 py-0 font-mono text-[0.88em] font-bold transition ${
            exists
              ? 'cursor-pointer border-indigo-400/60 bg-indigo-500/25 text-indigo-100 hover:bg-indigo-500/45'
              : 'cursor-default border-white/20 bg-black/25 text-white/55'
          }`}
        >
          #{num}
        </button>
      );
    }

    lastIndex = tokenRe.lastIndex;
    if (match[0].length === 0) {
      tokenRe.lastIndex += 1;
    }
  }

  if (lastIndex < line.length) {
    nodes.push(line.slice(lastIndex));
  }
  return nodes;
}

interface StickyMarkdownViewProps {
  text: string;
  fontSize: StickyNoteFontSize;
  canToggleCheck: boolean;
  onToggleCheck: (lineIdx: number) => void;
  nodeLabelByNumber?: Record<number, string>;
  onJumpToNodeNumber?: (num: number) => void;
}

function StickyMarkdownView({
  text,
  fontSize,
  canToggleCheck,
  onToggleCheck,
  nodeLabelByNumber,
  onJumpToNodeNumber,
}: StickyMarkdownViewProps) {
  const fs = FONT_SIZE_CLS[fontSize] ?? FONT_SIZE_CLS.sm;
  const lines = text.split(/\r?\n/);
  const blocks: ReactNode[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block ```
    if (line.trim().startsWith('```')) {
      const codeLines: string[] = [];
      const startIdx = i;
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // closing ```
      blocks.push(
        <pre
          key={`code-${startIdx}`}
          className="my-1 overflow-x-auto rounded-lg border border-white/10 bg-black/40 p-2 font-mono text-[11px] leading-snug text-slate-100"
        >
          <code>{codeLines.join('\n')}</code>
        </pre>
      );
      continue;
    }

    // Horizontal rule
    if (/^\s*(---|___|\*\*\*)\s*$/.test(line)) {
      blocks.push(<hr key={`hr-${i}`} className="my-1.5 border-white/15" />);
      i += 1;
      continue;
    }

    // Headings
    const hMatch = /^(#{1,3})\s+(.+)$/.exec(line);
    if (hMatch) {
      const level = hMatch[1].length;
      const cls = level === 1 ? fs.h1 : level === 2 ? fs.h2 : fs.h3;
      blocks.push(
        <div key={`h-${i}`} className={`mt-1 first:mt-0 text-slate-50 ${cls}`}>
          {renderInlineMarkdown(hMatch[2], nodeLabelByNumber, onJumpToNodeNumber, `h-${i}`)}
        </div>
      );
      i += 1;
      continue;
    }

    // Interactive Checklist
    const cbMatch = CHECKBOX_LINE_RE.exec(line);
    if (cbMatch) {
      const lineIndex = i;
      const isChecked = cbMatch[2].toLowerCase() === 'x';
      blocks.push(
        <div key={`cb-${i}`} className={`flex items-start gap-1.5 py-0.5 ${fs.body}`}>
          <button
            type="button"
            disabled={!canToggleCheck}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              if (canToggleCheck) onToggleCheck(lineIndex);
            }}
            className={`nodrag mt-0.5 shrink-0 rounded transition ${
              isChecked
                ? 'text-emerald-300 hover:text-emerald-200'
                : 'text-slate-50/60 hover:text-slate-50'
            } disabled:cursor-default`}
            title={isChecked ? 'Uncheck item' : 'Mark as done'}
          >
            {isChecked ? <CheckSquare className="h-3.5 w-3.5" /> : <Square className="h-3.5 w-3.5" />}
          </button>
          <span className={`min-w-0 flex-1 break-words ${isChecked ? 'line-through opacity-60' : ''}`}>
            {renderInlineMarkdown(cbMatch[4], nodeLabelByNumber, onJumpToNodeNumber, `cb-${i}`)}
          </span>
        </div>
      );
      i += 1;
      continue;
    }

    // Blockquote
    const bqMatch = /^\s*>\s?(.*)$/.exec(line);
    if (bqMatch) {
      blocks.push(
        <div
          key={`bq-${i}`}
          className={`my-0.5 border-l-2 border-white/40 bg-black/20 py-0.5 pl-2 pr-1.5 italic opacity-95 ${fs.body}`}
        >
          {renderInlineMarkdown(bqMatch[1], nodeLabelByNumber, onJumpToNodeNumber, `bq-${i}`)}
        </div>
      );
      i += 1;
      continue;
    }

    // Unordered bullet
    const ulMatch = /^(\s*)[-*]\s+(.+)$/.exec(line);
    if (ulMatch) {
      const indent = Math.min(24, Math.floor(ulMatch[1].length / 2) * 10);
      blocks.push(
        <div
          key={`ul-${i}`}
          style={{ paddingLeft: indent }}
          className={`flex items-start gap-1.5 py-0.5 ${fs.body}`}
        >
          <span className="mt-0.5 shrink-0 opacity-70">•</span>
          <span className="min-w-0 flex-1 break-words">
            {renderInlineMarkdown(ulMatch[2], nodeLabelByNumber, onJumpToNodeNumber, `ul-${i}`)}
          </span>
        </div>
      );
      i += 1;
      continue;
    }

    // Ordered list
    const olMatch = /^(\s*)(\d+)\.\s+(.+)$/.exec(line);
    if (olMatch) {
      const indent = Math.min(24, Math.floor(olMatch[1].length / 2) * 10);
      blocks.push(
        <div
          key={`ol-${i}`}
          style={{ paddingLeft: indent }}
          className={`flex items-start gap-1.5 py-0.5 ${fs.body}`}
        >
          <span className="shrink-0 font-mono text-[0.9em] opacity-75">{olMatch[2]}.</span>
          <span className="min-w-0 flex-1 break-words">
            {renderInlineMarkdown(olMatch[3], nodeLabelByNumber, onJumpToNodeNumber, `ol-${i}`)}
          </span>
        </div>
      );
      i += 1;
      continue;
    }

    // Blank spacer
    if (!line.trim()) {
      blocks.push(<div key={`sp-${i}`} className="h-1.5" />);
      i += 1;
      continue;
    }

    // Plain paragraph
    blocks.push(
      <p key={`p-${i}`} className={`break-words py-0.5 ${fs.body}`}>
        {renderInlineMarkdown(line, nodeLabelByNumber, onJumpToNodeNumber, `p-${i}`)}
      </p>
    );
    i += 1;
  }

  return <div className="space-y-0.5">{blocks}</div>;
}

export function StickyNoteNode({ id, data, selected }: NodeProps) {
  const nodeData = data as CanvasNodeData;
  const cfg = (nodeData.config ?? {}) as Partial<StickyNoteConfig>;

  const color: StickyNoteColor = cfg.color && STICKY_PALETTE[cfg.color] ? cfg.color : 'amber';
  const variant: StickyNoteVariant = cfg.variant === 'section' ? 'section' : 'note';
  const badge: StickyNoteBadge =
    cfg.badge && STICKY_BADGES[cfg.badge] ? cfg.badge : 'note';
  const fontSize: StickyNoteFontSize =
    cfg.fontSize === 'md' || cfg.fontSize === 'lg' ? cfg.fontSize : 'sm';
  const collapsed = Boolean(cfg.collapsed);
  const pinned = Boolean(cfg.pinned);
  const workflowLocked = Boolean(nodeData.isLocked);
  const readOnly = workflowLocked || pinned;

  const theme = STICKY_PALETTE[color];
  const badgeMeta = STICKY_BADGES[badge];
  const BadgeIcon = badgeMeta.icon;

  const cfgWidth = Math.max(180, Math.min(2400, Number(cfg.width ?? (variant === 'section' ? 520 : 280))));
  const cfgHeight = Math.max(90, Math.min(1800, Number(cfg.height ?? (variant === 'section' ? 340 : 160))));
  const text = cfg.text ?? '';

  const [isEditing, setIsEditing] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [copiedJustNow, setCopiedJustNow] = useState(false);
  const [resizingSize, setResizingSize] = useState<{ w: number; h: number } | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const checklistStats = useMemo(() => countChecklistStats(text), [text]);

  useEffect(() => {
    if (isEditing && textareaRef.current) {
      textareaRef.current.focus();
    }
  }, [isEditing]);

  useEffect(() => {
    if (readOnly && isEditing) setIsEditing(false);
  }, [isEditing, readOnly]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as globalThis.Node | null)) {
        setMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onDocDown);
    return () => window.removeEventListener('mousedown', onDocDown);
  }, [menuOpen]);

  const updateCfg = (patch: Partial<StickyNoteConfig>) => {
    nodeData.onInlineUpdateConfig?.(id, { ...nodeData.config, ...patch });
  };

  const handleSwitchVariant = (next: StickyNoteVariant) => {
    if (next === variant) return;
    if (next === 'section') {
      updateCfg({
        variant: 'section',
        collapsed: false,
        width: Math.max(cfgWidth, 480),
        height: Math.max(cfgHeight, 300),
      });
    } else {
      updateCfg({
        variant: 'note',
        width: Math.min(Math.max(cfgWidth, 240), 420),
        height: Math.min(Math.max(cfgHeight, 140), 320),
      });
    }
    setMenuOpen(false);
  };

  const handleCopyText = async () => {
    try {
      const payload = [cfg.title ? `# ${cfg.title}` : '', text].filter(Boolean).join('\n\n');
      await navigator.clipboard.writeText(payload);
      setCopiedJustNow(true);
      nodeData.onNotify?.('Copied note content to clipboard');
      setTimeout(() => setCopiedJustNow(false), 1500);
    } catch {
      nodeData.onNotify?.('Unable to copy to clipboard');
    }
  };

  const insertSnippet = (snippet: string) => {
    const el = textareaRef.current;
    if (!el) {
      updateCfg({ text: text ? `${text}\n${snippet}` : snippet });
      return;
    }
    const start = el.selectionStart ?? text.length;
    const end = el.selectionEnd ?? text.length;
    const next = text.slice(0, start) + snippet + text.slice(end);
    updateCfg({ text: next });
    setTimeout(() => {
      el.focus();
      const cursor = start + snippet.length;
      el.setSelectionRange(cursor, cursor);
    }, 0);
  };

  const displayW = resizingSize?.w ?? cfgWidth;
  const displayH = resizingSize?.h ?? cfgHeight;
  const collapsedW = Math.max(220, Math.min(440, cfgWidth));

  // Shared Style & Tools Popover
  const renderMenuPopover = () => {
    if (!menuOpen) return null;
    return (
      <div
        ref={menuRef}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        className="nodrag nowheel pointer-events-auto absolute right-1.5 top-9 z-[120] w-64 rounded-xl border border-slate-700/95 bg-slate-950/95 p-2.5 text-slate-200 shadow-2xl shadow-black/80 backdrop-blur-md"
      >
        {/* Mode Switch */}
        <div className="mb-2">
          <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Display Mode
          </div>
          <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-900 p-0.5">
            <button
              type="button"
              disabled={readOnly}
              onClick={() => handleSwitchVariant('note')}
              className={`rounded-md px-2 py-1 text-[11px] font-semibold transition ${
                variant === 'note'
                  ? 'bg-indigo-600 text-white shadow'
                  : 'text-slate-400 hover:text-slate-100'
              } disabled:opacity-40`}
            >
              Sticky Note
            </button>
            <button
              type="button"
              disabled={readOnly}
              onClick={() => handleSwitchVariant('section')}
              className={`rounded-md px-2 py-1 text-[11px] font-semibold transition ${
                variant === 'section'
                  ? 'bg-indigo-600 text-white shadow'
                  : 'text-slate-400 hover:text-slate-100'
              } disabled:opacity-40`}
            >
              Section Frame
            </button>
          </div>
        </div>

        {/* Color Theme */}
        <div className="mb-2">
          <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Color Theme
          </div>
          <div className="flex items-center gap-1.5">
            {STICKY_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                disabled={readOnly}
                title={c}
                onClick={() => updateCfg({ color: c })}
                className={`h-4 w-4 rounded-full transition ${STICKY_PALETTE[c].dot} ${
                  color === c ? 'scale-110 ring-2 ring-white' : 'opacity-60 hover:opacity-100'
                } disabled:opacity-30`}
              />
            ))}
          </div>
        </div>

        {/* Status Badge */}
        <div className="mb-2">
          <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Status Badge
          </div>
          <div className="flex flex-wrap gap-1">
            {STICKY_BADGE_KEYS.map((b) => (
              <button
                key={b}
                type="button"
                disabled={readOnly}
                onClick={() => updateCfg({ badge: b })}
                className={`rounded-md border px-1.5 py-0.5 text-[10px] font-semibold transition ${
                  badge === b
                    ? 'border-slate-50/70 bg-slate-800 text-slate-50'
                    : 'border-slate-700/80 bg-slate-900 text-slate-400 hover:text-slate-200'
                } disabled:opacity-40`}
              >
                {STICKY_BADGES[b].shortLabel}
              </button>
            ))}
          </div>
        </div>

        {/* Font Size */}
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Text Size
          </span>
          <div className="flex gap-1">
            {(['sm', 'md', 'lg'] as StickyNoteFontSize[]).map((sz) => (
              <button
                key={sz}
                type="button"
                disabled={readOnly}
                onClick={() => updateCfg({ fontSize: sz })}
                className={`rounded border px-2 py-0.5 text-[10px] font-bold uppercase transition ${
                  fontSize === sz
                    ? 'border-indigo-400 bg-indigo-500/25 text-indigo-100'
                    : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200'
                } disabled:opacity-40`}
              >
                {sz === 'sm' ? 'S' : sz === 'md' ? 'M' : 'L'}
              </button>
            ))}
          </div>
        </div>

        {/* Templates */}
        <div className="mb-2 border-t border-slate-800 pt-2">
          <div className="mb-1 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            <LayoutTemplate className="h-3 w-3" /> Quick Templates
          </div>
          <div className="grid grid-cols-2 gap-1">
            {STICKY_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                disabled={readOnly}
                onClick={() => {
                  updateCfg(tpl.patch);
                  setIsEditing(false);
                  setMenuOpen(false);
                }}
                className="truncate rounded-md border border-slate-700/80 bg-slate-900 px-2 py-1 text-left text-[10px] text-slate-300 transition hover:border-indigo-500/60 hover:bg-slate-800 hover:text-slate-50 disabled:opacity-40"
              >
                {tpl.name}
              </button>
            ))}
          </div>
        </div>

        {/* Quick Actions */}
        <div className="space-y-0.5 border-t border-slate-800 pt-1.5">
          {variant === 'section' && nodeData.onFitSectionToNodes && (
            <button
              type="button"
              disabled={readOnly}
              onClick={() => {
                nodeData.onFitSectionToNodes?.(id);
                setMenuOpen(false);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-[11px] text-cyan-300 hover:bg-slate-800 disabled:opacity-40"
            >
              <Maximize2 className="h-3.5 w-3.5" /> Fit Frame to Enclosed Nodes
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleCopyText()}
            className="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-[11px] text-slate-200 hover:bg-slate-800"
          >
            {copiedJustNow ? (
              <Check className="h-3.5 w-3.5 text-emerald-400" />
            ) : (
              <ClipboardCopy className="h-3.5 w-3.5 text-slate-400" />
            )}
            {copiedJustNow ? 'Copied!' : 'Copy Markdown Text'}
          </button>
          {nodeData.onDuplicateSelf && !workflowLocked && (
            <button
              type="button"
              onClick={() => {
                nodeData.onDuplicateSelf?.(id);
                setMenuOpen(false);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-[11px] text-slate-200 hover:bg-slate-800"
            >
              <CopyPlus className="h-3.5 w-3.5 text-slate-400" /> Duplicate
            </button>
          )}
          {!workflowLocked && (
            <button
              type="button"
              onClick={() => {
                updateCfg({ pinned: !pinned });
                setMenuOpen(false);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-[11px] text-amber-200 hover:bg-slate-800"
            >
              {pinned ? <Unlock className="h-3.5 w-3.5" /> : <Lock className="h-3.5 w-3.5" />}
              {pinned ? 'Unlock Note' : 'Pin / Lock Note'}
            </button>
          )}
          {nodeData.onDeleteSelf && !readOnly && (
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                nodeData.onDeleteSelf?.(id);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-[11px] text-rose-300 hover:bg-rose-500/15"
            >
              <Trash2 className="h-3.5 w-3.5" /> Delete
            </button>
          )}
        </div>
      </div>
    );
  };

  // =========================================================================
  // VARIANT A: SECTION / GROUP FRAME (ComfyUI / n8n Translucent Zone Backdrop)
  // =========================================================================
  if (variant === 'section') {
    const enclosedCount = nodeData.sectionNodeCount ?? 0;
    const showSubtitleStrip = !collapsed && (isEditing || text.trim().length > 0);

    return (
      <div
        style={
          collapsed
            ? { width: Math.max(280, Math.min(520, cfgWidth)) }
            : { width: displayW, height: displayH }
        }
        className={`relative flex flex-col rounded-2xl transition-colors ${
          collapsed
            ? `pointer-events-auto border shadow-lg ${theme.sectionHeader}`
            : `pointer-events-none border-2 border-dashed ${theme.sectionBg} ${theme.sectionBorder}`
        } ${selected ? 'ring-2 ring-white/40' : ''}`}
      >
        <NodeResizer
          isVisible={selected && !readOnly && !collapsed}
          minWidth={260}
          minHeight={160}
          maxWidth={2400}
          maxHeight={1800}
          color={theme.resizerHex}
          handleClassName="!pointer-events-auto !h-3 !w-3 !rounded-sm !border-2 !border-slate-950"
          lineClassName="!pointer-events-auto !border-2"
          onResize={(_evt, params) => {
            setResizingSize({ w: Math.round(params.width), h: Math.round(params.height) });
          }}
          onResizeEnd={(_evt, params) => {
            setResizingSize(null);
            updateCfg({
              width: Math.max(260, Math.min(2400, Math.round(params.width))),
              height: Math.max(160, Math.min(1800, Math.round(params.height))),
            });
          }}
        />

        {/* Decorative corner brackets when expanded */}
        {!collapsed && (
          <>
            <span className={`pointer-events-none absolute -left-0.5 -top-0.5 h-3.5 w-3.5 rounded-tl-2xl border-l-2 border-t-2 ${theme.sectionBorder}`} />
            <span className={`pointer-events-none absolute -right-0.5 -top-0.5 h-3.5 w-3.5 rounded-tr-2xl border-r-2 border-t-2 ${theme.sectionBorder}`} />
            <span className={`pointer-events-none absolute -bottom-0.5 -left-0.5 h-3.5 w-3.5 rounded-bl-2xl border-b-2 border-l-2 ${theme.sectionBorder}`} />
            <span className={`pointer-events-none absolute -bottom-0.5 -right-0.5 h-3.5 w-3.5 rounded-br-2xl border-b-2 border-r-2 ${theme.sectionBorder}`} />
          </>
        )}

        {/* Draggable Section Header Bar (pointer-events-auto) */}
        <div
          className={`pointer-events-auto flex items-center justify-between gap-2 px-3 py-2 ${
            collapsed
              ? 'rounded-2xl'
              : `rounded-t-[14px] border-b backdrop-blur-md ${theme.sectionHeader}`
          } ${readOnly ? 'cursor-default' : 'cursor-grab active:cursor-grabbing'}`}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {!readOnly && <GripVertical className="h-3.5 w-3.5 shrink-0 opacity-60" />}
            {badge !== 'none' && (
              <span
                className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-wider ${badgeMeta.pillCls}`}
              >
                <BadgeIcon className="h-2.5 w-2.5" />
                {badgeMeta.shortLabel}
              </span>
            )}
            <input
              value={cfg.title ?? nodeData.label ?? 'Section'}
              disabled={readOnly}
              onChange={(e) => updateCfg({ title: e.target.value })}
              onMouseDown={(e) => e.stopPropagation()}
              className="nodrag min-w-0 flex-1 bg-transparent text-[13px] font-bold tracking-tight text-slate-50 outline-none placeholder:text-slate-50/40"
              placeholder="Section title..."
            />
          </div>

          <div className="nodrag flex shrink-0 items-center gap-1">
            {enclosedCount > 0 && (
              <span className="rounded-full border border-white/15 bg-black/30 px-2 py-0.5 text-[10px] font-semibold text-white/80">
                {enclosedCount} node{enclosedCount > 1 ? 's' : ''}
              </span>
            )}
            {checklistStats.total > 0 && (
              <span
                className={`inline-flex items-center gap-0.5 rounded-full border px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                  checklistStats.checked === checklistStats.total
                    ? 'border-emerald-400/50 bg-emerald-500/20 text-emerald-200'
                    : 'border-white/20 bg-black/30 text-white/85'
                }`}
              >
                <CheckSquare className="h-2.5 w-2.5" />
                {checklistStats.checked}/{checklistStats.total}
              </span>
            )}
            {pinned && (
              <button
                type="button"
                title={workflowLocked ? 'Locked' : 'Pinned — click to unlock'}
                disabled={workflowLocked}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  if (!workflowLocked) updateCfg({ pinned: false });
                }}
                className="rounded p-1 text-amber-300 hover:bg-black/25"
              >
                <Lock className="h-3 w-3" />
              </button>
            )}
            {!readOnly && nodeData.onFitSectionToNodes && enclosedCount > 0 && !collapsed && (
              <button
                type="button"
                title="Fit frame tightly around enclosed nodes"
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  nodeData.onFitSectionToNodes?.(id);
                }}
                className="rounded p-1 text-white/75 hover:bg-black/25 hover:text-white"
              >
                <Maximize2 className="h-3 w-3" />
              </button>
            )}
            {!readOnly && !collapsed && (
              <button
                type="button"
                title={isEditing ? 'Done editing description' : 'Edit section description'}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  setIsEditing((v) => !v);
                }}
                className={`rounded p-1 transition ${
                  isEditing ? 'bg-indigo-500/40 text-white' : 'text-white/70 hover:bg-black/25 hover:text-white'
                }`}
              >
                {isEditing ? <Eye className="h-3 w-3" /> : <Pencil className="h-3 w-3" />}
              </button>
            )}
            <button
              type="button"
              title={collapsed ? 'Expand section frame' : 'Collapse to header bar'}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                updateCfg({ collapsed: !collapsed });
              }}
              className="rounded p-1 text-white/70 hover:bg-black/25 hover:text-white"
            >
              {collapsed ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              title="Style, Templates & Actions"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                setMenuOpen((v) => !v);
              }}
              className="rounded p-1 text-white/70 hover:bg-black/25 hover:text-white"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Optional compact description / checklist banner under section header */}
        {showSubtitleStrip && (
          <div
            onMouseDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => {
              e.stopPropagation();
              if (!readOnly) setIsEditing(true);
            }}
            className="nodrag nowheel pointer-events-auto border-b border-white/10 bg-slate-950/65 px-3 py-1.5 backdrop-blur-sm"
          >
            {isEditing ? (
              <div className="space-y-1">
                <textarea
                  ref={textareaRef}
                  rows={3}
                  value={text}
                  disabled={readOnly}
                  onChange={(e) => updateCfg({ text: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.stopPropagation();
                      setIsEditing(false);
                    }
                  }}
                  placeholder="เขียนคำอธิบายโซนนี้ (รองรับ Markdown, - [ ] checklist, และ #9 อ้างอิงโหนด)..."
                  className={`w-full resize-none rounded-md border border-white/15 bg-black/30 p-1.5 text-xs outline-none ${theme.text}`}
                />
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => setIsEditing(false)}
                    className="rounded bg-indigo-600 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-indigo-500"
                  >
                    Done
                  </button>
                </div>
              </div>
            ) : (
              <div className={`${theme.text} max-h-28 overflow-y-auto`}>
                <StickyMarkdownView
                  text={text}
                  fontSize={fontSize}
                  canToggleCheck={!readOnly}
                  onToggleCheck={(lineIdx) => updateCfg({ text: toggleChecklistLineAt(text, lineIdx) })}
                  nodeLabelByNumber={nodeData.nodeLabelByNumber}
                  onJumpToNodeNumber={nodeData.onJumpToNodeNumber}
                />
              </div>
            )}
          </div>
        )}

        {/* Selected helper hint at bottom-right */}
        {!collapsed && selected && !readOnly && (
          <div className="pointer-events-none mt-auto flex justify-end px-3 pb-1.5">
            <span className="rounded-full border border-white/10 bg-slate-950/75 px-2 py-0.5 text-[9.5px] text-slate-300">
              Drag header to move {enclosedCount > 0 ? `${enclosedCount} node${enclosedCount > 1 ? 's' : ''}` : 'group'} · Hold <strong className="text-slate-50">Alt</strong> for frame only
            </span>
          </div>
        )}

        {renderMenuPopover()}
      </div>
    );
  }

  // =========================================================================
  // VARIANT B: FLOATING STICKY NOTE (Markdown + Interactive Checklist + Resize)
  // =========================================================================
  return (
    <div
      style={
        collapsed
          ? { width: collapsedW }
          : { width: displayW, height: displayH }
      }
      className={`relative flex flex-col rounded-xl border backdrop-blur-md shadow-xl transition-shadow ${theme.bg} ${theme.border} ${
        selected ? 'ring-2 ring-white/55' : ''
      }`}
    >
      <NodeResizer
        isVisible={selected && !readOnly && !collapsed}
        minWidth={200}
        minHeight={96}
        maxWidth={2400}
        maxHeight={1800}
        color={theme.resizerHex}
        handleClassName="!h-2.5 !w-2.5 !rounded-sm !border !border-slate-950"
        onResize={(_evt, params) => {
          setResizingSize({ w: Math.round(params.width), h: Math.round(params.height) });
        }}
        onResizeEnd={(_evt, params) => {
          setResizingSize(null);
          updateCfg({
            width: Math.max(200, Math.min(2400, Math.round(params.width))),
            height: Math.max(96, Math.min(1800, Math.round(params.height))),
          });
        }}
      />

      {/* Header */}
      <div
        className={`flex items-center justify-between gap-1.5 px-2.5 py-1.5 ${
          collapsed ? 'rounded-xl' : 'rounded-t-[11px] border-b'
        } ${theme.header}`}
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {badge !== 'none' ? (
            <span
              title={`Badge: ${badgeMeta.label}`}
              className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-wide ${badgeMeta.pillCls}`}
            >
              <BadgeIcon className="h-2.5 w-2.5" />
              {badgeMeta.shortLabel}
            </span>
          ) : (
            <StickyNote className="h-3.5 w-3.5 shrink-0 opacity-80" />
          )}
          <input
            value={cfg.title ?? nodeData.label ?? 'Note'}
            disabled={readOnly}
            onChange={(e) => updateCfg({ title: e.target.value })}
            onMouseDown={(e) => e.stopPropagation()}
            className="nodrag min-w-0 flex-1 bg-transparent text-xs font-bold outline-none placeholder:text-slate-50/40"
            placeholder="Note title..."
          />
        </div>

        <div className="nodrag flex shrink-0 items-center gap-0.5">
          {checklistStats.total > 0 && (
            <span
              title={`${checklistStats.checked} of ${checklistStats.total} checklist items completed`}
              className={`mr-0.5 inline-flex items-center gap-0.5 rounded-full border px-1.5 py-0.5 font-mono text-[9.5px] font-bold ${
                checklistStats.checked === checklistStats.total
                  ? 'border-emerald-400/50 bg-emerald-500/20 text-emerald-200'
                  : 'border-white/20 bg-black/25 text-white/85'
              }`}
            >
              <CheckSquare className="h-2.5 w-2.5" />
              {checklistStats.checked}/{checklistStats.total}
            </span>
          )}
          {pinned && (
            <button
              type="button"
              title={workflowLocked ? 'Locked' : 'Pinned — click to unlock'}
              disabled={workflowLocked}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                if (!workflowLocked) updateCfg({ pinned: false });
              }}
              className="rounded p-1 text-amber-300 hover:bg-black/25"
            >
              <Lock className="h-3 w-3" />
            </button>
          )}
          {!readOnly && !collapsed && (
            <button
              type="button"
              title={isEditing ? 'Switch to Markdown Preview (Esc)' : 'Edit Markdown (Double-click body)'}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                setIsEditing((v) => !v);
              }}
              className={`rounded p-1 transition ${
                isEditing
                  ? 'bg-indigo-500/40 text-white'
                  : 'text-white/70 hover:bg-black/25 hover:text-white'
              }`}
            >
              {isEditing ? <Eye className="h-3 w-3" /> : <Pencil className="h-3 w-3" />}
            </button>
          )}
          <button
            type="button"
            title={collapsed ? 'Expand Note' : 'Collapse Note'}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              updateCfg({ collapsed: !collapsed });
            }}
            className="rounded p-1 text-white/70 hover:bg-black/25 hover:text-white"
          >
            {collapsed ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            title="Colors, Mode, Font Size & Templates"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen((v) => !v);
            }}
            className="rounded p-1 text-white/70 hover:bg-black/25 hover:text-white"
          >
            <SlidersHorizontal className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Body (Markdown Preview or Editor) */}
      {!collapsed && (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-b-[11px]">
          {isEditing && !readOnly ? (
            <>
              {/* Mini Markdown formatting bar */}
              <div
                onMouseDown={(e) => e.stopPropagation()}
                className="nodrag flex flex-wrap items-center gap-1 border-b border-white/10 bg-black/25 px-2 py-1 text-[10px]"
              >
                <button
                  type="button"
                  onClick={() => insertSnippet('\n- [ ] ')}
                  className="rounded bg-slate-50/10 px-1.5 py-0.5 font-semibold text-slate-50/90 hover:bg-slate-50/20"
                  title="Insert interactive checklist item"
                >
                  + Checklist
                </button>
                <button
                  type="button"
                  onClick={() => insertSnippet('**bold**')}
                  className="rounded bg-slate-50/10 px-1.5 py-0.5 font-bold text-slate-50/90 hover:bg-slate-50/20"
                  title="Insert bold text"
                >
                  B
                </button>
                <button
                  type="button"
                  onClick={() => insertSnippet('`code`')}
                  className="rounded bg-slate-50/10 px-1.5 py-0.5 font-mono text-slate-50/90 hover:bg-slate-50/20"
                  title="Insert inline code"
                >
                  {`</>`}
                </button>
                <button
                  type="button"
                  onClick={() => insertSnippet('\n### ')}
                  className="rounded bg-slate-50/10 px-1.5 py-0.5 font-semibold text-slate-50/90 hover:bg-slate-50/20"
                  title="Insert heading"
                >
                  H
                </button>
                <button
                  type="button"
                  onClick={() => insertSnippet('#1')}
                  className="rounded bg-indigo-500/30 px-1.5 py-0.5 font-mono font-bold text-indigo-100 hover:bg-indigo-500/45"
                  title="Insert #N node jump reference"
                >
                  #N
                </button>
                <button
                  type="button"
                  onClick={() => setIsEditing(false)}
                  className="ml-auto rounded bg-indigo-600 px-2 py-0.5 font-semibold text-white hover:bg-indigo-500"
                >
                  Preview
                </button>
              </div>
              <textarea
                ref={textareaRef}
                value={text}
                disabled={readOnly}
                onChange={(e) => updateCfg({ text: e.target.value })}
                onMouseDown={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    setIsEditing(false);
                  }
                }}
                placeholder="รองรับ Markdown: ### หัวข้อ, **ตัวหนา**, - [ ] checklist, `code`, [ลิงก์](https://...), และ #9 กระโดดไปโหนด..."
                className={`nodrag nowheel min-h-0 w-full flex-1 resize-none bg-transparent p-2.5 leading-relaxed outline-none ${FONT_SIZE_CLS[fontSize].body} ${theme.text}`}
              />
            </>
          ) : (
            <div
              onMouseDown={(e) => {
                // Allow dragging the note if user drags blank preview area,
                // unless they interact with buttons/links/checkboxes (which call stopPropagation).
                if (e.detail >= 2 && !readOnly) {
                  e.stopPropagation();
                }
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                if (!readOnly) setIsEditing(true);
              }}
              onClick={() => {
                if (!text.trim() && !readOnly) setIsEditing(true);
              }}
              className={`nowheel min-h-0 flex-1 overflow-y-auto px-2.5 py-2 ${theme.text}`}
            >
              {text.trim() ? (
                <StickyMarkdownView
                  text={text}
                  fontSize={fontSize}
                  canToggleCheck={!readOnly}
                  onToggleCheck={(lineIdx) => updateCfg({ text: toggleChecklistLineAt(text, lineIdx) })}
                  nodeLabelByNumber={nodeData.nodeLabelByNumber}
                  onJumpToNodeNumber={nodeData.onJumpToNodeNumber}
                />
              ) : (
                <div className={`cursor-text italic opacity-55 ${FONT_SIZE_CLS[fontSize].body}`}>
                  ดับเบิลคลิกเพื่อเขียนโน้ต (รองรับ Markdown, Checklist `- [ ]`, ลิงก์, และ `#1` กระโดดหาโหนด)...
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {renderMenuPopover()}
    </div>
  );
}
