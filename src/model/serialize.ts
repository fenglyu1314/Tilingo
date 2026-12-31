import type { AutotileMode, TerrainId } from '../tiles/autotile/model';
import type { GridKind } from '../tiles/geometry';
import type { ManualCell, Tilemap, TilemapLayer } from '../tiles/tilemap/model';
import { createTerrainSet, migrateTerrainSet } from '../tiles/terrain/model';
import type { CanvasDocument, CanvasLayer, Id, LayerRole, PixelLayer, RGBA, TerrainDef, TileInstance, TileLayer, TileTerrainConfig } from '../types';

interface SerializedPixelLayer {
  id: Id;
  name: string;
  type: 'pixel';
  role?: LayerRole;
  resolutionScale?: number;
  visible: boolean;
  opacity: number;
  width: number;
  height: number;
  rgba: string;
}

interface SerializedTileTerrainConfig {
  terrainSetId: Id;
  terrain: TerrainId;
  peeringBits: Record<string, TerrainId>;
  probability: number;
}

interface SerializedTile {
  id: Id;
  name: string;
  x: number;
  y: number;
  createdAt: number;
  width: number;
  height: number;
  gridSize: number;
  showGrid: boolean;
  layers: SerializedPixelLayer[];
  terrain?: SerializedTileTerrainConfig;
}

interface SerializedTileLayer {
  id: Id;
  name: string;
  type: 'tile';
  visible: boolean;
  opacity: number;
  tiles: SerializedTile[];
}

interface SerializedTerrainSetDef {
  id: Id;
  mode: AutotileMode;
  terrains?: TerrainDef[];
  terrainNames?: string[]; // v4 及以前：下标即地形 id
  baseTerrain?: TerrainId;
  tileWidth: number;
  tileHeight: number;
}

interface SerializedTilemapLayer {
  id: Id;
  name: string;
  visible: boolean;
  opacity: number;
  tilesetId: Id;
  mode: 'auto' | 'manual';
  cells: number[] | (ManualCell | null)[];
}

interface SerializedTilemap {
  id: Id;
  name: string;
  geometry: GridKind;
  cellWidth: number;
  cellHeight: number;
  width: number;
  height: number;
  layers: SerializedTilemapLayer[];
}

type SerializedCanvasLayer = SerializedPixelLayer | SerializedTileLayer;

interface SerializedDocument {
  format: 'tilingo-canvas';
  version: 2 | 3 | 4 | 5 | 6;
  id: Id;
  name: string;
  savePath: string;
  width: number;
  height: number;
  gridSize: number;
  showGrid: boolean;
  layers: SerializedCanvasLayer[];
  terrainSet?: SerializedTerrainSetDef;
  terrainSets?: SerializedTerrainSetDef[]; // v5 及以前：多地形集列表，迁移取首项
  tilemaps?: SerializedTilemap[];
}

