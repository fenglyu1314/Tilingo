import type { RGBA } from '../../core/types';
import { BLOB_BIT, DUAL_BIT, EDGE_BIT } from '../autotile/presets';
import type { AutotileMode } from '../autotile/model';
import type { GridKind, SampleKey } from '../geometry';

/**
 * 程序化占位图：按草+泥 tile16 的视觉语言生成可直接拼接的示意像素。
 * 4 角地形决定象限底色，地形交界处画暗描边与亮绿点缀，纯色块加确定性斑点；
 * 直接按 tileWidth×tileHeight 生成，任意分辨率均可使用（PNG 模板才需缩放）。
 */

function gridCoord(kind: GridKind, px: number, py: number, w: number, h: number): { gx: number; gy: number } | null {
  if (kind === 'iso') {
    const a = (px + 0.5 - w / 2) / (w / 2);
    const b = (py + 0.5) / (h / 2);
    const gx = (a + b) / 2;
    const gy = (b - a) / 2;
    return gx < 0 || gy < 0 || gx >= 1 || gy >= 1 ? null : { gx, gy };
  }
  return { gx: (px + 0.5) / w, gy: (py + 0.5) / h };
}

function shade(c: RGBA, k: number): RGBA {
  return [Math.round(c[0] * k), Math.round(c[1] * k), Math.round(c[2] * k), c[3]];
}

function mix(a: RGBA, b: RGBA, t: number): RGBA {
  return [
    Math.round(a[0] * (1 - t) + b[0] * t),
    Math.round(a[1] * (1 - t) + b[1] * t),
    Math.round(a[2] * (1 - t) + b[2] * t),
    Math.round(a[3] * (1 - t) + b[3] * t),
  ];
}

/** 确定性伪随机 [0,1)：同一签名与像素每次生成结果一致 */
function hash(px: number, py: number, seed: number): number {
  let h = (px * 374761393 + py * 668265263 + seed * 1442695041) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const EDGE_DARK: RGBA = [51, 60, 36, 255];
const GRASS_HIGHLIGHT: RGBA = [173, 184, 52, 255];
const DIRT_SHADOW: RGBA = [140, 91, 62, 255];

function dualCornerPixels(colorA: RGBA, colorB: RGBA, signature: number, w: number, h: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  const has = (key: SampleKey) => (signature & DUAL_BIT[key]!) !== 0;
  const tL = has('TL') ? colorB : colorA;
  const tR = has('TR') ? colorB : colorA;
  const bL = has('BL') ? colorB : colorA;
  const bR = has('BR') ? colorB : colorA;
  const edge = Math.max(1 / Math.min(w, h), 0.06);
  const isGrass = (c: RGBA) => c[1] >= c[0];

  for (let py = 0; py < h; py++) {
    for (let px = 0; px < w; px++) {
      const gx = (px + 0.5) / w;
      const gy = (py + 0.5) / h;
      const top = gy < 0.5;
      const left = gx < 0.5;
      const corner = top ? (left ? tL : tR) : (left ? bL : bR);
      const otherX = top ? (left ? tR : tL) : (left ? bR : bL);
      const otherY = top ? (left ? bL : bR) : (left ? tL : tR);
      let c = corner;

      // 交界描边：在地形不同的象限边缘画 1–2px 暗线，草侧带亮绿点缀，泥侧带暗棕
      const distX = Math.abs(gx - 0.5);
      const distY = Math.abs(gy - 0.5);
      const crossX = corner !== otherX && distX < edge;
      const crossY = corner !== otherY && distY < edge;
      if (crossX || crossY) {
        const t = Math.min(1, (crossX ? distX : distY) / edge);
        const dark = isGrass(corner) ? mix(EDGE_DARK, shade(corner, 0.7), t) : mix(EDGE_DARK, DIRT_SHADOW, t);
        c = dark;
        if (isGrass(corner) && hash(px, py, signature + 17) < 0.35) c = mix(c, GRASS_HIGHLIGHT, 0.55);
      } else {
        // 少量确定性斑点，避免纯色区过于死板
        const n = hash(px, py, signature + 101);
        if (isGrass(corner)) {
          if (n < 0.012) c = GRASS_HIGHLIGHT;
          else if (n < 0.022) c = shade(c, 0.82);
        } else if (n < 0.014) c = DIRT_SHADOW;
        else if (n < 0.020) c = shade(c, 1.06);
      }
      const i = (py * w + px) * 4;
      out[i] = c[0]; out[i + 1] = c[1]; out[i + 2] = c[2]; out[i + 3] = c[3];
    }
  }
  return out;
}

export function placeholderPixels(
  kind: GridKind, mode: AutotileMode, signature: number,
  colorA: RGBA, colorB: RGBA, w: number, h: number,
): Uint8ClampedArray {
  if (mode === 'dual-corner') return dualCornerPixels(colorA, colorB, signature, w, h);
  const out = new Uint8ClampedArray(w * h * 4);
  const border = Math.max(1 / Math.min(w, h), 0.12);
  const has = (bits: Partial<Record<SampleKey, number>>, k: SampleKey) => (signature & bits[k]!) !== 0;
  for (let py = 0; py < h; py++) {
    for (let px = 0; px < w; px++) {
      const g = gridCoord(kind, px, py, w, h);
      if (!g) continue;
      let c: RGBA = colorA;
      const bits = mode === 'blob' ? BLOB_BIT : EDGE_BIT;
      const n = g.gy < border; const s = g.gy >= 1 - border;
      const wv = g.gx < border; const e = g.gx >= 1 - border;
      let edge = (n && !has(bits, 'N')) || (s && !has(bits, 'S')) || (wv && !has(bits, 'W')) || (e && !has(bits, 'E'));
      if (mode === 'blob' && !edge) {
        edge = (n && e && !has(bits, 'NE')) || (s && e && !has(bits, 'SE')) || (s && wv && !has(bits, 'SW')) || (n && wv && !has(bits, 'NW'));
      }
      if (edge) c = mix(EDGE_DARK, shade(colorA, 0.55), 0.5);
      else if (hash(px, py, signature + 101) < 0.012) c = shade(colorA, 0.82);
      const i = (py * w + px) * 4;
      out[i] = c[0]; out[i + 1] = c[1]; out[i + 2] = c[2]; out[i + 3] = c[3];
    }
  }
  return out;
}
