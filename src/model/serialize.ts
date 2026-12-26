import type { CanvasDocument, CanvasLayer, Id, LayerRole, PixelLayer, TileInstance, TileLayer } from '../types';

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

interface SerializedTileLayer {
  id: Id;
  name: string;
  type: 'tile';
  visible: boolean;
  opacity: number;
  tiles: SerializedTile[];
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
}

type SerializedCanvasLayer = SerializedPixelLayer | SerializedTileLayer;

interface SerializedDocument {
  format: 'tilingo-canvas';
  version: 2 | 3;
  id: Id;
  name: string;
  savePath: string;
  width: number;
  height: number;
  gridSize: number;
  showGrid: boolean;
  layers: SerializedCanvasLayer[];
}

function bytesToBase64(bytes: Uint8ClampedArray): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8ClampedArray {
  const binary = atob(base64);
  const bytes = new Uint8ClampedArray(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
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

function encodeTile(tile: TileInstance): SerializedTile {
  return {
    id: tile.id, name: tile.name, x: tile.x, y: tile.y, createdAt: tile.createdAt,
    width: tile.width, height: tile.height, gridSize: tile.gridSize, showGrid: tile.showGrid,
    layers: tile.layers.map(encodePixelLayer),
  };
}

function encodeCanvasLayer(layer: CanvasLayer): SerializedCanvasLayer {
  if (layer.type === 'pixel') return encodePixelLayer(layer);
  return {
    id: layer.id, name: layer.name, type: 'tile', visible: layer.visible,
    opacity: layer.opacity, tiles: layer.tiles.map(encodeTile),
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

function decodeTile(data: SerializedTile): TileInstance {
  return {
    id: data.id, name: data.name, x: data.x, y: data.y, createdAt: data.createdAt,
    width: data.width, height: data.height, gridSize: data.gridSize, showGrid: data.showGrid,
    layers: data.layers.map(decodePixelLayer),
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

export function serializeDocument(doc: CanvasDocument): string {
  const payload: SerializedDocument = {
    format: 'tilingo-canvas',
    version: 3,
    id: doc.id,
    name: doc.name,
    savePath: doc.savePath,
    width: doc.width,
    height: doc.height,
    gridSize: doc.gridSize,
    showGrid: doc.showGrid,
    layers: doc.layers.map(encodeCanvasLayer),
  };
  return JSON.stringify(payload);
}

export function deserializeDocument(json: string): CanvasDocument {
  const data = JSON.parse(json) as SerializedDocument;
  if (data.format !== 'tilingo-canvas' || (data.version !== 2 && data.version !== 3)) {
    throw new Error('不支持的画布格式或版本');
  }
  return {
    id: data.id,
    name: data.name,
    savePath: data.savePath,
    width: data.width,
    height: data.height,
    gridSize: data.gridSize,
    showGrid: data.showGrid,
    layers: data.layers.map(decodeCanvasLayer),
  };
}
