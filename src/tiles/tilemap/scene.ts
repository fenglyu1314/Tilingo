import type { Id } from '../../core/types';
import { EMPTY_TERRAIN, type Ruleset } from '../autotile/model';
import { modeKeys, reducedCornerKeys } from '../autotile/godot';
import { ruleKey, sampleRule, compileRuleset, resolveAll, resolveChanged, type CompiledRuleset, type ResolvedGrid } from '../autotile/resolve';
import { createGeometry, tileDrawRect, type Cell, type GridGeometry, type Point } from '../geometry';
import { tileIndexMap, type Tileset } from '../tileset/model';
import { manualMatrix, terrainGrid, type AutoTilemapLayer, type Tilemap, type TilemapLayer } from './model';

/** 一次贴图：tile 序号（指向 Tileset.tiles）+ 世界坐标矩形 + 可选 2×2 变换（手动图层翻转 / 旋转） */
export interface TileQuad {
  tileIndex: number;
  x: number;
  y: number;
  w: number;
  h: number;
  m: [number, number, number, number] | null;
}

/** 仅传递定位时的邻块 ID。像素始终从编辑中的画布读取。 */
export function neighborhood(grid: ResolvedGrid, ids: Id[], x: number, y: number): (Id | null)[] {
  return Array.from({ length: 9 }, (_, i) => {
    const col = x + i % 3 - 1, row = y + Math.floor(i / 3) - 1;
    if (col < 0 || row < 0 || col >= grid.width || row >= grid.height) return null;
    return ids[grid.tiles[row * grid.width + col]] ?? null;
  });
}

export function hitSource(quads: TileQuad[], x: number, y: number, diamond = false) {
  for (let i = quads.length - 1; i >= 0; i--) {
    const q = quads[i];
    if (diamond && Math.abs((x - q.x) / q.w - 0.5) + Math.abs((y - q.y) / q.h - 0.5) > 0.5) continue;
    if (x >= q.x && y >= q.y && x < q.x + q.w && y < q.y + q.h) return q;
  }
  return undefined;
}

/** 显示格邻域与 resolveCell 使用相同的地图边界和空格语义。 */
export function describeNeighborhood(map: Tilemap, layer: AutoTilemapLayer, rules: Ruleset,
  geo: GridGeometry, x: number, y: number) {
  const dual = rules.mode === 'dual-corner';
  const self = dual ? rules.baseTerrain : layer.cells[y * map.width + x];
  const name = (id: number) => id === EMPTY_TERRAIN ? '空' :
    rules.terrains.find(t => t.id === id)?.name ?? '未知(' + id + ')';
  const labels = { TL: '左上', TR: '右上', BL: '左下', BR: '右下',
    N: '上', NE: '右上', E: '右', SE: '右下', S: '下', SW: '左下', W: '左', NW: '左上' };
  const keys = modeKeys(rules.mode);
  const { bits: values } = sampleRule(rules, terrainGrid(map, layer), x, y, k => geo.sampleOffset(k));
  const ignored = reducedCornerKeys(rules.mode, self, values);
  return (dual ? '' : '中心 ' + name(self) + '  ') +
    keys.filter(k => !ignored.includes(k)).map(k => labels[k] + ' ' + name(values[k]!)).join('  ');
}

export interface LayerScene {
  layerId: Id;
  tilesetId: Id;
  opacity: number;
  quads: TileQuad[];
  /** 无规则命中的显示格多边形（编辑器叠加「缺失」标记） */
  missing: Point[][];
}

export function mapGeometry(map: Tilemap): GridGeometry {
  return createGeometry(map.geometry, map.cellWidth, map.cellHeight, map.width, map.height);
}

interface ResolveEntry {
  cells: Int16Array;
  ruleset: Tileset['ruleset'];
  tiles: Tileset['tiles'];
  compiled: CompiledRuleset;
  resolved: ResolvedGrid;
}

/**
 * 解算缓存（§7.6）：按「图层格缓冲 + 规则表 + tile 列表」引用判定是否需要全量重算；
 * 笔刷原位修改格数据时调用 updateCells 增量重算受影响显示格。不进入文档数据。
 */
export class TilemapResolveCache {
  private entries = new Map<Id, ResolveEntry>();

  get(map: Tilemap, layer: AutoTilemapLayer, tileset: Tileset): ResolvedGrid {
    const e = this.entries.get(layer.id);
    if (e && e.cells === layer.cells && e.ruleset === tileset.ruleset && e.tiles === tileset.tiles && e.resolved.width === (e.resolved.dual ? map.width + 1 : map.width)) {
      return e.resolved;
    }
    const compiled = compileRuleset(tileset.ruleset, tileIndexMap(tileset));
    const geo = mapGeometry(map);
    const resolved = resolveAll(compiled, terrainGrid(map, layer), (k) => geo.sampleOffset(k));
    this.entries.set(layer.id, { cells: layer.cells, ruleset: tileset.ruleset, tiles: tileset.tiles, compiled, resolved });
    return resolved;
  }

