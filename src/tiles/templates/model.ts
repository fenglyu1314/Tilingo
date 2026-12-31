import type { RGBA, TerrainSetDef, TileTerrainConfig } from '../../types';
import { defaultTileTerrain } from '../autotile/godot';
import { DUAL_BIT } from '../autotile/presets';
import type { AutotileMode, TerrainId } from '../autotile/model';
import { modeKeys } from '../autotile/godot';
import type { SampleKey } from '../geometry';
import { DIRT_COLOR, GRASS_COLOR } from '../terrain/model';
import { placeholderPixels } from '../tileset/placeholder';

/** 模板产出的一张 tile 草稿：像素已按目标地形集尺寸生成，邻接位已映射为真实地形 id */
export interface TileDraft {
  name: string;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  terrain: TileTerrainConfig;
}

/** 模板自带的地形槽位：不绑定任何地形集，创建时由用户映射到目标地形 */
export interface TemplateSlot {
  key: string;
  label: string;
  color: RGBA;
}

/** 模板中的单块 tile：邻接位指向模板槽位 key（不是地形 id） */
export interface TemplateTile {
  name: string;
  corners: Partial<Record<SampleKey, string>>;
  rgba: Uint8ClampedArray;
}

/** 独立模板资产：自带槽位、邻接位数据与占位像素 */
export interface TileTemplate {
  id: string;
  name: string;
  mode: AutotileMode;
  width: number;
  height: number;
  slots: TemplateSlot[];
  tiles: TemplateTile[];
  builtin?: boolean;
}

/** 模板文件对 `<id>.json` + `<id>.png` 的元数据格式（D-065） */
export const TEMPLATE_FILE_VERSION = 2;
export interface TemplateFileMeta {
  version: number;
  id: string;
  name: string;
  mode: AutotileMode;
  tileWidth: number;
  tileHeight: number;
  columns: number;
  slots: TemplateSlot[];
  tiles: { name: string; corners: Partial<Record<SampleKey, string>> }[];
}

export function templateMeta(t: TileTemplate, columns: number): TemplateFileMeta {
  return {
    version: TEMPLATE_FILE_VERSION,
    id: t.id, name: t.name, mode: t.mode,
    tileWidth: t.width, tileHeight: t.height, columns,
    slots: t.slots,
    tiles: t.tiles.map((tile) => ({ name: tile.name, corners: tile.corners })),
  };
}

/** 按 columns 自由列数、从左到右从上到下拼接图集 RGBA；允许末行不满。 */
export function templateAtlas(t: TileTemplate, columns: number): { rgba: Uint8ClampedArray; width: number; height: number } {
  if (!Number.isInteger(columns) || columns < 1 || !t.tiles.length || t.width < 1 || t.height < 1) {
    throw new Error('模板图集参数无效');
  }
  const rows = Math.ceil(t.tiles.length / columns);
  const width = columns * t.width;
  const height = rows * t.height;
  const rgba = new Uint8ClampedArray(width * height * 4);
  t.tiles.forEach((tile, i) => {
    if (tile.rgba.length !== t.width * t.height * 4) throw new Error(`模板第 ${i + 1} 张像素尺寸不匹配`);
    const ox = (i % columns) * t.width;
    const oy = Math.floor(i / columns) * t.height;
    for (let y = 0; y < t.height; y++) {
      rgba.set(tile.rgba.subarray(y * t.width * 4, (y + 1) * t.width * 4), ((oy + y) * width + ox) * 4);
    }
  });
  return { rgba, width, height };
}

