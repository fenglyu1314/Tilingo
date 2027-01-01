import { useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './commands';

/**
 * 可配置快捷键（D-033）。
 * - command：单次触发的命令键，可带 Ctrl / Alt / Shift 组合，例如 `Ctrl+Z`、`V`、`Delete`
 * - hold：按住生效、松开恢复的单键，例如 `Space`、`Ctrl`、`Alt`
 * - modifier：拖动时检测的修饰键，只能是 `Ctrl` / `Alt` / `Shift`
 * 绑定字符串格式：修饰键按 Ctrl、Alt、Shift 顺序在前，主键在后，用 `+` 连接；null 表示未设置。
 */
export type ShortcutKind = 'command' | 'hold' | 'modifier';

/** 冲突检测范围：同一范围内绑定不得重复（command 与 hold 合并检测，避免单键既是命令又是按住键） */
type ConflictScope = 'global' | 'transform' | 'mod-move' | 'mod-marquee' | 'mod-transform' | 'mod-brush';

export interface ShortcutAction {
  id: string;
  label: string;
  group: string;
  kind: ShortcutKind;
  defaultBinding: string;
  scope: ConflictScope;
}

export const SHORTCUT_ACTIONS = [
  { id: 'file.new', label: '新建画布', group: '文件', kind: 'command', defaultBinding: 'Ctrl+N', scope: 'global' },
  { id: 'file.open', label: '打开画布', group: '文件', kind: 'command', defaultBinding: 'Ctrl+O', scope: 'global' },
  { id: 'edit.save', label: '保存画布', group: '文件', kind: 'command', defaultBinding: 'Ctrl+S', scope: 'global' },
  { id: 'file.saveAs', label: '画布另存为', group: '文件', kind: 'command', defaultBinding: 'Ctrl+Shift+S', scope: 'global' },
  { id: 'file.exportPng', label: '导出 PNG', group: '文件', kind: 'command', defaultBinding: 'Ctrl+Shift+E', scope: 'global' },
  { id: 'file.close', label: '关闭当前画布', group: '文件', kind: 'command', defaultBinding: 'Ctrl+W', scope: 'global' },
  { id: 'tool.select', label: '选择/移动', group: '工具', kind: 'command', defaultBinding: 'V', scope: 'global' },
  { id: 'tool.marquee', label: '矩形选区', group: '工具', kind: 'command', defaultBinding: 'M', scope: 'global' },
  { id: 'tool.transform', label: '自由变换', group: '工具', kind: 'command', defaultBinding: 'Ctrl+T', scope: 'global' },
  { id: 'tool.hand', label: '抓手', group: '工具', kind: 'command', defaultBinding: 'H', scope: 'global' },
  { id: 'tool.brush', label: '画笔', group: '工具', kind: 'command', defaultBinding: 'B', scope: 'global' },
  { id: 'tool.line', label: '直线', group: '工具', kind: 'command', defaultBinding: 'L', scope: 'global' },
  { id: 'tool.eraser', label: '橡皮', group: '工具', kind: 'command', defaultBinding: 'E', scope: 'global' },
  { id: 'tool.bucket', label: '油漆桶', group: '工具', kind: 'command', defaultBinding: 'G', scope: 'global' },
  { id: 'tool.picker', label: '吸管', group: '工具', kind: 'command', defaultBinding: 'I', scope: 'global' },
  { id: 'edit.undo', label: '撤销', group: '编辑', kind: 'command', defaultBinding: 'Ctrl+Z', scope: 'global' },
  { id: 'edit.redo', label: '重做', group: '编辑', kind: 'command', defaultBinding: 'Ctrl+Y', scope: 'global' },
  { id: 'edit.copy', label: '复制选区像素', group: '编辑', kind: 'command', defaultBinding: 'Ctrl+C', scope: 'global' },
  { id: 'edit.cut', label: '剪切选区像素', group: '编辑', kind: 'command', defaultBinding: 'Ctrl+X', scope: 'global' },
  { id: 'edit.paste', label: '粘贴', group: '编辑', kind: 'command', defaultBinding: 'Ctrl+V', scope: 'global' },
  { id: 'edit.pasteInPlace', label: '原地粘贴', group: '编辑', kind: 'command', defaultBinding: 'Ctrl+Shift+V', scope: 'global' },
  { id: 'edit.selectAll', label: '全选', group: '编辑', kind: 'command', defaultBinding: 'Ctrl+A', scope: 'global' },
  { id: 'edit.deselect', label: '取消选择', group: '编辑', kind: 'command', defaultBinding: 'Ctrl+D', scope: 'global' },
  { id: 'edit.deletePixels', label: '删除选区像素或所选 Tile', group: '编辑', kind: 'command', defaultBinding: 'Delete', scope: 'global' },
  { id: 'edit.escape', label: '取消选择 / 退出 Tile 单独编辑', group: '编辑', kind: 'command', defaultBinding: 'Esc', scope: 'global' },
  { id: 'transform.commit', label: '提交变换', group: '自由变换', kind: 'command', defaultBinding: 'Enter', scope: 'transform' },
  { id: 'transform.cancel', label: '取消变换', group: '自由变换', kind: 'command', defaultBinding: 'Esc', scope: 'transform' },
  { id: 'hold.pan', label: '临时抓手（平移）', group: '按住临时切换', kind: 'hold', defaultBinding: 'Space', scope: 'global' },
  { id: 'hold.tempSelect', label: '临时选择/移动', group: '按住临时切换', kind: 'hold', defaultBinding: 'Ctrl', scope: 'global' },
  { id: 'hold.tempPicker', label: '画笔 / 直线 / 油漆桶下临时吸管', group: '按住临时切换', kind: 'hold', defaultBinding: 'Alt', scope: 'global' },
  { id: 'mod.duplicate', label: '选择工具拖动复制', group: '拖动修饰键', kind: 'modifier', defaultBinding: 'Alt', scope: 'mod-move' },
  { id: 'mod.selectAdd', label: '框选时加选', group: '拖动修饰键', kind: 'modifier', defaultBinding: 'Shift', scope: 'mod-marquee' },
  { id: 'mod.selectSubtract', label: '框选时减选', group: '拖动修饰键', kind: 'modifier', defaultBinding: 'Alt', scope: 'mod-marquee' },
  { id: 'mod.transformConstrain', label: '变换时切换比例 / 15° 吸附', group: '拖动修饰键', kind: 'modifier', defaultBinding: 'Shift', scope: 'mod-transform' },
  { id: 'mod.transformCenter', label: '变换时以中心缩放 / 对称斜切', group: '拖动修饰键', kind: 'modifier', defaultBinding: 'Alt', scope: 'mod-transform' },
  { id: 'mod.brushLine', label: '画笔从上一笔拉直线', group: '拖动修饰键', kind: 'modifier', defaultBinding: 'Shift', scope: 'mod-brush' },
] as const satisfies readonly ShortcutAction[];

export type ShortcutId = (typeof SHORTCUT_ACTIONS)[number]['id'];
export type ShortcutMap = Record<ShortcutId, string | null>;
/** 持久化内容：只保存与默认值不同的绑定 */
export type ShortcutOverrides = Partial<Record<ShortcutId, string | null>>;

const ACTION_BY_ID = new Map<string, ShortcutAction>(SHORTCUT_ACTIONS.map((a) => [a.id, a]));
export const MODIFIER_KEYS = ['Ctrl', 'Alt', 'Shift'] as const;

export const DEFAULT_SHORTCUTS: ShortcutMap = Object.fromEntries(
  SHORTCUT_ACTIONS.map((a) => [a.id, a.defaultBinding]),
) as ShortcutMap;

export function getAction(id: ShortcutId): ShortcutAction {
  return ACTION_BY_ID.get(id)!;
}

export function resolveShortcuts(overrides: ShortcutOverrides): ShortcutMap {
  const map = { ...DEFAULT_SHORTCUTS, ...overrides };
  // 新增默认快捷键不得抢占用户在旧版本中已分配的组合键。
  for (const action of SHORTCUT_ACTIONS) {
    const binding = overrides[action.id];
    if (!binding) continue;
    for (const id of findConflicts(map, action.id, binding)) {
      if (overrides[id] === undefined) map[id] = null;
    }
  }
  return map;
}

export function diffShortcuts(map: ShortcutMap): ShortcutOverrides {
  const out: ShortcutOverrides = {};
  for (const a of SHORTCUT_ACTIONS) {
    if (map[a.id] !== a.defaultBinding) out[a.id] = map[a.id];
  }
  return out;
}

// ---- 按键命名（基于 KeyboardEvent.code，不受输入法与 Shift 改变字符影响）----

const CODE_NAMES: Record<string, string> = {
  Space: 'Space', Enter: 'Enter', NumpadEnter: 'Enter', Escape: 'Esc', Delete: 'Delete', Backspace: 'Backspace',
  Tab: 'Tab', Insert: 'Insert', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'",
  Comma: ',', Period: '.', Slash: '/', Backquote: '`',
  NumpadAdd: 'Num+', NumpadSubtract: 'Num-', NumpadMultiply: 'Num*', NumpadDivide: 'Num/', NumpadDecimal: 'Num.',
  ControlLeft: 'Ctrl', ControlRight: 'Ctrl', MetaLeft: 'Ctrl', MetaRight: 'Ctrl',
  AltLeft: 'Alt', AltRight: 'Alt', ShiftLeft: 'Shift', ShiftRight: 'Shift',
};

/** 物理键名；无法识别的键返回 null */
export function keyNameFromCode(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Numpad[0-9]$/.test(code)) return `Num${code.slice(6)}`;
  if (/^F([1-9]|1[0-2])$/.test(code)) return code;
  return CODE_NAMES[code] ?? null;
}

