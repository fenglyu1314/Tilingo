import { DEFAULT_AUTO_SAVE_SECONDS, autoSaveSecondsOrDefault } from '../model/recovery';
export { MAX_AUTO_SAVE_SECONDS } from '../model/recovery';
import { invoke } from '@tauri-apps/api/core';
import type { RGBA } from '../types';
import { isTauri } from './commands';
import type { ThemePreset, ThemeScheme } from '../theme/presets';
import { THEME_TOKEN_KEYS, type ThemeTokens } from '../theme/tokens';

/** 棋盘格背景可选的单格边长（文档像素） */
export const CHECKER_SIZES = [1, 2, 4, 8, 16] as const;
export type CheckerSize = (typeof CHECKER_SIZES)[number];

/** 应用设置（D-027 / D-028 / D-029）：主窗口为权威，持久化为 app_config_dir()/settings.json 的 JSON 文件 */
export interface AppSettings {
  version: 2;
  /** 当前激活的预设 id（内置或用户自定义） */
  themeId: string;
  /** 对当前预设的未保存覆盖（仅主色 token） */
  themeOverrides: Partial<ThemeTokens>;
  /** 用户保存的自定义预设 */
  customThemes: ThemePreset[];
  /** 撤销历史上限（条） */
  undoDepth: number;
  autoSaveSeconds: number;
  /** 默认新建画布尺寸（像素） */
  defaultCanvasWidth: number;
  defaultCanvasHeight: number;
  /** 棋盘格背景单格边长（文档像素，视口背景按 100% 缩放等价换算） */
  checkerSize: CheckerSize;
  /** 网格辅助线间距（像素，0 关闭），全局生效 */
  gridSize: number;
  /** 网格线颜色（CSS 颜色字符串），独立于主题预设 */
  gridColor: string;
}

export const DEFAULT_UNDO_DEPTH = 100;
export const DEFAULT_CANVAS_SIZE = 512;
export const DEFAULT_CHECKER_SIZE: CheckerSize = 16;
export const DEFAULT_GRID_SIZE = 32;
export const DEFAULT_GRID_COLOR = '#00FFFFFF';

export const DEFAULT_SETTINGS: AppSettings = {
  version: 2,
  themeId: 'dark',
  themeOverrides: {},
  customThemes: [],
  undoDepth: DEFAULT_UNDO_DEPTH,
  autoSaveSeconds: DEFAULT_AUTO_SAVE_SECONDS,
  defaultCanvasWidth: DEFAULT_CANVAS_SIZE,
  defaultCanvasHeight: DEFAULT_CANVAS_SIZE,
  checkerSize: DEFAULT_CHECKER_SIZE,
  gridSize: DEFAULT_GRID_SIZE,
  gridColor: DEFAULT_GRID_COLOR,
};

const isRgba = (v: unknown): v is RGBA =>
  Array.isArray(v) && v.length === 4 && v.every((n) => typeof n === 'number' && Number.isFinite(n));

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** 数值型设置项：非整数或越界时回退默认值 */
const clampInt = (v: unknown, min: number, max: number, def: number): number =>
  typeof v === 'number' && Number.isFinite(v) && Number.isInteger(v) ? Math.max(min, Math.min(max, v)) : def;

const clampRgba = (v: unknown, def: RGBA): RGBA =>
  isRgba(v) ? v.map((n) => Math.max(0, Math.min(255, Math.round(n)))) as RGBA : def;

/** 棋盘格尺寸只接受下拉菜单提供的候选值，其他值回退默认 */
const sanitizeCheckerSize = (v: unknown): CheckerSize =>
  typeof v === 'number' && (CHECKER_SIZES as readonly number[]).includes(v) ? v as CheckerSize : DEFAULT_CHECKER_SIZE;

/** 网格线颜色必须是 CSS 可解析的颜色字符串（拾色器写 #RRGGBBAA，预设写 rgba()） */
const sanitizeGridColor = (v: unknown, def: string): string =>
  typeof v === 'string' &&
  (/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v) ||
   /^rgba?\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*(?:,\s*[\d.]+\s*)?\)$/.test(v))
    ? v : def;

const rgbaToCss = (c: RGBA): string =>
  `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${(c[3] / 255).toFixed(3)})`;

