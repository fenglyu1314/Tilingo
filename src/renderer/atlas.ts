import type { Id } from '../types';

export interface TileAsset {
  id: Id;
  name: string;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

export interface AtlasSlot {
  id: Id;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 支持不同宽高 Tile 的图集：按行装箱，按需扩容，仅标记变动项供局部上传 */
export class Atlas {
  private slots = new Map<Id, AtlasSlot>();
  private order: Id[] = [];
  private atlasWidth = 512;
  private atlasHeight = 512;
  private pixels = new Uint8ClampedArray(512 * 512 * 4);
  private dirty = new Set<Id>();

  get width(): number { return this.atlasWidth; }
  get height(): number { return this.atlasHeight; }
  get data(): Uint8ClampedArray { return this.pixels; }

  slotOf(id: Id | null): AtlasSlot | undefined {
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

  markDirty(id: Id): void {
    if (this.slots.has(id)) this.dirty.add(id);
  }

  private ensureCapacity(neededWidth: number, neededHeight: number): void {
    if (neededWidth <= this.atlasWidth && neededHeight <= this.atlasHeight) return;
    let w = this.atlasWidth;
    let h = this.atlasHeight;
    while (w < neededWidth || h < neededHeight) {
      w *= 2;
      h *= 2;
    }
    const resized = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < this.atlasHeight; y++) {
      const start = y * this.atlasWidth * 4;
      resized.set(this.pixels.subarray(start, start + this.atlasWidth * 4), y * w * 4);
    }
    this.atlasWidth = w;
    this.atlasHeight = h;
    this.pixels = resized;
    for (const slot of this.slots.values()) this.dirty.add(slot.id);
  }

  sync(tiles: TileAsset[]): void {
    const active = new Set(tiles.map((t) => t.id));
    for (const id of this.order) {
      if (!active.has(id)) {
        this.slots.delete(id);
        this.dirty.delete(id);
      }
    }
    this.order = tiles.map((t) => t.id);

    let cursorX = 0;
    let cursorY = 0;
    let rowHeight = 0;
    for (const tile of tiles) {
      const existing = this.slots.get(tile.id);
      let slot: AtlasSlot;
      if (existing && existing.width === tile.width && existing.height === tile.height) {
        slot = existing;
      } else {
        if (cursorX + tile.width > this.atlasWidth) {
          cursorX = 0;
          cursorY += rowHeight;
          rowHeight = 0;
        }
        this.ensureCapacity(cursorX + tile.width, cursorY + tile.height);
        slot = { id: tile.id, x: cursorX, y: cursorY, width: tile.width, height: tile.height };
        this.slots.set(tile.id, slot);
        cursorX += tile.width;
        rowHeight = Math.max(rowHeight, tile.height);
        this.dirty.add(tile.id);
      }
      if (this.dirty.has(tile.id)) {
        const stride = this.atlasWidth * 4;
        for (let y = 0; y < tile.height; y++) {
          const dst = (slot.y + y) * stride + slot.x * 4;
          this.pixels.set(tile.rgba.subarray(y * tile.width * 4, (y + 1) * tile.width * 4), dst);
        }
      }
    }
  }
}
