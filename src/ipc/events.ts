import { invoke } from '@tauri-apps/api/core';
import { emitTo } from '@tauri-apps/api/event';
import type { BrushShape, RGBA } from '../types';
import { isTauri } from './commands';
import type { AppSettings } from './settings';

export interface SerializedTileAsset {
  id: string;
  name: string;
  width: number;
  height: number;
  rgba: string; // base64 of composited RGBA
}

export interface TilesUpdatedPayload {
  tiles: SerializedTileAsset[];
  selectedTileId: string | null;
}

export interface SerializedPixelLayerAsset {
  id: string;
  name: string;
  visible: boolean;
  opacity: number;
  width: number;
  height: number;
  rgba: string;
}

export interface TileOpenPayload {
  tile: SerializedTileAsset & {
    gridSize: number;
    showGrid: boolean;
    layers: SerializedPixelLayerAsset[];
  };
  tileLayerId: string;
}

export interface TileStrokePayload {
  tileId: string;
  layerId: string;
  x: number;
  y: number;
  color: RGBA;
  erase: boolean;
  size: number;
  shape: BrushShape;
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

/** 首选项窗口就绪后通知主窗口，主窗口据此回推当前设置 */
export async function emitSettingsReady(): Promise<void> {
  if (isTauri()) await emitTo('main', 'settings://ready');
}

export async function openTileEditorWindow(tileName: string): Promise<void> {
  if (isTauri()) await invoke<void>('open_tile_editor_window', { tileName });
}

export async function emitTilesUpdated(payload: TilesUpdatedPayload): Promise<void> {
  if (isTauri()) await emitTo('preview', 'tiles://updated', payload);
}

export async function emitTileOpen(payload: TileOpenPayload): Promise<void> {
  if (isTauri()) await emitTo('tile-editor', 'tile://open', payload);
}

export async function emitTileStroke(payload: TileStrokePayload): Promise<void> {
  if (isTauri()) await emitTo('main', 'tile://stroke', payload);
}
