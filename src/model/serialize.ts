import type { CanvasDocument, PixelLayer, TileLayer, TileInstance } from '../types';
import type { ManualCell, TilemapLayer, Tilemap } from '../tiles/tilemap/model';
import { blendLayer } from './document';

interface Block { path: string; size: number }
const MAX_BYTES = 512 * 1024 * 1024;
const MAX_META = 16 * 1024 * 1024;

// 只采样缩略图覆盖的像素，避免为每次备份分配整张合成图。
function preview(doc: CanvasDocument) {
  const scale = Math.min(1, 128 / Math.max(doc.width, doc.height));
  const width = Math.max(1, Math.round(doc.width * scale));
  const height = Math.max(1, Math.round(doc.height * scale));
  const pixels = new Uint8ClampedArray(width * height * 4);
  const xs = Array.from({ length: width }, (_, x) => Math.floor((x + 0.5) * doc.width / width));
  const ys = Array.from({ length: height }, (_, y) => Math.floor((y + 0.5) * doc.height / height));
  function draw(layers: PixelLayer[], x: number, y: number, w: number, h: number, opacity: number) {
    const left = xs.findIndex(v => v >= x), top = ys.findIndex(v => v >= y);
    if (left < 0 || top < 0 || xs[left] >= x + w || ys[top] >= y + h) return;
    let right = left, bottom = top;
    while (right < width && xs[right] < x + w) right++;
    while (bottom < height && ys[bottom] < y + h) bottom++;
    const sw = right - left, sh = bottom - top;
    const dest = new Uint8ClampedArray(sw * sh * 4);
    const sample = new Uint8ClampedArray(dest.length);
    for (const layer of layers) {
      if (!layer.visible || layer.role === 'reference') continue;
      let i = 0;
      for (let sy = top; sy < bottom; sy++) {
        const row = (ys[sy] - y) * w;
        for (let sx = left; sx < right; sx++) {
          const p = (row + xs[sx] - x) * 4;
          for (let c = 0; c < 4; c++) sample[i++] = layer.rgba[p + c];
        }
      }
      blendLayer(dest, sw, sh, sample, sw, sh, layer.opacity);
    }
    blendLayer(pixels, width, height, dest, sw, sh, opacity, left, top);
  }
  for (const layer of doc.layers) {
    if (!layer.visible) continue;
    if (layer.type === 'pixel') {
      if (layer.role !== 'reference') draw([layer], 0, 0, doc.width, doc.height, 1);
    } else {
      for (const t of layer.tiles) draw(t.layers, t.x, t.y, t.width, t.height, layer.opacity);
    }
  }
  return { width, height, pixels };
}

// IPC 帧头为三个 u32 LE（元数据长度、预览宽高），其后为预览 RGBA、UTF-8 元数据和有序条目。
// 读取工程时 Rust 跳过预览，宽高均返回 0。
export function serializeDocument(doc: CanvasDocument): Uint8Array {
  const blocks: Block[] = [];
  const buffers: (Uint8Array | Uint8ClampedArray)[] = [];
  let total = 0;
  function add(folder: string, ext: string, bytes: Uint8Array | Uint8ClampedArray) {
    const path = folder + '/' + blocks.length + '.' + ext;
    blocks.push({ path, size: bytes.length });
    buffers.push(bytes);
    total += bytes.length;
    if (total > MAX_BYTES) throw new Error('工程未压缩数据超过 512 MiB');
    return path;
  }
  function pixel({ rgba, ...layer }: PixelLayer, folder: string) {
    if (rgba.length !== layer.width * layer.height * 4) throw new Error('图层像素长度异常');
    return { ...layer, rgba: add(layer.role === 'reference' ? 'references' : folder, 'rgba', rgba) };
  }
  function mapLayer(layer: TilemapLayer, count: number) {
    if (layer.cells.length !== count) throw new Error('地图格子数量异常');
    const data = new DataView(new ArrayBuffer(count * (layer.mode === 'auto' ? 2 : 4)));
    const ids = new Map<string, number>();
    if (layer.mode === 'auto') {
      layer.cells.forEach((v, i) => data.setInt16(i * 2, v, true));
    } else {
      layer.cells.forEach((cell, i) => {
        if (!cell) return;
        if (!ids.has(cell.tileId)) ids.set(cell.tileId, ids.size + 1);
        const flags = cell.rot | (cell.flipX ? 4 : 0) | (cell.flipY ? 8 : 0);
        data.setUint32(i * 4, ids.get(cell.tileId)! * 16 + flags, true);
      });
    }
    return { ...layer, cells: add('tilemaps', 'bin', new Uint8Array(data.buffer)), ids: [...ids.keys()] };
  }
  const { savePath: _path, ...canvas } = doc;
  const layers = doc.layers.map(l => l.type === 'pixel' ? pixel(l, 'pixels') : {
    ...l, tiles: l.tiles.map(t => ({ ...t, layers: t.layers.map(p => pixel(p, 'tiles')) })),
  });
  const tilemaps = doc.tilemaps.map(m => ({ ...m, layers: m.layers.map(l => mapLayer(l, m.width * m.height)) }));
  const metadata = new TextEncoder().encode(JSON.stringify({ ...canvas, layers, tilemaps, blocks }));
  if (metadata.length > MAX_META) throw new Error('工程描述超过 16 MiB');
  const thumb = preview(doc);
  const start = 12 + thumb.pixels.length;
  const frame = new Uint8Array(start + metadata.length + total);
  const header = new DataView(frame.buffer);
  header.setUint32(0, metadata.length, true);
  header.setUint32(4, thumb.width, true);
  header.setUint32(8, thumb.height, true);
  frame.set(thumb.pixels, 12);
  frame.set(metadata, start);
  let offset = start + metadata.length;
  for (const bytes of buffers) {
    frame.set(bytes, offset);
    offset += bytes.length;
  }
  return frame;
}

