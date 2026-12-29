import { createSurface, duplicateSurface, newId, pickSurface } from '../../core/surface';
import type { EditSurface, Id, RGBA, Surface } from '../../core/types';
import { assignInPresetOrder, createRuleset, ensurePresetRules, presetSignatures } from '../autotile/presets';
import type { AutotileMode, Ruleset } from '../autotile/model';
import type { GridKind, Point } from '../geometry';
import { placeholderPixels } from './placeholder';

/** tile 源：尺寸锁定为所属 Tileset 的 tileSize 的 Surface（D-049） */
export interface Tile {
  id: Id;
  name: string;
  surface: Surface;
}

/**
 * Tileset：Tile 文档内的具名资产（§8）。
 * anchor 为贴图锚点偏移（像素）：默认 tile 图底边中点对齐格多边形包围盒底边中点，再加此偏移。
 */
export interface Tileset {
  id: Id;
  name: string;
  geometry: GridKind;
  tileWidth: number;
  tileHeight: number;
  anchor: Point;
  tiles: Tile[];
  ruleset: Ruleset;
}

export const DEFAULT_TILE_BG: RGBA = [0, 0, 0, 0];

export function createTile(tileset: Pick<Tileset, 'tileWidth' | 'tileHeight'>, name: string, background: RGBA = DEFAULT_TILE_BG): Tile {
  return { id: newId(), name, surface: createSurface(tileset.tileWidth, tileset.tileHeight, background, Math.min(tileset.tileWidth, tileset.tileHeight)) };
}

export interface NewTilesetOptions {
  name: string;
  geometry: GridKind;
  tileWidth: number;
  tileHeight: number;
  mode: AutotileMode;
  terrainNames: string[];
  /** 是否按模式规范数量生成占位 tile 并自动指派（双网格 16 / blob 47 / 边模式每地形 16） */
  generateTiles: boolean;
}

export function createTileset(opts: NewTilesetOptions): Tileset {
  let ruleset = createRuleset(opts.mode, opts.terrainNames);
  const tiles: Tile[] = [];
  if (opts.generateTiles) {
    const sigs = presetSignatures(opts.mode);
    const groups = opts.mode === 'dual-corner' ? [undefined] : ruleset.terrains.map((t) => t.id);
    const colorOf = (i: number) => ruleset.terrains[i]?.color ?? ruleset.terrains[0].color;
    for (const terrain of groups) {
      const tIndex = terrain === undefined ? 0 : ruleset.terrains.findIndex((t) => t.id === terrain);
      const label = terrain === undefined ? '' : `${ruleset.terrains[tIndex]?.name ?? ''} `;
      const created = sigs.map((sig, i) => {
        const tile = createTile(opts, `${label}${i}`);
        tile.surface.layers[0].rgba = placeholderPixels(opts.geometry, opts.mode, sig, colorOf(tIndex), colorOf(1), opts.tileWidth, opts.tileHeight);
        return tile;
      });
      tiles.push(...created);
      ruleset = assignInPresetOrder(ruleset, created.map((t) => t.id), terrain);
    }
  }
  ruleset = ensurePresetRules(ruleset);
  return {
    id: newId(),
    name: opts.name,
    geometry: opts.geometry,
    tileWidth: opts.tileWidth,
    tileHeight: opts.tileHeight,
    anchor: { x: 0, y: 0 },
    tiles,
    ruleset,
  };
}

export function tileIndexMap(tileset: Tileset): Map<Id, number> {
  return new Map(tileset.tiles.map((t, i) => [t.id, i]));
}

export function findTile(tileset: Tileset, tileId: Id | null | undefined): Tile | undefined {
  return tileId ? tileset.tiles.find((t) => t.id === tileId) : undefined;
}

/** 编辑会话用的具名 Surface 视图：与 tile.surface 共享图层数组 */
export function tileEditSurface(tile: Tile): EditSurface {
  return { id: tile.id, name: tile.name, ...tile.surface };
}

export function withTileSurface(tile: Tile, surface: Surface): Tile {
  return { ...tile, surface: pickSurface(surface) };
}

export function duplicateTile(tile: Tile, name = `${tile.name} 副本`): Tile {
  return { id: newId(), name, surface: duplicateSurface(tile.surface) };
}

export function mapTile(tileset: Tileset, tileId: Id, fn: (t: Tile) => Tile): Tileset {
  return { ...tileset, tiles: tileset.tiles.map((t) => (t.id === tileId ? fn(t) : t)) };
}
