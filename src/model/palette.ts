import type { Id, RGBA } from '../types';
import { newId } from './document';

/** 调色板排序模式：custom 保留手动 / 拖拽顺序，其余为自动排序（D-037） */
export type PaletteSortMode = 'custom' | 'hue' | 'luminance' | 'saturation' | 'hex';

export const PALETTE_SORT_MODES: ReadonlyArray<{ value: PaletteSortMode; label: string }> = [
  { value: 'custom', label: '自定义' },
  { value: 'hue', label: '按色相' },
  { value: 'luminance', label: '按亮度' },
  { value: 'saturation', label: '按饱和度' },
  { value: 'hex', label: '按 HEX' },
];

export const MIN_SWATCH_SIZE = 12;
export const MAX_SWATCH_SIZE = 40;
export const DEFAULT_SWATCH_SIZE = 24;
/** 色板下拉中 1×N 预览小图的最大格数（D-038） */
export const PALETTE_PREVIEW_LENGTH = 16;
export const MAX_PALETTE_COLORS = 256;
export const MAX_EXTRACT_COLORS = 128;
export const DEFAULT_EXTRACT_COLORS = 32;

export interface Palette {
  id: Id;
  name: string;
  colors: RGBA[];
  /** 1×N 预览小图的色值序列（#RRGGBBAA），随 colors 变化自动重算（D-038） */
  preview: string[];
  /** 默认锁定：禁止拖动换位、自动排序、删除、改色、清空；选色与「+」追加不受影响（D-037） */
  locked: boolean;
  sortMode: PaletteSortMode;
}

export interface PaletteLibrary {
  version: 1;
  /** 全局统一的色块边长（正方形），12–40px（D-038） */
  swatchSize: number;
  palettes: Palette[];
  activePaletteId: Id;
}

/** 浮动面板只需色板列表概要 + 当前色板完整数据 */
export interface PaletteSnapshot {
  swatchSize: number;
  palettes: Array<{ id: Id; name: string; locked: boolean; count: number; preview: string[] }>;
  active: Palette | null;
}

export type ExtractMode = 'exact' | 'quantize';

export interface ExtractOptions {
  mode: ExtractMode;
  maxColors: number;
  includeTransparent: boolean;
}

export interface PersistedPalette {
  id: Id;
  name: string;
  colors: string[];
  preview: string[];
  locked: boolean;
  sortMode: string;
}

export interface PersistedPaletteLibrary {
  version: 1;
  swatchSize: number;
  /** 内置预设合并版本；低于 BUILTIN_PRESET_VERSION 时补入缺失预设（D-039） */
  builtinVersion?: number;
  palettes: PersistedPalette[];
  activePaletteId: Id;
}

const clamp255 = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function clampRgba(c: RGBA): RGBA {
  return [clamp255(c[0]), clamp255(c[1]), clamp255(c[2]), clamp255(c[3])];
}

export function rgbaToHex(c: RGBA): string {
  return '#' + c.map((v) => clamp255(v).toString(16).padStart(2, '0')).join('').toUpperCase();
}

/** 支持 #RGB / #RGBA / #RRGGBB / #RRGGBBAA，省略 alpha 时按 255 */
export function parseHexColor(text: string): RGBA | null {
  const s = text.trim().replace(/^#/, '');
  const expand = (h: string) => h.split('').map((ch) => ch + ch).join('');
  let hex = s;
  if (s.length === 3 || s.length === 4) hex = expand(s);
  if (hex.length !== 6 && hex.length !== 8) return null;
  if (!/^[0-9a-fA-F]+$/.test(hex)) return null;
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) : 255;
  return [r, g, b, a];
}

export function sameRgba(a: RGBA, b: RGBA): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
}

export function rgbaKey(c: RGBA): number {
  return ((c[0] & 255) << 24) | ((c[1] & 255) << 16) | ((c[2] & 255) << 8) | (c[3] & 255);
}

function rgbToHsv(c: RGBA): { h: number; s: number; v: number } {
  const r = c[0] / 255; const g = c[1] / 255; const b = c[2] / 255;
  const max = Math.max(r, g, b); const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    else if (max === g) h = ((b - r) / d + 2) * 60;
    else h = ((r - g) / d + 4) * 60;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max };
}

