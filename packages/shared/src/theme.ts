import { z } from 'zod';

// ============================================================================
// Theme Schema & Contracts (Shared between Frontend, Validation & Tests)
// ============================================================================

export const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export const HexColorSchema = z
  .string()
  .trim()
  .regex(HEX_COLOR_RE, 'Expected a 6-digit hex color like #6366f1')
  .transform((v) => v.toLowerCase());

export const ThemeModeSchema = z.enum(['dark', 'light']);
export type ThemeMode = z.infer<typeof ThemeModeSchema>;

export const NeutralToneSchema = z.enum([
  'slate',
  'zinc',
  'stone',
  'nord',
  'midnight',
  'custom',
]);
export type NeutralTone = z.infer<typeof NeutralToneSchema>;

export const CanvasGridStyleSchema = z.enum(['dots', 'lines', 'cross', 'none']);
export type CanvasGridStyle = z.infer<typeof CanvasGridStyleSchema>;

export const EditorThemeModeSchema = z.enum(['follow', 'dark', 'light']);
export type EditorThemeMode = z.infer<typeof EditorThemeModeSchema>;

export const ThemeConfigSchema = z.object({
  id: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(60),
  builtIn: z.boolean().optional(),
  mode: ThemeModeSchema,
  neutralTone: NeutralToneSchema,
  customNeutralHex: HexColorSchema.nullable().optional(),
  accentHex: HexColorSchema,
  canvasBgHex: HexColorSchema.nullable().optional(),
  canvasGrid: CanvasGridStyleSchema.default('dots'),
  editorMode: EditorThemeModeSchema.default('follow'),
});

export type ThemeConfig = z.infer<typeof ThemeConfigSchema>;

export const ThemeBundleSchema = z.object({
  schemaVersion: z.literal('1.0'),
  kind: z.literal('api-ops-flow-theme'),
  theme: ThemeConfigSchema.omit({ id: true, builtIn: true }).extend({
    id: z.string().trim().min(1).max(80).optional(),
  }),
});

export type ThemeBundle = z.infer<typeof ThemeBundleSchema>;

export const StoredThemeStateSchema = z.object({
  version: z.literal(1),
  followSystem: z.boolean().default(false),
  activeThemeId: z.string().trim().min(1).default('slate-dark'),
  systemDarkThemeId: z.string().trim().min(1).default('slate-dark'),
  systemLightThemeId: z.string().trim().min(1).default('clean-light'),
  customThemes: z.array(ThemeConfigSchema).max(50).default([]),
});

export type StoredThemeState = z.infer<typeof StoredThemeStateSchema>;

export const THEME_STORAGE_KEY = 'api_ops_flow_theme_v1';
export const THEME_SNAPSHOT_STORAGE_KEY = 'api_ops_flow_theme_snapshot_v1';

// ============================================================================
// Built-in Curated Presets (4 Dark + 2 Light)
// ============================================================================

export const BUILT_IN_THEMES: readonly ThemeConfig[] = [
  {
    id: 'slate-dark',
    name: 'Slate Dark',
    builtIn: true,
    mode: 'dark',
    neutralTone: 'slate',
    customNeutralHex: null,
    accentHex: '#6366f1',
    canvasBgHex: null,
    canvasGrid: 'dots',
    editorMode: 'follow',
  },
  {
    id: 'obsidian-zinc',
    name: 'Obsidian Zinc',
    builtIn: true,
    mode: 'dark',
    neutralTone: 'zinc',
    customNeutralHex: null,
    accentHex: '#3b82f6',
    canvasBgHex: null,
    canvasGrid: 'dots',
    editorMode: 'follow',
  },
  {
    id: 'nord-frost',
    name: 'Nord Frost',
    builtIn: true,
    mode: 'dark',
    neutralTone: 'nord',
    customNeutralHex: null,
    accentHex: '#38bdf8',
    canvasBgHex: null,
    canvasGrid: 'dots',
    editorMode: 'follow',
  },
  {
    id: 'midnight-violet',
    name: 'Midnight Violet',
    builtIn: true,
    mode: 'dark',
    neutralTone: 'midnight',
    customNeutralHex: null,
    accentHex: '#8b5cf6',
    canvasBgHex: null,
    canvasGrid: 'dots',
    editorMode: 'follow',
  },
  {
    id: 'clean-light',
    name: 'Clean Light',
    builtIn: true,
    mode: 'light',
    neutralTone: 'slate',
    customNeutralHex: null,
    accentHex: '#4f46e5',
    canvasBgHex: null,
    canvasGrid: 'dots',
    editorMode: 'follow',
  },
  {
    id: 'warm-paper',
    name: 'Warm Paper',
    builtIn: true,
    mode: 'light',
    neutralTone: 'stone',
    customNeutralHex: null,
    accentHex: '#0d9488',
    canvasBgHex: null,
    canvasGrid: 'dots',
    editorMode: 'follow',
  },
] as const;