export function isModifierName(name: string | null): boolean {
  return name === 'Ctrl' || name === 'Alt' || name === 'Shift';
}

/** 命令键绑定：主键为修饰键本身时返回 null（单按修饰键不构成命令） */
export function commandBindingFromEvent(e: KeyboardEvent): string | null {
  const key = keyNameFromCode(e.code);
  if (!key || isModifierName(key)) return null;
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  parts.push(key);
  return parts.join('+');
}

/** 按住型绑定：单个物理键（可以是修饰键） */
export function holdBindingFromEvent(e: KeyboardEvent): string | null {
  return keyNameFromCode(e.code);
}

/** 拖动修饰键是否按下（鼠标 / 键盘事件通用） */
export function isModifierHeld(binding: string | null, e: { ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }): boolean {
  if (binding === 'Ctrl') return e.ctrlKey || e.metaKey;
  if (binding === 'Alt') return e.altKey;
  if (binding === 'Shift') return e.shiftKey;
  return false;
}

export function formatBinding(binding: string | null | undefined): string {
  return binding ? binding : '未设置';
}

/** 校验单条绑定是否符合动作类型 */
export function isValidBinding(kind: ShortcutKind, binding: string): boolean {
  if (kind === 'modifier') return (MODIFIER_KEYS as readonly string[]).includes(binding);
  const parts = binding.split('+').filter(Boolean);
  // 主键为 '+' 时 split 会丢失，此处不支持把 '+' 作为主键（物理键名中无单独 '+'，只有 Num+）
  if (!parts.length) return false;
  if (kind === 'hold') return parts.length === 1;
  const main = parts[parts.length - 1];
  const mods = parts.slice(0, -1);
  if (isModifierName(main)) return false;
  const order = ['Ctrl', 'Alt', 'Shift'];
  let last = -1;
  for (const m of mods) {
    const i = order.indexOf(m);
    if (i <= last) return false;
    last = i;
  }
  return true;
}

