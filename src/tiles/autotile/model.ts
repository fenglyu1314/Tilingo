import type { Id, RGBA } from '../../core/types';
import type { SampleKey } from '../geometry';

export type TerrainId = number;
/** 空白是可参与精确匹配的保留地形。 */
export const EMPTY_TERRAIN: TerrainId = -1;

export interface Terrain {
  id: TerrainId;
  name: string;
  color: RGBA;
  /** 图集代表图块 */
  tileId?: Id | null;
}

export type AutotileMode = 'edge' | 'blob' | 'dual-corner';

export const AUTOTILE_MODE_LABELS: Record<AutotileMode, string> = {
  'dual-corner': '四角（双网格）',
  blob: '八邻域（Blob）',
  edge: '四边',
};

export type Predicate = { terrain: TerrainId };

export interface RuleTile {
  tileId: Id;
  weight: number;
}

export interface Rule {
  id: Id;
  /** edge / blob：本格地形；dual-corner 不用 */
  terrain?: TerrainId;
  /** 仅 Blob 无效角可省略 */
  match: Partial<Record<SampleKey, Predicate>>;
  /** 多张时按权重以格坐标哈希稳定随机 */
  tiles: RuleTile[];
}

export interface Ruleset {
  mode: AutotileMode;
  terrains: Terrain[];
  baseTerrain: TerrainId;
  rules: Rule[];
}

export function terrainById(ruleset: Ruleset, id: TerrainId): Terrain | undefined {
  return ruleset.terrains.find((t) => t.id === id);
}

export function nextTerrainId(ruleset: Ruleset): TerrainId {
  return ruleset.terrains.reduce((m, t) => Math.max(m, t.id), -1) + 1;
}

export function predicateEquals(a: Predicate | undefined, b: Predicate | undefined): boolean {
  return a?.terrain === b?.terrain;
}

export const DEFAULT_TERRAIN_COLORS: RGBA[] = [
  [96, 168, 72, 255],
  [150, 104, 60, 255],
  [70, 130, 200, 255],
  [200, 180, 110, 255],
  [140, 140, 150, 255],
  [190, 90, 90, 255],
];
