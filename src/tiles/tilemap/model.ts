import { newId } from '../../core/surface';
import type { Id } from '../../core/types';
import { EMPTY_TERRAIN, type TerrainId } from '../autotile/model';
import type { TerrainGrid } from '../autotile/resolve';
import { createGeometry, type GridKind } from '../geometry';
import { BLOB_BIT, DUAL_BIT, EDGE_BIT, presetSignatures } from '../autotile/presets';
import { modeKeys } from '../autotile/godot';
import type { TerrainSetDef } from '../../types';

/** 手动图层的一格：直接指定 tile，先按 flipX / flipY 翻转，再顺时针旋转 rot×90° */
export interface ManualCell {
  tileId: Id;
  flipX: boolean;
  flipY: boolean;
  rot: 0 | 1 | 2 | 3;
}

interface TilemapLayerBase {
  id: Id;
  name: string;
  visible: boolean;
  opacity: number;
  /** 每个 Tilemap 图层绑定一个 Tileset + 一种模式（D-046） */
  tilesetId: Id;
}

/** 自动图层：逻辑格存地形 id（权威数据），由绑定 Tileset 的规则表解算 */
export interface AutoTilemapLayer extends TilemapLayerBase {
  mode: 'auto';
  boundary?: TerrainId;
  cells: Int16Array;
}

/** 手动图层：逐格存 tile 引用 + 翻转 / 旋转，不解算 */
export interface ManualTilemapLayer extends TilemapLayerBase {
  mode: 'manual';
  cells: (ManualCell | null)[];
}

export type TilemapLayer = AutoTilemapLayer | ManualTilemapLayer;

export interface Tilemap {
  id: Id;
  name: string;
  /** 几何在新建时确定（D-047）；图层只能绑定同几何的 Tileset */
  geometry: GridKind;
  cellWidth: number;
  cellHeight: number;
  width: number;
  height: number;
  layers: TilemapLayer[];
}

export interface NewTilemapOptions {
  name: string;
  geometry: GridKind;
  cellWidth: number;
  cellHeight: number;
  width: number;
  height: number;
}

export function createTilemap(opts: NewTilemapOptions): Tilemap {
  return { id: newId(), ...opts, layers: [] };
}

export function createAutoLayer(map: Tilemap, tilesetId: Id, name: string, fill: TerrainId): AutoTilemapLayer {
  return { id: newId(), name, visible: true, opacity: 1, tilesetId, mode: 'auto', boundary: fill, cells: new Int16Array(map.width * map.height).fill(fill) };
}

/** 每个 4×4 小区独立放置一种邻接组合，中心显示格坐标为 (4i+1, 4j+1)。 */
export function createSampleMap(set: TerrainSetDef, foreground: number, background: number, name: string): Tilemap {
  if (!set.terrains.some(t => t.id === foreground) ||
      (background !== EMPTY_TERRAIN && !set.terrains.some(t => t.id === background)) ||
      foreground === background) {
    throw new Error('请选择两个不同的有效地形');
  }
  const signatures = presetSignatures(set.mode);
  const columns = Math.ceil(Math.sqrt(signatures.length));
  const map = createTilemap({
    name, geometry: set.geometry ?? 'ortho', cellWidth: set.tileWidth, cellHeight: set.tileHeight,
    width: 4 * columns, height: 4 * Math.ceil(signatures.length / columns),
  });
  const auto = createAutoLayer(map, set.id, '拼接检查', background);
  const geo = createGeometry(map.geometry, map.cellWidth, map.cellHeight, map.width, map.height);
  const bits = set.mode === 'dual-corner' ? DUAL_BIT : set.mode === 'blob' ? BLOB_BIT : EDGE_BIT;
  signatures.forEach((signature, index) => {
    const x = 4 * (index % columns) + 1;
    const y = 4 * Math.floor(index / columns) + 1;
    if (set.mode !== 'dual-corner') setTerrain(map, auto, x, y, foreground);
    for (const key of modeKeys(set.mode)) {
      if (!(signature & (bits[key] ?? 0))) continue;
      const { cx, cy } = geo.sampleOffset(key);
      setTerrain(map, auto, x + cx, y + cy, foreground);
    }
  });
  map.layers.push(auto);
  return map;
}

export function createManualLayer(map: Tilemap, tilesetId: Id, name: string): ManualTilemapLayer {
  return { id: newId(), name, visible: true, opacity: 1, tilesetId, mode: 'manual', cells: new Array(map.width * map.height).fill(null) };
}

export function cloneLayerCells<T extends TilemapLayer>(layer: T): T {
  if (layer.mode === 'auto') return { ...layer, cells: new Int16Array(layer.cells) } as T;
  return { ...layer, cells: layer.cells.slice() } as T;
}

export function terrainGrid(map: Tilemap, layer: AutoTilemapLayer): TerrainGrid {
  return { width: map.width, height: map.height, boundary: layer.boundary, cells: layer.cells };
}

