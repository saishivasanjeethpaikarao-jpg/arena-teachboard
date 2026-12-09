import type { CanvasPattern, UserPreferences } from '../types';

const PREFS_STORAGE_KEY = 'arena_tb_user_prefs_v1';

const DEFAULT_PREFS: UserPreferences = {
  defaultPattern: 'grid',
  defaultLayoutMode: 'continuous',
};

const VALID_PATTERNS: CanvasPattern[] = [
  'plain',
  'grid',
  'dots',
  'ruled',
  'graph',
  'blackboard',
];

export function loadUserPreferences(): UserPreferences {
  try {
    const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw);
    return {
      defaultPattern: VALID_PATTERNS.includes(parsed?.defaultPattern)
        ? parsed.defaultPattern
        : DEFAULT_PREFS.defaultPattern,
      defaultLayoutMode:
        parsed?.defaultLayoutMode === 'single' || parsed?.defaultLayoutMode === 'continuous'
          ? parsed.defaultLayoutMode
          : DEFAULT_PREFS.defaultLayoutMode,
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function saveUserPreferences(prefs: UserPreferences): UserPreferences {
  const sanitized: UserPreferences = {
    defaultPattern: VALID_PATTERNS.includes(prefs.defaultPattern)
      ? prefs.defaultPattern
      : DEFAULT_PREFS.defaultPattern,
    defaultLayoutMode:
      prefs.defaultLayoutMode === 'single' || prefs.defaultLayoutMode === 'continuous'
        ? prefs.defaultLayoutMode
        : DEFAULT_PREFS.defaultLayoutMode,
  };
  try {
    window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(sanitized));
  } catch {
    // Ignore storage quota errors in private browsing
  }
  return sanitized;
}