function luminance(c: RGBA): number {
  return (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255;
}

/** 内置默认 32 色预设（沿用原调色板色值） */
export const DEFAULT_PALETTE_HEX: readonly string[] = [
  '#000000FF', '#1D2B53FF', '#7E2553FF', '#008751FF', '#AB5236FF', '#5F574FFF', '#C2C3C7FF', '#FFF1E8FF',
  '#FF004DFF', '#FFA300FF', '#FFEC27FF', '#00E436FF', '#29ADFFFF', '#83769CFF', '#FF77A8FF', '#FFCCAAFF',
  '#291814FF', '#111D35FF', '#422136FF', '#125359FF', '#742F29FF', '#49333BFF', '#A28879FF', '#F3EF7DFF',
  '#BE1250FF', '#FF8C72FF', '#18CC86FF', '#51C5BEFF', '#8168D8FF', '#B278BEFF', '#FF3D68FF', '#FFD478FF',
];

export function clampSwatchSize(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v)
    ? Math.max(MIN_SWATCH_SIZE, Math.min(MAX_SWATCH_SIZE, Math.round(v)))
    : DEFAULT_SWATCH_SIZE;
}

/** 生成 1×N 预览小图色值序列：不超过 16 色时全量保留，超出时均匀采样首尾与中间色 */
export function makePalettePreview(colors: RGBA[]): string[] {
  const n = colors.length;
  if (n === 0) return [];
  if (n <= PALETTE_PREVIEW_LENGTH) return colors.map(rgbaToHex);
  const out: string[] = [];
  for (let i = 0; i < PALETTE_PREVIEW_LENGTH; i++) {
    out.push(rgbaToHex(colors[Math.round(i * (n - 1) / (PALETTE_PREVIEW_LENGTH - 1))]));
  }
  return out;
}

/** 内置预设合并版本（D-039）；版本号变化时向已有 palettes.json 补入缺失预设，不覆盖用户色板 */
export const BUILTIN_PRESET_VERSION = 1;

export interface BuiltinPreset {
  id: Id;
  name: string;
  hex: readonly string[];
}

/**
 * 内置像素画常用调色板预设（D-039）。
 * 色值来源：PICO-8 Wiki（pico8wiki.com Palette）、Lospec（lospec.com/palette-list/endesga-32、
 * dawnbringer-32、dawnbringer-16、sweetie-16、nintendo-entertainment-system）、
 * Game Boy DMG 与 IBM CGA 常用 RGB 近似（pixelsynth.art/palettes/game-boy、/cga）。
 */