export function inMap(map: Tilemap, cx: number, cy: number): boolean {
  return cx >= 0 && cy >= 0 && cx < map.width && cy < map.height;
}

/** 写入一格地形，返回是否变化 */
export function setTerrain(map: Tilemap, layer: AutoTilemapLayer, cx: number, cy: number, terrain: TerrainId): boolean {
  if (!inMap(map, cx, cy)) return false;
  const i = cy * map.width + cx;
  if (layer.cells[i] === terrain) return false;
  layer.cells[i] = terrain;
  return true;
}

export function sameManualCell(a: ManualCell | null, b: ManualCell | null): boolean {
  if (!a || !b) return a === b;
  return a.tileId === b.tileId && a.flipX === b.flipX && a.flipY === b.flipY && a.rot === b.rot;
}

export function setManual(map: Tilemap, layer: ManualTilemapLayer, cx: number, cy: number, cell: ManualCell | null): boolean {
  if (!inMap(map, cx, cy)) return false;
  const i = cy * map.width + cx;
  if (sameManualCell(layer.cells[i], cell)) return false;
  layer.cells[i] = cell ? { ...cell } : null;
  return true;
}

/** 4 邻域洪水填充（地形 / 手动格），返回变化的格 */
export function floodFillLayer(map: Tilemap, layer: TilemapLayer, cx: number, cy: number, value: TerrainId | ManualCell | null): { cx: number; cy: number }[] {
  if (!inMap(map, cx, cy)) return [];
  const w = map.width;
  const start = cy * w + cx;
  const eq = (i: number): boolean => (layer.mode === 'auto'
    ? layer.cells[i] === layer.cells[start]
    : sameManualCell(layer.cells[i], layer.cells[start]));
  const visited = new Uint8Array(map.width * map.height);
  const region: number[] = [];
  const stack = [start];
  visited[start] = 1;
  while (stack.length) {
    const i = stack.pop()!;
    region.push(i);
    const x = i % w;
    const y = (i - x) / w;
    for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
      if (!inMap(map, nx, ny)) continue;
      const n = ny * w + nx;
      if (visited[n] || !eq(n)) continue;
      visited[n] = 1;
      stack.push(n);
    }
  }
  const changed: { cx: number; cy: number }[] = [];
  for (const i of region) {
    const x = i % w;
    const y = (i - x) / w;
    const did = layer.mode === 'auto'
      ? setTerrain(map, layer, x, y, value as TerrainId)
      : setManual(map, layer, x, y, value as ManualCell | null);
    if (did) changed.push({ cx: x, cy: y });
  }
  return changed;
}

export function countPlaced(map: Tilemap): number {
  let n = 0;
  for (const l of map.layers) {
    if (l.mode === 'auto') { for (const v of l.cells) if (v !== EMPTY_TERRAIN) n++; }
    else for (const c of l.cells) if (c) n++;
  }
  return n;
}

/** 调整地图尺寸：保留左上角对齐的已有数据，新增格填 fill（自动图层）/ 空（手动图层） */
export function resizeTilemap(map: Tilemap, width: number, height: number, fill: (layer: AutoTilemapLayer) => TerrainId): Tilemap {
  const layers = map.layers.map((l): TilemapLayer => {
    if (l.mode === 'auto') {
      const cells = new Int16Array(width * height).fill(fill(l));
      for (let y = 0; y < Math.min(height, map.height); y++) for (let x = 0; x < Math.min(width, map.width); x++) cells[y * width + x] = l.cells[y * map.width + x];
      return { ...l, cells };
    }
    const cells: (ManualCell | null)[] = new Array(width * height).fill(null);
    for (let y = 0; y < Math.min(height, map.height); y++) for (let x = 0; x < Math.min(width, map.width); x++) cells[y * width + x] = l.cells[y * map.width + x];
    return { ...l, cells };
  });
  return { ...map, width, height, layers };
}

/** ManualCell 的 2×2 变换矩阵（作用于以 tile 中心为原点、y 向下的坐标）：先翻转再顺时针旋转 */
export function manualMatrix(cell: Pick<ManualCell, 'flipX' | 'flipY' | 'rot'>): [number, number, number, number] {
  let m: [number, number, number, number] = [cell.flipX ? -1 : 1, 0, 0, cell.flipY ? -1 : 1];
  for (let i = 0; i < cell.rot; i++) {
    // 顺时针 90°（y 向下）：(x, y) → (−y, x)
    const [a, b, c, d] = m;
    m = [-c, -d, a, b];
  }
  return m;
}

/** 在当前变换基础上顺时针旋转 90° */
export function rotateCellCW(cell: ManualCell): ManualCell {
  return { ...cell, rot: ((cell.rot + 1) % 4) as ManualCell['rot'] };
}
