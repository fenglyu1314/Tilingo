import type { TerrainSetDef } from '../../types';
import { BLOB_KEYS, DUAL_KEYS, EDGE_KEYS, type SampleKey } from '../geometry';
import { compileTerrains, createTerrainSet } from '../terrain/model';
import { EMPTY_TERRAIN, type AutotileMode, type Rule, type Ruleset } from './model';
import { BLOB_CORNERS } from './presets';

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

/**
 * Godot 3×3 minimal 角位归约：角位仅在其两侧边位都等于本格地形（即边位 "on"）时生效，
 * 否则从规则中省略（视为 any）。与 `presets.ts` 的 `blobMatch` / `reduceBlobMask`（47 签名）一致；
 * 依据 Godot 3×3 minimal 文档："it makes no sense for a corner bit to be 'on' when either edge bit adjacent to it is not 'on'"
 * （`https://binotaliu.github.io/godot-docs-zh_TW-nightly/tutorials/2d/using_tilemaps.html` §3x3 (minimal)）。
 */
export function cornerReductionActive(
  terrain: number,
  peeringBits: Partial<Record<SampleKey, number>>,
  corner: SampleKey,
): boolean {
  const sides = BLOB_CORNERS.find(([c]) => c === corner);
  if (!sides) return true;
  return peeringBits[sides[1]] === terrain && peeringBits[sides[2]] === terrain;
}

/** 当前邻接位配置中被 3×3 minimal 归约掉的角位（供遮罩 UI 灰显） */
export function reducedCornerKeys(
  mode: AutotileMode,
  terrain: number,
  peeringBits: Partial<Record<SampleKey, number>>,
): SampleKey[] {
  if (mode !== 'blob') return [];
  return BLOB_CORNERS.filter(([c]) => !cornerReductionActive(terrain, peeringBits, c)).map(([c]) => c);
}

/** 由画布中属于该地形集的 tile 编译规则表（blob 模式按 Godot 3×3 minimal 归约角位） */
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
      if (set.mode === 'blob' && BLOB_CORNERS.some(([c]) => c === k) && !cornerReductionActive(cfg.terrain, cfg.peeringBits, k)) continue;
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