export const BUILTIN_PRESETS: readonly BuiltinPreset[] = [
  { id: 'builtin-default', name: '默认 32 色', hex: DEFAULT_PALETTE_HEX },
  {
    id: 'builtin-pico8', name: 'PICO-8 16', hex: [
      '#000000', '#1D2B53', '#7E2553', '#008751', '#AB5236', '#5F574F', '#C2C3C7', '#FFF1E8',
      '#FF004D', '#FFA300', '#FFEC27', '#00E436', '#29ADFF', '#83769C', '#FF77A8', '#FFCCAA',
    ],
  },
  {
    id: 'builtin-edg32', name: 'Endesga 32', hex: [
      '#BE4A2F', '#D77643', '#EAD4AA', '#E4A672', '#B86F50', '#733E39', '#3E2731', '#A22633',
      '#E43B44', '#F77622', '#FEAE34', '#FEE761', '#63C74D', '#3E8948', '#265C42', '#193C3E',
      '#124E89', '#0099DB', '#2CE8F5', '#FFFFFF', '#C0CBDC', '#8B9BB4', '#5A6988', '#3A4466',
      '#262B44', '#181425', '#FF0044', '#68386C', '#B55088', '#F6757A', '#E8B796', '#C28569',
    ],
  },
  {
    id: 'builtin-db32', name: 'DawnBringer 32', hex: [
      '#000000', '#222034', '#45283C', '#663931', '#8F563B', '#DF7126', '#D9A066', '#EEC39A',
      '#FBF236', '#99E550', '#6ABE30', '#37946E', '#4B692F', '#524B24', '#323C39', '#3F3F74',
      '#306082', '#5B6EE1', '#639BFF', '#5FCDE4', '#CBDBFC', '#FFFFFF', '#9BADB7', '#847E87',
      '#696A6A', '#595652', '#76428A', '#AC3232', '#D95763', '#D77BBA', '#8F974A', '#8A6F30',
    ],
  },
  {
    id: 'builtin-db16', name: 'DawnBringer 16', hex: [
      '#140C1C', '#442434', '#30346D', '#4E4A4E', '#854C30', '#346524', '#D04648', '#757161',
      '#597DCE', '#D27D2C', '#8595A1', '#6DAA2C', '#D2AA99', '#6DC2CA', '#DAD45E', '#DEEED6',
    ],
  },
  {
    id: 'builtin-sweetie16', name: 'Sweetie 16', hex: [
      '#1A1C2C', '#5D275D', '#B13E53', '#EF7D57', '#FFCD75', '#A7F070', '#38B764', '#257179',
      '#29366F', '#3B5DC9', '#41A6F6', '#73EFF7', '#F4F4F4', '#94B0C2', '#566C86', '#333C57',
    ],
  },
  {
    id: 'builtin-gameboy', name: 'Game Boy 4', hex: ['#0F380F', '#306230', '#8BAC0F', '#9BBC0F'],
  },
  {
    id: 'builtin-nes', name: 'NES 55', hex: [
      '#000000', '#FCFCFC', '#F8F8F8', '#BCBCBC', '#7C7C7C', '#A4E4FC', '#3CBCFC', '#0078F8', '#0000FC',
      '#B8B8F8', '#6888FC', '#0058F8', '#0000BC', '#D8B8F8', '#9878F8', '#6844FC', '#4428BC',
      '#F8B8F8', '#F878F8', '#D800CC', '#940084', '#F8A4C0', '#F85898', '#E40058', '#A80020',
      '#F0D0B0', '#F87858', '#F83800', '#A81000', '#FCE0A8', '#FCA044', '#E45C10', '#881400',
      '#F8D878', '#F8B800', '#AC7C00', '#503000', '#D8F878', '#B8F818', '#00B800', '#007800',
      '#B8F8B8', '#58D854', '#00A800', '#006800', '#B8F8D8', '#58F898', '#00A844', '#005800',
      '#00FCFC', '#00E8D8', '#008888', '#004058', '#F8D8F8', '#787878',
    ],
  },
  {
    id: 'builtin-cga', name: 'CGA 4', hex: ['#000000', '#55FFFF', '#FF55FF', '#FFFFFF'],
  },
];

function presetToPalette(preset: BuiltinPreset): Palette {
  const colors = preset.hex.map((h) => parseHexColor(h)!);
  return {
    id: preset.id,
    name: preset.name,
    colors,
    preview: makePalettePreview(colors),
    locked: true,
    sortMode: 'custom',
  };
}

export function createPalette(name: string, colors: RGBA[] = [], options: Partial<Omit<Palette, 'id' | 'name' | 'colors' | 'preview'>> = {}): Palette {
  const list = colors.slice(0, MAX_PALETTE_COLORS);
  return {
    id: newId(),
    name,
    colors: list,
    preview: makePalettePreview(list),
    locked: options.locked ?? true,
    sortMode: options.sortMode ?? 'custom',
  };
}

export function defaultPaletteLibrary(): PaletteLibrary {
  return {
    version: 1,
    swatchSize: DEFAULT_SWATCH_SIZE,
    palettes: BUILTIN_PRESETS.map(presetToPalette),
    activePaletteId: 'builtin-default',
  };
}

export function activePalette(lib: PaletteLibrary): Palette | null {
  return lib.palettes.find((p) => p.id === lib.activePaletteId) ?? lib.palettes[0] ?? null;
}

export function paletteSnapshot(lib: PaletteLibrary): PaletteSnapshot {
  return {
    swatchSize: clampSwatchSize(lib.swatchSize),
    palettes: lib.palettes.map((p) => ({ id: p.id, name: p.name, locked: p.locked, count: p.colors.length, preview: p.preview })),
    active: activePalette(lib),
  };
}