export const ACCENT_SWATCHES: readonly { name: string; hex: string }[] = [
  { name: 'Indigo', hex: '#6366f1' },
  { name: 'Blue', hex: '#3b82f6' },
  { name: 'Sky', hex: '#0284c7' },
  { name: 'Teal', hex: '#0d9488' },
  { name: 'Violet', hex: '#8b5cf6' },
  { name: 'Fuchsia', hex: '#c026d3' },
  { name: 'Pink', hex: '#db2777' },
  { name: 'Orange', hex: '#ea580c' },
] as const;

export const DEFAULT_STORED_THEME_STATE: StoredThemeState = {
  version: 1,
  followSystem: false,
  activeThemeId: 'slate-dark',
  systemDarkThemeId: 'slate-dark',
  systemLightThemeId: 'clean-light',
  customThemes: [],
};

// ============================================================================
// Pure Color Math Helpers
// ============================================================================

export type ColorShade = 50 | 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900 | 950;
export type ColorScale = Record<ColorShade, string>;

export const COLOR_SHADES: readonly ColorShade[] = [
  50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950,
];

export function isValidHexColor(value: string): boolean {
  return HEX_COLOR_RE.test(value.trim());
}

export function normalizeHex(value: string, fallback = '#6366f1'): string {
  const trimmed = value.trim();
  if (HEX_COLOR_RE.test(trimmed)) return trimmed.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const [, r, g, b] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return fallback.toLowerCase();
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = normalizeHex(hex).slice(1);
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((c) => c.toString(16).padStart(2, '0'))
      .join('')
  );
}

export function hexToHsl(hex: string): [number, number, number] {
  const [r0, g0, b0] = hexToRgb(hex);
  const r = r0 / 255;
  const g = g0 / 255;
  const b = b0 / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      default:
        h = (r - g) / d + 4;
        break;
    }
    h *= 60;
  }

  return [h, s * 100, l * 100];
}

export function hslToHex(h: number, s: number, l: number): string {
  const hh = ((h % 360) + 360) % 360;
  const ss = Math.max(0, Math.min(100, s)) / 100;
  const ll = Math.max(0, Math.min(100, l)) / 100;

  const c = (1 - Math.abs(2 * ll - 1)) * ss;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = ll - c / 2;

  let r = 0;
  let g = 0;
  let b = 0;

  if (hh < 60) [r, g, b] = [c, x, 0];
  else if (hh < 120) [r, g, b] = [x, c, 0];
  else if (hh < 180) [r, g, b] = [0, c, x];
  else if (hh < 240) [r, g, b] = [0, x, c];
  else if (hh < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];

  return rgbToHex((r + m) * 255, (g + m) * 255, (b + m) * 255);
}

