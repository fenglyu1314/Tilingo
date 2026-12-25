export type Id = string;

export interface ViewTransform {
  scale: number;
  offsetX: number; // CSS 像素
  offsetY: number; // CSS 像素
}

export type RGBA = [number, number, number, number];

export interface PixelLayer {
  id: Id;
  name: string;
  type: 'pixel';
  visible: boolean;
  opacity: number; // 0..1
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

/** 统一画布抽象：文档画布与 Tile 子画布共享尺寸、网格辅助线与图层栈 */
export interface CanvasBase<L = PixelLayer> {
  width: number;
  height: number;
  gridSize: number; // 网格辅助线尺寸（像素），如 32
  showGrid: boolean;
  layers: L[]; // 栈序：底 → 顶
}

export interface TileLayer {
  id: Id;
  name: string;
  type: 'tile';
  visible: boolean;
  opacity: number;
  tiles: TileInstance[]; // 只容纳 Tile 实例，默认按创建顺序
}

export type CanvasLayer = PixelLayer | TileLayer;

/** Tile 实例 = 带实例封装的子画布 */
export interface TileInstance extends CanvasBase<PixelLayer> {
  id: Id;
  name: string;
  x: number; // 在父画布中的位置（像素）
  y: number;
  createdAt: number; // 默认创建顺序排序依据
}

export interface CanvasDocument extends CanvasBase<CanvasLayer> {
  id: Id;
  name: string;
  savePath: string;
}

export type EditorTool = 'select' | 'hand' | 'brush' | 'picker' | 'eraser';
export type BrushShape = 'circle' | 'square' | 'line';
