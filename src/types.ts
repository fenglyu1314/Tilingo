export const TILE_SIZE = 32;
export const GRID_WIDTH = 16;
export const GRID_HEIGHT = 16;

export type TileId = string;
export type LayerId = string;

export interface ViewTransform {
  scale: number;
  offsetX: number; // CSS 像素
  offsetY: number; // CSS 像素
}

export interface PixelLayer {
  id: LayerId;
  name: string;
  visible: boolean;
  opacity: number; // 0..1
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

export interface Tile {
  id: TileId;
  name: string;
  x: number; // 在 Tile 层中的位置（像素坐标）
  y: number;
  layers: PixelLayer[]; // 栈序：底 → 顶
}

export interface TileLayer {
  tiles: Tile[];
}

export interface TileRef {
  tileId: TileId | null;
}

export interface Document {
  tileLayer: TileLayer;
  gridWidth: number;
  gridHeight: number;
  grid: TileRef[];
}

export type EditorMode = 'select' | 'edit';
export type EditorTool = 'hand' | 'brush' | 'picker' | 'eraser';
export type RGBA = [number, number, number, number];