/** 只保留合法 token 键，且值必须为字符串 */
function sanitizeTokens(raw: unknown): Partial<ThemeTokens> {
  const out: Partial<ThemeTokens> = {};
  if (!isObj(raw)) return out;
  for (const key of THEME_TOKEN_KEYS) {
    const v = raw[key];
    if (typeof v === 'string') out[key] = v;
  }
  return out;
}

function sanitizeCustomThemes(raw: unknown): ThemePreset[] {
  if (!Array.isArray(raw)) return [];
  const out: ThemePreset[] = [];
  for (const item of raw) {
    if (!isObj(item)) continue;
    const o = item as Record<string, unknown>;
    if (typeof o.id !== 'string' || typeof o.name !== 'string') continue;
    const tokens = sanitizeTokens(o.tokens);
    // 要求 token 完整，缺字段的预设跳过，避免渲染时出现 undefined 颜色
    if (THEME_TOKEN_KEYS.some((k) => typeof tokens[k] !== 'string')) continue;
    const scheme: ThemeScheme = o.scheme === 'light' ? 'light' : 'dark';
    out.push({ id: o.id, name: o.name, builtin: false, scheme, tokens: tokens as ThemeTokens });
  }
  return out;
}

/** 校验并规整设置；版本不符或缺少关键字段时返回 null，由调用方回退默认设置 */
export function parseSettings(text: string): AppSettings | null {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!isObj(raw)) return null;
  const o = raw as Record<string, unknown>;

  // v1 迁移（D-029）：canvasBackground 并入主题 token canvas-bg 作为用户覆盖
  if (o.version === 1) {
    const canvasBg = clampRgba(o.canvasBackground, [51, 51, 51, 255]);
    return {
      version: 2,
      themeId: 'dark',
      autoSaveSeconds: DEFAULT_AUTO_SAVE_SECONDS,
      themeOverrides: { 'canvas-bg': rgbaToCss(canvasBg) },
      customThemes: [],
      undoDepth: clampInt(o.undoDepth, 10, 1000, DEFAULT_UNDO_DEPTH),
      defaultCanvasWidth: clampInt(o.defaultCanvasWidth, 1, 8192, DEFAULT_CANVAS_SIZE),
      defaultCanvasHeight: clampInt(o.defaultCanvasHeight, 1, 8192, DEFAULT_CANVAS_SIZE),
      checkerSize: DEFAULT_CHECKER_SIZE,
      gridSize: DEFAULT_GRID_SIZE,
      gridColor: DEFAULT_GRID_COLOR,
    };
  }

  if (o.version !== 2 || typeof o.themeId !== 'string') return null;
  // 网格线颜色原为主题覆盖（D-029），迁移为独立设置后不再随主题预设变化
  const themeOverrides = sanitizeTokens(o.themeOverrides);
  const legacyGridColor = themeOverrides['grid-line'];
  delete themeOverrides['grid-line'];
  return {
    version: 2,
    themeId: o.themeId,
    autoSaveSeconds: autoSaveSecondsOrDefault(o.autoSaveSeconds),
    themeOverrides,
    customThemes: sanitizeCustomThemes(o.customThemes),
    undoDepth: clampInt(o.undoDepth, 10, 1000, DEFAULT_UNDO_DEPTH),
    defaultCanvasWidth: clampInt(o.defaultCanvasWidth, 1, 8192, DEFAULT_CANVAS_SIZE),
    defaultCanvasHeight: clampInt(o.defaultCanvasHeight, 1, 8192, DEFAULT_CANVAS_SIZE),
    checkerSize: sanitizeCheckerSize(o.checkerSize),
    gridSize: clampInt(o.gridSize, 0, 512, DEFAULT_GRID_SIZE),
    gridColor: sanitizeGridColor(o.gridColor, sanitizeGridColor(legacyGridColor, DEFAULT_GRID_COLOR)),
  };
}

export async function loadSettings(): Promise<AppSettings | null> {
  if (!isTauri()) return null;
  const text = await invoke<string | null>('load_settings');
  return text ? parseSettings(text) : null;
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  if (isTauri()) await invoke<void>('save_settings', { content: JSON.stringify(settings, null, 2) });
}
