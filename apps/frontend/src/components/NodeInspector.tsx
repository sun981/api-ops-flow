import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowRightLeft,
  Blocks,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  Code2,
  Copy,
  CopyPlus,
  DatabaseZap,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileUp,
  FolderOpen,
  GripVertical,
  Loader2,
  Maximize2,
  MessageSquare,
  Minimize2,
  Paperclip,
  Pin,
  PinOff,
  Play,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { Completion } from '@codemirror/autocomplete';
import {
  describeExpressionReferences,
  generateMigrationSqlTemplate,
  isExternalizedLoopOutput,
  isValidSqlAlias,
  parseDelimitedText,
  resolveJsonTemplate,
  resolveTemplateString,
  sanitizeSqlAlias,
  validateReadOnlySqlQuery,
  type CodeNodeConfig,
  type ComponentInputConfig,
  type ComponentOutputConfig,
  type ComponentPort,
  type Connection,
  type CustomNodeDefinition,
  type CustomNodeInstanceConfig,
  type DbOperationConfig,
  type EnvType,
  type ExcelInputConfig,
  type ExportExcelConfig,
  type FieldMapperConfig,
  type FieldMapperInputPort,
  type GraphValidationIssue,
  type HttpRequestConfig,
  type IfConditionConfig,
  type LocalFileRootsConfig,
  type LoopConfig,
  type ManualFormConfig,
  type MapperTableInput,
  type MergeConfig,
  type MultipartField,
  type NodeType,
  type SetFieldsConfig,
  type SqlQueryConfig,
  type SqlQueryInputPort,
  type SqlTableInput,
  type StickyNoteConfig,
  type StickyNoteFontSize,
  type StickyNoteVariant,
  type SwitchConfig,
  type UploadedFileMeta,
  type UpstreamAnalysisResult,
  type VariableNodeGroup,
  type WaitConfig,
  type WorkflowNodeComment,
  buildJsonDisplayPreview,
  JSON_DEBUG_PREVIEW_OPTIONS,
  JSON_PREVIEW_DEFAULT_ARRAY_ITEMS,
} from '@api-ops/shared';
import { api } from '../api/client';
import { NODE_META, type NodeRuntimeBadge } from './WorkflowNodeCard';
import { NodeCommentsPanel } from './NodeCommentsPanel';
import { DRAG_EXPR_MIME, VariablePickerPopover } from './VariablePickerPopover';
import { ExpressionInput } from './ExpressionInput';
import { SyntaxEditor, type SyntaxEditorHandle } from './SyntaxEditor';
import { VirtualTable } from './VirtualTable';
import { DbOperationInspectorSection } from './DbOperationInspectorSection';
import { CodeNodeInspectorSection } from './CodeNodePanels';
import {
  STICKY_BADGES,
  STICKY_BADGE_KEYS,
  STICKY_COLORS,
  STICKY_PALETTE,
  STICKY_TEMPLATES,
} from './StickyNoteNode';

interface NodeInspectorProps {
  workflowId?: string | null;
  nodeId: string;
  nodeNumber?: number;
  nodeType: NodeType;
  label: string;
  activeEnv?: EnvType;
  disabled?: boolean;
  pinnedOutput?: unknown;
  note?: string;
  showNoteOnCanvas?: boolean;
  nodeComments?: WorkflowNodeComment[];
  openNotesToken?: number;
  canEditNote?: boolean;
  canComment?: boolean;
  canDeleteComment?: boolean;
  validationIssues?: GraphValidationIssue[];
  config: Record<string, unknown>;
  lastOutput: unknown;
  lastOutputCapped?: boolean;
  lastOutputFullBytes?: number;
  loadingFullOutput?: boolean;
  onLoadFullOutput?: () => Promise<unknown>;
  runtime?: NodeRuntimeBadge;
  connections: Connection[];
  customNodes: CustomNodeDefinition[];
  upstreamAnalysis: UpstreamAnalysisResult;
  editingComponentPorts?: { inputPorts: ComponentPort[]; outputPorts: ComponentPort[] } | null;
  mapperSourceTables?: Record<string, MapperTableInput>;
  onRemoveMapperPort?: (portId: string) => void;
  sqlSourceTables?: Record<string, SqlTableInput>;
  onRemoveSqlPort?: (portId: string) => void;
  isLocked: boolean;
  onChangeLabel: (label: string) => void;
  onChangeConfig: (config: Record<string, unknown>) => void;
  onChangeNote?: (note: string, showNoteOnCanvas: boolean) => void;
  onCommentsChanged?: () => void;
  onOpenWikiPeek?: (wikiPageId: string) => void;
  onOpenWikiPicker?: () => void;
  onSaveHttpNodeToWiki?: () => void;
  onToggleDisabled: () => void;
  onChangePinnedOutput: (pinned: unknown | undefined) => void;
  onDuplicateNode: () => void;
  onDeleteNode: () => void;
  onRunToNode: () => void;
  onRunUpstreamNode: (targetNodeId: string) => void;
  onHoverNode?: (nodeId: string | null) => void;
  onOpenMapper: () => void;
  onOpenSqlEditor?: () => void;
  onOpenCodeEditor: () => void;
  onOpenComponentSubgraph?: (customNodeId: string) => void;
  onInspectCustomNodeDef: (customNodeId: string) => void;
  onFitSectionToNodes?: () => void;
  onTestFirstRow: () => void;
  onNotify?: (message: string) => void;
  onClose: () => void;
}

const INSPECTOR_WIDTH_KEY = 'api_ops_inspector_width';
const DEFAULT_INSPECTOR_WIDTH = 440;
const MIN_INSPECTOR_WIDTH = 360;
const MAX_INSPECTOR_WIDTH = 760;

/** Max upstream field rows rendered per group before "show more" (wide objects can yield 10k+ paths). */
const UPSTREAM_FIELD_RENDER_CAP = 200;
/** Pinned JSON larger than this is not loaded into the inline editor (unpin or re-pin instead). */
const PIN_EDIT_MAX_CHARS = 5_000_000;

