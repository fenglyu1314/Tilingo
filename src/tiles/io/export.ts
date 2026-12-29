import { blendLayer } from '../../core/surface';
import type { RGBA } from '../../core/types';
import type { Ruleset, TerrainId } from '../autotile/model';
import { polygonBounds, type Rect } from '../geometry';
import type { TileDocument } from '../document/model';
import { buildLayerScene, mapGeometry, transformTilePixels, TilemapResolveCache, type TileQuad } from '../tilemap/scene';
import { manualMatrix, type Tilemap } from '../tilemap/model';
import { tileImageCache } from '../tileset/cache';
import { createTile, type Tile, type Tileset } from '../tileset/model';

/** 位图：RGBA + 尺寸（PNG 编解码由调用方完成） */
export interface RgbaImage {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
}

/** PNG 大图切片导入（§8）：按 tileWidth × tileHeight 行优先切片，可选外边距与间距；全透明切片可跳过 */
export function sliceImageToTiles(
  image: RgbaImage, tileset: Pick<Tileset, 'tileWidth' | 'tileHeight'>, baseName: string,
  opts: { margin?: number; spacing?: number; skipEmpty?: boolean } = {},
): Tile[] {
  const margin = opts.margin ?? 0;
  const spacing = opts.spacing ?? 0;
  const { tileWidth: tw, tileHeight: th } = tileset;
  const cols = Math.floor((image.width - margin * 2 + spacing) / (tw + spacing));
  const rows = Math.floor((image.height - margin * 2 + spacing) / (th + spacing));
  const tiles: Tile[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x0 = margin + c * (tw + spacing);
      const y0 = margin + r * (th + spacing);
      const rgba = new Uint8ClampedArray(tw * th * 4);
      let any = false;
      for (let y = 0; y < th; y++) {
        const src = ((y0 + y) * image.width + x0) * 4;
        rgba.set(image.rgba.subarray(src, src + tw * 4), y * tw * 4);
      }
      for (let i = 3; i < rgba.length; i += 4) if (rgba[i]) { any = true; break; }
      if (!any && opts.skipEmpty) continue;
      const tile = createTile(tileset, `${baseName} ${tiles.length}`);
      tile.surface.layers[0].rgba = rgba;
      tiles.push(tile);
    }
  }
  return tiles;
}

/** Tileset 图集：tile 按列表顺序行优先排布（列数 = ⌈√n⌉），供 Tiled 导出与 PNG 导出 */
export function buildTilesetSheet(tileset: Tileset): RgbaImage & { columns: number } {
  const n = Math.max(1, tileset.tiles.length);
  const columns = Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / columns);
  const width = columns * tileset.tileWidth;
  const height = rows * tileset.tileHeight;
  const rgba = new Uint8ClampedArray(width * height * 4);
  tileset.tiles.forEach((t, i) => {
    const img = tileImageCache.get(t);
    const x = (i % columns) * tileset.tileWidth;
    const y = Math.floor(i / columns) * tileset.tileHeight;
    for (let row = 0; row < img.height; row++) {
      rgba.set(img.rgba.subarray(row * img.width * 4, (row + 1) * img.width * 4), ((y + row) * width + x) * 4);
    }
  });
  return { rgba, width, height, columns };
}

/** 按地图像素尺寸合成 Tilemap（§9 导出 PNG）：包围全部贴图与地图范围，最近邻、按图层不透明度 source-over */
export function renderTilemapImage(doc: TileDocument, map: Tilemap): RgbaImage & { originX: number; originY: number } {
  const geo = mapGeometry(map);
  const cache = new TilemapResolveCache();
  const scenes = map.layers.filter((l) => l.visible).map((l) => {
    const ts = doc.tilesets.find((t) => t.id === l.tilesetId);
    return ts ? { ts, scene: buildLayerScene(map, geo, l, ts, cache) } : null;
  }).filter((s): s is NonNullable<typeof s> => !!s);
  let bounds: Rect = geo.mapBounds(map.layers.some((l) => {
    const ts = doc.tilesets.find((t) => t.id === l.tilesetId);
    return l.mode === 'auto' && ts?.ruleset.mode === 'dual-corner';
  }));
  for (const { scene } of scenes) {
    for (const q of scene.quads) {
      bounds = polygonBounds([
        { x: bounds.x, y: bounds.y }, { x: bounds.x + bounds.width, y: bounds.y + bounds.height },
        { x: q.x, y: q.y }, { x: q.x + q.w, y: q.y + q.h },
      ]);
    }
  }
  const originX = Math.floor(bounds.x);
  const originY = Math.floor(bounds.y);
  const width = Math.max(1, Math.ceil(bounds.x + bounds.width) - originX);
  const height = Math.max(1, Math.ceil(bounds.y + bounds.height) - originY);
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (const { ts, scene } of scenes) {
    for (const q of scene.quads) blendQuad(rgba, width, height, ts, q, scene.opacity, originX, originY);
  }
  return { rgba, width, height, originX, originY };
}

