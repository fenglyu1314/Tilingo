import { invoke } from '@tauri-apps/api/core';
import { emitTo } from '@tauri-apps/api/event';
import { isTauri } from './commands';
import type { AppSettings } from './settings';
import type { ShortcutMap } from './shortcuts';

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

export async function emitTilesUpdated(payload: TilesUpdatedPayload): Promise<void> {
  if (isTauri()) await emitTo('preview', 'tiles://updated', payload);
}
