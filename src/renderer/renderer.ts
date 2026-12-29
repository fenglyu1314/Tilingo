import type { ViewTransform } from '../core/types';
import type { Atlas } from './atlas';
import { Canvas2DRenderer } from './canvas2dRenderer';
import { WebGLRenderer } from './webglRenderer';

/** 一次贴图：图集格位序号 + 世界坐标矩形 + 可选 2×2 变换（以 tile 中心为原点，y 向下） */
export interface Quad {
  slot: number;
  x: number;
  y: number;
  w: number;
  h: number;
  m: [number, number, number, number] | null;
}

/** 同一图集、同一不透明度的一批贴图（一个 Tilemap 图层） */
export interface QuadBatch {
  atlas: Atlas;
  opacity: number;
  quads: Quad[];
}

/** 共享 tile 渲染器：WebGL2 主路径，Canvas2D 回退（D-001），像素画最近邻 */
export interface TileRenderer {
  readonly kind: 'webgl2' | 'canvas2d';
  resize(cssWidth: number, cssHeight: number, dpr: number): void;
  render(batches: QuadBatch[], view: ViewTransform): void;
  dispose(): void;
}

export function createTileRenderer(canvas: HTMLCanvasElement, preferWebGL2 = true): TileRenderer {
  if (preferWebGL2) {
    try {
      return new WebGLRenderer(canvas);
    } catch {
      // WebGL2 不可用时回退 Canvas2D
    }
  }
  return new Canvas2DRenderer(canvas);
}

/** 目标四角（顺序：左上、右上、右下、左下）对应的源 uv（0..1）：按 2×2 变换的逆（正交矩阵的转置）映射 */
export function quadUv(m: Quad['m']): [number, number][] {
  if (!m) return [[0, 0], [1, 0], [1, 1], [0, 1]];
  const [a, b, c, d] = m;
  const corners: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  return corners.map(([x, y]) => [((a * x + c * y) + 1) / 2, ((b * x + d * y) + 1) / 2]);
}
