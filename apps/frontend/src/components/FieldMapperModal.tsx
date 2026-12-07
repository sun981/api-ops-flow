import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  Download,
  Eye,
  EyeOff,
  Filter,
  KeyRound,
  Layers,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Star,
  Table2,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import {
  applyFieldMappings,
  buildJsonDisplayPreview,
  JSON_DEBUG_PREVIEW_OPTIONS,
  applyMultiTableFieldMappings,
  autoMatchArrayItemColumns,
  autoMatchColumns,
  extractFieldsFromJsonSample,
  extractFieldsFromSample,
  type ArrayChildFilter,
  type ArrayChildFilterOperator,
  type ArrayEmptyBehavior,
  type ArrayFieldMappingRule,
  type Connection,
  type EnvType,
  type FieldMapperConfig,
  type FieldMapperInputPort,
  type FieldMappingRule,
  type FieldTransformConfig,
  type MapperTableInput,
  type MappingPreset,
  type TargetArrayItemField,
  type TargetField,
  type TargetFieldType,
} from '@api-ops/shared';
import { api } from '../api/client';
import { SyntaxEditor } from './SyntaxEditor';

interface FieldMapperModalProps {
  open: boolean;
  onClose: () => void;
  config: FieldMapperConfig;
  onChange: (next: FieldMapperConfig) => void;
  sourceColumns: string[];
  sourceRows: Record<string, unknown>[];
  sourceTables?: Record<string, MapperTableInput>;
  loadingFullUpstream?: boolean;
  onRemovePort?: (portId: string) => void;
  connections: Connection[];
  activeEnv: EnvType;
  presets: MappingPreset[];
  onPresetSaved: () => void;
  isLocked?: boolean;
}

interface LineCoord {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
  selected: boolean;
}

type SelectedTarget =
  | { kind: 'field'; path: string }
  | { kind: 'array_item'; arrayPath: string; itemPath: string }
  | null;

interface ArmedSourceCol {
  portId: string;
  column: string;
}

/** Above this many source rows the full dry-run is debounced instead of running per keystroke. */
const LARGE_DRY_RUN_ROW_THRESHOLD = 2000;
const LARGE_DRY_RUN_DEBOUNCE_MS = 300;
/** Max <option>s rendered in the preview row picker; the rest are reachable via the ID filter / Prev-Next. */
const PREVIEW_OPTION_RENDER_CAP = 300;

function sameMapperTables(
  a: Record<string, MapperTableInput>,
  b: Record<string, MapperTableInput>
): boolean {
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  return aKeys.every((k) => {
    const x = a[k];
    const y = b[k];
    return (
      Boolean(y) &&
      // Row objects are stable across rebuilds, but multi-port tables get a fresh concatenated
      // array each time, so compare element pointers rather than the array itself.
      (x.rows === y.rows ||
        (x.rows.length === y.rows.length && x.rows.every((r, i) => r === y.rows[i]))) &&
      x.label === y.label &&
      x.portId === y.portId &&
      x.columns.length === y.columns.length &&
      x.columns.every((c, i) => c === y.columns[i])
    );
  });
}

const PORT_PALETTE = ['emerald', 'violet', 'sky', 'amber', 'cyan', 'fuchsia', 'indigo', 'rose'];

const PORT_BADGE_CLS: Record<string, string> = {
  emerald: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
  violet: 'border-violet-500/40 bg-violet-500/15 text-violet-300',
  sky: 'border-sky-500/40 bg-sky-500/15 text-sky-300',
  amber: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
  cyan: 'border-cyan-500/40 bg-cyan-500/15 text-cyan-300',
  fuchsia: 'border-fuchsia-500/40 bg-fuchsia-500/15 text-fuchsia-300',
  indigo: 'border-indigo-500/40 bg-indigo-500/15 text-indigo-300',
  rose: 'border-rose-500/40 bg-rose-500/15 text-rose-300',
};

const PORT_DOT_CLS: Record<string, string> = {
  emerald: 'bg-emerald-400',
  violet: 'bg-violet-400',
  sky: 'bg-sky-400',
  amber: 'bg-amber-400',
  cyan: 'bg-cyan-400',
  fuchsia: 'bg-fuchsia-400',
  indigo: 'bg-indigo-400',
  rose: 'bg-rose-400',
};

const SAMPLE_MIGRATION_JSON = JSON.stringify(
  {
    referenceId: 'REF-001',
    title: 'Access request',
    recipients: [
      { name: 'A', email: 'a@example.com' },
      { name: 'B', email: 'b@example.com' },
    ],
    attachments: [{ fileName: 'request.pdf' }],
  },
  null,
  2
);

function makeEmptyRule(
  targetPath: string,
  defaultCast: FieldTransformConfig['castType'] = 'none'
): FieldMappingRule {
  return {
    targetPath,
    sourceMode: 'column',
    concatColumns: [],
    concatSeparator: ' ',
    splitDelimiter: ' ',
    splitIndex: 0,
    transforms: { trim: true, caseMode: 'none', castType: defaultCast, lookupTable: [] },
  };
}

function defaultCastForFieldType(type?: TargetFieldType): FieldTransformConfig['castType'] {
  if (type === 'number') return 'number';
  if (type === 'boolean') return 'boolean';
  if (type === 'array') return 'array';
  if (type === 'object') return 'json';
  return 'none';
}

function describeMappingRule(rule?: FieldMappingRule): { badge: string; hasMapping: boolean } {
  if (!rule) return { badge: 'Unmapped', hasMapping: false };
  if (rule.sourceMode === 'column' && rule.sourceColumn) {
    return { badge: `← ${rule.sourceColumn}`, hasMapping: true };
  }
  if (rule.sourceMode === 'static' && rule.staticValue !== undefined) {
    return { badge: `Static: "${rule.staticValue}"`, hasMapping: true };
  }
  if (rule.sourceMode === 'split' && rule.splitColumn) {
    return { badge: `Split(${rule.splitColumn})[${rule.splitIndex}]`, hasMapping: true };
  }
  if (rule.sourceMode === 'concat' && rule.concatColumns.length > 0) {
    return { badge: `Concat(${rule.concatColumns.join(' + ')})`, hasMapping: true };
  }
  return { badge: 'Unmapped', hasMapping: false };
}

interface RuleEditorFormProps {
  rule: FieldMappingRule;
  columns: string[];
  isLocked: boolean;
  onUpdate: (updater: (prev: FieldMappingRule) => FieldMappingRule) => void;
}

