import { useSyncExternalStore } from 'react';
import { emit, listen } from '@tauri-apps/api/event';
import { THEME_TOKEN_KEYS, type ThemeTokens } from './tokens';
import { BUILTIN_PRESETS, darkTokens, type ThemePreset, type ThemeScheme } from './presets';
import { isTauri } from '../ipc/commands';
import { loadSettings, type AppSettings } from '../ipc/settings';

export interface ResolvedTheme {
  tokens: ThemeTokens;
  scheme: ThemeScheme;
}

export interface ThemeSelection {
  themeId: string;
  themeOverrides: Partial<ThemeTokens>;
  customThemes: ThemePreset[];
}

let current: ThemeTokens = darkTokens;
const listeners = new Set<() => void>();

/** 当前生效主题（供 Canvas 等 JS 侧直接读取） */
export function getTheme(): ThemeTokens {
  return current;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** 应用主题：写入 CSS 变量、标记明暗、通知订阅者重渲染 */
export function applyTheme(resolved: ResolvedTheme): void {
  current = resolved.tokens;
  const root = document.documentElement;
  for (const key of THEME_TOKEN_KEYS) root.style.setProperty(`--${key}`, resolved.tokens[key]);
  root.dataset.theme = resolved.scheme;
  root.style.colorScheme = resolved.scheme;
  listeners.forEach((l) => l());
}

/** 订阅主题变化：主题切换时触发组件重渲染（进而重绘 Canvas） */
export function useTheme(): ThemeTokens {
  return useSyncExternalStore(subscribe, getTheme);
}

export function findPreset(themeId: string, customThemes: ThemePreset[]): ThemePreset {
  return (
    BUILTIN_PRESETS.find((p) => p.id === themeId)
    ?? customThemes.find((p) => p.id === themeId)
    ?? BUILTIN_PRESETS[0]
  );
}

/** 合并预设与用户覆盖，得到生效主题 */
export function resolveTheme(sel: ThemeSelection): ResolvedTheme {
  const preset = findPreset(sel.themeId, sel.customThemes);
  return { tokens: { ...preset.tokens, ...sel.themeOverrides }, scheme: preset.scheme };
}

export function resolveFromSettings(settings: AppSettings): ResolvedTheme {
  return resolveTheme(settings);
}

/** 主题变更广播载荷（主窗口 → 全部子窗口） */
export type ThemeChangedPayload = ResolvedTheme;

export const THEME_CHANGED_EVENT = 'theme://changed';

/** 主窗口广播主题变更到全部窗口（含子窗口，主窗口自身本地已应用故不监听） */
export async function emitThemeChanged(theme: ResolvedTheme): Promise<void> {
  if (isTauri()) await emit(THEME_CHANGED_EVENT, theme);
}

/** 子窗口入口调用：先应用默认暗色兜底，再读取设置，并订阅主题变更广播 */
export function bootstrapTheme(): void {
  applyTheme({ tokens: darkTokens, scheme: 'dark' });
  if (!isTauri()) return;
  void listen<ThemeChangedPayload>(THEME_CHANGED_EVENT, (event) => applyTheme(event.payload));
  void loadSettings()
    .then((settings) => { if (settings) applyTheme(resolveFromSettings(settings)); })
    .catch(() => { /* 设置读取失败则保持暗色默认 */ });
}
