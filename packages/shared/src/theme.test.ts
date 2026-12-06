import { describe, expect, it } from 'vitest';
import {
  BUILT_IN_THEMES,
  COLOR_SHADES,
  DEFAULT_STORED_THEME_STATE,
  ThemeConfigSchema,
  contrastRatio,
  exportThemeToBundle,
  generateAccentScale,
  generateCustomNeutralScale,
  isValidHexColor,
  parseImportedThemeBundle,
  parseStoredThemeState,
  resolveActiveTheme,
  resolveThemeTokens,
  type ThemeConfig,
} from './theme.js';

describe('theme presets & schema', () => {
  it('validates all 6 built-in presets (4 dark + 2 light)', () => {
    expect(BUILT_IN_THEMES).toHaveLength(6);
    const darkCount = BUILT_IN_THEMES.filter((t) => t.mode === 'dark').length;
    const lightCount = BUILT_IN_THEMES.filter((t) => t.mode === 'light').length;
    expect(darkCount).toBe(4);
    expect(lightCount).toBe(2);

    for (const preset of BUILT_IN_THEMES) {
      const parsed = ThemeConfigSchema.safeParse(preset);
      expect(parsed.success).toBe(true);
      expect(isValidHexColor(preset.accentHex)).toBe(true);
    }
  });

  it('maintains strong WCAG contrast across every built-in preset and custom neutral tint', () => {
    const customSamples: ThemeConfig[] = [
      {
        id: 'custom-teal-dark',
        name: 'Custom Teal Dark',
        mode: 'dark',
        neutralTone: 'custom',
        customNeutralHex: '#0d9488',
        accentHex: '#14b8a6',
        canvasBgHex: null,
        canvasGrid: 'lines',
        editorMode: 'follow',
      },
      {
        id: 'custom-rose-light',
        name: 'Custom Rose Light',
        mode: 'light',
        neutralTone: 'custom',
        customNeutralHex: '#e11d48',
        accentHex: '#be123c',
        canvasBgHex: null,
        canvasGrid: 'cross',
        editorMode: 'follow',
      },
    ];

    for (const theme of [...BUILT_IN_THEMES, ...customSamples]) {
      const tokens = resolveThemeTokens(theme);
      // Primary text (slate-100) vs panel surface (slate-900) must exceed 10:1
      expect(contrastRatio(tokens.neutralScale[100], tokens.neutralScale[900])).toBeGreaterThan(10);
      // Muted text (slate-400) vs panel surface (slate-900) must meet WCAG AA (>= 4.5:1)
      expect(contrastRatio(tokens.neutralScale[400], tokens.neutralScale[900])).toBeGreaterThanOrEqual(4.5);
      // Every Tailwind neutral & indigo shade variable is emitted as valid hex
      for (const shade of COLOR_SHADES) {
        expect(isValidHexColor(tokens.cssVars[`--color-slate-${shade}`])).toBe(true);
        expect(isValidHexColor(tokens.cssVars[`--color-indigo-${shade}`])).toBe(true);
      }
    }
  });

  it('clamps custom neutral & bright accent scales for legibility', () => {
    const brightAccentDark = generateAccentScale('#fde047', 'dark');
    const brightAccentLight = generateAccentScale('#fde047', 'light');
    expect(isValidHexColor(brightAccentDark[600])).toBe(true);
    expect(isValidHexColor(brightAccentLight[600])).toBe(true);
    // Light mode accent text shade 300 should contrast well on pure white
    expect(contrastRatio(brightAccentLight[300], '#ffffff')).toBeGreaterThan(4.5);

    const customLight = generateCustomNeutralScale('#ff00ff', 'light');
    expect(contrastRatio(customLight[100], customLight[900])).toBeGreaterThan(10);
  });
});