function formatCompactBytes(bytes?: number): string | null {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export function NodeInspector({
  workflowId = null,
  nodeId,
  nodeNumber,
  nodeType,
  label,
  activeEnv = 'DEV',
  disabled,
  pinnedOutput,
  note = '',
  showNoteOnCanvas = false,
  nodeComments = [],
  openNotesToken = 0,
  canEditNote = true,
  canComment = true,
  canDeleteComment = true,
  validationIssues = [],
  config,
  lastOutput,
  lastOutputCapped = false,
  lastOutputFullBytes,
  loadingFullOutput = false,
  onLoadFullOutput,
  runtime,
  connections,
  customNodes,
  upstreamAnalysis,
  editingComponentPorts,
  mapperSourceTables = {},
  onRemoveMapperPort,
  sqlSourceTables = {},
  onRemoveSqlPort,
  isLocked,
  onChangeLabel,
  onChangeConfig,
  onChangeNote,
  onCommentsChanged,
  onOpenWikiPeek,
  onOpenWikiPicker,
  onSaveHttpNodeToWiki,
  onToggleDisabled,
  onChangePinnedOutput,
  onDuplicateNode,
  onDeleteNode,
  onRunToNode,
  onRunUpstreamNode,
  onHoverNode,
  onOpenMapper,
  onOpenSqlEditor,
  onOpenCodeEditor,
  onOpenComponentSubgraph,
  onInspectCustomNodeDef,
  onFitSectionToNodes,
  onTestFirstRow,
  onNotify,
  onClose,
}: NodeInspectorProps) {
  const [tab, setTab] = useState<'config' | 'input' | 'output' | 'notes'>('config');

  useEffect(() => {
    if (openNotesToken > 0) {
      setTab('notes');
    }
  }, [openNotesToken]);
  const [expandedModal, setExpandedModal] = useState(false);
  const [inspectorWidth, setInspectorWidth] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem(INSPECTOR_WIDTH_KEY));
      if (Number.isFinite(saved) && saved >= MIN_INSPECTOR_WIDTH && saved <= MAX_INSPECTOR_WIDTH) {
        return saved;
      }
    } catch {
      // ignore storage errors
    }
    return DEFAULT_INSPECTOR_WIDTH;
  });
  const [resizingSidebar, setResizingSidebar] = useState(false);

  const startSidebarResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = inspectorWidth;
    setResizingSidebar(true);

    const onMove = (ev: MouseEvent) => {
      const next = Math.min(
        MAX_INSPECTOR_WIDTH,
        Math.max(MIN_INSPECTOR_WIDTH, startWidth + (startX - ev.clientX))
      );
      setInspectorWidth(next);
    };
    const onUp = (ev: MouseEvent) => {
      const finalWidth = Math.min(
        MAX_INSPECTOR_WIDTH,
        Math.max(MIN_INSPECTOR_WIDTH, startWidth + (startX - ev.clientX))
      );
      setInspectorWidth(finalWidth);
      setResizingSidebar(false);
      try {
        localStorage.setItem(INSPECTOR_WIDTH_KEY, String(Math.round(finalWidth)));
      } catch {
        // ignore storage errors
      }
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [copiedId, setCopiedId] = useState(false);
  const [copiedExpr, setCopiedExpr] = useState<string | null>(null);
  const [collapsedInputGroups, setCollapsedInputGroups] = useState<Record<string, boolean>>({});
  const [upstreamSearch, setUpstreamSearch] = useState('');
  const [upstreamFilterId, setUpstreamFilterId] = useState<string | null>(null);
  const [jsonDragOver, setJsonDragOver] = useState(false);
  const [editingPin, setEditingPin] = useState(false);
  const [pinDraftJson, setPinDraftJson] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [uploadedFiles, setUploadedFiles] = useState<UploadedFileMeta[]>([]);
  const [uploadingFieldIdx, setUploadingFieldIdx] = useState<number | null>(null);
  const [localRootsCfg, setLocalRootsCfg] = useState<LocalFileRootsConfig | null>(null);
  const [newLocalRootInput, setNewLocalRootInput] = useState('');
  const [savingLocalRoots, setSavingLocalRoots] = useState(false);
  const [localRootsError, setLocalRootsError] = useState<string | null>(null);
  const [localCheckState, setLocalCheckState] = useState<
    Record<
      number,
      {
        checking: boolean;
        ok?: boolean;
        exists?: boolean;
        resolvedPath?: string;
        sizeBytes?: number;
        mimeType?: string;
        error?: string;
      }
    >
  >({});
  const lastUploadedFileRef = useRef<File | null>(null);
  const jsonEditorRef = useRef<SyntaxEditorHandle | null>(null);

  const isMultipartHttp =
    nodeType === 'http_request' &&
    (config as Partial<HttpRequestConfig>).bodyMode === 'multipart';

  useEffect(() => {
    if (!isMultipartHttp) return;
    void api
      .listUploadedFiles(100)
      .then(setUploadedFiles)
      .catch(() => {});
    void api
      .getLocalFileRoots()
      .then(setLocalRootsCfg)
      .catch(() => {});
  }, [isMultipartHttp, nodeId]);

  const meta = NODE_META[nodeType];
  const Icon = meta.icon;

  // Close 3-pane modal with Escape
  useEffect(() => {
    if (!expandedModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExpandedModal(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [expandedModal]);

  // Reset upstream filter & pin editor when switching selected node
  useEffect(() => {
    setUpstreamFilterId(null);
    setUpstreamSearch('');
    setEditingPin(false);
    setPinError(null);
  }, [nodeId]);

  // Allow excel_input upload even when Run-Only lock is enabled (operators upload new Excel!)
  const configReadOnly = isLocked && nodeType !== 'excel_input' && nodeType !== 'manual_form';

  const jsonCompletions = useMemo<Completion[]>(() => {
    return upstreamAnalysis.flatSuggestions.map((s) => ({
      label: s.expression,
      type: 'variable',
      detail: `${s.sourceNodeLabel ?? 'Upstream'} · ${s.samplePreview}`,
    }));
  }, [upstreamAnalysis.flatSuggestions]);

  const handleCopyExpr = (expr: string) => {
    void navigator.clipboard?.writeText(expr);
    setCopiedExpr(expr);
    onNotify?.(`Copied ${expr}`);
    setTimeout(() => setCopiedExpr((cur) => (cur === expr ? null : cur)), 1400);
  };

  const handleExcelFile = async (file: File, sheet?: string) => {
    setUploading(true);
    setUploadError(null);
    lastUploadedFileRef.current = file;
    try {
      const parsed = await api.parseSpreadsheet(file, sheet);
      onChangeConfig({
        ...config,
        fileName: parsed.fileName,
        sheets: parsed.sheets,
        sheetName: parsed.sheetName,
        columns: parsed.columns,
        rows: parsed.rows,
        hasHeader: true,
      });
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
    }
  };

  const handlePasteTable = () => {
    const parsed = parseDelimitedText(pasteText, { preferTab: true });
    if (parsed.columns.length === 0 || parsed.rows.length === 0) return;
    onChangeConfig({
      ...config,
      fileName: 'pasted-table',
      sheets: ['Pasted'],
      sheetName: 'Pasted',
      columns: parsed.columns,
      rows: parsed.rows,
    });
    setShowPasteBox(false);
    setPasteText('');
  };

  const renderGroupIcon = (group: VariableNodeGroup) => {
    if (group.nodeType === 'input_scope') {
      return (
        <div className="flex h-5 w-5 shrink-0 items-center justify-center rounded border border-cyan-500/40 bg-cyan-500/15 text-cyan-300">
          <ArrowDownToLine className="h-3 w-3" />
        </div>
      );
    }
    const m = NODE_META[group.nodeType];
    const GIcon = m.icon;
    return (
      <div className={`flex h-5 w-5 shrink-0 items-center justify-center rounded border ${m.badgeBg}`}>
        <GIcon className="h-3 w-3" />
      </div>
    );
  };

  const filteredUpstreamGroups = useMemo(() => {
    const q = upstreamSearch.trim().toLowerCase();
    return upstreamAnalysis.groups
      .filter((g) => !upstreamFilterId || g.id === upstreamFilterId)
      .map((g) => {
        if (!q) return g;
        const groupMatch =
          g.title.toLowerCase().includes(q) ||
          (g.nodeNumber !== undefined && `#${g.nodeNumber}`.includes(q));
        const matchingSugs = groupMatch
          ? g.suggestions
          : g.suggestions.filter(
              (s) =>
                (s.fieldPath ?? s.path).toLowerCase().includes(q) ||
                s.samplePreview.toLowerCase().includes(q)
            );
        return { ...g, suggestions: matchingSugs };
      })
      .filter((g) => g.suggestions.length > 0);
  }, [upstreamAnalysis.groups, upstreamFilterId, upstreamSearch]);

  // Large outputs (tens of thousands of rows) would freeze the DOM if pretty-printed in full,
  // so the Output tab renders a bounded preview; the full JSON is fetched lazily on demand.
  const displayedOutputValue = pinnedOutput !== undefined ? pinnedOutput : lastOutput;
  const isDisplayedOutputCapped =
    pinnedOutput === undefined &&
    (lastOutputCapped || isExternalizedLoopOutput(displayedOutputValue));
  const [downloadingFullOutput, setDownloadingFullOutput] = useState(false);
  const outputDisplayPreview = useMemo(
    () =>
      displayedOutputValue !== undefined && displayedOutputValue !== null
        ? buildJsonDisplayPreview(displayedOutputValue)
        : null,
    [displayedOutputValue]
  );

  const handleDownloadFullOutput = async () => {
    if (displayedOutputValue === undefined || displayedOutputValue === null) return;
    let valueToDownload: unknown = displayedOutputValue;
    if (isDisplayedOutputCapped && onLoadFullOutput) {
      setDownloadingFullOutput(true);
      try {
        valueToDownload = await onLoadFullOutput();
      } catch {
        setDownloadingFullOutput(false);
        return;
      }
      setDownloadingFullOutput(false);
    }
    const blob = new Blob([JSON.stringify(valueToDownload, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeLabel = (label || nodeId).replace(/[^\w.-]+/g, '_').slice(0, 60);
    a.href = url;
    a.download = `${safeLabel || 'node'}-output.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const [upstreamRenderLimits, setUpstreamRenderLimits] = useState<Record<string, number>>({});

  // ------------------------------------------------------------------
  // Panel 1: Upstream Input Explorer (Draggable + Click-to-Copy)
  // ------------------------------------------------------------------
  const renderUpstreamPanel = (inModal = false) => (
    <div className="space-y-3">
      {/* Chain Breadcrumb */}
      {upstreamAnalysis.chainPath.length > 0 && (
        <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-2.5">
          <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Data Flow Chain
          </div>
          <div className="flex flex-wrap items-center gap-1 text-[11px]">
            {upstreamAnalysis.chainPath.map((step, idx) => (
              <span key={step.id} className="inline-flex items-center gap-1">
                {idx > 0 && <span className="text-slate-600">→</span>}
                <button
                  type="button"
                  onMouseEnter={() => onHoverNode?.(step.id)}
                  onMouseLeave={() => onHoverNode?.(null)}
                  onClick={() => {
                    const g = upstreamAnalysis.groups.find(
                      (gr) => gr.nodeId === step.id && gr.kind !== 'input'
                    );
                    if (g) setUpstreamFilterId((cur) => (cur === g.id ? null : g.id));
                  }}
                  title={`#${step.nodeNumber} ${step.label} (${step.id}) — click to filter`}
                  className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium transition ${
                    step.hasLiveData
                      ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                      : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500'
                  }`}
                >
                  <span className="font-mono font-bold opacity-80">#{step.nodeNumber}</span>
                  <span>{step.label}</span>
                </button>
              </span>
            ))}
            <span className="text-slate-600">→</span>
            <span className="inline-flex items-center gap-1 rounded-md border border-indigo-500/50 bg-indigo-500/20 px-1.5 py-0.5 text-[10px] font-bold text-indigo-200">
              {nodeNumber !== undefined && <span className="font-mono">#{nodeNumber}</span>}
              <span>{label}</span>
            </span>
          </div>
        </div>
      )}

      {upstreamAnalysis.groups.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-700 p-6 text-center text-slate-400">
          <div className="mb-1 font-semibold text-slate-200">ยังไม่มีโหนดต้นน้ำเชื่อมต่อเข้ามา</div>
          <div className="text-[11px] text-slate-500">
            ต่อเส้นจากโหนดก่อนหน้า (เช่น #1 → #2 → โหนดนี้) เพื่อดูข้อมูลและลากฟิลด์มาวางที่นี่
          </div>
        </div>
      ) : (
        <>
          {/* Search + Node filter chips */}
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 focus-within:border-indigo-500">
              <Search className="h-3.5 w-3.5 text-slate-400" />
              <input
                value={upstreamSearch}
                onChange={(e) => setUpstreamSearch(e.target.value)}
                placeholder="ค้นหาฟิลด์หรือโหนด (#1, email, id)..."
                className="w-full bg-transparent text-[11px] text-slate-100 outline-none placeholder:text-slate-500"
              />
              {upstreamSearch && (
                <button
                  type="button"
                  onClick={() => setUpstreamSearch('')}
                  className="text-[10px] text-slate-500 hover:text-slate-300"
                >
                  Clear
                </button>
              )}
            </div>

            {upstreamAnalysis.groups.length > 1 && (
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  onClick={() => setUpstreamFilterId(null)}
                  className={`rounded-md border px-2 py-0.5 text-[10px] font-medium transition ${
                    upstreamFilterId === null
                      ? 'border-indigo-500/60 bg-indigo-500/20 text-indigo-200'
                      : 'border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  All ({upstreamAnalysis.groups.length})
                </button>
                {upstreamAnalysis.groups.map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    onMouseEnter={() => {
                      if (g.nodeId) onHoverNode?.(g.nodeId);
                    }}
                    onMouseLeave={() => onHoverNode?.(null)}
                    onClick={() =>
                      setUpstreamFilterId((cur) => (cur === g.id ? null : g.id))
                    }
                    className={`inline-flex max-w-[140px] items-center gap-1 truncate rounded-md border px-1.5 py-0.5 text-[10px] font-medium transition ${
                      upstreamFilterId === g.id
                        ? 'border-cyan-500/60 bg-cyan-500/20 text-cyan-200'
                        : 'border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {g.kind === 'input'
                      ? '⚡ Input'
                      : g.kind === 'loop'
                        ? '🔁 Loop'
                        : g.nodeNumber !== undefined
                          ? `#${g.nodeNumber} ${g.title}`
                          : g.title}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="text-[11px] text-slate-400">
            {inModal ? (
              <>
                <strong className="text-cyan-300">ลากฟิลด์</strong> ไปวางในช่องตั้งค่าตรงกลางได้ทันที หรือคลิกเพื่อคัดลอก
              </>
            ) : (
              <>
                คลิกเพื่อคัดลอก หรือกด <strong className="text-indigo-300">⤢ Expand</strong> เพื่อลากวางแบบ 3 ช่อง (n8n)
              </>
            )}
          </div>

          {filteredUpstreamGroups.map((group) => {
            const isCollapsed = !upstreamSearch.trim() && Boolean(collapsedInputGroups[group.id]);
            return (
              <div
                key={group.id}
                onMouseEnter={() => {
                  if (group.nodeId) onHoverNode?.(group.nodeId);
                }}
                onMouseLeave={() => onHoverNode?.(null)}
                className="overflow-hidden rounded-xl border border-slate-800 bg-slate-950/70"
              >
                <div
                  onClick={() =>
                    setCollapsedInputGroups((prev) => ({
                      ...prev,
                      [group.id]: !prev[group.id],
                    }))
                  }
                  className="flex cursor-pointer items-center justify-between gap-2 bg-slate-900/90 px-2.5 py-2 hover:bg-slate-800/70"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {isCollapsed ? (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                    )}
                    {renderGroupIcon(group)}
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        {group.nodeNumber !== undefined && (
                          <span className="shrink-0 rounded bg-slate-800 px-1 py-0.2 font-mono text-[9.5px] font-bold text-indigo-300">
                            #{group.nodeNumber}
                          </span>
                        )}
                        <span className="truncate text-[11px] font-semibold text-slate-100">
                          {group.title}
                        </span>
                        {group.hasLiveData && (
                          <span
                            title="Live output loaded"
                            className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400"
                          />
                        )}
                      </div>
                      {group.subtitle && (
                        <div className="truncate font-mono text-[9.5px] text-slate-500">
                          {group.subtitle}
                        </div>
                      )}
                    </div>
                  </div>

                  {!group.hasLiveData && group.nodeId && group.kind === 'upstream_node' && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRunUpstreamNode(group.nodeId!);
                      }}
                      title={`Run up to "${group.title}"`}
                      className="inline-flex shrink-0 items-center gap-0.5 rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300 hover:bg-emerald-500/25"
                    >
                      <Play className="h-2.5 w-2.5" /> Run
                    </button>
                  )}
                </div>

                {!isCollapsed && (
                  <div className="divide-y divide-slate-800/40 p-1.5">
                    {group.suggestions
                      .slice(0, upstreamRenderLimits[group.id] ?? UPSTREAM_FIELD_RENDER_CAP)
                      .map((s) => (
                      <div
                        key={s.path}
                        draggable
                        onDragStart={(e) => {
                          e.dataTransfer.setData(DRAG_EXPR_MIME, s.expression);
                          e.dataTransfer.setData('text/plain', s.expression);
                          e.dataTransfer.effectAllowed = 'copy';
                        }}
                        onClick={() => handleCopyExpr(s.expression)}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            handleCopyExpr(s.expression);
                          }
                        }}
                        title={`Drag into config field or click to copy ${s.expression}`}
                        className="group flex w-full cursor-grab items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition hover:bg-indigo-500/15 active:cursor-grabbing"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-1.5">
                          <GripVertical className="h-3 w-3 shrink-0 text-slate-600 group-hover:text-cyan-400" />
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-mono text-[11px] font-medium text-indigo-200 group-hover:text-slate-50">
                              {s.fieldPath || s.path}
                            </div>
                            <div className="truncate text-[10px] text-emerald-300/90">
                              {s.samplePreview}
                            </div>
                          </div>
                        </div>
                        <span className="shrink-0 rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[9px] text-slate-400">
                          {copiedExpr === s.expression ? 'Copied!' : s.expression}
                        </span>
                      </div>
                    ))}
                    {group.suggestions.length >
                      (upstreamRenderLimits[group.id] ?? UPSTREAM_FIELD_RENDER_CAP) && (
                      <button
                        type="button"
                        onClick={() =>
                          setUpstreamRenderLimits((prev) => ({
                            ...prev,
                            [group.id]:
                              (prev[group.id] ?? UPSTREAM_FIELD_RENDER_CAP) + UPSTREAM_FIELD_RENDER_CAP,
                          }))
                        }
                        className="w-full px-2 py-1.5 text-center text-[10px] text-indigo-300 hover:text-indigo-200"
                      >
                        แสดงเพิ่ม (
                        {(
                          group.suggestions.length -
                          (upstreamRenderLimits[group.id] ?? UPSTREAM_FIELD_RENDER_CAP)
                        ).toLocaleString()}{' '}
                        field ที่เหลือ — หรือพิมพ์ค้นหาด้านบน)
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </>
      )}
    </div>
  );

  // ------------------------------------------------------------------
  // Panel 2: Output Panel (with 📌 Pin Sample Data)
  // ------------------------------------------------------------------
  const renderOutputPanel = () => {
    const displayedOutput = pinnedOutput !== undefined ? pinnedOutput : lastOutput;
    const isPinned = pinnedOutput !== undefined;

    return (
      <div className="space-y-3">
        {/* Pin Sample Data Controls */}
        <div
          className={`rounded-xl border p-2.5 ${
            isPinned
              ? 'border-amber-500/50 bg-amber-950/35'
              : 'border-slate-800 bg-slate-950/70'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold">
              <Pin className={`h-3.5 w-3.5 ${isPinned ? 'text-amber-400' : 'text-slate-400'}`} />
              <span className={isPinned ? 'text-amber-200' : 'text-slate-300'}>
                {isPinned ? 'Pinned Sample Data (DEV/UAT)' : 'Pin Sample Data'}
              </span>
            </div>
            {!isLocked && (
              <div className="flex items-center gap-1">
                {isPinned ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        if (!editingPin) {
                          const draft = JSON.stringify(pinnedOutput, null, 2);
                          if (draft.length > PIN_EDIT_MAX_CHARS) {
                            onNotify?.(
                              `Pinned data is too large to edit inline (${(draft.length / 1e6).toFixed(1)} MB). Unpin and pin a smaller output instead.`
                            );
                            return;
                          }
                          setPinDraftJson(draft);
                        }
                        setPinError(null);
                        setEditingPin((v) => !v);
                      }}
                      className="rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-200 hover:bg-amber-500/25"
                    >
                      {editingPin ? 'Cancel' : 'Edit JSON'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onChangePinnedOutput(undefined);
                        setEditingPin(false);
                        onNotify?.('Unpinned sample data');
                      }}
                      className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300 hover:text-rose-300"
                    >
                      <PinOff className="h-3 w-3" /> Unpin
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      const seed = lastOutput !== undefined && lastOutput !== null ? lastOutput : { sample: true };
                      if (lastOutput !== undefined && lastOutput !== null) {
                        onChangePinnedOutput(seed);
                        onNotify?.('Pinned current output for DEV/UAT testing');
                      } else {
                        setPinDraftJson(JSON.stringify(seed, null, 2));
                        setPinError(null);
                        setEditingPin(true);
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-200 hover:bg-amber-500/25"
                  >
                    <Pin className="h-3 w-3" />
                    {lastOutput !== undefined && lastOutput !== null ? 'Pin Current Output' : 'Pin Custom JSON'}
                  </button>
                )}
              </div>
            )}
          </div>
          <p className="mt-1 text-[10px] text-slate-400">
            {isPinned
              ? 'โหนดนี้จะใช้ข้อมูลที่ Pin ไว้แทนการยิงจริงบน DEV/UAT (ระบบจะข้าม Pin อัตโนมัติเมื่อรัน PROD เพื่อความปลอดภัย)'
              : 'Pin ผลลัพธ์ไว้เพื่อออกแบบโหนดถัดไปโดยไม่ต้องยิง API ต้นน้ำซ้ำทุกครั้ง'}
          </p>

          {editingPin && (
            <div className="mt-2.5 space-y-2">
              <SyntaxEditor
                value={pinDraftJson}
                onChange={setPinDraftJson}
                language="json"
                height="180px"
              />
              {pinError && <div className="text-[10px] text-rose-400">{pinError}</div>}
              <div className="flex justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => setEditingPin(false)}
                  className="rounded border border-slate-700 px-2 py-1 text-[10px] text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    try {
                      const parsed = JSON.parse(pinDraftJson);
                      onChangePinnedOutput(parsed);
                      setEditingPin(false);
                      setPinError(null);
                      onNotify?.('Saved pinned sample data');
                    } catch (err) {
                      setPinError(err instanceof Error ? err.message : 'Invalid JSON');
                    }
                  }}
                  className="rounded bg-amber-600 px-2.5 py-1 text-[10px] font-bold text-white hover:bg-amber-500"
                >
                  Save Pinned Data
                </button>
              </div>
            </div>
          )}
        </div>

        {runtime?.status === 'failed' && (
          <div className="space-y-2 rounded-xl border border-rose-500/45 bg-rose-950/35 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-rose-300">
                <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
                Execution Error
                {(() => {
                  const m = (runtime.error ?? '').match(/\(line\s+(\d+)\)/i);
                  return m ? (
                    <span className="rounded border border-rose-500/40 bg-rose-500/20 px-1.5 py-0.5 font-mono text-[10px] text-rose-200">
                      บรรทัดที่ {m[1]}
                    </span>
                  ) : null;
                })()}
              </div>
              <div className="flex items-center gap-2 text-[10px] text-rose-300/80">
                {runtime.durationMs !== undefined && (
                  <span className="font-mono">{runtime.durationMs}ms</span>
                )}
                <button
                  type="button"
                  onClick={onRunToNode}
                  className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 font-semibold text-rose-200 hover:bg-rose-500/25"
                >
                  <Play className="h-2.5 w-2.5" /> Run again
                </button>
              </div>
            </div>
            <pre className="max-h-60 overflow-auto whitespace-pre-wrap rounded-lg border border-rose-500/25 bg-slate-950/80 p-2.5 font-mono text-[11px] leading-relaxed text-rose-200">
              {runtime.error || 'Node execution failed'}
            </pre>
          </div>
        )}

        {displayedOutput !== undefined && displayedOutput !== null && outputDisplayPreview ? (
          <div className="space-y-1.5">
            {runtime?.status === 'failed' && pinnedOutput === undefined && (
              <div className="rounded-lg border border-amber-500/30 bg-amber-950/25 px-2.5 py-1.5 text-[10px] text-amber-200">
                ข้อมูลด้านล่างเป็น Output จากรอบก่อนหน้า (รอบล่าสุดเกิด Error ด้านบน)
              </div>
            )}
            {isDisplayedOutputCapped && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-500/35 bg-sky-950/30 px-2.5 py-1.5 text-[10px] text-sky-200">
                <span>
                  โหลดเฉพาะ Preview แบบย่อเพื่อความเร็ว
                  {isExternalizedLoopOutput(displayedOutputValue)
                    ? ` (ทั้งหมด ${displayedOutputValue._totalItems.toLocaleString()} รายการ)`
                    : formatCompactBytes(lastOutputFullBytes)
                      ? ` (ขนาดเต็ม ${formatCompactBytes(lastOutputFullBytes)})`
                      : ''}
                </span>
                {onLoadFullOutput && (
                  <button
                    type="button"
                    disabled={loadingFullOutput || downloadingFullOutput}
                    onClick={() => void onLoadFullOutput().catch(() => undefined)}
                    className="inline-flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold text-sky-100 hover:bg-sky-500/25 disabled:opacity-50"
                  >
                    {loadingFullOutput ? (
                      <>
                        <Loader2 className="h-3 w-3 animate-spin" /> Loading…
                      </>
                    ) : (
                      'Load Full Output'
                    )}
                  </button>
                )}
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2 text-[10px]">
              <span
                className={
                  outputDisplayPreview.truncated || isDisplayedOutputCapped
                    ? 'text-amber-300'
                    : 'text-slate-500'
                }
              >
                {outputDisplayPreview.truncated
                  ? `แสดงบางส่วน${
                      outputDisplayPreview.rootItemCount !== null
                        ? ` (${Math.min(JSON_PREVIEW_DEFAULT_ARRAY_ITEMS, outputDisplayPreview.rootItemCount).toLocaleString()} จาก ${outputDisplayPreview.rootItemCount.toLocaleString()} รายการ)`
                        : outputDisplayPreview.hiddenArrayItems > 0
                          ? ` (ซ่อนไว้ ${outputDisplayPreview.hiddenArrayItems.toLocaleString()} รายการ)`
                          : ''
                    } เพื่อไม่ให้หน้าค้าง — ดาวน์โหลดเพื่อดูทั้งหมด`
                  : isDisplayedOutputCapped
                    ? 'Preview ถูกจำกัดขนาด — กด Full JSON เพื่อดาวน์โหลดข้อมูลเต็ม'
                    : outputDisplayPreview.rootItemCount !== null
                      ? `${outputDisplayPreview.rootItemCount.toLocaleString()} รายการ`
                      : ''}
              </span>
              <button
                type="button"
                disabled={downloadingFullOutput || loadingFullOutput}
                onClick={() => void handleDownloadFullOutput()}
                title="Download the full output as JSON"
                className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300 hover:text-slate-50 disabled:opacity-50"
              >
                {downloadingFullOutput ? (
                  <>
                    <Loader2 className="h-3 w-3 animate-spin" /> Fetching…
                  </>
                ) : (
                  <>
                    <Download className="h-3 w-3" /> Full JSON
                  </>
                )}
              </button>
            </div>
            <pre className="max-h-[70vh] overflow-auto rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] text-emerald-300">
              {outputDisplayPreview.text}
            </pre>
          </div>
        ) : runtime?.status === 'failed' ? null : (
          <div className="space-y-3 rounded-xl border border-dashed border-slate-700 p-6 text-center text-slate-500">
            <div>
              ยังไม่มีข้อมูลผลรัน กด <strong className="text-indigo-300">Run here</strong> เพื่อดู Output จริงของโหนดนี้
            </div>
            <button
              type="button"
              onClick={onRunToNode}
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-3 py-1.5 text-xs font-semibold text-indigo-200 hover:bg-indigo-500/25"
            >
              <Play className="h-3.5 w-3.5" />
              Run up to #{nodeNumber ?? '?'} {label}
            </button>
          </div>
        )}
      </div>
    );
  };

  // ------------------------------------------------------------------
  // Panel 3: Node Configuration Panel
  // ------------------------------------------------------------------
  const renderConfigPanel = () => (
    <div className="space-y-4">
      {/* Node-Specific Pre-Flight Validation Issues */}
      {validationIssues.length > 0 && (
        <div className="space-y-1 rounded-xl border border-rose-500/40 bg-rose-950/40 p-2.5 text-[11px]">
          <div className="flex items-center gap-1.5 font-bold text-rose-300">
            <AlertTriangle className="h-3.5 w-3.5" />
            Pre-Flight Validation ({validationIssues.length})
          </div>
          {validationIssues.map((iss, idx) => (
            <div
              key={`${iss.code}_${idx}`}
              className={iss.severity === 'error' ? 'text-rose-200' : 'text-amber-200'}
            >
              • {iss.message}
            </div>
          ))}
        </div>
      )}

      {/* Muted Notice */}
      {disabled && (
        <div className="flex items-center justify-between rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-[11px] text-slate-300">
          <span className="inline-flex items-center gap-1.5">
            <EyeOff className="h-3.5 w-3.5 text-amber-400" />
            Node is <strong>Muted</strong> — skipped during execution (passes input through).
          </span>
          {!isLocked && (
            <button
              type="button"
              onClick={onToggleDisabled}
              className="rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[10px] text-slate-200 hover:bg-slate-700"
            >
              Unmute
            </button>
          )}
        </div>
      )}

      {/* Common Label */}
      <div>
        <label className="mb-1 block text-[11px] font-medium text-slate-400">Node Label</label>
        <input
          value={label}
          disabled={isLocked}
          onChange={(e) => onChangeLabel(e.target.value)}
          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-indigo-500 disabled:opacity-60"
        />
      </div>

      {/* 1. EXCEL INPUT */}
      {nodeType === 'excel_input' && (() => {
        const cfg = config as unknown as ExcelInputConfig;
        const columns = cfg.columns ?? [];
        const rows = cfg.rows ?? [];

        return (
          <div className="space-y-3">
            <div className="flex gap-2">
              <label className="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-2 font-medium text-emerald-200 transition hover:bg-emerald-500/25">
                <FileUp className="h-3.5 w-3.5" />
                {uploading ? 'Parsing...' : 'Upload .xlsx / .csv'}
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv,.tsv"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleExcelFile(file);
                    e.target.value = '';
                  }}
                />
              </label>
              <button
                type="button"
                onClick={() => setShowPasteBox((v) => !v)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-2 text-slate-200 hover:bg-slate-700"
              >
                <ClipboardPaste className="h-3.5 w-3.5" />
                Paste
              </button>
            </div>

            {uploadError && (
              <div className="rounded-lg bg-rose-950/60 px-2.5 py-1.5 text-rose-300">
                {uploadError}
              </div>
            )}

            {showPasteBox && (
              <div className="space-y-2 rounded-xl border border-slate-700 bg-slate-950 p-2.5">
                <textarea
                  rows={5}
                  value={pasteText}
                  onChange={(e) => setPasteText(e.target.value)}
                  placeholder="วางตารางที่ Copy จาก Excel ที่นี่ (บรรทัดแรกเป็นชื่อคอลัมน์)..."
                  className="w-full rounded border border-slate-800 bg-slate-900 p-2 font-mono text-[11px] text-slate-100 outline-none"
                />
                <button
                  type="button"
                  onClick={handlePasteTable}
                  className="w-full rounded-lg bg-emerald-600 py-1.5 font-semibold text-white hover:bg-emerald-500"
                >
                  Load Pasted Table
                </button>
              </div>
            )}

            {(cfg.sheets?.length ?? 0) > 1 && lastUploadedFileRef.current && (
              <div>
                <label className="mb-1 block text-[11px] text-slate-400">Select Sheet</label>
                <select
                  value={cfg.sheetName ?? ''}
                  onChange={(e) => {
                    if (lastUploadedFileRef.current) {
                      void handleExcelFile(lastUploadedFileRef.current, e.target.value);
                    }
                  }}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-slate-100"
                >
                  {cfg.sheets.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>
                File: <strong className="text-slate-200">{cfg.fileName || 'None'}</strong> ({rows.length} rows)
              </span>
              {columns.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const emptyRow: Record<string, unknown> = {};
                    columns.forEach((c) => {
                      emptyRow[c] = '';
                    });
                    onChangeConfig({ ...cfg, rows: [...rows, emptyRow] });
                  }}
                  className="inline-flex items-center gap-0.5 text-emerald-400 hover:text-emerald-300"
                >
                  <Plus className="h-3 w-3" /> Add Row
                </button>
              )}
            </div>

            {columns.length > 0 && (() => {
              const excelHeader = (
                <thead className="sticky top-0 z-10 bg-slate-900 text-slate-400">
                  <tr>
                    <th className="border-b border-slate-800 px-2 py-1 text-left">#</th>
                    {columns.map((col) => (
                      <th key={col} className="border-b border-slate-800 px-2 py-1 text-left whitespace-nowrap">
                        {col}
                      </th>
                    ))}
                    <th className="border-b border-slate-800 px-1 py-1" />
                  </tr>
                </thead>
              );
              const renderExcelRow = (row: Record<string, unknown>, rIdx: number) => (
                <tr key={rIdx} className="border-b border-slate-800/60 hover:bg-slate-900/60">
                  <td className="px-2 py-1 font-mono text-slate-500">{rIdx + 1}</td>
                  {columns.map((col) => (
                    <td key={col} className="px-1 py-0.5">
                      <input
                        value={String(row[col] ?? '')}
                        title={String(row[col] ?? '')}
                        onChange={(e) => {
                          const nextRows = rows.map((r, i) =>
                            i === rIdx ? { ...r, [col]: e.target.value } : r
                          );
                          onChangeConfig({ ...cfg, rows: nextRows });
                        }}
                        className="w-28 rounded bg-transparent px-1.5 py-0.5 text-slate-100 outline-none focus:bg-slate-800 focus:ring-1 focus:ring-indigo-500"
                      />
                    </td>
                  ))}
                  <td className="px-1 py-0.5">
                    <button
                      type="button"
                      onClick={() =>
                        onChangeConfig({
                          ...cfg,
                          rows: rows.filter((_, i) => i !== rIdx),
                        })
                      }
                      className="text-slate-600 hover:text-rose-400"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </td>
                </tr>
              );

              return rows.length > 50 ? (
                <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-950">
                  <div className="border-b border-slate-800 bg-slate-900/60 px-2.5 py-1 text-[10px] text-emerald-300">
                    ⚡ Virtualized Grid active ({rows.length.toLocaleString()} rows)
                  </div>
                  <VirtualTable
                    items={rows}
                    rowHeight={30}
                    maxHeight={280}
                    colSpan={columns.length + 2}
                    header={excelHeader}
                    renderRow={(row, idx) => renderExcelRow(row, idx)}
                    tableClassName="w-full border-collapse text-[11px]"
                  />
                </div>
              ) : (
                <div className="max-h-72 overflow-auto rounded-xl border border-slate-800 bg-slate-950">
                  <table className="w-full border-collapse text-[11px]">
                    {excelHeader}
                    <tbody>{rows.map((row, rIdx) => renderExcelRow(row, rIdx))}</tbody>
                  </table>
                </div>
              );
            })()}
          </div>
        );
      })()}

      {/* 2. MANUAL FORM INPUT */}
      {nodeType === 'manual_form' && (() => {
        const cfg = config as unknown as ManualFormConfig;
        const fields = cfg.fields ?? [];
        return (
          <div className="space-y-3">
            <div className="flex rounded-lg border border-slate-700 bg-slate-950 p-0.5">
              {(['form', 'json'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => onChangeConfig({ ...cfg, mode: m })}
                  className={`flex-1 rounded-md py-1 text-xs font-medium capitalize ${
                    cfg.mode === m ? 'bg-teal-600 text-white' : 'text-slate-400'
                  }`}
                >
                  {m === 'form' ? 'Form Fields' : 'Raw JSON'}
                </button>
              ))}
            </div>

            {cfg.mode === 'json' ? (
              <SyntaxEditor
                value={cfg.rawJson ?? '{}'}
                onChange={(next) => onChangeConfig({ ...cfg, rawJson: next })}
                language="json"
                height="220px"
              />
            ) : (
              <div className="space-y-2">
                {fields.map((f, idx) => (
                  <div key={idx} className="space-y-1 rounded-lg border border-slate-800 bg-slate-950 p-2">
                    <div className="flex items-center gap-1.5">
                      <input
                        value={f.name}
                        disabled={isLocked}
                        onChange={(e) =>
                          onChangeConfig({
                            ...cfg,
                            fields: fields.map((it, i) =>
                              i === idx ? { ...it, name: e.target.value } : it
                            ),
                          })
                        }
                        placeholder="Field name (e.g. email)"
                        className="flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[11px] text-slate-100"
                      />
                      <select
                        value={f.type}
                        disabled={isLocked}
                        onChange={(e) =>
                          onChangeConfig({
                            ...cfg,
                            fields: fields.map((it, i) =>
                              i === idx
                                ? { ...it, type: e.target.value as 'string' | 'number' | 'boolean' }
                                : it
                            ),
                          })
                        }
                        className="rounded border border-slate-700 bg-slate-900 px-1.5 py-1 text-[11px] text-slate-300"
                      >
                        <option value="string">str</option>
                        <option value="number">num</option>
                        <option value="boolean">bool</option>
                      </select>
                      {!isLocked && (
                        <button
                          type="button"
                          onClick={() =>
                            onChangeConfig({
                              ...cfg,
                              fields: fields.filter((_, i) => i !== idx),
                            })
                          }
                          className="text-slate-500 hover:text-rose-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                    <input
                      value={f.value}
                      onChange={(e) =>
                        onChangeConfig({
                          ...cfg,
                          fields: fields.map((it, i) =>
                            i === idx ? { ...it, value: e.target.value } : it
                          ),
                        })
                      }
                      placeholder="Value..."
                      className="w-full rounded border border-slate-800 bg-slate-900 px-2 py-1 text-xs text-emerald-200"
                    />
                  </div>
                ))}
                {!isLocked && (
                  <button
                    type="button"
                    onClick={() =>
                      onChangeConfig({
                        ...cfg,
                        fields: [...fields, { name: '', label: '', type: 'string', value: '' }],
                      })
                    }
                    className="inline-flex w-full items-center justify-center gap-1 rounded-lg border border-dashed border-slate-700 py-1.5 text-slate-400 hover:border-teal-500 hover:text-teal-300"
                  >
                    <Plus className="h-3.5 w-3.5" /> Add Form Field
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })()}

      {/* 3. FIELD MAPPER */}
      {nodeType === 'field_mapper' && (() => {
        const cfg = config as unknown as FieldMapperConfig;
        const activeTargets = (cfg.targetFields ?? []).filter((f) => f.included);
        const inputPorts: FieldMapperInputPort[] = Array.isArray(cfg.inputPorts) ? cfg.inputPorts : [];
        const primaryPortId = cfg.primaryPortId || inputPorts[0]?.id || '';
        const primaryTable = primaryPortId
          ? mapperSourceTables[primaryPortId]
          : Object.values(mapperSourceTables)[0];
        const primaryCols = primaryTable?.columns ?? [];
        const activeArrayCount = (cfg.arrayMappings ?? []).filter((a) => Boolean(a.childPortId)).length;
        const portPalette = ['emerald', 'violet', 'sky', 'amber', 'cyan', 'fuchsia', 'indigo', 'rose'];

        const addInputPort = () => {
          const used = new Set(inputPorts.map((p) => p.id));
          let idx = inputPorts.length + 1;
          let nextId = idx === 1 ? 'requests' : `table_${idx}`;
          while (used.has(nextId)) {
            idx += 1;
            nextId = `table_${idx}`;
          }
          const nextPort: FieldMapperInputPort = {
            id: nextId,
            label: idx === 1 ? 'Requests' : `Table ${idx}`,
            description: '',
            color: portPalette[inputPorts.length % portPalette.length],
          };
          const nextPorts = [...inputPorts, nextPort];
          onChangeConfig({
            ...cfg,
            inputPorts: nextPorts,
            primaryPortId: cfg.primaryPortId || nextPorts[0].id,
          });
        };

        return (
          <div className="space-y-3">
            <button
              type="button"
              onClick={onOpenMapper}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-violet-600 px-4 py-3 text-xs font-semibold text-white shadow-lg shadow-violet-900/40 transition hover:bg-violet-500"
            >
              <ArrowRightLeft className="h-4 w-4" />
              Open Visual Drag & Drop Mapper
            </button>

            {/* Named Input Ports (Multi-CSV) */}
            <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-violet-300">
                  Input Ports (Multi-CSV)
                </span>
                <button
                  type="button"
                  disabled={configReadOnly}
                  onClick={addInputPort}
                  className="inline-flex items-center gap-1 rounded-md border border-violet-500/40 bg-violet-500/15 px-2 py-0.5 text-[10px] font-semibold text-violet-200 hover:bg-violet-500/25 disabled:opacity-45"
                >
                  <Plus className="h-3 w-3" /> Add Port
                </button>
              </div>

              {inputPorts.length === 0 ? (
                <p className="text-[11px] leading-relaxed text-slate-400">
                  โหมด 1 ตาราง (Single Input) — กด <strong className="text-violet-300">+ Add Port</strong> หรือลากสาย CSV มาปล่อยที่ขา <span className="font-mono text-violet-300">+ CSV</span> บนการ์ดโหนดเพื่อรวมหลาย CSV ด้วย Reference ID
                </p>
              ) : (
                <div className="space-y-1.5">
                  {inputPorts.map((port) => {
                    const isPrimary = port.id === primaryPortId;
                    const tbl = mapperSourceTables[port.id];
                    return (
                      <div
                        key={port.id}
                        className={`space-y-1 rounded-lg border px-2 py-1.5 ${
                          isPrimary
                            ? 'border-emerald-500/45 bg-emerald-950/20'
                            : 'border-slate-800 bg-slate-900/70'
                        }`}
                      >
                        <div className="flex items-center gap-1.5">
                          <input
                            value={port.label}
                            disabled={configReadOnly}
                            onChange={(e) => {
                              const nextPorts = inputPorts.map((p) =>
                                p.id === port.id ? { ...p, label: e.target.value } : p
                              );
                              onChangeConfig({ ...cfg, inputPorts: nextPorts });
                            }}
                            placeholder={port.id}
                            className="min-w-0 flex-1 rounded border border-slate-700/80 bg-slate-950 px-1.5 py-0.5 text-[11px] font-semibold text-slate-100 outline-none focus:border-violet-500"
                          />
                          <button
                            type="button"
                            disabled={configReadOnly || isPrimary}
                            onClick={() => onChangeConfig({ ...cfg, primaryPortId: port.id })}
                            title={isPrimary ? 'Primary Table (1 payload per row)' : 'Set as Primary Table'}
                            className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold transition ${
                              isPrimary
                                ? 'bg-emerald-500/25 text-emerald-300'
                                : 'border border-slate-700 text-slate-400 hover:border-emerald-500/50 hover:text-emerald-300'
                            }`}
                          >
                            {isPrimary ? '★ Primary' : 'Set Primary'}
                          </button>
                          <button
                            type="button"
                            disabled={configReadOnly}
                            title="Remove port"
                            onClick={() => {
                              if (onRemoveMapperPort) {
                                onRemoveMapperPort(port.id);
                              } else {
                                const nextPorts = inputPorts.filter((p) => p.id !== port.id);
                                onChangeConfig({
                                  ...cfg,
                                  inputPorts: nextPorts,
                                  primaryPortId:
                                    cfg.primaryPortId === port.id
                                      ? nextPorts[0]?.id
                                      : cfg.primaryPortId,
                                  arrayMappings: (cfg.arrayMappings ?? []).filter(
                                    (a) => a.childPortId !== port.id
                                  ),
                                });
                              }
                            }}
                            className="shrink-0 rounded p-0.5 text-slate-500 hover:bg-slate-800 hover:text-rose-400 disabled:opacity-40"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                        <div className="flex items-center justify-between text-[10px] text-slate-400">
                          <span className="font-mono text-slate-500">port: {port.id}</span>
                          {tbl && (tbl.rows.length > 0 || tbl.columns.length > 0) ? (
                            <span className="text-emerald-300">
                              {tbl.rows.length} rows · {tbl.columns.length} cols
                            </span>
                          ) : (
                            <span className="text-slate-500">Not connected</span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {(inputPorts.length > 0 || Boolean(cfg.primaryKeyColumn)) && (
                <div className="space-y-2 border-t border-slate-800 pt-2">
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-slate-300">
                      Primary Key Column (Reference ID)
                    </label>
                    {primaryCols.length > 0 ? (
                      <select
                        value={cfg.primaryKeyColumn ?? ''}
                        disabled={configReadOnly}
                        onChange={(e) =>
                          onChangeConfig({
                            ...cfg,
                            primaryKeyColumn: e.target.value || undefined,
                          })
                        }
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
                      >
                        <option value="">-- Select Primary Key Column --</option>
                        {primaryCols.map((col) => (
                          <option key={col} value={col}>
                            {col}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        value={cfg.primaryKeyColumn ?? ''}
                        disabled={configReadOnly}
                        onChange={(e) =>
                          onChangeConfig({
                            ...cfg,
                            primaryKeyColumn: e.target.value || undefined,
                          })
                        }
                        placeholder="e.g. Reference ID"
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
                      />
                    )}
                    <p className="mt-1 text-[10px] text-slate-500">
                      เก็บคีย์เป็นข้อความเพื่อรักษาเลขศูนย์นำหน้า (เช่น 00127) และ Fail ทันทีหากคีย์ว่างหรือซ้ำตอนรัน
                    </p>
                  </div>

                  <label className="flex items-center gap-2 text-[11px] text-slate-300">
                    <input
                      type="checkbox"
                      checked={Boolean(cfg.failOnOrphanChildRows)}
                      disabled={configReadOnly}
                      onChange={(e) =>
                        onChangeConfig({
                          ...cfg,
                          failOnOrphanChildRows: e.target.checked,
                        })
                      }
                      className="accent-amber-500"
                    />
                    Fail execution if orphan child rows exist
                  </label>
                </div>
              )}
            </div>

            <div className="space-y-1.5 rounded-xl border border-slate-800 bg-slate-950 p-3 text-[11px]">
              <div className="flex justify-between text-slate-400">
                <span>GET Schema Path:</span>
                <span className="truncate font-mono text-emerald-300">{cfg.schemaSource?.path || '-'}</span>
              </div>
              <div className="flex justify-between text-slate-400">
                <span>Data Path:</span>
                <span className="font-mono text-amber-300">{cfg.schemaSource?.dataPath || '$'}</span>
              </div>
              <div className="flex justify-between text-slate-400">
                <span>Active Target Fields:</span>
                <span className="font-semibold text-slate-200">{activeTargets.length}</span>
              </div>
              <div className="flex justify-between text-slate-400">
                <span>Mapped Rules / Array Joins:</span>
                <span className="font-semibold text-violet-300">
                  {cfg.mappings?.length ?? 0} scalar · {activeArrayCount} array
                </span>
              </div>
            </div>
          </div>
        );
      })()}

      {/* 3a. SQL QUERY NODE (Sandboxed Multi-CSV SQLite) */}
      {nodeType === 'sql_query' && (() => {
        const cfg = config as unknown as SqlQueryConfig;
        const inputPorts: SqlQueryInputPort[] = Array.isArray(cfg.inputPorts) ? cfg.inputPorts : [];
        const primaryPortId = cfg.primaryPortId || inputPorts[0]?.id || '';
        const primaryTable = primaryPortId
          ? sqlSourceTables[primaryPortId]
          : Object.values(sqlSourceTables)[0];
        const primaryCols = primaryTable?.columns ?? [];
        const sqlCheck = validateReadOnlySqlQuery(cfg.sql ?? '');
        const portPalette = ['emerald', 'cyan', 'sky', 'violet', 'amber', 'fuchsia', 'rose'];

        const effectiveTables: SqlTableInput[] = inputPorts.map((p) => ({
          portId: p.id,
          alias: p.alias,
          label: p.label || p.alias,
          columns: sqlSourceTables[p.id]?.columns ?? [],
          rows: sqlSourceTables[p.id]?.rows ?? [],
          joinKeyColumn: p.joinKeyColumn,
        }));

        const addSqlPort = () => {
          const existingAliases = inputPorts.map((p) => p.alias);
          const alias = sanitizeSqlAlias(
            inputPorts.length === 0 ? 'requests' : `table_${inputPorts.length + 1}`,
            existingAliases
          );
          const nextId = `port_${alias}_${Date.now().toString(36).slice(-4)}`;
          const nextPort: SqlQueryInputPort = {
            id: nextId,
            alias,
            label: alias,
            description: '',
            color: portPalette[inputPorts.length % portPalette.length],
          };
          const nextPorts = [...inputPorts, nextPort];
          onChangeConfig({
            ...cfg,
            inputPorts: nextPorts,
            primaryPortId: cfg.primaryPortId || nextPorts[0].id,
          });
        };

        return (
          <div className="space-y-3">
            <button
              type="button"
              onClick={onOpenSqlEditor}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-cyan-600 px-4 py-3 text-xs font-semibold text-white shadow-lg shadow-cyan-950/40 transition hover:bg-cyan-500"
            >
              <DatabaseZap className="h-4 w-4" />
              Open SQL Editor & Zero-HTTP Preview
            </button>

            {/* Input Tables & Aliases */}
            <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-cyan-300">
                  Input CSV Tables & Aliases
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={configReadOnly || effectiveTables.length === 0}
                    onClick={() => {
                      const generated = generateMigrationSqlTemplate(effectiveTables, cfg);
                      onChangeConfig({
                        ...cfg,
                        primaryPortId: primaryPortId || cfg.primaryPortId,
                        primaryKeyColumn:
                          cfg.primaryKeyColumn ||
                          primaryCols.find((c) => /ref|key|id/i.test(c)) ||
                          primaryCols[0],
                        sql: generated,
                      });
                    }}
                    title="Auto-generate CTE pre-aggregation + LEFT JOIN SQL"
                    className="inline-flex items-center gap-1 rounded-md border border-violet-500/40 bg-violet-500/15 px-2 py-0.5 text-[10px] font-semibold text-violet-200 hover:bg-violet-500/25 disabled:opacity-40"
                  >
                    <Sparkles className="h-3 w-3" /> CTE SQL
                  </button>
                  <button
                    type="button"
                    disabled={configReadOnly}
                    onClick={addSqlPort}
                    className="inline-flex items-center gap-1 rounded-md border border-cyan-500/40 bg-cyan-500/15 px-2 py-0.5 text-[10px] font-semibold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-45"
                  >
                    <Plus className="h-3 w-3" /> Add Port
                  </button>
                </div>
              </div>

              {inputPorts.length === 0 ? (
                <p className="text-[11px] leading-relaxed text-slate-400">
                  ลากสายจาก <strong className="text-emerald-300">Excel / CSV Input</strong> มาต่อที่ขา{' '}
                  <span className="font-mono text-cyan-300">+ CSV</span> บนการ์ดโหนด หรือกด{' '}
                  <strong className="text-cyan-300">+ Add Port</strong> เพื่อตั้ง table alias เช่น{' '}
                  <code className="text-cyan-200">requests</code>, <code className="text-cyan-200">recipients</code>,{' '}
                  <code className="text-cyan-200">attachments</code>
                </p>
              ) : (
                <div className="space-y-1.5">
                  {inputPorts.map((port) => {
                    const isPrimary = port.id === primaryPortId;
                    const tbl = sqlSourceTables[port.id];
                    const aliasValid = isValidSqlAlias(port.alias ?? '');
                    return (
                      <div
                        key={port.id}
                        className={`space-y-1.5 rounded-lg border px-2 py-1.5 ${
                          isPrimary
                            ? 'border-emerald-500/45 bg-emerald-950/20'
                            : 'border-slate-800 bg-slate-900/70'
                        }`}
                      >
                        <div className="flex items-center gap-1.5">
                          <input
                            value={port.alias}
                            disabled={configReadOnly}
                            onChange={(e) => {
                              const nextPorts = inputPorts.map((p) =>
                                p.id === port.id ? { ...p, alias: e.target.value } : p
                              );
                              onChangeConfig({ ...cfg, inputPorts: nextPorts });
                            }}
                            placeholder="table_alias"
                            className={`min-w-0 flex-1 rounded border bg-slate-950 px-1.5 py-0.5 font-mono text-[11px] font-semibold outline-none ${
                              aliasValid.valid
                                ? 'border-slate-700/80 text-cyan-200 focus:border-cyan-500'
                                : 'border-rose-500 text-rose-300'
                            }`}
                          />
                          <button
                            type="button"
                            disabled={configReadOnly || isPrimary}
                            onClick={() => onChangeConfig({ ...cfg, primaryPortId: port.id })}
                            className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold transition ${
                              isPrimary
                                ? 'bg-emerald-500/25 text-emerald-300'
                                : 'border border-slate-700 text-slate-400 hover:border-emerald-500/50 hover:text-emerald-300'
                            }`}
                          >
                            {isPrimary ? '★ Primary' : 'Set Primary'}
                          </button>
                          <button
                            type="button"
                            disabled={configReadOnly}
                            title="Remove port"
                            onClick={() => {
                              if (onRemoveSqlPort) {
                                onRemoveSqlPort(port.id);
                              } else {
                                const nextPorts = inputPorts.filter((p) => p.id !== port.id);
                                onChangeConfig({
                                  ...cfg,
                                  inputPorts: nextPorts,
                                  primaryPortId:
                                    cfg.primaryPortId === port.id
                                      ? nextPorts[0]?.id
                                      : cfg.primaryPortId,
                                });
                              }
                            }}
                            className="shrink-0 rounded p-0.5 text-slate-500 hover:bg-slate-800 hover:text-rose-400 disabled:opacity-40"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                        {!aliasValid.valid && (
                          <div className="text-[10px] text-rose-400">{aliasValid.reason}</div>
                        )}
                        <div className="flex items-center justify-between text-[10px] text-slate-400">
                          <span className="truncate">{tbl?.label || port.label || port.id}</span>
                          {tbl && (tbl.rows.length > 0 || tbl.columns.length > 0) ? (
                            <span className="shrink-0 text-emerald-300">
                              {tbl.rows.length} rows · {tbl.columns.length} cols
                            </span>
                          ) : (
                            <span className="shrink-0 text-slate-500">Not connected</span>
                          )}
                        </div>
                        {!isPrimary && (tbl?.columns.length ?? 0) > 0 && (
                          <select
                            value={port.joinKeyColumn ?? ''}
                            disabled={configReadOnly}
                            onChange={(e) => {
                              const nextPorts = inputPorts.map((p) =>
                                p.id === port.id
                                  ? { ...p, joinKeyColumn: e.target.value || undefined }
                                  : p
                              );
                              onChangeConfig({ ...cfg, inputPorts: nextPorts });
                            }}
                            className="w-full rounded border border-slate-700/80 bg-slate-950 px-1.5 py-0.5 text-[10px] text-slate-300"
                          >
                            <option value="">Join Key: Auto-match Primary Key</option>
                            {tbl!.columns.map((c) => (
                              <option key={c} value={c}>
                                Join Key: {c}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {(inputPorts.length > 0 || Boolean(cfg.primaryKeyColumn)) && (
                <div className="space-y-2 border-t border-slate-800 pt-2">
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-slate-300">
                      Primary Key Column (Reference ID · Text)
                    </label>
                    {primaryCols.length > 0 ? (
                      <select
                        value={cfg.primaryKeyColumn ?? ''}
                        disabled={configReadOnly}
                        onChange={(e) =>
                          onChangeConfig({
                            ...cfg,
                            primaryKeyColumn: e.target.value || undefined,
                          })
                        }
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
                      >
                        <option value="">(None / Ad-hoc query)</option>
                        {primaryCols.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        value={cfg.primaryKeyColumn ?? ''}
                        disabled={configReadOnly}
                        onChange={(e) =>
                          onChangeConfig({
                            ...cfg,
                            primaryKeyColumn: e.target.value || undefined,
                          })
                        }
                        placeholder="e.g. reference_id"
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-slate-100"
                      />
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Inline SQL Editor */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-[11px] font-semibold text-slate-300">
                  SQL Query (SQLite Read-Only)
                </label>
                <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[9.5px] text-emerald-300">
                  In-Memory Sandbox
                </span>
              </div>
              <div className="overflow-hidden rounded-xl border border-slate-700">
                <SyntaxEditor
                  language="sql"
                  value={cfg.sql ?? ''}
                  onChange={(val) => onChangeConfig({ ...cfg, sql: val })}
                  readOnly={configReadOnly}
                  minHeight="145px"
                  height="185px"
                />
              </div>
              {!sqlCheck.valid && (
                <div className="flex items-start gap-1.5 rounded-lg border border-rose-500/40 bg-rose-950/50 px-2.5 py-1.5 text-[11px] text-rose-200">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                  <span>{sqlCheck.error}</span>
                </div>
              )}
            </div>

            {/* Behavior Toggles */}
            <div className="space-y-1.5 rounded-xl border border-slate-800 bg-slate-950 p-3 text-[11px]">
              <label className="flex cursor-pointer items-center gap-2 text-slate-300">
                <input
                  type="checkbox"
                  checked={cfg.parseJsonColumns !== false}
                  disabled={configReadOnly}
                  onChange={(e) =>
                    onChangeConfig({ ...cfg, parseJsonColumns: e.target.checked })
                  }
                  className="accent-cyan-500"
                />
                Preserve JSON arrays/objects as real JSON values
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-slate-300">
                <input
                  type="checkbox"
                  checked={Boolean(cfg.omitNullFields)}
                  disabled={configReadOnly}
                  onChange={(e) =>
                    onChangeConfig({ ...cfg, omitNullFields: e.target.checked })
                  }
                  className="accent-cyan-500"
                />
                Omit fields whose SQL value is NULL
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-slate-300">
                <input
                  type="checkbox"
                  checked={cfg.failOnKeyErrors !== false}
                  disabled={configReadOnly}
                  onChange={(e) =>
                    onChangeConfig({ ...cfg, failOnKeyErrors: e.target.checked })
                  }
                  className="accent-rose-500"
                />
                Fail execution on empty or duplicate Primary Keys
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-slate-300">
                <input
                  type="checkbox"
                  checked={Boolean(cfg.failOnOrphanChildRows)}
                  disabled={configReadOnly}
                  onChange={(e) =>
                    onChangeConfig({ ...cfg, failOnOrphanChildRows: e.target.checked })
                  }
                  className="accent-amber-500"
                />
                Fail execution if orphan child rows exist
              </label>
            </div>
          </div>
        );
      })()}

      {/* 3b. CODE NODE (JS / PYTHON) */}
      {nodeType === 'code' && (
        <CodeNodeInspectorSection
          key={nodeId}
          config={config as unknown as CodeNodeConfig}
          onChangeConfig={onChangeConfig}
          note={note}
          upstreamAnalysis={upstreamAnalysis}
          onRunUpstreamNode={onRunUpstreamNode}
          onHoverNode={onHoverNode}
          onOpenCodeEditor={onOpenCodeEditor}
          readOnly={configReadOnly}
        />
      )}

      {/* 3c. CUSTOM NODE */}
      {nodeType === 'custom_node' && (() => {
        const cfg = config as unknown as CustomNodeInstanceConfig;
        const def = customNodes.find((c) => c.id === cfg.customNodeId) ?? null;
        const params = cfg.params ?? {};

        const setParamVal = (name: string, val: unknown) => {
          onChangeConfig({
            ...cfg,
            params: { ...params, [name]: val },
          });
        };

        return (
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-[11px] text-slate-400">
                Bound Custom Node
              </label>
              <select
                value={cfg.customNodeId ?? ''}
                disabled={configReadOnly}
                onChange={(e) => {
                  const chosen = customNodes.find((c) => c.id === e.target.value);
                  onChangeConfig({
                    ...cfg,
                    customNodeId: e.target.value,
                    customNodeName: chosen?.name ?? '',
                  });
                }}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
              >
                <option value="">-- Select Custom Node --</option>
                {customNodes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}{' '}
                    {c.kind === 'composite'
                      ? `[COMPONENT · ${c.subGraph?.nodes.length ?? 0} nodes]`
                      : `[${c.language === 'python' ? 'PY' : 'JS'}]`}
                    {c.reviewStatus !== 'approved' ? ` (${c.reviewStatus})` : ''}
                  </option>
                ))}
              </select>
            </div>

            {def && (
              <>
                <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950 p-3 text-[11px]">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`font-semibold ${
                            def.kind === 'composite' ? 'text-emerald-300' : 'text-fuchsia-300'
                          }`}
                        >
                          {def.name}
                        </span>
                        <span
                          className={`rounded px-1.5 py-0.2 font-mono text-[9px] font-bold uppercase ${
                            def.kind === 'composite'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : 'bg-fuchsia-500/20 text-fuchsia-300'
                          }`}
                        >
                          {def.kind === 'composite'
                            ? `Component (${def.subGraph?.nodes.length ?? 0} nodes)`
                            : def.language === 'python'
                              ? 'PY'
                              : 'JS'}
                        </span>
                      </div>
                      <div className="mt-0.5 text-slate-400">{def.description || def.mode}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onInspectCustomNodeDef(def.id)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-[10px] font-semibold text-slate-200 hover:bg-slate-700"
                    >
                      <ExternalLink className="h-3 w-3" /> {def.kind === 'composite' ? 'Settings' : 'Inspect'}
                    </button>
                  </div>

                  {def.kind === 'composite' && (
                    <>
                      <div className="flex flex-wrap gap-1.5 border-t border-slate-800/80 pt-2 text-[10px]">
                        <span className="text-slate-500">In:</span>
                        {(def.inputPorts ?? []).map((p) => (
                          <span
                            key={p.id}
                            className="rounded bg-cyan-500/15 px-1.5 py-0.2 font-mono text-cyan-300 ring-1 ring-cyan-500/30"
                          >
                            {p.label || p.id}
                          </span>
                        ))}
                        <span className="ml-1 text-slate-500">Out:</span>
                        {(def.outputPorts ?? []).map((p) => (
                          <span
                            key={p.id}
                            className="rounded bg-emerald-500/15 px-1.5 py-0.2 font-mono text-emerald-300 ring-1 ring-emerald-500/30"
                          >
                            {p.label || p.id}
                          </span>
                        ))}
                      </div>

                      {onOpenComponentSubgraph && (
                        <button
                          type="button"
                          onClick={() => onOpenComponentSubgraph(def.id)}
                          className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white shadow-lg shadow-emerald-950/50 transition hover:bg-emerald-500"
                        >
                          <Blocks className="h-3.5 w-3.5" />
                          Open & Edit Subgraph Inside
                        </button>
                      )}
                    </>
                  )}
                </div>

                {def.reviewStatus !== 'approved' && (
                  <div className="rounded-xl border border-amber-500/40 bg-amber-950/40 px-3 py-2 text-[11px] text-amber-200">
                    Status: <strong>{def.reviewStatus}</strong> — สามารถทดสอบบน DEV ได้ แต่ต้องกด Approve ก่อนรันบน PROD
                  </div>
                )}

                {def.paramsSchema.length > 0 && (
                  <div className="space-y-2.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      Node Parameters
                    </div>
                    {def.paramsSchema.map((p) => {
                      const currentVal = params[p.name] ?? p.defaultValue ?? '';
                      return (
                        <div key={p.name}>
                          <label className="mb-1 block text-[11px] text-slate-300">
                            {p.label || p.name}{' '}
                            {p.required && <span className="text-rose-400">*</span>}
                          </label>
                          {p.type === 'boolean' ? (
                            <label className="inline-flex items-center gap-2 text-slate-200">
                              <input
                                type="checkbox"
                                checked={
                                  typeof currentVal === 'boolean'
                                    ? currentVal
                                    : String(currentVal).toLowerCase() === 'true'
                                }
                                disabled={configReadOnly}
                                onChange={(e) => setParamVal(p.name, e.target.checked)}
                                className="accent-fuchsia-500"
                              />
                              <span>{p.description || 'Enabled'}</span>
                            </label>
                          ) : p.type === 'select' ? (
                            <select
                              value={String(currentVal)}
                              disabled={configReadOnly}
                              onChange={(e) => setParamVal(p.name, e.target.value)}
                              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
                            >
                              {p.options.map((opt) => (
                                <option key={opt} value={opt}>
                                  {opt}
                                </option>
                              ))}
                            </select>
                          ) : p.type === 'json' ? (
                            <SyntaxEditor
                              value={
                                typeof currentVal === 'string'
                                  ? currentVal
                                  : JSON.stringify(currentVal, null, 2)
                              }
                              onChange={(next) => setParamVal(p.name, next)}
                              language="json"
                              readOnly={configReadOnly}
                              height="120px"
                            />
                          ) : p.type === 'string' ? (
                            <ExpressionInput
                              value={String(currentVal)}
                              onChange={(next) => setParamVal(p.name, next)}
                              analysis={upstreamAnalysis}
                              onRunUpstreamNode={onRunUpstreamNode}
                              onHoverNode={onHoverNode}
                              insertMode="cursor"
                              disabled={configReadOnly}
                              placeholder={p.description || p.defaultValue}
                            />
                          ) : (
                            <input
                              type="number"
                              value={String(currentVal)}
                              disabled={configReadOnly}
                              onChange={(e) => setParamVal(p.name, e.target.value)}
                              placeholder={p.description || p.defaultValue}
                              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </div>
        );
      })()}

      {/* 4. LOOP */}
      {nodeType === 'loop' && (() => {
        const cfg = config as unknown as LoopConfig;
        return (
          <div className="space-y-3">
            <button
              type="button"
              onClick={onTestFirstRow}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/15 px-3 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-500/25"
            >
              <Play className="h-3.5 w-3.5" />
              Test Row 1 Only (Safe Check)
            </button>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-[11px] text-slate-400">Concurrency (1-20)</label>
                <input
                  type="number"
                  min={1}
                  max={20}
                  disabled={configReadOnly}
                  value={cfg.concurrency ?? 1}
                  onChange={(e) =>
                    onChangeConfig({ ...cfg, concurrency: Math.max(1, Number(e.target.value)) })
                  }
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-400">Delay (ms)</label>
                <input
                  type="number"
                  min={0}
                  step={50}
                  disabled={configReadOnly}
                  value={cfg.delayMs ?? 150}
                  onChange={(e) =>
                    onChangeConfig({ ...cfg, delayMs: Math.max(0, Number(e.target.value)) })
                  }
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-[11px] text-slate-400">
                Auto-Stop after N consecutive errors (0 = disabled)
              </label>
              <input
                type="number"
                min={0}
                disabled={configReadOnly}
                value={cfg.stopOnConsecutiveErrors ?? 5}
                onChange={(e) =>
                  onChangeConfig({
                    ...cfg,
                    stopOnConsecutiveErrors: Math.max(0, Number(e.target.value)),
                  })
                }
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] text-slate-400">
                Custom Source Array (optional)
              </label>
              <ExpressionInput
                value={cfg.sourceExpression ?? ''}
                onChange={(next) => onChangeConfig({ ...cfg, sourceExpression: next })}
                analysis={upstreamAnalysis}
                onRunUpstreamNode={onRunUpstreamNode}
                onHoverNode={onHoverNode}
                insertMode="replace"
                disabled={configReadOnly}
                placeholder="Auto from upstream node (leave blank)"
                buttonLabel="Vars"
              />
            </div>
          </div>
        );
      })()}

      {/* 5. IF CONDITION */}
      {nodeType === 'if_condition' && (() => {
        const cfg = config as unknown as IfConditionConfig;
        const conds = cfg.conditions ?? [];
        return (
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-[11px] text-slate-400">Combinator</label>
              <select
                value={cfg.combinator ?? 'AND'}
                disabled={configReadOnly}
                onChange={(e) => onChangeConfig({ ...cfg, combinator: e.target.value })}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
              >
                <option value="AND">Match ALL (AND)</option>
                <option value="OR">Match ANY (OR)</option>
              </select>
            </div>

            <div className="space-y-2">
              {conds.map((c, idx) => (
                <div key={idx} className="space-y-1.5 rounded-xl border border-slate-800 bg-slate-950 p-2.5">
                  <ExpressionInput
                    value={c.left}
                    disabled={configReadOnly}
                    onChange={(next) =>
                      onChangeConfig({
                        ...cfg,
                        conditions: conds.map((it, i) =>
                          i === idx ? { ...it, left: next } : it
                        ),
                      })
                    }
                    analysis={upstreamAnalysis}
                    onRunUpstreamNode={onRunUpstreamNode}
                    onHoverNode={onHoverNode}
                    insertMode="replace"
                    placeholder="{{input.status}} or {{#1.field}}"
                    buttonLabel="Vars"
                    inputClassName="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[11px] text-indigo-200 outline-none focus:border-indigo-500"
                  />

                  <div className="flex items-start gap-1.5">
                    <select
                      value={c.operator}
                      disabled={configReadOnly}
                      onChange={(e) =>
                        onChangeConfig({
                          ...cfg,
                          conditions: conds.map((it, i) =>
                            i === idx ? { ...it, operator: e.target.value } : it
                          ),
                        })
                      }
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200"
                    >
                      <option value="eq">==</option>
                      <option value="neq">!=</option>
                      <option value="in_range">in range (e.g. 200..299)</option>
                      <option value="gt">&gt;</option>
                      <option value="gte">&gt;=</option>
                      <option value="lt">&lt;</option>
                      <option value="lte">&lt;=</option>
                      <option value="contains">contains</option>
                      <option value="not_contains">not contains</option>
                      <option value="is_empty">is empty</option>
                      <option value="is_not_empty">is not empty</option>
                    </select>
                    {c.operator !== 'is_empty' && c.operator !== 'is_not_empty' && (
                      <ExpressionInput
                        value={c.right}
                        disabled={configReadOnly}
                        onChange={(next) =>
                          onChangeConfig({
                            ...cfg,
                            conditions: conds.map((it, i) =>
                              i === idx ? { ...it, right: next } : it
                            ),
                          })
                        }
                        analysis={upstreamAnalysis}
                        onRunUpstreamNode={onRunUpstreamNode}
                        onHoverNode={onHoverNode}
                        insertMode="cursor"
                        placeholder="200..299 or {{expr}}"
                        buttonLabel="{x}"
                        className="min-w-0 flex-1"
                        inputClassName="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[11px] text-emerald-200 outline-none focus:border-indigo-500"
                      />
                    )}
                    {!configReadOnly && (
                      <button
                        type="button"
                        onClick={() =>
                          onChangeConfig({
                            ...cfg,
                            conditions: conds.filter((_, i) => i !== idx),
                          })
                        }
                        className="mt-1 text-slate-500 hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
              {!configReadOnly && (
                <button
                  type="button"
                  onClick={() =>
                    onChangeConfig({
                      ...cfg,
                      conditions: [...conds, { left: '', operator: 'eq', right: '' }],
                    })
                  }
                  className="inline-flex w-full items-center justify-center gap-1 rounded-lg border border-dashed border-slate-700 py-1.5 text-slate-400 hover:text-orange-300"
                >
                  <Plus className="h-3.5 w-3.5" /> Add Condition
                </button>
              )}
            </div>
          </div>
        );
      })()}

      {/* 5b. SWITCH MULTI-BRANCH ROUTER */}
      {nodeType === 'switch' && (() => {
        const cfg = config as unknown as SwitchConfig;
        const cases = cfg.cases ?? [];
        return (
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-[11px] text-slate-400">
                Value Expression to Match
              </label>
              <ExpressionInput
                value={cfg.valueExpression ?? '{{input.role}}'}
                disabled={configReadOnly}
                onChange={(next) => onChangeConfig({ ...cfg, valueExpression: next })}
                analysis={upstreamAnalysis}
                onRunUpstreamNode={onRunUpstreamNode}
                onHoverNode={onHoverNode}
                insertMode="replace"
                placeholder="{{input.role}} or {{#1.status}}"
                buttonLabel="Vars"
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>Routing Cases (first match wins, else Default)</span>
              </div>
              {cases.map((c, idx) => (
                <div key={c.id} className="space-y-1.5 rounded-xl border border-slate-800 bg-slate-950 p-2.5">
                  <div className="flex items-center gap-1.5">
                    <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-300">
                      {c.id}
                    </span>
                    <input
                      value={c.label}
                      disabled={configReadOnly}
                      onChange={(e) =>
                        onChangeConfig({
                          ...cfg,
                          cases: cases.map((it, i) =>
                            i === idx ? { ...it, label: e.target.value } : it
                          ),
                        })
                      }
                      placeholder="Branch label"
                      className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-100"
                    />
                    {!configReadOnly && (
                      <button
                        type="button"
                        onClick={() =>
                          onChangeConfig({
                            ...cfg,
                            cases: cases.filter((_, i) => i !== idx),
                          })
                        }
                        className="text-slate-500 hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                  <div className="flex items-start gap-1.5">
                    <select
                      value={c.operator}
                      disabled={configReadOnly}
                      onChange={(e) =>
                        onChangeConfig({
                          ...cfg,
                          cases: cases.map((it, i) =>
                            i === idx ? { ...it, operator: e.target.value } : it
                          ),
                        })
                      }
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200"
                    >
                      <option value="eq">==</option>
                      <option value="neq">!=</option>
                      <option value="contains">contains</option>
                      <option value="gt">&gt;</option>
                      <option value="gte">&gt;=</option>
                      <option value="lt">&lt;</option>
                      <option value="lte">&lt;=</option>
                      <option value="in_range">in range</option>
                      <option value="is_empty">is empty</option>
                      <option value="is_not_empty">is not empty</option>
                    </select>
                    {c.operator !== 'is_empty' && c.operator !== 'is_not_empty' && (
                      <ExpressionInput
                        value={c.value}
                        disabled={configReadOnly}
                        onChange={(next) =>
                          onChangeConfig({
                            ...cfg,
                            cases: cases.map((it, i) =>
                              i === idx ? { ...it, value: next } : it
                            ),
                          })
                        }
                        analysis={upstreamAnalysis}
                        onRunUpstreamNode={onRunUpstreamNode}
                        onHoverNode={onHoverNode}
                        insertMode="cursor"
                        placeholder="Match value..."
                        buttonLabel="{x}"
                        className="min-w-0 flex-1"
                        inputClassName="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[11px] text-emerald-200 outline-none focus:border-amber-500"
                      />
                    )}
                  </div>
                </div>
              ))}
              {!configReadOnly && (
                <button
                  type="button"
                  onClick={() =>
                    onChangeConfig({
                      ...cfg,
                      cases: [
                        ...cases,
                        {
                          id: `case_${cases.length + 1}`,
                          label: `Case ${cases.length + 1}`,
                          operator: 'eq',
                          value: '',
                        },
                      ],
                    })
                  }
                  className="inline-flex w-full items-center justify-center gap-1 rounded-lg border border-dashed border-slate-700 py-1.5 text-slate-400 hover:border-amber-500 hover:text-amber-300"
                >
                  <Plus className="h-3.5 w-3.5" /> Add Case Branch
                </button>
              )}
            </div>
          </div>
        );
      })()}

      {/* 5c. SET / EDIT FIELDS (NO-CODE TRANSFORM + PIPE FILTERS) */}
      {nodeType === 'set_fields' && (() => {
        const cfg = config as unknown as SetFieldsConfig;
        const fields = cfg.fields ?? [];
        return (
          <div className="space-y-3">
            <label className="flex items-center gap-2 text-slate-300">
              <input
                type="checkbox"
                checked={cfg.keepExisting ?? true}
                disabled={configReadOnly}
                onChange={(e) => onChangeConfig({ ...cfg, keepExisting: e.target.checked })}
                className="accent-indigo-500"
              />
              Keep existing upstream fields (merge mode)
            </label>

            <div className="rounded-xl border border-indigo-500/25 bg-indigo-950/20 p-2.5 text-[10px] text-indigo-200/90">
              <div className="mb-1 font-semibold text-indigo-300">Pipe Filters Supported:</div>
              <div className="flex flex-wrap gap-1 font-mono">
                {['| trim', '| lower', '| upper', '| default("N/A")', '| number', '| date("YYYY-MM-DD")', '{{now}}'].map(
                  (hint) => (
                    <span
                      key={hint}
                      className="rounded border border-indigo-500/30 bg-slate-950/80 px-1.5 py-0.5 text-[9.5px]"
                    >
                      {hint}
                    </span>
                  )
                )}
              </div>
            </div>

            <div className="space-y-2">
              {fields.map((f, idx) => (
                <div key={idx} className="space-y-1.5 rounded-xl border border-slate-800 bg-slate-950 p-2.5">
                  <div className="flex items-center gap-1.5">
                    <input
                      value={f.key}
                      disabled={configReadOnly}
                      onChange={(e) =>
                        onChangeConfig({
                          ...cfg,
                          fields: fields.map((it, i) =>
                            i === idx ? { ...it, key: e.target.value } : it
                          ),
                        })
                      }
                      placeholder="target.key (supports dot path)"
                      className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[11px] text-slate-100"
                    />
                    <select
                      value={f.valueType ?? 'auto'}
                      disabled={configReadOnly}
                      onChange={(e) =>
                        onChangeConfig({
                          ...cfg,
                          fields: fields.map((it, i) =>
                            i === idx ? { ...it, valueType: e.target.value } : it
                          ),
                        })
                      }
                      className="rounded border border-slate-700 bg-slate-900 px-1.5 py-1 text-[10px] text-slate-300"
                    >
                      <option value="auto">auto</option>
                      <option value="string">string</option>
                      <option value="number">number</option>
                      <option value="boolean">boolean</option>
                      <option value="json">json</option>
                    </select>
                    {!configReadOnly && (
                      <button
                        type="button"
                        onClick={() =>
                          onChangeConfig({
                            ...cfg,
                            fields: fields.filter((_, i) => i !== idx),
                          })
                        }
                        className="text-slate-500 hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                  <ExpressionInput
                    value={f.value}
                    disabled={configReadOnly}
                    onChange={(next) =>
                      onChangeConfig({
                        ...cfg,
                        fields: fields.map((it, i) =>
                          i === idx ? { ...it, value: next } : it
                        ),
                      })
                    }
                    analysis={upstreamAnalysis}
                    onRunUpstreamNode={onRunUpstreamNode}
                    onHoverNode={onHoverNode}
                    insertMode="cursor"
                    placeholder="{{input.email | trim | lower}}"
                    buttonLabel="Vars"
                    inputClassName="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[11px] text-indigo-200 outline-none focus:border-indigo-500"
                  />
                </div>
              ))}
              {!configReadOnly && (
                <button
                  type="button"
                  onClick={() =>
                    onChangeConfig({
                      ...cfg,
                      fields: [...fields, { key: '', value: '', valueType: 'auto' }],
                    })
                  }
                  className="inline-flex w-full items-center justify-center gap-1 rounded-lg border border-dashed border-slate-700 py-1.5 text-slate-400 hover:border-indigo-500 hover:text-indigo-300"
                >
                  <Plus className="h-3.5 w-3.5" /> Add Field Assignment
                </button>
              )}
            </div>
          </div>
        );
      })()}

      {/* 5d. WAIT / DELAY */}
      {nodeType === 'wait' && (() => {
        const cfg = config as unknown as WaitConfig;
        return (
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-[11px] text-slate-400">
                Delay Duration (milliseconds, 0 - 60,000)
              </label>
              <input
                type="number"
                min={0}
                max={60000}
                step={100}
                disabled={configReadOnly}
                value={cfg.delayMs ?? 1000}
                onChange={(e) =>
                  onChangeConfig({
                    ...cfg,
                    delayMs: Math.max(0, Math.min(60000, Number(e.target.value))),
                  })
                }
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
              />
              {!configReadOnly && (
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {[250, 1000, 3000, 5000, 10000].map((ms) => (
                    <button
                      key={ms}
                      type="button"
                      onClick={() => onChangeConfig({ ...cfg, delayMs: ms })}
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] text-slate-300 hover:border-sky-500 hover:text-sky-200"
                    >
                      {ms >= 1000 ? `${ms / 1000}s` : `${ms}ms`}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-slate-400">Note (optional)</label>
              <input
                value={cfg.note ?? ''}
                disabled={configReadOnly}
                onChange={(e) => onChangeConfig({ ...cfg, note: e.target.value })}
                placeholder="e.g. Rate-limit pause between steps"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
              />
            </div>
          </div>
        );
      })()}

      {/* 5e. STICKY NOTE / SECTION FRAME */}
      {nodeType === 'sticky_note' && (() => {
        const cfg = config as unknown as Partial<StickyNoteConfig>;
        const variant: StickyNoteVariant = cfg.variant === 'section' ? 'section' : 'note';
        const color = cfg.color && STICKY_PALETTE[cfg.color] ? cfg.color : 'amber';
        const badge = cfg.badge && STICKY_BADGES[cfg.badge] ? cfg.badge : 'note';
        const fontSize: StickyNoteFontSize =
          cfg.fontSize === 'md' || cfg.fontSize === 'lg' ? cfg.fontSize : 'sm';
        const collapsed = Boolean(cfg.collapsed);
        const pinned = Boolean(cfg.pinned);
        const noteReadOnly = isLocked || pinned;

        return (
          <div className="space-y-3">
            {/* Mode Switch */}
            <div>
              <label className="mb-1 block text-[11px] text-slate-400">Display Mode</label>
              <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-slate-800 bg-slate-950 p-1">
                <button
                  type="button"
                  disabled={noteReadOnly}
                  onClick={() =>
                    onChangeConfig({
                      ...cfg,
                      variant: 'note',
                      width: Math.min(Math.max(Number(cfg.width ?? 280), 240), 420),
                      height: Math.min(Math.max(Number(cfg.height ?? 160), 140), 320),
                    })
                  }
                  className={`rounded-md px-2.5 py-1.5 text-[11px] font-semibold transition ${
                    variant === 'note'
                      ? 'bg-indigo-600 text-white shadow'
                      : 'text-slate-400 hover:text-slate-200'
                  } disabled:opacity-40`}
                >
                  Sticky Note
                </button>
                <button
                  type="button"
                  disabled={noteReadOnly}
                  onClick={() =>
                    onChangeConfig({
                      ...cfg,
                      variant: 'section',
                      collapsed: false,
                      width: Math.max(Number(cfg.width ?? 280), 480),
                      height: Math.max(Number(cfg.height ?? 160), 300),
                    })
                  }
                  className={`rounded-md px-2.5 py-1.5 text-[11px] font-semibold transition ${
                    variant === 'section'
                      ? 'bg-indigo-600 text-white shadow'
                      : 'text-slate-400 hover:text-slate-200'
                  } disabled:opacity-40`}
                >
                  Section Frame
                </button>
              </div>
              {variant === 'section' && (
                <div className="mt-1.5 flex items-center justify-between gap-2 rounded-lg border border-cyan-500/30 bg-cyan-950/30 px-2.5 py-1.5 text-[10.5px] text-cyan-200">
                  <span>ลากหัวกรอบเพื่อย้ายโหนดข้างในยกชุด (กด Alt ค้างย้ายเฉพาะกรอบ)</span>
                  {onFitSectionToNodes && !noteReadOnly && (
                    <button
                      type="button"
                      onClick={onFitSectionToNodes}
                      className="shrink-0 rounded-md border border-cyan-400/50 bg-cyan-500/20 px-2 py-0.5 text-[10px] font-semibold text-cyan-100 hover:bg-cyan-500/35"
                    >
                      Fit to Nodes
                    </button>
                  )}
                </div>
              )}
            </div>

            <div>
              <label className="mb-1 block text-[11px] text-slate-400">Title</label>
              <input
                value={cfg.title ?? 'Note'}
                disabled={noteReadOnly}
                onChange={(e) => {
                  onChangeConfig({ ...cfg, title: e.target.value });
                  onChangeLabel(e.target.value || 'Note');
                }}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100 disabled:opacity-50"
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] text-slate-400">Color Theme</label>
              <div className="flex flex-wrap gap-1.5">
                {STICKY_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    disabled={noteReadOnly}
                    onClick={() => onChangeConfig({ ...cfg, color: c })}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] capitalize ${
                      color === c
                        ? 'border-slate-50 bg-slate-800 font-bold text-slate-50'
                        : 'border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200'
                    } disabled:opacity-40`}
                  >
                    <span className={`h-2.5 w-2.5 rounded-full ${STICKY_PALETTE[c].dot}`} />
                    {c}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="mb-1 block text-[11px] text-slate-400">Status Badge</label>
              <div className="flex flex-wrap gap-1.5">
                {STICKY_BADGE_KEYS.map((b) => (
                  <button
                    key={b}
                    type="button"
                    disabled={noteReadOnly}
                    onClick={() => onChangeConfig({ ...cfg, badge: b })}
                    className={`rounded-lg border px-2 py-1 text-[10.5px] font-semibold ${
                      badge === b
                        ? 'border-slate-50/80 bg-slate-800 text-slate-50'
                        : 'border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200'
                    } disabled:opacity-40`}
                  >
                    {STICKY_BADGES[b].label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="mb-1 block text-[11px] text-slate-400">Text Size</label>
                <div className="grid grid-cols-3 gap-1">
                  {(['sm', 'md', 'lg'] as StickyNoteFontSize[]).map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      disabled={noteReadOnly}
                      onClick={() => onChangeConfig({ ...cfg, fontSize: sz })}
                      className={`rounded border py-1 text-[11px] font-bold uppercase ${
                        fontSize === sz
                          ? 'border-indigo-400 bg-indigo-500/25 text-indigo-100'
                          : 'border-slate-700 bg-slate-950 text-slate-400'
                      } disabled:opacity-40`}
                    >
                      {sz === 'sm' ? 'S' : sz === 'md' ? 'M' : 'L'}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-400">Width (px)</label>
                <input
                  type="number"
                  min={180}
                  max={2400}
                  disabled={noteReadOnly}
                  value={cfg.width ?? 280}
                  onChange={(e) => onChangeConfig({ ...cfg, width: Number(e.target.value) })}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-slate-100 disabled:opacity-50"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-400">Height (px)</label>
                <input
                  type="number"
                  min={90}
                  max={1800}
                  disabled={noteReadOnly}
                  value={cfg.height ?? 160}
                  onChange={(e) => onChangeConfig({ ...cfg, height: Number(e.target.value) })}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-slate-100 disabled:opacity-50"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-800 bg-slate-950/70 px-2.5 py-2 text-[11px]">
              <label className="flex cursor-pointer items-center gap-1.5 text-slate-300">
                <input
                  type="checkbox"
                  checked={collapsed}
                  disabled={isLocked}
                  onChange={(e) => onChangeConfig({ ...cfg, collapsed: e.target.checked })}
                  className="rounded border-slate-600"
                />
                Collapsed Pill
              </label>
              <label className="flex cursor-pointer items-center gap-1.5 text-amber-200">
                <input
                  type="checkbox"
                  checked={pinned}
                  disabled={isLocked}
                  onChange={(e) => onChangeConfig({ ...cfg, pinned: e.target.checked })}
                  className="rounded border-slate-600"
                />
                Pin / Lock Note
              </label>
            </div>

            <div>
              <label className="mb-1 block text-[11px] text-slate-400">Quick Templates</label>
              <div className="grid grid-cols-2 gap-1.5">
                {STICKY_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    disabled={noteReadOnly}
                    onClick={() => {
                      onChangeConfig({ ...cfg, ...tpl.patch });
                      if (tpl.patch.title) onChangeLabel(tpl.patch.title);
                    }}
                    className="rounded-lg border border-slate-700/90 bg-slate-950 px-2.5 py-1.5 text-left text-[11px] text-slate-200 transition hover:border-indigo-500/60 hover:bg-slate-900 disabled:opacity-40"
                  >
                    {tpl.name}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="text-[11px] text-slate-400">Markdown Content</label>
                <span className="font-mono text-[10px] text-slate-500">
                  ### · **bold** · - [ ] · #1
                </span>
              </div>
              <textarea
                rows={7}
                value={cfg.text ?? ''}
                disabled={noteReadOnly}
                onChange={(e) => onChangeConfig({ ...cfg, text: e.target.value })}
                placeholder="รองรับ Markdown: ### หัวข้อ, **ตัวหนา**, - [ ] checklist, `code`, [ลิงก์](https://...), และ #9 กระโดดไปโหนด..."
                className="w-full rounded-lg border border-slate-700 bg-slate-950 p-2 font-mono text-xs text-slate-100 outline-none focus:border-amber-500 disabled:opacity-50"
              />
            </div>
          </div>
        );
      })()}

      {/* 6. MERGE */}
      {nodeType === 'merge' && (() => {
        const cfg = config as unknown as MergeConfig;
        const extras = cfg.extraFields ?? [];
        return (
          <div className="space-y-3">
            <label className="flex items-center gap-2 text-slate-300">
              <input
                type="checkbox"
                checked={cfg.includeOriginalRow ?? true}
                disabled={configReadOnly}
                onChange={(e) =>
                  onChangeConfig({ ...cfg, includeOriginalRow: e.target.checked })
                }
                className="accent-cyan-500"
              />
              Include Original Input Row
            </label>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] text-slate-400">Extra Extracted Fields</span>
                {!configReadOnly && (
                  <button
                    type="button"
                    onClick={() =>
                      onChangeConfig({
                        ...cfg,
                        extraFields: [...extras, { key: '', expression: '' }],
                      })
                    }
                    className="text-[11px] text-cyan-400 hover:text-cyan-300"
                  >
                    + Add Field
                  </button>
                )}
              </div>
              {extras.map((ef, idx) => (
                <div key={idx} className="space-y-1.5 rounded-lg border border-slate-800 bg-slate-950 p-2">
                  <div className="flex items-center gap-1">
                    <input
                      value={ef.key}
                      disabled={configReadOnly}
                      onChange={(e) =>
                        onChangeConfig({
                          ...cfg,
                          extraFields: extras.map((it, i) =>
                            i === idx ? { ...it, key: e.target.value } : it
                          ),
                        })
                      }
                      placeholder="Field key"
                      className="flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-100"
                    />
                    {!configReadOnly && (
                      <button
                        type="button"
                        onClick={() =>
                          onChangeConfig({
                            ...cfg,
                            extraFields: extras.filter((_, i) => i !== idx),
                          })
                        }
                        className="text-slate-500 hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                  <ExpressionInput
                    value={ef.expression}
                    disabled={configReadOnly}
                    onChange={(next) =>
                      onChangeConfig({
                        ...cfg,
                        extraFields: extras.map((it, i) =>
                          i === idx ? { ...it, expression: next } : it
                        ),
                      })
                    }
                    analysis={upstreamAnalysis}
                    onRunUpstreamNode={onRunUpstreamNode}
                    onHoverNode={onHoverNode}
                    insertMode="cursor"
                    placeholder="{{#2.body.data.id}}"
                    buttonLabel="Vars"
                    inputClassName="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[11px] text-indigo-200 outline-none focus:border-indigo-500"
                  />
                </div>
              ))}
            </div>
          </div>
        );
      })()}

      {/* 7. HTTP REQUEST */}
      {nodeType === 'http_request' && (() => {
        const cfg = config as unknown as HttpRequestConfig;
        const headers = cfg.headers ?? [];
        const queryParams = cfg.queryParams ?? [];
        const isInsideLoop = upstreamAnalysis.enclosingLoops.length > 0;
        const parentIsHttp = upstreamAnalysis.immediateParent?.type === 'http_request';

        // Live JSON Template preview
        const jsonRefs =
          cfg.bodyMode === 'json' && (cfg.rawBody ?? '').includes('{{')
            ? describeExpressionReferences(cfg.rawBody ?? '', upstreamAnalysis)
            : [];
        let jsonPreviewText: string | null = null;
        let jsonPreviewErr: string | null = null;
        if (cfg.bodyMode === 'json' && jsonRefs.length > 0) {
          try {
            const resolved = resolveJsonTemplate(
              cfg.rawBody ?? '{}',
              upstreamAnalysis.previewContext
            );
            jsonPreviewText = buildJsonDisplayPreview(resolved, JSON_DEBUG_PREVIEW_OPTIONS).text;
          } catch (err) {
            jsonPreviewErr = err instanceof Error ? err.message : 'Invalid JSON template';
          }
        }

        const selectedConnection = connections.find((c) => c.id === cfg.connectionId);
        const activeBaseUrl = selectedConnection?.envs?.[activeEnv]?.baseUrl?.trim() ?? '';
        const methodColorClass =
          cfg.method === 'GET'
            ? 'text-emerald-300 border-emerald-500/40'
            : cfg.method === 'DELETE'
              ? 'text-rose-300 border-rose-500/40'
              : cfg.method === 'PUT' || cfg.method === 'PATCH'
                ? 'text-amber-300 border-amber-500/40'
                : 'text-sky-300 border-sky-500/40';

        return (
          <div className="space-y-3">
            {/* API Wiki Integration Bar */}
            <div className="rounded-xl border border-indigo-500/25 bg-indigo-500/5 p-2.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-indigo-200">
                  <BookOpen className="h-3.5 w-3.5 text-indigo-400" />
                  API Wiki Spec
                </div>
                <div className="flex items-center gap-1.5">
                  {onOpenWikiPicker && !configReadOnly && (
                    <button
                      type="button"
                      onClick={onOpenWikiPicker}
                      className="rounded-md border border-indigo-500/40 bg-indigo-500/15 px-2 py-0.5 text-[10px] font-medium text-indigo-200 hover:bg-indigo-500/25"
                    >
                      Pick from Wiki
                    </button>
                  )}
                  {onSaveHttpNodeToWiki && (
                    <button
                      type="button"
                      onClick={onSaveHttpNodeToWiki}
                      className="rounded-md border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-200 hover:bg-amber-500/25"
                    >
                      Save to Wiki
                    </button>
                  )}
                </div>
              </div>
              {cfg.wikiPageId ? (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-indigo-500/30 bg-slate-950/70 px-2.5 py-1.5 text-[11px]">
                  <span className="truncate font-mono text-indigo-300">
                    Linked: {cfg.wikiPageId}
                  </span>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {onOpenWikiPeek && (
                      <button
                        type="button"
                        onClick={() => onOpenWikiPeek(cfg.wikiPageId!)}
                        className="inline-flex items-center gap-1 rounded bg-indigo-600/25 px-2 py-0.5 text-[10px] font-semibold text-indigo-200 hover:bg-indigo-600/40"
                      >
                        <ExternalLink className="h-2.5 w-2.5" /> View Spec
                      </button>
                    )}
                    {!configReadOnly && (
                      <button
                        type="button"
                        onClick={() => onChangeConfig({ ...cfg, wikiPageId: undefined })}
                        className="text-[10px] text-slate-400 hover:text-rose-400"
                        title="Unlink Wiki Spec"
                      >
                        Unlink
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="text-[10px] text-slate-400">
                  เลือกสเปกจากชั้นหนังสือ API Wiki มาเติมอัตโนมัติ หรือเซฟโหนดนี้เก็บเข้า Wiki
                </div>
              )}
            </div>

            <div>
              <label className="mb-1 block text-[11px] text-slate-400">
                Connection (Header Auth & Base URL)
              </label>
              <select
                value={cfg.connectionId ?? ''}
                disabled={configReadOnly}
                onChange={(e) =>
                  onChangeConfig({ ...cfg, connectionId: e.target.value || undefined })
                }
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
              >
                <option value="">(None / Use Full URL)</option>
                {connections
                  .filter((c) => (c.kind ?? 'http') !== 'database')
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <select
                    value={cfg.method ?? 'POST'}
                    disabled={configReadOnly}
                    onChange={(e) => onChangeConfig({ ...cfg, method: e.target.value })}
                    className={`rounded-lg border bg-slate-950 px-2 py-1 font-mono text-[11px] font-bold outline-none focus:border-indigo-500 ${methodColorClass}`}
                  >
                    {['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                  <label className="text-[11px] font-medium text-slate-400">
                    Endpoint Path / URL
                  </label>
                </div>
                {activeBaseUrl && (
                  <span
                    title={`Active Base URL (${activeEnv}): ${activeBaseUrl}`}
                    className="max-w-[55%] truncate rounded border border-slate-800 bg-slate-950 px-1.5 py-0.5 font-mono text-[10px] text-slate-400"
                  >
                    {activeEnv}: {activeBaseUrl}
                  </span>
                )}
              </div>
              <ExpressionInput
                value={cfg.path ?? ''}
                disabled={configReadOnly}
                onChange={(next) => onChangeConfig({ ...cfg, path: next })}
                analysis={upstreamAnalysis}
                onRunUpstreamNode={onRunUpstreamNode}
                onHoverNode={onHoverNode}
                insertMode="cursor"
                multiline
                stripNewlines
                previewPrefix={activeBaseUrl || undefined}
                placeholder="/process/2/{{#1.account_id}}/{{#1.process_id}}/{{#2.body._id}}/progress"
                buttonLabel="{x}"
              />
            </div>

            {cfg.method !== 'GET' && (
              <div className="space-y-2">
                <label className="block text-[11px] text-slate-400">Request Body Mode</label>
                <div className="flex rounded-lg border border-slate-700 bg-slate-950 p-0.5">
                  {(['mapped', 'json', 'multipart', 'none'] as const).map((bm) => (
                    <button
                      key={bm}
                      type="button"
                      disabled={configReadOnly}
                      onClick={() => {
                        if (bm === 'multipart' && (!cfg.multipartFields || cfg.multipartFields.length === 0)) {
                          const defaultField: MultipartField = {
                            key: 'file',
                            type: 'file',
                            enabled: true,
                            value: '',
                            fileSource: 'uploaded',
                            fileId: '',
                            fileName: '',
                            mimeType: '',
                            base64Data: '',
                            fileUrl: '',
                            localPath: '',
                          };
                          onChangeConfig({ ...cfg, bodyMode: bm, multipartFields: [defaultField] });
                        } else {
                          onChangeConfig({ ...cfg, bodyMode: bm });
                        }
                      }}
                      className={`flex-1 rounded-md py-1 text-[11px] ${
                        cfg.bodyMode === bm ? 'bg-sky-600 font-semibold text-white' : 'text-slate-400'
                      }`}
                    >
                      {bm === 'mapped'
                        ? 'Object Expr'
                        : bm === 'json'
                          ? 'JSON'
                          : bm === 'multipart'
                            ? 'Form / File'
                            : 'None'}
                    </button>
                  ))}
                </div>

                {cfg.bodyMode === 'mapped' && (
                  <div className="space-y-1.5">
                    <ExpressionInput
                      value={cfg.bodyExpression ?? '{{input}}'}
                      disabled={configReadOnly}
                      onChange={(next) =>
                        onChangeConfig({ ...cfg, bodyExpression: next })
                      }
                      analysis={upstreamAnalysis}
                      onRunUpstreamNode={onRunUpstreamNode}
                      onHoverNode={onHoverNode}
                      insertMode="replace"
                      placeholder="{{input}} or pick any upstream node"
                      buttonLabel="Pick"
                      inputClassName="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-indigo-200 outline-none focus:border-indigo-500"
                    />
                    {!configReadOnly && (
                      <div className="flex flex-wrap items-center gap-1 text-[10px]">
                        <span className="text-slate-500">Quick:</span>
                        {upstreamAnalysis.immediateParent && (
                          <button
                            type="button"
                            onClick={() =>
                              onChangeConfig({ ...cfg, bodyExpression: '{{input}}' })
                            }
                            className={`rounded border px-1.5 py-0.5 font-mono transition ${
                              (cfg.bodyExpression ?? '{{input}}') === '{{input}}'
                                ? 'border-cyan-500/60 bg-cyan-500/20 text-cyan-200'
                                : 'border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            ⚡ Input (#{upstreamAnalysis.immediateParent.nodeNumber}{' '}
                            {upstreamAnalysis.immediateParent.label})
                          </button>
                        )}
                        {parentIsHttp && upstreamAnalysis.immediateParent && (
                          <button
                            type="button"
                            onClick={() =>
                              onChangeConfig({
                                ...cfg,
                                bodyExpression: `{{${upstreamAnalysis.immediateParent!.id}.body}}`,
                              })
                            }
                            className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 font-mono text-slate-400 hover:border-sky-500/50 hover:text-sky-200"
                          >
                            #{upstreamAnalysis.immediateParent.nodeNumber} Body
                          </button>
                        )}
                        {isInsideLoop && (
                          <button
                            type="button"
                            onClick={() =>
                              onChangeConfig({ ...cfg, bodyExpression: '{{loop.item}}' })
                            }
                            className={`rounded border px-1.5 py-0.5 font-mono transition ${
                              cfg.bodyExpression === '{{loop.item}}'
                                ? 'border-amber-500/60 bg-amber-500/20 text-amber-200'
                                : 'border-slate-700 bg-slate-950 text-slate-400 hover:text-amber-200'
                            }`}
                          >
                            🔁 Loop Item
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {cfg.bodyMode === 'json' && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[10px] text-slate-400">
                      <span>พิมพ์ {'{{'} หรือลากตัวแปรมาวางใน JSON ได้เลย</span>
                      <VariablePickerPopover
                        groups={upstreamAnalysis.groups}
                        chainPath={upstreamAnalysis.chainPath}
                        onRunUpstreamNode={onRunUpstreamNode}
                        onHoverNode={onHoverNode}
                        disabled={configReadOnly}
                        onInsert={(expr) => {
                          if (jsonEditorRef.current) {
                            jsonEditorRef.current.insertAtCursor(expr);
                          } else {
                            onChangeConfig({
                              ...cfg,
                              rawBody: `${cfg.rawBody ?? ''}${expr}`,
                            });
                          }
                        }}
                        buttonLabel="Insert Var"
                      />
                    </div>
                    <div
                      onDragOver={(e) => {
                        if (configReadOnly) return;
                        if (
                          e.dataTransfer.types.includes(DRAG_EXPR_MIME) ||
                          e.dataTransfer.types.includes('text/plain')
                        ) {
                          e.preventDefault();
                          e.dataTransfer.dropEffect = 'copy';
                          if (!jsonDragOver) setJsonDragOver(true);
                        }
                      }}
                      onDragLeave={() => setJsonDragOver(false)}
                      onDrop={(e) => {
                        if (configReadOnly) return;
                        const dropped =
                          e.dataTransfer.getData(DRAG_EXPR_MIME) ||
                          e.dataTransfer.getData('text/plain');
                        if (!dropped || !dropped.includes('{{')) return;
                        e.preventDefault();
                        setJsonDragOver(false);
                        if (jsonEditorRef.current) {
                          jsonEditorRef.current.insertAtCursor(dropped);
                        } else {
                          onChangeConfig({ ...cfg, rawBody: `${cfg.rawBody ?? ''}${dropped}` });
                        }
                      }}
                      className={`rounded-xl transition ${
                        jsonDragOver ? 'ring-2 ring-cyan-400' : ''
                      }`}
                    >
                      <SyntaxEditor
                        ref={jsonEditorRef}
                        value={cfg.rawBody ?? '{}'}
                        onChange={(next) => onChangeConfig({ ...cfg, rawBody: next })}
                        language="json"
                        readOnly={configReadOnly}
                        completions={jsonCompletions}
                        height={expandedModal ? '240px' : '180px'}
                      />
                    </div>

                    {/* Source Attribution & Resolved JSON Preview */}
                    {jsonRefs.length > 0 && (
                      <div className="space-y-1.5 rounded-xl border border-slate-800 bg-slate-950 p-2">
                        <div className="flex flex-wrap items-center gap-1 text-[10px]">
                          <span className="text-slate-500">Sources:</span>
                          {jsonRefs.map((r, i) => (
                            <span
                              key={`${r.raw}_${i}`}
                              title={`{{${r.raw}}}`}
                              onMouseEnter={() => {
                                if (r.sourceNodeId) onHoverNode?.(r.sourceNodeId);
                              }}
                              onMouseLeave={() => onHoverNode?.(null)}
                              className={`inline-flex cursor-default items-center gap-1 rounded border px-1.5 py-0.2 ${
                                r.isUnknownNode
                                  ? 'border-rose-500/40 bg-rose-500/15 text-rose-300'
                                  : r.isResolved
                                    ? 'border-indigo-500/35 bg-indigo-500/15 text-indigo-200'
                                    : 'border-amber-500/35 bg-amber-500/10 text-amber-200'
                              }`}
                            >
                              {r.sourceNodeNumber !== undefined && (
                                <span className="font-mono font-bold">#{r.sourceNodeNumber}</span>
                              )}
                              <span>{r.sourceLabel}</span>
                              <span className="text-slate-500">›</span>
                              <span className="font-mono text-[9.5px]">{r.fieldPath}</span>
                            </span>
                          ))}
                        </div>

                        {jsonPreviewErr ? (
                          <div className="text-[10px] text-rose-300">
                            JSON Preview Error: {jsonPreviewErr}
                          </div>
                        ) : (
                          jsonPreviewText && (
                            <div>
                              <div className="mb-1 flex items-center gap-1 text-[10px] font-medium text-emerald-400">
                                <Sparkles className="h-2.5 w-2.5" /> Live Payload Preview
                              </div>
                              <pre className="max-h-36 overflow-auto rounded-lg border border-slate-800 bg-slate-900/90 p-2 font-mono text-[10px] text-emerald-300">
                                {jsonPreviewText}
                              </pre>
                            </div>
                          )
                        )}
                      </div>
                    )}
                  </div>
                )}

                {cfg.bodyMode === 'multipart' && (() => {
                  const mpFields: MultipartField[] = cfg.multipartFields ?? [];
                  const updateMpField = (idx: number, patch: Partial<MultipartField>) => {
                    onChangeConfig({
                      ...cfg,
                      multipartFields: mpFields.map((f, i) => (i === idx ? { ...f, ...patch } : f)),
                    });
                  };
                  const formatBytes = (b: number) =>
                    b < 1024
                      ? `${b} B`
                      : b < 1024 * 1024
                        ? `${(b / 1024).toFixed(1)} KB`
                        : `${(b / (1024 * 1024)).toFixed(2)} MB`;

                  return (
                    <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/70 p-2.5">
                      <div className="flex items-center justify-between text-[10px] text-slate-400">
                        <span className="inline-flex items-center gap-1 font-medium text-sky-300">
                          <Paperclip className="h-3 w-3" /> multipart/form-data (auto boundary)
                        </span>
                        <span>รองรับ Local Path, อัปโหลด, Base64, URL และ {'{{expr}}'}</span>
                      </div>

                      {mpFields.length === 0 && (
                        <div className="rounded-lg border border-dashed border-slate-800 py-3 text-center text-[11px] text-slate-500">
                          ยังไม่มีฟิลด์ — กดเพิ่ม File หรือ Text ด้านล่าง
                        </div>
                      )}

                      {mpFields.map((mf, idx) => {
                        const matchedFile =
                          mf.type === 'file' && mf.fileSource === 'uploaded' && mf.fileId
                            ? uploadedFiles.find((u) => u.id === mf.fileId)
                            : undefined;

                        return (
                          <div
                            key={idx}
                            className={`space-y-2 rounded-lg border p-2 ${
                              mf.enabled !== false
                                ? 'border-slate-800 bg-slate-900/80'
                                : 'border-slate-800/50 bg-slate-950/40 opacity-60'
                            }`}
                          >
                            <div className="flex items-center gap-1.5">
                              <input
                                type="checkbox"
                                disabled={configReadOnly}
                                checked={mf.enabled !== false}
                                onChange={(e) => updateMpField(idx, { enabled: e.target.checked })}
                                className="h-3.5 w-3.5 rounded accent-sky-500"
                              />
                              <input
                                type="text"
                                disabled={configReadOnly}
                                value={mf.key}
                                onChange={(e) => updateMpField(idx, { key: e.target.value })}
                                placeholder="Field key (e.g. file, document)"
                                className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-slate-100 outline-none focus:border-sky-500"
                              />
                              <select
                                disabled={configReadOnly}
                                value={mf.type}
                                onChange={(e) =>
                                  updateMpField(idx, {
                                    type: e.target.value as 'text' | 'file',
                                    fileSource: mf.fileSource || 'uploaded',
                                  })
                                }
                                className="rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-[11px] font-medium text-sky-300"
                              >
                                <option value="file">File</option>
                                <option value="text">Text</option>
                              </select>
                              {!configReadOnly && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onChangeConfig({
                                      ...cfg,
                                      multipartFields: mpFields.filter((_, i) => i !== idx),
                                    })
                                  }
                                  className="rounded p-1 text-slate-500 hover:bg-rose-500/15 hover:text-rose-400"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>

                            {mf.type === 'text' ? (
                              <ExpressionInput
                                value={mf.value ?? ''}
                                disabled={configReadOnly}
                                onChange={(next) => updateMpField(idx, { value: next })}
                                analysis={upstreamAnalysis}
                                onRunUpstreamNode={onRunUpstreamNode}
                                onHoverNode={onHoverNode}
                                placeholder="Text value or {{input.field}}"
                                buttonLabel="{x}"
                                inputClassName="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-slate-200 outline-none focus:border-sky-500"
                              />
                            ) : (
                              <div className="space-y-1.5">
                                {/* File Source selector */}
                                <div className="flex rounded-md border border-slate-800 bg-slate-950 p-0.5 text-[10px]">
                                  {(
                                    [
                                      { id: 'uploaded', label: 'Uploaded' },
                                      { id: 'local_path', label: 'Local Path' },
                                      { id: 'base64', label: 'Base64' },
                                      { id: 'url', label: 'URL' },
                                    ] as const
                                  ).map((src) => (
                                    <button
                                      key={src.id}
                                      type="button"
                                      disabled={configReadOnly}
                                      onClick={() => updateMpField(idx, { fileSource: src.id })}
                                      className={`flex-1 rounded py-0.5 font-medium transition ${
                                        (mf.fileSource ?? 'uploaded') === src.id
                                          ? 'bg-indigo-600 text-white'
                                          : 'text-slate-400 hover:text-slate-200'
                                      }`}
                                    >
                                      {src.label}
                                    </button>
                                  ))}
                                </div>

                                {(mf.fileSource ?? 'uploaded') === 'uploaded' && (
                                  <div className="space-y-1.5">
                                    {!configReadOnly && (
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[11px] font-semibold text-sky-200 hover:bg-sky-500/25">
                                          <FileUp className="h-3.5 w-3.5" />
                                          {uploadingFieldIdx === idx ? 'Uploading...' : 'Upload File'}
                                          <input
                                            type="file"
                                            className="hidden"
                                            disabled={uploadingFieldIdx === idx}
                                            onChange={async (e) => {
                                              const f = e.target.files?.[0];
                                              e.target.value = '';
                                              if (!f) return;
                                              setUploadingFieldIdx(idx);
                                              try {
                                                const saved = await api.uploadFile(f);
                                                setUploadedFiles((prev) => [
                                                  saved,
                                                  ...prev.filter((u) => u.id !== saved.id),
                                                ]);
                                                updateMpField(idx, {
                                                  fileSource: 'uploaded',
                                                  fileId: saved.id,
                                                  fileName: saved.originalName,
                                                  mimeType: saved.mimeType,
                                                });
                                                onNotify?.(`Uploaded "${saved.originalName}" (${formatBytes(saved.sizeBytes)})`);
                                              } catch (err) {
                                                onNotify?.(
                                                  err instanceof Error ? err.message : 'File upload failed'
                                                );
                                              } finally {
                                                setUploadingFieldIdx(null);
                                              }
                                            }}
                                          />
                                        </label>

                                        {uploadedFiles.length > 0 && (
                                          <select
                                            value={matchedFile ? matchedFile.id : ''}
                                            onChange={(e) => {
                                              const chosen = uploadedFiles.find((u) => u.id === e.target.value);
                                              if (!chosen) return;
                                              updateMpField(idx, {
                                                fileId: chosen.id,
                                                fileName: chosen.originalName,
                                                mimeType: chosen.mimeType,
                                              });
                                            }}
                                            className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-200"
                                          >
                                            <option value="">-- หรือเลือกไฟล์ที่อัปโหลดไว้ ({uploadedFiles.length}) --</option>
                                            {uploadedFiles.map((u) => (
                                              <option key={u.id} value={u.id}>
                                                {u.originalName} ({formatBytes(u.sizeBytes)} · {u.uploadedBy})
                                              </option>
                                            ))}
                                          </select>
                                        )}
                                      </div>
                                    )}

                                    <ExpressionInput
                                      value={mf.fileId ?? ''}
                                      disabled={configReadOnly}
                                      onChange={(next) => updateMpField(idx, { fileId: next })}
                                      analysis={upstreamAnalysis}
                                      onRunUpstreamNode={onRunUpstreamNode}
                                      onHoverNode={onHoverNode}
                                      placeholder="file_... or {{loop.item.fileId}}"
                                      buttonLabel="{x}"
                                      inputClassName="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-indigo-200 outline-none focus:border-sky-500"
                                    />

                                    {matchedFile && (
                                      <div className="flex items-center justify-between gap-2 rounded-md border border-emerald-500/30 bg-emerald-950/30 px-2 py-1 text-[10px] text-emerald-200">
                                        <span className="truncate">
                                          📎 <strong>{matchedFile.originalName}</strong> ·{' '}
                                          {formatBytes(matchedFile.sizeBytes)} · {matchedFile.mimeType}
                                        </span>
                                        <a
                                          href={api.getUploadedFileDownloadUrl(matchedFile.id)}
                                          target="_blank"
                                          rel="noreferrer"
                                          className="inline-flex shrink-0 items-center gap-0.5 text-sky-300 hover:underline"
                                        >
                                          <Download className="h-3 w-3" /> Get
                                        </a>
                                      </div>
                                    )}
                                  </div>
                                )}

                                {mf.fileSource === 'base64' && (
                                  <ExpressionInput
                                    value={mf.base64Data ?? ''}
                                    disabled={configReadOnly}
                                    onChange={(next) => updateMpField(idx, { base64Data: next })}
                                    analysis={upstreamAnalysis}
                                    onRunUpstreamNode={onRunUpstreamNode}
                                    onHoverNode={onHoverNode}
                                    placeholder="{{input.fileBase64}} or data:image/png;base64,..."
                                    buttonLabel="{x}"
                                    inputClassName="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-slate-200 outline-none focus:border-sky-500"
                                  />
                                )}

                                {mf.fileSource === 'local_path' && (() => {
                                  const chk = localCheckState[idx];
                                  const effectiveRoots = localRootsCfg?.effectiveRoots ?? [];
                                  const handleAddRoot = async () => {
                                    const raw = newLocalRootInput.trim();
                                    if (!raw) return;
                                    setSavingLocalRoots(true);
                                    setLocalRootsError(null);
                                    try {
                                      const nextRoots = [
                                        ...(localRootsCfg?.configuredRoots ?? []),
                                        raw,
                                      ];
                                      const updated = await api.updateLocalFileRoots(nextRoots);
                                      setLocalRootsCfg(updated);
                                      setNewLocalRootInput('');
                                      onNotify?.(`Added allowed folder: ${raw}`);
                                    } catch (err) {
                                      setLocalRootsError(
                                        err instanceof Error ? err.message : String(err)
                                      );
                                    } finally {
                                      setSavingLocalRoots(false);
                                    }
                                  };
                                  const handleRemoveRoot = async (targetPath: string) => {
                                    setSavingLocalRoots(true);
                                    setLocalRootsError(null);
                                    try {
                                      const nextRoots = (localRootsCfg?.configuredRoots ?? []).filter(
                                        (r) => r !== targetPath
                                      );
                                      const updated = await api.updateLocalFileRoots(nextRoots);
                                      setLocalRootsCfg(updated);
                                    } catch (err) {
                                      setLocalRootsError(
                                        err instanceof Error ? err.message : String(err)
                                      );
                                    } finally {
                                      setSavingLocalRoots(false);
                                    }
                                  };
                                  const handleTestLocalPath = async () => {
                                    const rawExpr = (mf.localPath ?? '').trim();
                                    if (!rawExpr) return;
                                    const resolvedExpr = rawExpr.includes('{{')
                                      ? resolveTemplateString(rawExpr, upstreamAnalysis.previewContext)
                                      : rawExpr;
                                    setLocalCheckState((prev) => ({
                                      ...prev,
                                      [idx]: { checking: true },
                                    }));
                                    try {
                                      const res = await api.checkLocalFilePath(resolvedExpr);
                                      setLocalCheckState((prev) => ({
                                        ...prev,
                                        [idx]: { checking: false, ...res },
                                      }));
                                    } catch (err) {
                                      setLocalCheckState((prev) => ({
                                        ...prev,
                                        [idx]: {
                                          checking: false,
                                          ok: false,
                                          exists: false,
                                          error: err instanceof Error ? err.message : String(err),
                                        },
                                      }));
                                    }
                                  };

                                  return (
                                    <div className="space-y-2">
                                      <div className="flex items-start gap-1.5">
                                        <div className="min-w-0 flex-1">
                                          <ExpressionInput
                                            value={mf.localPath ?? ''}
                                            disabled={configReadOnly}
                                            onChange={(next) => updateMpField(idx, { localPath: next })}
                                            analysis={upstreamAnalysis}
                                            onRunUpstreamNode={onRunUpstreamNode}
                                            onHoverNode={onHoverNode}
                                            placeholder="D:\LegalFiles\{{loop.item.Path}}\{{loop.item.ReferenceFileServer}} หรือ {{loop.item.Path}}/{{loop.item.ReferenceFileServer}}"
                                            buttonLabel="{x}"
                                            inputClassName="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-amber-200 outline-none focus:border-amber-500"
                                          />
                                        </div>
                                        <button
                                          type="button"
                                          disabled={chk?.checking || !(mf.localPath ?? '').trim()}
                                          onClick={handleTestLocalPath}
                                          title="ตรวจสอบว่าไฟล์นี้มีอยู่จริงบนดิสก์และอยู่ใน Allowed Folder หรือไม่"
                                          className="shrink-0 rounded-md border border-amber-500/40 bg-amber-500/15 px-2 py-1 text-[10px] font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-45"
                                        >
                                          {chk?.checking ? 'Checking...' : 'Test Path'}
                                        </button>
                                      </div>

                                      {chk && !chk.checking && (
                                        <div
                                          className={`rounded-md border px-2 py-1 text-[10px] ${
                                            chk.ok && chk.exists
                                              ? 'border-emerald-500/35 bg-emerald-950/35 text-emerald-200'
                                              : 'border-rose-500/35 bg-rose-950/35 text-rose-200'
                                          }`}
                                        >
                                          {chk.ok && chk.exists ? (
                                            <div>
                                              ✓ Found · <strong>{formatBytes(chk.sizeBytes ?? 0)}</strong> ·{' '}
                                              <span className="font-mono">{chk.mimeType}</span>
                                              {chk.resolvedPath && (
                                                <div className="truncate font-mono text-[9.5px] text-emerald-300/80">
                                                  {chk.resolvedPath}
                                                </div>
                                              )}
                                            </div>
                                          ) : (
                                            <div>✗ {chk.error || 'File not found'}</div>
                                          )}
                                        </div>
                                      )}

                                      {/* Allowed Local Folders Sandbox Box */}
                                      <div className="space-y-1.5 rounded-lg border border-slate-800 bg-slate-950/90 p-2 text-[10px]">
                                        <div className="flex items-center justify-between gap-2">
                                          <span className="inline-flex items-center gap-1 font-semibold text-amber-300">
                                            <FolderOpen className="h-3 w-3" />
                                            Allowed Local Folders (Read-Only Sandbox)
                                          </span>
                                          <span className="text-slate-500">
                                            max {localRootsCfg?.maxFileMb ?? 100} MB/file
                                          </span>
                                        </div>

                                        {effectiveRoots.length === 0 ? (
                                          <div className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-amber-200">
                                            วิธีเลือกโฟลเดอร์ต้นทาง: เปิดโฟลเดอร์ไฟล์ใน Windows Explorer → คัดลอก Path จากช่อง Address Bar (เช่น{' '}
                                            <span className="font-mono">D:\LegalAdviceFiles</span>) มาวางด้านล่างแล้วกด <strong>+ Allow Folder</strong>
                                          </div>
                                        ) : (
                                          <div className="space-y-1">
                                            {effectiveRoots.map((rt) => (
                                              <div
                                                key={`${rt.source}_${rt.path}`}
                                                className="flex items-center justify-between gap-1.5 rounded border border-slate-800 bg-slate-900/90 px-2 py-1"
                                              >
                                                <div className="flex min-w-0 items-center gap-1.5">
                                                  <span
                                                    title={rt.exists ? 'Folder exists' : 'Folder not found on disk'}
                                                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                                      rt.exists ? 'bg-emerald-400' : 'bg-rose-400'
                                                    }`}
                                                  />
                                                  <span className="truncate font-mono text-slate-200" title={rt.path}>
                                                    {rt.path}
                                                  </span>
                                                  {rt.source === 'env' && (
                                                    <span className="rounded bg-slate-800 px-1 text-[9px] text-slate-400">
                                                      env
                                                    </span>
                                                  )}
                                                </div>
                                                {rt.source === 'settings' && !configReadOnly && (
                                                  <button
                                                    type="button"
                                                    disabled={savingLocalRoots}
                                                    onClick={() => handleRemoveRoot(rt.path)}
                                                    title="Remove allowed folder"
                                                    className="shrink-0 text-slate-500 hover:text-rose-400"
                                                  >
                                                    <X className="h-3 w-3" />
                                                  </button>
                                                )}
                                              </div>
                                            ))}
                                          </div>
                                        )}

                                        {!configReadOnly && (
                                          <div className="flex items-center gap-1 pt-0.5">
                                            <input
                                              type="text"
                                              value={newLocalRootInput}
                                              onChange={(e) => setNewLocalRootInput(e.target.value)}
                                              onKeyDown={(e) => {
                                                if (e.key === 'Enter') {
                                                  e.preventDefault();
                                                  void handleAddRoot();
                                                }
                                              }}
                                              placeholder="D:\LegalAdviceFiles หรือ \\NAS\share\files"
                                              className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[10px] text-slate-100 outline-none focus:border-amber-500"
                                            />
                                            <button
                                              type="button"
                                              disabled={savingLocalRoots || !newLocalRootInput.trim()}
                                              onClick={() => void handleAddRoot()}
                                              className="shrink-0 rounded border border-amber-500/40 bg-amber-500/15 px-2 py-1 text-[10px] font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-45"
                                            >
                                              + Allow Folder
                                            </button>
                                          </div>
                                        )}

                                        {localRootsError && (
                                          <div className="text-[10px] text-rose-300">
                                            ⚠ {localRootsError}
                                          </div>
                                        )}
                                      </div>
                                    </div>
                                  );
                                })()}

                                {mf.fileSource === 'url' && (
                                  <ExpressionInput
                                    value={mf.fileUrl ?? ''}
                                    disabled={configReadOnly}
                                    onChange={(next) => updateMpField(idx, { fileUrl: next })}
                                    analysis={upstreamAnalysis}
                                    onRunUpstreamNode={onRunUpstreamNode}
                                    onHoverNode={onHoverNode}
                                    placeholder="{{loop.item.attachmentUrl}} or https://..."
                                    buttonLabel="{x}"
                                    inputClassName="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-slate-200 outline-none focus:border-sky-500"
                                  />
                                )}

                                {/* Optional Filename & MIME override */}
                                <div className="grid grid-cols-2 gap-1.5">
                                  <div>
                                    <label className="mb-0.5 block text-[10px] text-slate-500">
                                      Filename (optional)
                                    </label>
                                    <ExpressionInput
                                      value={mf.fileName ?? ''}
                                      disabled={configReadOnly}
                                      onChange={(next) => updateMpField(idx, { fileName: next })}
                                      analysis={upstreamAnalysis}
                                      onRunUpstreamNode={onRunUpstreamNode}
                                      onHoverNode={onHoverNode}
                                      placeholder="Auto or {{input.name}}.pdf"
                                      buttonLabel="{x}"
                                      inputClassName="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[10px] text-slate-200 outline-none focus:border-sky-500"
                                    />
                                  </div>
                                  <div>
                                    <label className="mb-0.5 block text-[10px] text-slate-500">
                                      MIME Type (optional)
                                    </label>
                                    <input
                                      type="text"
                                      disabled={configReadOnly}
                                      value={mf.mimeType ?? ''}
                                      onChange={(e) => updateMpField(idx, { mimeType: e.target.value })}
                                      placeholder="Auto (e.g. application/pdf)"
                                      className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[10px] text-slate-200 outline-none focus:border-sky-500"
                                    />
                                  </div>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}

                      {!configReadOnly && (
                        <div className="flex items-center gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() =>
                              onChangeConfig({
                                ...cfg,
                                multipartFields: [
                                  ...mpFields,
                                  {
                                    key: 'file',
                                    type: 'file',
                                    enabled: true,
                                    value: '',
                                    fileSource: 'uploaded',
                                    fileId: '',
                                    fileName: '',
                                    mimeType: '',
                                    base64Data: '',
                                    fileUrl: '',
                                    localPath: '',
                                  } satisfies MultipartField,
                                ],
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[11px] font-semibold text-sky-200 hover:bg-sky-500/25"
                          >
                            <Plus className="h-3 w-3" /> Add File Field
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              onChangeConfig({
                                ...cfg,
                                multipartFields: [
                                  ...mpFields,
                                  {
                                    key: '',
                                    type: 'text',
                                    enabled: true,
                                    value: '',
                                    fileSource: 'uploaded',
                                    fileId: '',
                                    fileName: '',
                                    mimeType: '',
                                    base64Data: '',
                                    fileUrl: '',
                                    localPath: '',
                                  } satisfies MultipartField,
                                ],
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:bg-slate-800"
                          >
                            <Plus className="h-3 w-3" /> Add Text Field
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>
            )}

            {/* Extra Query Params */}
            <div>
              <div className="mb-1 flex items-center justify-between">
                <span className="text-[11px] text-slate-400">Query Params</span>
                {!configReadOnly && (
                  <button
                    type="button"
                    onClick={() =>
                      onChangeConfig({
                        ...cfg,
                        queryParams: [...queryParams, { key: '', value: '', enabled: true }],
                      })
                    }
                    className="text-[11px] text-sky-400"
                  >
                    + Add
                  </button>
                )}
              </div>
              {queryParams.map((q, idx) => (
                <div key={idx} className="mb-1.5 flex items-start gap-1">
                  <input
                    value={q.key}
                    disabled={configReadOnly}
                    onChange={(e) =>
                      onChangeConfig({
                        ...cfg,
                        queryParams: queryParams.map((it, i) =>
                          i === idx ? { ...it, key: e.target.value } : it
                        ),
                      })
                    }
                    placeholder="key"
                    className="w-20 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px]"
                  />
                  <ExpressionInput
                    value={q.value}
                    disabled={configReadOnly}
                    onChange={(next) =>
                      onChangeConfig({
                        ...cfg,
                        queryParams: queryParams.map((it, i) =>
                          i === idx ? { ...it, value: next } : it
                        ),
                      })
                    }
                    analysis={upstreamAnalysis}
                    onRunUpstreamNode={onRunUpstreamNode}
                    onHoverNode={onHoverNode}
                    insertMode="cursor"
                    placeholder="value or {{expr}}"
                    buttonLabel="{x}"
                    className="min-w-0 flex-1"
                    inputClassName="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-slate-100 outline-none focus:border-indigo-500"
                  />
                  {!configReadOnly && (
                    <button
                      type="button"
                      onClick={() =>
                        onChangeConfig({
                          ...cfg,
                          queryParams: queryParams.filter((_, i) => i !== idx),
                        })
                      }
                      className="mt-1 text-slate-500 hover:text-rose-400"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>

            {/* Extra Headers */}
            <div>
              <div className="mb-1 flex items-center justify-between">
                <span className="text-[11px] text-slate-400">Extra Node Headers</span>
                {!configReadOnly && (
                  <button
                    type="button"
                    onClick={() =>
                      onChangeConfig({
                        ...cfg,
                        headers: [...headers, { key: '', value: '', enabled: true }],
                      })
                    }
                    className="text-[11px] text-sky-400"
                  >
                    + Add
                  </button>
                )}
              </div>
              {headers.map((h, idx) => (
                <div key={idx} className="mb-1.5 flex items-start gap-1">
                  <input
                    value={h.key}
                    disabled={configReadOnly}
                    onChange={(e) =>
                      onChangeConfig({
                        ...cfg,
                        headers: headers.map((it, i) =>
                          i === idx ? { ...it, key: e.target.value } : it
                        ),
                      })
                    }
                    placeholder="Header"
                    className="w-24 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px]"
                  />
                  <ExpressionInput
                    value={h.value}
                    disabled={configReadOnly}
                    onChange={(next) =>
                      onChangeConfig({
                        ...cfg,
                        headers: headers.map((it, i) =>
                          i === idx ? { ...it, value: next } : it
                        ),
                      })
                    }
                    analysis={upstreamAnalysis}
                    onRunUpstreamNode={onRunUpstreamNode}
                    onHoverNode={onHoverNode}
                    insertMode="cursor"
                    placeholder="Bearer {{#1.body.token}}"
                    buttonLabel="{x}"
                    className="min-w-0 flex-1"
                    inputClassName="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-slate-100 outline-none focus:border-indigo-500"
                  />
                  {!configReadOnly && (
                    <button
                      type="button"
                      onClick={() =>
                        onChangeConfig({
                          ...cfg,
                          headers: headers.filter((_, i) => i !== idx),
                        })
                      }
                      className="mt-1 text-slate-500 hover:text-rose-400"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-[11px] text-slate-400">Timeout (ms)</label>
                <input
                  type="number"
                  disabled={configReadOnly}
                  value={cfg.timeoutMs ?? 15000}
                  onChange={(e) =>
                    onChangeConfig({ ...cfg, timeoutMs: Number(e.target.value) })
                  }
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-slate-100"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-400">Retries (0-5)</label>
                <input
                  type="number"
                  min={0}
                  max={5}
                  disabled={configReadOnly}
                  value={cfg.retries ?? 0}
                  onChange={(e) =>
                    onChangeConfig({ ...cfg, retries: Math.max(0, Number(e.target.value)) })
                  }
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-slate-100"
                />
              </div>
            </div>
          </div>
        );
      })()}

      {/* 7b. DATABASE OPERATION */}
      {nodeType === 'db_operation' && (
        <DbOperationInspectorSection
          config={config as unknown as DbOperationConfig}
          connections={connections}
          activeEnv={activeEnv}
          upstreamAnalysis={upstreamAnalysis}
          configReadOnly={configReadOnly}
          onChangeConfig={onChangeConfig}
          onRunUpstreamNode={onRunUpstreamNode}
          onHoverNode={onHoverNode}
          onNotify={onNotify}
        />
      )}

      {/* 7c. COMPONENT INPUT (Inside Composite Component Subgraph) */}
      {nodeType === 'component_input' && (() => {
        const cfg = config as unknown as ComponentInputConfig;
        const ports =
          editingComponentPorts?.inputPorts?.length
            ? editingComponentPorts.inputPorts
            : cfg.ports ?? [{ id: 'in', label: 'In', description: '', color: 'indigo' }];
        const sampleText = JSON.stringify(cfg.sampleInput ?? {}, null, 2);
        return (
          <div className="space-y-3">
            <div className="rounded-xl border border-cyan-500/30 bg-cyan-950/25 p-3 text-[11px] text-cyan-200">
              โหนดจุดรับข้อมูลขาเข้าของ Component — ข้อมูลจากสายด้านนอกจะไหลออกทางพอร์ตเหล่านี้ และเข้าถึงได้ผ่าน{' '}
              <code className="text-cyan-100">{'{{input}}'}</code>,{' '}
              <code className="text-cyan-100">{'{{ports.<id>}}'}</code> และ{' '}
              <code className="text-cyan-100">{'{{params.<name>}}'}</code>
            </div>

            <div>
              <div className="mb-1 text-[11px] font-semibold text-slate-300">
                Exposed Input Ports ({ports.length})
              </div>
              <div className="flex flex-wrap gap-1.5">
                {ports.map((p) => (
                  <span
                    key={p.id}
                    className="rounded-md border border-cyan-500/40 bg-cyan-500/15 px-2 py-0.5 font-mono text-[10px] text-cyan-200"
                  >
                    {p.label || p.id} ({p.id})
                  </span>
                ))}
              </div>
            </div>

            <div>
              <label className="mb-1 block text-[11px] text-slate-400">
                Sample Input JSON (for live variable suggestions & testing)
              </label>
              <SyntaxEditor
                value={sampleText}
                onChange={(txt) => {
                  try {
                    const parsed = JSON.parse(txt || '{}');
                    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                      onChangeConfig({ ...cfg, ports, sampleInput: parsed });
                    }
                  } catch {
                    // wait until valid JSON
                  }
                }}
                language="json"
                readOnly={configReadOnly}
                height="160px"
              />
            </div>
          </div>
        );
      })()}

      {/* 7d. COMPONENT OUTPUT (Inside Composite Component Subgraph) */}
      {nodeType === 'component_output' && (() => {
        const cfg = config as unknown as ComponentOutputConfig;
        const availableOutPorts = editingComponentPorts?.outputPorts ?? [];
        return (
          <div className="space-y-3">
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/25 p-3 text-[11px] text-emerald-200">
              โหนดจุดส่งข้อมูลออกไปยังขา Output Port ของกล่อง Component — หากมีหลายขา (เช่น{' '}
              <code>success</code> / <code>duplicate</code> / <code>error</code>) เฉพาะขาที่รันมาถึงโหนดนี้เท่านั้นที่จะเปิดไหลต่อด้านนอก!
            </div>

            {availableOutPorts.length > 0 && (
              <div>
                <label className="mb-1 block text-[11px] text-slate-400">
                  Target Output Port
                </label>
                <select
                  value={cfg.portId ?? 'out'}
                  disabled={configReadOnly}
                  onChange={(e) => {
                    const matched = availableOutPorts.find((p) => p.id === e.target.value);
                    onChangeConfig({
                      ...cfg,
                      portId: e.target.value,
                      portLabel: matched?.label || e.target.value,
                      color: matched?.color || cfg.color || 'emerald',
                    });
                  }}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
                >
                  {availableOutPorts.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label || p.id} ({p.id})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-[11px] text-slate-400">Port ID</label>
                <input
                  value={cfg.portId ?? 'out'}
                  disabled={configReadOnly}
                  onChange={(e) => onChangeConfig({ ...cfg, portId: e.target.value })}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-emerald-300"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-400">Port Label</label>
                <input
                  value={cfg.portLabel ?? 'Out'}
                  disabled={configReadOnly}
                  onChange={(e) => onChangeConfig({ ...cfg, portLabel: e.target.value })}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-50"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-[11px] text-slate-400">
                Output Value Expression (default <code className="text-emerald-300">{'{{input}}'}</code>)
              </label>
              <ExpressionInput
                value={cfg.outputExpression ?? '{{input}}'}
                disabled={configReadOnly}
                onChange={(next) => onChangeConfig({ ...cfg, outputExpression: next })}
                analysis={upstreamAnalysis}
                onRunUpstreamNode={onRunUpstreamNode}
                onHoverNode={onHoverNode}
                insertMode="cursor"
                placeholder="{{input}}"
                buttonLabel="Vars"
              />
            </div>
          </div>
        );
      })()}

      {/* 8. EXPORT EXCEL / CSV / MULTI-CSV ZIP */}
      {nodeType === 'export_excel' && (() => {
        const cfg = config as unknown as ExportExcelConfig;
        const extracts = cfg.extractResponseFields ?? [];
        const dataSource = cfg.dataSource ?? 'auto';
        const format = cfg.format ?? 'xlsx';
        const arrayMode = cfg.arrayMode ?? 'multi_sheet';
        const isLogsOnly = dataSource === 'execution_logs';
        const isDataOnly = dataSource === 'upstream_items';

        const outObj =
          lastOutput && typeof lastOutput === 'object'
            ? (lastOutput as {
                _dryRun?: boolean;
                fileName?: string;
                downloadUrl?: string;
                rowCount?: number;
                dataSource?: string;
                sheets?: Array<{
                  name: string;
                  kind: string;
                  rowCount: number;
                  columnCount: number;
                  csvFileName?: string;
                }>;
                warnings?: string[];
              })
            : null;

        return (
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-[11px] text-slate-400">Export Data Source</label>
              <select
                value={dataSource}
                disabled={configReadOnly}
                onChange={(e) => onChangeConfig({ ...cfg, dataSource: e.target.value })}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-slate-100"
              >
                <option value="auto">Auto (Logs if API ran, else Mapped Data)</option>
                <option value="upstream_items">Mapped Data Directly (No API calls needed)</option>
                <option value="execution_logs">Execution Report (HTTP/DB Item Logs)</option>
              </select>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-[11px] text-slate-400">Format</label>
                <select
                  value={format}
                  disabled={configReadOnly}
                  onChange={(e) => {
                    const nextFmt = e.target.value;
                    const nextArrayMode =
                      nextFmt === 'csv' && arrayMode === 'multi_sheet'
                        ? 'delimiter'
                        : nextFmt === 'csv_zip'
                          ? 'multi_sheet'
                          : arrayMode;
                    onChangeConfig({ ...cfg, format: nextFmt, arrayMode: nextArrayMode });
                  }}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-slate-100"
                >
                  <option value="xlsx">Excel (.xlsx)</option>
                  <option value="csv">Single CSV (.csv)</option>
                  {!isLogsOnly && <option value="csv_zip">Multi-CSV Bundle (.zip)</option>}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-400">File Name</label>
                <input
                  value={cfg.fileName ?? 'execution-report'}
                  disabled={configReadOnly}
                  onChange={(e) => onChangeConfig({ ...cfg, fileName: e.target.value })}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-slate-100"
                />
              </div>
            </div>

            {/* Direct Data Export Options (1:N Array Handling) */}
            {!isLogsOnly && (
              <div className="space-y-2.5 rounded-xl border border-pink-500/25 bg-pink-500/5 p-2.5">
                <div className="text-[11px] font-semibold text-pink-300">
                  1:N Array & Nested Data Export Options
                </div>

                {format === 'csv_zip' ? (
                  <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-2.5 py-1.5 text-[11px] text-sky-200">
                    Exports <strong>Master CSV + 1 clean Child CSV per array[]</strong> inside a single{' '}
                    <span className="font-mono">.zip</span> archive (UTF-8 BOM, zero Cartesian row explosion).
                  </div>
                ) : (
                  <div>
                    <label className="mb-1 block text-[11px] text-slate-400">
                      1:N Array Handling
                    </label>
                    <select
                      value={arrayMode}
                      disabled={configReadOnly}
                      onChange={(e) => onChangeConfig({ ...cfg, arrayMode: e.target.value })}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-slate-100"
                    >
                      {format === 'xlsx' && (
                        <option value="multi_sheet">
                          Multi-Sheet Workbook (1 tab per array[] — Best for Excel)
                        </option>
                      )}
                      <option value="delimiter">
                        Join into 1 Cell with Delimiter (1 row/parent)
                      </option>
                      <option value="json">
                        JSON String in Cell (1 row/parent — Best for System Import)
                      </option>
                      <option value="explode">
                        Explode 1 Array Field (repeat parent row per child)
                      </option>
                    </select>
                  </div>
                )}

                {(format === 'csv_zip' || (format === 'xlsx' && arrayMode === 'multi_sheet')) && (
                  <div>
                    <label className="mb-1 block text-[11px] text-slate-400">
                      Parent Link Key Column (placed in Col 1 of every Child sheet/CSV)
                    </label>
                    <input
                      value={cfg.parentKeyField ?? ''}
                      disabled={configReadOnly}
                      onChange={(e) => onChangeConfig({ ...cfg, parentKeyField: e.target.value })}
                      placeholder="Auto-detect (e.g. RequestNumber, _id, referenceId)"
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-[11px] text-slate-100"
                    />
                  </div>
                )}

                {arrayMode === 'explode' && format !== 'csv_zip' && (
                  <div>
                    <label className="mb-1 block text-[11px] text-slate-400">
                      Array Field to Explode (single field only to avoid Cartesian explosion)
                    </label>
                    <input
                      value={cfg.explodeField ?? ''}
                      disabled={configReadOnly}
                      onChange={(e) => onChangeConfig({ ...cfg, explodeField: e.target.value })}
                      placeholder="Auto-pick first array (e.g. Files or NotifyPersons)"
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-[11px] text-slate-100"
                    />
                  </div>
                )}

                {arrayMode !== 'json' && (
                  <div>
                    <label className="mb-1 block text-[11px] text-slate-400">
                      Array Value Delimiter (used for string[] / Delimiter mode)
                    </label>
                    <input
                      value={cfg.arrayDelimiter ?? '; '}
                      disabled={configReadOnly}
                      onChange={(e) => onChangeConfig({ ...cfg, arrayDelimiter: e.target.value })}
                      placeholder="; "
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-[11px] text-slate-100"
                    />
                  </div>
                )}

                <label className="flex items-center gap-2 text-[11px] text-slate-300">
                  <input
                    type="checkbox"
                    checked={cfg.flattenNestedObjects ?? true}
                    disabled={configReadOnly}
                    onChange={(e) =>
                      onChangeConfig({ ...cfg, flattenNestedObjects: e.target.checked })
                    }
                    className="accent-pink-500"
                  />
                  Flatten nested objects into columns (e.g. RequestedBy.Name)
                </label>

                {(format === 'csv_zip' || (format === 'xlsx' && arrayMode === 'multi_sheet')) && (
                  <label className="flex items-center gap-2 text-[11px] text-slate-300">
                    <input
                      type="checkbox"
                      checked={cfg.includeArrayCounts ?? true}
                      disabled={configReadOnly}
                      onChange={(e) =>
                        onChangeConfig({ ...cfg, includeArrayCounts: e.target.checked })
                      }
                      className="accent-pink-500"
                    />
                    Include child count columns on Master table (e.g. Files_count)
                  </label>
                )}

                {format === 'xlsx' && (
                  <label className="flex items-center gap-2 text-[11px] text-slate-300">
                    <input
                      type="checkbox"
                      checked={cfg.preserveLeadingZeros ?? true}
                      disabled={configReadOnly}
                      onChange={(e) =>
                        onChangeConfig({ ...cfg, preserveLeadingZeros: e.target.checked })
                      }
                      className="accent-pink-500"
                    />
                    Protect leading zeros & long numeric IDs as Text (01069638)
                  </label>
                )}
              </div>
            )}

            {/* Instant Download Card when this node has produced a file */}
            {outObj && outObj.fileName && (
              <div className="space-y-1.5 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate font-mono text-[11px] font-semibold text-emerald-200">
                      {outObj.fileName}
                    </div>
                    <div className="text-[10px] text-emerald-300/80">
                      {outObj._dryRun ? 'Dry-Run Preview · ' : ''}
                      {outObj.rowCount ?? 0} row(s)
                      {Array.isArray(outObj.sheets) && outObj.sheets.length > 1
                        ? ` · ${outObj.sheets.length} tables`
                        : ''}
                    </div>
                  </div>
                  {!outObj._dryRun && outObj.downloadUrl && (
                    <div className="flex shrink-0 items-center gap-1">
                      <a
                        href={outObj.downloadUrl}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
                      >
                        <Download className="h-3 w-3" />
                        Download
                      </a>
                      <button
                        type="button"
                        title="เปิดโฟลเดอร์ที่บันทึกไฟล์ และคัดลอก Path (Open Folder)"
                        onClick={() => {
                          void api
                            .revealExportByDownloadUrl(outObj.downloadUrl!, outObj.fileName)
                            .then((r) => {
                              void navigator.clipboard?.writeText(r.folder).catch(() => {});
                              onNotify?.(`เปิดโฟลเดอร์ & คัดลอก Path แล้ว: ${r.folder}`);
                            })
                            .catch((err) =>
                              onNotify?.(
                                err instanceof Error ? err.message : 'Cannot open local folder'
                              )
                            );
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/15 px-2 py-1 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25"
                      >
                        <FolderOpen className="h-3 w-3" />
                        Open Folder
                      </button>
                    </div>
                  )}
                </div>
                {Array.isArray(outObj.sheets) && outObj.sheets.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {outObj.sheets.map((s) => (
                      <span
                        key={s.name}
                        className="rounded border border-emerald-500/25 bg-slate-950/70 px-1.5 py-0.5 font-mono text-[10px] text-slate-200"
                      >
                        {s.csvFileName || s.name}: {s.rowCount}r × {s.columnCount}c
                      </span>
                    ))}
                  </div>
                )}
                {Array.isArray(outObj.warnings) && outObj.warnings.length > 0 && (
                  <div className="space-y-0.5 pt-1 text-[10px] text-amber-300">
                    {outObj.warnings.map((w, i) => (
                      <div key={i}>⚠ {w}</div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Execution Logs Report Options */}
            {!isDataOnly && (
              <div className="space-y-2.5 rounded-xl border border-slate-800 bg-slate-950/50 p-2.5">
                <div className="text-[11px] font-semibold text-slate-400">
                  Execution Report Options (when exporting API/DB logs)
                </div>

                <label className="flex items-center gap-2 text-slate-300">
                  <input
                    type="checkbox"
                    checked={cfg.includeOriginalFields ?? true}
                    disabled={configReadOnly}
                    onChange={(e) =>
                      onChangeConfig({ ...cfg, includeOriginalFields: e.target.checked })
                    }
                    className="accent-pink-500"
                  />
                  Include Original Excel Columns
                </label>

                <label className="flex items-center gap-2 text-slate-300">
                  <input
                    type="checkbox"
                    checked={cfg.includeMetaColumns ?? true}
                    disabled={configReadOnly}
                    onChange={(e) =>
                      onChangeConfig({ ...cfg, includeMetaColumns: e.target.checked })
                    }
                    className="accent-pink-500"
                  />
                  Include Status, HTTP Code, Error Columns
                </label>

                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <span className="text-[11px] text-slate-400">
                      Extract Response Fields to Columns
                    </span>
                    {!configReadOnly && (
                      <button
                        type="button"
                        onClick={() =>
                          onChangeConfig({
                            ...cfg,
                            extractResponseFields: [
                              ...extracts,
                              { columnName: 'Created ID', path: 'body.data.id' },
                            ],
                          })
                        }
                        className="text-[11px] text-pink-400"
                      >
                        + Add Column
                      </button>
                    )}
                  </div>
                  {extracts.map((ex, idx) => (
                    <div key={idx} className="mb-1.5 flex items-center gap-1">
                      <input
                        value={ex.columnName}
                        disabled={configReadOnly}
                        onChange={(e) =>
                          onChangeConfig({
                            ...cfg,
                            extractResponseFields: extracts.map((it, i) =>
                              i === idx ? { ...it, columnName: e.target.value } : it
                            ),
                          })
                        }
                        placeholder="Column title"
                        className="w-24 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px]"
                      />
                      <input
                        value={ex.path}
                        disabled={configReadOnly}
                        onChange={(e) =>
                          onChangeConfig({
                            ...cfg,
                            extractResponseFields: extracts.map((it, i) =>
                              i === idx ? { ...it, path: e.target.value } : it
                            ),
                          })
                        }
                        placeholder="body.data.id"
                        className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-pink-200"
                      />
                      <VariablePickerPopover
                        groups={upstreamAnalysis.groups}
                        chainPath={upstreamAnalysis.chainPath}
                        onHoverNode={onHoverNode}
                        disabled={configReadOnly}
                        buttonLabel="{x}"
                        onInsert={(expr) => {
                          const cleaned = expr.replace(/^\{\{\s*|\s*\}\}$/g, '');
                          const dotIdx = cleaned.indexOf('.');
                          const relPath = dotIdx >= 0 ? cleaned.slice(dotIdx + 1) : cleaned;
                          onChangeConfig({
                            ...cfg,
                            extractResponseFields: extracts.map((it, i) =>
                              i === idx ? { ...it, path: relPath } : it
                            ),
                          });
                        }}
                      />
                      {!configReadOnly && (
                        <button
                          type="button"
                          onClick={() =>
                            onChangeConfig({
                              ...cfg,
                              extractResponseFields: extracts.filter((_, i) => i !== idx),
                            })
                          }
                          className="text-slate-500 hover:text-rose-400"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        );
      })()}
    </div>
  );

  return (
    <>
      <div
        style={{ width: `${inspectorWidth}px` }}
        className="relative flex h-full shrink-0 flex-col border-l border-slate-800 bg-slate-900"
      >
        {/* Left Drag-Resize Handle */}
        <div
          role="separator"
          aria-orientation="vertical"
          title="ลากเพื่อปรับความกว้างแผงตั้งค่า (ดับเบิลคลิกเพื่อรีเซ็ต)"
          onMouseDown={startSidebarResize}
          onDoubleClick={() => {
            setInspectorWidth(DEFAULT_INSPECTOR_WIDTH);
            try {
              localStorage.setItem(INSPECTOR_WIDTH_KEY, String(DEFAULT_INSPECTOR_WIDTH));
            } catch {
              // ignore storage errors
            }
          }}
          className={`absolute inset-y-0 -left-1 z-20 w-2 cursor-col-resize transition ${
            resizingSidebar ? 'bg-indigo-500/70' : 'hover:bg-indigo-500/40'
          }`}
        />
        {/* Sidebar Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <div className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${meta.badgeBg}`}>
              <Icon className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                {nodeNumber !== undefined && (
                  <span className="shrink-0 rounded bg-indigo-500/20 px-1.5 py-0.2 font-mono text-[10px] font-bold text-indigo-300 ring-1 ring-indigo-500/35">
                    #{nodeNumber}
                  </span>
                )}
                <span className="truncate text-xs font-semibold text-slate-50">{meta.title}</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(nodeId);
                  setCopiedId(true);
                  onNotify?.(`Copied node ID: ${nodeId}`);
                  setTimeout(() => setCopiedId(false), 1200);
                }}
                title="Click to copy Node ID"
                className="inline-flex items-center gap-1 font-mono text-[10px] text-slate-400 hover:text-indigo-300"
              >
                <span>ID: {nodeId}</span>
                {copiedId ? (
                  <Check className="h-2.5 w-2.5 text-emerald-400" />
                ) : (
                  <Copy className="h-2.5 w-2.5 opacity-60" />
                )}
              </button>
            </div>
          </div>

          <div className="flex items-center gap-1">
            {nodeType !== 'sticky_note' && (
              <button
                type="button"
                onClick={onRunToNode}
                title="Run up to this node (Debug — runs Row 1 safely if inside a Loop)"
                className="inline-flex items-center gap-1 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-2 py-1 text-[11px] font-medium text-indigo-300 hover:bg-indigo-500/25"
              >
                <Play className="h-3 w-3" />
                Run
              </button>
            )}
            {!isLocked && nodeType !== 'sticky_note' && (
              <button
                type="button"
                onClick={onToggleDisabled}
                title={disabled ? 'Unmute / Enable Node' : 'Mute / Bypass Node'}
                className={`rounded-lg p-1.5 transition ${
                  disabled
                    ? 'bg-amber-500/20 text-amber-300 hover:bg-amber-500/30'
                    : 'text-slate-400 hover:bg-slate-800 hover:text-amber-300'
                }`}
              >
                {disabled ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
              </button>
            )}
            {!isLocked && (
              <button
                type="button"
                onClick={onDuplicateNode}
                title="Duplicate Node (Ctrl+D)"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-indigo-300"
              >
                <CopyPlus className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setExpandedModal(true)}
              title="Expand to 3-Pane Editor (Input | Config | Output)"
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-cyan-300"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
            {!isLocked && (
              <button
                type="button"
                onClick={onDeleteNode}
                title="Delete Node"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-rose-400"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Sidebar Tabs */}
        <div className="flex border-b border-slate-800 bg-slate-950/60 px-3 text-xs">
          <button
            type="button"
            onClick={() => setTab('config')}
            className={`border-b-2 px-2.5 py-2 font-medium transition ${
              tab === 'config'
                ? 'border-indigo-500 text-slate-50'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            Configuration
          </button>
          <button
            type="button"
            onClick={() => setTab('input')}
            className={`inline-flex items-center gap-1 border-b-2 px-2.5 py-2 font-medium transition ${
              tab === 'input'
                ? 'border-cyan-400 text-slate-50'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            Upstream
            {upstreamAnalysis.groups.length > 0 && (
              <span className="rounded-full bg-cyan-500/20 px-1.5 py-0.2 font-mono text-[10px] text-cyan-300">
                {upstreamAnalysis.groups.length}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setTab('output')}
            className={`inline-flex items-center gap-1 border-b-2 px-2.5 py-2 font-medium transition ${
              tab === 'output'
                ? runtime?.status === 'failed'
                  ? 'border-rose-500 text-slate-50'
                  : 'border-emerald-500 text-slate-50'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            Output
            {runtime?.status === 'failed' ? (
              <span className="h-1.5 w-1.5 rounded-full bg-rose-400" />
            ) : (
              lastOutput !== undefined &&
              lastOutput !== null && (
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              )
            )}
          </button>
          <button
            type="button"
            onClick={() => setTab('notes')}
            className={`inline-flex items-center gap-1 border-b-2 px-2.5 py-2 font-medium transition ${
              tab === 'notes'
                ? 'border-sky-400 text-slate-50'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <MessageSquare className="h-3 w-3" />
            Notes
            {(() => {
              const unresolved = nodeComments.filter((c) => !c.resolved).length;
              if (unresolved > 0) {
                return (
                  <span className="rounded-full bg-sky-500/25 px-1.5 py-0.2 font-mono text-[10px] text-sky-300">
                    {unresolved}
                  </span>
                );
              }
              if (note.trim().length > 0) {
                return <span className="h-1.5 w-1.5 rounded-full bg-indigo-400" />;
              }
              return null;
            })()}
          </button>
        </div>

        {/* Sidebar Body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4 text-xs">
          {tab === 'input' ? (
            renderUpstreamPanel(false)
          ) : tab === 'output' ? (
            renderOutputPanel()
          ) : tab === 'notes' ? (
            <NodeCommentsPanel
              workflowId={workflowId}
              nodeId={nodeId}
              note={note}
              showNoteOnCanvas={showNoteOnCanvas}
              isLocked={isLocked}
              canEditNote={canEditNote}
              canComment={canComment}
              canDeleteComment={canDeleteComment}
              comments={nodeComments}
              onChangeNote={(nextNote, nextShow) => onChangeNote?.(nextNote, nextShow)}
              onCommentsChanged={() => onCommentsChanged?.()}
              onNotify={onNotify}
            />
          ) : (
            renderConfigPanel()
          )}
        </div>
      </div>

      {/* 3-Pane Full-Screen n8n-Style Expand Modal (Input | Configuration | Output) */}
      {expandedModal &&
        createPortal(
          <div className="fixed inset-0 z-[80] flex items-center justify-center bg-[var(--modal-backdrop)] p-4 backdrop-blur-sm">
            <div className="flex h-[90vh] w-[95vw] max-w-[1600px] flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl">
              {/* Modal Header */}
              <div className="flex items-center justify-between gap-3 border-b border-slate-800 bg-slate-950/90 px-5 py-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <div
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border ${meta.badgeBg}`}
                  >
                    <Icon className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      {nodeNumber !== undefined && (
                        <span className="rounded bg-indigo-500/20 px-2 py-0.5 font-mono text-xs font-bold text-indigo-300 ring-1 ring-indigo-500/40">
                          #{nodeNumber}
                        </span>
                      )}
                      <span className="truncate text-sm font-bold text-slate-50">{label}</span>
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                        {nodeId}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400">
                      3-Pane Node Editor — ลากฟิลด์จากฝั่งซ้าย (Input) มาวางในช่องตั้งค่าตรงกลาง แล้วกด Run เพื่อดู Output ฝั่งขวา
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={onRunToNode}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-bold text-white shadow-lg shadow-indigo-600/25 hover:bg-indigo-500"
                  >
                    <Play className="h-3.5 w-3.5" />
                    Run here
                  </button>
                  <button
                    type="button"
                    onClick={() => setExpandedModal(false)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
                  >
                    <Minimize2 className="h-3.5 w-3.5" />
                    Collapse
                  </button>
                </div>
              </div>

              {/* 3-Column Body */}
              <div className="grid min-h-0 flex-1 grid-cols-12 divide-x divide-slate-800 overflow-hidden text-xs">
                {/* LEFT: INPUT (UPSTREAM) */}
                <div className="col-span-4 flex min-h-0 flex-col bg-slate-950/40">
                  <div className="flex shrink-0 items-center justify-between border-b border-slate-800 px-4 py-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-cyan-300">
                      Input · Upstream ({upstreamAnalysis.groups.length})
                    </span>
                    <span className="text-[10px] text-slate-500">Drag & Drop →</span>
                  </div>
                  <div className="min-h-0 flex-1 overflow-y-auto p-3.5">
                    {renderUpstreamPanel(true)}
                  </div>
                </div>

                {/* CENTER: CONFIGURATION */}
                <div className="col-span-5 flex min-h-0 flex-col bg-slate-900">
                  <div className="flex shrink-0 items-center justify-between border-b border-slate-800 px-4 py-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-300">
                      Configuration · {meta.title}
                    </span>
                    {configReadOnly && (
                      <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-300">
                        Run-Only Locked
                      </span>
                    )}
                  </div>
                  <div className="min-h-0 flex-1 overflow-y-auto p-4">
                    {renderConfigPanel()}
                  </div>
                </div>

                {/* RIGHT: OUTPUT */}
                <div className="col-span-3 flex min-h-0 flex-col bg-slate-950/40">
                  <div className="flex shrink-0 items-center justify-between border-b border-slate-800 px-4 py-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-300">
                      Output
                    </span>
                    {lastOutput !== undefined && lastOutput !== null && (
                      <span className="inline-flex items-center gap-1 text-[10px] text-emerald-400">
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" /> Ready
                      </span>
                    )}
                  </div>
                  <div className="min-h-0 flex-1 overflow-y-auto p-3.5">
                    {renderOutputPanel()}
                  </div>
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
