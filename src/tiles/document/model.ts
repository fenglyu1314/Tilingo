import { newId } from '../../core/surface';
import type { Id, Surface } from '../../core/types';
import { cloneLayerCells, type Tilemap, type TilemapLayer } from '../tilemap/model';
import { withTileSurface, type Tile, type Tileset } from '../tileset/model';

/** Tile 文档（D-044 / D-051）：一个文件内含若干 Tileset 与若干 Tilemap，独立于绘画文档 */
export interface TileDocument {
  kind: 'tiles';
  id: Id;
  name: string;
  savePath: string;
  tilesets: Tileset[];
  tilemaps: Tilemap[];
}

/** Tile 文档文件后缀（扩展名 [待定]，D-051） */
export const TILE_DOC_FILE_SUFFIX = '.tilingo-tiles.json';

export function createTileDocument(name: string): TileDocument {
  return { kind: 'tiles', id: newId(), name, savePath: `${name}${TILE_DOC_FILE_SUFFIX}`, tilesets: [], tilemaps: [] };
}

export function findTileset(doc: TileDocument, id: Id | null | undefined): Tileset | undefined {
  return id ? doc.tilesets.find((t) => t.id === id) : undefined;
}

export function findTilemap(doc: TileDocument, id: Id | null | undefined): Tilemap | undefined {
  return id ? doc.tilemaps.find((m) => m.id === id) : undefined;
}

export function findTileIn(doc: TileDocument, tilesetId: Id, tileId: Id): Tile | undefined {
  return findTileset(doc, tilesetId)?.tiles.find((t) => t.id === tileId);
}

export function mapTileset(doc: TileDocument, id: Id, fn: (t: Tileset) => Tileset): TileDocument {
  return { ...doc, tilesets: doc.tilesets.map((t) => (t.id === id ? fn(t) : t)) };
}

export function mapTilemap(doc: TileDocument, id: Id, fn: (m: Tilemap) => Tilemap): TileDocument {
  return { ...doc, tilemaps: doc.tilemaps.map((m) => (m.id === id ? fn(m) : m)) };
}

export function mapTilemapLayer(doc: TileDocument, mapId: Id, layerId: Id, fn: (l: TilemapLayer) => TilemapLayer): TileDocument {
  return mapTilemap(doc, mapId, (m) => ({ ...m, layers: m.layers.map((l) => (l.id === layerId ? fn(l) : l)) }));
}

/** 替换某张 tile 的 Surface（编辑会话提交 / 撤销点） */
export function withTileSurfaceIn(doc: TileDocument, tilesetId: Id, tileId: Id, surface: Surface): TileDocument {
  return mapTileset(doc, tilesetId, (ts) => ({ ...ts, tiles: ts.tiles.map((t) => (t.id === tileId ? withTileSurface(t, surface) : t)) }));
}

/** 原位编辑前复制图层格数据：返回的新文档中目标图层不与历史快照共享缓冲 */
export function detachTilemapLayer(doc: TileDocument, mapId: Id, layerId: Id): TileDocument {
  return mapTilemapLayer(doc, mapId, layerId, (l) => cloneLayerCells(l));
}

/** 浅层落定：生成新的文档 / 地图 / 图层引用，使 React 感知原位修改 */
export function touchTilemap(doc: TileDocument, mapId: Id): TileDocument {
  return mapTilemap(doc, mapId, (m) => ({ ...m, layers: m.layers.map((l) => ({ ...l })) }));
}

/** 引用某 Tileset 的 Tilemap 图层数 */
export function tilesetUsage(doc: TileDocument, tilesetId: Id): number {
  return doc.tilemaps.reduce((n, m) => n + m.layers.filter((l) => l.tilesetId === tilesetId).length, 0);
}
