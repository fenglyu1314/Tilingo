import { cloneLayerCells } from '../tiles/tilemap/model';
import { createTerrainSet } from '../tiles/terrain/model';
import type { AffineMatrix, BrushShape, CanvasBase, CanvasDocument, CanvasLayer, Id, PixelLayer, RGBA, SelectionMask, SelectionMode, SelectionRect, TileInstance, TileLayer, TransformSession } from '../types';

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
    savePath: `${name}.tilingo`,
    width,
    height,
    gridSize,
    showGrid: true,
    layers: [base],
    terrainSet: createTerrainSet('dual-corner', 32, 32),
    tilemaps: [],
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
  return {
    ...tile,
    layers: tile.layers.map(clonePixelLayer),
    terrain: tile.terrain ? { ...tile.terrain, peeringBits: { ...tile.terrain.peeringBits } } : undefined,
  };
}

/** 复制出新的 Tile 实例：分配新 ID 与创建时间，内部图层、像素与地形配置深拷贝并分配新图层 ID（D-055） */
export function duplicateTileInstance(tile: TileInstance): TileInstance {
  return {
    ...tile,
    id: newId(),
    createdAt: Date.now() + Math.random(),
    layers: tile.layers.map((l) => ({ ...clonePixelLayer(l), id: newId() })),
    terrain: tile.terrain ? { ...tile.terrain, peeringBits: { ...tile.terrain.peeringBits } } : undefined,
  };
}

