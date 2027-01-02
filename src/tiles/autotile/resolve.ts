import { modeKeys, cornerReductionActive } from './godot';
import type { Id } from '../../core/types';
import type { Cell, SampleKey } from '../geometry';
import { EMPTY_TERRAIN, type Ruleset, type TerrainId } from './model';

/**
 * 规则解算器（D-056，Godot 单值邻接位口径）：纯函数，输入地形网格 + 由 tile 邻接位编译的规则表，
 * 输出每个显示格的 tile 序号。解算结果是可重建缓存，不进入文档数据。
 */

/** 自动图层的逻辑格数据：每格一个地形 id（EMPTY_TERRAIN 为空格） */
export interface TerrainGrid {
  width: number;
  height: number;
  cells: Int16Array;
  boundary?: TerrainId;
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

type Candidate = { index: number; weight: number };
export interface CompiledRuleset {
  ruleset: Ruleset;
  candidates: Map<string, Candidate[]>;
}

/** 规则与实测邻域共用同一键。缺位不构成规则，Blob 无效角不入键。 */
export function ruleKey(mode: Ruleset['mode'], center: TerrainId | undefined, bits: Partial<Record<SampleKey, TerrainId>>) {
  const values: (number | null)[] = [];
  if (mode !== 'dual-corner') {
    if (center === undefined || center === EMPTY_TERRAIN) return null;
    values.push(center);
  }
  for (const k of modeKeys(mode)) {
    if (mode === 'blob' && !cornerReductionActive(center, bits, k)) {
      // 保留位置分隔符，否则不同方向的有效角可能得到相同序列。
      values.push(null);
      continue;
    }
    const value = bits[k];
    if (value === undefined) return null;
    values.push(value);
  }
  return values.join(',');
}

export function compileRuleset(ruleset: Ruleset, tileIndex: Map<Id, number>): CompiledRuleset {
  const candidates = new Map<string, Candidate[]>();
  for (const rule of ruleset.rules) {
    const bits: Partial<Record<SampleKey, TerrainId>> = {};
    for (const k of modeKeys(ruleset.mode)) bits[k] = rule.match[k]?.terrain;
    const key = ruleKey(ruleset.mode, rule.terrain, bits);
    if (key === null) continue;
    const group = candidates.get(key) ?? [];
    for (const t of rule.tiles) {
      const index = tileIndex.get(t.tileId);
      if (index !== undefined && index >= 0 && t.weight > 0) group.push({ index, weight: t.weight });
    }
    if (group.length) candidates.set(key, group);
  }
  return { ruleset, candidates };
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

export function sampleRule(rs: Pick<Ruleset, 'mode' | 'baseTerrain'>, grid: TerrainGrid, x: number, y: number, offset: SampleOffsetFn) {
  const dual = rs.mode === 'dual-corner';
  const center = dual ? undefined : terrainAt(grid, x, y) ?? EMPTY_TERRAIN;
  const bits: Partial<Record<SampleKey, TerrainId>> = {};
  for (const k of modeKeys(rs.mode)) {
    const o = offset(k);
    bits[k] = terrainAt(grid, x + o.cx, y + o.cy) ?? grid.boundary ?? rs.baseTerrain;
  }
  return { center, bits };
}

export function resolveCell(c: CompiledRuleset, grid: TerrainGrid, x: number, y: number, offset: SampleOffsetFn): [number, boolean] {
  const { mode } = c.ruleset;
  const { center, bits } = sampleRule(c.ruleset, grid, x, y, offset);
  if (center === EMPTY_TERRAIN || (mode === 'dual-corner' && Object.values(bits).every(v => v === EMPTY_TERRAIN))) return [-1, false];
  const key = ruleKey(mode, center, bits);
  const group = key === null ? undefined : c.candidates.get(key);
  return group ? [pickWeighted(group, x, y), false] : [-1, true];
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
