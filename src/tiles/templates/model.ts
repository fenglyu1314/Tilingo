import type { RGBA, TileTerrainConfig } from '../../types';
import { defaultTileTerrain } from '../autotile/godot';
import { DUAL_BIT, DUAL_SIGNATURES } from '../autotile/presets';
import type { SampleKey } from '../geometry';
import { placeholderPixels } from '../tileset/placeholder';
import type { TerrainSetDef } from '../../types';

/** 模板产出的一张 tile 草稿：像素已按地形集尺寸生成，邻接位已配好 */
export interface TileDraft {
  name: string;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  terrain: TileTerrainConfig;
}

export type TileTemplateKind = 'tile16' | 'blank';

export const TEMPLATE_LABELS: Record<TileTemplateKind, string> = {
  tile16: 'tile16 双网格（16 张 · 4×4）',
  blank: '空白单张',
};

/** 双网格两种地形：A = 底地形（若存在），B = 另一种 */
export function dualTerrainPair(set: TerrainSetDef): [number, number] {
  const a = set.terrains.some((t) => t.id === set.baseTerrain) ? set.baseTerrain : set.terrains[0].id;
  const b = set.terrains.find((t) => t.id !== a)?.id ?? a;
  return [a, b];
}

/** 由签名推出 4 角邻接位：角为 B 记 1，A 记 0（DUAL_BIT 口径） */
export function dualPeeringBits(set: TerrainSetDef, signature: number): Partial<Record<SampleKey, number>> {
  const [a, b] = dualTerrainPair(set);
  const bits: Partial<Record<SampleKey, number>> = {};
  for (const key of Object.keys(DUAL_BIT) as SampleKey[]) {
    bits[key] = (signature & DUAL_BIT[key]!) ? b : a;
  }
  return bits;
}

/** 空白单张模板：按给定背景色填充，邻接位全指向底地形 */
export function buildBlankDraft(set: TerrainSetDef, name: string, background: RGBA): TileDraft {
  const rgba = new Uint8ClampedArray(set.tileWidth * set.tileHeight * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = background[0]; rgba[i + 1] = background[1]; rgba[i + 2] = background[2]; rgba[i + 3] = background[3];
  }
  return {
    name: name.trim() || '新瓦片',
    width: set.tileWidth,
    height: set.tileHeight,
    rgba,
    terrain: defaultTileTerrain(set, set.baseTerrain),
  };
}

/** tile16 双网格模板：16 张规范组合，按签名升序生成，供 4×4 排布 */
export function buildTile16Drafts(set: TerrainSetDef, namePrefix: string): TileDraft[] {
  const [aId, bId] = dualTerrainPair(set);
  const colorA = set.terrains.find((t) => t.id === aId)?.color ?? [127, 142, 68, 255];
  const colorB = set.terrains.find((t) => t.id === bId)?.color ?? [198, 133, 86, 255];
  const prefix = namePrefix.trim() || set.name;
  return DUAL_SIGNATURES.map((signature) => ({
    name: `${prefix} ${signature}`,
    width: set.tileWidth,
    height: set.tileHeight,
    rgba: placeholderPixels('ortho', 'dual-corner', signature, colorA, colorB, set.tileWidth, set.tileHeight),
    terrain: {
      ...defaultTileTerrain(set, set.baseTerrain),
      peeringBits: dualPeeringBits(set, signature),
    },
  }));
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
