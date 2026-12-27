export type Id = string;

export interface ViewTransform {
  scale: number;
  offsetX: number; // CSS 像素
  offsetY: number; // CSS 像素
}

export type RGBA = [number, number, number, number];
export type LayerRole = 'pixel' | 'reference';
export type TransformSampling = 'smooth' | 'nearest';

export interface PixelLayer {
  id: Id;
  name: string;
  type: 'pixel';
  role: LayerRole;
  resolutionScale: number; // 整数 1..8：普通层 1，参考层 2..8
  visible: boolean;
  opacity: number; // 0..1
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

/** 归一化源坐标 (u,v ∈ [0,1]) → 画布世界坐标的仿射矩阵 */
export interface AffineMatrix {
  a: number; b: number;
  c: number; d: number;
  e: number; f: number;
}

export interface TransformSource {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
}

/** 自由变换会话：Enter 提交时按目标层分辨率一次性栅格化（D-019 / D-022） */
export interface TransformSession {
  source: TransformSource;
  matrix: AffineMatrix;
  targetLayerId: Id;
  targetTile?: { tileId: Id; layerId: Id }; // 目标为 Tile 内部图层时指定；matrix 仍为画布世界坐标，提交时换算到 Tile 本地
  sampling: TransformSampling;
  replace: boolean; // true：清空目标层后写入；false：source-over 合成到目标层
  beforeDoc: CanvasDocument; // 进入变换前的文档快照，用于提交时的撤销点
  newLayer?: PixelLayer; // 导入时新建的参考图图层，Enter 提交时才加入文档
}

/** 悬浮像素（D-032）：选择工具 Alt 拖动复制的选区像素；坐标为画布世界像素，rgba 为目标层倍率下的包围盒缓冲（选区外 alpha=0） */
export interface FloatingPixels {
  docId: Id;
  target: { kind: 'tile'; tileId: Id; layerId: Id } | { kind: 'canvas'; layerId: Id };
  scale: number;
  smooth: boolean;
  bx: number;
  by: number;
  bw: number;
  bh: number;
  rgba: Uint8ClampedArray;
  baseRects: SelectionRect[];
  dx: number;
  dy: number;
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

export type EditorTool = 'select' | 'marquee' | 'bucket' | 'hand' | 'brush' | 'picker' | 'eraser' | 'transform';
export type BrushShape = 'circle' | 'square' | 'line';

/** 矩形选区：画布世界像素坐标，范围 [x, x+width) × [y, y+height)，并集语义 */
export interface SelectionRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type SelectionMode = 'replace' | 'add' | 'subtract' | 'intersect';
