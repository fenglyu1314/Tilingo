import type { ViewTransform } from '../types';
import type { Atlas } from './atlas';
import type { PreviewRenderer, PreviewScene } from './renderer';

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
      const tilePixels = new Uint8ClampedArray(slot.width * slot.height * 4);
      const stride = atlas.width * 4;
      for (let y = 0; y < slot.height; y++) {
        const start = (slot.y + y) * stride + slot.x * 4;
        tilePixels.set(atlas.data.subarray(start, start + slot.width * 4), y * slot.width * 4);
      }
      this.atlasCtx.putImageData(new ImageData(tilePixels, slot.width, slot.height), slot.x, slot.y);
    }
  }

  render(scene: PreviewScene, view: ViewTransform): void {
    const { atlas } = scene;
    this.uploadAtlas(atlas);
    const dpr = this.canvas.width / this.cssWidth;
    const cell = scene.cellSize * view.scale;
    const unit = cell / 32;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.ctx.imageSmoothingEnabled = false;
    this.ctx.clearRect(0, 0, this.cssWidth, this.cssHeight);
    for (let y = 0; y < scene.gridHeight; y++) {
      for (let x = 0; x < scene.gridWidth; x++) {
        const slot = atlas.slotOf(scene.cells[y * scene.gridWidth + x] ?? null);
        if (!slot) continue;
        const sx = x * cell + view.offsetX;
        const sy = y * cell + view.offsetY;
        const sw = slot.width * unit;
        const sh = slot.height * unit;
        if (sx + sw < 0 || sy + sh < 0 || sx > this.cssWidth || sy > this.cssHeight) continue;
        this.ctx.drawImage(this.atlasCanvas, slot.x, slot.y, slot.width, slot.height, sx, sy, sw, sh);
      }
    }
  }

  dispose(): void {
    // Canvas2D 无需显式释放资源
  }
}
