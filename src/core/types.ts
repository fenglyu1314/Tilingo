/** 像素核公共类型：不含绘画工具、tile、地形、几何等任何上层概念（D-042） */

export type Id = string;

export interface ViewTransform {
  scale: number;
  offsetX: number; // CSS 像素
  offsetY: number; // CSS 像素
}

export type RGBA = [number, number, number, number];
export type LayerRole = 'pixel' | 'reference';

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

/** 像素表面（Surface）：宽高 + 网格辅助 + 图层栈；绘画文档与 tile 源都是 Surface */
export interface Surface {
  width: number;
  height: number;
  gridSize: number; // 网格辅助线尺寸（像素）
  showGrid: boolean;
  layers: PixelLayer[]; // 栈序：底 → 顶
}

/** 可被编辑会话编辑的具名 Surface */
export interface EditSurface extends Surface {
  id: Id;
  name: string;
}

/** 归一化源坐标 (u,v ∈ [0,1]) → 世界坐标的仿射矩阵 */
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

/** 矩形范围：世界像素坐标，范围 [x, x+width) × [y, y+height) */
export interface SelectionRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * 位图选区：世界像素坐标，覆盖 [x, x+width) × [y, y+height)，data[j * width + i] 非 0 表示选中。
 * 始终按选中像素的紧包围盒存储；空选区用 null 表示。
 */
export interface SelectionMask {
  x: number;
  y: number;
  width: number;
  height: number;
  data: Uint8Array;
}

export type SelectionMode = 'replace' | 'add' | 'subtract' | 'intersect';

/** 脏区（Surface 本地像素坐标），缺省表示整张 Surface */
export interface DirtyRect {
  x: number;
  y: number;
  width: number;
  height: number;
}
