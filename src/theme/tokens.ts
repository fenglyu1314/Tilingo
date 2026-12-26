/**
 * 主题语义 token（D-029）。
 * 键名即 CSS 变量名（去掉 `--` 前缀），值统一为 CSS 颜色字符串。
 * 同一份 token 同时驱动 CSS（`var(--xxx)`）与 Canvas 绘制（JS 读取）。
 */

export const THEME_TOKEN_KEYS = [
  // 背景与表面
  'bg', 'bg-bar', 'bg-bar-alt', 'bg-rail', 'bg-inset', 'bg-dock', 'bg-titlebar',
  'surface', 'surface-active', 'surface-raised', 'bg-ruler', 'control', 'overlay',
  // 边框
  'border', 'border-strong', 'border-titlebar',
  // 文字
  'text', 'text-muted', 'text-faint', 'text-subtle', 'text-on-accent',
  // 交互
  'hover', 'hover-soft',
  // 语义
  'accent', 'accent-hover', 'accent-bg', 'select', 'focus-ring', 'danger', 'danger-strong', 'transform-box',
  // 画布 / 编辑器
  'canvas-bg', 'checker-a', 'checker-b', 'grid-line', 'ruler-tick', 'ruler-tick-major',
  'brush-hover', 'brush-hover-stroke', 'transform-handle-fill', 'transform-handle-border',
  // 透明指示（跨主题通常保持不变）
  'alpha-checker-a', 'alpha-checker-b',
] as const;

export type ThemeToken = (typeof THEME_TOKEN_KEYS)[number];

export type ThemeTokens = Record<ThemeToken, string>;

/** 首选项「主题」页开放自定义的视觉主色（其余 token 跟随预设） */
export const PRIMARY_TOKENS: readonly ThemeToken[] = [
  'bg', 'surface', 'bg-bar', 'border', 'text', 'text-muted', 'accent', 'select',
  'canvas-bg', 'checker-a', 'checker-b', 'grid-line',
] as const;

export interface TokenMeta {
  token: ThemeToken;
  label: string;
  group: '界面' | '画布';
}

/** 主色 token 的显示元数据（用于首选项「主题」页分组渲染） */
export const PRIMARY_TOKEN_META: TokenMeta[] = [
  { token: 'bg', label: '应用背景', group: '界面' },
  { token: 'surface', label: '面板背景', group: '界面' },
  { token: 'bg-bar', label: '横栏背景', group: '界面' },
  { token: 'border', label: '边框', group: '界面' },
  { token: 'text', label: '主文字', group: '界面' },
  { token: 'text-muted', label: '次要文字', group: '界面' },
  { token: 'accent', label: '强调色', group: '界面' },
  { token: 'select', label: '选中色', group: '界面' },
  { token: 'canvas-bg', label: '画布背景', group: '画布' },
  { token: 'checker-a', label: '棋盘格·深', group: '画布' },
  { token: 'checker-b', label: '棋盘格·浅', group: '画布' },
  { token: 'grid-line', label: '网格线', group: '画布' },
];
