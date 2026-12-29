import { invoke } from '@tauri-apps/api/core';
import { emitTo } from '@tauri-apps/api/event';
import type { PaletteSnapshot, PaletteSortMode } from '../model/palette';
import type { Id, LayerRole, RGBA, TerrainSetDef, TileTerrainConfig } from '../types';
import { isTauri } from './commands';

export type PanelId = 'color' | 'layers' | 'tiles' | 'palette';

export const PANEL_TITLES: Record<PanelId, string> = {
  color: '颜色',
  layers: '图层',
  tiles: 'Tile 集',
  palette: '调色板',
};

export interface PanelLayerSnapshot {
  id: Id;
  name: string;
  type: 'pixel' | 'tile';
  role?: LayerRole;
  resolutionScale?: number;
  visible: boolean;
  opacity: number;
  rgbaBase64?: string;
  width?: number;
  height?: number;
  tileCount?: number;
  active: boolean;
}

export interface PanelTileSnapshot {
  id: Id;
  name: string;
  width: number;
  height: number;
  rgbaBase64: string;
  active: boolean;
  terrain?: TileTerrainConfig;
}

export interface PanelSyncPayload {
  panel: PanelId;
  /** 无画布时禁用面板内容 */
  disabled?: boolean;
  layers: PanelLayerSnapshot[];
  activeLayerId: Id | null;
  /** 是否允许新建 Tile 图层；Tile 单独编辑时为 false（D-031） */
  allowTileLayer?: boolean;
  tiles: PanelTileSnapshot[];
  activeTileId: Id | null;
  terrainSets: TerrainSetDef[];
  foreground: RGBA;
  background: RGBA;
  /** 调色板库快照（D-037） */
  palette: PaletteSnapshot;
}

export const PANEL_IDS: PanelId[] = ['color', 'tiles', 'palette', 'layers'];

/** 默认停靠顺序：图层在最下面并填满剩余高度（D-026） */
export const DEFAULT_DOCK_ORDER: PanelId[] = ['color', 'tiles', 'palette', 'layers'];

/** 各停靠面板最小高度（含 26px 标题栏，D-062） */
export const PANEL_MIN_HEIGHTS: Record<PanelId, number> = {
  color: 256,
  layers: 132,
  tiles: 220,
  palette: 160,
};

/** 手动拖动面板高度的上限（D-025 / D-062） */
export const DOCK_PANEL_MAX_HEIGHT = 1200;

/** 浮动面板拖动时由 Rust 换算的主窗口客户区逻辑坐标（D-025） */
export interface PanelDragPayload {
  panel: PanelId;
  phase: 'move' | 'drop';
  clientX: number;
  clientY: number;
}

export type PanelAction =
  | { panel: 'layers'; action: 'add-pixel-layer' | 'add-tile-layer' | 'add-reference-layer' | 'import-reference' }
  | { panel: 'layers'; action: 'delete-layer' | 'toggle-layer'; id: Id }
  | { panel: 'layers'; action: 'reorder-layer'; id: Id; toIndex: number }
  | { panel: 'layers'; action: 'opacity'; id: Id; opacity: number }
  | { panel: 'layers'; action: 'select-layer'; id: Id }
  | { panel: 'tiles'; action: 'select-tile'; id: Id }
  | { panel: 'tiles'; action: 'add-blank-tile' }
  | { panel: 'tiles'; action: 'create-from-template' }
  | { panel: 'tiles'; action: 'clone-tile' }
  | { panel: 'tiles'; action: 'delete-tile' }
  | { panel: 'tiles'; action: 'isolate-tile'; id: Id }
  | { panel: 'tiles'; action: 'set-terrain'; id: Id; terrain: TileTerrainConfig }
  | { panel: 'tiles'; action: 'paint-begin' | 'paint-end' }
  | { panel: 'tiles'; action: 'reorder-tile'; fromIndex: number; toIndex: number }
  | { panel: 'tiles'; action: 'manage-terrain-sets'; id?: Id }
  | { panel: 'tiles'; action: 'create-terrain-set' }
  | { panel: 'tiles'; action: 'update-terrain-set'; set: TerrainSetDef }
  | { panel: 'tiles'; action: 'delete-terrain-set'; id: Id }
  | { panel: 'palette'; action: 'set-foreground' | 'set-background'; color: RGBA }
  | { panel: 'palette'; action: 'select-palette'; id: Id }
  | { panel: 'palette'; action: 'create-palette' | 'duplicate-palette' | 'rename-palette' | 'delete-palette' | 'reset-palette' }
  | { panel: 'palette'; action: 'toggle-lock'; locked: boolean }
  | { panel: 'palette'; action: 'set-swatch-size'; size: number }
  | { panel: 'palette'; action: 'set-sort-mode'; mode: PaletteSortMode }
  | { panel: 'palette'; action: 'add-color'; color: RGBA }
  | { panel: 'palette'; action: 'update-color'; index: number; color: RGBA }
  | { panel: 'palette'; action: 'delete-color'; index: number }
  | { panel: 'palette'; action: 'reorder-color'; fromIndex: number; toIndex: number }
  | { panel: 'palette'; action: 'clear-colors' }
  | { panel: 'palette'; action: 'open-extract-dialog'; source: 'canvas' | 'image' }
  | { panel: 'color'; action: 'set-foreground' | 'set-background'; color: RGBA }
  | { panel: 'color'; action: 'swap-colors' | 'activate-canvas-picker' };

