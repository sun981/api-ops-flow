import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  BUILT_IN_THEMES,
  DEFAULT_STORED_THEME_STATE,
  exportThemeToBundle,
  findThemeById,
  getAllThemes,
  parseImportedThemeBundle,
  resolveActiveTheme,
  resolveThemeTokens,
  type ResolvedThemeTokens,
  type StoredThemeState,
  type ThemeConfig,
} from '@api-ops/shared';
import {
  applyThemeToDocument,
  getSystemPrefersDark,
  loadStoredThemeState,
  saveStoredThemeState,
  saveThemeBootSnapshot,
} from './themeEngine';

export interface ThemeContextValue {
  state: StoredThemeState;
  builtInThemes: readonly ThemeConfig[];
  customThemes: readonly ThemeConfig[];
  allThemes: ThemeConfig[];
  activeTheme: ThemeConfig;
  tokens: ResolvedThemeTokens;
  followSystem: boolean;
  systemPrefersDark: boolean;
  /** Select any built-in or custom theme by ID (turns off followSystem). */
  selectTheme: (themeId: string) => void;
  /** Enable or disable Auto (follow OS dark/light preference). */
  setFollowSystem: (follow: boolean) => void;
  /** Pick which dark/light theme Auto mode uses for each OS preference. */
  setSystemPair: (darkThemeId: string, lightThemeId: string) => void;
  /** Duplicate an existing theme (or current active theme) as a new editable custom theme and activate it. */
  createCustomTheme: (baseTheme?: ThemeConfig, customName?: string) => ThemeConfig;
  /** Update fields of an existing custom theme. If called on a built-in theme, auto-clones into a custom theme first. */
  updateThemeDraft: (
    patch: Partial<Omit<ThemeConfig, 'id' | 'builtIn'>>
  ) => ThemeConfig;
  /** Rename a custom theme. */
  renameCustomTheme: (id: string, name: string) => void;
  /** Delete a custom theme (falls back to Slate Dark if active). */
  deleteCustomTheme: (id: string) => void;
  /** Reset theme preferences to factory default (Slate Dark). */
  resetToDefault: () => void;
  /** Export a theme as a JSON string. */
  exportThemeJson: (theme?: ThemeConfig) => string;
  /** Import a theme bundle JSON string as a new custom theme and activate it. */
  importThemeJson: (
    jsonText: string
  ) => { ok: true; theme: ThemeConfig } | { ok: false; error: string };
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function makeCustomThemeId(): string {
  return `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function makeUniqueCustomName(baseName: string, existing: readonly ThemeConfig[]): string {
  const existingNames = new Set(existing.map((t) => t.name.toLowerCase()));
  const trimmed = baseName.trim() || 'Custom Theme';
  if (!existingNames.has(trimmed.toLowerCase())) return trimmed;
  let i = 2;
  while (existingNames.has(`${trimmed} ${i}`.toLowerCase())) i += 1;
  return `${trimmed} ${i}`;
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<StoredThemeState>(() => loadStoredThemeState());
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() => getSystemPrefersDark());

  // Listen to OS dark/light preference changes
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (e: MediaQueryListEvent) => setSystemPrefersDark(e.matches);
    setSystemPrefersDark(mq.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  const allThemes = useMemo(() => getAllThemes(state.customThemes), [state.customThemes]);

  const activeTheme = useMemo(
    () => resolveActiveTheme(state, systemPrefersDark),
    [state, systemPrefersDark]
  );

  const tokens = useMemo(() => resolveThemeTokens(activeTheme), [activeTheme]);

  // Apply CSS vars to <html> and persist state + fast boot snapshot
  useEffect(() => {
    applyThemeToDocument(tokens);
    saveStoredThemeState(state);
    saveThemeBootSnapshot(state, tokens);
  }, [state, tokens]);

  const selectTheme = useCallback((themeId: string) => {
    setState((prev) => {
      const target = findThemeById(themeId, prev.customThemes);
      if (!target) return prev;
      return {
        ...prev,
        followSystem: false,
        activeThemeId: target.id,
      };
    });
  }, []);

  const setFollowSystem = useCallback((follow: boolean) => {
    setState((prev) => ({
      ...prev,
      followSystem: follow,
    }));
  }, []);

  const setSystemPair = useCallback((darkThemeId: string, lightThemeId: string) => {
    setState((prev) => ({
      ...prev,
      systemDarkThemeId: findThemeById(darkThemeId, prev.customThemes)?.id ?? prev.systemDarkThemeId,
      systemLightThemeId:
        findThemeById(lightThemeId, prev.customThemes)?.id ?? prev.systemLightThemeId,
    }));
  }, []);

  const createCustomTheme = useCallback(
    (baseTheme?: ThemeConfig, customName?: string): ThemeConfig => {
      const source = baseTheme ?? activeTheme;
      const newTheme: ThemeConfig = {
        ...source,
        id: makeCustomThemeId(),
        name: makeUniqueCustomName(
          customName ?? (source.builtIn ? `${source.name} Custom` : `${source.name} Copy`),
          allThemes
        ),
        builtIn: false,
      };
      setState((prev) => ({
        ...prev,
        followSystem: false,
        activeThemeId: newTheme.id,
        customThemes: [...prev.customThemes, newTheme],
      }));
      return newTheme;
    },
    [activeTheme, allThemes]
  );

  const updateThemeDraft = useCallback(
    (patch: Partial<Omit<ThemeConfig, 'id' | 'builtIn'>>): ThemeConfig => {
      let resultTheme: ThemeConfig = { ...activeTheme, ...patch };
      setState((prev) => {
        const current = resolveActiveTheme(prev, systemPrefersDark);
        if (current.builtIn) {
          // Auto-fork built-in preset into a new custom theme on first edit
          const forked: ThemeConfig = {
            ...current,
            ...patch,
            id: makeCustomThemeId(),
            name: makeUniqueCustomName(`${current.name} Custom`, getAllThemes(prev.customThemes)),
            builtIn: false,
          };
          resultTheme = forked;
          return {
            ...prev,
            followSystem: false,
            activeThemeId: forked.id,
            customThemes: [...prev.customThemes, forked],
          };
        }

        const updated: ThemeConfig = { ...current, ...patch, builtIn: false };
        resultTheme = updated;
        return {
          ...prev,
          followSystem: false,
          activeThemeId: updated.id,
          customThemes: prev.customThemes.map((t) => (t.id === updated.id ? updated : t)),
        };
      });
      return resultTheme;
    },
    [activeTheme, systemPrefersDark]
  );

  const renameCustomTheme = useCallback((id: string, name: string) => {
    const cleaned = name.trim().slice(0, 60);
    if (!cleaned) return;
    setState((prev) => ({
      ...prev,
      customThemes: prev.customThemes.map((t) => (t.id === id ? { ...t, name: cleaned } : t)),
    }));
  }, []);

  const deleteCustomTheme = useCallback((id: string) => {
    setState((prev) => {
      const nextCustom = prev.customThemes.filter((t) => t.id !== id);
      const nextActiveId = prev.activeThemeId === id ? 'slate-dark' : prev.activeThemeId;
      const nextSysDark =
        prev.systemDarkThemeId === id ? 'slate-dark' : prev.systemDarkThemeId;
      const nextSysLight =
        prev.systemLightThemeId === id ? 'clean-light' : prev.systemLightThemeId;
      return {
        ...prev,
        activeThemeId: nextActiveId,
        systemDarkThemeId: nextSysDark,
        systemLightThemeId: nextSysLight,
        customThemes: nextCustom,
      };
    });
  }, []);

  const resetToDefault = useCallback(() => {
    setState((prev) => ({
      ...DEFAULT_STORED_THEME_STATE,
      customThemes: prev.customThemes,
    }));
  }, []);

  const exportThemeJson = useCallback(
    (theme?: ThemeConfig): string => {
      const target = theme ?? activeTheme;
      return JSON.stringify(exportThemeToBundle(target), null, 2);
    },
    [activeTheme]
  );

  const importThemeJson = useCallback(
    (jsonText: string): { ok: true; theme: ThemeConfig } | { ok: false; error: string } => {
      const res = parseImportedThemeBundle(jsonText, makeCustomThemeId());
      if (!res.ok) return res;
      const imported: ThemeConfig = {
        ...res.theme,
        name: makeUniqueCustomName(res.theme.name, allThemes),
      };
      setState((prev) => ({
        ...prev,
        followSystem: false,
        activeThemeId: imported.id,
        customThemes: [...prev.customThemes, imported],
      }));
      return { ok: true, theme: imported };
    },
    [allThemes]
  );

  const value = useMemo<ThemeContextValue>(
    () => ({
      state,
      builtInThemes: BUILT_IN_THEMES,
      customThemes: state.customThemes,
      allThemes,
      activeTheme,
      tokens,
      followSystem: state.followSystem,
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
    }),
    [
      state,
      allThemes,
      activeTheme,
      tokens,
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
    ]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error('useTheme must be used inside <ThemeProvider>');
  }
  return ctx;
}