function blendQuad(dst: Uint8ClampedArray, w: number, h: number, ts: Tileset, q: TileQuad, opacity: number, ox: number, oy: number) {
  const tile = ts.tiles[q.tileIndex];
  if (!tile) return;
  const img = tileImageCache.get(tile);
  const src = q.m ? transformTilePixels(img.rgba, img.width, img.height, q.m) : img.rgba;
  blendLayer(dst, w, h, src, img.width, img.height, opacity, Math.round(q.x) - ox, Math.round(q.y) - oy);
}

// ---------------------------------------------------------------------------
// Tiled 导出（P5，L0-205）：依据 Tiled 1.12 官方文档
//   JSON Map Format  https://doc.mapeditor.org/en/stable/reference/json-map-format/
//   TMX Map Format   https://doc.mapeditor.org/en/stable/reference/tmx-map-format/
//   Global Tile IDs  https://doc.mapeditor.org/en/stable/reference/global-tile-ids/
// - GID 翻转位：水平 0x80000000、垂直 0x40000000、对角 0x20000000；渲染时先对角翻转再水平 / 垂直。
// - wangid 顺序：top, top-right, right, bottom-right, bottom, bottom-left, left, top-left；0 = 未设置，1 起为颜色序号。
// - 外部 tileset：地图中 <tileset firstgid source>，TSX / TSJ 与内嵌 tileset 结构相同但不含 firstgid / source。
// 格式版本字符串取 "1.10" [待验证]：官方文档只说明自 1.6 起以字符串保存，未给出当前取值。
// ---------------------------------------------------------------------------

export const TILED_FORMAT_VERSION = '1.10';

const FLIP_H = 0x80000000;
const FLIP_V = 0x40000000;
const FLIP_D = 0x20000000;

function mul(p: number[], q: number[]): number[] {
  return [p[0] * q[0] + p[1] * q[2], p[0] * q[1] + p[1] * q[3], p[2] * q[0] + p[3] * q[2], p[2] * q[1] + p[3] * q[3]];
}

/** 2×2 变换矩阵 → Tiled 翻转位（对角先行，再水平 / 垂直）；穷举 8 种组合匹配 */
export function tiledFlipFlags(m: [number, number, number, number] | null): number {
  if (!m) return 0;
  for (let mask = 0; mask < 8; mask++) {
    const d = mask & 1; const hh = mask & 2; const v = mask & 4;
    let t = [1, 0, 0, 1];
    if (d) t = mul([0, 1, 1, 0], t);
    if (hh) t = mul([-1, 0, 0, 1], t);
    if (v) t = mul([1, 0, 0, -1], t);
    if (t.every((x, i) => x === m[i])) return ((hh ? FLIP_H : 0) | (v ? FLIP_V : 0) | (d ? FLIP_D : 0)) >>> 0;
  }
  return 0;
}

