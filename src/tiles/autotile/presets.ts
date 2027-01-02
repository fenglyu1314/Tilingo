import { newId } from '../../core/surface';
import type { Id } from '../../core/types';
import type { SampleKey } from '../geometry';
import { DEFAULT_TERRAIN_COLORS, predicateEquals, type AutotileMode, type Rule, type Ruleset, type Terrain, type TerrainId } from './model';

/**
 * 规则表预设生成器（D-046）：边模式 16 / blob47 / 双网格 tile16 都只是规则表的预设，不是三套代码。
 * 下列位定义只用于生成规则、指派界面与批量导入导出的规范索引，持久化的始终是规则表。
 */

/** 边模式：N=1 E=2 S=4 W=8，位为 1 表示该方向邻格与本格同地形 */
export const EDGE_BIT: Partial<Record<SampleKey, number>> = { N: 1, E: 2, S: 4, W: 8 };
/** blob：N=1 NE=2 E=4 SE=8 S=16 SW=32 W=64 NW=128 */
export const BLOB_BIT: Partial<Record<SampleKey, number>> = { N: 1, NE: 2, E: 4, SE: 8, S: 16, SW: 32, W: 64, NW: 128 };
/** 双网格规范索引（§7.3）：index = TL·8 + TR·4 + BL·2 + BR·1，某角为地形 B 记 1；0 = 纯 A，15 = 纯 B */
export const DUAL_BIT: Partial<Record<SampleKey, number>> = { TL: 8, TR: 4, BL: 2, BR: 1 };

/** blob 角位及其两侧边位：[角位, 边位 A, 边位 B]；Godot 3×3 minimal 归约共用 */
export const BLOB_CORNERS: [SampleKey, SampleKey, SampleKey][] = [['NE', 'N', 'E'], ['SE', 'S', 'E'], ['SW', 'S', 'W'], ['NW', 'N', 'W']];

/** blob 约简：角位只在其两侧边位都为 1 时保留 */
export function reduceBlobMask(mask: number): number {
  let m = mask;
  for (const [corner, a, b] of BLOB_CORNERS) {
    if (!((m & BLOB_BIT[a]!) && (m & BLOB_BIT[b]!))) m &= ~BLOB_BIT[corner]!;
  }
  return m;
}

/** 47 个 blob 签名（约简后去重，升序） */
export const BLOB_SIGNATURES: number[] = (() => {
  const set = new Set<number>();
  for (let m = 0; m < 256; m++) set.add(reduceBlobMask(m));
  return [...set].sort((a, b) => a - b);
})();

export const EDGE_SIGNATURES: number[] = Array.from({ length: 16 }, (_, i) => i);
export const DUAL_SIGNATURES: number[] = Array.from({ length: 16 }, (_, i) => i);

/** 模式的规范签名顺序（批量导入 / 导出 tileset 图集的排布顺序） */
export function presetSignatures(mode: AutotileMode): number[] {
  if (mode === 'blob') return BLOB_SIGNATURES;
  if (mode === 'edge') return EDGE_SIGNATURES;
  return DUAL_SIGNATURES;
}

export function presetSize(mode: AutotileMode): number {
  return presetSignatures(mode).length;
}

export function edgeMatch(sig: number, center: TerrainId, background: TerrainId): Rule['match'] {
  const match: Rule['match'] = {};
  for (const [k, bit] of Object.entries(EDGE_BIT) as [SampleKey, number][]) match[k] = sig & bit ? { terrain: center } : { terrain: background };
  return match;
}

export function blobMatch(sig: number, center: TerrainId, background: TerrainId): Rule['match'] {
  const match: Rule['match'] = {};
  for (const k of ['N', 'E', 'S', 'W'] as SampleKey[]) match[k] = sig & BLOB_BIT[k]! ? { terrain: center } : { terrain: background };
  for (const [corner, a, b] of BLOB_CORNERS) {
    // 两侧边都相连时角才有意义；否则该角不参与判定
    if ((sig & BLOB_BIT[a]!) && (sig & BLOB_BIT[b]!)) match[corner] = sig & BLOB_BIT[corner]! ? { terrain: center } : { terrain: background };
  }
  return match;
}

export function dualMatch(sig: number, a: TerrainId, b: TerrainId): Rule['match'] {
  const match: Rule['match'] = {};
  for (const [k, bit] of Object.entries(DUAL_BIT) as [SampleKey, number][]) match[k] = { terrain: sig & bit ? b : a };
  return match;
}

/** 双网格的两种地形：A = 底地形（若在列表中），B = 另一种 */
export function dualPair(ruleset: Ruleset): [TerrainId, TerrainId] | null {
  if (ruleset.terrains.length < 2) return null;
  const a = ruleset.terrains.some((t) => t.id === ruleset.baseTerrain) ? ruleset.baseTerrain : ruleset.terrains[0].id;
  const b = ruleset.terrains.find((t) => t.id !== a)!.id;
  return [a, b];
}

export interface PresetCombo {
  /** 在规范顺序中的序号 */
  index: number;
  signature: number;
  terrain?: TerrainId;
  match: Rule['match'];
}

