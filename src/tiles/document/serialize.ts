import { base64ToBytes, bytesToBase64, decodeSurface, encodeSurface, type SerializedSurface } from '../../core/serialize';
import { newId } from '../../core/surface';
import type { Id } from '../../core/types';
import { ensurePresetRules } from '../autotile/presets';
import type { Ruleset } from '../autotile/model';
import type { GridKind, Point } from '../geometry';
import type { ManualCell, Tilemap, TilemapLayer } from '../tilemap/model';
import type { Tileset } from '../tileset/model';
import { TILE_DOC_FILE_SUFFIX, type TileDocument } from './model';

/**
 * Tile 文档单文件格式（D-051）：内嵌全部 Tileset（含每张 tile 的分层 Surface、地形与规则表）与 Tilemap（逻辑格数据）；
 * 解算缓存与合成缓存不保存。版本字段 [待定] 暂定 1。
 */
export const TILE_DOC_FORMAT = 'tilingo-tiles';
export const TILE_DOC_VERSION = 1;

interface SerializedTile { id: Id; name: string; surface: SerializedSurface }
interface SerializedTileset {
  id: Id; name: string; geometry: GridKind; tileWidth: number; tileHeight: number; anchor: Point;
  tiles: SerializedTile[]; ruleset: Ruleset;
}
type SerializedManualCell = [tileId: Id, flipX: 0 | 1, flipY: 0 | 1, rot: 0 | 1 | 2 | 3] | null;
interface SerializedLayer {
  id: Id; name: string; visible: boolean; opacity: number; tilesetId: Id;
  mode: 'auto' | 'manual';
  /** auto：Int16 小端字节的 base64；manual：逐格数组 */
  cells: string | SerializedManualCell[];
}
interface SerializedTilemap {
  id: Id; name: string; geometry: GridKind; cellWidth: number; cellHeight: number; width: number; height: number;
  layers: SerializedLayer[];
}
interface SerializedTileDocument {
  format: typeof TILE_DOC_FORMAT;
  version: number;
  id: Id;
  name: string;
  savePath: string;
  tilesets: SerializedTileset[];
  tilemaps: SerializedTilemap[];
}

function encodeCells16(cells: Int16Array): string {
  const bytes = new Uint8Array(cells.length * 2);
  const view = new DataView(bytes.buffer);
  cells.forEach((v, i) => view.setInt16(i * 2, v, true));
  return bytesToBase64(bytes);
}

function decodeCells16(text: string, count: number): Int16Array {
  const bytes = base64ToBytes(text);
  if (bytes.length !== count * 2) throw new Error('地图格数据长度异常');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Int16Array(count);
  for (let i = 0; i < count; i++) out[i] = view.getInt16(i * 2, true);
  return out;
}

function encodeLayer(l: TilemapLayer): SerializedLayer {
  const base = { id: l.id, name: l.name, visible: l.visible, opacity: l.opacity, tilesetId: l.tilesetId };
  if (l.mode === 'auto') return { ...base, mode: 'auto', cells: encodeCells16(l.cells) };
  return {
    ...base, mode: 'manual',
    cells: l.cells.map((c): SerializedManualCell => (c ? [c.tileId, c.flipX ? 1 : 0, c.flipY ? 1 : 0, c.rot] : null)),
  };
}

function decodeLayer(l: SerializedLayer, count: number): TilemapLayer {
  const base = { id: l.id || newId(), name: l.name, visible: l.visible !== false, opacity: l.opacity ?? 1, tilesetId: l.tilesetId };
  if (l.mode === 'auto') return { ...base, mode: 'auto', cells: decodeCells16(l.cells as string, count) };
  const raw = Array.isArray(l.cells) ? l.cells : [];
  const cells: (ManualCell | null)[] = Array.from({ length: count }, (_, i) => {
    const c = raw[i];
    return c ? { tileId: c[0], flipX: c[1] === 1, flipY: c[2] === 1, rot: (c[3] ?? 0) as ManualCell['rot'] } : null;
  });
  return { ...base, mode: 'manual', cells };
}

export function serializeTileDocument(doc: TileDocument): string {
  const payload: SerializedTileDocument = {
    format: TILE_DOC_FORMAT,
    version: TILE_DOC_VERSION,
    id: doc.id,
    name: doc.name,
    savePath: doc.savePath,
    tilesets: doc.tilesets.map((ts) => ({
      id: ts.id, name: ts.name, geometry: ts.geometry, tileWidth: ts.tileWidth, tileHeight: ts.tileHeight, anchor: ts.anchor,
      tiles: ts.tiles.map((t) => ({ id: t.id, name: t.name, surface: encodeSurface(t.surface) })),
      ruleset: ts.ruleset,
    })),
    tilemaps: doc.tilemaps.map((m) => ({
      id: m.id, name: m.name, geometry: m.geometry, cellWidth: m.cellWidth, cellHeight: m.cellHeight, width: m.width, height: m.height,
      layers: m.layers.map(encodeLayer),
    })),
  };
  return JSON.stringify(payload);
}

export function isTileDocumentJson(data: unknown): boolean {
  return !!data && typeof data === 'object' && (data as { format?: string }).format === TILE_DOC_FORMAT;
}

export function deserializeTileDocument(json: string | unknown): TileDocument {
  const data = (typeof json === 'string' ? JSON.parse(json) : json) as SerializedTileDocument;
  if (!isTileDocumentJson(data) || data.version !== TILE_DOC_VERSION) throw new Error('不支持的 Tile 文档格式或版本');
  const tilesets: Tileset[] = data.tilesets.map((ts) => ({
    id: ts.id, name: ts.name, geometry: ts.geometry, tileWidth: ts.tileWidth, tileHeight: ts.tileHeight,
    anchor: ts.anchor ?? { x: 0, y: 0 },
    tiles: ts.tiles.map((t) => ({ id: t.id, name: t.name, surface: decodeSurface(t.surface) })),
    ruleset: ensurePresetRules(ts.ruleset),
  }));
  const tilemaps: Tilemap[] = data.tilemaps.map((m) => ({
    id: m.id, name: m.name, geometry: m.geometry, cellWidth: m.cellWidth, cellHeight: m.cellHeight, width: m.width, height: m.height,
    layers: m.layers.map((l) => decodeLayer(l, m.width * m.height)),
  }));
  return {
    kind: 'tiles', id: data.id || newId(), name: data.name,
    savePath: data.savePath || `${data.name}${TILE_DOC_FILE_SUFFIX}`, tilesets, tilemaps,
  };
}