/** 校验元数据并切分 PNG 图集还原为 TileTemplate。 */
export function templateFromMeta(meta: TemplateFileMeta, id: string, atlas: Uint8ClampedArray, aw: number, ah: number): TileTemplate {
  if (meta?.version !== TEMPLATE_FILE_VERSION || meta.id !== id || typeof meta.name !== 'string'
    || !Number.isInteger(meta.tileWidth) || !Number.isInteger(meta.tileHeight) || meta.tileWidth < 1 || meta.tileHeight < 1
    || !Number.isInteger(meta.columns) || meta.columns < 1 || !Array.isArray(meta.slots) || meta.slots.length < 1 || meta.slots.length > 4
    || !Array.isArray(meta.tiles) || !meta.tiles.length
    || meta.slots.some((s) => !s.key || typeof s.label !== 'string' || s.color.length !== 4)
    || new Set(meta.slots.map((s) => s.key)).size !== meta.slots.length
    || new Set(meta.slots.map((s) => s.color.join())).size !== meta.slots.length) {
    throw new Error(`模板数据无效：${meta?.name ?? id}`);
  }
  const rows = Math.ceil(meta.tiles.length / meta.columns);
  if (aw !== meta.columns * meta.tileWidth || ah !== rows * meta.tileHeight) {
    throw new Error(`模板图集尺寸不匹配：${id}`);
  }
  const slotKeys = new Set(meta.slots.map((s) => s.key));
  const tiles = meta.tiles.map((tile, i) => {
    if (!tile.corners || Object.values(tile.corners).some((key) => key !== undefined && !slotKeys.has(key))) {
      throw new Error(`模板邻接位无效：${id} #${i + 1}`);
    }
    const ox = (i % meta.columns) * meta.tileWidth;
    const oy = Math.floor(i / meta.columns) * meta.tileHeight;
    const rgba = new Uint8ClampedArray(meta.tileWidth * meta.tileHeight * 4);
    for (let y = 0; y < meta.tileHeight; y++) {
      rgba.set(atlas.subarray(((oy + y) * aw + ox) * 4, ((oy + y) * aw + ox + meta.tileWidth) * 4), y * meta.tileWidth * 4);
    }
    return { name: tile.name, corners: tile.corners, rgba };
  });
  return {
    id, name: meta.name, mode: meta.mode, width: meta.tileWidth, height: meta.tileHeight,
    slots: meta.slots, tiles,
  };
}

/** v1 templates.json 内嵌像素格式，仅用于首次启动迁移 */
export interface LegacySerializedTemplate {
  id: string;
  name: string;
  mode: AutotileMode;
  width: number;
  height: number;
  slots: TemplateSlot[];
  tiles: { name: string; corners: Partial<Record<SampleKey, string>>; rgbaBase64: string }[];
}
export interface LegacyTemplateLibraryFile {
  version: number;
  templates: LegacySerializedTemplate[];
}

/** 默认双网格槽位：A = 草色，B = 泥色（与历史 tile16 参考图一致） */
export const DEFAULT_TILE16_SLOTS: TemplateSlot[] = [
  { key: 'A', label: '槽位 A', color: GRASS_COLOR },
  { key: 'B', label: '槽位 B', color: DIRT_COLOR },
];

/** 默认 tile16 双网格模板的 4×4 排布：格值为规范签名（TL·8+TR·4+BL·2+BR·1，B 为 1） */
export const DEFAULT_TILE16_GRID: readonly number[] = [
  13, 10, 4, 12,
  6, 8, 0, 1,
  11, 3, 2, 5,
  15, 14, 9, 7,
];

/** 内置 tile16 双网格模板：16 片圆角过渡占位图 + 4 角槽位邻接位，完全独立于地形集 */
export function createBuiltinTile16Template(tileWidth = 32, tileHeight = 32): TileTemplate {
  const [a, b] = DEFAULT_TILE16_SLOTS;
  const tiles: TemplateTile[] = DEFAULT_TILE16_GRID.map((signature, i) => {
    const corners: Partial<Record<SampleKey, string>> = {};
    for (const [key, bit] of Object.entries(DUAL_BIT) as [SampleKey, number][]) {
      corners[key] = (signature & bit) ? b.key : a.key;
    }
    return {
      name: `组合 ${i + 1}（签名 ${signature}）`,
      corners,
      rgba: placeholderPixels('ortho', 'dual-corner', signature, a.color, b.color, tileWidth, tileHeight),
    };
  });
  return {
    id: 'builtin-tile16',
    name: 'tile16 双网格（16 张）',
    mode: 'dual-corner',
    width: tileWidth,
    height: tileHeight,
    slots: DEFAULT_TILE16_SLOTS.map((s) => ({ ...s })),
    tiles,
    builtin: true,
  };
}

