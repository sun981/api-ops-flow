import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  BookmarkPlus,
  Check,
  Download,
  Eye,
  EyeOff,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import {
  applyFieldMappings,
  autoMatchColumns,
  extractFieldsFromSample,
  type Connection,
  type EnvType,
  type FieldMapperConfig,
  type FieldMappingRule,
  type MappingPreset,
  type TargetField,
  type TargetFieldType,
} from '@api-ops/shared';
import { api } from '../api/client';

interface FieldMapperModalProps {
  open: boolean;
  onClose: () => void;
  config: FieldMapperConfig;
  onChange: (next: FieldMapperConfig) => void;
  sourceColumns: string[];
  sourceRows: Record<string, unknown>[];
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

export function FieldMapperModal({
  open,
  onClose,
  config,
  onChange,
  sourceColumns,
  sourceRows,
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
  const [selectedTargetPath, setSelectedTargetPath] = useState<string | null>(
    config.targetFields.find((f) => f.included)?.path ?? config.targetFields[0]?.path ?? null
  );
  const [armedSourceCol, setArmedSourceCol] = useState<string | null>(null);
  const [dragOverTarget, setDragOverTarget] = useState<string | null>(null);
  const [previewRowIdx, setPreviewRowIdx] = useState(0);

  // Add custom field state
  const [addingCustom, setAddingCustom] = useState(false);
  const [customPath, setCustomPath] = useState('');
  const [customType, setCustomType] = useState<TargetFieldType>('string');

  // Save preset state
  const [savingPreset, setSavingPreset] = useState(false);
  const [presetName, setPresetName] = useState('');

  // SVG lines measurement
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const sourceRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const targetRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const [lines, setLines] = useState<LineCoord[]>([]);

  const visibleTargets = useMemo(
    () => (showExcluded ? config.targetFields : config.targetFields.filter((f) => f.included)),
    [config.targetFields, showExcluded]
  );

  const mappingByTarget = useMemo(
    () => new Map(config.mappings.map((m) => [m.targetPath, m])),
    [config.mappings]
  );

  const selectedField = useMemo(
    () => config.targetFields.find((f) => f.path === selectedTargetPath) ?? null,
    [config.targetFields, selectedTargetPath]
  );

  const selectedRule: FieldMappingRule | null = useMemo(() => {
    if (!selectedTargetPath) return null;
    return (
      mappingByTarget.get(selectedTargetPath) ?? {
        targetPath: selectedTargetPath,
        sourceMode: 'column',
        concatColumns: [],
        concatSeparator: ' ',
        splitDelimiter: ' ',
        splitIndex: 0,
        transforms: { trim: true, caseMode: 'none', castType: 'none', lookupTable: [] },
      }
    );
  }, [mappingByTarget, selectedTargetPath]);

  const dryRun = useMemo(() => {
    const sampleRows = sourceRows.length > 0 ? sourceRows : [{}];
    return applyFieldMappings(sampleRows, config);
  }, [sourceRows, config]);

  const computeLines = useCallback(() => {
    const container = canvasRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const nextLines: LineCoord[] = [];

    for (const rule of config.mappings) {
      const targetField = config.targetFields.find((f) => f.path === rule.targetPath);
      if (!targetField || !targetField.included) continue;
      const targetEl = targetRefs.current.get(rule.targetPath);
      if (!targetEl) continue;
      const tRect = targetEl.getBoundingClientRect();
      const x2 = tRect.left - rect.left;
      const y2 = tRect.top - rect.top + tRect.height / 2;

      const cols: string[] = [];
      let color = '#34d399';
      if (rule.sourceMode === 'column' && rule.sourceColumn) {
        cols.push(rule.sourceColumn);
        color = '#34d399';
      } else if (rule.sourceMode === 'split' && rule.splitColumn) {
        cols.push(rule.splitColumn);
        color = '#a78bfa';
      } else if (rule.sourceMode === 'concat') {
        cols.push(...(rule.concatColumns ?? []));
        color = '#38bdf8';
      }

      for (const col of cols) {
        const srcEl = sourceRefs.current.get(col);
        if (!srcEl) continue;
        const sRect = srcEl.getBoundingClientRect();
        const x1 = sRect.right - rect.left;
        const y1 = sRect.top - rect.top + sRect.height / 2;
        nextLines.push({
          id: `${col}->${rule.targetPath}`,
          x1,
          y1,
          x2,
          y2,
          color,
          selected: rule.targetPath === selectedTargetPath,
        });
      }
    }
    setLines(nextLines);
  }, [config.mappings, config.targetFields, selectedTargetPath]);

  useLayoutEffect(() => {
    if (!open) return;
    computeLines();
    const timer = setTimeout(computeLines, 60);
    return () => clearTimeout(timer);
  }, [open, computeLines, showExcluded, sourceColumns.length, config.targetFields.length]);

  useEffect(() => {
    if (!open) return;
    const onResize = () => computeLines();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [open, computeLines]);

  if (!open) return null;

  const updateRule = (targetPath: string, updater: (prev: FieldMappingRule) => FieldMappingRule) => {
    if (isLocked) return;
    const existing = mappingByTarget.get(targetPath) ?? {
      targetPath,
      sourceMode: 'column' as const,
      concatColumns: [],
      concatSeparator: ' ',
      splitDelimiter: ' ',
      splitIndex: 0,
      transforms: { trim: true, caseMode: 'none' as const, castType: 'none' as const, lookupTable: [] },
    };
    const nextRule = updater(existing);
    const others = config.mappings.filter((m) => m.targetPath !== targetPath);
    onChange({ ...config, mappings: [...others, nextRule] });
  };

  const connectColumnToTarget = (col: string, targetPath: string) => {
    if (isLocked) return;
    // Automatically include target field if excluded
    const updatedFields = config.targetFields.map((f) =>
      f.path === targetPath ? { ...f, included: true } : f
    );
    const existing = mappingByTarget.get(targetPath);
    const field = updatedFields.find((f) => f.path === targetPath);
    const defaultCast =
      field?.type === 'number'
        ? 'number'
        : field?.type === 'boolean'
          ? 'boolean'
          : field?.type === 'array'
            ? 'array'
            : 'none';

    const nextRule: FieldMappingRule = existing
      ? { ...existing, sourceMode: 'column', sourceColumn: col }
      : {
          targetPath,
          sourceMode: 'column',
          sourceColumn: col,
          concatColumns: [],
          concatSeparator: ' ',
          splitDelimiter: ' ',
          splitIndex: 0,
          transforms: { trim: true, caseMode: 'none', castType: defaultCast, lookupTable: [] },
        };

    const others = config.mappings.filter((m) => m.targetPath !== targetPath);
    onChange({
      ...config,
      targetFields: updatedFields,
      mappings: [...others, nextRule],
    });
    setSelectedTargetPath(targetPath);
    setArmedSourceCol(null);
  };

  const unlinkTarget = (targetPath: string) => {
    if (isLocked) return;
    onChange({
      ...config,
      mappings: config.mappings.filter((m) => m.targetPath !== targetPath),
    });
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

      const existingByPath = new Map(config.targetFields.map((f) => [f.path, f]));
      const preservedFetched = res.targetFields.map((rf) => {
        const prev = existingByPath.get(rf.path);
        return prev ? { ...rf, required: prev.required, included: prev.included } : rf;
      });
      const customFields = config.targetFields.filter((f) => f.isCustom);
      const mergedFields: TargetField[] = [
        ...preservedFetched,
        ...customFields.filter((cf) => !preservedFetched.some((rf) => rf.path === cf.path)),
      ];

      const autoMappings =
        config.mappings.length === 0 && sourceColumns.length > 0
          ? autoMatchColumns(sourceColumns, mergedFields, [])
          : config.mappings;

      onChange({
        ...config,
        schemaSource: {
          ...config.schemaSource,
          dataPath: res.dataPath,
          candidatePaths: res.candidatePaths,
          lastFetchedAt: res.fetchedAt,
          sampleResponse: res.sampleResponse,
        },
        targetFields: mergedFields,
        mappings: autoMappings,
      });
      setFetchMeta(`HTTP ${res.httpStatus} · ${res.durationMs}ms · Discovered ${res.targetFields.length} fields`);
      if (!selectedTargetPath && mergedFields.length > 0) {
        setSelectedTargetPath(mergedFields.find((f) => f.included)?.path ?? mergedFields[0].path);
      }
    } catch (err) {
      setFetchError(err instanceof Error ? err.message : String(err));
    } finally {
      setFetching(false);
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
    const matched = autoMatchColumns(sourceColumns, config.targetFields, config.mappings);
    onChange({ ...config, mappings: matched });
  };

  const handleAddCustomField = () => {
    const trimmed = customPath.trim();
    if (!trimmed) return;
    if (config.targetFields.some((f) => f.path === trimmed)) {
      setSelectedTargetPath(trimmed);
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
    };
    onChange({ ...config, targetFields: [...config.targetFields, newField] });
    setSelectedTargetPath(trimmed);
    setAddingCustom(false);
    setCustomPath('');
  };

  const handleSavePreset = async () => {
    if (!presetName.trim()) return;
    await api.savePreset({
      name: presetName.trim(),
      targetFields: config.targetFields,
      mappings: config.mappings,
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
      presetId: preset.id,
    });
  };

  const clampedRowIdx = Math.min(previewRowIdx, Math.max(0, dryRun.results.length - 1));
  const currentPreview = dryRun.results[clampedRowIdx];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 p-4 backdrop-blur-sm">
      <div className="flex h-[92vh] w-[96vw] max-w-[1520px] flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950/80 px-5 py-3">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-violet-500/40 bg-violet-500/15 text-violet-300">
              <ArrowRightLeft className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-white">
                Visual Field Mapper & GET Schema Discovery
              </h2>
              <p className="text-xs text-slate-400">
                1) Fetch & Pin Schema จาก GET → 2) ลากคอลัมน์ Excel ไปวางบน API Field → 3) ตั้งค่า Transform & ดู Preview JSON
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* Load Preset */}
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
                  className="w-40 rounded-lg border border-violet-500/50 bg-slate-950 px-2 py-1 text-xs text-slate-100 outline-none"
                  autoFocus
                />
                <button
                  type="button"
                  onClick={handleSavePreset}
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

        {/* Step 1: GET Schema Discovery Bar */}
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 bg-slate-900/90 px-5 py-2.5">
          <span className="rounded bg-emerald-500/15 px-2 py-1 font-mono text-[11px] font-bold text-emerald-300">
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
            className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200 outline-none focus:border-violet-500"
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
            placeholder="/api/v1/users?limit=1"
            className="min-w-[240px] flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-violet-500"
          />

          <button
            type="button"
            disabled={fetching || isLocked}
            onClick={handleFetchSchema}
            className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-violet-500 disabled:opacity-50"
          >
            {fetching ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Fetch & Pin Schema
          </button>

          {config.schemaSource.candidatePaths.length > 0 && (
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] text-slate-400">Data Path:</span>
              <select
                value={config.schemaSource.dataPath}
                disabled={isLocked}
                onChange={(e) => handleDataPathChange(e.target.value)}
                className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-xs text-amber-300 outline-none"
              >
                {config.schemaSource.candidatePaths.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="ml-auto flex items-center gap-2">
            <button
              type="button"
              disabled={isLocked || sourceColumns.length === 0}
              onClick={handleAutoMatch}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1.5 text-xs font-medium text-emerald-300 transition hover:bg-emerald-500/25 disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              Auto-Match
            </button>
            <button
              type="button"
              onClick={() => setShowExcluded((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-700"
            >
              {showExcluded ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
              {showExcluded ? 'Showing Excluded' : 'Excluded Hidden'}
            </button>
          </div>
        </div>

        {(fetchError || fetchMeta) && (
          <div
            className={`flex items-center justify-between px-5 py-1.5 text-xs ${
              fetchError
                ? 'bg-rose-950/60 text-rose-300'
                : 'bg-emerald-950/40 text-emerald-300'
            }`}
          >
            <span>{fetchError ?? fetchMeta}</span>
            <button
              type="button"
              onClick={() => {
                setFetchError(null);
                setFetchMeta(null);
              }}
              className="text-slate-400 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Step 2: Interactive Drag & Drop Area with SVG Bezier Curves */}
        <div
          ref={canvasRef}
          onScroll={computeLines}
          className="relative grid min-h-0 flex-1 grid-cols-[minmax(250px,1fr)_120px_minmax(340px,1.35fr)] overflow-y-auto bg-slate-950/60 p-5"
        >
          {/* SVG Overlay */}
          <svg className="pointer-events-none absolute inset-0 h-full w-full overflow-visible">
            {lines.map((line) => {
              const dx = Math.max(45, Math.abs(line.x2 - line.x1) * 0.45);
              const d = `M ${line.x1} ${line.y1} C ${line.x1 + dx} ${line.y1}, ${line.x2 - dx} ${line.y2}, ${line.x2} ${line.y2}`;
              return (
                <g key={line.id}>
                  <path
                    d={d}
                    fill="none"
                    stroke={line.color}
                    strokeWidth={line.selected ? 3 : 2}
                    strokeOpacity={line.selected ? 1 : 0.65}
                  />
                  <circle cx={line.x1} cy={line.y1} r={3.5} fill={line.color} />
                  <circle cx={line.x2} cy={line.y2} r={3.5} fill={line.color} />
                </g>
              );
            })}
          </svg>

          {/* Left: Source Excel Columns */}
          <div className="z-10 flex flex-col gap-2">
            <div className="mb-1 flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-emerald-400">
                Excel / Input Columns ({sourceColumns.length})
              </span>
              {armedSourceCol && (
                <span className="rounded bg-indigo-500/20 px-2 py-0.5 text-[10px] text-indigo-300">
                  Click a Target Field to connect "{armedSourceCol}"
                </span>
              )}
            </div>

            {sourceColumns.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-700 p-6 text-center text-xs text-slate-500">
                ยังไม่มีคอลัมน์ต้นทาง — อัปโหลดไฟล์ Excel ในโหนด Excel Input ก่อน หรือใช้ค่า Static ฝั่งขวาได้
              </div>
            ) : (
              sourceColumns.map((col) => {
                const sampleVal = sourceRows[0]?.[col];
                const isArmed = armedSourceCol === col;
                const isMapped = config.mappings.some(
                  (m) =>
                    m.sourceColumn === col ||
                    m.splitColumn === col ||
                    m.concatColumns.includes(col)
                );

                return (
                  <div
                    key={col}
                    ref={(el) => {
                      if (el) sourceRefs.current.set(col, el);
                      else sourceRefs.current.delete(col);
                    }}
                    draggable={!isLocked}
                    onDragStart={(e) => {
                      e.dataTransfer.setData('text/plain', col);
                      e.dataTransfer.effectAllowed = 'link';
                      setArmedSourceCol(col);
                    }}
                    onDragEnd={() => {
                      setDragOverTarget(null);
                    }}
                    onClick={() => {
                      if (isLocked) return;
                      setArmedSourceCol(isArmed ? null : col);
                    }}
                    className={`group flex cursor-grab items-center justify-between rounded-xl border px-3 py-2.5 transition active:cursor-grabbing ${
                      isArmed
                        ? 'border-indigo-400 bg-indigo-500/20 ring-2 ring-indigo-500/40'
                        : isMapped
                          ? 'border-emerald-500/40 bg-slate-900 hover:border-emerald-400'
                          : 'border-slate-800 bg-slate-900/90 hover:border-slate-600'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-semibold text-slate-100">{col}</span>
                      </div>
                      <div className="truncate text-[11px] text-slate-400">
                        Sample: {sampleVal !== undefined && sampleVal !== '' ? String(sampleVal) : '(empty)'}
                      </div>
                    </div>
                    <div
                      className={`h-3 w-3 shrink-0 rounded-full border-2 ${
                        isMapped
                          ? 'border-emerald-300 bg-emerald-400'
                          : 'border-slate-600 bg-slate-800 group-hover:border-indigo-400'
                      }`}
                    />
                  </div>
                );
              })
            )}
          </div>

          {/* Center spacer for Bezier lines */}
          <div />

          {/* Right: Pinned Target API Fields */}
          <div className="z-10 flex flex-col gap-2">
            <div className="mb-1 flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-violet-400">
                Target API Fields ({config.targetFields.filter((f) => f.included).length} active /{' '}
                {config.targetFields.length} total)
              </span>

              <button
                type="button"
                disabled={isLocked}
                onClick={() => setAddingCustom((v) => !v)}
                className="inline-flex items-center gap-1 rounded-md border border-violet-500/40 bg-violet-500/15 px-2 py-1 text-[11px] font-medium text-violet-200 hover:bg-violet-500/25 disabled:opacity-50"
              >
                <Plus className="h-3 w-3" />
                Add Custom Field
              </button>
            </div>

            {addingCustom && (
              <div className="flex items-center gap-2 rounded-xl border border-violet-500/40 bg-slate-900 p-2">
                <input
                  value={customPath}
                  onChange={(e) => setCustomPath(e.target.value)}
                  placeholder="e.g. password or meta.source"
                  className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 font-mono text-xs text-slate-100 outline-none"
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
                  <option value="array">array</option>
                  <option value="object">object</option>
                </select>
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
                กดปุ่ม <strong className="text-violet-300">Fetch & Pin Schema</strong> ด้านบนเพื่อดึงรายชื่อ Field จริงจาก GET API หรือกด Add Custom Field เอง
              </div>
            ) : (
              visibleTargets.map((field) => {
                const rule = mappingByTarget.get(field.path);
                const isSelected = selectedTargetPath === field.path;
                const isDragOver = dragOverTarget === field.path;

                let mappingBadge = 'Unmapped';
                let hasMapping = false;
                if (rule) {
                  if (rule.sourceMode === 'column' && rule.sourceColumn) {
                    mappingBadge = `← ${rule.sourceColumn}`;
                    hasMapping = true;
                  } else if (rule.sourceMode === 'static' && rule.staticValue !== undefined) {
                    mappingBadge = `Static: "${rule.staticValue}"`;
                    hasMapping = true;
                  } else if (rule.sourceMode === 'split' && rule.splitColumn) {
                    mappingBadge = `Split(${rule.splitColumn})[${rule.splitIndex}]`;
                    hasMapping = true;
                  } else if (rule.sourceMode === 'concat' && rule.concatColumns.length > 0) {
                    mappingBadge = `Concat(${rule.concatColumns.join(' + ')})`;
                    hasMapping = true;
                  }
                }

                return (
                  <div
                    key={field.path}
                    ref={(el) => {
                      if (el) targetRefs.current.set(field.path, el);
                      else targetRefs.current.delete(field.path);
                    }}
                    onDragOver={(e) => {
                      if (isLocked) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'link';
                      if (dragOverTarget !== field.path) setDragOverTarget(field.path);
                    }}
                    onDragLeave={() => setDragOverTarget(null)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDragOverTarget(null);
                      const col = e.dataTransfer.getData('text/plain') || armedSourceCol;
                      if (col) connectColumnToTarget(col, field.path);
                    }}
                    onClick={() => {
                      if (armedSourceCol && !isLocked) {
                        connectColumnToTarget(armedSourceCol, field.path);
                      } else {
                        setSelectedTargetPath(field.path);
                      }
                    }}
                    className={`flex cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2 transition ${
                      !field.included
                        ? 'border-slate-800/70 bg-slate-900/40 opacity-50'
                        : isDragOver
                          ? 'border-violet-400 bg-violet-500/20 ring-2 ring-violet-400/50'
                          : isSelected
                            ? 'border-indigo-400 bg-slate-900 ring-2 ring-indigo-500/40'
                            : hasMapping
                              ? 'border-emerald-500/35 bg-slate-900 hover:border-slate-600'
                              : 'border-slate-800 bg-slate-900/90 hover:border-slate-600'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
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
                            {field.path}
                          </span>
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                            {field.type}
                          </span>
                          {field.required && (
                            <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300">
                              REQ
                            </span>
                          )}
                          {field.isReadOnlyHint && (
                            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                              Read-only?
                            </span>
                          )}
                          {field.isCustom && (
                            <span className="rounded bg-violet-500/20 px-1.5 py-0.5 text-[10px] text-violet-300">
                              Custom
                            </span>
                          )}
                        </div>

                        <div className="mt-0.5 flex items-center gap-2">
                          <span
                            className={`truncate text-[11px] ${
                              hasMapping ? 'font-medium text-emerald-300' : 'text-slate-500'
                            }`}
                          >
                            {mappingBadge}
                          </span>
                          {(rule?.transforms.lookupTable?.length ?? 0) > 0 && (
                            <span className="rounded bg-sky-500/20 px-1.5 py-0.2 text-[10px] text-sky-300">
                              Lookup({rule!.transforms.lookupTable.length})
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      {hasMapping && !isLocked && (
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
                              targetFields: config.targetFields.filter((f) => f.path !== field.path),
                              mappings: config.mappings.filter((m) => m.targetPath !== field.path),
                            });
                          }}
                          className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-rose-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Step 3: Bottom Split — Transform Rule Editor + Live Dry-Run JSON Preview */}
        <div className="grid h-64 shrink-0 grid-cols-12 border-t border-slate-800 bg-slate-900">
          {/* Transform Editor */}
          <div className="col-span-7 overflow-y-auto border-r border-slate-800 p-4">
            {!selectedField || !selectedRule ? (
              <div className="flex h-full items-center justify-center text-xs text-slate-500">
                คลิกเลือก Target API Field ด้านบนเพื่อปรับแต่ง Source Mode, Default Value, Type Cast หรือ Lookup Table
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Link2 className="h-4 w-4 text-violet-400" />
                    <span className="font-mono text-xs font-bold text-white">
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

                  {/* Source Mode Tabs */}
                  <div className="flex rounded-lg border border-slate-700 bg-slate-950 p-0.5 text-[11px]">
                    {(['column', 'split', 'concat', 'static'] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        disabled={isLocked}
                        onClick={() =>
                          updateRule(selectedField.path, (r) => ({ ...r, sourceMode: mode }))
                        }
                        className={`rounded-md px-2.5 py-1 capitalize transition ${
                          selectedRule.sourceMode === mode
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
                  {selectedRule.sourceMode === 'column' && (
                    <div className="col-span-2">
                      <label className="mb-1 block text-[11px] text-slate-400">Source Column</label>
                      <select
                        value={selectedRule.sourceColumn ?? ''}
                        disabled={isLocked}
                        onChange={(e) =>
                          updateRule(selectedField.path, (r) => ({
                            ...r,
                            sourceColumn: e.target.value || undefined,
                          }))
                        }
                        className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
                      >
                        <option value="">-- Unmapped --</option>
                        {sourceColumns.map((col) => (
                          <option key={col} value={col}>
                            {col}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {selectedRule.sourceMode === 'static' && (
                    <div className="col-span-2">
                      <label className="mb-1 block text-[11px] text-slate-400">Static Value</label>
                      <input
                        value={selectedRule.staticValue ?? ''}
                        disabled={isLocked}
                        onChange={(e) =>
                          updateRule(selectedField.path, (r) => ({
                            ...r,
                            staticValue: e.target.value,
                          }))
                        }
                        placeholder="e.g. true or ACTIVE"
                        className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
                      />
                    </div>
                  )}

                  {selectedRule.sourceMode === 'split' && (
                    <>
                      <div>
                        <label className="mb-1 block text-[11px] text-slate-400">Split Column</label>
                        <select
                          value={selectedRule.splitColumn ?? ''}
                          disabled={isLocked}
                          onChange={(e) =>
                            updateRule(selectedField.path, (r) => ({
                              ...r,
                              splitColumn: e.target.value || undefined,
                            }))
                          }
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-100"
                        >
                          <option value="">-- Select --</option>
                          {sourceColumns.map((col) => (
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
                            value={selectedRule.splitDelimiter}
                            disabled={isLocked}
                            onChange={(e) =>
                              updateRule(selectedField.path, (r) => ({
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
                            value={selectedRule.splitIndex}
                            disabled={isLocked}
                            onChange={(e) =>
                              updateRule(selectedField.path, (r) => ({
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

                  {selectedRule.sourceMode === 'concat' && (
                    <>
                      <div className="col-span-2">
                        <label className="mb-1 block text-[11px] text-slate-400">
                          Columns to Concat (click to toggle)
                        </label>
                        <div className="flex flex-wrap gap-1 rounded-lg border border-slate-700 bg-slate-950 p-1.5">
                          {sourceColumns.map((col) => {
                            const active = selectedRule.concatColumns.includes(col);
                            return (
                              <button
                                key={col}
                                type="button"
                                disabled={isLocked}
                                onClick={() =>
                                  updateRule(selectedField.path, (r) => ({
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
                    </>
                  )}

                  <div>
                    <label className="mb-1 block text-[11px] text-slate-400">
                      Default (if empty)
                    </label>
                    <input
                      value={selectedRule.defaultValue ?? ''}
                      disabled={isLocked}
                      onChange={(e) =>
                        updateRule(selectedField.path, (r) => ({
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
                <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs">
                  <label className="inline-flex items-center gap-1.5 text-slate-300">
                    <input
                      type="checkbox"
                      checked={selectedRule.transforms.trim}
                      disabled={isLocked}
                      onChange={(e) =>
                        updateRule(selectedField.path, (r) => ({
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
                      value={selectedRule.transforms.caseMode}
                      disabled={isLocked}
                      onChange={(e) =>
                        updateRule(selectedField.path, (r) => ({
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
                    <span className="text-slate-400">Cast Type:</span>
                    <select
                      value={selectedRule.transforms.castType}
                      disabled={isLocked}
                      onChange={(e) =>
                        updateRule(selectedField.path, (r) => ({
                          ...r,
                          transforms: {
                            ...r.transforms,
                            castType: e.target.value as 'none' | 'string' | 'number' | 'boolean' | 'array',
                          },
                        }))
                      }
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-xs text-slate-200"
                    >
                      <option value="none">Auto</option>
                      <option value="string">string</option>
                      <option value="number">number</option>
                      <option value="boolean">boolean</option>
                      <option value="array">array (comma)</option>
                    </select>
                  </div>
                </div>

                {/* Lookup Table */}
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-slate-300">
                      Value Lookup Table (แปลงคำใน Excel → รหัส API)
                    </span>
                    <button
                      type="button"
                      disabled={isLocked}
                      onClick={() =>
                        updateRule(selectedField.path, (r) => ({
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
                  {selectedRule.transforms.lookupTable.length > 0 && (
                    <div className="space-y-1">
                      {selectedRule.transforms.lookupTable.map((entry, idx) => (
                        <div key={idx} className="flex items-center gap-2">
                          <input
                            value={entry.from}
                            disabled={isLocked}
                            onChange={(e) =>
                              updateRule(selectedField.path, (r) => ({
                                ...r,
                                transforms: {
                                  ...r.transforms,
                                  lookupTable: r.transforms.lookupTable.map((it, i) =>
                                    i === idx ? { ...it, from: e.target.value } : it
                                  ),
                                },
                              }))
                            }
                            placeholder="Excel value (เช่น แอดมิน)"
                            className="flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
                          />
                          <span className="text-xs text-slate-500">→</span>
                          <input
                            value={entry.to}
                            disabled={isLocked}
                            onChange={(e) =>
                              updateRule(selectedField.path, (r) => ({
                                ...r,
                                transforms: {
                                  ...r.transforms,
                                  lookupTable: r.transforms.lookupTable.map((it, i) =>
                                    i === idx ? { ...it, to: e.target.value } : it
                                  ),
                                },
                              }))
                            }
                            placeholder="API code (เช่น ROLE_ADMIN)"
                            className="flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-emerald-300"
                          />
                          <button
                            type="button"
                            disabled={isLocked}
                            onClick={() =>
                              updateRule(selectedField.path, (r) => ({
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
            )}
          </div>

          {/* Live Dry-Run Preview */}
          <div className="col-span-5 flex flex-col overflow-hidden bg-slate-950 p-3.5">
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Download className="h-3.5 w-3.5 text-emerald-400" />
                <span className="text-xs font-semibold text-slate-200">
                  Live Dry-Run Payload Preview
                </span>
              </div>
              <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                <button
                  type="button"
                  disabled={clampedRowIdx <= 0}
                  onClick={() => setPreviewRowIdx((i) => Math.max(0, i - 1))}
                  className="rounded border border-slate-700 px-1.5 py-0.5 hover:bg-slate-800 disabled:opacity-40"
                >
                  Prev
                </button>
                <span>
                  Row {clampedRowIdx + 1} / {dryRun.results.length}
                </span>
                <button
                  type="button"
                  disabled={clampedRowIdx >= dryRun.results.length - 1}
                  onClick={() => setPreviewRowIdx((i) => Math.min(dryRun.results.length - 1, i + 1))}
                  className="rounded border border-slate-700 px-1.5 py-0.5 hover:bg-slate-800 disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>

            {dryRun.validationErrors.length > 0 && (
              <div className="mb-2 flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-[11px] text-amber-300">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">
                  {dryRun.validationErrors.length} validation warning(s): {dryRun.validationErrors[0]}
                </span>
              </div>
            )}

            <pre className="min-h-0 flex-1 overflow-auto rounded-xl border border-slate-800 bg-slate-900/90 p-3 font-mono text-[11px] leading-relaxed text-emerald-300">
              {JSON.stringify(currentPreview?.payload ?? {}, null, 2)}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
}
