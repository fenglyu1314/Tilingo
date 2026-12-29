import type { TerrainSetDef } from '../../types';
import { defaultTileTerrain } from '../autotile/godot';
import { DUAL_BIT, DUAL_SIGNATURES } from '../autotile/presets';
import { dualPeeringBits, dualTerrainPair, type TileDraft } from './model';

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
  drafts: TileDraft[];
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

/** 四角内侧小窗口众数色 → 最近的地形 id（避开格线、描边与点缀） */
function classifyCorner(pixels: Uint8ClampedArray, w: number, h: number, cornerX: number, cornerY: number, set: TerrainSetDef): number {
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
      // 排除透明与蓝紫辅助线
      if (a < 128 || (cb > cr + 40 && cb > cg + 40)) continue;
      r += cr; g += cg; b += cb; n++;
    }
  }
  if (!n) return set.baseTerrain;
  const avg: [number, number, number] = [r / n, g / n, b / n];
  let best = set.terrains[0].id;
  let bestDist = Infinity;
  for (const t of set.terrains) {
    const d = (avg[0] - t.color[0]) ** 2 + (avg[1] - t.color[1]) ** 2 + (avg[2] - t.color[2]) ** 2;
    if (d < bestDist) { bestDist = d; best = t.id; }
  }
  return best;
}

/**
 * 导入 4×4 PNG 模板：按地形集尺寸最近邻缩放，按实测四角地形计算签名并指派 peeringBits。
 * 签名顺序与像素绑定，因此用户图集的非升序排布也能正确拼接。
 */
export function importTile16Template(image: ImageRGBA, set: TerrainSetDef, options: ImportTemplateOptions = {}): ImportedTemplate {
  const margin = Math.max(0, Math.floor(options.margin ?? 0));
  const spacing = Math.max(0, Math.floor(options.spacing ?? 0));
  let sw = Math.floor((image.width - margin * 2 - spacing * 3) / 4);
  let sh = Math.floor((image.height - margin * 2 - spacing * 3) / 4);
  if (sw < 1 || sh < 1) {
    sw = Math.floor(image.width / 4);
    sh = Math.floor(image.height / 4);
  }
  const dw = set.tileWidth;
  const dh = set.tileHeight;
  const [, bId] = dualTerrainPair(set);
  const prefix = options.namePrefix?.trim() || `${set.name} 导入`;

  const drafts: TileDraft[] = [];
  const signatures: number[] = [];
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      const sx = margin + col * (sw + spacing);
      const sy = margin + row * (sh + spacing);
      const rgba = nearestResize(image, sx, sy, sw, sh, dw, dh);
      const corners = [
        classifyCorner(rgba, dw, dh, 0, 0, set),
        classifyCorner(rgba, dw, dh, 1, 0, set),
        classifyCorner(rgba, dw, dh, 0, 1, set),
        classifyCorner(rgba, dw, dh, 1, 1, set),
      ];
      const signature =
        (corners[0] === bId ? DUAL_BIT.TL! : 0) +
        (corners[1] === bId ? DUAL_BIT.TR! : 0) +
        (corners[2] === bId ? DUAL_BIT.BL! : 0) +
        (corners[3] === bId ? DUAL_BIT.BR! : 0);
      signatures.push(signature);
      drafts.push({
        name: `${prefix} ${signature}`,
        width: dw,
        height: dh,
        rgba,
        terrain: { ...defaultTileTerrain(set, set.baseTerrain), peeringBits: dualPeeringBits(set, signature) },
      });
    }
  }
  const counts = new Map<number, number>();
  for (const s of signatures) counts.set(s, (counts.get(s) ?? 0) + 1);
  return {
    drafts,
    signatures,
    missing: DUAL_SIGNATURES.filter((s) => !counts.has(s)),
    duplicates: DUAL_SIGNATURES.filter((s) => (counts.get(s) ?? 0) > 1),
  };
}
