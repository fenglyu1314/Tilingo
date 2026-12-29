import type { Id } from '../../core/types';
import type { Cell, SampleKey } from '../geometry';
import { EMPTY_TERRAIN, type Predicate, type Rule, type Ruleset, type TerrainId } from './model';

/**
 * 规则解算器（D-056，Godot 单值邻接位口径）：纯函数，输入地形网格 + 由 tile 邻接位编译的规则表，
 * 输出每个显示格的 tile 序号。解算结果是可重建缓存，不进入文档数据。
 */

/** 自动图层的逻辑格数据：每格一个地形 id（EMPTY_TERRAIN 为空格） */
export interface TerrainGrid {
  width: number;
  height: number;
  cells: Int16Array;
}

/** 解算缓存：显示格的 tile 序号（指向 Tileset.tiles，-1 为不绘制）与缺失标记 */
export interface ResolvedGrid {
  dual: boolean;
  width: number;
  height: number;
  tiles: Int32Array;
  missing: Uint8Array;
}

export type SampleOffsetFn = (key: SampleKey) => Cell;

interface CompiledRule {
  rule: Rule;
  specificity: number;
  tiles: { index: number; weight: number }[];
}

export interface CompiledRuleset {
  ruleset: Ruleset;
  /** edge / blob：按本格地形预筛的规则序号（特异度降序） */
  byTerrain: Map<TerrainId, number[]>;
  /** dual-corner：按特异度降序的规则序号 */
  dualRules: number[];
  rules: CompiledRule[];
  /** 兜底：地形 → tile 序号 */
  fallback: Map<TerrainId, number>;
}

const BLOB_KEYS_ORDER: SampleKey[] = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const EDGE_KEYS_ORDER: SampleKey[] = ['N', 'E', 'S', 'W'];
const DUAL_KEYS_ORDER: SampleKey[] = ['TL', 'TR', 'BL', 'BR'];

function isAny(p: Predicate | undefined): boolean {
  return p === undefined || p === 'any';
}

/** Godot 单值邻接位匹配：规则中列出的采样位必须与实际邻格地形一致，未列出视为任意 */
function matchGodot(rule: Rule, self: TerrainId, neighbors: Partial<Record<SampleKey, TerrainId>>): boolean {
  for (const k of Object.keys(rule.match) as SampleKey[]) {
    const p = rule.match[k];
    if (isAny(p)) continue;
    const actual = neighbors[k] ?? EMPTY_TERRAIN;
    if (p === 'empty') { if (actual !== EMPTY_TERRAIN) return false; }
    else if (p === 'same') { if (actual !== self) return false; }
    else if (p === 'other') { if (actual === self || actual === EMPTY_TERRAIN) return false; }
    else if (typeof p === 'object') { if (actual !== p.terrain) return false; }
  }
  return true;
}

function specificity(rule: Rule): number {
  return Object.values(rule.match).filter((p) => !isAny(p)).length;
}

/** 编译规则表：按地形预筛并按特异度降序，确定谓词多者优先 */
export function compileRuleset(ruleset: Ruleset, tileIndex: Map<Id, number>): CompiledRuleset {
  const rules: CompiledRule[] = ruleset.rules.map((rule) => ({
    rule,
    specificity: specificity(rule),
    tiles: rule.tiles
      .map((t) => ({ index: tileIndex.get(t.tileId) ?? -1, weight: Math.max(0, t.weight) }))
      .filter((t) => t.index >= 0 && t.weight > 0),
  }));
  const order = rules.map((_, i) => i).filter((i) => rules[i].tiles.length > 0).sort((a, b) => rules[b].specificity - rules[a].specificity || a - b);
  const byTerrain = new Map<TerrainId, number[]>();
  for (const t of ruleset.terrains) {
    byTerrain.set(t.id, order.filter((i) => rules[i].rule.terrain === undefined || rules[i].rule.terrain === t.id));
  }
  const fallback = new Map<TerrainId, number>();
  for (const t of ruleset.terrains) {
    const idx = t.tileId ? tileIndex.get(t.tileId) ?? -1 : -1;
    if (idx >= 0) { fallback.set(t.id, idx); continue; }
    const first = (byTerrain.get(t.id) ?? []).find((i) => rules[i].rule.terrain === t.id);
    if (first !== undefined) fallback.set(t.id, rules[first].tiles[0].index);
  }
  return { ruleset, byTerrain, dualRules: order, rules, fallback };
}

