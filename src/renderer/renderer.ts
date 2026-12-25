import type { Id, ViewTransform } from '../types';
import type { Atlas } from './atlas';
import { Canvas2DRenderer } from './canvas2dRenderer';
import { WebGLRenderer } from './webglRenderer';

export interface PreviewScene {
  atlas: Atlas;
  cellSize: number; // 每格世界像素数，默认 32
  gridWidth: number;
  gridHeight: number;
  cells: (Id | null)[]; // 每格引用的 Tile ID
}

export interface PreviewRenderer {
  readonly kind: 'webgl2' | 'canvas2d';
  resize(cssWidth: number, cssHeight: number, dpr: number): void;
  render(scene: PreviewScene, view: ViewTransform): void;
  dispose(): void;
}

export function createPreviewRenderer(canvas: HTMLCanvasElement, preferWebGL2 = true): PreviewRenderer {
  if (preferWebGL2) {
    try {
      return new WebGLRenderer(canvas);
    } catch {
      // WebGL2 不可用时回退 Canvas2D
    }
  }
  return new Canvas2DRenderer(canvas);
}
