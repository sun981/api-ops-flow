import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Code2,
  Copy,
  Download,
  Grid2x2,
  Monitor,
  Moon,
  Palette,
  Plus,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  ACCENT_SWATCHES,
  isValidHexColor,
  resolveThemeTokens,
  type CanvasGridStyle,
  type EditorThemeMode,
  type NeutralTone,
  type ThemeConfig,
} from '@api-ops/shared';
import { useTheme } from '../theme/ThemeProvider';

const NEUTRAL_TONE_OPTIONS: { id: NeutralTone; label: string; darkDot: string; lightDot: string }[] = [
  { id: 'slate', label: 'Slate', darkDot: '#0f172a', lightDot: '#f1f5f9' },
  { id: 'zinc', label: 'Zinc', darkDot: '#18181b', lightDot: '#f4f4f5' },
  { id: 'stone', label: 'Warm', darkDot: '#1c1917', lightDot: '#f3f1ec' },
  { id: 'nord', label: 'Nord', darkDot: '#272e3b', lightDot: '#edf1f7' },
  { id: 'midnight', label: 'Midnight', darkDot: '#161129', lightDot: '#f3f0fc' },
  { id: 'custom', label: 'Custom', darkDot: '#1e293b', lightDot: '#e2e8f0' },
];

const CANVAS_GRID_OPTIONS: { id: CanvasGridStyle; label: string }[] = [
  { id: 'dots', label: 'Dots' },
  { id: 'lines', label: 'Lines' },
  { id: 'cross', label: 'Cross' },
  { id: 'none', label: 'None' },
];

const EDITOR_MODE_OPTIONS: { id: EditorThemeMode; label: string }[] = [
  { id: 'follow', label: 'Follow App' },
  { id: 'dark', label: 'Always Dark' },
  { id: 'light', label: 'Always Light' },
];

function ThemeMiniPreview({ theme }: { theme: ThemeConfig }) {
  const preview = useMemo(() => resolveThemeTokens(theme), [theme]);
  return (
    <span
      className="inline-flex h-5 w-9 shrink-0 overflow-hidden rounded-md border"
      style={{
        backgroundColor: preview.canvas.bg,
        borderColor: preview.neutralScale[700],
      }}
      aria-hidden="true"
    >
      <span
        className="h-full w-3 border-r"
        style={{
          backgroundColor: preview.neutralScale[900],
          borderColor: preview.neutralScale[800],
        }}
      />
      <span className="flex flex-1 items-center justify-center p-0.5">
        <span
          className="h-2.5 w-2.5 rounded-full"
          style={{ backgroundColor: preview.accentScale[500] }}
        />
      </span>
    </span>
  );
}

interface ThemeMenuAndDrawerProps {
  onNotify?: (message: string, tone?: 'success' | 'error' | 'info') => void;
}

