import { sampleNearest } from './surface';
import type { AffineMatrix, PixelLayer, RGBA, SelectionMask, SelectionMode, SelectionRect } from './types';

export type BrushShape = 'circle' | 'square' | 'line';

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

/** 选择/移动工具平移像素层内容，按图层缓冲像素坐标裁切（D-019） */
export function translateLayer(layer: PixelLayer, dx: number, dy: number, mask?: PixelWriteMask): void {
  const ix = Math.round(dx);
  const iy = Math.round(dy);
  if (ix === 0 && iy === 0) return;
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