/** 追加颜色到色板；返回新色板与是否发生重复（重复时保持原顺序并高亮已有位置） */
export function appendPaletteColor(palette: Palette, color: RGBA): { palette: Palette; duplicateIndex: number } {
  const c = clampRgba(color);
  const duplicateIndex = palette.colors.findIndex((existing) => sameRgba(existing, c));
  if (duplicateIndex >= 0) return { palette, duplicateIndex };
  if (palette.colors.length >= MAX_PALETTE_COLORS) return { palette, duplicateIndex: -2 };
  const colors = [...palette.colors, c];
  return { palette: { ...palette, colors, preview: makePalettePreview(colors), sortMode: 'custom' }, duplicateIndex: -1 };
}

/** 自动排序；custom 模式返回原顺序 */
export function sortPaletteColors(colors: RGBA[], mode: PaletteSortMode): RGBA[] {
  const out = colors.slice();
  if (mode === 'custom') return out;
  const key = (c: RGBA): readonly (number | string)[] => {
    const hsv = rgbToHsv(c);
    const transparent = c[3] === 0 ? 1 : 0;
    const hue = hsv.s < 0.01 ? 360 : hsv.h; // 灰阶排在色相末尾
    switch (mode) {
      case 'hue': return [transparent, hue, hsv.s, hsv.v, c[3]];
      case 'luminance': return [transparent, luminance(c), hue, hsv.s, c[3]];
      case 'saturation': return [transparent, hsv.s, hue, hsv.v, c[3]];
      case 'hex': return [rgbaToHex(c)];
      default: return [transparent, hue, hsv.s, hsv.v, c[3]];
    }
  };
  out.sort((a, b) => {
    const ka = key(a); const kb = key(b);
    for (let i = 0; i < Math.min(ka.length, kb.length); i++) {
      if (ka[i] < kb[i]) return -1;
      if (ka[i] > kb[i]) return 1;
    }
    return 0;
  });
  return out;
}

interface ColorCount { rgba: RGBA; count: number }

/** 限制取样量，避免超大图片阻塞 UI（性能实测 [待验证]） */
function samplePixels(pixels: Uint8ClampedArray, maxSamples: number): ColorCount[] {
  const total = Math.floor(pixels.length / 4);
  const stride = Math.max(1, Math.ceil(total / maxSamples));
  const map = new Map<number, ColorCount>();
  for (let p = 0; p < total; p += stride) {
    const i = p * 4;
    const rgba: RGBA = [pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]];
    const k = rgbaKey(rgba);
    const hit = map.get(k);
    if (hit) hit.count++;
    else map.set(k, { rgba, count: 1 });
  }
  return [...map.values()];
}

/** 中位切分：按出现次数加权切分箱，每个箱取频次最高的真实色作为代表，保持像素画色值精确 */
function medianCut(items: ColorCount[], maxColors: number): RGBA[] {
  if (items.length === 0) return [];
  type Box = ColorCount[];
  let boxes: Box[] = [items];
  const rangeOf = (box: Box): { channel: number; range: number } => {
    let minR = 255; let maxR = 0; let minG = 255; let maxG = 0; let minB = 255; let maxB = 0;
    for (const { rgba } of box) {
      if (rgba[0] < minR) minR = rgba[0]; if (rgba[0] > maxR) maxR = rgba[0];
      if (rgba[1] < minG) minG = rgba[1]; if (rgba[1] > maxG) maxG = rgba[1];
      if (rgba[2] < minB) minB = rgba[2]; if (rgba[2] > maxB) maxB = rgba[2];
    }
    const rr = maxR - minR; const rg = maxG - minG; const rb = maxB - minB;
    const channel = rr >= rg && rr >= rb ? 0 : rg >= rb ? 1 : 2;
    return { channel, range: Math.max(rr, rg, rb) };
  };
  while (boxes.length < maxColors) {
    let bestIndex = -1; let bestRange = 0; let bestChannel = 0;
    boxes.forEach((box, idx) => {
      if (box.length < 2) return;
      const { channel, range } = rangeOf(box);
      if (range > bestRange) { bestRange = range; bestIndex = idx; bestChannel = channel; }
    });
    if (bestIndex < 0 || bestRange === 0) break;
    const box = boxes[bestIndex];
    const sorted = box.slice().sort((a, b) => a.rgba[bestChannel] - b.rgba[bestChannel]);
    const half = box.reduce((sum, it) => sum + it.count, 0) / 2;
    let acc = 0; let split = 1;
    for (let i = 0; i < sorted.length - 1; i++) {
      acc += sorted[i].count;
      if (acc >= half) { split = i + 1; break; }
    }
    boxes.splice(bestIndex, 1, sorted.slice(0, split), sorted.slice(split));
  }
  const seen = new Set<number>();
  const out: RGBA[] = [];
  for (const box of boxes) {
    let best = box[0];
    for (const it of box) if (it.count > best.count) best = it;
    const k = rgbaKey(best.rgba);
    if (!seen.has(k)) { seen.add(k); out.push(best.rgba); }
  }
  return out;
}

