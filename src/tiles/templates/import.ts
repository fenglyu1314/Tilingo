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

export interface ImportedTemplate {
  tiles: TemplateTile[];
  signatures: number[];
  missing: number[];
  duplicates: number[];
}

/** 最近邻缩放单个切片 */
function nearestResize(src: ImageRGBA, sx: number, sy: number, sw: number, sh: number, dw: number, dh: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const py = sy + Math.min(sh - 1, Math.floor((y + 0.5) * sh / dh));
    for (let x = 0; x < dw; x++) {
      const px = sx + Math.min(sw - 1, Math.floor((x + 0.5) * sw / dw));
      const si = (py * src.width + px) * 4;
      const di = (y * dw + x) * 4;
      out[di] = src.rgba[si]; out[di + 1] = src.rgba[si + 1];
      out[di + 2] = src.rgba[si + 2]; out[di + 3] = src.rgba[si + 3];
    }
  }
  return out;
}

/** 四角内侧小窗口众数色 → 最近的模板槽位 key（避开格线、描边与点缀） */
function classifyCorner(pixels: Uint8ClampedArray, w: number, h: number, cornerX: number, cornerY: number, slots: TemplateSlot[]): string {
  const pad = Math.max(2, Math.floor(Math.min(w, h) * 0.06));
  const span = Math.max(2, Math.floor(Math.min(w, h) * 0.12));
  const x0 = cornerX < 0.5 ? pad : Math.max(0, w - pad - span);
  const y0 = cornerY < 0.5 ? pad : Math.max(0, h - pad - span);
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = y0; y < Math.min(h, y0 + span); y++) {
    for (let x = x0; x < Math.min(w, x0 + span); x++) {
      const i = (y * w + x) * 4;
      const a = pixels[i + 3];
      const cr = pixels[i], cg = pixels[i + 1], cb = pixels[i + 2];
      if (a < 128 || (cb > cr + 40 && cb > cg + 40)) continue;
      r += cr; g += cg; b += cb; n++;
    }
  }
  if (!n) return slots[0].key;
  const avg: [number, number, number] = [r / n, g / n, b / n];
  let best = slots[0].key;
  let bestDist = Infinity;
  for (const s of slots) {
    const d = (avg[0] - s.color[0]) ** 2 + (avg[1] - s.color[1]) ** 2 + (avg[2] - s.color[2]) ** 2;
    if (d < bestDist) { bestDist = d; best = s.key; }
  }
  return best;
}

/** 四角槽位索引编码：base = 槽位数；2 槽位时与 DUAL_BIT 规范签名一致（TL·8+TR·4+BL·2+BR·1） */
function encodeSignature(indices: number[], base: number): number {
  return indices[0] * base ** 3 + indices[1] * base ** 2 + indices[2] * base + indices[3];
}

/**
 * 从 4×4 PNG 导入模板：按模板自身槽位色识别四角，产出自带槽位邻接位数据的 TemplateTile[]。
 * 不依赖任何地形集；创建 Tile 时再由用户把槽位映射到目标地形集的具体地形。
 */
export function importTemplateFromPng(
  image: ImageRGBA,
  slots: TemplateSlot[],
  options: ImportTemplateOptions = {},
): ImportedTemplate {
  const margin = Math.max(0, Math.floor(options.margin ?? 0));
  const spacing = Math.max(0, Math.floor(options.spacing ?? 0));
  let sw = Math.floor((image.width - margin * 2 - spacing * 3) / 4);
  let sh = Math.floor((image.height - margin * 2 - spacing * 3) / 4);
  if (sw < 1 || sh < 1) {
    sw = Math.floor(image.width / 4);
    sh = Math.floor(image.height / 4);
  }
  const dw = Math.max(1, sw);
  const dh = Math.max(1, sh);
  const base = Math.max(2, slots.length);
  const prefix = options.namePrefix?.trim() || '模板';
  const slotIndex = new Map(slots.map((s, i) => [s.key, i]));

  const tiles: TemplateTile[] = [];
  const signatures: number[] = [];
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      const sx = margin + col * (sw + spacing);
      const sy = margin + row * (sh + spacing);
      const rgba = nearestResize(image, sx, sy, sw, sh, dw, dh);
      const corners = [
        classifyCorner(rgba, dw, dh, 0, 0, slots),
        classifyCorner(rgba, dw, dh, 1, 0, slots),
        classifyCorner(rgba, dw, dh, 0, 1, slots),
        classifyCorner(rgba, dw, dh, 1, 1, slots),
      ] as const;
      const signature = encodeSignature(corners.map((k) => slotIndex.get(k) ?? 0), base);
      signatures.push(signature);
      tiles.push({
        name: `${prefix} ${signature}`,
        corners: { TL: corners[0], TR: corners[1], BL: corners[2], BR: corners[3] },
        rgba,
      });
    }
  }
  const counts = new Map<number, number>();
  for (const s of signatures) counts.set(s, (counts.get(s) ?? 0) + 1);
  const all = Array.from({ length: base ** 4 }, (_, i) => i);
  return {
    tiles,
    signatures,
    missing: all.filter((s) => !counts.has(s)),
    duplicates: all.filter((s) => (counts.get(s) ?? 0) > 1),
  };
}
