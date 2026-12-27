import type { AffineMatrix, BrushShape, CanvasBase, CanvasDocument, CanvasLayer, Id, PixelLayer, RGBA, SelectionRect, TileInstance, TileLayer, TransformSampling } from '../types';

export const MAX_RESOLUTION_SCALE = 8;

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
    role: 'pixel',
    resolutionScale: 1,
    visible: true,
    opacity: 1,
    width,
    height,
    rgba: new Uint8ClampedArray(width * height * 4),
  };
}

/** 参考图图层：所在画布（文档或 Tile 子画布，D-031）W×H 的整数倍分辨率像素层（D-019 / D-020） */
export function createReferenceLayer(canvas: { width: number; height: number }, scale = 2, name = '参考图图层'): PixelLayer {
  const s = Math.max(2, Math.min(MAX_RESOLUTION_SCALE, Math.round(scale)));
  const layer = createPixelLayer(canvas.width * s, canvas.height * s, name);
  layer.role = 'reference';
  layer.resolutionScale = s;
  return layer;
}

export function isReferenceLayer(layer: CanvasLayer | undefined): boolean {
  return layer?.type === 'pixel' && layer.role === 'reference';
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
    layers: [base],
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

/** 原样深拷贝 Tile 实例（保留 id 与 createdAt），用于文档快照与撤销 */
export function cloneTileInstance(tile: TileInstance): TileInstance {
  return { ...tile, layers: tile.layers.map(clonePixelLayer) };
}

/** 复制出新的 Tile 实例：分配新 ID 与创建时间，内部图层与像素深拷贝并分配新图层 ID（D-005） */
export function duplicateTileInstance(tile: TileInstance): TileInstance {
  return {
    ...tile,
    id: newId(),
    createdAt: Date.now() + Math.random(),
    layers: tile.layers.map((l) => ({ ...clonePixelLayer(l), id: newId() })),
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

/** 合成任意像素画布（Tile 子画布复用）；参考图图层不参与合成（D-023 / D-031），只在 Tile 单独编辑时由视口单独绘制 */
export function compositeCanvas(canvas: CanvasBase<PixelLayer>): Uint8ClampedArray {
  const out = new Uint8ClampedArray(canvas.width * canvas.height * 4);
  for (const layer of canvas.layers) {
    if (!layer.visible || isReferenceLayer(layer)) continue;
    blendLayer(out, canvas.width, canvas.height, layer.rgba, layer.width, layer.height, layer.opacity);
  }
  return out;
}

/** 合成文档画布：TileLayer 内先递归合成 Tile 子画布，再按实例位置贴入并裁切到 W×H；参考图图层排除导出（D-023） */
export function compositeCanvasDocument(doc: CanvasDocument): Uint8ClampedArray {
  const out = new Uint8ClampedArray(doc.width * doc.height * 4);
  for (const layer of doc.layers) {
    if (!layer.visible || isReferenceLayer(layer)) continue;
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

/** 选区判定：x、y 为画布世界像素坐标（整数） */
export function inSelection(rects: SelectionRect[], x: number, y: number): boolean {
  for (const r of rects) {
    if (x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height) return true;
  }
  return false;
}

/** 由拖拽两端点构造选区，裁切到画布 W×H；空范围返回 null */
export function selectionRectFromPoints(
  ax: number, ay: number, bx: number, by: number, width: number, height: number,
): SelectionRect | null {
  const x0 = Math.max(0, Math.min(width, Math.floor(Math.min(ax, bx))));
  const y0 = Math.max(0, Math.min(height, Math.floor(Math.min(ay, by))));
  const x1 = Math.max(0, Math.min(width, Math.ceil(Math.max(ax, bx))));
  const y1 = Math.max(0, Math.min(height, Math.ceil(Math.max(ay, by))));
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null;
}

/** 加选：矩形并集用列表表示，判定按并集处理 */
export function addSelectionRect(rects: SelectionRect[], rect: SelectionRect): SelectionRect[] {
  return [...rects, rect];
}

/** 减选：把每个矩形沿交集边界拆成最多 4 块，去掉交集部分 */
export function subtractSelectionRect(rects: SelectionRect[], rect: SelectionRect): SelectionRect[] {
  const out: SelectionRect[] = [];
  for (const r of rects) {
    const ix0 = Math.max(r.x, rect.x);
    const iy0 = Math.max(r.y, rect.y);
    const ix1 = Math.min(r.x + r.width, rect.x + rect.width);
    const iy1 = Math.min(r.y + r.height, rect.y + rect.height);
    if (ix0 >= ix1 || iy0 >= iy1) { out.push(r); continue; }
    if (r.y < iy0) out.push({ x: r.x, y: r.y, width: r.width, height: iy0 - r.y });
    if (iy1 < r.y + r.height) out.push({ x: r.x, y: iy1, width: r.width, height: r.y + r.height - iy1 });
    if (r.x < ix0) out.push({ x: r.x, y: iy0, width: ix0 - r.x, height: iy1 - iy0 });
    if (ix1 < r.x + r.width) out.push({ x: ix1, y: iy0, width: r.x + r.width - ix1, height: iy1 - iy0 });
  }
  return out;
}

/** 相交选区：并集与原矩形相交，逐块保留交集部分，无交集时得到空选区 */
export function intersectSelectionRect(rects: SelectionRect[], rect: SelectionRect): SelectionRect[] {
  const out: SelectionRect[] = [];
  for (const r of rects) {
    const x0 = Math.max(r.x, rect.x);
    const y0 = Math.max(r.y, rect.y);
    const x1 = Math.min(r.x + r.width, rect.x + rect.width);
    const y1 = Math.min(r.y + r.height, rect.y + rect.height);
    if (x0 < x1 && y0 < y1) out.push({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
  }
  return out;
}

/** 像素缓冲写入掩码（缓冲像素坐标），选区为空时返回 undefined 表示不限制 */
export type PixelWriteMask = (x: number, y: number) => boolean;

export function writePixel(layer: PixelLayer, x: number, y: number, color: RGBA, erase: boolean, mask?: PixelWriteMask): void {
  if (x < 0 || y < 0 || x >= layer.width || y >= layer.height) return;
  if (mask && !mask(x, y)) return;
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

/** 清除 mask 允许的非透明像素（等同落笔 erase），返回实际改变的像素数 */
export function clearPixels(layer: PixelLayer, mask?: PixelWriteMask): number {
  let changed = 0;
  const { rgba, width, height } = layer;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (mask && !mask(x, y)) continue;
      const i = (y * width + x) * 4;
      if (rgba[i] === 0 && rgba[i + 1] === 0 && rgba[i + 2] === 0 && rgba[i + 3] === 0) continue;
      rgba[i] = 0;
      rgba[i + 1] = 0;
      rgba[i + 2] = 0;
      rgba[i + 3] = 0;
      changed++;
    }
  }
  return changed;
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
  mask?: PixelWriteMask,
): void {
  for (const cell of brushMask(shape, size)) {
    writePixel(layer, cx + cell.dx, cy + cell.dy, color, erase, mask);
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
  mask?: PixelWriteMask,
): void {
  let dx = Math.abs(x1 - x0);
  let dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx - dy;
  let x = x0;
  let y = y0;
  for (;;) {
    stampBrush(layer, x, y, size, color, erase, shape, mask);
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 > -dy) { err -= dy; x += sx; }
    if (e2 < dx) { err += dx; y += sy; }
  }
}

/**
 * 油漆桶：以 (x,y) 处 RGBA 为目标色，容差按 RGBA 各通道最大差值（0–255）比较。
 * contiguous=true 时 4 邻域洪水填充，false 时替换整层同色像素；两者都受 mask（选区）限制。
 * 与铅笔一致直接覆盖 RGBA（含 alpha），不做 alpha 混合（D-015）。
 */
export function floodFill(
  layer: PixelLayer, x: number, y: number, color: RGBA,
  tolerance = 0, contiguous = true, mask?: PixelWriteMask,
): boolean {
  const w = layer.width;
  const h = layer.height;
  const rgba = layer.rgba;
  if (x < 0 || y < 0 || x >= w || y >= h) return false;
  if (mask && !mask(x, y)) return false;
  const si = (y * w + x) * 4;
  const target: RGBA = [rgba[si], rgba[si + 1], rgba[si + 2], rgba[si + 3]];
  const matches = (i: number): boolean => Math.max(
    Math.abs(rgba[i] - target[0]), Math.abs(rgba[i + 1] - target[1]),
    Math.abs(rgba[i + 2] - target[2]), Math.abs(rgba[i + 3] - target[3]),
  ) <= tolerance;
  const write = (i: number) => {
    rgba[i] = color[0]; rgba[i + 1] = color[1]; rgba[i + 2] = color[2]; rgba[i + 3] = color[3];
  };
  let changed = false;
  if (!contiguous) {
    for (let py = 0; py < h; py++) {
      for (let px = 0; px < w; px++) {
        if (mask && !mask(px, py)) continue;
        const i = (py * w + px) * 4;
        if (!matches(i)) continue;
        if (color[0] === rgba[i] && color[1] === rgba[i + 1] && color[2] === rgba[i + 2] && color[3] === rgba[i + 3]) continue;
        write(i);
        changed = true;
      }
    }
    return changed;
  }
  const visited = new Uint8Array(w * h);
  const allowed = (px: number, py: number): boolean => px >= 0 && py >= 0 && px < w && py < h
    && (!mask || mask(px, py));
  const stack: number[] = [y * w + x];
  visited[y * w + x] = 1;
  while (stack.length) {
    const idx = stack.pop()!;
    const i = idx * 4;
    if (!matches(i)) continue;
    if (color[0] !== rgba[i] || color[1] !== rgba[i + 1] || color[2] !== rgba[i + 2] || color[3] !== rgba[i + 3]) {
      write(i);
      changed = true;
    }
    const px = idx % w;
    const py = (idx - px) / w;
    const neighbors = [
      px > 0 ? idx - 1 : -1,
      px + 1 < w ? idx + 1 : -1,
      py > 0 ? idx - w : -1,
      py + 1 < h ? idx + w : -1,
    ];
    for (const n of neighbors) {
      if (n < 0 || visited[n]) continue;
      visited[n] = 1;
      if (!allowed(n % w, (n - (n % w)) / w)) continue;
      if (matches(n * 4)) stack.push(n);
    }
  }
  return changed;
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

/** 单像素双线性采样（预乘 alpha，避免透明边缘出现暗边） */
function samplePixel(src: Uint8ClampedArray, width: number, height: number, sx: number, sy: number): RGBA {
  const x0 = Math.floor(sx);
  const y0 = Math.floor(sy);
  const fx = sx - x0;
  const fy = sy - y0;
  let pr = 0; let pg = 0; let pb = 0; let pa = 0;
  for (let oy = 0; oy < 2; oy++) {
    for (let ox = 0; ox < 2; ox++) {
      const x = x0 + ox;
      const y = y0 + oy;
      if (x < 0 || y < 0 || x >= width || y >= height) continue;
      const w = (ox ? fx : 1 - fx) * (oy ? fy : 1 - fy);
      if (w <= 0) continue;
      const i = (y * width + x) * 4;
      const a = src[i + 3] / 255;
      pr += src[i] * a * w;
      pg += src[i + 1] * a * w;
      pb += src[i + 2] * a * w;
      pa += a * w;
    }
  }
  if (pa <= 0) return [0, 0, 0, 0];
  return [Math.round(pr / pa), Math.round(pg / pa), Math.round(pb / pa), Math.round(Math.min(1, pa) * 255)];
}

function sampleAt(src: Uint8ClampedArray, width: number, height: number, sx: number, sy: number, sampling: TransformSampling): RGBA {
  if (sampling === 'nearest') {
    const x = Math.round(sx);
    const y = Math.round(sy);
    if (x < 0 || y < 0 || x >= width || y >= height) return [0, 0, 0, 0];
    const i = (y * width + x) * 4;
    return [src[i], src[i + 1], src[i + 2], src[i + 3]];
  }
  if (sx < -1 || sy < -1 || sx > width || sy > height) return [0, 0, 0, 0];
  return samplePixel(src, width, height, sx, sy);
}

/** 跨分辨率缩放（D-021）：保持画布视觉尺寸时按倍率比重采样源像素 */
export function resampleRgba(
  src: Uint8ClampedArray, srcWidth: number, srcHeight: number,
  dstWidth: number, dstHeight: number, smooth = false,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(dstWidth * dstHeight * 4);
  const sxScale = srcWidth / dstWidth;
  const syScale = srcHeight / dstHeight;
  const sampling: TransformSampling = smooth ? 'smooth' : 'nearest';
  for (let y = 0; y < dstHeight; y++) {
    const sy = (y + 0.5) * syScale - 0.5;
    for (let x = 0; x < dstWidth; x++) {
      const sx = (x + 0.5) * sxScale - 0.5;
      const c = sampleAt(src, srcWidth, srcHeight, sx, sy, sampling);
      const i = (y * dstWidth + x) * 4;
      out[i] = c[0]; out[i + 1] = c[1]; out[i + 2] = c[2]; out[i + 3] = c[3];
    }
  }
  return out;
}

/**
 * 将源像素经仿射矩阵一次性栅格化到目标图层缓冲（D-019 / D-022）。
 * 矩阵把源归一化坐标 [0,1]² 映射到画布世界像素坐标；目标缓冲坐标按 dstScale 换算回世界坐标。
 */
export function rasterizeAffine(
  dst: Uint8ClampedArray, dstWidth: number, dstHeight: number, dstScale: number,
  src: Uint8ClampedArray, srcWidth: number, srcHeight: number,
  matrix: AffineMatrix, sampling: TransformSampling, replace: boolean,
  mask?: PixelWriteMask,
): void {
  const { a, b, c, d, e, f } = matrix;
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-9) return;
  if (replace) {
    if (mask) {
      for (let y = 0; y < dstHeight; y++) {
        for (let x = 0; x < dstWidth; x++) {
          if (!mask(x, y)) continue;
          const di = (y * dstWidth + x) * 4;
          dst.fill(0, di, di + 4);
        }
      }
    } else dst.fill(0);
  }
  for (let y = 0; y < dstHeight; y++) {
    const wy = (y + 0.5) / dstScale;
    for (let x = 0; x < dstWidth; x++) {
      const wx = (x + 0.5) / dstScale;
      const dx = wx - e;
      const dy = wy - f;
      const u = (d * dx - c * dy) / det;
      const v = (-b * dx + a * dy) / det;
      const sx = u * srcWidth - 0.5;
      const sy = v * srcHeight - 0.5;
      if (sx < -1 || sy < -1 || sx > srcWidth || sy > srcHeight) continue;
      const cSrc = sampleAt(src, srcWidth, srcHeight, sx, sy, sampling);
      if (cSrc[3] === 0) continue;
      if (mask && !mask(x, y)) continue;
      const di = (y * dstWidth + x) * 4;
      if (replace) {
        dst[di] = cSrc[0]; dst[di + 1] = cSrc[1]; dst[di + 2] = cSrc[2]; dst[di + 3] = cSrc[3];
      } else {
        const sa = cSrc[3] / 255;
        const da = dst[di + 3] / 255;
        const outA = sa + da * (1 - sa);
        if (outA <= 0) continue;
        for (let ch = 0; ch < 3; ch++) {
          dst[di + ch] = Math.round((cSrc[ch] * sa + dst[di + ch] * da * (1 - sa)) / outA);
        }
        dst[di + 3] = Math.round(outA * 255);
      }
    }
  }
}

/** 选择/移动工具平移像素层内容，按图层缓冲像素坐标裁切（D-019） */
export function translateLayer(layer: PixelLayer, dx: number, dy: number, mask?: PixelWriteMask): void {
  const ix = Math.round(dx);
  const iy = Math.round(dy);
  if (ix === 0 || iy === 0) return;
  const w = layer.width;
  const h = layer.height;
  const before = mask ? layer.rgba : null;
  const out = new Uint8ClampedArray(layer.rgba.length);
  for (let y = 0; y < h; y++) {
    const sy = y - iy;
    if (sy < 0 || sy >= h) continue;
    for (let x = 0; x < w; x++) {
      const sx = x - ix;
      if (sx < 0 || sx >= w) continue;
      const si = (sy * w + sx) * 4;
      const di = (y * w + x) * 4;
      out[di] = layer.rgba[si];
      out[di + 1] = layer.rgba[si + 1];
      out[di + 2] = layer.rgba[si + 2];
      out[di + 3] = layer.rgba[si + 3];
    }
  }
  // 有选区时只平移选区内像素，选区外保持不动
  if (before && mask) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (mask(x, y)) continue;
        const i = (y * w + x) * 4;
        out[i] = before[i]; out[i + 1] = before[i + 1]; out[i + 2] = before[i + 2]; out[i + 3] = before[i + 3];
      }
    }
  }
  layer.rgba = out;
}

/** 从仿射矩阵取得四个角点（画布世界坐标，顺序：左上、右上、右下、左下） */
export function affineCorners(m: AffineMatrix): { x: number; y: number }[] {
  return [
    { x: m.e, y: m.f },
    { x: m.a + m.e, y: m.b + m.f },
    { x: m.a + m.c + m.e, y: m.b + m.d + m.f },
    { x: m.c + m.e, y: m.d + m.f },
  ];
}