/** 从 RGBA 像素缓冲提取色板：exact 按精确频次（像素画保真），quantize 用中位切分（复杂图） */
export function extractPaletteColors(pixels: Uint8ClampedArray, options: ExtractOptions): RGBA[] {
  const limit = Math.max(1, Math.min(MAX_EXTRACT_COLORS, Math.round(options.maxColors)));
  const filtered = samplePixels(pixels, options.mode === 'quantize' ? 65536 : 262144)
    .filter((it) => options.includeTransparent || it.rgba[3] !== 0);
  if (filtered.length === 0) return [];
  if (options.mode === 'quantize') {
    const picked = medianCut(filtered, limit);
    return picked.sort((a, b) => luminance(b) - luminance(a));
  }
  return filtered
    .sort((a, b) => b.count - a.count || rgbaToHex(a.rgba).localeCompare(rgbaToHex(b.rgba)))
    .slice(0, limit)
    .map((it) => it.rgba);
}

const isSortMode = (v: unknown): v is PaletteSortMode => PALETTE_SORT_MODES.some((m) => m.value === v);

export function serializePaletteLibrary(lib: PaletteLibrary): string {
  const persisted: PersistedPaletteLibrary = {
    version: 1,
    swatchSize: clampSwatchSize(lib.swatchSize),
    builtinVersion: BUILTIN_PRESET_VERSION,
    activePaletteId: lib.activePaletteId,
    palettes: lib.palettes.map((p) => ({
      id: p.id, name: p.name, colors: p.colors.map(rgbaToHex),
      preview: p.preview, locked: p.locked, sortMode: p.sortMode,
    })),
  };
  return JSON.stringify(persisted, null, 2);
}

/** 校验并规整持久化色板库；兼容 D-037 旧格式（无 swatchSize / preview / 含 columns），非法时回退默认值 */
export function parsePaletteLibrary(text: string): PaletteLibrary | null {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!isObj(raw) || raw.version !== 1 || !Array.isArray(raw.palettes)) return null;
  const palettes: Palette[] = [];
  for (const item of raw.palettes) {
    if (!isObj(item) || typeof item.id !== 'string' || typeof item.name !== 'string' || !Array.isArray(item.colors)) continue;
    const colors: RGBA[] = [];
    for (const c of item.colors) {
      if (typeof c !== 'string') continue;
      const parsed = parseHexColor(c);
      if (parsed && colors.length < MAX_PALETTE_COLORS) colors.push(parsed);
    }
    let preview: string[] = [];
    if (Array.isArray(item.preview)) {
      for (const c of item.preview) {
        if (typeof c === 'string' && parseHexColor(c) && preview.length < PALETTE_PREVIEW_LENGTH) preview.push(c);
      }
    }
    if (preview.length === 0) preview = makePalettePreview(colors);
    palettes.push({
      id: item.id,
      name: item.name.slice(0, 64),
      colors,
      preview,
      locked: typeof item.locked === 'boolean' ? item.locked : true,
      sortMode: isSortMode(item.sortMode) ? item.sortMode : 'custom',
    });
  }
  if (palettes.length === 0) return null;
  // D-039：旧版 palettes.json 补入新增内置预设，不覆盖用户已有的同名 ID 与自定义色板
  if (raw.builtinVersion !== BUILTIN_PRESET_VERSION) {
    const existing = new Set(palettes.map((p) => p.id));
    for (const preset of BUILTIN_PRESETS) {
      if (!existing.has(preset.id)) palettes.push(presetToPalette(preset));
    }
  }
  const activePaletteId = typeof raw.activePaletteId === 'string' && palettes.some((p) => p.id === raw.activePaletteId)
    ? raw.activePaletteId : palettes[0].id;
  return { version: 1, swatchSize: clampSwatchSize(raw.swatchSize), palettes, activePaletteId };
}
