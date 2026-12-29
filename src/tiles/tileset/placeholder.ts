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

/** 双网格圆角参数：半径占半格比例（越大越圆），相邻同地形圆角的平滑合并强度 */
const DUAL_CORNER_RADIUS = 0.45;
const DUAL_CORNER_BLEND = 0.4;

const DUAL_CORNERS: { key: SampleKey; cx: number; cy: number; bit: number }[] = [
  { key: 'TL', cx: 0, cy: 0, bit: DUAL_BIT.TL! },
  { key: 'TR', cx: 1, cy: 0, bit: DUAL_BIT.TR! },
  { key: 'BL', cx: 0, cy: 1, bit: DUAL_BIT.BL! },
  { key: 'BR', cx: 1, cy: 1, bit: DUAL_BIT.BR! },
];

function smoothMin(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k / 4;
}

function isDualAdjacent(a: SampleKey, b: SampleKey): boolean {
  const pair = [a, b].sort().join(',');
  return pair === 'TL,TR' || pair === 'TR,BR' || pair === 'BR,BL' || pair === 'BL,TL';
}

/** 圆角象限有符号距离：负值表示该像素属于以 (cx, cy) 为角的圆角地块 */
function roundedCornerDistance(gx: number, gy: number, cx: number, cy: number, r: number): number {
  const dx = Math.abs(gx - cx);
  const dy = Math.abs(gy - cy);
  const c = 0.5 - r;
  return Math.max(dx - 0.5, dy - 0.5, Math.hypot(Math.max(dx - c, 0), Math.max(dy - c, 0)) - r);
}

/**
 * 圆角地形判定：条边分界点固定在边中点（保证任意排布无缝拼接），
 * 内部由圆弧连接；少数地形的一组角取圆角象限，另一地形取补集，
 * 相邻两角用平滑最小值消除圆弧交点尖刺，对角不合并以保持分离。
 */
function dualCornerIsB(signature: number, gx: number, gy: number): boolean {
  const bCount = DUAL_CORNERS.reduce((n, c) => n + ((signature & c.bit) ? 1 : 0), 0);
  if (bCount === 0) return false;
  if (bCount === 4) return true;
  const minorityIsB = bCount <= 2;
  const ds = DUAL_CORNERS.map((c) => roundedCornerDistance(gx, gy, c.cx, c.cy, DUAL_CORNER_RADIUS));
  const group = DUAL_CORNERS
    .map((c, i) => ({ c, d: ds[i] }))
    .filter(({ c }) => Boolean(signature & c.bit) === minorityIsB);
  const score = group.length === 2 && isDualAdjacent(group[0].c.key, group[1].c.key)
    ? smoothMin(group[0].d, group[1].d, DUAL_CORNER_BLEND)
    : Math.min(...group.map(({ d }) => d));
  const inside = score <= 0;
  return minorityIsB ? inside : !inside;
}

function dualCornerPixels(colorA: RGBA, colorB: RGBA, signature: number, w: number, h: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  const isB = new Uint8Array(w * h);
  for (let py = 0; py < h; py++) {
    for (let px = 0; px < w; px++) {
      isB[py * w + px] = dualCornerIsB(signature, (px + 0.5) / w, (py + 0.5) / h) ? 1 : 0;
    }
  }
  const isGrass = (c: RGBA) => c[1] >= c[0];

  for (let py = 0; py < h; py++) {
    for (let px = 0; px < w; px++) {
      const i = py * w + px;
      const b = isB[i] === 1;
      const c: RGBA = b ? colorB : colorA;
      const border = (px > 0 && isB[i - 1] !== isB[i])
        || (px + 1 < w && isB[i + 1] !== isB[i])
        || (py > 0 && isB[i - w] !== isB[i])
        || (py + 1 < h && isB[i + w] !== isB[i]);
      let outC = c;
      if (border) {
        // 沿圆角边界描暗线，草侧带亮绿点缀，泥侧带暗棕
        outC = isGrass(c) ? mix(EDGE_DARK, shade(c, 0.7), 0.4) : mix(EDGE_DARK, DIRT_SHADOW, 0.4);
        if (isGrass(c) && hash(px, py, signature + 17) < 0.35) outC = mix(outC, GRASS_HIGHLIGHT, 0.55);
      } else {
        // 少量确定性斑点，避免纯色区过于死板
        const n = hash(px, py, signature + 101);
        if (isGrass(c)) {
          if (n < 0.012) outC = GRASS_HIGHLIGHT;
          else if (n < 0.022) outC = shade(c, 0.82);
        } else if (n < 0.014) outC = DIRT_SHADOW;
        else if (n < 0.020) outC = shade(c, 1.06);
      }
      const o = i * 4;
      out[o] = outC[0]; out[o + 1] = outC[1]; out[o + 2] = outC[2]; out[o + 3] = outC[3];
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
