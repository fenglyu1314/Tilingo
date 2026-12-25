import type { BrushShape, CanvasBase, CanvasDocument, CanvasLayer, Id, PixelLayer, RGBA, TileInstance, TileLayer } from '../types';

export function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function createPixelLayer(width: number, height: number, name = '图层 1'): PixelLayer {
  return {
    id: newId(),
    name,
    type: 'pixel',
    visible: true,
    opacity: 1,
    width,
    height,
    rgba: new Uint8ClampedArray(width * height * 4),
  };
}

export function createTileLayer(name = 'Tile 图层'): TileLayer {
  return { id: newId(), name, type: 'tile', visible: true, opacity: 1, tiles: [] };
}

export function fillLayer(layer: PixelLayer, color: RGBA): void {
  for (let i = 0; i < layer.rgba.length; i += 4) {
    layer.rgba[i] = color[0];
    layer.rgba[i + 1] = color[1];
    layer.rgba[i + 2] = color[2];
    layer.rgba[i + 3] = color[3];
  }
}

export function createEmptyDocument(name: string, width: number, height: number, gridSize = 32, background: RGBA = [0, 0, 0, 0]): CanvasDocument {
  const base = createPixelLayer(width, height, '图层 1');
  fillLayer(base, background);
  return {
    id: newId(),
    name,
    savePath: `${name}.tilingo.json`,
    width,
    height,
    gridSize,
    showGrid: true,
    layers: [createTileLayer(), base],
  };
}

export function createTileInstance(width: number, height: number, name: string, x: number, y: number, gridSize = 32, background: RGBA = [0, 0, 0, 0]): TileInstance {
  const base = createPixelLayer(width, height, '图层 1');
  fillLayer(base, background);
  return {
    id: newId(),
    name,
    x,
    y,
    createdAt: Date.now() + Math.random(),
    width,
    height,
    gridSize,
    showGrid: true,
    layers: [base],
  };
}

export function clonePixelLayer(layer: PixelLayer): PixelLayer {
  return { ...layer, rgba: new Uint8ClampedArray(layer.rgba) };
}

export function cloneTileInstance(tile: TileInstance): TileInstance {
  return {
    ...tile,
    createdAt: Date.now() + Math.random(),
    layers: tile.layers.map(clonePixelLayer),
  };
}

export function cloneDocument(doc: CanvasDocument): CanvasDocument {
  return {
    ...doc,
    layers: doc.layers.map((layer) => layer.type === 'tile'
      ? { ...layer, tiles: layer.tiles.map(cloneTileInstance) }
      : clonePixelLayer(layer)),
  };
}

/** source-over 混合，支持在目标画布中的偏移与裁切 */
export function blendLayer(
  dst: Uint8ClampedArray,
  dstWidth: number,
  dstHeight: number,
  src: Uint8ClampedArray,
  srcWidth: number,
  srcHeight: number,
  opacity: number,
  offsetX = 0,
  offsetY = 0,
): void {
  if (opacity <= 0) return;
  const ox = Math.round(offsetX);
  const oy = Math.round(offsetY);
  const x0 = Math.max(0, -ox);
  const y0 = Math.max(0, -oy);
  const x1 = Math.min(srcWidth, dstWidth - ox);
  const y1 = Math.min(srcHeight, dstHeight - oy);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const si = (y * srcWidth + x) * 4;
      const sa = (src[si + 3] / 255) * opacity;
      if (sa <= 0) continue;
      const di = ((y + oy) * dstWidth + (x + ox)) * 4;
      const da = dst[di + 3] / 255;
      const outA = sa + da * (1 - sa);
      if (outA <= 0) continue;
      for (let c = 0; c < 3; c++) {
        dst[di + c] = Math.round((src[si + c] * sa + dst[di + c] * da * (1 - sa)) / outA);
      }
      dst[di + 3] = Math.round(outA * 255);
    }
  }
}

/** 合成任意像素画布（Tile 子画布复用） */
export function compositeCanvas(canvas: CanvasBase<PixelLayer>): Uint8ClampedArray {
  const out = new Uint8ClampedArray(canvas.width * canvas.height * 4);
  for (const layer of canvas.layers) {
    if (!layer.visible) continue;
    blendLayer(out, canvas.width, canvas.height, layer.rgba, layer.width, layer.height, layer.opacity);
  }
  return out;
}

/** 合成文档画布：TileLayer 内先递归合成 Tile 子画布，再按实例位置贴入并裁切到 W×H */
export function compositeCanvasDocument(doc: CanvasDocument): Uint8ClampedArray {
  const out = new Uint8ClampedArray(doc.width * doc.height * 4);
  for (const layer of doc.layers) {
    if (!layer.visible) continue;
    if (layer.type === 'pixel') {
      blendLayer(out, doc.width, doc.height, layer.rgba, layer.width, layer.height, layer.opacity);
    } else {
      for (const tile of layer.tiles) {
        const pixels = compositeCanvas(tile);
        blendLayer(out, doc.width, doc.height, pixels, tile.width, tile.height, layer.opacity, tile.x, tile.y);
      }
    }
  }
  return out;
}

