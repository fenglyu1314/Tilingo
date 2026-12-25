import { TILE_SIZE, type Document, type PixelLayer, type Tile } from '../types';

interface SerializedLayer {
  id: string;
  name: string;
  visible: boolean;
  opacity: number;
  rgba: string; // base64
}

interface SerializedTile {
  id: string;
  name: string;
  x: number;
  y: number;
  layers: SerializedLayer[];
}

interface SerializedDocument {
  format: 'tilingo-prototype';
  version: 1;
  gridWidth: number;
  gridHeight: number;
  grid: (string | null)[];
  tiles: SerializedTile[];
}

function bytesToBase64(bytes: Uint8ClampedArray): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8ClampedArray {
  const binary = atob(base64);
  const bytes = new Uint8ClampedArray(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function serializeDocument(doc: Document): string {
  const payload: SerializedDocument = {
    format: 'tilingo-prototype',
    version: 1,
    gridWidth: doc.gridWidth,
    gridHeight: doc.gridHeight,
    grid: doc.grid.map((cell) => cell.tileId),
    tiles: doc.tileLayer.tiles.map((tile) => ({
      id: tile.id,
      name: tile.name,
      x: tile.x,
      y: tile.y,
      layers: tile.layers.map((layer) => ({
        id: layer.id,
        name: layer.name,
        visible: layer.visible,
        opacity: layer.opacity,
        rgba: bytesToBase64(layer.rgba),
      })),
    })),
  };
  return JSON.stringify(payload);
}

export function deserializeDocument(json: string): Document {
  const data = JSON.parse(json) as SerializedDocument;
  if (data.format !== 'tilingo-prototype' || data.version !== 1) {
    throw new Error('不支持的文档格式或版本');
  }
  const tiles: Tile[] = data.tiles.map((tile) => ({
    id: tile.id,
    name: tile.name,
    x: tile.x,
    y: tile.y,
    layers: tile.layers.map((layer): PixelLayer => {
      const rgba = base64ToBytes(layer.rgba);
      if (rgba.length !== TILE_SIZE * TILE_SIZE * 4) {
        throw new Error(`图层像素长度异常: ${layer.name}`);
      }
      return {
        id: layer.id,
        name: layer.name,
        visible: layer.visible,
        opacity: layer.opacity,
        width: TILE_SIZE,
        height: TILE_SIZE,
        rgba,
      };
    }),
  }));
  return {
    tileLayer: { tiles },
    gridWidth: data.gridWidth,
    gridHeight: data.gridHeight,
    grid: data.grid.map((tileId) => ({ tileId })),
  };
}