function RuleEditorForm({ rule, columns, isLocked, onUpdate }: RuleEditorFormProps) {
  return (
    <div className="space-y-2.5">
      {/* Source Mode Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex rounded-lg border border-slate-700 bg-slate-950 p-0.5 text-[11px]">
          {(['column', 'split', 'concat', 'static'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              disabled={isLocked}
              onClick={() => onUpdate((r) => ({ ...r, sourceMode: mode }))}
              className={`rounded-md px-2.5 py-0.5 capitalize transition ${
                rule.sourceMode === mode
                  ? 'bg-violet-600 font-semibold text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {mode}
            </button>
          ))}
        </div>
      </div>

      {/* Source Inputs */}
      <div className="grid grid-cols-3 gap-2">
        {rule.sourceMode === 'column' && (
          <div className="col-span-2">
            <label className="mb-1 block text-[11px] text-slate-400">Source Column</label>
            <select
              value={rule.sourceColumn ?? ''}
              disabled={isLocked}
              onChange={(e) =>
                onUpdate((r) => ({
                  ...r,
                  sourceColumn: e.target.value || undefined,
                }))
              }
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
            >
              <option value="">-- Unmapped --</option>
              {columns.map((col) => (
                <option key={col} value={col}>
                  {col}
                </option>
              ))}
            </select>
          </div>
        )}

        {rule.sourceMode === 'static' && (
          <div className="col-span-2">
            <label className="mb-1 block text-[11px] text-slate-400">Static Value</label>
            <input
              value={rule.staticValue ?? ''}
              disabled={isLocked}
              onChange={(e) =>
                onUpdate((r) => ({
                  ...r,
                  staticValue: e.target.value,
                }))
              }
              placeholder="e.g. true or ACTIVE"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
            />
          </div>
        )}

        {rule.sourceMode === 'split' && (
          <>
            <div>
              <label className="mb-1 block text-[11px] text-slate-400">Split Column</label>
              <select
                value={rule.splitColumn ?? ''}
                disabled={isLocked}
                onChange={(e) =>
                  onUpdate((r) => ({
                    ...r,
                    splitColumn: e.target.value || undefined,
                  }))
                }
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
              >
                <option value="">-- Select --</option>
                {columns.map((col) => (
                  <option key={col} value={col}>
                    {col}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <div>
                <label className="mb-1 block text-[11px] text-slate-400">Delimiter</label>
                <input
                  value={rule.splitDelimiter}
                  disabled={isLocked}
                  onChange={(e) =>
                    onUpdate((r) => ({
                      ...r,
                      splitDelimiter: e.target.value,
                    }))
                  }
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-100"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-400">Part Index</label>
                <input
                  type="number"
                  min={0}
                  value={rule.splitIndex}
                  disabled={isLocked}
                  onChange={(e) =>
                    onUpdate((r) => ({
                      ...r,
                      splitIndex: Math.max(0, Number(e.target.value)),
                    }))
                  }
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-100"
                />
              </div>
            </div>
          </>
        )}

        {rule.sourceMode === 'concat' && (
          <div className="col-span-2 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-[11px] text-slate-400">Columns to Concat</label>
              <div className="flex items-center gap-1 text-[10px] text-slate-400">
                <span>Sep:</span>
                <input
                  value={rule.concatSeparator}
                  disabled={isLocked}
                  onChange={(e) =>
                    onUpdate((r) => ({ ...r, concatSeparator: e.target.value }))
                  }
                  className="w-12 rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 font-mono text-[10px] text-slate-100"
                />
              </div>
            </div>
            <div className="flex flex-wrap gap-1 rounded-lg border border-slate-700 bg-slate-950 p-1.5">
              {columns.map((col) => {
                const active = rule.concatColumns.includes(col);
                return (
                  <button
                    key={col}
                    type="button"
                    disabled={isLocked}
                    onClick={() =>
                      onUpdate((r) => ({
                        ...r,
                        concatColumns: active
                          ? r.concatColumns.filter((c) => c !== col)
                          : [...r.concatColumns, col],
                      }))
                    }
                    className={`rounded px-2 py-0.5 text-[11px] ${
                      active
                        ? 'bg-sky-600 text-white'
                        : 'bg-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {col}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div>
          <label className="mb-1 block text-[11px] text-slate-400">Default (if empty)</label>
          <input
            value={rule.defaultValue ?? ''}
            disabled={isLocked}
            onChange={(e) =>
              onUpdate((r) => ({
                ...r,
                defaultValue: e.target.value,
              }))
            }
            placeholder="Fallback value..."
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
          />
        </div>
      </div>

      {/* Transforms Row */}
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-1.5 text-xs">
        <label className="inline-flex items-center gap-1.5 text-slate-300">
          <input
            type="checkbox"
            checked={rule.transforms.trim}
            disabled={isLocked}
            onChange={(e) =>
              onUpdate((r) => ({
                ...r,
                transforms: { ...r.transforms, trim: e.target.checked },
              }))
            }
            className="accent-violet-500"
          />
          Trim
        </label>

        <div className="flex items-center gap-1.5">
          <span className="text-slate-400">Case:</span>
          <select
            value={rule.transforms.caseMode}
            disabled={isLocked}
            onChange={(e) =>
              onUpdate((r) => ({
                ...r,
                transforms: {
                  ...r.transforms,
                  caseMode: e.target.value as 'none' | 'lower' | 'upper',
                },
              }))
            }
            className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-xs text-slate-200"
          >
            <option value="none">As-is</option>
            <option value="lower">lowercase</option>
            <option value="upper">UPPERCASE</option>
          </select>
        </div>

        <div className="flex items-center gap-1.5">
          <span className="text-slate-400">Cast:</span>
          <select
            value={rule.transforms.castType}
            disabled={isLocked}
            onChange={(e) =>
              onUpdate((r) => ({
                ...r,
                transforms: {
                  ...r.transforms,
                  castType: e.target.value as FieldTransformConfig['castType'],
                },
              }))
            }
            className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-xs text-slate-200"
          >
            <option value="none">Auto</option>
            <option value="string">string</option>
            <option value="number">number</option>
            <option value="boolean">boolean</option>
            <option value="array">array (JSON / comma)</option>
            <option value="json">json (object / array)</option>
          </select>
        </div>
      </div>

      {/* Lookup Table */}
      <div>
        <div className="mb-1 flex items-center justify-between">
          <span className="text-[11px] font-semibold text-slate-300">
            Value Lookup Table (แปลงค่าต้นทาง → รหัส API)
          </span>
          <button
            type="button"
            disabled={isLocked}
            onClick={() =>
              onUpdate((r) => ({
                ...r,
                transforms: {
                  ...r.transforms,
                  lookupTable: [...r.transforms.lookupTable, { from: '', to: '' }],
                },
              }))
            }
            className="inline-flex items-center gap-1 text-[11px] text-sky-400 hover:text-sky-300"
          >
            <Plus className="h-3 w-3" /> Add Pair
          </button>
        </div>
        {rule.transforms.lookupTable.length > 0 && (
          <div className="space-y-1">
            {rule.transforms.lookupTable.map((entry, idx) => (
              <div key={idx} className="flex items-center gap-2">
                <input
                  value={entry.from}
                  disabled={isLocked}
                  onChange={(e) =>
                    onUpdate((r) => ({
                      ...r,
                      transforms: {
                        ...r.transforms,
                        lookupTable: r.transforms.lookupTable.map((it, i) =>
                          i === idx ? { ...it, from: e.target.value } : it
                        ),
                      },
                    }))
                  }
                  placeholder="CSV value (เช่น แอดมิน)"
                  className="flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
                />
                <span className="text-xs text-slate-500">→</span>
                <input
                  value={entry.to}
                  disabled={isLocked}
                  onChange={(e) =>
                    onUpdate((r) => ({
                      ...r,
                      transforms: {
                        ...r.transforms,
                        lookupTable: r.transforms.lookupTable.map((it, i) =>
                          i === idx ? { ...it, to: e.target.value } : it
                        ),
                      },
                    }))
                  }
                  placeholder="API value (เช่น ROLE_ADMIN)"
                  className="flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-emerald-300"
                />
                <button
                  type="button"
                  disabled={isLocked}
                  onClick={() =>
                    onUpdate((r) => ({
                      ...r,
                      transforms: {
                        ...r.transforms,
                        lookupTable: r.transforms.lookupTable.filter((_, i) => i !== idx),
                      },
                    }))
                  }
                  className="rounded p-1 text-slate-500 hover:text-rose-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function FieldMapperModal({
  open,
  onClose,
  config,
  onChange,
  sourceColumns,
  sourceRows,
  sourceTables,
  loadingFullUpstream = false,
  onRemovePort,
  connections,
  activeEnv,
  presets,
  onPresetSaved,
  isLocked = false,
}: FieldMapperModalProps) {
  const [fetching, setFetching] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [fetchMeta, setFetchMeta] = useState<string | null>(null);
  const [showExcluded, setShowExcluded] = useState(true);

  const [selectedTarget, setSelectedTarget] = useState<SelectedTarget>(() => {
    const first =
      config.targetFields.find((f) => f.included)?.path ?? config.targetFields[0]?.path ?? null;
    return first ? { kind: 'field', path: first } : null;
  });
  const [expandedArrays, setExpandedArrays] = useState<Record<string, boolean>>(() => {
    const map: Record<string, boolean> = {};
    for (const f of config.targetFields) {
      if (f.type === 'array') map[f.path] = true;
    }
    return map;
  });
  const [collapsedPorts, setCollapsedPorts] = useState<Record<string, boolean>>({});
  const [armedSource, setArmedSource] = useState<ArmedSourceCol | null>(null);
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);

  // Preview state
  const [previewRowIdx, setPreviewRowIdx] = useState(0);
  const [refSearch, setRefSearch] = useState('');
  const [showDiagPanel, setShowDiagPanel] = useState<'none' | 'keys' | 'orphans' | 'empty_children'>('none');

  // Paste Sample JSON state
  const [showPasteJson, setShowPasteJson] = useState(false);
  const [sampleJsonText, setSampleJsonText] = useState('');
  const [sampleJsonError, setSampleJsonError] = useState<string | null>(null);

  // Add custom target field / array item field state
  const [addingCustom, setAddingCustom] = useState(false);
  const [customPath, setCustomPath] = useState('');
  const [customType, setCustomType] = useState<TargetFieldType>('string');
  const [customArrayItemType, setCustomArrayItemType] = useState<'object' | 'primitive'>('object');

  const [addingItemForArray, setAddingItemForArray] = useState<string | null>(null);
  const [newItemPath, setNewItemPath] = useState('');
  const [newItemType, setNewItemType] = useState<TargetFieldType>('string');

  // Save preset state
  const [savingPreset, setSavingPreset] = useState(false);
  const [presetName, setPresetName] = useState('');

  // SVG lines measurement
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const sourceRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const targetRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const [lines, setLines] = useState<LineCoord[]>([]);

  const inputPorts = useMemo<FieldMapperInputPort[]>(
    () => (Array.isArray(config.inputPorts) ? config.inputPorts : []),
    [config.inputPorts]
  );
  const arrayMappings = useMemo<ArrayFieldMappingRule[]>(
    () => (Array.isArray(config.arrayMappings) ? config.arrayMappings : []),
    [config.arrayMappings]
  );

  // Build normalized tables map (supports both legacy single-input and multi-port mode seamlessly)
  const freshNormalizedTables = useMemo<Record<string, MapperTableInput>>(() => {
    const result: Record<string, MapperTableInput> = {};
    if (sourceTables && Object.keys(sourceTables).length > 0) {
      for (const [k, v] of Object.entries(sourceTables)) {
        result[k] = { ...v };
      }
    }
    for (const p of inputPorts) {
      if (!result[p.id]) {
        result[p.id] = { portId: p.id, label: p.label || p.id, columns: [], rows: [] };
      } else if (p.label) {
        result[p.id] = { ...result[p.id], label: p.label };
      }
    }
    if (Object.keys(result).length === 0) {
      result.default = {
        portId: 'default',
        label: 'Input Table',
        columns: sourceColumns,
        rows: sourceRows,
      };
    }
    return result;
  }, [inputPorts, sourceColumns, sourceRows, sourceTables]);

  // The parent rebuilds `sourceTables` on every canvas edit (including edits made in this
  // modal). Keep the previous map when rows/columns/labels are unchanged so the full dry-run
  // below does not re-run on every keystroke.
  const stableTablesRef = useRef<Record<string, MapperTableInput> | null>(null);
  const normalizedTables = useMemo(() => {
    const prev = stableTablesRef.current;
    if (prev && sameMapperTables(prev, freshNormalizedTables)) return prev;
    stableTablesRef.current = freshNormalizedTables;
    return freshNormalizedTables;
  }, [freshNormalizedTables]);

  const orderedPortList = useMemo<Array<{ port: FieldMapperInputPort; table: MapperTableInput }>>(() => {
    const seen = new Set<string>();
    const list: Array<{ port: FieldMapperInputPort; table: MapperTableInput }> = [];
    for (const p of inputPorts) {
      seen.add(p.id);
      list.push({
        port: p,
        table: normalizedTables[p.id] ?? { portId: p.id, label: p.label || p.id, columns: [], rows: [] },
      });
    }
    for (const [k, tbl] of Object.entries(normalizedTables)) {
      if (seen.has(k)) continue;
      list.push({
        port: { id: k, label: tbl.label || k, description: '', color: 'emerald' },
        table: tbl,
      });
    }
    return list;
  }, [inputPorts, normalizedTables]);

  const primaryPortId = useMemo(() => {
    if (config.primaryPortId && normalizedTables[config.primaryPortId]) {
      return config.primaryPortId;
    }
    return orderedPortList[0]?.port.id ?? 'default';
  }, [config.primaryPortId, normalizedTables, orderedPortList]);

  const primaryTable = normalizedTables[primaryPortId] ?? {
    portId: primaryPortId,
    label: 'Primary',
    columns: sourceColumns,
    rows: sourceRows,
  };

  const isMultiTableUi =
    inputPorts.length > 0 ||
    orderedPortList.length > 1 ||
    arrayMappings.some((a) => Boolean(a.childPortId)) ||
    Boolean(config.primaryKeyColumn);

  const visibleTargets = useMemo(
    () => (showExcluded ? config.targetFields : config.targetFields.filter((f) => f.included)),
    [config.targetFields, showExcluded]
  );

  const mappingByTarget = useMemo(
    () => new Map(config.mappings.map((m) => [m.targetPath, m])),
    [config.mappings]
  );

  const arrayMappingByTarget = useMemo(
    () => new Map(arrayMappings.map((a) => [a.targetPath, a])),
    [arrayMappings]
  );

  // The dry-run maps EVERY source row so diagnostics (key errors, orphans, payload count) stay
  // exact. On large tables (~0.5s per pass at 50k rows) recomputing on every keystroke/drag
  // makes the modal stutter, so the dry-run follows a debounced copy of the config instead.
  const totalSourceRows = useMemo(
    () => Object.values(normalizedTables).reduce((sum, t) => sum + t.rows.length, 0),
    [normalizedTables]
  );
  const dryRunDelayMs = totalSourceRows > LARGE_DRY_RUN_ROW_THRESHOLD ? LARGE_DRY_RUN_DEBOUNCE_MS : 0;
  const [debouncedConfig, setDebouncedConfig] = useState(config);
  useEffect(() => {
    if (dryRunDelayMs === 0) return;
    const timer = setTimeout(() => setDebouncedConfig(config), dryRunDelayMs);
    return () => clearTimeout(timer);
  }, [config, dryRunDelayMs]);
  const dryRunConfig = dryRunDelayMs === 0 ? config : debouncedConfig;
  const dryRunPending = dryRunConfig !== config;

  const multiDryRun = useMemo(() => {
    if (isMultiTableUi) {
      return applyMultiTableFieldMappings(normalizedTables, dryRunConfig);
    }
    const sampleRows = primaryTable.rows.length > 0 ? primaryTable.rows : [{}];
    const single = applyFieldMappings(sampleRows, dryRunConfig);
    return {
      items: single.items,
      primaryRows: sampleRows,
      results: single.results.map((r) => ({ ...r, primaryKey: '', arrayCounts: {} })),
      validationErrors: single.validationErrors,
      fatalKeyErrors: [] as string[],
      diagnostics: {
        isMultiTable: false,
        primaryPortId,
        primaryPortLabel: primaryTable.label,
        primaryKeyColumn: dryRunConfig.primaryKeyColumn ?? null,
        primaryRowCount: sampleRows.length,
        payloadCount: single.results.length,
        emptyPrimaryKeys: [],
        duplicatePrimaryKeys: [],
        orphanChildRows: [],
        parentsWithoutChildren: [],
        childStats: [],
      },
    };
  }, [dryRunConfig, isMultiTableUi, normalizedTables, primaryPortId, primaryTable.label, primaryTable.rows]);

  // Filtered preview entries by Reference ID search
  const filteredPreviewEntries = useMemo(() => {
    const q = refSearch.trim().toLowerCase();
    return multiDryRun.results
      .map((res, idx) => ({ res, idx }))
      .filter(({ res, idx }) => {
        if (!q) return true;
        const label = res.primaryKey || `Row ${idx + 1}`;
        return label.toLowerCase().includes(q);
      });
  }, [multiDryRun.results, refSearch]);

  const computeLines = useCallback(() => {
    const container = canvasRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const offsetX = rect.left + container.clientLeft - container.scrollLeft;
    const offsetY = rect.top + container.clientTop - container.scrollTop;
    const nextLines: LineCoord[] = [];

    const addCurve = (srcKey: string, tgtKey: string, color: string, selected: boolean) => {
      const srcEl = sourceRefs.current.get(srcKey);
      const tgtEl = targetRefs.current.get(tgtKey);
      if (!srcEl || !tgtEl) return;
      const sRect = srcEl.getBoundingClientRect();
      const tRect = tgtEl.getBoundingClientRect();
      if ((sRect.width === 0 && sRect.height === 0) || (tRect.width === 0 && tRect.height === 0)) {
        return;
      }
      nextLines.push({
        id: `${srcKey}->${tgtKey}`,
        x1: sRect.right - offsetX,
        y1: sRect.top - offsetY + sRect.height / 2,
        x2: tRect.left - offsetX,
        y2: tRect.top - offsetY + tRect.height / 2,
        color,
        selected,
      });
    };

    // 1. Primary table -> scalar/object fields (or non-joined array fields)
    for (const rule of config.mappings) {
      const targetField = config.targetFields.find((f) => f.path === rule.targetPath);
      if (!targetField || !targetField.included) continue;
      if (arrayMappingByTarget.get(rule.targetPath)?.childPortId) continue;

      const cols: string[] = [];
      let color = '#34d399';
      if (rule.sourceMode === 'column' && rule.sourceColumn) {
        cols.push(rule.sourceColumn);
      } else if (rule.sourceMode === 'split' && rule.splitColumn) {
        cols.push(rule.splitColumn);
        color = '#a78bfa';
      } else if (rule.sourceMode === 'concat') {
        cols.push(...(rule.concatColumns ?? []));
        color = '#38bdf8';
      }
      const isSel = selectedTarget?.kind === 'field' && selectedTarget.path === rule.targetPath;
      for (const col of cols) {
        addCurve(`${primaryPortId}::${col}`, `field::${rule.targetPath}`, color, isSel);
      }
    }

    // 2. Child tables -> array item fields (or primitive array field)
    for (const arrRule of arrayMappings) {
      if (!arrRule.childPortId) continue;
      const tf = config.targetFields.find((f) => f.path === arrRule.targetPath);
      if (tf && !tf.included) continue;

      if (arrRule.itemMode === 'primitive' && arrRule.primitiveRule) {
        const pr = arrRule.primitiveRule;
        const cols: string[] = [];
        if (pr.sourceMode === 'column' && pr.sourceColumn) cols.push(pr.sourceColumn);
        else if (pr.sourceMode === 'split' && pr.splitColumn) cols.push(pr.splitColumn);
        else if (pr.sourceMode === 'concat') cols.push(...(pr.concatColumns ?? []));
        const isSel = selectedTarget?.kind === 'field' && selectedTarget.path === arrRule.targetPath;
        for (const col of cols) {
          addCurve(`${arrRule.childPortId}::${col}`, `field::${arrRule.targetPath}`, '#22d3ee', isSel);
        }
      } else {
        for (const itemRule of arrRule.itemMappings ?? []) {
          const cols: string[] = [];
          if (itemRule.sourceMode === 'column' && itemRule.sourceColumn) cols.push(itemRule.sourceColumn);
          else if (itemRule.sourceMode === 'split' && itemRule.splitColumn) cols.push(itemRule.splitColumn);
          else if (itemRule.sourceMode === 'concat') cols.push(...(itemRule.concatColumns ?? []));
          const isSel =
            selectedTarget?.kind === 'array_item' &&
            selectedTarget.arrayPath === arrRule.targetPath &&
            selectedTarget.itemPath === itemRule.targetPath;
          for (const col of cols) {
            addCurve(
              `${arrRule.childPortId}::${col}`,
              `item::${arrRule.targetPath}::${itemRule.targetPath}`,
              '#38bdf8',
              isSel
            );
          }
        }
      }
    }

    setLines(nextLines);
  }, [
    arrayMappingByTarget,
    arrayMappings,
    config.mappings,
    config.targetFields,
    primaryPortId,
    selectedTarget,
  ]);

  useLayoutEffect(() => {
    if (!open) return;
    computeLines();
    const rafId = requestAnimationFrame(computeLines);
    const timer = setTimeout(computeLines, 80);
    return () => {
      cancelAnimationFrame(rafId);
      clearTimeout(timer);
    };
  }, [
    open,
    computeLines,
    showExcluded,
    showPasteJson,
    addingCustom,
    addingItemForArray,
    expandedArrays,
    collapsedPorts,
    orderedPortList,
    config.targetFields.length,
  ]);

  useEffect(() => {
    if (!open) return;
    let rafId: number | null = null;
    const scheduleCompute = () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = null;
        computeLines();
      });
    };
    window.addEventListener('resize', scheduleCompute);
    const container = canvasRef.current;
    const ro =
      typeof ResizeObserver !== 'undefined' && container
        ? new ResizeObserver(scheduleCompute)
        : null;
    if (ro && container) {
      ro.observe(container);
    }
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      window.removeEventListener('resize', scheduleCompute);
      ro?.disconnect();
    };
  }, [open, computeLines]);

  if (!open) return null;

  // Helpers to update config cleanly
  const updateScalarRule = (
    targetPath: string,
    updater: (prev: FieldMappingRule) => FieldMappingRule
  ) => {
    if (isLocked) return;
    const field = config.targetFields.find((f) => f.path === targetPath);
    const existing =
      mappingByTarget.get(targetPath) ??
      makeEmptyRule(targetPath, defaultCastForFieldType(field?.type));
    const nextRule = updater(existing);
    const others = config.mappings.filter((m) => m.targetPath !== targetPath);
    onChange({ ...config, mappings: [...others, nextRule] });
  };

  const upsertArrayRule = (
    targetPath: string,
    updater: (prev: ArrayFieldMappingRule) => ArrayFieldMappingRule
  ) => {
    if (isLocked) return;
    const field = config.targetFields.find((f) => f.path === targetPath);
    const existing = arrayMappingByTarget.get(targetPath) ?? {
      targetPath,
      childPortId: '',
      parentKeyColumn: '',
      childKeyColumn: '',
      emptyBehavior: 'empty_array' as ArrayEmptyBehavior,
      itemMode: field?.itemType === 'primitive' ? ('primitive' as const) : ('object' as const),
      itemMappings: [],
      filters: [],
    };
    const nextRule = updater(existing);
    const others = arrayMappings.filter((a) => a.targetPath !== targetPath);
    onChange({ ...config, arrayMappings: [...others, nextRule] });
  };

  const removeArrayRule = (targetPath: string) => {
    if (isLocked) return;
    onChange({
      ...config,
      arrayMappings: arrayMappings.filter((a) => a.targetPath !== targetPath),
    });
  };

  const updateArrayItemRule = (
    arrayPath: string,
    itemPath: string,
    updater: (prev: FieldMappingRule) => FieldMappingRule
  ) => {
    if (isLocked) return;
    const arrField = config.targetFields.find((f) => f.path === arrayPath);
    const itemField = arrField?.itemFields?.find((it) => it.path === itemPath);
    upsertArrayRule(arrayPath, (arr) => {
      const existing =
        arr.itemMappings.find((m) => m.targetPath === itemPath) ??
        makeEmptyRule(itemPath, defaultCastForFieldType(itemField?.type));
      const nextItem = updater(existing);
      return {
        ...arr,
        itemMappings: [
          ...arr.itemMappings.filter((m) => m.targetPath !== itemPath),
          nextItem,
        ],
      };
    });
  };

  const connectSourceToScalarTarget = (src: ArmedSourceCol, targetPath: string) => {
    if (isLocked) return;
    const field = config.targetFields.find((f) => f.path === targetPath);
    const updatedFields = config.targetFields.map((f) =>
      f.path === targetPath ? { ...f, included: true } : f
    );

    // If dropping a child table column onto an array field:
    if (field?.type === 'array' && src.portId !== primaryPortId) {
      const existingArr = arrayMappingByTarget.get(targetPath);
      const isPrim = existingArr?.itemMode === 'primitive' || field.itemType === 'primitive';
      const nextArr: ArrayFieldMappingRule = existingArr
        ? {
            ...existingArr,
            childPortId: existingArr.childPortId || src.portId,
            ...(isPrim
              ? {
                  itemMode: 'primitive',
                  primitiveRule: {
                    ...(existingArr.primitiveRule ?? makeEmptyRule(targetPath)),
                    sourceMode: 'column',
                    sourceColumn: src.column,
                  },
                }
              : {}),
          }
        : {
            targetPath,
            childPortId: src.portId,
            parentKeyColumn: '',
            childKeyColumn:
              config.primaryKeyColumn &&
              normalizedTables[src.portId]?.columns.includes(config.primaryKeyColumn)
                ? config.primaryKeyColumn
                : '',
            emptyBehavior: 'empty_array',
            itemMode: isPrim ? 'primitive' : 'object',
            itemMappings: [],
            primitiveRule: isPrim
              ? { ...makeEmptyRule(targetPath), sourceMode: 'column', sourceColumn: src.column }
              : undefined,
            filters: [],
          };
      onChange({
        ...config,
        targetFields: updatedFields,
        arrayMappings: [...arrayMappings.filter((a) => a.targetPath !== targetPath), nextArr],
      });
      setExpandedArrays((prev) => ({ ...prev, [targetPath]: true }));
      setSelectedTarget({ kind: 'field', path: targetPath });
      setArmedSource(null);
      return;
    }

    const existing = mappingByTarget.get(targetPath);
    const defaultCast = defaultCastForFieldType(field?.type);
    const nextRule: FieldMappingRule = existing
      ? { ...existing, sourceMode: 'column', sourceColumn: src.column }
      : { ...makeEmptyRule(targetPath, defaultCast), sourceColumn: src.column };

    onChange({
      ...config,
      targetFields: updatedFields,
      mappings: [...config.mappings.filter((m) => m.targetPath !== targetPath), nextRule],
    });
    setSelectedTarget({ kind: 'field', path: targetPath });
    setArmedSource(null);
  };

  const connectSourceToArrayItem = (
    src: ArmedSourceCol,
    arrayPath: string,
    itemPath: string
  ) => {
    if (isLocked) return;
    const arrField = config.targetFields.find((f) => f.path === arrayPath);
    const itemField = arrField?.itemFields?.find((it) => it.path === itemPath);
    const updatedFields = config.targetFields.map((f) =>
      f.path === arrayPath
        ? {
            ...f,
            included: true,
            itemFields: (f.itemFields ?? []).map((it) =>
              it.path === itemPath ? { ...it, included: true } : it
            ),
          }
        : f
    );

    const existingArr = arrayMappingByTarget.get(arrayPath);
    const targetPortId = existingArr?.childPortId || src.portId;
    const childCols = normalizedTables[targetPortId]?.columns ?? [];
    const guessedChildKey =
      existingArr?.childKeyColumn ||
      (config.primaryKeyColumn && childCols.includes(config.primaryKeyColumn)
        ? config.primaryKeyColumn
        : '');

    const existingItemRule = existingArr?.itemMappings.find((m) => m.targetPath === itemPath);
    const nextItemRule: FieldMappingRule = existingItemRule
      ? { ...existingItemRule, sourceMode: 'column', sourceColumn: src.column }
      : {
          ...makeEmptyRule(itemPath, defaultCastForFieldType(itemField?.type)),
          sourceColumn: src.column,
        };

    const nextArr: ArrayFieldMappingRule = {
      targetPath: arrayPath,
      childPortId: targetPortId,
      parentKeyColumn: existingArr?.parentKeyColumn ?? '',
      childKeyColumn: guessedChildKey,
      emptyBehavior: existingArr?.emptyBehavior ?? 'empty_array',
      itemMode: 'object',
      itemMappings: [
        ...(existingArr?.itemMappings ?? []).filter((m) => m.targetPath !== itemPath),
        nextItemRule,
      ],
      primitiveRule: existingArr?.primitiveRule,
      filters: existingArr?.filters ?? [],
    };

    onChange({
      ...config,
      targetFields: updatedFields,
      arrayMappings: [...arrayMappings.filter((a) => a.targetPath !== arrayPath), nextArr],
    });
    setSelectedTarget({ kind: 'array_item', arrayPath, itemPath });
    setArmedSource(null);
  };

  const unlinkTarget = (targetPath: string) => {
    if (isLocked) return;
    onChange({
      ...config,
      mappings: config.mappings.filter((m) => m.targetPath !== targetPath),
    });
  };

  const unlinkArrayItem = (arrayPath: string, itemPath: string) => {
    if (isLocked) return;
    upsertArrayRule(arrayPath, (arr) => ({
      ...arr,
      itemMappings: arr.itemMappings.filter((m) => m.targetPath !== itemPath),
    }));
  };

  const handleAddInputPort = () => {
    if (isLocked) return;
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
      color: PORT_PALETTE[inputPorts.length % PORT_PALETTE.length],
    };
    const nextPorts = [...inputPorts, nextPort];
    onChange({
      ...config,
      inputPorts: nextPorts,
      primaryPortId: config.primaryPortId || nextPorts[0].id,
    });
  };

  const applyExtractedSchemaFields = (
    extracted: TargetField[],
    meta: { dataPath: string; candidatePaths: string[]; sampleResponse: unknown; fetchedAt?: string }
  ) => {
    const existingByPath = new Map(config.targetFields.map((f) => [f.path, f]));
    const preserved = extracted.map((rf) => {
      const prev = existingByPath.get(rf.path);
      if (!prev) return rf;
      const mergedItemFields =
        rf.type === 'array'
          ? (rf.itemFields ?? []).map((it) => {
              const prevIt = prev.itemFields?.find((p) => p.path === it.path);
              return prevIt ? { ...it, required: prevIt.required, included: prevIt.included } : it;
            })
          : rf.itemFields;
      const customItems = (prev.itemFields ?? []).filter(
        (ci) => ci.isCustom && !(mergedItemFields ?? []).some((m) => m.path === ci.path)
      );
      return {
        ...rf,
        required: prev.required,
        included: prev.included,
        itemFields:
          rf.type === 'array' ? [...(mergedItemFields ?? []), ...customItems] : rf.itemFields,
      };
    });
    const customFields = config.targetFields.filter((f) => f.isCustom);
    const mergedFields: TargetField[] = [
      ...preserved,
      ...customFields.filter((cf) => !preserved.some((rf) => rf.path === cf.path)),
    ];

    const autoMappings =
      config.mappings.length === 0 && primaryTable.columns.length > 0
        ? autoMatchColumns(
            primaryTable.columns,
            mergedFields.filter((f) => f.type !== 'array' || !arrayMappingByTarget.has(f.path)),
            []
          )
        : config.mappings;

    const nextExpanded: Record<string, boolean> = { ...expandedArrays };
    for (const f of mergedFields) {
      if (f.type === 'array') nextExpanded[f.path] = true;
    }
    setExpandedArrays(nextExpanded);

    onChange({
      ...config,
      schemaSource: {
        ...config.schemaSource,
        dataPath: meta.dataPath,
        candidatePaths: meta.candidatePaths,
        lastFetchedAt: meta.fetchedAt ?? new Date().toISOString(),
        sampleResponse: meta.sampleResponse,
      },
      targetFields: mergedFields,
      mappings: autoMappings,
    });
    if (!selectedTarget && mergedFields.length > 0) {
      const first = mergedFields.find((f) => f.included)?.path ?? mergedFields[0].path;
      setSelectedTarget({ kind: 'field', path: first });
    }
  };

  const handleFetchSchema = async () => {
    setFetching(true);
    setFetchError(null);
    setFetchMeta(null);
    try {
      const res = await api.fetchSchemaSample({
        connectionId: config.schemaSource.connectionId,
        env: activeEnv,
        path: config.schemaSource.path,
        dataPath: config.schemaSource.dataPath,
      });
      applyExtractedSchemaFields(res.targetFields, {
        dataPath: res.dataPath,
        candidatePaths: res.candidatePaths,
        sampleResponse: res.sampleResponse,
        fetchedAt: res.fetchedAt,
      });
      setFetchMeta(
        `HTTP ${res.httpStatus} · ${res.durationMs}ms · Discovered ${res.targetFields.length} fields`
      );
    } catch (err) {
      setFetchError(err instanceof Error ? err.message : String(err));
    } finally {
      setFetching(false);
    }
  };

  const handleExtractFromPastedJson = () => {
    setSampleJsonError(null);
    try {
      const res = extractFieldsFromJsonSample(sampleJsonText);
      applyExtractedSchemaFields(res.targetFields, {
        dataPath: res.dataPath,
        candidatePaths: res.candidatePaths,
        sampleResponse: res.sampleResponse,
      });
      setShowPasteJson(false);
      setFetchMeta(`Extracted ${res.targetFields.length} target fields from Sample JSON`);
    } catch (err) {
      setSampleJsonError(err instanceof Error ? err.message : 'Invalid JSON');
    }
  };

  const handleDataPathChange = (nextDataPath: string) => {
    if (isLocked || !config.schemaSource.sampleResponse) return;
    const extracted = extractFieldsFromSample(config.schemaSource.sampleResponse, nextDataPath);
    const customFields = config.targetFields.filter((f) => f.isCustom);
    const mergedFields = [
      ...extracted,
      ...customFields.filter((cf) => !extracted.some((rf) => rf.path === cf.path)),
    ];
    onChange({
      ...config,
      schemaSource: { ...config.schemaSource, dataPath: nextDataPath },
      targetFields: mergedFields,
    });
  };

  const handleAutoMatch = () => {
    if (isLocked) return;
    const scalarTargets = config.targetFields.filter(
      (f) => f.type !== 'array' || !arrayMappingByTarget.get(f.path)?.childPortId
    );
    const matchedScalars = autoMatchColumns(
      primaryTable.columns,
      scalarTargets,
      config.mappings
    );
    const matchedArrays = arrayMappings.map((arr) => {
      if (!arr.childPortId || arr.itemMode !== 'object') return arr;
      const tf = config.targetFields.find((f) => f.path === arr.targetPath);
      const childCols = normalizedTables[arr.childPortId]?.columns ?? [];
      if (!tf?.itemFields?.length || childCols.length === 0) return arr;
      return {
        ...arr,
        itemMappings: autoMatchArrayItemColumns(childCols, tf.itemFields, arr.itemMappings),
      };
    });
    onChange({ ...config, mappings: matchedScalars, arrayMappings: matchedArrays });
  };

  const handleAddCustomField = () => {
    const trimmed = customPath.trim();
    if (!trimmed) return;
    if (config.targetFields.some((f) => f.path === trimmed)) {
      setSelectedTarget({ kind: 'field', path: trimmed });
      setAddingCustom(false);
      setCustomPath('');
      return;
    }
    const newField: TargetField = {
      path: trimmed,
      type: customType,
      required: false,
      included: true,
      isReadOnlyHint: false,
      isCustom: true,
      ...(customType === 'array'
        ? { itemType: customArrayItemType, itemFields: [] }
        : {}),
    };
    onChange({ ...config, targetFields: [...config.targetFields, newField] });
    if (customType === 'array') {
      setExpandedArrays((prev) => ({ ...prev, [trimmed]: true }));
    }
    setSelectedTarget({ kind: 'field', path: trimmed });
    setAddingCustom(false);
    setCustomPath('');
  };

  const handleAddArrayItemField = (arrayPath: string) => {
    const trimmed = newItemPath.trim();
    if (!trimmed) return;
    const arrField = config.targetFields.find((f) => f.path === arrayPath);
    if (!arrField) return;
    const existingItems = arrField.itemFields ?? [];
    if (existingItems.some((it) => it.path === trimmed)) {
      setSelectedTarget({ kind: 'array_item', arrayPath, itemPath: trimmed });
      setAddingItemForArray(null);
      setNewItemPath('');
      return;
    }
    const newItem: TargetArrayItemField = {
      path: trimmed,
      type: newItemType,
      required: false,
      included: true,
      isReadOnlyHint: false,
      isCustom: true,
    };
    onChange({
      ...config,
      targetFields: config.targetFields.map((f) =>
        f.path === arrayPath
          ? { ...f, itemType: 'object', itemFields: [...existingItems, newItem] }
          : f
      ),
    });
    setSelectedTarget({ kind: 'array_item', arrayPath, itemPath: trimmed });
    setAddingItemForArray(null);
    setNewItemPath('');
  };

  const handleSavePreset = async () => {
    if (!presetName.trim()) return;
    await api.savePreset({
      name: presetName.trim(),
      targetFields: config.targetFields,
      mappings: config.mappings,
      arrayMappings,
    });
    setPresetName('');
    setSavingPreset(false);
    onPresetSaved();
  };

  const handleLoadPreset = (presetId: string) => {
    if (isLocked) return;
    const preset = presets.find((p) => p.id === presetId);
    if (!preset) return;
    onChange({
      ...config,
      targetFields: preset.targetFields,
      mappings: preset.mappings,
      arrayMappings: preset.arrayMappings ?? [],
      presetId: preset.id,
    });
  };

  // Resolve selected target details for bottom-left inspector
  const selectedField =
    selectedTarget?.kind === 'field'
      ? config.targetFields.find((f) => f.path === selectedTarget.path) ?? null
      : null;

  const selectedArrayForItem =
    selectedTarget?.kind === 'array_item'
      ? config.targetFields.find((f) => f.path === selectedTarget.arrayPath) ?? null
      : null;
  const selectedItemField =
    selectedTarget?.kind === 'array_item'
      ? selectedArrayForItem?.itemFields?.find((it) => it.path === selectedTarget.itemPath) ?? null
      : null;

  const clampedRowIdx = Math.min(previewRowIdx, Math.max(0, multiDryRun.results.length - 1));
  const currentPreview = multiDryRun.results[clampedRowIdx];
  const diag = multiDryRun.diagnostics;
  const totalKeyErrors = diag.emptyPrimaryKeys.length + diag.duplicatePrimaryKeys.length;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--modal-backdrop)] p-3 backdrop-blur-sm">
      <div className="flex h-[94vh] w-[97vw] max-w-[1580px] flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-950/85 px-5 py-2.5">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-violet-500/40 bg-violet-500/15 text-violet-300">
              <ArrowRightLeft className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-50">
                Visual Field Mapper {isMultiTableUi ? '· Multi-CSV Payload Builder' : '& GET Schema Discovery'}
              </h2>
              <p className="text-[11px] text-slate-400">
                ลากคอลัมน์จากตารางหลักเข้าฟิลด์ทั่วไป และลากจากตารางลูกเข้าฟิลด์ array[] — ดู Preview JSON จริงตาม Reference ID (ไม่เรียก HTTP)
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {loadingFullUpstream && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[11px] font-medium text-sky-200">
                <Loader2 className="h-3 w-3 animate-spin" />
                Loading full upstream data…
              </span>
            )}
            <select
              value={config.presetId ?? ''}
              disabled={isLocked}
              onChange={(e) => handleLoadPreset(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200 outline-none focus:border-violet-500"
            >
              <option value="">Load Mapping Preset...</option>
              {presets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>

            {savingPreset ? (
              <div className="flex items-center gap-1">
                <input
                  value={presetName}
                  onChange={(e) => setPresetName(e.target.value)}
                  placeholder="Preset name..."
                  className="w-36 rounded-lg border border-violet-500/50 bg-slate-950 px-2 py-1 text-xs text-slate-100 outline-none"
                  autoFocus
                />
                <button
                  type="button"
                  onClick={() => void handleSavePreset()}
                  className="rounded-lg bg-violet-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-violet-500"
                >
                  Save
                </button>
                <button
                  type="button"
                  onClick={() => setSavingPreset(false)}
                  className="rounded-lg p-1 text-slate-400 hover:bg-slate-800"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={isLocked}
                onClick={() => setSavingPreset(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700 disabled:opacity-50"
              >
                <BookmarkPlus className="h-3.5 w-3.5 text-violet-400" />
                Save Preset
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-500"
            >
              <Check className="h-3.5 w-3.5" />
              Done
            </button>
          </div>
        </div>

        {/* Step 1: GET Schema Discovery + Paste Sample JSON Bar */}
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 bg-slate-900/90 px-5 py-2">
          <span className="rounded bg-emerald-500/15 px-2 py-1 font-mono text-[10px] font-bold text-emerald-300">
            GET
          </span>
          <select
            value={config.schemaSource.connectionId ?? ''}
            disabled={isLocked}
            onChange={(e) =>
              onChange({
                ...config,
                schemaSource: { ...config.schemaSource, connectionId: e.target.value || undefined },
              })
            }
            className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200 outline-none focus:border-violet-500"
          >
            <option value="">(No Connection / Full URL)</option>
            {connections.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} [{activeEnv}]
              </option>
            ))}
          </select>

          <input
            value={config.schemaSource.path}
            disabled={isLocked}
            onChange={(e) =>
              onChange({
                ...config,
                schemaSource: { ...config.schemaSource, path: e.target.value },
              })
            }
            placeholder="/api/v1/migration/requests?limit=1"
            className="min-w-[200px] flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 font-mono text-xs text-slate-100 outline-none focus:border-violet-500"
          />

          <button
            type="button"
            disabled={fetching || isLocked}
            onClick={() => void handleFetchSchema()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-2.5 py-1 text-xs font-semibold text-white transition hover:bg-violet-500 disabled:opacity-50"
          >
            {fetching ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Fetch Schema
          </button>

          <button
            type="button"
            disabled={isLocked}
            onClick={() => {
              setShowPasteJson((v) => !v);
              setSampleJsonError(null);
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold transition disabled:opacity-50 ${
              showPasteJson
                ? 'border-sky-400 bg-sky-500/20 text-sky-200'
                : 'border-sky-500/40 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20'
            }`}
          >
            <ClipboardPaste className="h-3.5 w-3.5" />
            Paste Sample JSON
          </button>

          {config.schemaSource.candidatePaths.length > 0 && (
            <div className="flex items-center gap-1">
              <span className="text-[11px] text-slate-400">Path:</span>
              <select
                value={config.schemaSource.dataPath}
                disabled={isLocked}
                onChange={(e) => handleDataPathChange(e.target.value)}
                className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-amber-300 outline-none"
              >
                {config.schemaSource.candidatePaths.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="ml-auto flex items-center gap-1.5">
            <button
              type="button"
              disabled={isLocked || primaryTable.columns.length === 0}
              onClick={handleAutoMatch}
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-xs font-medium text-emerald-300 transition hover:bg-emerald-500/25 disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              Auto-Match
            </button>
            <button
              type="button"
              onClick={() => setShowExcluded((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-300 hover:bg-slate-700"
            >
              {showExcluded ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
              {showExcluded ? 'Excluded' : 'Hidden'}
            </button>
          </div>
        </div>

        {/* Multi-Table Primary Key Bar */}
        {isMultiTableUi && (
          <div className="flex flex-wrap items-center gap-3 border-b border-slate-800 bg-slate-950/70 px-5 py-2 text-xs">
            <div className="flex items-center gap-1.5 text-emerald-300">
              <Star className="h-3.5 w-3.5" />
              <span className="font-semibold">Primary Table:</span>
              <select
                value={primaryPortId}
                disabled={isLocked}
                onChange={(e) => onChange({ ...config, primaryPortId: e.target.value })}
                className="rounded-lg border border-emerald-500/40 bg-slate-900 px-2 py-1 text-xs font-semibold text-emerald-200 outline-none"
              >
                {orderedPortList.map(({ port, table }) => (
                  <option key={port.id} value={port.id}>
                    {port.label || port.id} ({table.rows.length} rows)
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-1.5 text-amber-300">
              <KeyRound className="h-3.5 w-3.5" />
              <span className="font-semibold">Primary Key:</span>
              {primaryTable.columns.length > 0 ? (
                <select
                  value={config.primaryKeyColumn ?? ''}
                  disabled={isLocked}
                  onChange={(e) =>
                    onChange({ ...config, primaryKeyColumn: e.target.value || undefined })
                  }
                  className="rounded-lg border border-amber-500/40 bg-slate-900 px-2 py-1 text-xs text-amber-200 outline-none"
                >
                  <option value="">-- Select Key Column --</option>
                  {primaryTable.columns.map((col) => (
                    <option key={col} value={col}>
                      {col}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  value={config.primaryKeyColumn ?? ''}
                  disabled={isLocked}
                  onChange={(e) =>
                    onChange({ ...config, primaryKeyColumn: e.target.value || undefined })
                  }
                  placeholder="Reference ID"
                  className="w-36 rounded-lg border border-amber-500/40 bg-slate-900 px-2 py-1 text-xs text-amber-200 outline-none"
                />
              )}
              <span className="hidden rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400 xl:inline">
                Text key (keeps 00127)
              </span>
            </div>

            <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300">
              <input
                type="checkbox"
                checked={Boolean(config.failOnOrphanChildRows)}
                disabled={isLocked}
                onChange={(e) =>
                  onChange({ ...config, failOnOrphanChildRows: e.target.checked })
                }
                className="accent-amber-500"
              />
              Fail on orphan child rows
            </label>

            <button
              type="button"
              disabled={isLocked}
              onClick={handleAddInputPort}
              className="ml-auto inline-flex items-center gap-1 rounded-lg border border-violet-500/40 bg-violet-500/15 px-2 py-1 text-[11px] font-semibold text-violet-200 hover:bg-violet-500/25 disabled:opacity-45"
            >
              <Plus className="h-3 w-3" /> Add CSV Port
            </button>
          </div>
        )}

        {/* Collapsible Paste Sample JSON Panel */}
        {showPasteJson && (
          <div className="space-y-2 border-b border-sky-500/30 bg-slate-950 px-5 py-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-sky-300">
                  Paste Target JSON Payload Sample (รองรับ nested object & array เช่น recipients[], attachments[])
                </span>
                <button
                  type="button"
                  onClick={() => setSampleJsonText(SAMPLE_MIGRATION_JSON)}
                  className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] text-slate-300 hover:border-sky-500 hover:text-sky-300"
                >
                  Insert REF-001 Example
                </button>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={!sampleJsonText.trim()}
                  onClick={handleExtractFromPastedJson}
                  className="rounded-lg bg-sky-600 px-3 py-1 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-45"
                >
                  Extract Target Schema
                </button>
                <button
                  type="button"
                  onClick={() => setShowPasteJson(false)}
                  className="rounded p-1 text-slate-400 hover:text-slate-50"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
            <SyntaxEditor
              value={sampleJsonText}
              onChange={setSampleJsonText}
              language="json"
              height="135px"
              placeholder='{ "referenceId": "REF-001", "title": "Access request", "recipients": [{ "name": "A", "email": "a@example.com" }] }'
            />
            {sampleJsonError && (
              <div className="text-[11px] text-rose-300">{sampleJsonError}</div>
            )}
          </div>
        )}

        {(fetchError || fetchMeta) && (
          <div
            className={`flex items-center justify-between px-5 py-1.5 text-xs ${
              fetchError ? 'bg-rose-950/60 text-rose-300' : 'bg-emerald-950/40 text-emerald-300'
            }`}
          >
            <span>{fetchError ?? fetchMeta}</span>
            <button
              type="button"
              onClick={() => {
                setFetchError(null);
                setFetchMeta(null);
              }}
              className="text-slate-400 hover:text-slate-50"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Step 2: Interactive Drag & Drop Area with SVG Bezier Curves */}
        <div className="min-h-0 flex-1 overflow-y-auto bg-slate-950/60">
          <div
            ref={canvasRef}
            className="relative grid min-h-full grid-cols-[minmax(270px,1.05fr)_90px_minmax(360px,1.4fr)] p-4"
          >
            {/* SVG Overlay (lives in the same non-scrolling content box as cards so scrolling never drifts) */}
            <svg className="pointer-events-none absolute inset-0 z-20 h-full w-full overflow-visible">
              {(() => {
                const hasSelected = lines.some((l) => l.selected);
                const orderedLines = [...lines].sort(
                  (a, b) => Number(a.selected) - Number(b.selected)
                );
                return orderedLines.map((line) => {
                  const span = Math.max(0, line.x2 - line.x1);
                  const dx = Math.min(Math.max(28, span * 0.45), span * 0.85);
                  const d = `M ${line.x1} ${line.y1} C ${line.x1 + dx} ${line.y1}, ${line.x2 - dx} ${line.y2}, ${line.x2} ${line.y2}`;
                  const opacity = line.selected ? 1 : hasSelected ? 0.3 : 0.6;
                  return (
                    <g key={line.id}>
                      <path
                        d={d}
                        fill="none"
                        stroke={line.color}
                        strokeWidth={line.selected ? 3 : 1.9}
                        strokeOpacity={opacity}
                      />
                      <circle
                        cx={line.x1}
                        cy={line.y1}
                        r={line.selected ? 3.8 : 3}
                        fill={line.color}
                        fillOpacity={line.selected ? 1 : hasSelected ? 0.45 : 0.85}
                      />
                      <circle
                        cx={line.x2}
                        cy={line.y2}
                        r={line.selected ? 3.8 : 3}
                        fill={line.color}
                        fillOpacity={line.selected ? 1 : hasSelected ? 0.45 : 0.85}
                      />
                    </g>
                  );
                });
              })()}
            </svg>

          {/* Left: Source Files / Ports & Columns */}
          <div className="z-10 flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-emerald-400">
                Source CSV / Tables ({orderedPortList.length})
              </span>
              {!isMultiTableUi && !isLocked && (
                <button
                  type="button"
                  onClick={handleAddInputPort}
                  className="inline-flex items-center gap-1 rounded border border-violet-500/40 bg-violet-500/15 px-2 py-0.5 text-[10px] font-semibold text-violet-200 hover:bg-violet-500/25"
                >
                  <Plus className="h-3 w-3" /> Multi-CSV Ports
                </button>
              )}
            </div>

            {armedSource && (
              <div className="flex items-center justify-between rounded-lg border border-indigo-500/50 bg-indigo-500/15 px-2.5 py-1 text-[11px] text-indigo-200">
                <span>
                  Click a Target Field to connect{' '}
                  <strong className="font-mono">
                    {normalizedTables[armedSource.portId]?.label}.{armedSource.column}
                  </strong>
                </span>
                <button
                  type="button"
                  onClick={() => setArmedSource(null)}
                  className="text-indigo-300 hover:text-slate-50"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            )}

            {orderedPortList.map(({ port, table }) => {
              const isPrimary = port.id === primaryPortId;
              const isCollapsed = Boolean(collapsedPorts[port.id]);
              const badgeCls =
                PORT_BADGE_CLS[isPrimary ? 'emerald' : port.color] ?? PORT_BADGE_CLS.violet;
              const dotCls = PORT_DOT_CLS[isPrimary ? 'emerald' : port.color] ?? PORT_DOT_CLS.violet;

              return (
                <div
                  key={port.id}
                  className={`rounded-xl border ${
                    isPrimary
                      ? 'border-emerald-500/40 bg-slate-900/95'
                      : 'border-slate-800 bg-slate-900/80'
                  }`}
                >
                  {/* Port Header */}
                  <div className="flex items-center justify-between gap-1.5 border-b border-slate-800/80 px-2.5 py-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setCollapsedPorts((prev) => ({ ...prev, [port.id]: !prev[port.id] }))
                      }
                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                    >
                      {isCollapsed ? (
                        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                      )}
                      <span className={`h-2 w-2 shrink-0 rounded-full ${dotCls}`} />
                      <span className="truncate text-xs font-bold text-slate-100">
                        {port.label || port.id}
                      </span>
                      <span className="shrink-0 font-mono text-[10px] text-slate-400">
                        ({table.rows.length}r · {table.columns.length}c)
                      </span>
                    </button>

                    <div className="flex shrink-0 items-center gap-1">
                      {isPrimary ? (
                        <span className={`rounded border px-1.5 py-0.2 text-[9px] font-bold uppercase ${badgeCls}`}>
                          ★ Primary
                        </span>
                      ) : (
                        isMultiTableUi &&
                        !isLocked && (
                          <button
                            type="button"
                            onClick={() => onChange({ ...config, primaryPortId: port.id })}
                            className="rounded border border-slate-700 px-1.5 py-0.2 text-[9px] text-slate-400 hover:border-emerald-500/50 hover:text-emerald-300"
                          >
                            Set Primary
                          </button>
                        )
                      )}
                      {isMultiTableUi && inputPorts.length > 0 && !isLocked && (
                        <button
                          type="button"
                          title="Remove port"
                          onClick={() => {
                            if (onRemovePort) {
                              onRemovePort(port.id);
                            } else {
                              const nextPorts = inputPorts.filter((p) => p.id !== port.id);
                              onChange({
                                ...config,
                                inputPorts: nextPorts,
                                primaryPortId:
                                  config.primaryPortId === port.id
                                    ? nextPorts[0]?.id
                                    : config.primaryPortId,
                                arrayMappings: arrayMappings.filter((a) => a.childPortId !== port.id),
                              });
                            }
                          }}
                          className="rounded p-0.5 text-slate-500 hover:text-rose-400"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Port Columns */}
                  {!isCollapsed && (
                    <div className="space-y-1.5 p-2">
                      {table.columns.length === 0 ? (
                        <div className="rounded-lg border border-dashed border-slate-800 px-2.5 py-3 text-center text-[11px] text-slate-500">
                          ยังไม่มีคอลัมน์ — ต่อสายโหนด Excel/CSV Input เข้าพอร์ต <span className="font-mono text-slate-300">{port.id}</span>
                        </div>
                      ) : (
                        table.columns.map((col) => {
                          const srcKey = `${port.id}::${col}`;
                          const sampleVal = table.rows[0]?.[col];
                          const isArmed =
                            armedSource?.portId === port.id && armedSource?.column === col;

                          const isMapped = isPrimary
                            ? config.mappings.some(
                                (m) =>
                                  m.sourceColumn === col ||
                                  m.splitColumn === col ||
                                  m.concatColumns.includes(col)
                              ) ||
                              config.primaryKeyColumn === col ||
                              arrayMappings.some((a) => a.parentKeyColumn === col)
                            : arrayMappings.some(
                                (a) =>
                                  a.childPortId === port.id &&
                                  (a.childKeyColumn === col ||
                                    a.primitiveRule?.sourceColumn === col ||
                                    a.itemMappings.some(
                                      (im) =>
                                        im.sourceColumn === col ||
                                        im.splitColumn === col ||
                                        im.concatColumns.includes(col)
                                    ))
                              );

                          return (
                            <div
                              key={srcKey}
                              ref={(el) => {
                                if (el) sourceRefs.current.set(srcKey, el);
                                else sourceRefs.current.delete(srcKey);
                              }}
                              draggable={!isLocked}
                              onDragStart={(e) => {
                                e.dataTransfer.setData(
                                  'application/x-apiops-source-col',
                                  JSON.stringify({ portId: port.id, column: col })
                                );
                                e.dataTransfer.setData('text/plain', col);
                                e.dataTransfer.effectAllowed = 'link';
                                setArmedSource({ portId: port.id, column: col });
                              }}
                              onDragEnd={() => setDragOverKey(null)}
                              onClick={() => {
                                if (isLocked) return;
                                setArmedSource(isArmed ? null : { portId: port.id, column: col });
                              }}
                              className={`group flex cursor-grab items-center justify-between rounded-lg border px-2.5 py-1.5 transition active:cursor-grabbing ${
                                isArmed
                                  ? 'border-indigo-400 bg-indigo-500/20 ring-2 ring-indigo-500/40'
                                  : isMapped
                                    ? isPrimary
                                      ? 'border-emerald-500/40 bg-slate-950/80 hover:border-emerald-400'
                                      : 'border-sky-500/40 bg-slate-950/80 hover:border-sky-400'
                                    : 'border-slate-800 bg-slate-950/60 hover:border-slate-600'
                              }`}
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate text-xs font-semibold text-slate-100">
                                    {col}
                                  </span>
                                  {isPrimary && config.primaryKeyColumn === col && (
                                    <span className="rounded bg-amber-500/20 px-1 py-0.2 text-[9px] font-bold text-amber-300">
                                      PK
                                    </span>
                                  )}
                                </div>
                                <div className="truncate text-[10px] text-slate-400">
                                  {sampleVal !== undefined && sampleVal !== ''
                                    ? String(sampleVal)
                                    : '(empty)'}
                                </div>
                              </div>
                              <div
                                className={`h-2.5 w-2.5 shrink-0 rounded-full border-2 ${
                                  isMapped
                                    ? isPrimary
                                      ? 'border-emerald-300 bg-emerald-400'
                                      : 'border-sky-300 bg-sky-400'
                                    : 'border-slate-600 bg-slate-800 group-hover:border-indigo-400'
                                }`}
                              />
                            </div>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Center spacer for Bezier lines */}
          <div />

          {/* Right: Target JSON Structure (Scalar/Object + Expandable Array[]) */}
          <div className="z-10 flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-violet-400">
                Target JSON Structure ({config.targetFields.filter((f) => f.included).length}/
                {config.targetFields.length})
              </span>

              <button
                type="button"
                disabled={isLocked}
                onClick={() => setAddingCustom((v) => !v)}
                className="inline-flex items-center gap-1 rounded-md border border-violet-500/40 bg-violet-500/15 px-2 py-1 text-[11px] font-medium text-violet-200 hover:bg-violet-500/25 disabled:opacity-50"
              >
                <Plus className="h-3 w-3" />
                Add Target Field
              </button>
            </div>

            {addingCustom && (
              <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-violet-500/40 bg-slate-900 p-2">
                <input
                  value={customPath}
                  onChange={(e) => setCustomPath(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleAddCustomField();
                  }}
                  placeholder="e.g. title, recipients, meta.source"
                  className="min-w-[160px] flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 font-mono text-xs text-slate-100 outline-none"
                  autoFocus
                />
                <select
                  value={customType}
                  onChange={(e) => setCustomType(e.target.value as TargetFieldType)}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200"
                >
                  <option value="string">string</option>
                  <option value="number">number</option>
                  <option value="boolean">boolean</option>
                  <option value="array">array[]</option>
                  <option value="object">object</option>
                </select>
                {customType === 'array' && (
                  <select
                    value={customArrayItemType}
                    onChange={(e) =>
                      setCustomArrayItemType(e.target.value as 'object' | 'primitive')
                    }
                    className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-sky-300"
                  >
                    <option value="object">object[]</option>
                    <option value="primitive">primitive[]</option>
                  </select>
                )}
                <button
                  type="button"
                  onClick={handleAddCustomField}
                  className="rounded-lg bg-violet-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-violet-500"
                >
                  Add
                </button>
              </div>
            )}

            {visibleTargets.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-700 p-6 text-center text-xs text-slate-500">
                กด <strong className="text-sky-300">Paste Sample JSON</strong>,{' '}
                <strong className="text-violet-300">Fetch Schema</strong> หรือ{' '}
                <strong className="text-violet-300">+ Add Target Field</strong> เพื่อกำหนดโครง JSON ปลายทาง
              </div>
            ) : (
              visibleTargets.map((field) => {
                const isArray = field.type === 'array';
                const arrRule = isArray ? arrayMappingByTarget.get(field.path) : undefined;
                const scalarRule = mappingByTarget.get(field.path);
                const isSelected =
                  selectedTarget?.kind === 'field' && selectedTarget.path === field.path;
                const dropKey = `field::${field.path}`;
                const isDragOver = dragOverKey === dropKey;
                const isExpanded = isArray && Boolean(expandedArrays[field.path]);

                const scalarDesc = describeMappingRule(scalarRule);
                const hasArrayJoin = Boolean(arrRule?.childPortId);
                const childPortLabel = arrRule?.childPortId
                  ? normalizedTables[arrRule.childPortId]?.label || arrRule.childPortId
                  : '';

                const effectiveParentKey = arrRule?.parentKeyColumn || config.primaryKeyColumn || '?';
                const effectiveChildKey = arrRule?.childKeyColumn || '?';
                const itemFields = field.itemFields ?? [];

                const parseDroppedSource = (e: React.DragEvent): ArmedSourceCol | null => {
                  const rawJson = e.dataTransfer.getData('application/x-apiops-source-col');
                  if (rawJson) {
                    try {
                      return JSON.parse(rawJson) as ArmedSourceCol;
                    } catch {
                      // fallback
                    }
                  }
                  const col = e.dataTransfer.getData('text/plain');
                  if (col) return { portId: armedSource?.portId ?? primaryPortId, column: col };
                  return armedSource;
                };

                return (
                  <div key={field.path} className="space-y-1">
                    <div
                      ref={(el) => {
                        if (el) targetRefs.current.set(dropKey, el);
                        else targetRefs.current.delete(dropKey);
                      }}
                      onDragOver={(e) => {
                        if (isLocked) return;
                        e.preventDefault();
                        e.dataTransfer.dropEffect = 'link';
                        if (dragOverKey !== dropKey) setDragOverKey(dropKey);
                      }}
                      onDragLeave={() => setDragOverKey(null)}
                      onDrop={(e) => {
                        e.preventDefault();
                        setDragOverKey(null);
                        const src = parseDroppedSource(e);
                        if (src) connectSourceToScalarTarget(src, field.path);
                      }}
                      onClick={() => {
                        if (armedSource && !isLocked) {
                          connectSourceToScalarTarget(armedSource, field.path);
                        } else {
                          setSelectedTarget({ kind: 'field', path: field.path });
                        }
                      }}
                      className={`flex cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2 transition ${
                        !field.included
                          ? 'border-slate-800/70 bg-slate-900/40 opacity-50'
                          : isDragOver
                            ? 'border-violet-400 bg-violet-500/20 ring-2 ring-violet-400/50'
                            : isSelected
                              ? 'border-indigo-400 bg-slate-900 ring-2 ring-indigo-500/40'
                              : hasArrayJoin
                                ? 'border-sky-500/45 bg-slate-900 hover:border-sky-400'
                                : scalarDesc.hasMapping
                                  ? 'border-emerald-500/35 bg-slate-900 hover:border-slate-600'
                                  : 'border-slate-800 bg-slate-900/90 hover:border-slate-600'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        {isArray && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setExpandedArrays((prev) => ({
                                ...prev,
                                [field.path]: !prev[field.path],
                              }));
                            }}
                            className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-50"
                          >
                            {isExpanded ? (
                              <ChevronDown className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5" />
                            )}
                          </button>
                        )}

                        <input
                          type="checkbox"
                          checked={field.included}
                          disabled={isLocked}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            onChange({
                              ...config,
                              targetFields: config.targetFields.map((f) =>
                                f.path === field.path ? { ...f, included: checked } : f
                              ),
                            });
                          }}
                          title="Include this field in output JSON payload"
                          className="h-3.5 w-3.5 rounded accent-violet-500"
                        />

                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-xs font-semibold text-slate-100">
                              {isArray ? `${field.path}[]` : field.path}
                            </span>
                            <span
                              className={`rounded px-1.5 py-0.2 font-mono text-[10px] ${
                                isArray
                                  ? 'bg-sky-500/20 text-sky-300'
                                  : 'bg-slate-800 text-slate-400'
                              }`}
                            >
                              {isArray
                                ? arrRule?.itemMode === 'primitive' || field.itemType === 'primitive'
                                  ? 'primitive[]'
                                  : 'object[]'
                                : field.type}
                            </span>
                            {field.required && (
                              <span className="rounded bg-rose-500/20 px-1.5 py-0.2 text-[10px] font-semibold text-rose-300">
                                REQ
                              </span>
                            )}
                            {field.isReadOnlyHint && (
                              <span className="rounded bg-amber-500/15 px-1.5 py-0.2 text-[10px] text-amber-300">
                                Read-only?
                              </span>
                            )}
                          </div>

                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                            {hasArrayJoin ? (
                              <>
                                <span className="inline-flex items-center gap-1 rounded bg-sky-500/15 px-1.5 py-0.2 text-[10px] font-medium text-sky-300">
                                  <Table2 className="h-2.5 w-2.5" />
                                  {childPortLabel} ({effectiveParentKey} = {effectiveChildKey})
                                </span>
                                <span className="rounded bg-slate-800 px-1.5 py-0.2 font-mono text-[10px] text-slate-300">
                                  empty → {arrRule!.emptyBehavior === 'omit' ? 'omit' : '[]'}
                                </span>
                                {(arrRule!.filters?.filter((fl) => fl.column.trim()).length ?? 0) > 0 && (
                                  <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-0.2 text-[10px] text-amber-300">
                                    <Filter className="h-2.5 w-2.5" />
                                    {arrRule!.filters.filter((fl) => fl.column.trim()).length}
                                  </span>
                                )}
                                {arrRule!.itemMode === 'primitive' && arrRule!.primitiveRule && (
                                  <span className="text-[10px] text-emerald-300">
                                    {describeMappingRule(arrRule!.primitiveRule).badge}
                                  </span>
                                )}
                              </>
                            ) : (
                              <>
                                <span
                                  className={`truncate text-[11px] ${
                                    scalarDesc.hasMapping
                                      ? 'font-medium text-emerald-300'
                                      : 'text-slate-500'
                                  }`}
                                >
                                  {scalarDesc.badge}
                                </span>
                                {(scalarRule?.transforms.lookupTable?.length ?? 0) > 0 && (
                                  <span className="rounded bg-sky-500/20 px-1.5 py-0.2 text-[10px] text-sky-300">
                                    Lookup({scalarRule!.transforms.lookupTable.length})
                                  </span>
                                )}
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        {hasArrayJoin && !isLocked && (
                          <button
                            type="button"
                            title="Disconnect child table join"
                            onClick={(e) => {
                              e.stopPropagation();
                              removeArrayRule(field.path);
                            }}
                            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-rose-400"
                          >
                            <Unlink className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {!hasArrayJoin && scalarDesc.hasMapping && !isLocked && (
                          <button
                            type="button"
                            title="Unlink mapping"
                            onClick={(e) => {
                              e.stopPropagation();
                              unlinkTarget(field.path);
                            }}
                            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-rose-400"
                          >
                            <Unlink className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {field.isCustom && !isLocked && (
                          <button
                            type="button"
                            title="Remove custom field"
                            onClick={(e) => {
                              e.stopPropagation();
                              onChange({
                                ...config,
                                targetFields: config.targetFields.filter(
                                  (f) => f.path !== field.path
                                ),
                                mappings: config.mappings.filter(
                                  (m) => m.targetPath !== field.path
                                ),
                                arrayMappings: arrayMappings.filter(
                                  (a) => a.targetPath !== field.path
                                ),
                              });
                            }}
                            className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Expanded Array Item Fields (object[]) */}
                    {isArray &&
                      isExpanded &&
                      (arrRule?.itemMode ?? field.itemType ?? 'object') !== 'primitive' && (
                        <div className="ml-6 space-y-1 border-l-2 border-sky-500/30 pl-3">
                          {itemFields.map((itemField) => {
                            const itemDropKey = `item::${field.path}::${itemField.path}`;
                            const isItemSelected =
                              selectedTarget?.kind === 'array_item' &&
                              selectedTarget.arrayPath === field.path &&
                              selectedTarget.itemPath === itemField.path;
                            const isItemDragOver = dragOverKey === itemDropKey;
                            const itemRule = arrRule?.itemMappings.find(
                              (m) => m.targetPath === itemField.path
                            );
                            const itemDesc = describeMappingRule(itemRule);

                            return (
                              <div
                                key={itemDropKey}
                                ref={(el) => {
                                  if (el) targetRefs.current.set(itemDropKey, el);
                                  else targetRefs.current.delete(itemDropKey);
                                }}
                                onDragOver={(e) => {
                                  if (isLocked) return;
                                  e.preventDefault();
                                  e.dataTransfer.dropEffect = 'link';
                                  if (dragOverKey !== itemDropKey) setDragOverKey(itemDropKey);
                                }}
                                onDragLeave={() => setDragOverKey(null)}
                                onDrop={(e) => {
                                  e.preventDefault();
                                  setDragOverKey(null);
                                  const src = parseDroppedSource(e);
                                  if (src) connectSourceToArrayItem(src, field.path, itemField.path);
                                }}
                                onClick={() => {
                                  if (armedSource && !isLocked) {
                                    connectSourceToArrayItem(armedSource, field.path, itemField.path);
                                  } else {
                                    setSelectedTarget({
                                      kind: 'array_item',
                                      arrayPath: field.path,
                                      itemPath: itemField.path,
                                    });
                                  }
                                }}
                                className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 transition ${
                                  !itemField.included
                                    ? 'border-slate-800/60 bg-slate-900/30 opacity-50'
                                    : isItemDragOver
                                      ? 'border-sky-400 bg-sky-500/20 ring-2 ring-sky-400/50'
                                      : isItemSelected
                                        ? 'border-indigo-400 bg-slate-900 ring-2 ring-indigo-500/40'
                                        : itemDesc.hasMapping
                                          ? 'border-sky-500/35 bg-slate-900/90 hover:border-sky-400'
                                          : 'border-slate-800 bg-slate-900/70 hover:border-slate-600'
                                }`}
                              >
                                <div className="flex min-w-0 items-center gap-2">
                                  <input
                                    type="checkbox"
                                    checked={itemField.included}
                                    disabled={isLocked}
                                    onClick={(e) => e.stopPropagation()}
                                    onChange={(e) => {
                                      const checked = e.target.checked;
                                      onChange({
                                        ...config,
                                        targetFields: config.targetFields.map((f) =>
                                          f.path === field.path
                                            ? {
                                                ...f,
                                                itemFields: (f.itemFields ?? []).map((it) =>
                                                  it.path === itemField.path
                                                    ? { ...it, included: checked }
                                                    : it
                                                ),
                                              }
                                            : f
                                        ),
                                      });
                                    }}
                                    className="h-3 w-3 rounded accent-sky-500"
                                  />
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-1.5">
                                      <span className="font-mono text-[11px] font-semibold text-slate-200">
                                        {field.path}[].{itemField.path}
                                      </span>
                                      <span className="rounded bg-slate-800 px-1 py-0.2 font-mono text-[9px] text-slate-400">
                                        {itemField.type}
                                      </span>
                                      {itemField.required && (
                                        <span className="rounded bg-rose-500/20 px-1 py-0.2 text-[9px] font-semibold text-rose-300">
                                          REQ
                                        </span>
                                      )}
                                    </div>
                                    <div
                                      className={`truncate text-[10px] ${
                                        itemDesc.hasMapping ? 'font-medium text-sky-300' : 'text-slate-500'
                                      }`}
                                    >
                                      {itemDesc.hasMapping && childPortLabel
                                        ? `← ${childPortLabel}.${itemRule?.sourceColumn || itemDesc.badge.replace(/^←\s*/, '')}`
                                        : itemDesc.badge}
                                    </div>
                                  </div>
                                </div>

                                <div className="flex shrink-0 items-center gap-1">
                                  {itemDesc.hasMapping && !isLocked && (
                                    <button
                                      type="button"
                                      title="Unlink item field"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        unlinkArrayItem(field.path, itemField.path);
                                      }}
                                      className="rounded p-0.5 text-slate-400 hover:text-rose-400"
                                    >
                                      <Unlink className="h-3 w-3" />
                                    </button>
                                  )}
                                  {!isLocked && (
                                    <button
                                      type="button"
                                      title="Remove item field"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onChange({
                                          ...config,
                                          targetFields: config.targetFields.map((f) =>
                                            f.path === field.path
                                              ? {
                                                  ...f,
                                                  itemFields: (f.itemFields ?? []).filter(
                                                    (it) => it.path !== itemField.path
                                                  ),
                                                }
                                              : f
                                          ),
                                          arrayMappings: arrayMappings.map((a) =>
                                            a.targetPath === field.path
                                              ? {
                                                  ...a,
                                                  itemMappings: a.itemMappings.filter(
                                                    (im) => im.targetPath !== itemField.path
                                                  ),
                                                }
                                              : a
                                          ),
                                        });
                                      }}
                                      className="rounded p-0.5 text-slate-500 hover:text-rose-400"
                                    >
                                      <Trash2 className="h-3 w-3" />
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })}

                          {/* Inline Add Item Field */}
                          {addingItemForArray === field.path ? (
                            <div className="flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-slate-900 p-1.5">
                              <input
                                autoFocus
                                value={newItemPath}
                                onChange={(e) => setNewItemPath(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') handleAddArrayItemField(field.path);
                                  else if (e.key === 'Escape') setAddingItemForArray(null);
                                }}
                                placeholder="e.g. email or contact.phone"
                                className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-0.5 font-mono text-[11px] text-slate-50 outline-none"
                              />
                              <select
                                value={newItemType}
                                onChange={(e) => setNewItemType(e.target.value as TargetFieldType)}
                                className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-[11px] text-slate-200"
                              >
                                <option value="string">string</option>
                                <option value="number">number</option>
                                <option value="boolean">boolean</option>
                                <option value="object">object</option>
                              </select>
                              <button
                                type="button"
                                onClick={() => handleAddArrayItemField(field.path)}
                                className="rounded bg-sky-600 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-sky-500"
                              >
                                Add
                              </button>
                              <button
                                type="button"
                                onClick={() => setAddingItemForArray(null)}
                                className="rounded p-0.5 text-slate-400 hover:text-slate-50"
                              >
                                <X className="h-3 w-3" />
                              </button>
                            </div>
                          ) : (
                            !isLocked && (
                              <button
                                type="button"
                                onClick={() => {
                                  setAddingItemForArray(field.path);
                                  setNewItemPath('');
                                  setNewItemType('string');
                                }}
                                className="inline-flex items-center gap-1 rounded-md border border-dashed border-sky-500/35 px-2 py-1 text-[10px] font-medium text-sky-300 hover:border-sky-400 hover:bg-sky-500/10"
                              >
                                <Plus className="h-3 w-3" /> Add Item Field to {field.path}[]
                              </button>
                            )
                          )}
                        </div>
                      )}
                  </div>
                );
              })
            )}
          </div>
          </div>
        </div>

        {/* Step 3: Bottom Split — Field / Array Join Configurator + Reference ID Live Preview & Diagnostics */}
        <div className="grid h-72 shrink-0 grid-cols-12 border-t border-slate-800 bg-slate-900">
          {/* Bottom-Left: Rule or Array Join Configurator */}
          <div className="col-span-7 overflow-y-auto border-r border-slate-800 p-4">
            {selectedTarget?.kind === 'array_item' && selectedArrayForItem && selectedItemField ? (
              (() => {
                const arrRule = arrayMappingByTarget.get(selectedArrayForItem.path);
                const childPortId = arrRule?.childPortId ?? '';
                const childTable = childPortId ? normalizedTables[childPortId] : undefined;
                const childCols = childTable?.columns ?? [];
                const itemRule =
                  arrRule?.itemMappings.find((m) => m.targetPath === selectedItemField.path) ??
                  makeEmptyRule(
                    selectedItemField.path,
                    defaultCastForFieldType(selectedItemField.type)
                  );

                return (
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedTarget({ kind: 'field', path: selectedArrayForItem.path })
                          }
                          className="rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-sky-300 hover:bg-sky-500/25"
                        >
                          {selectedArrayForItem.path}[]
                        </button>
                        <span className="text-slate-500">→</span>
                        <span className="font-mono text-xs font-bold text-slate-50">
                          {selectedItemField.path}
                        </span>
                        <label className="ml-2 inline-flex items-center gap-1.5 text-xs text-slate-300">
                          <input
                            type="checkbox"
                            checked={selectedItemField.required}
                            disabled={isLocked}
                            onChange={(e) =>
                              onChange({
                                ...config,
                                targetFields: config.targetFields.map((f) =>
                                  f.path === selectedArrayForItem.path
                                    ? {
                                        ...f,
                                        itemFields: (f.itemFields ?? []).map((it) =>
                                          it.path === selectedItemField.path
                                            ? { ...it, required: e.target.checked }
                                            : it
                                        ),
                                      }
                                    : f
                                ),
                              })
                            }
                            className="accent-rose-500"
                          />
                          Required
                        </label>
                      </div>
                      <span className="text-[11px] text-slate-400">
                        Child table:{' '}
                        <strong className="text-sky-300">
                          {childTable?.label || '(not bound yet — click array header to choose)'}
                        </strong>
                      </span>
                    </div>

                    {!childPortId && (
                      <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
                        ยังไม่ได้ผูกตารางลูกให้ <span className="font-mono">{selectedArrayForItem.path}[]</span> — ลากคอลัมน์จากตารางลูกมาวาง หรือคลิก{' '}
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedTarget({ kind: 'field', path: selectedArrayForItem.path })
                          }
                          className="underline"
                        >
                          ตั้งค่าการเชื่อมตารางลูก
                        </button>
                      </div>
                    )}

                    <RuleEditorForm
                      rule={itemRule}
                      columns={childCols}
                      isLocked={isLocked}
                      onUpdate={(updater) =>
                        updateArrayItemRule(
                          selectedArrayForItem.path,
                          selectedItemField.path,
                          updater
                        )
                      }
                    />
                  </div>
                );
              })()
            ) : selectedField && selectedField.type === 'array' ? (
              (() => {
                const arrRule = arrayMappingByTarget.get(selectedField.path);
                const isChildJoinMode = Boolean(arrRule);
                const childPortId = arrRule?.childPortId ?? '';
                const childTable = childPortId ? normalizedTables[childPortId] : undefined;
                const childCols = childTable?.columns ?? [];
                const scalarRule =
                  mappingByTarget.get(selectedField.path) ??
                  makeEmptyRule(selectedField.path, 'array');

                return (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Layers className="h-4 w-4 text-sky-400" />
                        <span className="font-mono text-xs font-bold text-slate-50">
                          {selectedField.path}[]
                        </span>
                        <label className="ml-1 inline-flex items-center gap-1 text-xs text-slate-300">
                          <input
                            type="checkbox"
                            checked={selectedField.required}
                            disabled={isLocked}
                            onChange={(e) =>
                              onChange({
                                ...config,
                                targetFields: config.targetFields.map((f) =>
                                  f.path === selectedField.path
                                    ? { ...f, required: e.target.checked }
                                    : f
                                ),
                              })
                            }
                            className="accent-rose-500"
                          />
                          Required
                        </label>
                      </div>

                      <div className="flex rounded-lg border border-slate-700 bg-slate-950 p-0.5 text-[11px]">
                        <button
                          type="button"
                          disabled={isLocked}
                          onClick={() => {
                            if (!arrRule) {
                              const defaultChild =
                                orderedPortList.find((p) => p.port.id !== primaryPortId)?.port.id ??
                                orderedPortList[0]?.port.id ??
                                '';
                              upsertArrayRule(selectedField.path, (r) => ({
                                ...r,
                                childPortId: defaultChild,
                              }));
                            }
                          }}
                          className={`rounded-md px-2.5 py-0.5 transition ${
                            isChildJoinMode
                              ? 'bg-sky-600 font-semibold text-white'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          Child Table Join (Multi-CSV)
                        </button>
                        <button
                          type="button"
                          disabled={isLocked}
                          onClick={() => removeArrayRule(selectedField.path)}
                          className={`rounded-md px-2.5 py-0.5 transition ${
                            !isChildJoinMode
                              ? 'bg-violet-600 font-semibold text-white'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          Single Column / JSON Array
                        </button>
                      </div>
                    </div>

                    {isChildJoinMode && arrRule ? (
                      <div className="space-y-2.5">
                        <div className="grid grid-cols-3 gap-2">
                          <div>
                            <label className="mb-1 block text-[11px] text-slate-400">
                              Child Table Port (ใช้ซ้ำคนละฟิลด์ได้)
                            </label>
                            <select
                              value={arrRule.childPortId}
                              disabled={isLocked}
                              onChange={(e) => {
                                const nextChildPortId = e.target.value;
                                const nextChildCols =
                                  normalizedTables[nextChildPortId]?.columns ?? [];
                                const autoChildKey =
                                  !arrRule.childKeyColumn &&
                                  config.primaryKeyColumn &&
                                  nextChildCols.includes(config.primaryKeyColumn)
                                    ? config.primaryKeyColumn
                                    : arrRule.childKeyColumn;
                                upsertArrayRule(selectedField.path, (r) => ({
                                  ...r,
                                  childPortId: nextChildPortId,
                                  childKeyColumn: autoChildKey,
                                }));
                              }}
                              className="w-full rounded-lg border border-sky-500/40 bg-slate-950 px-2.5 py-1.5 text-xs text-sky-200"
                            >
                              <option value="">-- Select Child Table --</option>
                              {orderedPortList.map(({ port, table }) => (
                                <option key={port.id} value={port.id}>
                                  {port.label || port.id} ({table.rows.length} rows)
                                </option>
                              ))}
                            </select>
                          </div>

                          <div>
                            <label className="mb-1 block text-[11px] text-slate-400">
                              Primary Key Column
                            </label>
                            <select
                              value={arrRule.parentKeyColumn}
                              disabled={isLocked}
                              onChange={(e) =>
                                upsertArrayRule(selectedField.path, (r) => ({
                                  ...r,
                                  parentKeyColumn: e.target.value,
                                }))
                              }
                              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
                            >
                              <option value="">
                                {config.primaryKeyColumn
                                  ? `(Inherit: ${config.primaryKeyColumn})`
                                  : '-- Select Primary Key --'}
                              </option>
                              {primaryTable.columns.map((col) => (
                                <option key={col} value={col}>
                                  {col}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div>
                            <label className="mb-1 block text-[11px] text-slate-400">
                              Child Join Key Column
                            </label>
                            {childCols.length > 0 ? (
                              <select
                                value={arrRule.childKeyColumn}
                                disabled={isLocked}
                                onChange={(e) =>
                                  upsertArrayRule(selectedField.path, (r) => ({
                                    ...r,
                                    childKeyColumn: e.target.value,
                                  }))
                                }
                                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
                              >
                                <option value="">-- Select Child Key --</option>
                                {childCols.map((col) => (
                                  <option key={col} value={col}>
                                    {col}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <input
                                value={arrRule.childKeyColumn}
                                disabled={isLocked}
                                onChange={(e) =>
                                  upsertArrayRule(selectedField.path, (r) => ({
                                    ...r,
                                    childKeyColumn: e.target.value,
                                  }))
                                }
                                placeholder="e.g. Reference ID"
                                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
                              />
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-1.5 text-xs">
                          <div className="flex items-center gap-1.5">
                            <span className="text-slate-400">Item Type:</span>
                            <select
                              value={arrRule.itemMode}
                              disabled={isLocked}
                              onChange={(e) => {
                                const nextMode = e.target.value as 'object' | 'primitive';
                                upsertArrayRule(selectedField.path, (r) => ({
                                  ...r,
                                  itemMode: nextMode,
                                  primitiveRule:
                                    nextMode === 'primitive'
                                      ? (r.primitiveRule ?? makeEmptyRule(selectedField.path))
                                      : r.primitiveRule,
                                }));
                              }}
                              className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-xs text-slate-200"
                            >
                              <option value="object">Array of Objects (object[])</option>
                              <option value="primitive">Array of Primitives (string[] / number[])</option>
                            </select>
                          </div>

                          <div className="flex items-center gap-1.5">
                            <span className="text-slate-400">When no child matches:</span>
                            <select
                              value={arrRule.emptyBehavior}
                              disabled={isLocked}
                              onChange={(e) =>
                                upsertArrayRule(selectedField.path, (r) => ({
                                  ...r,
                                  emptyBehavior: e.target.value as ArrayEmptyBehavior,
                                }))
                              }
                              className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-xs text-slate-200"
                            >
                              <option value="empty_array">[] (Empty array — default)</option>
                              <option value="omit">Omit field from JSON</option>
                            </select>
                          </div>

                          {arrRule.itemMode === 'object' &&
                            (selectedField.itemFields?.length ?? 0) > 0 &&
                            childCols.length > 0 && (
                              <button
                                type="button"
                                disabled={isLocked}
                                onClick={() =>
                                  upsertArrayRule(selectedField.path, (r) => ({
                                    ...r,
                                    itemMappings: autoMatchArrayItemColumns(
                                      childCols,
                                      selectedField.itemFields ?? [],
                                      r.itemMappings
                                    ),
                                  }))
                                }
                                className="ml-auto inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/25"
                              >
                                <Sparkles className="h-3 w-3" /> Auto-Match Item Fields
                              </button>
                            )}
                        </div>

                        {/* Primitive item mapping rule */}
                        {arrRule.itemMode === 'primitive' && (
                          <div className="rounded-lg border border-sky-500/30 bg-slate-950/60 p-2.5">
                            <div className="mb-1.5 text-[11px] font-semibold text-sky-300">
                              Primitive Item Value (from {childTable?.label || 'Child Table'})
                            </div>
                            <RuleEditorForm
                              rule={arrRule.primitiveRule ?? makeEmptyRule(selectedField.path)}
                              columns={childCols}
                              isLocked={isLocked}
                              onUpdate={(updater) =>
                                upsertArrayRule(selectedField.path, (r) => ({
                                  ...r,
                                  primitiveRule: updater(
                                    r.primitiveRule ?? makeEmptyRule(selectedField.path)
                                  ),
                                }))
                              }
                            />
                          </div>
                        )}

                        {/* Optional Child Row Filters */}
                        <div>
                          <div className="mb-1 flex items-center justify-between">
                            <span className="text-[11px] font-semibold text-slate-300">
                              Optional Child Row Filter (ใช้กรองเมื่อใช้ไฟล์ลูกเดียวกันในคนละฟิลด์ เช่น role = CC)
                            </span>
                            <button
                              type="button"
                              disabled={isLocked}
                              onClick={() =>
                                upsertArrayRule(selectedField.path, (r) => ({
                                  ...r,
                                  filters: [
                                    ...(r.filters ?? []),
                                    { column: childCols[0] ?? '', operator: 'eq', value: '' },
                                  ],
                                }))
                              }
                              className="inline-flex items-center gap-1 text-[11px] text-amber-300 hover:text-amber-200"
                            >
                              <Plus className="h-3 w-3" /> Add Filter
                            </button>
                          </div>
                          {(arrRule.filters ?? []).length > 0 && (
                            <div className="space-y-1">
                              {arrRule.filters.map((flt: ArrayChildFilter, fIdx: number) => (
                                <div key={fIdx} className="flex items-center gap-1.5">
                                  {childCols.length > 0 ? (
                                    <select
                                      value={flt.column}
                                      disabled={isLocked}
                                      onChange={(e) =>
                                        upsertArrayRule(selectedField.path, (r) => ({
                                          ...r,
                                          filters: r.filters.map((it, i) =>
                                            i === fIdx ? { ...it, column: e.target.value } : it
                                          ),
                                        }))
                                      }
                                      className="w-36 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
                                    >
                                      <option value="">-- Column --</option>
                                      {childCols.map((c) => (
                                        <option key={c} value={c}>
                                          {c}
                                        </option>
                                      ))}
                                    </select>
                                  ) : (
                                    <input
                                      value={flt.column}
                                      disabled={isLocked}
                                      onChange={(e) =>
                                        upsertArrayRule(selectedField.path, (r) => ({
                                          ...r,
                                          filters: r.filters.map((it, i) =>
                                            i === fIdx ? { ...it, column: e.target.value } : it
                                          ),
                                        }))
                                      }
                                      placeholder="Column"
                                      className="w-36 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
                                    />
                                  )}
                                  <select
                                    value={flt.operator}
                                    disabled={isLocked}
                                    onChange={(e) =>
                                      upsertArrayRule(selectedField.path, (r) => ({
                                        ...r,
                                        filters: r.filters.map((it, i) =>
                                          i === fIdx
                                            ? {
                                                ...it,
                                                operator: e.target.value as ArrayChildFilterOperator,
                                              }
                                            : it
                                        ),
                                      }))
                                    }
                                    className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200"
                                  >
                                    <option value="eq">=</option>
                                    <option value="neq">!=</option>
                                    <option value="contains">contains</option>
                                    <option value="not_contains">not contains</option>
                                    <option value="is_empty">is empty</option>
                                    <option value="is_not_empty">is not empty</option>
                                  </select>
                                  {flt.operator !== 'is_empty' && flt.operator !== 'is_not_empty' && (
                                    <input
                                      value={flt.value}
                                      disabled={isLocked}
                                      onChange={(e) =>
                                        upsertArrayRule(selectedField.path, (r) => ({
                                          ...r,
                                          filters: r.filters.map((it, i) =>
                                            i === fIdx ? { ...it, value: e.target.value } : it
                                          ),
                                        }))
                                      }
                                      placeholder="Value..."
                                      className="flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
                                    />
                                  )}
                                  <button
                                    type="button"
                                    disabled={isLocked}
                                    onClick={() =>
                                      upsertArrayRule(selectedField.path, (r) => ({
                                        ...r,
                                        filters: r.filters.filter((_, i) => i !== fIdx),
                                      }))
                                    }
                                    className="rounded p-1 text-slate-500 hover:text-rose-400"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    ) : (
                      <RuleEditorForm
                        rule={scalarRule}
                        columns={primaryTable.columns}
                        isLocked={isLocked}
                        onUpdate={(updater) => updateScalarRule(selectedField.path, updater)}
                      />
                    )}
                  </div>
                );
              })()
            ) : selectedField ? (
              (() => {
                const scalarRule =
                  mappingByTarget.get(selectedField.path) ??
                  makeEmptyRule(
                    selectedField.path,
                    defaultCastForFieldType(selectedField.type)
                  );
                return (
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Link2 className="h-4 w-4 text-violet-400" />
                        <span className="font-mono text-xs font-bold text-slate-50">
                          {selectedField.path}
                        </span>
                        <label className="ml-2 inline-flex items-center gap-1.5 text-xs text-slate-300">
                          <input
                            type="checkbox"
                            checked={selectedField.required}
                            disabled={isLocked}
                            onChange={(e) =>
                              onChange({
                                ...config,
                                targetFields: config.targetFields.map((f) =>
                                  f.path === selectedField.path
                                    ? { ...f, required: e.target.checked }
                                    : f
                                ),
                              })
                            }
                            className="accent-rose-500"
                          />
                          Required
                        </label>
                      </div>
                      <span className="text-[11px] text-slate-400">
                        Primary table: <strong className="text-emerald-300">{primaryTable.label}</strong>
                      </span>
                    </div>

                    <RuleEditorForm
                      rule={scalarRule}
                      columns={primaryTable.columns}
                      isLocked={isLocked}
                      onUpdate={(updater) => updateScalarRule(selectedField.path, updater)}
                    />
                  </div>
                );
              })()
            ) : (
              <div className="flex h-full items-center justify-center text-xs text-slate-500">
                คลิกเลือก Target Field หรือ Array Field ด้านบนเพื่อตั้งค่าการแมป, คู่คอลัมน์เชื่อมตารางลูก หรือ Transform
              </div>
            )}
          </div>

          {/* Bottom-Right: Live Preview by Reference ID & Diagnostics (ZERO HTTP calls) */}
          <div className="col-span-5 flex flex-col overflow-hidden bg-slate-950 p-3">
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5">
                <Download className="h-3.5 w-3.5 text-emerald-400" />
                <span className="text-xs font-semibold text-slate-200">
                  Live Preview (No API Calls)
                </span>
                <span className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.2 font-mono text-[10px] font-bold text-emerald-300">
                  {diag.payloadCount.toLocaleString()} payload{diag.payloadCount === 1 ? '' : 's'}
                </span>
                {dryRunPending && (
                  <span className="text-[10px] text-amber-300">กำลังอัปเดต preview…</span>
                )}
              </div>

              <div className="flex items-center gap-1 text-[11px] text-slate-400">
                <button
                  type="button"
                  disabled={clampedRowIdx <= 0}
                  onClick={() => setPreviewRowIdx((i) => Math.max(0, i - 1))}
                  className="rounded border border-slate-700 px-1.5 py-0.5 hover:bg-slate-800 disabled:opacity-40"
                >
                  Prev
                </button>
                <span className="font-mono text-[10px]">
                  {multiDryRun.results.length > 0 ? clampedRowIdx + 1 : 0}/{multiDryRun.results.length}
                </span>
                <button
                  type="button"
                  disabled={clampedRowIdx >= multiDryRun.results.length - 1}
                  onClick={() =>
                    setPreviewRowIdx((i) => Math.min(multiDryRun.results.length - 1, i + 1))
                  }
                  className="rounded border border-slate-700 px-1.5 py-0.5 hover:bg-slate-800 disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>

            {/* Diagnostics Pills */}
            {isMultiTableUi && (
              <div className="mb-1.5 flex flex-wrap items-center gap-1.5 text-[10px]">
                {totalKeyErrors > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowDiagPanel((v) => (v === 'keys' ? 'none' : 'keys'))}
                    className="inline-flex items-center gap-1 rounded-md border border-rose-500/50 bg-rose-500/15 px-2 py-0.5 font-semibold text-rose-300 hover:bg-rose-500/25"
                  >
                    <AlertTriangle className="h-3 w-3" />
                    Key Errors: {totalKeyErrors} (empty:{diag.emptyPrimaryKeys.length}, dup:
                    {diag.duplicatePrimaryKeys.length})
                  </button>
                )}
                {diag.orphanChildRows.length > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      setShowDiagPanel((v) => (v === 'orphans' ? 'none' : 'orphans'))
                    }
                    className="inline-flex items-center gap-1 rounded-md border border-amber-500/50 bg-amber-500/15 px-2 py-0.5 font-semibold text-amber-300 hover:bg-amber-500/25"
                  >
                    <AlertTriangle className="h-3 w-3" />
                    Orphan Child Rows: {diag.orphanChildRows.length}
                  </button>
                )}
                {diag.parentsWithoutChildren.length > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      setShowDiagPanel((v) =>
                        v === 'empty_children' ? 'none' : 'empty_children'
                      )
                    }
                    className="inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/10 px-2 py-0.5 font-medium text-sky-300 hover:bg-sky-500/20"
                  >
                    No-Child Parents: {diag.parentsWithoutChildren.length}
                  </button>
                )}
                {totalKeyErrors === 0 && diag.orphanChildRows.length === 0 && diag.primaryKeyColumn && (
                  <span className="rounded-md border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 text-emerald-300">
                    ✓ All keys clean
                  </span>
                )}
              </div>
            )}

            {/* Diagnostics Detail Panel (expandable on click) */}
            {showDiagPanel !== 'none' && (
              <div className="mb-1.5 max-h-24 space-y-1 overflow-y-auto rounded-lg border border-slate-700 bg-slate-900 p-2 text-[10px]">
                <div className="flex items-center justify-between font-bold text-slate-300">
                  <span>
                    {showDiagPanel === 'keys'
                      ? 'Primary Key Errors (will fail execution)'
                      : showDiagPanel === 'orphans'
                        ? 'Orphan Child Rows (no matching primary key)'
                        : 'Parents Without Matching Child Rows'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowDiagPanel('none')}
                    className="text-slate-400 hover:text-slate-50"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>

                {showDiagPanel === 'keys' && (
                  <>
                    {diag.emptyPrimaryKeys.slice(0, 30).map((k, i) => (
                      <div key={`ek_${i}`} className="font-mono text-rose-300">
                        • Row {k.rowIndex + 1}: Empty primary key
                      </div>
                    ))}
                    {diag.duplicatePrimaryKeys.slice(0, 30).map((k, i) => (
                      <div key={`dk_${i}`} className="font-mono text-rose-300">
                        • Row {k.rowIndex + 1}: Duplicate key "{k.key}" (first at Row{' '}
                        {(k.firstSeenRowIndex ?? 0) + 1})
                      </div>
                    ))}
                  </>
                )}

                {showDiagPanel === 'orphans' &&
                  diag.orphanChildRows.slice(0, 30).map((o, i) => (
                    <div key={`or_${i}`} className="font-mono text-amber-300">
                      • {o.childPortLabel}[row {o.rowIndex + 1}] → {o.targetPath}[]:{' '}
                      {o.reason === 'empty_child_key'
                        ? '(empty join key)'
                        : `key "${o.key}" not found in primary table`}
                    </div>
                  ))}

                {showDiagPanel === 'empty_children' &&
                  diag.parentsWithoutChildren.slice(0, 30).map((p, i) => (
                    <div key={`ec_${i}`} className="font-mono text-sky-300">
                      • Row {p.rowIndex + 1} ({p.key || 'no key'}) → {p.targetPath}[] ={' '}
                      {p.behavior === 'omit' ? 'omitted' : '[]'}
                    </div>
                  ))}
              </div>
            )}

            {/* Reference ID Picker */}
            {multiDryRun.results.length > 0 && (
              <div className="mb-1.5 flex items-center gap-1.5">
                {multiDryRun.results.length > 5 && (
                  <div className="flex w-28 items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-1.5 py-1">
                    <Search className="h-3 w-3 shrink-0 text-slate-500" />
                    <input
                      value={refSearch}
                      onChange={(e) => setRefSearch(e.target.value)}
                      placeholder="Filter ID..."
                      className="min-w-0 flex-1 bg-transparent text-[10px] text-slate-200 outline-none"
                    />
                  </div>
                )}
                <select
                  value={clampedRowIdx}
                  onChange={(e) => setPreviewRowIdx(Number(e.target.value))}
                  className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[11px] text-slate-100 outline-none focus:border-indigo-500"
                >
                  {(() => {
                    const shown = filteredPreviewEntries.slice(0, PREVIEW_OPTION_RENDER_CAP);
                    // Always keep the currently selected row as an option so the <select> stays in sync.
                    if (
                      !shown.some((e) => e.idx === clampedRowIdx) &&
                      multiDryRun.results[clampedRowIdx]
                    ) {
                      shown.unshift({ res: multiDryRun.results[clampedRowIdx], idx: clampedRowIdx });
                    }
                    return shown;
                  })().map(({ res, idx }) => {
                    const keyLabel = res.primaryKey
                      ? res.primaryKey
                      : `Row ${idx + 1}`;
                    const countBits = Object.entries(res.arrayCounts)
                      .map(([k, v]) => `${k}:${v}`)
                      .join(', ');
                    return (
                      <option key={idx} value={idx}>
                        {keyLabel}
                        {countBits ? ` (${countBits})` : ''}
                        {res.validationErrors.length > 0 ? ' ⚠' : ''}
                      </option>
                    );
                  })}
                  {filteredPreviewEntries.length > PREVIEW_OPTION_RENDER_CAP && (
                    <option disabled value={-1}>
                      … อีก {(filteredPreviewEntries.length - PREVIEW_OPTION_RENDER_CAP).toLocaleString()} แถว — ใช้ช่อง Filter ID หรือ Prev/Next
                    </option>
                  )}
                </select>
              </div>
            )}

            {currentPreview && currentPreview.validationErrors.length > 0 && (
              <div className="mb-1.5 flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[10px] text-amber-300">
                <AlertTriangle className="h-3 w-3 shrink-0" />
                <span className="truncate">{currentPreview.validationErrors[0]}</span>
              </div>
            )}

            <pre className="min-h-0 flex-1 overflow-auto rounded-xl border border-slate-800 bg-slate-900/90 p-2.5 font-mono text-[11px] leading-relaxed text-emerald-300">
              {buildJsonDisplayPreview(currentPreview?.payload ?? {}, JSON_DEBUG_PREVIEW_OPTIONS).text}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
}
