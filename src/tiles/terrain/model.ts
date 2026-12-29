import { newId } from '../../core/surface';
import type { CanvasDocument, Id, RGBA, TerrainDef, TerrainSetDef } from '../../types';
import { DEFAULT_TERRAIN_COLORS, type AutotileMode, type Terrain, type TerrainId } from '../autotile/model';

/**
 * 地形集模型与纯操作（稳定 id + 引用提示）：
 * 画布级权威数据为 CanvasDocument.terrainSets，主窗口写入，tilemap 窗口只读消费。
 */

/** 与用户草+泥 tile16 图一致的默认地形配色 */
export const GRASS_COLOR: RGBA = [127, 142, 68, 255];
export const DIRT_COLOR: RGBA = [198, 133, 86, 255];

export function defaultTerrainColor(index: number): RGBA {
  if (index === 0) return GRASS_COLOR;
  if (index === 1) return DIRT_COLOR;
  return DEFAULT_TERRAIN_COLORS[index % DEFAULT_TERRAIN_COLORS.length];
}

export function nextTerrainId(set: TerrainSetDef): TerrainId {
  return set.terrains.reduce((m, t) => Math.max(m, t.id), -1) + 1;
}

export function createTerrainSet(
  name: string,
  mode: AutotileMode,
  tileWidth: number,
  tileHeight: number,
  terrainNames?: string[],
): TerrainSetDef {
  const finalNames = terrainNames && terrainNames.length
    ? terrainNames.slice()
    : mode === 'dual-corner' ? ['草', '泥'] : ['地形 0'];
  const terrains: TerrainDef[] = finalNames.map((n, i) => ({
    id: i,
    name: n.trim() || `地形 ${i}`,
    color: defaultTerrainColor(i),
  }));
  return {
    id: newId(),
    name: name.trim() || '地形集',
    mode,
    terrains,
    baseTerrain: terrains[0].id,
    tileWidth,
    tileHeight,
  };
}

/** 所有模式均可自由增删地形（至少保留 1 种，避免空地形集） */
export function canAddTerrain(_set: TerrainSetDef): boolean {
  return true;
}

export function canRemoveTerrain(set: TerrainSetDef): boolean {
  return set.terrains.length > 1;
}

export function addTerrain(set: TerrainSetDef, name?: string, color?: RGBA): TerrainSetDef {
  if (!canAddTerrain(set)) return set;
  const id = nextTerrainId(set);
  const terrain: TerrainDef = {
    id,
    name: name?.trim() || `地形 ${id + 1}`,
    color: color ?? defaultTerrainColor(set.terrains.length),
  };
  return { ...set, terrains: [...set.terrains, terrain] };
}

export function renameTerrain(set: TerrainSetDef, id: TerrainId, name: string): TerrainSetDef {
  const trimmed = name.trim();
  if (!trimmed) return set;
  return { ...set, terrains: set.terrains.map((t) => (t.id === id ? { ...t, name: trimmed } : t)) };
}

export function setTerrainColor(set: TerrainSetDef, id: TerrainId, color: RGBA): TerrainSetDef {
  return { ...set, terrains: set.terrains.map((t) => (t.id === id ? { ...t, color } : t)) };
}

export function setBaseTerrain(set: TerrainSetDef, id: TerrainId): TerrainSetDef {
  return set.terrains.some((t) => t.id === id) ? { ...set, baseTerrain: id } : set;
}

/** 删除地形只从定义表移除，id 不复用；已有 tile 邻接位与地图格中的悬空引用按缺失兜底 */
export function removeTerrain(set: TerrainSetDef, id: TerrainId): TerrainSetDef {
  if (!canRemoveTerrain(set) || !set.terrains.some((t) => t.id === id)) return set;
  const terrains = set.terrains.filter((t) => t.id !== id);
  return { ...set, terrains, baseTerrain: set.baseTerrain === id ? terrains[0].id : set.baseTerrain };
}

export interface TerrainRefCounts {
  tiles: number;
  peeringBits: number;
  cells: number;
  total: number;
}

/** 统计地形在 tile 主值 / 邻接位 / Tilemap 自动层中的引用数 */
export function countTerrainRefs(doc: CanvasDocument, set: TerrainSetDef, terrainId: TerrainId): TerrainRefCounts {
  let tiles = 0;
  let peeringBits = 0;
  for (const layer of doc.layers) {
    if (layer.type !== 'tile') continue;
    for (const tile of layer.tiles) {
      const cfg = tile.terrain;
      if (!cfg || cfg.terrainSetId !== set.id) continue;
      if (cfg.terrain === terrainId) tiles++;
      for (const v of Object.values(cfg.peeringBits)) if (v === terrainId) peeringBits++;
    }
  }
  let cells = 0;
  for (const map of doc.tilemaps) {
    for (const l of map.layers) {
      if (l.mode !== 'auto' || l.tilesetId !== set.id) continue;
      for (let i = 0; i < l.cells.length; i++) if (l.cells[i] === terrainId) cells++;
    }
  }
  return { tiles, peeringBits, cells, total: tiles + peeringBits + cells };
}

/** 统计地形集在 Tile 与 Tilemap 自动层中的引用数（删除地形集前校验） */
export function countTerrainSetRefs(doc: CanvasDocument, setId: Id): number {
  let count = 0;
  for (const layer of doc.layers) {
    if (layer.type !== 'tile') continue;
    for (const t of layer.tiles) if (t.terrain?.terrainSetId === setId) count++;
  }
  for (const map of doc.tilemaps) {
    for (const l of map.layers) if (l.mode === 'auto' && l.tilesetId === setId) count += l.cells.length;
  }
  return count;
}

/** 供规则解算器消费的 Terrain[]（颜色直接来自地形定义） */
export function compileTerrains(set: Pick<TerrainSetDef, 'terrains'>): Terrain[] {
  return set.terrains.map((t) => ({ id: t.id, name: t.name, color: t.color }));
}

/** 兼容旧版 terrainNames 数组的反序列化迁移 */
export function migrateTerrainSet(raw: Partial<TerrainSetDef> & { id: Id; name: string; mode: AutotileMode; tileWidth: number; tileHeight: number; terrainNames?: string[] }): TerrainSetDef {
  if (Array.isArray(raw.terrains) && raw.terrains.length) {
    return {
      id: raw.id,
      name: raw.name,
      mode: raw.mode,
      terrains: raw.terrains.map((t) => ({ id: t.id, name: t.name, color: t.color })),
      baseTerrain: raw.baseTerrain ?? raw.terrains[0].id,
      tileWidth: raw.tileWidth,
      tileHeight: raw.tileHeight,
    };
  }
  const names = raw.terrainNames && raw.terrainNames.length ? raw.terrainNames : ['草', '泥'];
  return createTerrainSet(raw.name, raw.mode, raw.tileWidth, raw.tileHeight, names);
}
