import type { ThemeTokens } from './tokens';

export type ThemeScheme = 'dark' | 'light';

export interface ThemePreset {
  id: string;
  name: string;
  builtin: boolean;
  scheme: ThemeScheme;
  tokens: ThemeTokens;
}

/** 暗色主题：深蓝灰底 + 琥珀金强调（与主题系统落地前的视觉一致） */
export const darkTokens: ThemeTokens = {
  // 背景与表面
  bg: '#16181e',
  'bg-bar': '#1a1d24',
  'bg-bar-alt': '#1d2028',
  'bg-rail': '#1b1e26',
  'bg-inset': '#171a21',
  'bg-dock': '#121419',
  'bg-titlebar': '#15171c',
  surface: '#20232a',
  'surface-active': '#2d3340',
  'surface-raised': '#232730',
  'bg-ruler': '#1c1f27',
  control: '#2a2e38',
  overlay: 'rgba(35, 39, 48, 0.92)',
  // 边框
  border: '#30343d',
  'border-strong': '#3d434f',
  'border-titlebar': '#3a404c',
  // 文字
  text: '#e3e6ec',
  'text-muted': '#8e98ac',
  'text-faint': '#6f788a',
  'text-subtle': '#b7c2d6',
  'text-on-accent': '#17191f',
  // 交互
  hover: '#343a46',
  'hover-soft': '#2c313c',
  // 语义
  accent: '#e0a63c',
  'accent-hover': '#f0bc5e',
  'accent-bg': '#3a3324',
  select: '#5d9fd8',
  'focus-ring': '#5b9cff',
  danger: '#ff8a80',
  'danger-strong': '#c4453c',
  'transform-box': '#46a8ff',
  // 画布 / 编辑器
  'canvas-bg': '#15171d',
  'checker-a': '#181b22',
  'checker-b': '#20242d',
  'grid-line': 'rgba(255,255,255,0.07)',
  'ruler-tick': '#424958',
  'ruler-tick-major': '#6d7688',
  'brush-hover': 'rgba(255,255,255,0.28)',
  'brush-hover-stroke': 'rgba(255,255,255,0.85)',
  'transform-handle-fill': '#ffffff',
  'transform-handle-border': '#1c70c4',
  // 透明指示
  'alpha-checker-a': '#c4c4c4',
  'alpha-checker-b': '#8a8a8a',
};

/** 浅色主题：浅灰蓝底 + 深琥珀强调 */
export const lightTokens: ThemeTokens = {
  // 背景与表面
  bg: '#f2f4f7',
  'bg-bar': '#e6e9ef',
  'bg-bar-alt': '#ebedf2',
  'bg-rail': '#e9ecf1',
  'bg-inset': '#ffffff',
  'bg-dock': '#e2e5eb',
  'bg-titlebar': '#d9dde4',
  surface: '#fbfbfd',
  'surface-active': '#dbe4f0',
  'surface-raised': '#ffffff',
  'bg-ruler': '#eef0f4',
  control: '#ffffff',
  overlay: 'rgba(255, 255, 255, 0.95)',
  // 边框
  border: '#d3d8e0',
  'border-strong': '#b9c0cc',
  'border-titlebar': '#c3c9d4',
  // 文字
  text: '#1f2430',
  'text-muted': '#5c6675',
  'text-faint': '#8a93a3',
  'text-subtle': '#3d4654',
  'text-on-accent': '#ffffff',
  // 交互
  hover: '#e2e7ee',
  'hover-soft': '#e8ecf2',
  // 语义
  accent: '#b8771a',
  'accent-hover': '#a56814',
  'accent-bg': '#f6e7cf',
  select: '#2f6fbf',
  'focus-ring': '#2f6fbf',
  danger: '#c0392b',
  'danger-strong': '#a93226',
  'transform-box': '#1f7fe0',
  // 画布 / 编辑器
  'canvas-bg': '#e3e7ee',
  'checker-a': '#e9e9e9',
  'checker-b': '#ffffff',
  'grid-line': 'rgba(0,0,0,0.06)',
  'ruler-tick': '#b6bcc6',
  'ruler-tick-major': '#8a93a3',
  'brush-hover': 'rgba(0,0,0,0.18)',
  'brush-hover-stroke': 'rgba(0,0,0,0.65)',
  'transform-handle-fill': '#ffffff',
  'transform-handle-border': '#1c70c4',
  // 透明指示
  'alpha-checker-a': '#c4c4c4',
  'alpha-checker-b': '#8a8a8a',
};

export const BUILTIN_PRESETS: ThemePreset[] = [
  { id: 'dark', name: '暗色', builtin: true, scheme: 'dark', tokens: darkTokens },
  { id: 'light', name: '浅色', builtin: true, scheme: 'light', tokens: lightTokens },
];
