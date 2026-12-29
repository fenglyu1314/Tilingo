import type { Id, RGBA } from '../../core/types';
import type { SampleKey } from '../geometry';

/**
 * 自动拼接规则表（D-046 / D-048）：「邻域采样 + 谓词 → tile」的声明式数据，随 Tile 文档以 JSON 保存。
 * - edge / blob：自连接模型，谓词为 same / other / any（邻格与本格地形是否相同），每种地形独立一套规则；
 * - dual-corner：双网格过渡模型，谓词为 { terrain } / any（显示格四角逻辑格的地形 id），固定 2 种地形（D-046）。
 */

export type TerrainId = number;
/** 自动图层中的空格（edge / blob 可用；双网格暂不支持空格，D-054） */
export const EMPTY_TERRAIN: TerrainId = -1;

export interface Terrain {
  id: TerrainId;
  name: string;
  color: RGBA;
  /** 代表 tile：无规则命中时的兜底贴图（§7.5） */
  tileId?: Id | null;
}

export type AutotileMode = 'edge' | 'blob' | 'dual-corner';

export const AUTOTILE_MODE_LABELS: Record<AutotileMode, string> = {
  'dual-corner': '双网格角模式（tile16）',
  blob: '边+角 blob（47）',
  edge: '边模式（16）',
};

/** Godot 单值邻接位口径（D-056）：单值地形 id、-1 空白或相对谓词 */
export type Predicate = 'same' | 'other' | 'any' | 'empty' | { terrain: TerrainId };

export interface RuleTile {
  tileId: Id;
  weight: number;
}

export interface Rule {
  id: Id;
  /** edge / blob：本格地形；dual-corner 不用 */
  terrain?: TerrainId;
  /** 未列出的采样位视为 any */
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
  const na = a ?? 'any';
  const nb = b ?? 'any';
  if (typeof na === 'string' || typeof nb === 'string') return na === nb;
  return na.terrain === nb.terrain;
}

export const DEFAULT_TERRAIN_COLORS: RGBA[] = [
  [96, 168, 72, 255],
  [150, 104, 60, 255],
  [70, 130, 200, 255],
  [200, 180, 110, 255],
  [140, 140, 150, 255],
  [190, 90, 90, 255],
];