function bytesToBase64(bytes: Uint8ClampedArray): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += Reflect.apply(String.fromCharCode, null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8ClampedArray {
  const binary = atob(base64);
  const bytes = new Uint8ClampedArray(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function encodePixelLayer(layer: PixelLayer): SerializedPixelLayer {
  return {
    id: layer.id, name: layer.name, type: 'pixel',
    role: layer.role, resolutionScale: layer.resolutionScale,
    visible: layer.visible, opacity: layer.opacity, width: layer.width, height: layer.height,
    rgba: bytesToBase64(layer.rgba),
  };
}

function encodeTileTerrain(t: TileTerrainConfig | undefined): SerializedTileTerrainConfig | undefined {
  if (!t) return undefined;
  return { terrainSetId: t.terrainSetId, terrain: t.terrain, peeringBits: { ...t.peeringBits }, probability: t.probability };
}

function encodeTile(tile: TileInstance): SerializedTile {
  return {
    id: tile.id, name: tile.name, x: tile.x, y: tile.y, createdAt: tile.createdAt,
    width: tile.width, height: tile.height, gridSize: tile.gridSize, showGrid: tile.showGrid,
    layers: tile.layers.map(encodePixelLayer),
    terrain: encodeTileTerrain(tile.terrain),
  };
}

function encodeCanvasLayer(layer: CanvasLayer): SerializedCanvasLayer {
  if (layer.type === 'pixel') return encodePixelLayer(layer);
  return {
    id: layer.id, name: layer.name, type: 'tile', visible: layer.visible,
    opacity: layer.opacity, tiles: layer.tiles.map(encodeTile),
  };
}

function encodeTilemapLayer(layer: TilemapLayer): SerializedTilemapLayer {
  return {
    id: layer.id, name: layer.name, visible: layer.visible, opacity: layer.opacity,
    tilesetId: layer.tilesetId, mode: layer.mode,
    cells: layer.mode === 'auto' ? Array.from(layer.cells) : layer.cells,
  };
}

function decodePixelLayer(data: SerializedPixelLayer): PixelLayer {
  const rgba = base64ToBytes(data.rgba);
  if (rgba.length !== data.width * data.height * 4) throw new Error(`图层像素长度异常: ${data.name}`);
  const scale = Math.max(1, Math.min(8, Math.round(data.resolutionScale ?? 1)));
  return {
    id: data.id, name: data.name, type: 'pixel',
    role: data.role === 'reference' && scale > 1 ? 'reference' : 'pixel',
    resolutionScale: scale,
    visible: data.visible, opacity: data.opacity, width: data.width, height: data.height, rgba,
  };
}

function decodeTileTerrain(data: SerializedTileTerrainConfig | undefined): TileTerrainConfig | undefined {
  if (!data || typeof data.terrainSetId !== 'string') return undefined;
  return {
    terrainSetId: data.terrainSetId,
    terrain: Number(data.terrain),
    peeringBits: data.peeringBits ? { ...data.peeringBits } : {},
    probability: Math.max(0, Number(data.probability) || 1),
  };
}

function decodeTile(data: SerializedTile): TileInstance {
  return {
    id: data.id, name: data.name, x: data.x, y: data.y, createdAt: data.createdAt,
    width: data.width, height: data.height, gridSize: data.gridSize, showGrid: data.showGrid,
    layers: data.layers.map(decodePixelLayer),
    terrain: decodeTileTerrain(data.terrain),
  };
}

function decodeCanvasLayer(data: SerializedCanvasLayer): CanvasLayer {
  if (data.type === 'pixel') return decodePixelLayer(data);
  const layer: TileLayer = {
    id: data.id, name: data.name, type: 'tile', visible: data.visible,
    opacity: data.opacity, tiles: data.tiles.map(decodeTile),
  };
  return layer;
}

function decodeTilemapLayer(data: SerializedTilemapLayer, width: number, height: number): TilemapLayer {
  const base = { id: data.id, name: data.name, visible: data.visible, opacity: data.opacity, tilesetId: data.tilesetId };
  if (data.mode === 'manual') {
    const cells = new Array<ManualCell | null>(width * height).fill(null);
    const src = Array.isArray(data.cells) ? data.cells as (ManualCell | null)[] : [];
    for (let i = 0; i < Math.min(cells.length, src.length); i++) cells[i] = src[i] ? { ...src[i]! } : null;
    return { ...base, mode: 'manual', cells };
  }
  const cells = new Int16Array(width * height).fill(-1);
  const src = Array.isArray(data.cells) ? data.cells as number[] : [];
  for (let i = 0; i < Math.min(cells.length, src.length); i++) cells[i] = Number(src[i]) || 0;
  return { ...base, mode: 'auto', cells };
}

function decodeTilemap(data: SerializedTilemap): Tilemap {
  return {
    id: data.id, name: data.name, geometry: data.geometry,
    cellWidth: data.cellWidth, cellHeight: data.cellHeight,
    width: data.width, height: data.height,
    layers: (data.layers ?? []).map((l) => decodeTilemapLayer(l, data.width, data.height)),
  };
}

export function serializeDocument(doc: CanvasDocument): string {
  const payload: SerializedDocument = {
    format: 'tilingo-canvas',
    version: 6,
    id: doc.id,
    name: doc.name,
    savePath: doc.savePath,
    width: doc.width,
    height: doc.height,
    gridSize: doc.gridSize,
    showGrid: doc.showGrid,
    layers: doc.layers.map(encodeCanvasLayer),
    terrainSet: { ...doc.terrainSet, terrains: doc.terrainSet.terrains.map((t) => ({ ...t, color: [...t.color] as RGBA })) },
    tilemaps: doc.tilemaps.map((m) => ({
      id: m.id, name: m.name, geometry: m.geometry,
      cellWidth: m.cellWidth, cellHeight: m.cellHeight,
      width: m.width, height: m.height,
      layers: m.layers.map(encodeTilemapLayer),
    })),
  };
  return JSON.stringify(payload);
}

export function deserializeDocument(json: string): CanvasDocument {
  const data = JSON.parse(json) as SerializedDocument;
  if (data.format !== 'tilingo-canvas' || ![2, 3, 4, 5, 6].includes(data.version)) {
    throw new Error('不支持的画布格式或版本');
  }
  const rawSet = data.terrainSet ?? data.terrainSets?.[0];
  const terrainSet = rawSet ? migrateTerrainSet(rawSet) : createTerrainSet('dual-corner', 32, 32);
  const layers = data.layers.map(decodeCanvasLayer);
  // 旧版多地形集文件中残留的其他 terrainSetId 统一归到当前画布唯一地形集
  for (const layer of layers) {
    if (layer.type !== 'tile') continue;
    for (const tile of layer.tiles) {
      if (tile.terrain) tile.terrain = { ...tile.terrain, terrainSetId: terrainSet.id };
    }
  }
  return {
    id: data.id,
    name: data.name,
    savePath: data.savePath,
    width: data.width,
    height: data.height,
    gridSize: data.gridSize,
    showGrid: data.showGrid,
    layers,
    terrainSet,
    tilemaps: (data.tilemaps ?? []).map(decodeTilemap),
  };
}
