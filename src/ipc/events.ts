import { invoke } from '@tauri-apps/api/core';
import { emitTo, listen } from '@tauri-apps/api/event';
import { isTauri } from './commands';
import type { AppSettings } from './settings';
import type { ShortcutMap } from './shortcuts';
import type { GridKind } from '../tiles/geometry';
import type { ManualCell, Tilemap, TilemapLayer } from '../tiles/tilemap/model';
import type { Id, TerrainSetDef, TileTerrainConfig } from '../types';

export interface SerializedTileAsset {
  id: string;
  name: string;
  width: number;
  height: number;
  rgba: string; // base64 of composited RGBA
  terrain?: TileTerrainConfig;
}

export interface SerializedTilemapLayer {
  id: Id;
  name: string;
  visible: boolean;
  opacity: number;
  tilesetId: Id;
  mode: 'auto' | 'manual';
  boundary?: number;
  cells: number[] | (ManualCell | null)[];
}

export interface SerializedTilemap {
  id: Id;
  name: string;
  geometry: GridKind;
  cellWidth: number;
  cellHeight: number;
  width: number;
  height: number;
  layers: SerializedTilemapLayer[];
}

/** JSON 安全的 Tilemap 序列化（Int16Array → number[]，供 Tauri emitTo） */
export function serializeTilemaps(maps: Tilemap[]): SerializedTilemap[] {
  return maps.map((m) => ({
    id: m.id, name: m.name, geometry: m.geometry,
    cellWidth: m.cellWidth, cellHeight: m.cellHeight,
    width: m.width, height: m.height,
    layers: m.layers.map((l) => ({
      id: l.id, name: l.name, visible: l.visible, opacity: l.opacity,
      tilesetId: l.tilesetId, mode: l.mode, boundary: l.mode === 'auto' ? l.boundary : undefined,
      cells: l.mode === 'auto' ? Array.from(l.cells) : l.cells,
    })),
  }));
}

export function deserializeTilemaps(maps: SerializedTilemap[]): Tilemap[] {
  return maps.map((m) => ({
    id: m.id, name: m.name, geometry: m.geometry,
    cellWidth: m.cellWidth, cellHeight: m.cellHeight,
    width: m.width, height: m.height,
    layers: m.layers.map((l): TilemapLayer => {
      const base = { id: l.id, name: l.name, visible: l.visible, opacity: l.opacity, tilesetId: l.tilesetId };
      if (l.mode === 'manual') {
        const cells = new Array<ManualCell | null>(m.width * m.height).fill(null);
        const src = (l.cells as (ManualCell | null)[]) ?? [];
        for (let i = 0; i < Math.min(cells.length, src.length); i++) cells[i] = src[i] ? { ...src[i]! } : null;
        return { ...base, mode: 'manual', cells };
      }
      const cells = new Int16Array(m.width * m.height).fill(-1);
      const src = (l.cells as number[]) ?? [];
      for (let i = 0; i < Math.min(cells.length, src.length); i++) cells[i] = Number(src[i]) || 0;
      return { ...base, mode: 'auto', boundary: l.boundary, cells };
    }),
  }));
}

export interface TilesUpdatedPayload {
  docId: Id;
  docName: string;
  terrainSet: TerrainSetDef | null;
  tilemaps: SerializedTilemap[];
  tiles: SerializedTileAsset[];
  selectedTileId: string | null;
}

export interface TilemapUpdatePayload {
  docId: Id;
  tilemaps: SerializedTilemap[];
}

/** tilemap 窗口 → 主窗口：新建 Tilemap（绑定画布唯一地形集，仍由主窗口落盘） */
export interface CreateTilemapPayload {
  docId: Id;
  name: string;
  width: number;
  height: number;
  cellWidth: number;
  cellHeight: number;
}

