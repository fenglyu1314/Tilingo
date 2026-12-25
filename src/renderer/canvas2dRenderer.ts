import { TILE_SIZE, type Document, type ViewTransform } from '../types';
import type { Atlas } from './atlas';
import type { PreviewRenderer } from './renderer';

/** WebGL2 不可用时的兼容回退 */
export class Canvas2DRenderer implements PreviewRenderer {
  readonly kind = 'canvas2d' as const;
  private ctx: CanvasRenderingContext2D;
  private atlasCanvas = document.createElement('canvas');
  private atlasCtx: CanvasRenderingContext2D;
  private cssWidth = 512;
  private cssHeight = 512;

  constructor(private canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d', { alpha: true });
    const atlasCtx = this.atlasCanvas.getContext('2d', { willReadFrequently: false });
    if (!ctx || !atlasCtx) throw new Error('Canvas2D 不可用');
    this.ctx = ctx;
    this.atlasCtx = atlasCtx;
  }

  resize(cssWidth: number, cssHeight: number, dpr: number): void {
    this.cssWidth = cssWidth;
    this.cssHeight = cssHeight;
    const w = Math.round(cssWidth * dpr);
    const h = Math.round(cssHeight * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  private uploadAtlas(atlas: Atlas): void {
    if (this.atlasCanvas.width !== atlas.width || this.atlasCanvas.height !== atlas.height) {
      this.atlasCanvas.width = atlas.width;
      this.atlasCanvas.height = atlas.height;
      this.atlasCtx.putImageData(new ImageData(new Uint8ClampedArray(atlas.data), atlas.width, atlas.height), 0, 0);
      return;
    }
    for (const slot of atlas.takeDirtySlots()) {
      const rect = atlas.slotRect(slot);
      const tilePixels = new Uint8ClampedArray(TILE_SIZE * TILE_SIZE * 4);
      const stride = atlas.width * 4;
      for (let y = 0; y < TILE_SIZE; y++) {
        const start = (rect.y + y) * stride + rect.x * 4;
        tilePixels.set(atlas.data.subarray(start, start + TILE_SIZE * 4), y * TILE_SIZE * 4);
      }
      this.atlasCtx.putImageData(new ImageData(tilePixels, TILE_SIZE, TILE_SIZE), rect.x, rect.y);
    }
  }

  render(doc: Document, atlas: Atlas, view: ViewTransform): void {
    atlas.sync(doc);
    this.uploadAtlas(atlas);
    const dpr = this.canvas.width / this.cssWidth;
    const cell = TILE_SIZE * view.scale;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.ctx.imageSmoothingEnabled = false;
    this.ctx.clearRect(0, 0, this.cssWidth, this.cssHeight);
    for (let y = 0; y < doc.gridHeight; y++) {
      for (let x = 0; x < doc.gridWidth; x++) {
        const slot = atlas.slotOf(doc.grid[y * doc.gridWidth + x]?.tileId ?? null);
        if (slot === undefined) continue;
        const rect = atlas.slotRect(slot);
        const sx = x * cell + view.offsetX;
        const sy = y * cell + view.offsetY;
        if (sx + cell < 0 || sy + cell < 0 || sx > this.cssWidth || sy > this.cssHeight) continue;
        this.ctx.drawImage(this.atlasCanvas, rect.x, rect.y, TILE_SIZE, TILE_SIZE, sx, sy, cell, cell);
      }
    }
  }

  dispose(): void {
    // Canvas2D 无需显式释放资源
  }
}