describe('editor mode & system auto resolution', () => {
  it('supports follow, always dark, and always light CodeMirror modes', () => {
    const lightPreset = BUILT_IN_THEMES.find((t) => t.id === 'clean-light')!;
    const darkPreset = BUILT_IN_THEMES.find((t) => t.id === 'slate-dark')!;

    expect(resolveThemeTokens({ ...lightPreset, editorMode: 'follow' }).editorDark).toBe(false);
    expect(resolveThemeTokens({ ...lightPreset, editorMode: 'dark' }).editorDark).toBe(true);
    expect(resolveThemeTokens({ ...darkPreset, editorMode: 'follow' }).editorDark).toBe(true);
    expect(resolveThemeTokens({ ...darkPreset, editorMode: 'light' }).editorDark).toBe(false);
  });

  it('resolves OS preference when followSystem is enabled and falls back safely', () => {
    const state = {
      ...DEFAULT_STORED_THEME_STATE,
      followSystem: true,
      systemDarkThemeId: 'nord-frost',
      systemLightThemeId: 'warm-paper',
    };
    expect(resolveActiveTheme(state, true).id).toBe('nord-frost');
    expect(resolveActiveTheme(state, false).id).toBe('warm-paper');

    // Missing custom ID falls back to default Slate Dark
    const brokenState = {
      ...DEFAULT_STORED_THEME_STATE,
      followSystem: false,
      activeThemeId: 'deleted-custom-id',
    };
    expect(resolveActiveTheme(brokenState, true).id).toBe('slate-dark');
  });
});

describe('export / import & CSS injection validation', () => {
  it('round-trips a custom theme bundle cleanly', () => {
    const custom: ThemeConfig = {
      id: 'custom-1',
      name: 'Studio Teal',
      builtIn: false,
      mode: 'light',
      neutralTone: 'custom',
      customNeutralHex: '#0f766e',
      accentHex: '#0d9488',
      canvasBgHex: '#f0fdfa',
      canvasGrid: 'lines',
      editorMode: 'dark',
    };

    const bundleJson = JSON.stringify(exportThemeToBundle(custom));
    const imported = parseImportedThemeBundle(bundleJson, 'custom-2');
    expect(imported.ok).toBe(true);
    if (imported.ok) {
      expect(imported.theme.id).toBe('custom-2');
      expect(imported.theme.builtIn).toBe(false);
      expect(imported.theme.name).toBe('Studio Teal');
      expect(imported.theme.accentHex).toBe('#0d9488');
      expect(imported.theme.canvasBgHex).toBe('#f0fdfa');
      expect(imported.theme.canvasGrid).toBe('lines');
      expect(imported.theme.editorMode).toBe('dark');
    }
  });

  it('rejects invalid JSON, wrong schema kind, and CSS injection payloads', () => {
    expect(parseImportedThemeBundle('{not-json', 'x').ok).toBe(false);

    const wrongKind = JSON.stringify({
      schemaVersion: '1.0',
      kind: 'other-app',
      theme: { name: 'Bad', mode: 'dark', neutralTone: 'slate', accentHex: '#6366f1' },
    });
    expect(parseImportedThemeBundle(wrongKind, 'x').ok).toBe(false);

    const cssInjection = JSON.stringify({
      schemaVersion: '1.0',
      kind: 'api-ops-flow-theme',
      theme: {
        name: 'Inject',
        mode: 'dark',
        neutralTone: 'slate',
        accentHex: '#6366f1; background: url(https://evil.example)',
        canvasGrid: 'dots',
        editorMode: 'follow',
      },
    });
    expect(parseImportedThemeBundle(cssInjection, 'x').ok).toBe(false);
  });

  it('sanitizes stored theme state against corrupt values and built-in ID spoofing', () => {
    expect(parseStoredThemeState(null)).toEqual(DEFAULT_STORED_THEME_STATE);
    const spoofed = parseStoredThemeState({
      version: 1,
      followSystem: false,
      activeThemeId: 'slate-dark',
      systemDarkThemeId: 'slate-dark',
      systemLightThemeId: 'clean-light',
      customThemes: [
        {
          id: 'slate-dark', // collides with built-in preset
          name: 'Spoofed',
          mode: 'light',
          neutralTone: 'slate',
          accentHex: '#000000',
          canvasGrid: 'dots',
          editorMode: 'follow',
        },
        {
          id: 'custom-ok',
          name: 'Valid Custom',
          mode: 'dark',
          neutralTone: 'zinc',
          accentHex: '#3b82f6',
          canvasGrid: 'none',
          editorMode: 'dark',
        },
      ],
    });
    expect(spoofed.customThemes).toHaveLength(1);
    expect(spoofed.customThemes[0].id).toBe('custom-ok');
  });
});
