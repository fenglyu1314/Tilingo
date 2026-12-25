import { compositeTile } from '../model/document';
import { TILE_SIZE, type Document, type TileId } from '../types';

/** Tile 图集：按稳定槽位存放各 Tile 的合成结果，仅标记变动槽位供局部上传 */
export class Atlas {
  private cols = 8;
  private rows = 8;
  private pixels = new Uint8ClampedArray(8 * TILE_SIZE * 8 * TILE_SIZE * 4);
  private tileToSlot = new Map<TileId, number>();
  private slotToTile = new Map<number, TileId>();
  private dirtySlots = new Set<number>();

  get width(): number {
    return this.cols * TILE_SIZE;
  }

  get height(): number {
    return this.rows * TILE_SIZE;
  }

  get data(): Uint8ClampedArray {
    return this.pixels;
  }

  takeDirtySlots(): number[] {
    const slots = [...this.dirtySlots];
    this.dirtySlots.clear();
    return slots;
  }

  slotRect(slot: number): { x: number; y: number; size: number } {
    return {
      x: (slot % this.cols) * TILE_SIZE,
      y: Math.floor(slot / this.cols) * TILE_SIZE,
      size: TILE_SIZE,
    };
  }

  slotOf(tileId: TileId | null): number | undefined {
    return tileId ? this.tileToSlot.get(tileId) : undefined;
  }

  markDirty(tileId: TileId): void {
    const slot = this.tileToSlot.get(tileId);
    if (slot !== undefined) this.dirtySlots.add(slot);
  }

  private ensureCapacity(needed: number): void {
    const capacity = this.cols * this.rows;
    if (needed <= capacity) return;
    let newCols = this.cols;
    let newRows = this.rows;
    while (newCols * newRows < needed) {
      if (newCols === newRows) newCols *= 2;
      else newRows *= 2;
    }
    const resized = new Uint8ClampedArray(newCols * TILE_SIZE * newRows * TILE_SIZE * 4);
    const oldRowBytes = this.cols * TILE_SIZE * 4;
    for (let y = 0; y < this.rows * TILE_SIZE; y++) {
      const srcStart = y * oldRowBytes;
      resized.set(this.pixels.subarray(srcStart, srcStart + oldRowBytes), y * newCols * TILE_SIZE * 4);
    }
    this.cols = newCols;
    this.rows = newRows;
    this.pixels = resized;
    for (const slot of this.dirtySlots) this.dirtySlots.delete(slot);
    for (let i = 0; i < capacity; i++) this.dirtySlots.add(i);
  }

  /** 同步文档中的 Tile；只重烘焙新增或标记脏的槽位 */
  sync(doc: Document): void {
    const tiles = doc.tileLayer.tiles;
    this.ensureCapacity(tiles.length);
    const activeIds = new Set(tiles.map((t) => t.id));

    for (const [slot, tileId] of this.slotToTile) {
      if (!activeIds.has(tileId)) {
        this.slotToTile.delete(slot);
        this.tileToSlot.delete(tileId);
      }
    }

    for (const tile of tiles) {
      let slot = this.tileToSlot.get(tile.id);
      if (slot === undefined) {
        const used = new Set(this.slotToTile.keys());
        slot = 0;
        while (used.has(slot)) slot++;
        this.tileToSlot.set(tile.id, slot);
        this.slotToTile.set(slot, tile.id);
        this.dirtySlots.add(slot);
      }
      if (this.dirtySlots.has(slot)) {
        const composed = compositeTile(tile);
        const rect = this.slotRect(slot);
        const rowBytes = this.cols * TILE_SIZE * 4;
        for (let y = 0; y < TILE_SIZE; y++) {
          const dstStart = (rect.y + y) * rowBytes + rect.x * 4;
          this.pixels.set(composed.subarray(y * TILE_SIZE * 4, (y + 1) * TILE_SIZE * 4), dstStart);
        }
      }
    }
  }
}
