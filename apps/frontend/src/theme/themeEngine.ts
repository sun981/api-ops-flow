import {
  DEFAULT_STORED_THEME_STATE,
  THEME_SNAPSHOT_STORAGE_KEY,
  THEME_STORAGE_KEY,
  findThemeById,
  parseStoredThemeState,
  resolveThemeTokens,
  type ResolvedThemeTokens,
  type StoredThemeState,
  type ThemeMode,
} from '@api-ops/shared';

interface ThemeSnapshotEntry {
  themeId: string;
  mode: ThemeMode;
  cssVars: Record<string, string>;
}

interface StoredThemeSnapshot {
  followSystem: boolean;
  active: ThemeSnapshotEntry;
  systemDark?: ThemeSnapshotEntry;
  systemLight?: ThemeSnapshotEntry;
}

export function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return true;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function loadStoredThemeState(): StoredThemeState {
  if (typeof window === 'undefined') return { ...DEFAULT_STORED_THEME_STATE };
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_STORED_THEME_STATE };
    return parseStoredThemeState(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_STORED_THEME_STATE };
  }
}

export function saveStoredThemeState(state: StoredThemeState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota / private mode errors
  }
}

function toSnapshotEntry(tokens: ResolvedThemeTokens): ThemeSnapshotEntry {
  return {
    themeId: tokens.theme.id,
    mode: tokens.mode,
    cssVars: tokens.cssVars,
  };
}

export function saveThemeBootSnapshot(
  state: StoredThemeState,
  activeTokens: ResolvedThemeTokens
): void {
  if (typeof window === 'undefined') return;
  try {
    const snapshot: StoredThemeSnapshot = {
      followSystem: state.followSystem,
      active: toSnapshotEntry(activeTokens),
    };
    if (state.followSystem) {
      const darkTheme = findThemeById(state.systemDarkThemeId, state.customThemes);
      const lightTheme = findThemeById(state.systemLightThemeId, state.customThemes);
      if (darkTheme) snapshot.systemDark = toSnapshotEntry(resolveThemeTokens(darkTheme));
      if (lightTheme) snapshot.systemLight = toSnapshotEntry(resolveThemeTokens(lightTheme));
    }
    window.localStorage.setItem(THEME_SNAPSHOT_STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // Ignore storage errors
  }
}

export function applyThemeToDocument(tokens: ResolvedThemeTokens): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.themeId = tokens.theme.id;
  root.dataset.themeMode = tokens.mode;
  root.classList.toggle('dark', tokens.mode === 'dark');
  root.classList.toggle('light', tokens.mode === 'light');
  root.style.colorScheme = tokens.mode;

  for (const [key, value] of Object.entries(tokens.cssVars)) {
    root.style.setProperty(key, value);
  }
}
