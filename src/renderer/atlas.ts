import type { Id } from '../core/types';

/** 进入图集的一张 tile 图（合成结果）；version 变化即需重新上传 */
export interface AtlasImage {
  id: Id;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  version: number;
}

export interface AtlasSlot {
  id: Id;
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * 单个 Tileset 的贴图集：同尺寸 tile 按序号排成网格（格位 = 列表序号），只标记版本变化的格位供局部上传（§9）。
 * 列表或 tile 尺寸变化时整体重排（generation 递增，渲染器整张重传）。
 */
export class Atlas {
  private slots = new Map<Id, AtlasSlot>();
  private versions = new Map<Id, number>();
  private order: Id[] = [];
  private cellW = 0;
  private cellH = 0;
  private columns = 1;
  private atlasWidth = 1;
  private atlasHeight = 1;
  private pixels = new Uint8ClampedArray(4);
  private dirty = new Set<Id>();
  generation = 0;

  get width(): number { return this.atlasWidth; }
  get height(): number { return this.atlasHeight; }
  get data(): Uint8ClampedArray { return this.pixels; }

  slotAt(index: number): AtlasSlot | undefined {
    const id = this.order[index];
    return id ? this.slots.get(id) : undefined;
  }

  takeDirtySlots(): AtlasSlot[] {
    const result: AtlasSlot[] = [];
    for (const id of this.dirty) {
      const slot = this.slots.get(id);
      if (slot) result.push(slot);
    }
    this.dirty.clear();
    return result;
  }

  sync(images: AtlasImage[]): void {
    const cellW = Math.max(1, ...images.map((t) => t.width));
    const cellH = Math.max(1, ...images.map((t) => t.height));
    const sameLayout = cellW === this.cellW && cellH === this.cellH
      && images.length === this.order.length && images.every((t, i) => t.id === this.order[i]);
    if (!sameLayout) {
      this.cellW = cellW;
      this.cellH = cellH;
      this.columns = Math.max(1, Math.ceil(Math.sqrt(images.length)));
      const rows = Math.max(1, Math.ceil(images.length / this.columns));
      this.atlasWidth = this.columns * cellW;
      this.atlasHeight = rows * cellH;
      this.pixels = new Uint8ClampedArray(this.atlasWidth * this.atlasHeight * 4);
      this.order = images.map((t) => t.id);
      this.slots.clear();
      this.versions.clear();
      this.dirty.clear();
      this.generation += 1;
      images.forEach((t, i) => {
        this.slots.set(t.id, { id: t.id, x: (i % this.columns) * cellW, y: Math.floor(i / this.columns) * cellH, width: t.width, height: t.height });
      });
    }
    for (const img of images) {
      if (this.versions.get(img.id) === img.version) continue;
      this.versions.set(img.id, img.version);
      const slot = this.slots.get(img.id)!;
      const stride = this.atlasWidth * 4;
      for (let y = 0; y < img.height; y++) {
        this.pixels.set(img.rgba.subarray(y * img.width * 4, (y + 1) * img.width * 4), (slot.y + y) * stride + slot.x * 4);
      }
      if (sameLayout) this.dirty.add(img.id);
    }
  }
}