export function hexToRgba(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(3))})`;
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

// ============================================================================
// Hand-Tuned Neutral Palettes (Dark & Light Mapped to Tailwind --color-slate-*)
// ============================================================================

// In Dark Mode:  950 = darkest canvas, 900 = card/panel, 800 = subtle border/surface, 100/50 = brightest text
// In Light Mode: 950 = light canvas,   900 = crisp white card/panel, 800 = subtle divider/surface, 100/50 = darkest text

const DARK_NEUTRAL_SCALES: Record<Exclude<NeutralTone, 'custom'>, ColorScale> = {
  slate: {
    50: '#f8fafc',
    100: '#f1f5f9',
    200: '#e2e8f0',
    300: '#cbd5e1',
    400: '#94a3b8',
    500: '#64748b',
    600: '#475569',
    700: '#334155',
    800: '#1e293b',
    900: '#0f172a',
    950: '#020617',
  },
  zinc: {
    50: '#fafafa',
    100: '#f4f4f5',
    200: '#e4e4e7',
    300: '#d4d4d8',
    400: '#a1a1aa',
    500: '#71717a',
    600: '#52525b',
    700: '#3f3f46',
    800: '#27272a',
    900: '#141417',
    950: '#09090b',
  },
  stone: {
    50: '#fafaf9',
    100: '#f5f5f4',
    200: '#e7e5e4',
    300: '#d6d3d1',
    400: '#a8a29e',
    500: '#78716c',
    600: '#57534e',
    700: '#44403c',
    800: '#292524',
    900: '#1c1917',
    950: '#0c0a09',
  },
  nord: {
    50: '#eceff4',
    100: '#e5e9f0',
    200: '#d8dee9',
    300: '#c3cddc',
    400: '#96a5bc',
    500: '#70829d',
    600: '#56667f',
    700: '#434c5e',
    800: '#353d4d',
    900: '#272e3b',
    950: '#1b202b',
  },
  midnight: {
    50: '#f5f3ff',
    100: '#ede9fe',
    200: '#ddd6fe',
    300: '#c4b8e8',
    400: '#9b8ec4',
    500: '#71659b',
    600: '#524777',
    700: '#393059',
    800: '#251e3f',
    900: '#161129',
    950: '#0b0817',
  },
};

const LIGHT_NEUTRAL_SCALES: Record<Exclude<NeutralTone, 'custom'>, ColorScale> = {
  slate: {
    50: '#020617',
    100: '#0f172a',
    200: '#1e293b',
    300: '#334155',
    400: '#475569',
    500: '#64748b',
    600: '#94a3b8',
    700: '#cbd5e1',
    800: '#e2e8f0',
    900: '#ffffff',
    950: '#f1f5f9',
  },
  zinc: {
    50: '#09090b',
    100: '#18181b',
    200: '#27272a',
    300: '#3f3f46',
    400: '#52525b',
    500: '#71717a',
    600: '#a1a1aa',
    700: '#d4d4d8',
    800: '#e4e4e7',
    900: '#ffffff',
    950: '#f4f4f5',
  },
  stone: {
    50: '#1c1917',
    100: '#292524',
    200: '#3b3532',
    300: '#44403c',
    400: '#57534e',
    500: '#78716c',
    600: '#a8a29e',
    700: '#d6d3d1',
    800: '#e7e5e0',
    900: '#fcfbf9',
    950: '#f3f1ec',
  },
  nord: {
    50: '#1a202c',
    100: '#242b38',
    200: '#2e3440',
    300: '#3b4252',
    400: '#4c566a',
    500: '#64728a',
    600: '#8d9cb5',
    700: '#c5d0e0',
    800: '#dce3ee',
    900: '#f8fafd',
    950: '#edf1f7',
  },
  midnight: {
    50: '#130e24',
    100: '#1e1638',
    200: '#2c224d',
    300: '#3f3466',
    400: '#554980',
    500: '#6f6499',
    600: '#9c92c2',
    700: '#cfc8e6',
    800: '#e5e0f5',
    900: '#fcfbff',
    950: '#f3f0fc',
  },
};

/**
 * Generates an 11-step neutral scale tinted with `tintHex` while keeping
 * strict WCAG contrast hierarchy in both Dark and Light modes.
 */
export function generateCustomNeutralScale(tintHex: string, mode: ThemeMode): ColorScale {
  const [h, rawS] = hexToHsl(normalizeHex(tintHex, '#334155'));
  // Cap saturation so neutral surfaces remain comfortable & legible
  const sSurface = Math.min(rawS, 24);
  const sText = Math.min(rawS, 20);

  if (mode === 'dark') {
    return {
      50: hslToHex(h, Math.min(sText, 16), 97),
      100: hslToHex(h, Math.min(sText, 16), 94),
      200: hslToHex(h, Math.min(sText, 18), 88),
      300: hslToHex(h, Math.min(sText, 18), 79),
      400: hslToHex(h, sText, 64),
      500: hslToHex(h, sText, 48),
      600: hslToHex(h, sSurface, 36),
      700: hslToHex(h, sSurface, 26),
      800: hslToHex(h, sSurface, 18),
      900: hslToHex(h, sSurface, 11),
      950: hslToHex(h, Math.min(sSurface + 4, 28), 6),
    };
  }

  return {
    50: hslToHex(h, Math.min(sText, 24), 7),
    100: hslToHex(h, Math.min(sText, 24), 12),
    200: hslToHex(h, Math.min(sText, 22), 18),
    300: hslToHex(h, Math.min(sText, 20), 27),
    400: hslToHex(h, Math.min(sText, 18), 36),
    500: hslToHex(h, Math.min(sText, 16), 47),
    600: hslToHex(h, Math.min(sSurface, 18), 65),
    700: hslToHex(h, Math.min(sSurface, 20), 82),
    800: hslToHex(h, Math.min(sSurface, 20), 90),
    900: hslToHex(h, Math.min(sSurface, 14), 99),
    950: hslToHex(h, Math.min(sSurface, 22), 95),
  };
}

function ensureContrastL(
  h: number,
  s: number,
  initialL: number,
  againstHex: string,
  minRatio: number,
  direction: 'darker' | 'lighter'
): string {
  let l = initialL;
  let candidate = hslToHex(h, s, l);
  let guard = 0;
  while (contrastRatio(candidate, againstHex) < minRatio && guard < 40) {
    l = direction === 'darker' ? Math.max(8, l - 2) : Math.min(94, l + 2);
    candidate = hslToHex(h, s, l);
    guard += 1;
    if (l === 8 || l === 94) break;
  }
  return candidate;
}

/**
 * Generates an 11-step brand accent scale (`--color-indigo-*`) from a single
 * picked hex color, tuned for either Dark or Light mode legibility.
 *
 * Key invariant:
 * - Shade `600` (primary buttons with `text-white`) guarantees crisp white-text contrast
 *   even if the user picks bright yellow/lime/cyan from the color picker.
 * - Shade `500` powers borders, hover states, and `/15` tint badges.
 * - Shades `200`/`300`/`400` power badge/link text (WCAG AA contrast against dark or light panels).
 * - Shades `900`/`950` power subtle tinted boxes (deep dark on dark, soft pastel on light).
 */
export function generateAccentScale(accentHex: string, mode: ThemeMode): ColorScale {
  const [h, rawS, rawL] = hexToHsl(normalizeHex(accentHex, '#6366f1'));
  const s = Math.max(35, Math.min(92, rawS));
  // Clamp button base lightness so white text on bg-indigo-600 always stays legible
  const baseL = Math.max(36, Math.min(50, rawL));
  const button600 = ensureContrastL(h, s, Math.min(46, baseL), '#ffffff', 4.5, 'darker');
  const [, , btnL] = hexToHsl(button600);

  if (mode === 'dark') {
    return {
      50: hslToHex(h, Math.min(s, 85), 96),
      100: hslToHex(h, Math.min(s, 85), 92),
      200: ensureContrastL(h, Math.min(s, 85), 84, '#0f172a', 7.0, 'lighter'),
      300: ensureContrastL(h, Math.min(s, 88), 75, '#0f172a', 5.5, 'lighter'),
      400: ensureContrastL(h, Math.min(s, 90), 66, '#0f172a', 4.5, 'lighter'),
      500: hslToHex(h, s, Math.min(58, btnL + 8)),
      600: button600,
      700: hslToHex(h, s, Math.max(24, btnL - 8)),
      800: hslToHex(h, Math.min(s, 75), 25),
      900: hslToHex(h, Math.min(s, 70), 19),
      950: hslToHex(h, Math.min(s, 68), 13),
    };
  }

  return {
    50: ensureContrastL(h, Math.min(s, 78), 16, '#ffffff', 9.0, 'darker'),
    100: ensureContrastL(h, Math.min(s, 80), 22, '#ffffff', 7.5, 'darker'),
    200: ensureContrastL(h, Math.min(s, 82), 29, '#ffffff', 6.0, 'darker'),
    300: ensureContrastL(h, Math.min(s, 84), 36, '#ffffff', 4.8, 'darker'),
    400: ensureContrastL(h, Math.min(s, 86), 44, '#ffffff', 4.5, 'darker'),
    500: hslToHex(h, s, Math.min(54, btnL + 6)),
    600: button600,
    700: hslToHex(h, s, Math.max(24, btnL - 8)),
    800: hslToHex(h, Math.min(s, 70), 86),
    900: hslToHex(h, Math.min(s, 75), 92),
    950: hslToHex(h, Math.min(s, 80), 96),
  };
}

export function getNeutralScale(theme: ThemeConfig): ColorScale {
  if (theme.neutralTone === 'custom' && theme.customNeutralHex) {
    return generateCustomNeutralScale(theme.customNeutralHex, theme.mode);
  }
  const key = theme.neutralTone === 'custom' ? 'slate' : theme.neutralTone;
  return theme.mode === 'dark' ? DARK_NEUTRAL_SCALES[key] : LIGHT_NEUTRAL_SCALES[key];
}

// ============================================================================
// Resolved Runtime Tokens (CSS Variables + Canvas/Editor Adapters)
// ============================================================================

export interface ResolvedThemeTokens {
  theme: ThemeConfig;
  mode: ThemeMode;
  editorDark: boolean;
  neutralScale: ColorScale;
  accentScale: ColorScale;
  cssVars: Record<string, string>;
  canvas: {
    bg: string;
    gridDot: string;
    gridVariant: CanvasGridStyle;
    edgeDefault: string;
    edgeLabelBg: string;
    edgeLabelText: string;
    edgeDiffUnchanged: string;
    minimapMask: string;
  };
  editor: {
    dark: boolean;
    bg: string;
    gutterBg: string;
    border: string;
    text: string;
    mutedText: string;
    activeLine: string;
    selection: string;
    caret: string;
    tooltipBg: string;
    tooltipBorder: string;
    accent: string;
  };
}

export function resolveThemeTokens(theme: ThemeConfig): ResolvedThemeTokens {
  const mode = theme.mode;
  const neutralScale = getNeutralScale(theme);
  const accentScale = generateAccentScale(theme.accentHex, mode);

  const editorDark =
    theme.editorMode === 'dark'
      ? true
      : theme.editorMode === 'light'
        ? false
        : mode === 'dark';

  const canvasBg = theme.canvasBgHex
    ? normalizeHex(theme.canvasBgHex, neutralScale[950])
    : neutralScale[950];

  const isCanvasDark = relativeLuminance(canvasBg) < 0.25;
  const gridDot = isCanvasDark
    ? neutralScale[mode === 'dark' ? 800 : 300]
    : neutralScale[mode === 'light' ? 700 : 400];

  const edgeDefault = mode === 'dark' ? '#64748b' : '#64748b';
  const edgeDiffUnchanged = mode === 'dark' ? '#475569' : '#94a3b8';
  const edgeLabelBg = neutralScale[900];
  const edgeLabelText = neutralScale[300];
  const minimapMask =
    mode === 'dark' ? 'rgba(2, 6, 23, 0.72)' : 'rgba(241, 245, 249, 0.72)';

  // CodeMirror editor colors adapt cleanly to both editorDark and the active palette
  const editorBg = editorDark
    ? mode === 'dark'
      ? hslToHex(hexToHsl(neutralScale[950])[0], Math.min(hexToHsl(neutralScale[950])[1], 36), 8)
      : '#0f172a'
    : mode === 'light'
      ? neutralScale[950]
      : '#f8fafc';

  const editorGutterBg = editorDark
    ? mode === 'dark'
      ? neutralScale[900]
      : '#1e293b'
    : mode === 'light'
      ? neutralScale[800]
      : '#f1f5f9';

  const editorBorder = editorDark
    ? mode === 'dark'
      ? neutralScale[800]
      : '#334155'
    : mode === 'light'
      ? neutralScale[700]
      : '#cbd5e1';

  const editorText = editorDark ? '#e2e8f0' : '#0f172a';
  const editorMuted = editorDark ? '#64748b' : '#64748b';
  const editorTooltipBg = editorDark ? (mode === 'dark' ? neutralScale[900] : '#0f172a') : '#ffffff';
  const editorTooltipBorder = editorDark ? (mode === 'dark' ? neutralScale[700] : '#334155') : '#cbd5e1';
  const editorAccent = accentScale[editorDark ? 400 : 600];

  // Surface for read-only code blocks (MarkdownViewer, WikiPage, CodeEditorModal left pane)
  const surfaceCode =
    mode === 'dark'
      ? hslToHex(hexToHsl(neutralScale[950])[0], Math.min(hexToHsl(neutralScale[950])[1], 36), 7.5)
      : neutralScale[950];

  const modalBackdrop =
    mode === 'dark' ? hexToRgba(neutralScale[950], 0.84) : 'rgba(15, 23, 42, 0.48)';

  const cssVars: Record<string, string> = {};

  for (const shade of COLOR_SHADES) {
    cssVars[`--color-slate-${shade}`] = neutralScale[shade];
    cssVars[`--color-indigo-${shade}`] = accentScale[shade];
  }

  // React Flow & global chrome tokens
  cssVars['--rf-bg'] = canvasBg;
  cssVars['--rf-edge-default'] = edgeDefault;
  cssVars['--rf-edge-glow-hover'] = hexToRgba(accentScale[400], 0.55);
  cssVars['--rf-edge-glow-selected'] = hexToRgba(accentScale[400], 0.85);
  cssVars['--rf-handle-glow'] = hexToRgba(accentScale[400], 0.45);
  cssVars['--rf-edge-text'] = edgeLabelText;
  cssVars['--rf-edge-textbg'] = edgeLabelBg;
  cssVars['--rf-control-bg'] = neutralScale[900];
  cssVars['--rf-control-border'] = neutralScale[800];
  cssVars['--rf-control-hover'] = neutralScale[800];
  cssVars['--rf-control-icon'] = neutralScale[300];
  cssVars['--rf-minimap-bg'] = neutralScale[900];
  cssVars['--rf-minimap-border'] = neutralScale[800];

  // Scrollbars, modals & code surfaces
  cssVars['--scrollbar-thumb'] = neutralScale[700];
  cssVars['--scrollbar-thumb-hover'] = neutralScale[600];
  cssVars['--surface-code'] = surfaceCode;
  cssVars['--modal-backdrop'] = modalBackdrop;

  // CodeMirror surface tokens
  cssVars['--editor-bg'] = editorBg;
  cssVars['--editor-gutter-bg'] = editorGutterBg;
  cssVars['--editor-border'] = editorBorder;
  cssVars['--editor-text'] = editorText;
  cssVars['--editor-muted'] = editorMuted;
  cssVars['--editor-active-line'] = hexToRgba(accentScale[500], editorDark ? 0.1 : 0.08);
  cssVars['--editor-selection'] = hexToRgba(accentScale[500], editorDark ? 0.32 : 0.22);
  cssVars['--editor-caret'] = editorAccent;
  cssVars['--editor-tooltip-bg'] = editorTooltipBg;
  cssVars['--editor-tooltip-border'] = editorTooltipBorder;
  cssVars['--editor-accent'] = accentScale[600];

  return {
    theme,
    mode,
    editorDark,
    neutralScale,
    accentScale,
    cssVars,
    canvas: {
      bg: canvasBg,
      gridDot,
      gridVariant: theme.canvasGrid,
      edgeDefault,
      edgeLabelBg,
      edgeLabelText,
      edgeDiffUnchanged,
      minimapMask,
    },
    editor: {
      dark: editorDark,
      bg: editorBg,
      gutterBg: editorGutterBg,
      border: editorBorder,
      text: editorText,
      mutedText: editorMuted,
      activeLine: cssVars['--editor-active-line'],
      selection: cssVars['--editor-selection'],
      caret: editorAccent,
      tooltipBg: editorTooltipBg,
      tooltipBorder: editorTooltipBorder,
      accent: accentScale[600],
    },
  };
}

// ============================================================================
// State Resolution, Export & Import Helpers
// ============================================================================

export function getAllThemes(customThemes: readonly ThemeConfig[]): ThemeConfig[] {
  return [...BUILT_IN_THEMES, ...customThemes];
}

export function findThemeById(
  id: string,
  customThemes: readonly ThemeConfig[]
): ThemeConfig | undefined {
  return (
    BUILT_IN_THEMES.find((t) => t.id === id) ?? customThemes.find((t) => t.id === id)
  );
}

export function resolveActiveTheme(
  state: StoredThemeState,
  systemPrefersDark: boolean
): ThemeConfig {
  if (state.followSystem) {
    const targetId = systemPrefersDark
      ? state.systemDarkThemeId
      : state.systemLightThemeId;
    const found = findThemeById(targetId, state.customThemes);
    if (found) return found;
    return (
      BUILT_IN_THEMES.find((t) => t.mode === (systemPrefersDark ? 'dark' : 'light')) ??
      BUILT_IN_THEMES[0]
    );
  }
  return findThemeById(state.activeThemeId, state.customThemes) ?? BUILT_IN_THEMES[0];
}

export function parseStoredThemeState(raw: unknown): StoredThemeState {
  const parsed = StoredThemeStateSchema.safeParse(raw);
  if (!parsed.success) return { ...DEFAULT_STORED_THEME_STATE };
  const builtInIds = new Set(BUILT_IN_THEMES.map((t) => t.id));
  const sanitizedCustom = parsed.data.customThemes
    .filter((t) => !builtInIds.has(t.id))
    .map((t) => ({ ...t, builtIn: false }));
  return {
    ...parsed.data,
    customThemes: sanitizedCustom,
  };
}

export function exportThemeToBundle(theme: ThemeConfig): ThemeBundle {
  return {
    schemaVersion: '1.0',
    kind: 'api-ops-flow-theme',
    theme: {
      name: theme.name,
      mode: theme.mode,
      neutralTone: theme.neutralTone,
      customNeutralHex: theme.customNeutralHex ?? null,
      accentHex: theme.accentHex,
      canvasBgHex: theme.canvasBgHex ?? null,
      canvasGrid: theme.canvasGrid,
      editorMode: theme.editorMode,
    },
  };
}

export function parseImportedThemeBundle(
  jsonText: string,
  newId: string
): { ok: true; theme: ThemeConfig } | { ok: false; error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch {
    return { ok: false, error: 'Invalid JSON syntax.' };
  }

  const parsed = ThemeBundleSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const where = first?.path?.length ? `${first.path.join('.')}: ` : '';
    return {
      ok: false,
      error: `Invalid theme file (${where}${first?.message ?? 'schema mismatch'}).`,
    };
  }

  return {
    ok: true,
    theme: {
      ...parsed.data.theme,
      id: newId,
      builtIn: false,
    },
  };
}