export function cloneDocument(doc: CanvasDocument): CanvasDocument {
  return {
    ...doc,
    layers: doc.layers.map((layer) => layer.type === 'tile'
      ? { ...layer, tiles: layer.tiles.map(cloneTileInstance) }
      : clonePixelLayer(layer)),
    terrainSet: { ...doc.terrainSet, terrains: doc.terrainSet.terrains.map((t) => ({ ...t, color: [...t.color] as RGBA })) },
    tilemaps: doc.tilemaps.map((m) => ({ ...m, layers: m.layers.map((l) => cloneLayerCells(l)) })),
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

/** 选区判定：x、y 为画布世界像素坐标（整数）；空选区恒为 false */
export function inSelection(sel: SelectionMask | null, x: number, y: number): boolean {
  if (!sel) return false;
  const i = x - sel.x;
  const j = y - sel.y;
  if (i < 0 || j < 0 || i >= sel.width || j >= sel.height) return false;
  return sel.data[j * sel.width + i] !== 0;
}

/** 矩形 → 位图选区 */
export function selectionFromRect(rect: SelectionRect): SelectionMask | null {
  if (rect.width <= 0 || rect.height <= 0) return null;
  return { ...rect, data: new Uint8Array(rect.width * rect.height).fill(1) };
}

/** 收紧到选中像素的包围盒；没有选中像素时返回 null */
export function cropSelection(sel: SelectionMask): SelectionMask | null {
  const { width: w, height: h, data } = sel;
  let x0 = w; let y0 = h; let x1 = -1; let y1 = -1;
  for (let j = 0; j < h; j++) {
    const row = j * w;
    for (let i = 0; i < w; i++) {
      if (!data[row + i]) continue;
      if (i < x0) x0 = i;
      if (i > x1) x1 = i;
      if (j < y0) y0 = j;
      if (j > y1) y1 = j;
    }
  }
  if (x1 < 0) return null;
  if (x0 === 0 && y0 === 0 && x1 === w - 1 && y1 === h - 1) return sel;
  const nw = x1 - x0 + 1;
  const nh = y1 - y0 + 1;
  const out = new Uint8Array(nw * nh);
  for (let j = 0; j < nh; j++) out.set(data.subarray((j + y0) * w + x0, (j + y0) * w + x0 + nw), j * nw);
  return { x: sel.x + x0, y: sel.y + y0, width: nw, height: nh, data: out };
}

/** 选区与矩形按模式合成（新选区 / 加选 / 减选 / 相交），结果为空时返回 null */
export function combineSelection(prev: SelectionMask | null, rect: SelectionRect, mode: SelectionMode): SelectionMask | null {
  if (mode === 'replace' || (!prev && mode === 'add')) return selectionFromRect(rect);
  if (!prev) return null;
  const rx1 = rect.x + rect.width;
  const ry1 = rect.y + rect.height;
  if (mode === 'add') {
    const x0 = Math.min(prev.x, rect.x);
    const y0 = Math.min(prev.y, rect.y);
    const w = Math.max(prev.x + prev.width, rx1) - x0;
    const h = Math.max(prev.y + prev.height, ry1) - y0;
    const data = new Uint8Array(w * h);
    for (let j = 0; j < prev.height; j++) {
      data.set(prev.data.subarray(j * prev.width, (j + 1) * prev.width), (j + prev.y - y0) * w + (prev.x - x0));
    }
    for (let j = rect.y - y0; j < ry1 - y0; j++) data.fill(1, j * w + rect.x - x0, j * w + rx1 - x0);
    return { x: x0, y: y0, width: w, height: h, data };
  }
  const data = new Uint8Array(prev.data);
  for (let j = 0; j < prev.height; j++) {
    const wy = prev.y + j;
    const rowInside = wy >= rect.y && wy < ry1;
    const row = j * prev.width;
    for (let i = 0; i < prev.width; i++) {
      const wx = prev.x + i;
      const inside = rowInside && wx >= rect.x && wx < rx1;
      if (mode === 'subtract' ? inside : !inside) data[row + i] = 0;
    }
  }
  return cropSelection({ ...prev, data });
}

/** 平移选区（世界像素整数偏移） */
export function translateSelection(sel: SelectionMask, dx: number, dy: number): SelectionMask {
  return { ...sel, x: sel.x + dx, y: sel.y + dy };
}

/** 裁切选区到世界坐标范围 [x0, x1) × [y0, y1)，结果为空时返回 null */
export function clipSelection(sel: SelectionMask, x0: number, y0: number, x1: number, y1: number): SelectionMask | null {
  if (sel.x >= x0 && sel.y >= y0 && sel.x + sel.width <= x1 && sel.y + sel.height <= y1) return sel;
  const left = Math.max(x0, sel.x);
  const top = Math.max(y0, sel.y);
  const right = Math.min(x1, sel.x + sel.width);
  const bottom = Math.min(y1, sel.y + sel.height);
  if (right <= left || bottom <= top) return null;
  const w = right - left;
  const h = bottom - top;
  const data = new Uint8Array(w * h);
  for (let j = 0; j < h; j++) {
    const src = (top - sel.y + j) * sel.width + (left - sel.x);
    data.set(sel.data.subarray(src, src + w), j * w);
  }
  return cropSelection({ x: left, y: top, width: w, height: h, data });
}

/**
 * 选区随仿射矩阵变换：bounds 为矩阵单位方形对应的源范围（世界像素），矩阵把归一化源坐标映射到世界坐标。
 * 逐个目标像素中心反算回源选区做最近邻判定，旋转 / 斜切后得到精确形状；与 rasterizeAffine 的最近邻采样一致。
 */
export function transformSelection(sel: SelectionMask, bounds: SelectionRect, matrix: AffineMatrix): SelectionMask | null {
  const { a, b, c, d, e, f } = matrix;
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-9 || bounds.width <= 0 || bounds.height <= 0) return null;
  const corners = affineCorners(matrix);
  const x0 = Math.floor(Math.min(...corners.map((p) => p.x)));
  const y0 = Math.floor(Math.min(...corners.map((p) => p.y)));
  const x1 = Math.ceil(Math.max(...corners.map((p) => p.x)));
  const y1 = Math.ceil(Math.max(...corners.map((p) => p.y)));
  const w = x1 - x0;
  const h = y1 - y0;
  if (w <= 0 || h <= 0) return null;
  const data = new Uint8Array(w * h);
  for (let j = 0; j < h; j++) {
    const dy = y0 + j + 0.5 - f;
    for (let i = 0; i < w; i++) {
      const dx = x0 + i + 0.5 - e;
      const u = (d * dx - c * dy) / det;
      const v = (-b * dx + a * dy) / det;
      if (u < 0 || v < 0 || u >= 1 || v >= 1) continue;
      if (inSelection(sel, bounds.x + Math.floor(u * bounds.width), bounds.y + Math.floor(v * bounds.height))) data[j * w + i] = 1;
    }
  }
  return cropSelection({ x: x0, y: y0, width: w, height: h, data });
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

/** 将平铺区的整数坐标映射到原图，包括负方向的副本。 */
export function wrapPixel(value: number, size: number) {
  return ((value % size) + size) % size;
}

export function stampBrush(
  layer: PixelLayer,
  cx: number,
  cy: number,
  size: number,
  color: RGBA,
  erase: boolean,
  shape: BrushShape = 'square',
  mask?: PixelWriteMask,
  wrap = false,
): void {
  for (const cell of brushMask(shape, size)) {
    const x = cx + cell.dx, y = cy + cell.dy;
    // 先映射到实际像素，再进行选区判断，保留跨边界笔刷的形状。
    writePixel(layer, wrap ? wrapPixel(x, layer.width) : x,
      wrap ? wrapPixel(y, layer.height) : y, color, erase, mask);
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
  wrap = false,
): void {
  let dx = Math.abs(x1 - x0);
  let dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx - dy;
  let x = x0;
  let y = y0;
  for (;;) {
    stampBrush(layer, x, y, size, color, erase, shape, mask, wrap);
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

/** 只合成命中位置的 RGBA，坐标保留小数以定位高清参考图的源像素。 */
export function sampleCanvasColor(
  frame: CanvasBase<CanvasLayer>, x: number, y: number,
  options: { allLayers: boolean; activeId: Id | null; hideReferences?: boolean; peekReference?: boolean },
): RGBA | null {
  if (!(x >= 0 && y >= 0 && x < frame.width && y < frame.height)) return null;
  const { allLayers, activeId, hideReferences, peekReference } = options;
  const result = new Uint8ClampedArray(4);
  let found = false;
  for (const layer of frame.layers) {
    if (!layer.visible || (!allLayers && layer.id !== activeId)) continue;
    const reference = isReferenceLayer(layer);
    if (peekReference ? !reference : hideReferences && reference) continue;
    found = true;
    if (layer.type === 'pixel') {
      const px = Math.floor(x * layer.resolutionScale);
      const py = Math.floor(y * layer.resolutionScale);
      if (!allLayers) return readPixel(layer, px, py);
      const i = (py * layer.width + px) * 4;
      blendLayer(result, 1, 1, layer.rgba.subarray(i, i + 4), 1, 1, peekReference ? 1 : layer.opacity);
      continue;
    }
    // 主画布逐个叠放 Tile，内部参考图只在单独编辑时显示。
    for (const tile of layer.tiles) {
      const tx = Math.floor(x - tile.x), ty = Math.floor(y - tile.y);
      if (tx < 0 || ty < 0 || tx >= tile.width || ty >= tile.height) continue;
      const src = new Uint8ClampedArray(4);
      for (const sub of tile.layers) {
        if (!sub.visible || isReferenceLayer(sub)) continue;
        const i = (ty * sub.width + tx) * 4;
        blendLayer(src, 1, 1, sub.rgba.subarray(i, i + 4), 1, 1, sub.opacity);
      }
      blendLayer(result, 1, 1, src, 1, 1, allLayers ? layer.opacity : 1);
    }
  }
  return found || allLayers ? [result[0], result[1], result[2], result[3]] : null;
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

/** 按图层顺序返回与框相交的完整对象，贴边不算命中。 */
export function selectTileRect(layer: TileLayer, previous: ReadonlySet<Id>, rect: SelectionRect | null, mode: SelectionMode): Id[] {
  if (!layer.visible) return [];
  return layer.tiles.filter(t => {
    const hit = rect && t.x < rect.x + rect.width && t.x + t.width > rect.x
      && t.y < rect.y + rect.height && t.y + t.height > rect.y;
    const selected = previous.has(t.id);
    switch (mode) {
      case 'replace': return hit;
      case 'add': return selected || hit;
      case 'subtract': return selected && !hit;
      case 'intersect': return selected && hit;
    }
  }).map(t => t.id);
}

export function hasManualTileReferences(doc: CanvasDocument, ids: ReadonlySet<Id>): boolean {
  return doc.tilemaps.some(map => map.layers.some(layer =>
    layer.mode === 'manual' && layer.cells.some(cell => cell && ids.has(cell.tileId))));
}

export function duplicateTiles(tiles: TileInstance[], dx: number, dy: number): TileInstance[] {
  const created = Date.now();
  const order = new Map([...tiles].sort((a, b) => a.createdAt - b.createdAt).map((t, i) => [t.id, i]));
  return tiles.map(t => ({
    ...duplicateTileInstance(t), name: t.name + ' 副本', x: t.x + dx, y: t.y + dy,
    createdAt: created + order.get(t.id)! / tiles.length,
  }));
}

export function isTileReferenced(doc: CanvasDocument, tileId: Id): boolean {
  return allTiles(doc).some((t) => t.id === tileId);
}

/** 最近邻采样（像素画只用最近邻，不做平滑插值）；sx / sy 为源像素中心坐标系，越界返回全透明 */
function sampleNearest(src: Uint8ClampedArray, width: number, height: number, sx: number, sy: number): RGBA {
  const x = Math.round(sx);
  const y = Math.round(sy);
  if (x < 0 || y < 0 || x >= width || y >= height) return [0, 0, 0, 0];
  const i = (y * width + x) * 4;
  return [src[i], src[i + 1], src[i + 2], src[i + 3]];
}

/** 跨分辨率缩放（D-021）：保持画布视觉尺寸时按倍率比最近邻重采样源像素 */
export function resampleRgba(
  src: Uint8ClampedArray, srcWidth: number, srcHeight: number,
  dstWidth: number, dstHeight: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(dstWidth * dstHeight * 4);
  const sxScale = srcWidth / dstWidth;
  const syScale = srcHeight / dstHeight;
  for (let y = 0; y < dstHeight; y++) {
    const sy = (y + 0.5) * syScale - 0.5;
    for (let x = 0; x < dstWidth; x++) {
      const sx = (x + 0.5) * sxScale - 0.5;
      const c = sampleNearest(src, srcWidth, srcHeight, sx, sy);
      const i = (y * dstWidth + x) * 4;
      out[i] = c[0]; out[i + 1] = c[1]; out[i + 2] = c[2]; out[i + 3] = c[3];
    }
  }
  return out;
}

/**
 * 将源像素经仿射矩阵一次性栅格化到目标图层缓冲（D-019 / D-022），逐目标像素中心反算后最近邻采样。
 * 矩阵把源归一化坐标 [0,1]² 映射到画布世界像素坐标；目标缓冲坐标按 dstScale 换算回世界坐标。
 */
export function rasterizeAffine(
  dst: Uint8ClampedArray, dstWidth: number, dstHeight: number, dstScale: number,
  src: Uint8ClampedArray, srcWidth: number, srcHeight: number,
  matrix: AffineMatrix, replace: boolean,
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
  // 只遍历变换框覆盖的目标像素（外扩一个源像素的采样范围），框外像素反算必落在源范围外，结果与全量遍历一致
  const corners = affineCorners(matrix);
  const margin = (Math.hypot(a, b) / srcWidth + Math.hypot(c, d) / srcHeight) * dstScale + 1;
  const x0 = Math.max(0, Math.floor(Math.min(...corners.map((p) => p.x)) * dstScale - margin));
  const y0 = Math.max(0, Math.floor(Math.min(...corners.map((p) => p.y)) * dstScale - margin));
  const x1 = Math.min(dstWidth, Math.ceil(Math.max(...corners.map((p) => p.x)) * dstScale + margin));
  const y1 = Math.min(dstHeight, Math.ceil(Math.max(...corners.map((p) => p.y)) * dstScale + margin));
  for (let y = y0; y < y1; y++) {
    const wy = (y + 0.5) / dstScale;
    for (let x = x0; x < x1; x++) {
      const wx = (x + 0.5) / dstScale;
      const dx = wx - e;
      const dy = wy - f;
      const u = (d * dx - c * dy) / det;
      const v = (-b * dx + a * dy) / det;
      const sx = u * srcWidth - 0.5;
      const sy = v * srcHeight - 0.5;
      if (sx < -1 || sy < -1 || sx > srcWidth || sy > srcHeight) continue;
      const cSrc = sampleNearest(src, srcWidth, srcHeight, sx, sy);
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

/** 选区写入掩码：把图层缓冲像素按倍率换算成画布世界像素再做选区判定；无选区返回 undefined（不限制） */
export function selectionWriteMask(sel: SelectionMask | null, originX = 0, originY = 0, scale = 1): PixelWriteMask | undefined {
  if (!sel) return undefined;
  return (x, y) => inSelection(sel, Math.floor(x / scale) + originX, Math.floor(y / scale) + originY);
}

/** 自由变换第一步：选区变换时剪切目标层原选区内像素（整层 / 粘贴会话不处理）；只依赖会话选区，可在变换过程中缓存 */
export function cutTransformSource(t: TransformSession, layer: PixelLayer, originX: number, originY: number): void {
  if (t.selection) clearPixels(layer, selectionWriteMask(t.selection.mask, originX, originY, layer.resolutionScale || 1));
}

/**
 * 自由变换第二步：按矩阵把变换源栅格化写入目标层（提交与实时预览共用，保证预览即最终像素）。
 * 选区变换按变换后选区 source-over 写入（变换后选区为空时不写入）；整层变换按 replace 清空重写；
 * 粘贴会话按 pasteSelection（当前选区）限制写入范围。matrix 需已换算到目标层所在画布的本地世界坐标。
 */
export function writeTransformResult(
  t: TransformSession, layer: PixelLayer, matrix: AffineMatrix, originX: number, originY: number,
  nextSelection: SelectionMask | null, pasteSelection: SelectionMask | null,
): void {
  const n = layer.resolutionScale || 1;
  const { rgba, width, height } = layer;
  if (t.selection) {
    const mask = nextSelection ? selectionWriteMask(nextSelection, originX, originY, n) : () => false;
    rasterizeAffine(rgba, width, height, n, t.source.rgba, t.source.width, t.source.height, matrix, false, mask);
    return;
  }
  rasterizeAffine(
    rgba, width, height, n, t.source.rgba, t.source.width, t.source.height, matrix, t.replace,
    selectionWriteMask(pasteSelection, originX, originY, n),
  );
}

/** 选区变换后的选区：位图按矩阵精确变换（含旋转 / 斜切），再裁切到可编辑范围 [x0,x1)×[y0,y1) */
export function transformedSessionSelection(t: TransformSession, x0: number, y0: number, x1: number, y1: number): SelectionMask | null {
  if (!t.selection) return null;
  const moved = transformSelection(t.selection.mask, t.selection.bounds, t.matrix);
  return moved ? clipSelection(moved, x0, y0, x1, y1) : null;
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