function hexColor(c: RGBA): string {
  return `#${[c[0], c[1], c[2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

interface WangSetOut {
  name: string;
  type: 'corner' | 'edge' | 'mixed';
  colors: { name: string; color: string; tile: number; probability: number }[];
  wangtiles: { tileid: number; wangid: number[] }[];
}

/** 规则表 → Tiled Wang set：双网格 = corner，边模式 = edge，blob = mixed（any 角写 0 = 未设置） */
function rulesetToWangSet(tileset: Tileset): WangSetOut | null {
  const rs: Ruleset = tileset.ruleset;
  const index = new Map(tileset.tiles.map((t, i) => [t.id, i]));
  const colorOf = (id: TerrainId) => rs.terrains.findIndex((t) => t.id === id) + 1;
  const type = rs.mode === 'dual-corner' ? 'corner' : rs.mode === 'edge' ? 'edge' : 'mixed';
  const slot: Record<string, number> = { N: 0, NE: 1, E: 2, SE: 3, S: 4, SW: 5, W: 6, NW: 7, TR: 1, BR: 3, BL: 5, TL: 7 };
  const wangtiles: WangSetOut['wangtiles'] = [];
  for (const rule of rs.rules) {
    for (const rt of rule.tiles) {
      const tileid = index.get(rt.tileId);
      if (tileid === undefined) continue;
      const wangid = [0, 0, 0, 0, 0, 0, 0, 0];
      for (const [k, p] of Object.entries(rule.match)) {
        if (!p || p === 'any' || slot[k] === undefined) continue;
        if (typeof p === 'object') wangid[slot[k]] = colorOf(p.terrain);
        else if (p === 'same' && rule.terrain !== undefined) wangid[slot[k]] = colorOf(rule.terrain);
      }
      // 自连接模型（edge / blob）：相连侧标本格地形颜色，不相连侧与 any 写 0（未设置）[待验证：与 Tiled blob 模板的对应]
      wangtiles.push({ tileid, wangid });
    }
  }
  if (!wangtiles.length) return null;
  return {
    name: tileset.name,
    type,
    colors: rs.terrains.map((t) => ({ name: t.name, color: hexColor(t.color), tile: t.tileId ? index.get(t.tileId) ?? -1 : -1, probability: 1 })),
    wangtiles,
  };
}

export interface TiledExportFile {
  path: string;
  text?: string;
  image?: RgbaImage;
}

function safeName(s: string): string {
  return s.replace(/[\\/:*?"<>|\s]+/g, '_') || 'untitled';
}

function xmlEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

interface ExportLayer {
  id: number;
  name: string;
  width: number;
  height: number;
  offsetx: number;
  offsety: number;
  opacity: number;
  visible: boolean;
  data: number[];
}

/**
 * 导出 Tilemap 为 Tiled 地图（TMJ 与 TMX）+ 外部 tileset（TSJ / TSX）+ tileset 图集 PNG。
 * 自动图层导出的是解算结果（显示格）；双网格图层的显示格比地图多一行一列，导出时地图按 (W+1)×(H+1) 扩展，
 * 双网格图层按半格像素偏移（正交 (−W/2, −H/2)，菱形等距 (0, −H/2)），其余图层左上对齐。
 */
export function exportTiled(doc: TileDocument, map: Tilemap, basePath: string): TiledExportFile[] {
  const dir = basePath.replace(/[^\\/]*$/, '');
  const mapBase = safeName(map.name);
  const cache = new TilemapResolveCache();
  const used = doc.tilesets.filter((ts) => map.layers.some((l) => l.tilesetId === ts.id));
  const firstgid = new Map<string, number>();
  let gid = 1;
  for (const ts of used) { firstgid.set(ts.id, gid); gid += Math.max(1, ts.tiles.length); }
  const anyDual = map.layers.some((l) => l.mode === 'auto' && used.find((t) => t.id === l.tilesetId)?.ruleset.mode === 'dual-corner');
  const outW = map.width + (anyDual ? 1 : 0);
  const outH = map.height + (anyDual ? 1 : 0);

  const layers: ExportLayer[] = map.layers.map((l, li) => {
    const ts = used.find((t) => t.id === l.tilesetId);
    const data = new Array<number>(outW * outH).fill(0);
    let offsetx = 0;
    let offsety = 0;
    if (ts) {
      const fg = firstgid.get(ts.id)!;
      if (l.mode === 'auto') {
        const r = cache.get(map, l, ts);
        for (let y = 0; y < r.height; y++) for (let x = 0; x < r.width; x++) {
          const idx = r.tiles[y * r.width + x];
          if (idx >= 0) data[y * outW + x] = fg + idx;
        }
        if (r.dual) {
          offsetx = map.geometry === 'iso' ? 0 : -map.cellWidth / 2;
          offsety = -map.cellHeight / 2;
        }
      } else {
        const index = new Map(ts.tiles.map((t, i) => [t.id, i]));
        for (let y = 0; y < map.height; y++) for (let x = 0; x < map.width; x++) {
          const c = l.cells[y * map.width + x];
          const idx = c ? index.get(c.tileId) : undefined;
          if (c && idx !== undefined) {
            const m = c.flipX || c.flipY || c.rot ? manualMatrix(c) : null;
            data[y * outW + x] = (fg + idx + tiledFlipFlags(m)) >>> 0;
          }
        }
      }
    }
    return { id: li + 1, name: l.name, width: outW, height: outH, offsetx, offsety, opacity: l.opacity, visible: l.visible, data };
  });

  const files: TiledExportFile[] = [];
  const tsRefs: { firstgid: number; tsj: string; tsx: string }[] = [];
  for (const ts of used) {
    const base = `${mapBase}_${safeName(ts.name)}`;
    const sheet = buildTilesetSheet(ts);
    const png = `${base}.png`;
    files.push({ path: `${dir}${png}`, image: sheet });
    // 本工具锚点为底边中点对齐；Tiled 正交地图较大 tile 以左下角对齐，故水平补偿 (格宽 − tile 宽) / 2；
    // 等距地图按 tile 底边中点对齐格底角处理 [待验证]。
    const tileoffset = {
      x: Math.round((map.geometry === 'iso' ? 0 : (map.cellWidth - ts.tileWidth) / 2) + ts.anchor.x),
      y: Math.round(ts.anchor.y),
    };
    const wang = rulesetToWangSet(ts);
    const tsj = {
      type: 'tileset', version: TILED_FORMAT_VERSION, name: ts.name,
      tilewidth: ts.tileWidth, tileheight: ts.tileHeight, tilecount: ts.tiles.length, columns: sheet.columns,
      margin: 0, spacing: 0, image: png, imagewidth: sheet.width, imageheight: sheet.height,
      ...(tileoffset.x || tileoffset.y ? { tileoffset } : {}),
      ...(ts.geometry === 'iso' ? { grid: { orientation: 'isometric', width: map.cellWidth, height: map.cellHeight } } : {}),
      ...(wang ? { wangsets: [wang] } : {}),
    };
    files.push({ path: `${dir}${base}.tsj`, text: JSON.stringify(tsj, null, 2) });
    const tsxLines = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      `<tileset version="${TILED_FORMAT_VERSION}" name="${xmlEscape(ts.name)}" tilewidth="${ts.tileWidth}" tileheight="${ts.tileHeight}" tilecount="${ts.tiles.length}" columns="${sheet.columns}">`,
      ...(tileoffset.x || tileoffset.y ? [` <tileoffset x="${tileoffset.x}" y="${tileoffset.y}"/>`] : []),
      ...(ts.geometry === 'iso' ? [` <grid orientation="isometric" width="${map.cellWidth}" height="${map.cellHeight}"/>`] : []),
      ` <image source="${xmlEscape(png)}" width="${sheet.width}" height="${sheet.height}"/>`,
      ...(wang ? [
        ' <wangsets>',
        `  <wangset name="${xmlEscape(wang.name)}" type="${wang.type}" tile="-1">`,
        ...wang.colors.map((c) => `   <wangcolor name="${xmlEscape(c.name)}" color="${c.color}" tile="${c.tile}" probability="${c.probability}"/>`),
        ...wang.wangtiles.map((w) => `   <wangtile tileid="${w.tileid}" wangid="${w.wangid.join(',')}"/>`),
        '  </wangset>',
        ' </wangsets>',
      ] : []),
      '</tileset>',
    ];
    files.push({ path: `${dir}${base}.tsx`, text: tsxLines.join('\n') });
    tsRefs.push({ firstgid: firstgid.get(ts.id)!, tsj: `${base}.tsj`, tsx: `${base}.tsx` });
  }

  const orientation = map.geometry === 'iso' ? 'isometric' : 'orthogonal';
  const tmj = {
    type: 'map', version: TILED_FORMAT_VERSION, orientation, renderorder: 'right-down',
    width: outW, height: outH, tilewidth: map.cellWidth, tileheight: map.cellHeight,
    infinite: false, nextlayerid: layers.length + 1, nextobjectid: 1,
    tilesets: tsRefs.map((r) => ({ firstgid: r.firstgid, source: r.tsj })),
    layers: layers.map((l) => ({
      type: 'tilelayer', id: l.id, name: l.name, width: l.width, height: l.height, x: 0, y: 0,
      ...(l.offsetx || l.offsety ? { offsetx: l.offsetx, offsety: l.offsety } : {}),
      opacity: l.opacity, visible: l.visible, data: l.data,
    })),
  };
  files.push({ path: `${dir}${mapBase}.tmj`, text: JSON.stringify(tmj, null, 2) });

  const tmx = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<map version="${TILED_FORMAT_VERSION}" orientation="${orientation}" renderorder="right-down" width="${outW}" height="${outH}" tilewidth="${map.cellWidth}" tileheight="${map.cellHeight}" infinite="0" nextlayerid="${layers.length + 1}" nextobjectid="1">`,
    ...tsRefs.map((r) => ` <tileset firstgid="${r.firstgid}" source="${xmlEscape(r.tsx)}"/>`),
    ...layers.flatMap((l) => [
      ` <layer id="${l.id}" name="${xmlEscape(l.name)}" width="${l.width}" height="${l.height}"${l.offsetx ? ` offsetx="${l.offsetx}"` : ''}${l.offsety ? ` offsety="${l.offsety}"` : ''}${l.opacity !== 1 ? ` opacity="${l.opacity}"` : ''}${l.visible ? '' : ' visible="0"'}>`,
      '  <data encoding="csv">',
      Array.from({ length: l.height }, (_, y) => l.data.slice(y * l.width, (y + 1) * l.width).join(',')).join(',\n'),
      '  </data>',
      ' </layer>',
    ]),
    '</map>',
  ];
  files.push({ path: `${dir}${mapBase}.tmx`, text: tmx.join('\n') });
  return files;
}
