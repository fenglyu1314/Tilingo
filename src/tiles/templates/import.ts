import type { TemplateSlot, TemplateTile } from './model';

export interface ImageRGBA {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface ImportTemplateOptions {
  margin?: number;
  spacing?: number;
  namePrefix?: string;
}

export const CORNERS = ['TL', 'TR', 'BL', 'BR'] as const;

/** 以槽位顺序编码；未识别的角不计入覆盖率，也不冒充槽位 A。 */
function cornerSignature(corners: TemplateTile['corners'], slots: TemplateSlot[]) {
  let signature = 0;
  for (const key of CORNERS) {
    const slot = slots.findIndex((s) => s.key === corners[key]);
    if (slot < 0) return -1;
    signature = signature * slots.length + slot;
  }
  return signature;
}

export function changeCorner(tile: TemplateTile, key: typeof CORNERS[number], slot: string, slots: TemplateSlot[]) {
  const corners = { ...tile.corners, [key]: slot };
  const signature = cornerSignature(corners, slots);
  let name = tile.name;
  if (signature >= 0) {
    name = name.replace(/^(组合 \d+（签名 )\d+）$/, (_, prefix: string) => `${prefix}${signature}）`)
      .replace(/^模板 #?\d+$/, `模板 ${signature}`);
  }
  return { ...tile, corners, name };
}

export function inspectCorners(tiles: TemplateTile[], slots: TemplateSlot[]) {
  const base = slots.length;
  const groups = new Map<number, number[]>();
  const incomplete: number[] = [];
  const signatures = tiles.map((tile, i) => {
    const signature = cornerSignature(tile.corners, slots);
    if (signature < 0) { incomplete.push(i); return -1; }
    const group = groups.get(signature) ?? [];
    group.push(i);
    groups.set(signature, group);
    return signature;
  });
  const total = base ** 4;
  const missing = Array.from({ length: total }, (_, i) => i).filter((n) => !groups.has(n));
  const duplicates = [...groups.keys()].filter((n) => groups.get(n)!.length > 1);
  const describe = (n: number) => CORNERS.map((_, i) => slots[Math.floor(n / base ** (3 - i)) % base].key).join(' ');
  return { signatures, groups, incomplete, total, missing, duplicates, describe };
}

export type ImportedTemplate = ReturnType<typeof importTemplateFromPng>;

/** 四角内侧采样均色 → 最近的槽位色；极小切片的采样范围限制在各自半格内。 */
function classifyCorner(pixels: Uint8ClampedArray, w: number, h: number, right: boolean, bottom: boolean, slots: TemplateSlot[]) {
  const size = Math.min(w, h);
  const half = Math.max(1, Math.floor(size / 2));
  const span = Math.min(half, Math.max(2, Math.floor(size * 0.12)));
  const pad = Math.min(half - span, Math.max(2, Math.floor(size * 0.06)));
  const x0 = right ? w - pad - span : pad;
  const y0 = bottom ? h - pad - span : pad;
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = y0; y < y0 + span; y++) {
    for (let x = x0; x < x0 + span; x++) {
      const i = (y * w + x) * 4;
      const cr = pixels[i], cg = pixels[i + 1], cb = pixels[i + 2];
      if (pixels[i + 3] < 128) continue;
      // 忽略参考图的蓝色辅助线，但允许用户显式选取蓝色地形。
      if (cb > cr + 40 && cb > cg + 40 && !slots.some(({ color: c }) => c[2] > c[0] + 40 && c[2] > c[1] + 40)) continue;
      r += cr; g += cg; b += cb; n++;
    }
  }
  if (!n) return undefined;
  let best: string | undefined;
  let bestDist = Infinity;
  for (const s of slots) {
    const d = (r / n - s.color[0]) ** 2 + (g / n - s.color[1]) ** 2 + (b / n - s.color[2]) ** 2;
    if (d < bestDist) { bestDist = d; best = s.key; }
  }
  return best;
}

/** 保留原始像素；切分尺寸与保存尺寸来自同一次计算。 */
export function importTemplateFromPng(image: ImageRGBA, slots: TemplateSlot[], options: ImportTemplateOptions = {}) {
  const { margin = 0, spacing = 0 } = options;
  if (![margin, spacing].every((n) => Number.isInteger(n) && n >= 0 && n <= 1024)) {
    throw new Error('外边距和间距须为 0–1024 的整数');
  }
  const width = (image.width - margin * 2 - spacing * 3) / 4;
  const height = (image.height - margin * 2 - spacing * 3) / 4;
  if (width < 1 || height < 1 || !Number.isInteger(width) || !Number.isInteger(height)) {
    throw new Error('扣除边距和间距后，宽高须能等分成 4 × 4 个非空切片');
  }
  const tiles: TemplateTile[] = [];
  for (let i = 0; i < 16; i++) {
    const sx = margin + (i % 4) * (width + spacing);
    const sy = margin + Math.floor(i / 4) * (height + spacing);
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      const start = ((sy + y) * image.width + sx) * 4;
      rgba.set(image.rgba.subarray(start, start + width * 4), y * width * 4);
    }
    const corners: TemplateTile['corners'] = {};
    for (const key of CORNERS) {
      corners[key] = classifyCorner(rgba, width, height, key[1] === 'R', key[0] === 'B', slots);
    }
    tiles.push({ name: '', corners, rgba });
  }
  const report = inspectCorners(tiles, slots);
  tiles.forEach((tile, i) => {
    const signature = report.signatures[i];
    tile.name = `${options.namePrefix?.trim() || '模板'} ${signature < 0 ? `#${i + 1}` : signature}`;
  });
  return { width, height, tiles, ...report };
}
