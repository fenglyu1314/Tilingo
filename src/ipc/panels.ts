import { invoke } from '@tauri-apps/api/core';
import { emitTo } from '@tauri-apps/api/event';
import type { Id, RGBA } from '../types';
import { isTauri } from './commands';

export type PanelId = 'layers' | 'tiles' | 'palette';

export const PANEL_TITLES: Record<PanelId, string> = {
  layers: '图层',
  tiles: 'Tile 集',
  palette: '调色板',
};

export interface PanelLayerSnapshot {
  id: Id;
  name: string;
  type: 'pixel' | 'tile';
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
}

export interface PanelSyncPayload {
  panel: PanelId;
  layers: PanelLayerSnapshot[];
  activeLayerId: Id | null;
  tiles: PanelTileSnapshot[];
  activeTileId: Id | null;
  foreground: RGBA;
  background: RGBA;
}

export type PanelAction =
  | { panel: PanelId; action: 'dock' }
  | { panel: 'layers'; action: 'add-pixel-layer' | 'add-tile-layer' }
  | { panel: 'layers'; action: 'delete-layer' | 'toggle-layer'; id: Id }
  | { panel: 'layers'; action: 'move-layer'; id: Id; delta: number }
  | { panel: 'layers'; action: 'opacity'; id: Id; opacity: number }
  | { panel: 'layers'; action: 'select-layer'; id: Id }
  | { panel: 'tiles'; action: 'select-tile'; id: Id }
  | { panel: 'tiles'; action: 'new-tile' }
  | { panel: 'tiles'; action: 'clone-tile' }
  | { panel: 'tiles'; action: 'delete-tile' }
  | { panel: 'tiles'; action: 'open-tile-editor'; id: Id }
  | { panel: 'palette'; action: 'set-foreground' | 'set-background'; color: RGBA };

export function panelWindowLabel(panel: PanelId): string {
  return `panel-${panel}`;
}

export async function openPanelWindow(panel: PanelId): Promise<void> {
  if (isTauri()) {
    await invoke<void>('open_panel_window', { panel, title: `Tilingo - ${PANEL_TITLES[panel]}` });
  }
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