/** 格坐标哈希 → [0,1)，用于同签名多张 tile 的稳定随机 */
export function cellHash(x: number, y: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** 按权重以格坐标哈希做稳定随机：同签名多张 tile 的出现比例 = 各自 probability 之比 */
function pickWeighted(tiles: { index: number; weight: number }[], x: number, y: number): number {
  if (!tiles.length) return -1;
  if (tiles.length === 1) return tiles[0].index;
  const total = tiles.reduce((s, t) => s + t.weight, 0);
  let r = cellHash(x, y) * total;
  for (const t of tiles) {
    r -= t.weight;
    if (r < 0) return t.index;
  }
  return tiles[tiles.length - 1].index;
}

/** 取最高特异度的命中规则组，合并同邻域的全部候选 tile 后按概率加权随机 */
function pickFromHits(c: CompiledRuleset, hits: number[], x: number, y: number): number {
  if (!hits.length) return -1;
  let bestSpec = -1;
  for (const i of hits) bestSpec = Math.max(bestSpec, c.rules[i].specificity);
  const tiles = hits.filter((i) => c.rules[i].specificity === bestSpec).flatMap((i) => c.rules[i].tiles);
  return pickWeighted(tiles, x, y);
}

function terrainAt(grid: TerrainGrid, cx: number, cy: number): TerrainId | null {
  if (cx < 0 || cy < 0 || cx >= grid.width || cy >= grid.height) return null;
  return grid.cells[cy * grid.width + cx];
}

export function isDualMode(ruleset: Ruleset): boolean {
  return ruleset.mode === 'dual-corner';
}

export function displaySize(ruleset: Ruleset, grid: { width: number; height: number }): { width: number; height: number } {
  return isDualMode(ruleset) ? { width: grid.width + 1, height: grid.height + 1 } : { width: grid.width, height: grid.height };
}

/**
 * 解算单个显示格，返回 [tile 序号, 是否缺失]。
 * - edge / blob：地图外邻格视为与本格相同（地图边缘不出现收边），空格为 EMPTY_TERRAIN；本格为空则不绘制。
 * - dual-corner：地图外逻辑格按底地形计算（D-054）。
 */
export function resolveCell(c: CompiledRuleset, grid: TerrainGrid, x: number, y: number, offset: SampleOffsetFn): [number, boolean] {
  const rs = c.ruleset;
  if (rs.mode === 'dual-corner') {
    const corners: Partial<Record<SampleKey, TerrainId>> = {};
    const cornerList: TerrainId[] = [];
    for (const k of DUAL_KEYS_ORDER) {
      const o = offset(k);
      const t = terrainAt(grid, x + o.cx, y + o.cy);
      const v = t === null || t === EMPTY_TERRAIN ? rs.baseTerrain : t;
      corners[k] = v;
      cornerList.push(v);
    }
    const hits = c.dualRules.filter((i) => matchGodot(c.rules[i].rule, rs.baseTerrain, corners));
    const picked = pickFromHits(c, hits, x, y);
    if (picked >= 0) return [picked, false];
    // 兜底：取四角中出现最多的地形（并列取底地形优先）的代表 tile
    const counts = new Map<TerrainId, number>();
    for (const t of cornerList) counts.set(t, (counts.get(t) ?? 0) + 1);
    let best = rs.baseTerrain;
    let bestCount = counts.get(best) ?? 0;
    for (const [t, n] of counts) if (n > bestCount) { best = t; bestCount = n; }
    return [c.fallback.get(best) ?? -1, true];
  }
  const self = terrainAt(grid, x, y);
  if (self === null || self === EMPTY_TERRAIN) return [-1, false];
  const keys = rs.mode === 'blob' ? BLOB_KEYS_ORDER : EDGE_KEYS_ORDER;
  const neighbors: Partial<Record<SampleKey, TerrainId>> = {};
  for (const k of keys) {
    const o = offset(k);
    const t = terrainAt(grid, x + o.cx, y + o.cy);
    neighbors[k] = t === null ? self : t;
  }
  const hits = (c.byTerrain.get(self) ?? []).filter((i) => matchGodot(c.rules[i].rule, self, neighbors));
  const picked = pickFromHits(c, hits, x, y);
  if (picked >= 0) return [picked, false];
  return [c.fallback.get(self) ?? -1, true];
}

export function createResolved(ruleset: Ruleset, grid: TerrainGrid): ResolvedGrid {
  const { width, height } = displaySize(ruleset, grid);
  return { dual: isDualMode(ruleset), width, height, tiles: new Int32Array(width * height).fill(-1), missing: new Uint8Array(width * height) };
}

export function resolveAll(c: CompiledRuleset, grid: TerrainGrid, offset: SampleOffsetFn): ResolvedGrid {
  const out = createResolved(c.ruleset, grid);
  for (let y = 0; y < out.height; y++) {
    for (let x = 0; x < out.width; x++) {
      const [tile, missing] = resolveCell(c, grid, x, y, offset);
      out.tiles[y * out.width + x] = tile;
      out.missing[y * out.width + x] = missing ? 1 : 0;
    }
  }
  return out;
}

/**
 * 增量解算（§7.6）：逻辑格集合变化后只重算受影响的显示格。
 * edge / blob 为变化格及其 8 邻域；双网格为四角任一落在变化格上的显示格（每个逻辑格影响 4 个显示格）。
 * 返回实际变化的显示格数。
 */
export function resolveChanged(c: CompiledRuleset, grid: TerrainGrid, resolved: ResolvedGrid, changed: Iterable<Cell>, offset: SampleOffsetFn): number {
  const touched = new Set<number>();
  const push = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= resolved.width || y >= resolved.height) return;
    touched.add(y * resolved.width + x);
  };
  for (const { cx, cy } of changed) {
    if (resolved.dual) {
      // 逻辑格 (cx, cy) 是显示格 (cx..cx+1, cy..cy+1) 的一角
      push(cx, cy); push(cx + 1, cy); push(cx, cy + 1); push(cx + 1, cy + 1);
    } else {
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) push(cx + dx, cy + dy);
    }
  }
  let count = 0;
  for (const i of touched) {
    const x = i % resolved.width;
    const y = (i - x) / resolved.width;
    const [tile, missing] = resolveCell(c, grid, x, y, offset);
    if (resolved.tiles[i] !== tile || resolved.missing[i] !== (missing ? 1 : 0)) count++;
    resolved.tiles[i] = tile;
    resolved.missing[i] = missing ? 1 : 0;
  }
  return count;
}
