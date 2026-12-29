import type { TerrainSetDef } from '../../types';
import { BLOB_KEYS, DUAL_KEYS, EDGE_KEYS, type SampleKey } from '../geometry';
import { compileTerrains, createTerrainSet } from '../terrain/model';
import { EMPTY_TERRAIN, type AutotileMode, type Rule, type Ruleset } from './model';

/**
 * Godot 单值邻接位 → 声明式规则表（D-056）：
 * 每张 tile 自带 terrainSetId / terrain / peeringBits（每方向一个地形 id 或 -1 空白）/ probability，
 * 由本模块编译出解算器所需的 Ruleset，不另维护独立规则表。
 */

export interface GodotTileTerrain {
  terrainSetId: string;
  terrain: number;
  peeringBits: Partial<Record<SampleKey, number>>;
  probability: number;
}

export interface GodotTileInput {
  id: string;
  terrain?: GodotTileTerrain;
}

export type GodotTerrainSetInput = Pick<TerrainSetDef, 'id' | 'mode' | 'terrains' | 'baseTerrain'>;
export type GodotTerrainSetDef = TerrainSetDef;

export function modeKeys(mode: AutotileMode): SampleKey[] {
  if (mode === 'dual-corner') return DUAL_KEYS;
  if (mode === 'blob') return BLOB_KEYS;
  return EDGE_KEYS;
}

export function createTerrainSetDef(name: string, mode: AutotileMode, terrainNames: string[], tileWidth: number, tileHeight: number): GodotTerrainSetDef {
  return createTerrainSet(name, mode, tileWidth, tileHeight, terrainNames);
}

/** 新建 tile 的默认地形配置：所有有效邻接位刷为本地形（Godot 纯色块语义） */
export function defaultTileTerrain(set: GodotTerrainSetInput, terrain: number = set.baseTerrain): GodotTileTerrain {
  const peeringBits: Partial<Record<SampleKey, number>> = {};
  for (const k of modeKeys(set.mode)) peeringBits[k] = terrain;
  return { terrainSetId: set.id, terrain, peeringBits, probability: 1 };
}

/** 由画布中属于该地形集的 tile 编译规则表 */
export function compileRulesFromTiles(set: GodotTerrainSetInput, tiles: GodotTileInput[]): Ruleset {
  const terrains = compileTerrains(set);
  const keys = modeKeys(set.mode);
  const rules: Rule[] = [];
  for (const tile of tiles) {
    const cfg = tile.terrain;
    if (!cfg || cfg.terrainSetId !== set.id) continue;
    const match: Rule['match'] = {};
    for (const k of keys) {
      const bit = cfg.peeringBits[k];
      if (bit === undefined) continue;
      match[k] = bit === EMPTY_TERRAIN ? 'empty' : { terrain: bit };
    }
    rules.push({
      id: `rule-${tile.id}`,
      terrain: set.mode === 'dual-corner' ? undefined : cfg.terrain,
      match,
      tiles: [{ tileId: tile.id, weight: Math.max(0.01, cfg.probability || 1) }],
    });
  }
  return { mode: set.mode, terrains, baseTerrain: set.baseTerrain, rules };
}
