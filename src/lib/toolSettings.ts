import type { StrokeTool } from '../types';

export interface ToolSettings {
  tool: 'pen' | 'highlighter' | 'eraser';
  color: string;
  recentColors: string[];
  penSize: number;
  markerSize: number;
  eraserSize: number;
  /** 0.1..1, applied to pen + marker strokes. */
  opacity: number;
}

export const DEFAULT_TOOL_SETTINGS: ToolSettings = {
  tool: 'pen',
  color: '#7E03FC',
  recentColors: [],
  penSize: 0.0048,
  markerSize: 0.026,
  eraserSize: 0.032,
  opacity: 1,
};

export const SIZE_RANGES = {
  penSize: { min: 0.002, max: 0.012, step: 0.0005 },
  markerSize: { min: 0.012, max: 0.05, step: 0.002 },
  eraserSize: { min: 0.012, max: 0.09, step: 0.002 },
} as const;

const HEX = /^#[0-9a-fA-F]{6}$/;
const clamp = (v: unknown, min: number, max: number, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v)
    ? Math.max(min, Math.min(max, v))
    : fallback;

/** Validate anything coming out of localStorage; never trust stored shape. */
export function sanitizeToolSettings(raw: unknown): ToolSettings {
  const d = DEFAULT_TOOL_SETTINGS;
  if (!raw || typeof raw !== 'object') return { ...d };
  const r = raw as Record<string, unknown>;
  const recent = Array.isArray(r.recentColors)
    ? r.recentColors
        .filter((c): c is string => typeof c === 'string' && HEX.test(c))
        .map((c) => c.toUpperCase())
        .filter((c, i, arr) => arr.indexOf(c) === i)
        .slice(0, 6)
    : [];
  return {
    tool:
      r.tool === 'highlighter' || r.tool === 'eraser' ? r.tool : 'pen',
    color:
      typeof r.color === 'string' && HEX.test(r.color)
        ? r.color.toUpperCase()
        : d.color,
    recentColors: recent,
    penSize: clamp(r.penSize, SIZE_RANGES.penSize.min, SIZE_RANGES.penSize.max, d.penSize),
    markerSize: clamp(
      r.markerSize,
      SIZE_RANGES.markerSize.min,
      SIZE_RANGES.markerSize.max,
      d.markerSize
    ),
    eraserSize: clamp(
      r.eraserSize,
      SIZE_RANGES.eraserSize.min,
      SIZE_RANGES.eraserSize.max,
      d.eraserSize
    ),
    opacity: clamp(r.opacity, 0.1, 1, d.opacity),
  };
}

export function withRecentColor(settings: ToolSettings, color: string): ToolSettings {
  if (!HEX.test(color)) return settings;
  const upper = color.toUpperCase();
  return {
    ...settings,
    color: upper,
    recentColors: [
      upper,
      ...settings.recentColors.filter((c) => c !== upper),
    ].slice(0, 6),
  };
}

export function sizeForTool(settings: ToolSettings, tool: StrokeTool): number {
  if (tool === 'highlighter') return settings.markerSize;
  if (tool === 'eraser') return settings.eraserSize;
  return settings.penSize;
}

const STORAGE_KEY = 'teachboard-tool-settings-v1';

export function loadToolSettings(): ToolSettings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return sanitizeToolSettings(raw ? JSON.parse(raw) : null);
  } catch {
    return { ...DEFAULT_TOOL_SETTINGS };
  }
}

export function saveToolSettings(settings: ToolSettings): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Private mode / storage full: settings simply won't persist.
  }
}