/** 调色板面板内部动作（不含 panel 字段，由调用方补齐）；分布式 Omit 保留联合各分支字段 */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type PaletteActionPayload = DistributiveOmit<Extract<PanelAction, { panel: 'palette' }>, 'panel'>;

export function panelWindowLabel(panel: PanelId): string {
  return `panel-${panel}`;
}

export interface PanelWindowPlacement {
  width?: number;
  height?: number;
  /** 光标在面板内的逻辑像素偏移，窗口按当前光标位置定位 */
  grabX?: number;
  grabY?: number;
  /** 恢复布局时的窗口左上角，桌面物理坐标（D-026） */
  x?: number;
  y?: number;
}

/** 浮动窗口几何信息：位置为桌面物理坐标，尺寸为逻辑像素（D-026） */
export interface PanelGeometry {
  panel: PanelId;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 持久化布局（D-026），存于 app_config_dir()/layout.json */
export interface PersistedLayout {
  version: 1;
  dockWidth: number;
  dockOrder: PanelId[];
  collapsed: PanelId[];
  heights: Partial<Record<PanelId, number>>;
  floating: PanelGeometry[];
}

export const LAYOUT_VERSION = 1;

const isPanelId = (v: unknown): v is PanelId => typeof v === 'string' && (PANEL_IDS as string[]).includes(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** 校验并规整布局；不合法时返回 null，由调用方回退默认布局 */
export function parseLayout(text: string): PersistedLayout | null {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (o.version !== LAYOUT_VERSION || !isNum(o.dockWidth)) return null;
  const uniq = (arr: unknown): PanelId[] => (Array.isArray(arr) ? [...new Set(arr.filter(isPanelId))] : []);
  const floating = (Array.isArray(o.floating) ? o.floating : [])
    .filter((g): g is PanelGeometry => !!g && typeof g === 'object'
      && isPanelId((g as PanelGeometry).panel)
      && [(g as PanelGeometry).x, (g as PanelGeometry).y, (g as PanelGeometry).width, (g as PanelGeometry).height].every(isNum));
  const floatingIds = new Set(floating.map((g) => g.panel));
  const dockOrder = uniq(o.dockOrder).filter((p) => !floatingIds.has(p));
  // 兼容上一版升级把颜色面板追加到末尾的布局：[..., layers, color] → [..., color, layers]
  if (dockOrder.length >= 2 && dockOrder[dockOrder.length - 1] === 'color' && dockOrder[dockOrder.length - 2] === 'layers') {
    dockOrder.pop();
    dockOrder.splice(dockOrder.length - 1, 0, 'color');
  } else if (!dockOrder.includes('color') && !floatingIds.has('color')) {
    // 新增面板的布局升级：补在图层之前，保持图层默认在最下面并填满剩余高度（D-026）
    const layersIndex = dockOrder.indexOf('layers');
    dockOrder.splice(layersIndex >= 0 ? layersIndex : dockOrder.length, 0, 'color');
  }
  const heights: Partial<Record<PanelId, number>> = {};
  if (o.heights && typeof o.heights === 'object') {
    for (const [k, v] of Object.entries(o.heights as Record<string, unknown>)) {
      if (isPanelId(k) && isNum(v)) {
        heights[k] = Math.max(PANEL_MIN_HEIGHTS[k], Math.min(DOCK_PANEL_MAX_HEIGHT, v));
      }
    }
  }
  return { version: LAYOUT_VERSION, dockWidth: o.dockWidth, dockOrder, collapsed: uniq(o.collapsed), heights, floating };
}

export async function loadLayout(): Promise<PersistedLayout | null> {
  if (!isTauri()) return null;
  const text = await invoke<string | null>('load_layout');
  return text ? parseLayout(text) : null;
}

export async function saveLayout(layout: PersistedLayout): Promise<void> {
  if (isTauri()) await invoke<void>('save_layout', { content: JSON.stringify(layout, null, 2) });
}

export async function openPanelWindow(panel: PanelId, placement?: PanelWindowPlacement): Promise<void> {
  if (isTauri()) {
    await invoke<void>('open_panel_window', { panel, title: `Tilingo - ${PANEL_TITLES[panel]}`, ...placement });
  }
}

export async function panelDragBegin(panel: PanelId): Promise<[number, number]> {
  return invoke<[number, number]>('panel_drag_begin', { panel });
}

export async function panelDragMove(panel: PanelId, offset: [number, number], drop: boolean): Promise<void> {
  await invoke<void>('panel_drag_move', { panel, offsetX: offset[0], offsetY: offset[1], drop });
}

export async function closePanelWindow(panel: PanelId): Promise<void> {
  if (isTauri()) await invoke<void>('close_panel_window', { panel });
}

export async function emitPanelSync(panel: PanelId, payload: Omit<PanelSyncPayload, 'panel'>): Promise<void> {
  if (isTauri()) await emitTo(panelWindowLabel(panel), 'panel://sync', { panel, ...payload });
}

export async function emitPanelAction(action: PanelAction): Promise<void> {
  if (isTauri()) await emitTo('main', 'panel://action', action);
}