export function writePixel(layer: PixelLayer, x: number, y: number, color: RGBA, erase: boolean): void {
  if (x < 0 || y < 0 || x >= layer.width || y >= layer.height) return;
  const i = (y * layer.width + x) * 4;
  if (erase) {
    layer.rgba[i] = 0;
    layer.rgba[i + 1] = 0;
    layer.rgba[i + 2] = 0;
    layer.rgba[i + 3] = 0;
  } else {
    layer.rgba[i] = color[0];
    layer.rgba[i + 1] = color[1];
    layer.rgba[i + 2] = color[2];
    layer.rgba[i + 3] = color[3];
  }
}

/** 硬边方形笔刷模板，直接覆盖目标像素 RGBA（含 alpha） */
/** 像素笔刷 mask：返回相对笔刷中心的像素偏移；落笔与悬停预览共用，后续自定义笔刷也复用此接口 */
export function brushMask(shape: BrushShape, size: number): { dx: number; dy: number }[] {
  const half = Math.floor(size / 2);
  const x0 = -half;
  const y0 = -half;
  const cells: { dx: number; dy: number }[] = [];
  if (shape === 'line') {
    for (let i = 0; i < size; i++) cells.push({ dx: x0 + i, dy: 0 });
    return cells;
  }
  if (shape === 'circle' && size >= 3) {
    const center = (size - 1) / 2;
    const radius = center + 0.4;
    for (let dy = 0; dy < size; dy++) {
      for (let dx = 0; dx < size; dx++) {
        if ((dx - center) ** 2 + (dy - center) ** 2 <= radius * radius) {
          cells.push({ dx: x0 + dx, dy: y0 + dy });
        }
      }
    }
    return cells;
  }
  for (let dy = 0; dy < size; dy++) {
    for (let dx = 0; dx < size; dx++) cells.push({ dx: x0 + dx, dy: y0 + dy });
  }
  return cells;
}

/** 按像素 mask 直接覆盖目标像素 RGBA（含 alpha） */
export function stampBrush(
  layer: PixelLayer,
  cx: number,
  cy: number,
  size: number,
  color: RGBA,
  erase: boolean,
  shape: BrushShape = 'square',
): void {
  for (const cell of brushMask(shape, size)) {
    writePixel(layer, cx + cell.dx, cy + cell.dy, color, erase);
  }
}

export function drawLine(
  layer: PixelLayer,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: RGBA,
  erase: boolean,
  size = 1,
  shape: BrushShape = 'square',
): void {
  let dx = Math.abs(x1 - x0);
  let dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx - dy;
  let x = x0;
  let y = y0;
  for (;;) {
    stampBrush(layer, x, y, size, color, erase, shape);
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 > -dy) { err -= dy; x += sx; }
    if (e2 < dx) { err += dx; y += sy; }
  }
}

export function readPixel(layer: PixelLayer, x: number, y: number): RGBA | null {
  if (x < 0 || y < 0 || x >= layer.width || y >= layer.height) return null;
  const i = (y * layer.width + x) * 4;
  return [layer.rgba[i], layer.rgba[i + 1], layer.rgba[i + 2], layer.rgba[i + 3]];
}

export function findLayerById(layers: PixelLayer[], id: Id): PixelLayer | undefined {
  return layers.find((l) => l.id === id);
}

export function findCanvasLayerById(layers: CanvasLayer[], id: Id | null): CanvasLayer | undefined {
  return layers.find((l) => l.id === id);
}

export function findFirstTileLayer(doc: CanvasDocument): TileLayer | undefined {
  return doc.layers.find((l): l is TileLayer => l.type === 'tile');
}

export function getTileById(doc: CanvasDocument, id: Id | null): TileInstance | undefined {
  if (!id) return undefined;
  for (const layer of doc.layers) {
    if (layer.type === 'tile') {
      const tile = layer.tiles.find((t) => t.id === id);
      if (tile) return tile;
    }
  }
  return undefined;
}

export function allTiles(doc: CanvasDocument): TileInstance[] {
  const result: TileInstance[] = [];
  for (const layer of doc.layers) {
    if (layer.type === 'tile') result.push(...layer.tiles);
  }
  return result;
}

/** 按图层列表自顶向下、Tile 图层内按创建顺序反向命中 */
export function hitTile(doc: CanvasDocument, wx: number, wy: number): TileInstance | undefined {
  for (let li = doc.layers.length - 1; li >= 0; li--) {
    const layer = doc.layers[li];
    if (layer.type !== 'tile' || !layer.visible) continue;
    const ordered = [...layer.tiles].sort((a, b) => b.createdAt - a.createdAt);
    for (const tile of ordered) {
      if (wx >= tile.x && wx < tile.x + tile.width && wy >= tile.y && wy < tile.y + tile.height) {
        return tile;
      }
    }
  }
  return undefined;
}

export function isTileReferenced(doc: CanvasDocument, tileId: Id): boolean {
  return allTiles(doc).some((t) => t.id === tileId);
}