/** 内置空白单张模板：1 槽位，邻接位全指向该槽位 */
export function createBuiltinBlankTemplate(tileWidth = 32, tileHeight = 32): TileTemplate {
  const a: TemplateSlot = { key: 'A', label: '槽位 A', color: GRASS_COLOR };
  const corners: Partial<Record<SampleKey, string>> = {};
  for (const key of modeKeys('dual-corner')) corners[key] = a.key;
  return {
    id: 'builtin-blank',
    name: '空白单张（1 张）',
    mode: 'dual-corner',
    width: tileWidth,
    height: tileHeight,
    slots: [a],
    tiles: [{ name: '空白', corners, rgba: new Uint8ClampedArray(tileWidth * tileHeight * 4) }],
    builtin: true,
  };
}

export function createBuiltinTemplates(): TileTemplate[] {
  return [createBuiltinTile16Template(), createBuiltinBlankTemplate()];
}

/** 模板像素按槽位色替换为映射后的地形色，再最近邻缩放到目标尺寸 */
function resizeAndRecolor(
  src: Uint8ClampedArray, sw: number, sh: number, dw: number, dh: number,
  slots: TemplateSlot[], mapping: Record<string, TerrainId>, set: TerrainSetDef,
): Uint8ClampedArray {
  const colorMap = new Map<string, RGBA>();
  for (const slot of slots) {
    const tid = mapping[slot.key];
    const target = set.terrains.find((t) => t.id === tid)?.color;
    if (target) colorMap.set(`${slot.color[0]},${slot.color[1]},${slot.color[2]},${slot.color[3]}`, target);
  }
  const out = new Uint8ClampedArray(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const sy = Math.min(sh - 1, Math.floor((y + 0.5) * sh / dh));
    for (let x = 0; x < dw; x++) {
      const sx = Math.min(sw - 1, Math.floor((x + 0.5) * sw / dw));
      const si = (sy * sw + sx) * 4;
      const di = (y * dw + x) * 4;
      const r = src[si], g = src[si + 1], b = src[si + 2], a = src[si + 3];
      const mapped = a > 0 ? colorMap.get(`${r},${g},${b},${a}`) : undefined;
      out[di] = mapped ? mapped[0] : r;
      out[di + 1] = mapped ? mapped[1] : g;
      out[di + 2] = mapped ? mapped[2] : b;
      out[di + 3] = a;
    }
  }
  return out;
}

/** 按映射把模板实例化为可落盘的 TileDraft[]（槽位 key → 目标地形集的具体地形 id） */
export function instantiateTemplate(
  template: TileTemplate,
  set: TerrainSetDef,
  mapping: Record<string, TerrainId>,
  tileWidth: number,
  tileHeight: number,
  namePrefix = '',
): TileDraft[] {
  const keys = modeKeys(template.mode);
  return template.tiles.map((t, i) => {
    const peeringBits: Partial<Record<SampleKey, TerrainId>> = {};
    const counts = new Map<TerrainId, number>();
    for (const key of keys) {
      const slotKey = t.corners[key];
      if (slotKey === undefined) continue;
      const tid = mapping[slotKey];
      if (tid === undefined) continue;
      peeringBits[key] = tid;
      counts.set(tid, (counts.get(tid) ?? 0) + 1);
    }
    const terrain = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? set.baseTerrain;
    const rgba = resizeAndRecolor(t.rgba, template.width, template.height, tileWidth, tileHeight, template.slots, mapping, set);
    return {
      name: `${namePrefix.trim() || template.name} ${t.name || i + 1}`,
      width: tileWidth,
      height: tileHeight,
      rgba,
      terrain: { ...defaultTileTerrain(set, terrain), peeringBits },
    };
  });
}

/** 4×4 网格排布坐标（紧密相邻，不允许重叠） */
export function templateGridPositions(
  count: number, width: number, height: number,
  originX: number, originY: number, columns = 4, gap = 0,
): { x: number; y: number }[] {
  return Array.from({ length: count }, (_, i) => ({
    x: originX + (i % columns) * (width + gap),
    y: originY + Math.floor(i / columns) * (height + gap),
  }));
}

/** 计算新模板的落点：避开已有 tile 的包围盒（无 tile 时从画布原点开始） */
export function findTemplateOrigin(existing: { x: number; y: number; width: number; height: number }[]): { x: number; y: number } {
  if (!existing.length) return { x: 0, y: 0 };
  const maxX = Math.max(...existing.map((t) => t.x + t.width));
  return { x: maxX + 8, y: 0 };
}