export function ThemeMenuAndDrawer({ onNotify }: ThemeMenuAndDrawerProps) {
  const {
    state,
    builtInThemes,
    customThemes,
    allThemes,
    activeTheme,
    tokens,
    followSystem,
    systemPrefersDark,
    selectTheme,
    setFollowSystem,
    setSystemPair,
    createCustomTheme,
    updateThemeDraft,
    renameCustomTheme,
    deleteCustomTheme,
    resetToDefault,
    exportThemeJson,
    importThemeJson,
  } = useTheme();

  const [menuOpen, setMenuOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top: number; right: number }>({ top: 56, right: 16 });
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  // Local controlled inputs for hex fields & import JSON
  const [accentInput, setAccentInput] = useState(activeTheme.accentHex);
  const [neutralHexInput, setNeutralHexInput] = useState(
    activeTheme.customNeutralHex || '#334155'
  );
  const [canvasHexInput, setCanvasHexInput] = useState(
    activeTheme.canvasBgHex || tokens.canvas.bg
  );
  const [nameInput, setNameInput] = useState(activeTheme.name);
  const [copiedJson, setCopiedJson] = useState(false);
  const [showImportBox, setShowImportBox] = useState(false);
  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setAccentInput(activeTheme.accentHex);
    setNeutralHexInput(activeTheme.customNeutralHex || '#334155');
    setCanvasHexInput(activeTheme.canvasBgHex || tokens.canvas.bg);
    setNameInput(activeTheme.name);
  }, [activeTheme, tokens.canvas.bg]);

  const updatePopoverPosition = () => {
    const btn = triggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    setMenuPos({
      top: Math.round(rect.bottom + 8),
      right: Math.max(12, Math.round(window.innerWidth - rect.right)),
    });
  };

  useEffect(() => {
    if (!menuOpen) return;
    updatePopoverPosition();
    const onResize = () => updatePopoverPosition();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        popoverRef.current?.contains(target) ||
        triggerRef.current?.contains(target)
      ) {
        return;
      }
      setMenuOpen(false);
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onMouseDown);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onMouseDown);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!drawerOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrawerOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawerOpen]);

  const darkThemes = useMemo(
    () => allThemes.filter((t) => t.mode === 'dark'),
    [allThemes]
  );
  const lightThemes = useMemo(
    () => allThemes.filter((t) => t.mode === 'light'),
    [allThemes]
  );

  const handleQuickMode = (target: 'dark' | 'light' | 'system') => {
    if (target === 'system') {
      setFollowSystem(true);
      return;
    }
    if (target === 'dark') {
      const preferred =
        allThemes.find((t) => t.id === state.systemDarkThemeId && t.mode === 'dark') ??
        builtInThemes.find((t) => t.id === 'slate-dark')!;
      selectTheme(preferred.id);
      return;
    }
    const preferred =
      allThemes.find((t) => t.id === state.systemLightThemeId && t.mode === 'light') ??
      builtInThemes.find((t) => t.id === 'clean-light')!;
    selectTheme(preferred.id);
  };

  const handleCopyJson = async () => {
    const json = exportThemeJson(activeTheme);
    try {
      await navigator.clipboard.writeText(json);
      setCopiedJson(true);
      setTimeout(() => setCopiedJson(false), 1800);
      onNotify?.(`Copied "${activeTheme.name}" theme JSON`, 'success');
    } catch {
      onNotify?.('Clipboard unavailable — use Download instead', 'error');
    }
  };

  const handleDownloadJson = () => {
    const json = exportThemeJson(activeTheme);
    const slug = activeTheme.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'custom-theme';
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slug}.theme.json`;
    a.click();
    URL.revokeObjectURL(url);
    onNotify?.(`Exported ${slug}.theme.json`, 'success');
  };

  const handleImportSubmit = (rawText: string) => {
    const res = importThemeJson(rawText);
    if (!res.ok) {
      setImportError(res.error);
      return;
    }
    setImportError(null);
    setImportText('');
    setShowImportBox(false);
    onNotify?.(`Imported theme "${res.theme.name}"`, 'success');
  };

  const handleImportFile = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      handleImportSubmit(content);
    };
    reader.readAsText(file);
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setMenuOpen((v) => !v)}
        title={`Theme: ${activeTheme.name}${followSystem ? ' (Auto)' : ''}`}
        aria-label="Theme & Appearance"
        aria-expanded={menuOpen}
        className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2 py-1.5 text-xs font-medium transition ${
          menuOpen || drawerOpen
            ? 'border-indigo-500/60 bg-indigo-500/15 text-indigo-300'
            : 'border-slate-700 bg-slate-800/80 text-slate-300 hover:border-slate-600 hover:bg-slate-800 hover:text-slate-50'
        }`}
      >
        <Palette className="h-3.5 w-3.5 text-indigo-400" />
        <span
          className="h-2 w-2 rounded-full ring-1 ring-slate-50/20"
          style={{ backgroundColor: tokens.accentScale[500] }}
        />
      </button>

      {/* Quick Switcher Popover (Portal prevents clipping inside overflow-x-auto header) */}
      {menuOpen &&
        createPortal(
          <div
            ref={popoverRef}
            style={{ top: menuPos.top, right: menuPos.right }}
            className="fixed z-[75] w-80 rounded-2xl border border-slate-700/90 bg-slate-900 p-3 shadow-2xl"
          >
            <div className="mb-2.5 flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <Palette className="h-3.5 w-3.5 text-indigo-400" />
                <span className="text-xs font-bold text-slate-50">Theme & Appearance</span>
              </div>
              <span className="rounded-md bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-400">
                {followSystem ? `Auto (${systemPrefersDark ? 'Dark' : 'Light'})` : activeTheme.name}
              </span>
            </div>

            {/* 3-Way Quick Mode Strip */}
            <div className="mb-3 grid grid-cols-3 gap-1 rounded-xl border border-slate-800 bg-slate-950 p-1 text-[11px] font-semibold">
              <button
                type="button"
                onClick={() => handleQuickMode('dark')}
                className={`flex items-center justify-center gap-1 rounded-lg py-1 transition ${
                  !followSystem && tokens.mode === 'dark'
                    ? 'bg-indigo-600 text-white shadow'
                    : 'text-slate-400 hover:bg-slate-800 hover:text-slate-100'
                }`}
              >
                <Moon className="h-3 w-3" /> Dark
              </button>
              <button
                type="button"
                onClick={() => handleQuickMode('light')}
                className={`flex items-center justify-center gap-1 rounded-lg py-1 transition ${
                  !followSystem && tokens.mode === 'light'
                    ? 'bg-indigo-600 text-white shadow'
                    : 'text-slate-400 hover:bg-slate-800 hover:text-slate-100'
                }`}
              >
                <Sun className="h-3 w-3" /> Light
              </button>
              <button
                type="button"
                onClick={() => handleQuickMode('system')}
                className={`flex items-center justify-center gap-1 rounded-lg py-1 transition ${
                  followSystem
                    ? 'bg-indigo-600 text-white shadow'
                    : 'text-slate-400 hover:bg-slate-800 hover:text-slate-100'
                }`}
              >
                <Monitor className="h-3 w-3" /> Auto
              </button>
            </div>

            {/* Built-in Presets */}
            <div className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500">
              Presets
            </div>
            <div className="mb-3 grid grid-cols-2 gap-1.5">
              {builtInThemes.map((preset) => {
                const isSelected = !followSystem && activeTheme.id === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => selectTheme(preset.id)}
                    className={`flex items-center gap-2 rounded-xl border px-2 py-1.5 text-left transition ${
                      isSelected
                        ? 'border-indigo-500 bg-indigo-500/15 text-slate-50'
                        : 'border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700 hover:bg-slate-800/70'
                    }`}
                  >
                    <ThemeMiniPreview theme={preset} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[11px] font-semibold">{preset.name}</div>
                      <div className="text-[9.5px] text-slate-400">
                        {preset.mode === 'dark' ? 'Dark' : 'Light'}
                      </div>
                    </div>
                    {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-indigo-400" />}
                  </button>
                );
              })}
            </div>

            {/* Saved Custom Themes */}
            {customThemes.length > 0 && (
              <div className="mb-3">
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                    My Custom Themes ({customThemes.length})
                  </span>
                </div>
                <div className="max-h-36 space-y-1 overflow-y-auto pr-0.5">
                  {customThemes.map((ct) => {
                    const isSelected = !followSystem && activeTheme.id === ct.id;
                    return (
                      <div
                        key={ct.id}
                        className={`flex items-center gap-2 rounded-xl border px-2 py-1.5 transition ${
                          isSelected
                            ? 'border-indigo-500 bg-indigo-500/15'
                            : 'border-slate-800 bg-slate-950/60 hover:border-slate-700'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => selectTheme(ct.id)}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        >
                          <ThemeMiniPreview theme={ct} />
                          <span className="truncate text-[11px] font-semibold text-slate-100">
                            {ct.name}
                          </span>
                        </button>
                        {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-indigo-400" />}
                        <button
                          type="button"
                          onClick={() => deleteCustomTheme(ct.id)}
                          title="Delete custom theme"
                          className="rounded p-1 text-slate-400 hover:bg-rose-500/15 hover:text-rose-400"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Open Full Studio Drawer */}
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                setDrawerOpen(true);
              }}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-2 text-xs font-bold text-white shadow transition hover:bg-indigo-500"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              Customize Theme Studio...
            </button>
          </div>,
          document.body
        )}

      {/* Non-blocking Right Slide-over Theme Studio Drawer (Live Canvas Preview) */}
      {drawerOpen &&
        createPortal(
          <aside
            aria-label="Theme Studio"
            className="fixed bottom-0 right-0 top-13 z-[70] flex w-[368px] max-w-[95vw] flex-col border-l border-slate-700/90 bg-slate-900 shadow-2xl"
          >
            {/* Header */}
            <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
              <div className="flex items-center gap-2">
                <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-500/15 text-indigo-400">
                  <Palette className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-xs font-bold text-slate-50">Theme Studio</h2>
                  <p className="text-[10px] text-slate-400">
                    Changes preview live on canvas & editors
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                title="Close Theme Studio"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-50"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 space-y-4 overflow-y-auto px-4 py-3.5 text-xs">
              {/* Active Theme Picker & Actions */}
              <section className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                <div className="flex items-center justify-between">
                  <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Active Theme
                  </label>
                  <span
                    className={`rounded-md px-1.5 py-0.5 text-[9.5px] font-semibold ${
                      activeTheme.builtIn
                        ? 'bg-slate-800 text-slate-300'
                        : 'bg-indigo-500/15 text-indigo-300'
                    }`}
                  >
                    {activeTheme.builtIn ? 'Built-in Preset' : 'Custom Theme'}
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  <select
                    value={activeTheme.id}
                    onChange={(e) => selectTheme(e.target.value)}
                    className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-100 outline-none focus:border-indigo-500"
                  >
                    <optgroup label="Built-in Presets">
                      {builtInThemes.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name} ({t.mode === 'dark' ? 'Dark' : 'Light'})
                        </option>
                      ))}
                    </optgroup>
                    {customThemes.length > 0 && (
                      <optgroup label="My Custom Themes">
                        {customThemes.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name} ({t.mode === 'dark' ? 'Dark' : 'Light'})
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      const created = createCustomTheme(activeTheme);
                      onNotify?.(`Created custom theme "${created.name}"`, 'success');
                    }}
                    title="Duplicate as new custom theme"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-[11px] font-semibold text-slate-200 hover:border-indigo-500 hover:text-slate-50"
                  >
                    <Plus className="h-3.5 w-3.5" /> New
                  </button>
                </div>

                {/* Rename / Delete for Custom Themes */}
                {!activeTheme.builtIn ? (
                  <div className="flex items-center gap-1.5 pt-1">
                    <input
                      type="text"
                      value={nameInput}
                      maxLength={60}
                      onChange={(e) => {
                        setNameInput(e.target.value);
                        if (e.target.value.trim()) {
                          renameCustomTheme(activeTheme.id, e.target.value);
                        }
                      }}
                      placeholder="Custom theme name"
                      className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-50 outline-none focus:border-indigo-500"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const deletedName = activeTheme.name;
                        deleteCustomTheme(activeTheme.id);
                        onNotify?.(`Deleted theme "${deletedName}"`, 'info');
                      }}
                      title="Delete this custom theme"
                      className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-1.5 text-rose-300 hover:bg-rose-500/20"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ) : (
                  <p className="text-[10.5px] leading-relaxed text-slate-400">
                    Editing any setting below automatically forks a new editable Custom Theme so
                    built-in presets stay clean.
                  </p>
                )}
              </section>

              {/* Section 1: Mode & OS Auto Follow */}
              <section className="space-y-2.5">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Base Appearance Mode
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => updateThemeDraft({ mode: 'dark' })}
                    className={`flex items-center justify-center gap-1.5 rounded-xl border py-2 text-xs font-semibold transition ${
                      activeTheme.mode === 'dark'
                        ? 'border-indigo-500 bg-indigo-500/15 text-indigo-300'
                        : 'border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <Moon className="h-3.5 w-3.5" /> Dark Mode
                  </button>
                  <button
                    type="button"
                    onClick={() => updateThemeDraft({ mode: 'light' })}
                    className={`flex items-center justify-center gap-1.5 rounded-xl border py-2 text-xs font-semibold transition ${
                      activeTheme.mode === 'light'
                        ? 'border-indigo-500 bg-indigo-500/15 text-indigo-300'
                        : 'border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <Sun className="h-3.5 w-3.5" /> Light Mode
                  </button>
                </div>

                {/* Auto OS Toggle */}
                <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-2.5">
                  <label className="flex cursor-pointer items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-200">
                      <Monitor className="h-3.5 w-3.5 text-slate-400" />
                      Auto follow OS ({systemPrefersDark ? 'Dark' : 'Light'})
                    </span>
                    <input
                      type="checkbox"
                      checked={followSystem}
                      onChange={(e) => setFollowSystem(e.target.checked)}
                      className="h-3.5 w-3.5 accent-indigo-500"
                    />
                  </label>
                  {followSystem && (
                    <div className="mt-2 grid grid-cols-2 gap-2 border-t border-slate-800 pt-2">
                      <div>
                        <div className="mb-1 text-[10px] text-slate-400">When OS is Dark</div>
                        <select
                          value={state.systemDarkThemeId}
                          onChange={(e) => setSystemPair(e.target.value, state.systemLightThemeId)}
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-100"
                        >
                          {darkThemes.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <div className="mb-1 text-[10px] text-slate-400">When OS is Light</div>
                        <select
                          value={state.systemLightThemeId}
                          onChange={(e) => setSystemPair(state.systemDarkThemeId, e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-100"
                        >
                          {lightThemes.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  )}
                </div>
              </section>

              {/* Section 2: Neutral Surface Tone */}
              <section className="space-y-2">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Neutral Surface Tone
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {NEUTRAL_TONE_OPTIONS.map((opt) => {
                    const selected = activeTheme.neutralTone === opt.id;
                    const swatchColor =
                      opt.id === 'custom'
                        ? activeTheme.customNeutralHex || '#334155'
                        : activeTheme.mode === 'dark'
                          ? opt.darkDot
                          : opt.lightDot;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() =>
                          updateThemeDraft({
                            neutralTone: opt.id,
                            customNeutralHex:
                              opt.id === 'custom'
                                ? activeTheme.customNeutralHex || '#334155'
                                : activeTheme.customNeutralHex,
                          })
                        }
                        className={`flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-[11px] font-medium transition ${
                          selected
                            ? 'border-indigo-500 bg-indigo-500/15 text-indigo-300'
                            : 'border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700'
                        }`}
                      >
                        <span
                          className="h-3.5 w-3.5 shrink-0 rounded-full border border-slate-600"
                          style={{ backgroundColor: swatchColor }}
                        />
                        <span className="truncate">{opt.label}</span>
                      </button>
                    );
                  })}
                </div>

                {activeTheme.neutralTone === 'custom' && (
                  <div className="flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-950/60 p-2">
                    <input
                      type="color"
                      value={isValidHexColor(neutralHexInput) ? neutralHexInput : '#334155'}
                      onChange={(e) => {
                        setNeutralHexInput(e.target.value);
                        updateThemeDraft({
                          neutralTone: 'custom',
                          customNeutralHex: e.target.value,
                        });
                      }}
                      className="h-7 w-9 cursor-pointer rounded border border-slate-700 bg-transparent p-0.5"
                    />
                    <input
                      type="text"
                      value={neutralHexInput}
                      onChange={(e) => {
                        const v = e.target.value;
                        setNeutralHexInput(v);
                        if (isValidHexColor(v)) {
                          updateThemeDraft({ neutralTone: 'custom', customNeutralHex: v });
                        }
                      }}
                      placeholder="#334155"
                      className="w-24 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[11px] text-slate-100 outline-none focus:border-indigo-500"
                    />
                    <span className="text-[10px] text-slate-400">Surface tint base</span>
                  </div>
                )}
              </section>

              {/* Section 3: Brand Accent Color */}
              <section className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Brand Accent Color
                  </span>
                  <span className="font-mono text-[10px] text-slate-400">
                    {activeTheme.accentHex}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {ACCENT_SWATCHES.map((sw) => {
                    const selected = activeTheme.accentHex.toLowerCase() === sw.hex.toLowerCase();
                    return (
                      <button
                        key={sw.hex}
                        type="button"
                        title={sw.name}
                        onClick={() => updateThemeDraft({ accentHex: sw.hex })}
                        className={`flex h-7 w-7 items-center justify-center rounded-full border-2 transition ${
                          selected
                            ? 'scale-110 border-slate-50 shadow'
                            : 'border-transparent hover:scale-105'
                        }`}
                        style={{ backgroundColor: sw.hex }}
                      >
                        {selected && <Check className="h-3.5 w-3.5 text-white" />}
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-950/60 p-2">
                  <input
                    type="color"
                    value={isValidHexColor(accentInput) ? accentInput : activeTheme.accentHex}
                    onChange={(e) => {
                      setAccentInput(e.target.value);
                      updateThemeDraft({ accentHex: e.target.value });
                    }}
                    className="h-7 w-9 cursor-pointer rounded border border-slate-700 bg-transparent p-0.5"
                  />
                  <input
                    type="text"
                    value={accentInput}
                    onChange={(e) => {
                      const v = e.target.value;
                      setAccentInput(v);
                      if (isValidHexColor(v)) {
                        updateThemeDraft({ accentHex: v });
                      }
                    }}
                    placeholder="#6366f1"
                    className={`w-24 rounded-lg border bg-slate-900 px-2 py-1 font-mono text-[11px] text-slate-100 outline-none ${
                      isValidHexColor(accentInput)
                        ? 'border-slate-700 focus:border-indigo-500'
                        : 'border-rose-500'
                    }`}
                  />
                  <span className="text-[10px] text-slate-400">Primary buttons & focus</span>
                </div>

                {/* Safety Invariant Live Preview */}
                <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-2.5">
                  <div className="mb-1.5 flex items-center gap-1 text-[10px] font-medium text-slate-400">
                    <ShieldCheck className="h-3 w-3 text-emerald-400" />
                    Safety & env colors stay locked for operational clarity
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-bold">
                    <span className="rounded-md bg-indigo-600 px-2 py-0.5 text-white">
                      Primary Action
                    </span>
                    <span className="rounded-md border border-indigo-500/40 bg-indigo-500/15 px-2 py-0.5 text-indigo-300">
                      Accent Tag
                    </span>
                    <span className="rounded-md bg-emerald-500 px-1.5 py-0.5 text-slate-950">
                      DEV
                    </span>
                    <span className="rounded-md bg-amber-500 px-1.5 py-0.5 text-slate-950">
                      UAT
                    </span>
                    <span className="rounded-md bg-rose-600 px-1.5 py-0.5 text-white">PROD</span>
                  </div>
                </div>
              </section>

              {/* Section 4: Workflow Canvas */}
              <section className="space-y-2.5">
                <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  <Grid2x2 className="h-3 w-3" /> Workflow Canvas
                </div>

                {/* Grid Style */}
                <div className="grid grid-cols-4 gap-1 rounded-xl border border-slate-800 bg-slate-950 p-1 text-[11px] font-medium">
                  {CANVAS_GRID_OPTIONS.map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => updateThemeDraft({ canvasGrid: g.id })}
                      className={`rounded-lg py-1 transition ${
                        activeTheme.canvasGrid === g.id
                          ? 'bg-indigo-600 font-semibold text-white'
                          : 'text-slate-400 hover:bg-slate-800 hover:text-slate-100'
                      }`}
                    >
                      {g.label}
                    </button>
                  ))}
                </div>

                {/* Canvas Background Override */}
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-2.5">
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="text-[11px] font-medium text-slate-300">
                      Canvas Background
                    </span>
                    {activeTheme.canvasBgHex ? (
                      <button
                        type="button"
                        onClick={() => updateThemeDraft({ canvasBgHex: null })}
                        className="text-[10px] font-semibold text-indigo-400 hover:underline"
                      >
                        Reset to Auto
                      </button>
                    ) : (
                      <span className="text-[10px] text-slate-500">Auto (from surface)</span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      value={isValidHexColor(canvasHexInput) ? canvasHexInput : tokens.canvas.bg}
                      onChange={(e) => {
                        setCanvasHexInput(e.target.value);
                        updateThemeDraft({ canvasBgHex: e.target.value });
                      }}
                      className="h-7 w-9 cursor-pointer rounded border border-slate-700 bg-transparent p-0.5"
                    />
                    <input
                      type="text"
                      value={canvasHexInput}
                      onChange={(e) => {
                        const v = e.target.value;
                        setCanvasHexInput(v);
                        if (isValidHexColor(v)) {
                          updateThemeDraft({ canvasBgHex: v });
                        }
                      }}
                      className="w-24 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[11px] text-slate-100 outline-none focus:border-indigo-500"
                    />
                    <span className="text-[10px] text-slate-400">
                      {activeTheme.canvasBgHex ? 'Custom override' : 'Pick to override'}
                    </span>
                  </div>
                </div>
              </section>

              {/* Section 5: CodeMirror Editor Mode */}
              <section className="space-y-2">
                <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  <Code2 className="h-3 w-3" /> Code Editor (JS / Python / SQL / JSON)
                </div>
                <div className="grid grid-cols-3 gap-1 rounded-xl border border-slate-800 bg-slate-950 p-1 text-[11px] font-medium">
                  {EDITOR_MODE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => updateThemeDraft({ editorMode: opt.id })}
                      className={`rounded-lg py-1 transition ${
                        activeTheme.editorMode === opt.id
                          ? 'bg-indigo-600 font-semibold text-white'
                          : 'text-slate-400 hover:bg-slate-800 hover:text-slate-100'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                {/* Tiny live editor swatch */}
                <div
                  className="overflow-hidden rounded-xl border font-mono text-[10.5px] leading-relaxed"
                  style={{
                    backgroundColor: tokens.editor.bg,
                    borderColor: tokens.editor.border,
                    color: tokens.editor.text,
                  }}
                >
                  <div className="flex">
                    <div
                      className="select-none border-r px-2 py-1.5 text-right"
                      style={{
                        backgroundColor: tokens.editor.gutterBg,
                        borderColor: tokens.editor.border,
                        color: tokens.editor.mutedText,
                      }}
                    >
                      1<br />2
                    </div>
                    <div className="flex-1 px-2.5 py-1.5">
                      <div>
                        <span style={{ color: tokens.editor.dark ? '#c678dd' : '#7c3aed' }}>
                          const
                        </span>{' '}
                        out ={' '}
                        <span style={{ color: tokens.editor.dark ? '#61afef' : '#2563eb' }}>
                          sdk.date.iso
                        </span>
                        (input.date);
                      </div>
                      <div>
                        <span style={{ color: tokens.editor.dark ? '#c678dd' : '#7c3aed' }}>
                          return
                        </span>{' '}
                        {'{ '}status:{' '}
                        <span style={{ color: tokens.editor.dark ? '#98c379' : '#047857' }}>
                          &quot;ready&quot;
                        </span>
                        {' }'};
                      </div>
                    </div>
                  </div>
                </div>
              </section>

              {/* Section 6: Export / Import JSON */}
              <section className="space-y-2 border-t border-slate-800 pt-3">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Share & Backup (JSON)
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleCopyJson()}
                    className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-700 bg-slate-950/70 px-2 py-1.5 text-[11px] font-medium text-slate-200 hover:border-indigo-500 hover:text-slate-50"
                  >
                    {copiedJson ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-400" /> Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" /> Copy
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadJson}
                    className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-700 bg-slate-950/70 px-2 py-1.5 text-[11px] font-medium text-slate-200 hover:border-indigo-500 hover:text-slate-50"
                  >
                    <Download className="h-3 w-3" /> Export
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowImportBox((v) => !v);
                      setImportError(null);
                    }}
                    className={`inline-flex items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-medium ${
                      showImportBox
                        ? 'border-indigo-500 bg-indigo-500/15 text-indigo-300'
                        : 'border-slate-700 bg-slate-950/70 text-slate-200 hover:border-indigo-500 hover:text-slate-50'
                    }`}
                  >
                    <Upload className="h-3 w-3" /> Import
                  </button>
                </div>

                {showImportBox && (
                  <div className="space-y-2 rounded-xl border border-slate-700 bg-slate-950 p-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[10.5px] font-semibold text-slate-300">
                        Paste Theme JSON or Upload File
                      </span>
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="text-[10.5px] font-semibold text-indigo-400 hover:underline"
                      >
                        Choose .json file
                      </button>
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept=".json,application/json"
                        className="hidden"
                        onChange={(e) => {
                          handleImportFile(e.target.files?.[0]);
                          e.target.value = '';
                        }}
                      />
                    </div>
                    <textarea
                      rows={4}
                      value={importText}
                      onChange={(e) => setImportText(e.target.value)}
                      placeholder='{"schemaVersion":"1.0","kind":"api-ops-flow-theme","theme":{...}}'
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 p-2 font-mono text-[10.5px] text-slate-100 outline-none focus:border-indigo-500"
                    />
                    {importError && (
                      <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[10.5px] text-rose-300">
                        {importError}
                      </div>
                    )}
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setShowImportBox(false);
                          setImportError(null);
                        }}
                        className="rounded-lg border border-slate-700 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={!importText.trim()}
                        onClick={() => handleImportSubmit(importText)}
                        className="rounded-lg bg-indigo-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-40"
                      >
                        Import Theme
                      </button>
                    </div>
                  </div>
                )}
              </section>
            </div>

            {/* Footer */}
            <div className="flex items-center justify-between border-t border-slate-800 px-4 py-2.5">
              <button
                type="button"
                onClick={() => {
                  resetToDefault();
                  onNotify?.('Reset to default Slate Dark theme', 'info');
                }}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                <RotateCcw className="h-3 w-3" /> Reset Default
              </button>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="rounded-lg bg-slate-800 px-3 py-1 text-[11px] font-semibold text-slate-100 hover:bg-slate-700"
              >
                Done
              </button>
            </div>
          </aside>,
          document.body
        )}
    </>
  );
}