export function bytesToBase64(bytes: Uint8ClampedArray): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8ClampedArray {
  const binary = atob(base64);
  const bytes = new Uint8ClampedArray(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function openPreviewWindow(): Promise<void> {
  if (isTauri()) await invoke<void>('open_preview_window');
}

export async function setMainTitle(docName: string | null): Promise<void> {
  if (isTauri()) await invoke<void>('set_main_title', { docName });
}

export async function openSettingsWindow(): Promise<void> {
  if (isTauri()) await invoke<void>('open_settings_window');
}

/** 主窗口 → 首选项窗口：同步当前设置 */
export interface SettingsSyncPayload {
  settings: AppSettings;
}

/** 首选项窗口 → 主窗口：提交修改后的完整设置 */
export interface SettingsUpdatePayload {
  settings: AppSettings;
}

export async function emitSettingsSync(settings: AppSettings): Promise<void> {
  if (isTauri()) await emitTo('settings', 'settings://sync', { settings });
}

export async function emitSettingsUpdate(settings: AppSettings): Promise<void> {
  if (isTauri()) await emitTo('main', 'settings://update', { settings });
}

/** 快捷键同步（D-033）：主窗口为权威，单独持久化到 shortcuts.json */
export interface ShortcutsPayload {
  shortcuts: ShortcutMap;
}

export async function emitShortcutsSync(shortcuts: ShortcutMap): Promise<void> {
  if (isTauri()) await emitTo('settings', 'shortcuts://sync', { shortcuts });
}

export async function emitShortcutsUpdate(shortcuts: ShortcutMap): Promise<void> {
  if (isTauri()) await emitTo('main', 'shortcuts://update', { shortcuts });
}

/** 首选项窗口就绪后通知主窗口，主窗口据此回推当前设置 */
export async function emitSettingsReady(): Promise<void> {
  if (isTauri()) await emitTo('main', 'settings://ready');
}

export async function emitTilesUpdated(payload: TilesUpdatedPayload | null): Promise<void> {
  if (isTauri()) await emitTo('preview', 'tiles://updated', payload);
}

/** tilemap 窗口 → 主窗口：提交地图格修改（主窗口落盘后重新广播） */
export async function emitTilemapUpdate(payload: TilemapUpdatePayload): Promise<void> {
  if (isTauri()) await emitTo('main', 'tilemap://update', payload);
}

/** tilemap 窗口就绪后请求主窗口推送当前快照 */
export async function emitTilemapReady(): Promise<void> {
  if (isTauri()) await emitTo('main', 'tilemap://ready');
}

export async function emitCreateTilemap(payload: CreateTilemapPayload): Promise<void> {
  if (isTauri()) await emitTo('main', 'tilemap://create-tilemap', payload);
}

export function listenCreateTilemap(cb: (payload: CreateTilemapPayload) => void): () => void {
  if (!isTauri()) return () => {};
  let unlisten: (() => void) | null = null;
  let cancelled = false;
  void listen<CreateTilemapPayload>('tilemap://create-tilemap', (e) => cb(e.payload)).then((fn) => {
    if (cancelled) fn(); else unlisten = fn;
  });
  return () => { cancelled = true; unlisten?.(); };
}

export function listenTilemapUpdate(cb: (payload: TilemapUpdatePayload) => void): () => void {
  if (!isTauri()) return () => {};
  let unlisten: (() => void) | null = null;
  let cancelled = false;
  void listen<TilemapUpdatePayload>('tilemap://update', (e) => cb(e.payload)).then((fn) => {
    if (cancelled) fn(); else unlisten = fn;
  });
  return () => { cancelled = true; unlisten?.(); };
}

export function listenTilemapReady(cb: () => void): () => void {
  if (!isTauri()) return () => {};
  let unlisten: (() => void) | null = null;
  let cancelled = false;
  void listen('tilemap://ready', () => cb()).then((fn) => {
    if (cancelled) fn(); else unlisten = fn;
  });
  return () => { cancelled = true; unlisten?.(); };
}