type StoredPixel = Omit<PixelLayer, 'rgba'> & { rgba: string };
type StoredTile = Omit<TileInstance, 'layers'> & { layers: StoredPixel[] };
type StoredLayer = StoredPixel | (Omit<TileLayer, 'tiles'> & { tiles: StoredTile[] });
type StoredGrid = Omit<TilemapLayer, 'cells'> & { cells: string; ids: string[] };
type Metadata = Omit<CanvasDocument, 'layers' | 'tilemaps' | 'savePath'> & {
  blocks: Block[];
  layers: StoredLayer[];
  tilemaps: (Omit<Tilemap, 'layers'> & { layers: StoredGrid[] })[];
};

function check(ok: unknown, field: string): asserts ok {
  if (!ok) throw new Error('工程数据无效 · ' + field);
}
const positive = (v: number, max: number) => Number.isInteger(v) && v > 0 && v <= max;
const validId = (v: string) => typeof v === 'string' && v.length > 0;

export function deserializeDocument(frame: Uint8Array): CanvasDocument {
  check(frame instanceof Uint8Array && frame.length >= 12, '文件头');
  const header = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const length = header.getUint32(0, true);
  const w = header.getUint32(4, true), h = header.getUint32(8, true);
  const start = 12 + w * h * 4;
  let offset = start + length;
  check(w <= 128 && h <= 128 && length <= MAX_META && offset <= frame.length && frame.length - offset <= MAX_BYTES, '快照长度');
  const meta: Metadata = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(frame.subarray(start, offset)));
  const { blocks, layers, tilemaps, terrainSet } = meta;
  check(Array.isArray(blocks) && Array.isArray(layers) && Array.isArray(tilemaps), '工程目录');
  const seen = new Set<string>();
  function identity(item: { id: string; name: string }) {
    check(validId(item.id) && !seen.has(item.id) && typeof item.name === 'string', '对象编号或名称');
    seen.add(item.id);
  }
  function canvas(item: Metadata | StoredTile) {
    identity(item);
    check(positive(item.width, 8192) && positive(item.height, 8192) && Array.isArray(item.layers)
      && typeof item.showGrid === 'boolean' && Number.isInteger(item.gridSize) && item.gridSize >= 0, '画布尺寸或网格');
  }
  function layer(item: Pick<StoredLayer, 'id' | 'name' | 'visible' | 'opacity'>) {
    identity(item);
    check(typeof item.visible === 'boolean' && Number.isFinite(item.opacity) && item.opacity >= 0 && item.opacity <= 1, '图层属性');
  }
  canvas(meta);
  check(terrainSet && (terrainSet.geometry === undefined || ['ortho', 'iso'].includes(terrainSet.geometry))
    && (terrainSet.nextId === undefined || (Number.isInteger(terrainSet.nextId) && terrainSet.nextId >= 0 && terrainSet.nextId <= 32768))
    && Number.isInteger(terrainSet.baseTerrain)
    && validId(terrainSet.id) && ['edge', 'blob', 'dual-corner'].includes(terrainSet.mode)
    && positive(terrainSet.tileWidth, 8192) && positive(terrainSet.tileHeight, 8192)
    && Array.isArray(terrainSet.terrains) && terrainSet.terrains.every(t => Number.isInteger(t.id)
      && typeof t.name === 'string' && Array.isArray(t.color) && t.color.length === 4
      && t.color.every(v => Number.isInteger(v) && v >= 0 && v <= 255)), '地形集');

  let index = 0;
  function take(path: string, size: number, folder: string) {
    const entry = blocks[index];
    check(entry && entry.path === path && entry.size === size && offset + size <= frame.length
      && path === folder + '/' + index + (folder === 'tilemaps' ? '.bin' : '.rgba'), '二进制条目 ' + index);
    index++;
    const bytes = frame.subarray(offset, offset + size);
    offset += size;
    return bytes;
  }
  function pixel(p: StoredPixel, parent: Metadata | StoredTile, folder: string): PixelLayer {
    layer(p);
    const scale = p.resolutionScale;
    check(p.type === 'pixel' && positive(scale, 8) && p.role === (scale === 1 ? 'pixel' : 'reference')
      && p.width === parent.width * scale && p.height === parent.height * scale, '像素图层尺寸');
    const bytes = take(p.rgba, p.width * p.height * 4, scale > 1 ? 'references' : folder);
    return { ...p, rgba: new Uint8ClampedArray(bytes) };
  }
  function tile(t: StoredTile): TileInstance {
    canvas(t);
    check(Number.isSafeInteger(t.x) && Number.isSafeInteger(t.y) && Number.isFinite(t.createdAt), 'Tile 位置');
    if (t.terrain) check(t.terrain.terrainSetId === terrainSet.id && (Number.isInteger(t.terrain.terrain) || (terrainSet.mode === 'dual-corner' && t.terrain.terrain === undefined))
      && (t.terrain.enabled === undefined || typeof t.terrain.enabled === 'boolean')
      && Number.isFinite(t.terrain.probability) && t.terrain.probability >= 0 && t.terrain.peeringBits
      && Object.values(t.terrain.peeringBits).every(Number.isInteger), 'Tile 地形');
    return { ...t, layers: t.layers.map(p => pixel(p, t, 'tiles')) };
  }
  function grid({ cells: path, ids, ...g }: StoredGrid, count: number): TilemapLayer {
    layer(g);
    check((g.mode === 'auto' || g.mode === 'manual') && validId(g.tilesetId) && Array.isArray(ids) && ids.every(validId), '地图图层');
    const bytes = take(path, count * (g.mode === 'auto' ? 2 : 4), 'tilemaps');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (g.mode === 'auto') {
      if ('boundary' in g) check(Number.isInteger(g.boundary), '图层边界地形');
      const cells = new Int16Array(count);
      for (let i = 0; i < count; i++) cells[i] = view.getInt16(i * 2, true);
      return { ...g, mode: 'auto', cells };
    }
    const cells = new Array<ManualCell | null>(count).fill(null);
    for (let i = 0; i < count; i++) {
      const code = view.getUint32(i * 4, true);
      if (!code) continue;
      const tileId = ids[(code >>> 4) - 1];
      check(validId(tileId), '手动地图索引');
      cells[i] = { tileId, rot: (code & 3) as ManualCell['rot'], flipX: !!(code & 4), flipY: !!(code & 8) };
    }
    return { ...g, mode: 'manual', cells };
  }
  const doc: CanvasDocument = {
    id: meta.id, name: meta.name, savePath: meta.name + '.tilingo', width: meta.width, height: meta.height,
    gridSize: meta.gridSize, showGrid: meta.showGrid, terrainSet,
    layers: layers.map(l => {
      if (l.type === 'pixel') return pixel(l, meta, 'pixels');
      layer(l);
      check(l.type === 'tile' && Array.isArray(l.tiles), 'Tile 图层');
      return { ...l, tiles: l.tiles.map(tile) };
    }),
    tilemaps: tilemaps.map(m => {
      identity(m);
      check(positive(m.width, 8192) && positive(m.height, 8192) && positive(m.cellWidth, 8192)
        && positive(m.cellHeight, 8192) && ['ortho', 'iso', 'hex'].includes(m.geometry) && Array.isArray(m.layers), '地图尺寸或几何');
      return { ...m, layers: m.layers.map(l => grid(l, m.width * m.height)) };
    }),
  };
  check(index === blocks.length && offset === frame.length, '多余数据');
  return doc;
}