  /** 原位修改格数据后增量重算；缓存失配时退化为全量 */
  updateCells(map: Tilemap, layer: AutoTilemapLayer, tileset: Tileset, changed: Cell[]): void {
    const e = this.entries.get(layer.id);
    if (!e || e.cells !== layer.cells || e.ruleset !== tileset.ruleset || e.tiles !== tileset.tiles) {
      this.entries.delete(layer.id);
      this.get(map, layer, tileset);
      return;
    }
    const geo = mapGeometry(map);
    resolveChanged(e.compiled, terrainGrid(map, layer), e.resolved, changed, (k) => geo.sampleOffset(k));
  }

  prune(alive: Set<Id>): void {
    for (const id of this.entries.keys()) if (!alive.has(id)) this.entries.delete(id);
  }
}

/** 生成一个 Tilemap 图层的贴图列表（按几何绘制顺序，由后往前） */
export function buildLayerScene(map: Tilemap, geo: GridGeometry, layer: TilemapLayer, tileset: Tileset, cache: TilemapResolveCache): LayerScene {
  const quads: TileQuad[] = [];
  const missing: Point[][] = [];
  const tw = tileset.tileWidth;
  const th = tileset.tileHeight;
  if (layer.mode === 'auto') {
    const resolved = cache.get(map, layer, tileset);
    for (const { cx: x, cy: y } of geo.drawOrder(resolved.width, resolved.height)) {
      const i = y * resolved.width + x;
      const poly = resolved.dual ? geo.displayPolygon(x, y) : geo.cellPolygon(x, y);
      if (resolved.missing[i]) missing.push(poly);
      const idx = resolved.tiles[i];
      if (idx < 0) continue;
      const r = tileDrawRect(poly, tw, th, tileset.anchor);
      quads.push({ tileIndex: idx, x: r.x, y: r.y, w: r.width, h: r.height, m: null });
    }
  } else {
    const index = tileIndexMap(tileset);
    for (const { cx, cy } of geo.drawOrder(map.width, map.height)) {
      const cell = layer.cells[cy * map.width + cx];
      if (!cell) continue;
      const poly = geo.cellPolygon(cx, cy);
      const idx = index.get(cell.tileId) ?? -1;
      if (idx < 0) { missing.push(poly); continue; }
      const r = tileDrawRect(poly, tw, th, tileset.anchor);
      const m = cell.flipX || cell.flipY || cell.rot ? manualMatrix(cell) : null;
      quads.push({ tileIndex: idx, x: r.x, y: r.y, w: r.width, h: r.height, m });
    }
  }
  return { layerId: layer.id, tilesetId: tileset.id, opacity: layer.opacity, quads, missing };
}

/** 用 2×2 变换矩阵对 tile 像素做最近邻变换（翻转 / 90° 旋转，方形 tile 尺寸不变） */
export function transformTilePixels(src: Uint8ClampedArray, w: number, h: number, m: [number, number, number, number]): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  // 逆矩阵（正交矩阵的逆 = 转置）
  const [a, b, c, d] = m;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x + 0.5 - w / 2;
      const dy = y + 0.5 - h / 2;
      const sx = Math.floor(a * dx + c * dy + w / 2);
      const sy = Math.floor(b * dx + d * dy + h / 2);
      if (sx < 0 || sy < 0 || sx >= w || sy >= h) continue;
      const si = (sy * w + sx) * 4;
      const di = (y * w + x) * 4;
      out[di] = src[si]; out[di + 1] = src[si + 1]; out[di + 2] = src[si + 2]; out[di + 3] = src[si + 3];
    }
  }
  return out;
}

/** 按当前显示格重新采样，避免预览窗口过期时创建重复或错误的规则。 */
export function missingCombination(map: Tilemap, layer: AutoTilemapLayer, rules: Ruleset, x: number, y: number) {
  const pad = rules.mode === 'dual-corner' ? 1 : 0;
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= map.width + pad || y >= map.height + pad) return;
  const geo = mapGeometry(map);
  const { center, bits } = sampleRule(rules, terrainGrid(map, layer), x, y, k => geo.sampleOffset(k));
  const key = ruleKey(rules.mode, center, bits);
  if (!key || (rules.mode === 'dual-corner' && Object.values(bits).every(v => v === EMPTY_TERRAIN))) return;
  const index = new Map(rules.rules.flatMap(r => r.tiles.map(t => [t.tileId, 0] as const)));
  if (compileRuleset(rules, index).candidates.has(key)) return;
  return { terrainSetId: layer.tilesetId, terrain: center, peeringBits: bits, probability: 1 };
}

/** 用户主动检查时才遍历缺失位置。相同规则在多个位置重复出现只算一种。 */
export function missingSummary(map: Tilemap, layer: AutoTilemapLayer, rules: Ruleset, resolved: ResolvedGrid) {
  const geo = mapGeometry(map);
  const grid = terrainGrid(map, layer);
  const keys = new Set<string>();
  let cells = 0;
  for (let i = 0; i < resolved.missing.length; i++) {
    if (!resolved.missing[i]) continue;
    cells++;
    const { center, bits } = sampleRule(rules, grid, i % resolved.width, Math.floor(i / resolved.width), k => geo.sampleOffset(k));
    const key = ruleKey(rules.mode, center, bits);
    if (key !== null) keys.add(key);
  }
  return { combinations: keys.size, cells };
}
