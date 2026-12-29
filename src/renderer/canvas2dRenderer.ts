import type { ViewTransform } from '../core/types';
import type { Atlas } from './atlas';
import type { QuadBatch, TileRenderer } from './renderer';

interface AtlasCanvas {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  generation: number;
}

/** WebGL2 不可用时的兼容回退 */
export class Canvas2DRenderer implements TileRenderer {
  readonly kind = 'canvas2d' as const;
  private ctx: CanvasRenderingContext2D;
  private atlases = new Map<Atlas, AtlasCanvas>();
  private cssWidth = 512;
  private cssHeight = 512;
  private canvas: HTMLCanvasElement;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) throw new Error('Canvas2D 不可用');
    this.ctx = ctx;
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

  private upload(atlas: Atlas): HTMLCanvasElement {
    let entry = this.atlases.get(atlas);
    if (!entry) {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas2D 不可用');
      entry = { canvas, ctx, generation: -1 };
      this.atlases.set(atlas, entry);
    }
    if (entry.generation !== atlas.generation || entry.canvas.width !== atlas.width || entry.canvas.height !== atlas.height) {
      entry.canvas.width = atlas.width;
      entry.canvas.height = atlas.height;
      entry.generation = atlas.generation;
      atlas.takeDirtySlots();
      entry.ctx.putImageData(new ImageData(new Uint8ClampedArray(atlas.data), atlas.width, atlas.height), 0, 0);
      return entry.canvas;
    }
    for (const slot of atlas.takeDirtySlots()) {
      const pixels = new Uint8ClampedArray(slot.width * slot.height * 4);
      const stride = atlas.width * 4;
      for (let y = 0; y < slot.height; y++) {
        const start = (slot.y + y) * stride + slot.x * 4;
        pixels.set(atlas.data.subarray(start, start + slot.width * 4), y * slot.width * 4);
      }
      entry.ctx.putImageData(new ImageData(pixels, slot.width, slot.height), slot.x, slot.y);
    }
    return entry.canvas;
  }

  render(batches: QuadBatch[], view: ViewTransform): void {
    const dpr = this.canvas.width / this.cssWidth;
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, this.cssWidth, this.cssHeight);
    const s = view.scale;
    for (const batch of batches) {
      const src = this.upload(batch.atlas);
      ctx.globalAlpha = batch.opacity;
      for (const q of batch.quads) {
        const slot = batch.atlas.slotAt(q.slot);
        if (!slot) continue;
        const sx = q.x * s + view.offsetX;
        const sy = q.y * s + view.offsetY;
        const sw = q.w * s;
        const sh = q.h * s;
        if (sx + sw < 0 || sy + sh < 0 || sx > this.cssWidth || sy > this.cssHeight) continue;
        if (!q.m) {
          ctx.drawImage(src, slot.x, slot.y, slot.width, slot.height, sx, sy, sw, sh);
          continue;
        }
        const [a, b, c, d] = q.m;
        ctx.save();
        ctx.translate(sx + sw / 2, sy + sh / 2);
        // m 作用于以中心为原点的 tile 坐标：(x, y) → (a·x + b·y, c·x + d·y)
        ctx.transform(a, c, b, d, 0, 0);
        ctx.drawImage(src, slot.x, slot.y, slot.width, slot.height, -sw / 2, -sh / 2, sw, sh);
        ctx.restore();
      }
    }
    ctx.globalAlpha = 1;
    const alive = new Set(batches.map((b) => b.atlas));
    for (const atlas of [...this.atlases.keys()]) if (!alive.has(atlas)) this.atlases.delete(atlas);
  }

  dispose(): void {
    this.atlases.clear();
  }
}
