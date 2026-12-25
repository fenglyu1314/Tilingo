import {
  GRID_HEIGHT,
  GRID_WIDTH,
  TILE_SIZE,
  type Document,
  type LayerId,
  type PixelLayer,
  type RGBA,
  type Tile,
  type TileId,
} from '../types';

export function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function createEmptyLayer(name = '图层 1'): PixelLayer {
  return {
    id: newId(),
    name,
    visible: true,
    opacity: 1,
    width: TILE_SIZE,
    height: TILE_SIZE,
    rgba: new Uint8ClampedArray(TILE_SIZE * TILE_SIZE * 4),
  };
}

export function createTile(name = '新瓦片', x = 40, y = 40): Tile {
  return {
    id: newId(),
    name,
    x,
    y,
    layers: [createEmptyLayer()],
  };
}

/** 深拷贝 Tile 实例：复制全部图层与像素，并生成新的 Tile ID 与图层 ID */
export function cloneTile(tile: Tile, offsetX = 24, offsetY = 24): Tile {
  return {
    id: newId(),
    name: `${tile.name} 副本`,
    x: tile.x + offsetX,
    y: tile.y + offsetY,
    layers: tile.layers.map((layer, index) => ({
      ...layer,
      id: newId(),
      name: index === 0 ? layer.name : `${layer.name} 副本`,
      rgba: new Uint8ClampedArray(layer.rgba),
    })),
  };
}

export function cloneDocument(doc: Document): Document {
  return {
    tileLayer: {
      tiles: doc.tileLayer.tiles.map((tile) => ({
        ...tile,
        layers: tile.layers.map((layer) => ({
          ...layer,
          rgba: new Uint8ClampedArray(layer.rgba),
        })),
      })),
    },
    gridWidth: doc.gridWidth,
    gridHeight: doc.gridHeight,
    grid: doc.grid.map((cell) => ({ ...cell })),
  };
}

export function getTile(doc: Document, id: TileId | null): Tile | undefined {
  if (!id) return undefined;
  return doc.tileLayer.tiles.find((tile) => tile.id === id);
}

export function isTileReferenced(doc: Document, id: TileId): boolean {
  return doc.grid.some((cell) => cell.tileId === id);
}

/** 按栈序（底 → 顶）以 standard source-over 合成 Tile 内部图层 */
export function compositeTile(tile: Tile): Uint8ClampedArray {
  const out = new Uint8ClampedArray(TILE_SIZE * TILE_SIZE * 4);
  for (const layer of tile.layers) {
    if (!layer.visible || layer.opacity <= 0) continue;
    const src = layer.rgba;
    for (let i = 0; i < out.length; i += 4) {
      const sa = (src[i + 3] / 255) * layer.opacity;
      if (sa <= 0) continue;
      const da = out[i + 3] / 255;
      const outA = sa + da * (1 - sa);
      if (outA <= 0) continue;
      for (let c = 0; c < 3; c++) {
        out[i + c] = Math.round((src[i + c] * sa + out[i + c] * da * (1 - sa)) / outA);
      }
      out[i + 3] = Math.round(outA * 255);
    }
  }
  return out;
}

export function writePixel(
  layer: PixelLayer,
  x: number,
  y: number,
  color: RGBA,
  erase: boolean,
): void {
  if (x < 0 || y < 0 || x >= layer.width || y >= layer.height) return;
  const i = (y * layer.width + x) * 4;
  if (erase) {
    layer.rgba[i] = 0;
    layer.rgba[i + 1] = 0;
    layer.rgba[i + 2] = 0;
    layer.rgba[i + 3] = 0;
  } else {
    layer.rgba[i] = color[0];
    layer.rgba[i + 1] = color[1];
    layer.rgba[i + 2] = color[2];
    layer.rgba[i + 3] = color[3];
  }
}

export function drawLine(
  layer: PixelLayer,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: RGBA,
  erase: boolean,
): void {
  let dx = Math.abs(x1 - x0);
  let dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx - dy;
  let x = x0;
  let y = y0;
  for (;;) {
    writePixel(layer, x, y, color, erase);
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 > -dy) {
      err -= dy;
      x += sx;
    }
    if (e2 < dx) {
      err += dx;
      y += sy;
    }
  }
}

export function readPixel(layer: PixelLayer, x: number, y: number): RGBA | null {
  if (x < 0 || y < 0 || x >= layer.width || y >= layer.height) return null;
  const i = (y * layer.width + x) * 4;
  return [layer.rgba[i], layer.rgba[i + 1], layer.rgba[i + 2], layer.rgba[i + 3]];
}

function fillPattern(layer: PixelLayer, base: RGBA, accent: RGBA): void {
  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const useAccent = ((x >> 2) + (y >> 2)) % 2 === 0;
      const color = useAccent ? accent : base;
      writePixel(layer, x, y, color, false);
    }
  }
}

/** 初始示例文档：3 个可辨识的 Tile，方便直接验证绘画与引用同步 */
export function createInitialDocument(): Document {
  const grass = createTile('草地', 30, 30);
  fillPattern(grass.layers[0], [78, 156, 68, 255], [96, 180, 82, 255]);

  const dirt = createTile('泥土', 82, 30);
  fillPattern(dirt.layers[0], [138, 98, 62, 255], [154, 112, 74, 255]);

  const water = createTile('水面', 134, 30);
  fillPattern(water.layers[0], [52, 116, 190, 255], [66, 134, 210, 255]);

  const grid = Array.from({ length: GRID_WIDTH * GRID_HEIGHT }, () => ({ tileId: null as TileId | null }));
  const setCell = (x: number, y: number, tileId: TileId) => {
    grid[y * GRID_WIDTH + x] = { tileId };
  };
  for (let y = 6; y < 10; y++) {
    for (let x = 6; x < 10; x++) {
      setCell(x, y, grass.id);
    }
  }
  setCell(10, 6, dirt.id);
  setCell(10, 7, water.id);
  setCell(5, 8, water.id);

  return {
    tileLayer: { tiles: [grass, dirt, water] },
    gridWidth: GRID_WIDTH,
    gridHeight: GRID_HEIGHT,
    grid,
  };
}

export function findLayer(tile: Tile, layerId: LayerId): PixelLayer | undefined {
  return tile.layers.find((l) => l.id === layerId);
}