/** 列出某模式下（某地形的）全部规范组合，供邻接图鉴与指派界面使用 */
export function presetCombos(ruleset: Ruleset, terrain?: TerrainId): PresetCombo[] {
  const sigs = presetSignatures(ruleset.mode);
  if (ruleset.mode === 'dual-corner') {
    const pair = dualPair(ruleset);
    if (!pair) return [];
    return sigs.map((signature, index) => ({ index, signature, match: dualMatch(signature, pair[0], pair[1]) }));
  }
  if (terrain === undefined) return [];
  const make = ruleset.mode === 'blob' ? blobMatch : edgeMatch;
  return sigs.map((signature, index) => ({ index, signature, terrain, match: make(signature, terrain, ruleset.terrains.find(t => t.id !== terrain)?.id ?? -1) }));
}

export function sameMatch(a: Rule['match'], b: Rule['match']): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as SampleKey[]);
  for (const k of keys) if (!predicateEquals(a[k], b[k])) return false;
  return true;
}

export function findRule(ruleset: Ruleset, terrain: TerrainId | undefined, match: Rule['match']): Rule | undefined {
  return ruleset.rules.find((r) => r.terrain === terrain && sameMatch(r.match, match));
}

/** 补齐当前地形的全部预设规则（保留已有规则与指派），移除已删除地形的规则 */
export function ensurePresetRules(ruleset: Ruleset): Ruleset {
  const terrainIds = new Set(ruleset.terrains.map((t) => t.id));
  const rules = ruleset.rules.filter((r) => {
    if (ruleset.mode === 'dual-corner') {
      return Object.values(r.match).every((p) => !p || typeof p === 'string' || terrainIds.has(p.terrain));
    }
    return r.terrain !== undefined && terrainIds.has(r.terrain);
  });
  const combos = ruleset.mode === 'dual-corner'
    ? presetCombos(ruleset)
    : ruleset.terrains.flatMap((t) => presetCombos(ruleset, t.id));
  for (const c of combos) {
    if (!rules.some((r) => r.terrain === c.terrain && sameMatch(r.match, c.match))) {
      rules.push({ id: newId(), terrain: c.terrain, match: c.match, tiles: [] });
    }
  }
  return { ...ruleset, rules };
}

export function createRuleset(mode: AutotileMode, terrainNames: string[]): Ruleset {
  const names = mode === 'dual-corner' ? [terrainNames[0] || '地形 A', terrainNames[1] || '地形 B'] : (terrainNames.length ? terrainNames : ['地形 A']);
  const terrains: Terrain[] = names.map((name, i) => ({ id: i, name, color: DEFAULT_TERRAIN_COLORS[i % DEFAULT_TERRAIN_COLORS.length], tileId: null }));
  return ensurePresetRules({ mode, terrains, baseTerrain: terrains[0].id, rules: [] });
}

/** 把某组合指派为单张 tile（null 清空）；返回新规则表 */
export function assignComboTile(ruleset: Ruleset, combo: PresetCombo, tileId: Id | null): Ruleset {
  const existing = findRule(ruleset, combo.terrain, combo.match);
  const tiles = tileId ? [{ tileId, weight: 1 }] : [];
  if (existing) {
    return { ...ruleset, rules: ruleset.rules.map((r) => (r === existing ? { ...r, tiles } : r)) };
  }
  return { ...ruleset, rules: [...ruleset.rules, { id: newId(), terrain: combo.terrain, match: combo.match, tiles }] };
}

/** 为组合追加一张变体 tile（同签名多张，按权重稳定随机） */
export function addComboVariant(ruleset: Ruleset, combo: PresetCombo, tileId: Id): Ruleset {
  const existing = findRule(ruleset, combo.terrain, combo.match);
  if (!existing) return assignComboTile(ruleset, combo, tileId);
  if (existing.tiles.some((t) => t.tileId === tileId)) return ruleset;
  return { ...ruleset, rules: ruleset.rules.map((r) => (r === existing ? { ...r, tiles: [...r.tiles, { tileId, weight: 1 }] } : r)) };
}

/** 按规范顺序把一组 tile 依次指派给某地形（或双网格）的全部组合（批量导入） */
export function assignInPresetOrder(ruleset: Ruleset, tileIds: Id[], terrain?: TerrainId): Ruleset {
  let next = ruleset;
  const combos = presetCombos(ruleset, terrain);
  combos.forEach((c, i) => {
    if (i < tileIds.length) next = assignComboTile(next, c, tileIds[i]);
  });
  return next;
}

/** 删除 tile 时：规则中的引用保留为「失效」由渲染兜底标记（§7.5）；此函数仅供显式清理时使用 */
export function removeTileFromRules(ruleset: Ruleset, tileId: Id): Ruleset {
  return {
    ...ruleset,
    terrains: ruleset.terrains.map((t) => (t.tileId === tileId ? { ...t, tileId: null } : t)),
    rules: ruleset.rules.map((r) => (r.tiles.some((t) => t.tileId === tileId) ? { ...r, tiles: r.tiles.filter((t) => t.tileId !== tileId) } : r)),
  };
}

export function comboLabel(mode: AutotileMode, signature: number): string {
  if (mode === 'dual-corner') {
    const c = (bit: number) => (signature & bit ? 'B' : 'A');
    return `${c(8)}${c(4)}/${c(2)}${c(1)}`;
  }
  return `#${signature}`;
}
