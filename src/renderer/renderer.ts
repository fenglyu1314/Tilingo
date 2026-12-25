import { Canvas2DRenderer } from './canvas2dRenderer';
import { WebGLRenderer } from './webglRenderer';
import type { Document, ViewTransform } from '../types';
import type { Atlas } from './atlas';

export interface PreviewRenderer {
  readonly kind: 'webgl2' | 'canvas2d';
  resize(cssWidth: number, cssHeight: number, dpr: number): void;
  render(doc: Document, atlas: Atlas, view: ViewTransform): void;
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
