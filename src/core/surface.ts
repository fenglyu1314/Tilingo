import type { EditSurface, Id, LayerRole, PixelLayer, RGBA, Surface } from './types';

export const MAX_RESOLUTION_SCALE = 8;

export function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function createPixelLayer(width: number, height: number, name = '图层 1', role: LayerRole = 'pixel'): PixelLayer {
  return {
    id: newId(),
    name,
    type: 'pixel',
    role,
    resolutionScale: 1,
    visible: true,
    opacity: 1,
    width,
    height,
    rgba: new Uint8ClampedArray(width * height * 4),
  };
}

/** 参考图图层：所在 Surface W×H 的整数倍分辨率像素层（D-019 / D-020） */
export function createReferenceLayer(surface: { width: number; height: number }, scale = 2, name = '参考图图层'): PixelLayer {
  const s = Math.max(2, Math.min(MAX_RESOLUTION_SCALE, Math.round(scale)));
  const layer = createPixelLayer(surface.width * s, surface.height * s, name, 'reference');
  layer.resolutionScale = s;
  return layer;
}

export function isReferenceLayer(layer: PixelLayer | undefined | null): boolean {
  return !!layer && layer.role === 'reference';
}

export function fillLayer(layer: PixelLayer, color: RGBA): void {
  for (let i = 0; i < layer.rgba.length; i += 4) {
    layer.rgba[i] = color[0];
    layer.rgba[i + 1] = color[1];
    layer.rgba[i + 2] = color[2];
    layer.rgba[i + 3] = color[3];
  }
}

/** 新建单图层 Surface，首个像素图层以 background 填充 */
export function createSurface(width: number, height: number, background: RGBA = [0, 0, 0, 0], gridSize = 32): Surface {
  const base = createPixelLayer(width, height, '图层 1');
  fillLayer(base, background);
  return { width, height, gridSize, showGrid: true, layers: [base] };
}

export function clonePixelLayer(layer: PixelLayer): PixelLayer {
  return { ...layer, rgba: new Uint8ClampedArray(layer.rgba) };
}

/** 深拷贝 Surface（保留图层 id），用于快照与撤销 */
export function cloneSurface<T extends Surface>(surface: T): T {
  return { ...surface, layers: surface.layers.map(clonePixelLayer) };
}

/** 复制出新的 Surface：图层像素深拷贝并分配新图层 ID */
export function duplicateSurface<T extends Surface>(surface: T): T {
  return { ...surface, layers: surface.layers.map((l) => ({ ...clonePixelLayer(l), id: newId() })) };
}

/** 只保留 Surface 字段（剥离 id / name 等外层元数据） */
export function pickSurface(s: Surface): Surface {
  return { width: s.width, height: s.height, gridSize: s.gridSize, showGrid: s.showGrid, layers: s.layers };
}

export function withSurface<T extends EditSurface>(target: T, surface: Surface): T {
  return { ...target, width: surface.width, height: surface.height, gridSize: surface.gridSize, showGrid: surface.showGrid, layers: surface.layers };
}

/** source-over 混合，支持在目标缓冲中的偏移与裁切 */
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

/** 合成 Surface 为一张 W×H RGBA；参考图图层不参与合成（D-023 / D-031 / D-045） */
export function compositeSurface(surface: Surface): Uint8ClampedArray {
  const out = new Uint8ClampedArray(surface.width * surface.height * 4);
  for (const layer of surface.layers) {
    if (!layer.visible || isReferenceLayer(layer)) continue;
    blendLayer(out, surface.width, surface.height, layer.rgba, layer.width, layer.height, layer.opacity);
  }
  return out;
}

export function readPixel(layer: PixelLayer, x: number, y: number): RGBA | null {
  if (x < 0 || y < 0 || x >= layer.width || y >= layer.height) return null;
  const i = (y * layer.width + x) * 4;
  return [layer.rgba[i], layer.rgba[i + 1], layer.rgba[i + 2], layer.rgba[i + 3]];
}

export function findLayerById(layers: PixelLayer[], id: Id | null | undefined): PixelLayer | undefined {
  return id ? layers.find((l) => l.id === id) : undefined;
}

/** 最近邻采样（像素画只用最近邻）；sx / sy 为源像素中心坐标系，越界返回全透明 */
export function sampleNearest(src: Uint8ClampedArray, width: number, height: number, sx: number, sy: number): RGBA {
  const x = Math.round(sx);
  const y = Math.round(sy);
  if (x < 0 || y < 0 || x >= width || y >= height) return [0, 0, 0, 0];
  const i = (y * width + x) * 4;
  return [src[i], src[i + 1], src[i + 2], src[i + 3]];
}

/** 跨分辨率缩放（D-021）：按倍率比最近邻重采样源像素 */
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

/** 从 RGBA 缓冲裁出矩形区域（越界部分为透明） */
export function cropRgba(src: Uint8ClampedArray, srcWidth: number, srcHeight: number, x: number, y: number, w: number, h: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let j = 0; j < h; j++) {
    const sy = y + j;
    if (sy < 0 || sy >= srcHeight) continue;
    for (let i = 0; i < w; i++) {
      const sx = x + i;
      if (sx < 0 || sx >= srcWidth) continue;
      const si = (sy * srcWidth + sx) * 4;
      const di = (j * w + i) * 4;
      out[di] = src[si]; out[di + 1] = src[si + 1]; out[di + 2] = src[si + 2]; out[di + 3] = src[si + 3];
    }
  }
  return out;
}