/** 与 binding 冲突的其他动作（同一冲突范围；command 与 hold 合并为 global） */
export function findConflicts(map: ShortcutMap, id: ShortcutId, binding: string): ShortcutId[] {
  const scope = getAction(id).scope;
  return SHORTCUT_ACTIONS
    .filter((a) => a.id !== id && a.scope === scope && map[a.id] === binding)
    .map((a) => a.id);
}

// ---- 持久化（app_config_dir()/shortcuts.json）----

interface PersistedShortcuts {
  version: 1;
  bindings: ShortcutOverrides;
}

export function parseShortcuts(text: string): ShortcutOverrides {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return {}; }
  if (!raw || typeof raw !== 'object') return {};
  const o = raw as Record<string, unknown>;
  if (o.version !== 1 || !o.bindings || typeof o.bindings !== 'object') return {};
  const out: ShortcutOverrides = {};
  for (const [id, v] of Object.entries(o.bindings as Record<string, unknown>)) {
    const action = ACTION_BY_ID.get(id);
    if (!action) continue;
    if (v === null) out[id as ShortcutId] = null;
    else if (typeof v === 'string' && isValidBinding(action.kind, v)) out[id as ShortcutId] = v;
  }
  return out;
}

export async function loadShortcuts(): Promise<ShortcutOverrides | null> {
  if (!isTauri()) return null;
  const text = await invoke<string | null>('load_shortcuts');
  return text ? parseShortcuts(text) : null;
}

export async function saveShortcuts(overrides: ShortcutOverrides): Promise<void> {
  const payload: PersistedShortcuts = { version: 1, bindings: overrides };
  if (isTauri()) await invoke<void>('save_shortcuts', { content: JSON.stringify(payload, null, 2) });
}

// ---- 当前窗口内的快捷键状态（供工具箱、提示文案等订阅）----

let current: ShortcutMap = DEFAULT_SHORTCUTS;
const listeners = new Set<() => void>();

export function getShortcuts(): ShortcutMap {
  return current;
}

export function applyShortcuts(map: ShortcutMap): void {
  current = map;
  for (const fn of listeners) fn();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function useShortcuts(): ShortcutMap {
  return useSyncExternalStore(subscribe, getShortcuts);
}
