import { useEffect, useMemo, useRef, useState } from 'react';
import type { Id, ViewTransform } from '../../core/types';
import { Atlas } from '../../renderer/atlas';
import { createTileRenderer, type QuadBatch, type TileRenderer } from '../../renderer/renderer';
import { useTheme } from '../../theme/store';
import { EMPTY_TERRAIN, type TerrainId } from '../../tiles/autotile/model';
import { detachTilemapLayer, findTileset, mapTilemap, mapTilemapLayer, type TileDocument } from '../../tiles/document/model';
import { GRID_KIND_LABELS, type Cell, type GridGeometry, type Point } from '../../tiles/geometry';
import {
  cloneLayerCells, countPlaced, createAutoLayer, createManualLayer, floodFillLayer, resizeTilemap, rotateCellCW, setManual, setTerrain,
  type ManualCell, type Tilemap, type TilemapLayer,
} from '../../tiles/tilemap/model';
import { missingSummary, neighborhood, describeNeighborhood, hitSource, buildLayerScene, mapGeometry, TilemapResolveCache } from '../../tiles/tilemap/scene';
import { tileImageCache } from '../../tiles/tileset/cache';
import type { Tileset } from '../../tiles/tileset/model';
import { zoomAt } from '../../editor/view';
import { FormDialog, intField, rgbaCss, TileThumb } from './common';
import type { TileDocHost } from './host';

type MapTool = 'paint' | 'eraser' | 'picker' | 'rect' | 'fill' | 'hand';

const TOOL_LABELS: Record<MapTool, string> = {
  paint: '绘制', eraser: '橡皮', picker: '吸管', rect: '矩形填充', fill: '油漆桶', hand: '抓手',
};
const TOOL_KEYS: Record<string, MapTool> = { b: 'paint', s: 'paint', e: 'eraser', i: 'picker', r: 'rect', g: 'fill', h: 'hand' };

export interface TilemapViewProps {
  host: TileDocHost;
  map: Tilemap;
  renderTick: number;
  spaceHeld: boolean;
  checkerSize: number;
  onRenderer: (kind: 'webgl2' | 'canvas2d') => void;
}

interface Stroke {
  mapId: Id;
  layerId: Id;
  last: Cell | null;
  erase: boolean;
}

function toScreen(view: ViewTransform, p: Point): Point {
  return { x: p.x * view.scale + view.offsetX, y: p.y * view.scale + view.offsetY };
}

function fitMapView(geo: GridGeometry, dual: boolean, w: number, h: number): ViewTransform {
  const b = geo.mapBounds(dual);
  const pad = 40;
  const scale = Math.max(0.05, Math.min((w - pad * 2) / Math.max(1, b.width), (h - pad * 2) / Math.max(1, b.height)));
  return { scale, offsetX: (w - b.width * scale) / 2 - b.x * scale, offsetY: (h - b.height * scale) / 2 - b.y * scale };
}

/** Tilemap 视图（§9）：自动图层刷地形并实时增量解算，手动图层放 tile；网格 / 地形高亮 / 缺失标记为叠层 */
export function TilemapView(props: TilemapViewProps) {
  const { host, map } = props;
  const theme = useTheme();
  const geo = useMemo(() => mapGeometry(map), [map.geometry, map.cellWidth, map.cellHeight, map.width, map.height]);
  const [tool, setTool] = useState<MapTool>('paint');
  const [activeLayerId, setActiveLayerId] = useState<Id | null>(map.layers[map.layers.length - 1]?.id ?? null);
  const [terrainBySet, setTerrainBySet] = useState<Record<Id, TerrainId>>({});
  const [tileBySet, setTileBySet] = useState<Record<Id, Id>>({});
  const [stampXf, setStampXf] = useState<Pick<ManualCell, 'flipX' | 'flipY' | 'rot'>>({ flipX: false, flipY: false, rot: 0 });
  const [brushSize, setBrushSize] = useState(1);
  const [showGrid, setShowGrid] = useState(true);
  const [showTerrain, setShowTerrain] = useState(false);
  const [showMissing, setShowMissing] = useState(true);
  const [showDisplayGrid, setShowDisplayGrid] = useState(false);
  const [view, setView] = useState<ViewTransform>({ scale: 2, offsetX: 40, offsetY: 40 });
  const [size, setSize] = useState({ width: 800, height: 600 });
  const [inspect, setInspect] = useState(false);
  const [probe, setProbe] = useState<Point | null>(null);
  const [sourceHint, setSourceHint] = useState('');
  const missingRef = useRef<Point[][]>([]);
  const missingIndex = useRef(0);
  const [located, setLocated] = useState<Point[] | null>(null);
  const [missingCount, setMissingCount] = useState(0);
  const [hover, setHover] = useState<Cell | null>(null);
  const [rectDraft, setRectDraft] = useState<{ a: Cell; b: Cell } | null>(null);
  const [drawTick, setDrawTick] = useState(0);
  const [dialog, setDialog] = useState<null | 'add-layer' | 'resize' | 'rename-map' | { kind: 'rename-layer'; id: Id }>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const underRef = useRef<HTMLCanvasElement>(null);
  const glRef = useRef<HTMLCanvasElement>(null);
  const overRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<TileRenderer | null>(null);
  const cacheRef = useRef(new TilemapResolveCache());
  const atlasesRef = useRef(new Map<Id, Atlas>());
  const strokeRef = useRef<Stroke | null>(null);
  /** 笔画期间原地编辑的工作文档（checkpoint 返回的 detach 副本），与 host.doc 分离 */
  const strokeDocRef = useRef<TileDocument | null>(null);
  const panRef = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null);
  const fittedRef = useRef<string | null>(null);
  const hostRef = useRef(host);
  hostRef.current = host;

  const layer = map.layers.find((l) => l.id === activeLayerId) ?? map.layers[map.layers.length - 1] ?? null;
  const tileset = layer ? findTileset(host.doc, layer.tilesetId) ?? null : null;
  useEffect(() => { missingIndex.current = 0; setProbe(null); setLocated(null); }, [layer?.id]);
  const isDual = (l: TilemapLayer | null, ts: Tileset | null) => !!l && l.mode === 'auto' && ts?.ruleset.mode === 'dual-corner';
  const anyDual = map.layers.some((l) => isDual(l, findTileset(host.doc, l.tilesetId) ?? null));
  const activeTerrain: TerrainId | null = tileset
    ? (terrainBySet[tileset.id] !== undefined && tileset.ruleset.terrains.some((t) => t.id === terrainBySet[tileset.id])
      ? terrainBySet[tileset.id]
      : tileset.ruleset.terrains.find((t) => t.id !== tileset.ruleset.baseTerrain)?.id ?? tileset.ruleset.terrains[0]?.id ?? null)
    : null;
  const activeTileId = tileset ? (tileBySet[tileset.id] && tileset.tiles.some((t) => t.id === tileBySet[tileset.id]) ? tileBySet[tileset.id] : tileset.tiles[0]?.id ?? null) : null;

  useEffect(() => {
    if (activeLayerId && !map.layers.some((l) => l.id === activeLayerId)) setActiveLayerId(map.layers[map.layers.length - 1]?.id ?? null);
  }, [map.layers, activeLayerId]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (r) setSize({ width: Math.max(1, Math.round(r.width)), height: Math.max(1, Math.round(r.height)) });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // 首次打开某张地图时适配视图
  useEffect(() => {
    if (fittedRef.current === map.id || size.width < 50) return;
    fittedRef.current = map.id;
    setView(fitMapView(geo, anyDual, size.width, size.height));
  }, [map.id, size.width, size.height]);

  useEffect(() => {
    const canvas = glRef.current;
    if (!canvas) return;
    rendererRef.current = createTileRenderer(canvas);
    props.onRenderer(rendererRef.current.kind);
    return () => { rendererRef.current?.dispose(); rendererRef.current = null; };
  }, []);

  useEffect(() => {
    const canvas = overRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      setView((v) => zoomAt(v, e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - rect.left, e.clientY - rect.top));
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, []);

  // 工具快捷键（仅 Tilemap 视图内）：B/S 绘制 E 橡皮 I 吸管 R 矩形 G 油漆桶 H 抓手 X/Y 翻转 Q 旋转 [ ] 笔刷大小
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'escape' || TOOL_KEYS[k]) setInspect(false);
      if (TOOL_KEYS[k]) { setTool(TOOL_KEYS[k]); e.preventDefault(); return; }
      if (k === 'x') setStampXf((s) => ({ ...s, flipX: !s.flipX }));
      else if (k === 'y') setStampXf((s) => ({ ...s, flipY: !s.flipY }));
      else if (k === 'q') setStampXf((s) => rotateCellCW({ tileId: '', ...s }));
      else if (k === '[') setBrushSize((n) => Math.max(1, n - 1));
      else if (k === ']') setBrushSize((n) => Math.min(16, n + 1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // ---- 绘制 ----
  useEffect(() => {
    const id = requestAnimationFrame(() => draw());
    return () => cancelAnimationFrame(id);
  });

  function draw() {
    const dpr = window.devicePixelRatio || 1;
    const doc = strokeDocRef.current ?? hostRef.current.doc;
    const cur = doc.tilemaps.find((m) => m.id === map.id) ?? map;
    const under = underRef.current?.getContext('2d');
    const over = overRef.current?.getContext('2d');
    const renderer = rendererRef.current;
    if (!under || !over || !renderer) return;
    for (const c of [underRef.current!, overRef.current!]) {
      const w = Math.round(size.width * dpr);
      const h = Math.round(size.height * dpr);
      if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    }
    under.setTransform(dpr, 0, 0, dpr, 0, 0);
    over.setTransform(dpr, 0, 0, dpr, 0, 0);
    under.fillStyle = theme['canvas-bg'];
    under.fillRect(0, 0, size.width, size.height);
    // 地图区域：底色 + 地图多边形（正交为矩形，等距为菱形）
    const corners = [geo.gridToWorld(0, 0), geo.gridToWorld(cur.width, 0), geo.gridToWorld(cur.width, cur.height), geo.gridToWorld(0, cur.height)].map((p) => toScreen(view, p));
    const pathOf = (ctx: CanvasRenderingContext2D, pts: Point[]) => {
      ctx.beginPath();
      pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.closePath();
    };
    under.fillStyle = theme['checker-a'];
    pathOf(under, corners);
    under.fill();

    // 贴图
    const batches: QuadBatch[] = [];
    const missing: Point[][] = [];
    let inspected: ReturnType<typeof buildLayerScene> | undefined;
    const alive = new Set<Id>();
    for (const l of cur.layers) {
      if (!l.visible) continue;
      const ts = doc.tilesets.find((t) => t.id === l.tilesetId);
      if (!ts) continue;
      alive.add(ts.id);
      let atlas = atlasesRef.current.get(ts.id);
      if (!atlas) { atlas = new Atlas(); atlasesRef.current.set(ts.id, atlas); }
      atlas.sync(ts.tiles.map((t) => { const img = tileImageCache.get(t); return { id: t.id, width: img.width, height: img.height, rgba: img.rgba, version: img.version }; }));
      const scene = buildLayerScene(cur, geo, l, ts, cacheRef.current);
      batches.push({ atlas, opacity: l.opacity, quads: scene.quads.map((q) => ({ slot: q.tileIndex, x: q.x, y: q.y, w: q.w, h: q.h, m: q.m })) });
      if (l.id === layer?.id) {
        if (inspect) inspected = scene;
        for (const poly of scene.missing) missing.push(poly);
      }
    }
    for (const id of [...atlasesRef.current.keys()]) if (!alive.has(id)) atlasesRef.current.delete(id);
    missingRef.current = missing;
    if (missing.length !== missingCount) setMissingCount(missing.length);
    renderer.resize(size.width, size.height, dpr);
    renderer.render(batches, view);

    // 叠层
    over.clearRect(0, 0, size.width, size.height);
    const curLayer = cur.layers.find((l) => l.id === layer?.id) ?? null;
    const curTs = curLayer ? doc.tilesets.find((t) => t.id === curLayer.tilesetId) ?? null : null;
    if (showTerrain && curLayer?.mode === 'auto' && curTs) {
      over.globalAlpha = 0.4;
      for (let cy = 0; cy < cur.height; cy++) for (let cx = 0; cx < cur.width; cx++) {
        const v = curLayer.cells[cy * cur.width + cx];
        const t = curTs.ruleset.terrains.find((x) => x.id === v);
        if (!t) continue;
        over.fillStyle = rgbaCss(t.color);
        pathOf(over, geo.cellPolygon(cx, cy).map((p) => toScreen(view, p)));
        over.fill();
      }
      over.globalAlpha = 1;
    }
    const gridLines = (offset: number, w: number, h: number, color: string, dash: number[]) => {
      over.strokeStyle = color;
      over.lineWidth = 1;
      over.setLineDash(dash);
      over.beginPath();
      for (let j = 0; j <= h; j++) {
        const a = toScreen(view, geo.gridToWorld(offset, j + offset));
        const b = toScreen(view, geo.gridToWorld(w + offset, j + offset));
        over.moveTo(Math.round(a.x) + 0.5, Math.round(a.y) + 0.5); over.lineTo(Math.round(b.x) + 0.5, Math.round(b.y) + 0.5);
      }
      for (let i = 0; i <= w; i++) {
        const a = toScreen(view, geo.gridToWorld(i + offset, offset));
        const b = toScreen(view, geo.gridToWorld(i + offset, h + offset));
        over.moveTo(Math.round(a.x) + 0.5, Math.round(a.y) + 0.5); over.lineTo(Math.round(b.x) + 0.5, Math.round(b.y) + 0.5);
      }
      over.stroke();
      over.setLineDash([]);
    };
    const cellPx = Math.min(cur.cellWidth, cur.cellHeight) * view.scale;
    if (showGrid && cellPx >= 6) gridLines(0, cur.width, cur.height, theme['grid-line'], []);
    if (showDisplayGrid && isDual(curLayer, curTs) && cellPx >= 6) gridLines(-0.5, cur.width + 1, cur.height + 1, theme['select'], [3, 3]);
    if (showMissing) {
      over.strokeStyle = theme['danger'];
      over.lineWidth = 1.5;
      for (const poly of missing) {
        const pts = poly.map((p) => toScreen(view, p));
        const xs = pts.map((p) => p.x); const ys = pts.map((p) => p.y);
        const x0 = Math.min(...xs); const x1 = Math.max(...xs); const y0 = Math.min(...ys); const y1 = Math.max(...ys);
        const cx = (x0 + x1) / 2; const cy = (y0 + y1) / 2; const r = Math.min(x1 - x0, y1 - y0) / 4;
        over.beginPath();
        over.moveTo(cx - r, cy - r); over.lineTo(cx + r, cy + r);
        over.moveTo(cx + r, cy - r); over.lineTo(cx - r, cy + r);
        over.stroke();
      }
    }
    over.strokeStyle = theme['text-muted'];
    over.lineWidth = 1;
    pathOf(over, corners);
    over.stroke();
    // 悬停笔刷 / 矩形草稿
    const outline = (cells: Cell[], color: string) => {
      over.strokeStyle = color;
      over.lineWidth = 1.5;
      for (const c of cells) {
        if (c.cx < 0 || c.cy < 0 || c.cx >= cur.width || c.cy >= cur.height) continue;
        pathOf(over, geo.cellPolygon(c.cx, c.cy).map((p) => toScreen(view, p)));
        over.stroke();
      }
    };
    if (inspect) {
      let hint = '';
      if (probe && inspected && curTs) {
        const x = (probe.x - view.offsetX) / view.scale;
        const y = (probe.y - view.offsetY) / view.scale;
        const hit = hitSource(inspected.quads, x, y, map.geometry === 'iso');
        if (hit) {
          let count = 0;
          over.strokeStyle = theme['select'];
          for (const q of inspected.quads) {
            if (q.tileIndex !== hit.tileIndex) continue;
            count++;
            const p = toScreen(view, q);
            over.lineWidth = q === hit ? 3 : 1;
            over.strokeRect(p.x, p.y, q.w * view.scale, q.h * view.scale);
          }
          hint = curTs.tiles[hit.tileIndex].name + ' · 本层使用 ' + count + ' 次';
        }
        if (curLayer?.mode === 'auto') {
          const grid = geo.worldToGrid(x, y);
          const result = cacheRef.current.get(cur, curLayer, curTs);
          const i = Math.floor(grid.x + (result.dual ? 0.5 : 0));
          const j = Math.floor(grid.y + (result.dual ? 0.5 : 0));
          if (i >= 0 && j >= 0 && i < result.width && j < result.height) {
            const missingRule = result.missing[j * result.width + i];
            const poly = result.dual ? geo.displayPolygon(i, j) : geo.cellPolygon(i, j);
            over.strokeStyle = theme[missingRule ? 'danger' : 'accent'];
            over.lineWidth = 2;
            pathOf(over, poly.map(p => toScreen(view, p)));
            over.stroke();
            const info = describeNeighborhood(cur, curLayer, curTs.ruleset, geo, i, j);
            hint = '显示格 (' + i + ', ' + j + ') · ' + (missingRule ? '缺少规则 ' : '') +
              (hint || '无贴图') + ' · ' + info;
          }
        }
      }
      if (hint !== sourceHint) setSourceHint(hint);
      return;
    }
    if (rectDraft) outline(rectCells(rectDraft.a, rectDraft.b), theme['accent']);
    else if (hover && (tool === 'paint' || tool === 'eraser')) outline(brushCells(hover), tool === 'eraser' ? theme['danger'] : theme['accent']);
    else if (hover && tool !== 'hand') outline([hover], theme['select']);
  }

  function createMissing() {
    if (!layer || layer.mode !== 'auto' || !tileset) return;
    const poly = located ?? missingRef.current[0];
    setLocated(null);
    if (!poly) return;
    const grid = geo.worldToGrid((poly[0].x + poly[2].x) / 2, (poly[0].y + poly[2].y) / 2);
    const pad = tileset.ruleset.mode === 'dual-corner' ? 0.5 : 0;
    host.createMissing(map.id, layer.id, Math.floor(grid.x + pad), Math.floor(grid.y + pad));
  }

  function nextMissing() {
    const polys = missingRef.current;
    if (!polys.length) return;
    const index = missingIndex.current % polys.length;
    const poly = polys[index];
    missingIndex.current = index + 1;
    setLocated(poly);
    const x = (poly[0].x + poly[2].x) / 2;
    const y = (poly[0].y + poly[2].y) / 2;
    const scale = Math.max(view.scale, 36 / Math.min(map.cellWidth, map.cellHeight));
    setView({ scale, offsetX: size.width / 2 - x * scale, offsetY: size.height / 2 - y * scale });
    setShowMissing(true);
    setInspect(true);
    setProbe({ x: size.width / 2, y: size.height / 2 });
    host.status('缺失位置 ' + (index + 1) + ' / ' + polys.length);
  }

  // ---- 编辑 ----
  function brushCells(c: Cell): Cell[] {
    const n = layer?.mode === 'auto' ? brushSize : 1;
    const o = Math.floor((n - 1) / 2);
    const out: Cell[] = [];
    for (let dy = 0; dy < n; dy++) for (let dx = 0; dx < n; dx++) out.push({ cx: c.cx - o + dx, cy: c.cy - o + dy });
    return out;
  }
  function rectCells(a: Cell, b: Cell): Cell[] {
    const out: Cell[] = [];
    for (let y = Math.min(a.cy, b.cy); y <= Math.max(a.cy, b.cy); y++) for (let x = Math.min(a.cx, b.cx); x <= Math.max(a.cx, b.cx); x++) out.push({ cx: x, cy: y });
    return out;
  }
  function eraseValue(l: TilemapLayer): TerrainId | null {
    if (l.mode === 'manual') return null;
    return EMPTY_TERRAIN;
  }
  function paintValue(l: TilemapLayer, erase: boolean): TerrainId | ManualCell | null | undefined {
    if (erase) return eraseValue(l);
    if (l.mode === 'auto') return activeTerrain ?? undefined;
    return activeTileId ? { tileId: activeTileId, ...stampXf } : undefined;
  }

  /** 在原位修改的工作文档上写入一组格，并对自动图层增量解算 */
  function applyCells(cells: Cell[], erase: boolean) {
    const s = strokeRef.current;
    if (!s) return;
    const doc = strokeDocRef.current ?? hostRef.current.doc;
    const m = doc.tilemaps.find((x) => x.id === s.mapId);
    const l = m?.layers.find((x) => x.id === s.layerId);
    const ts = l ? doc.tilesets.find((t) => t.id === l.tilesetId) : undefined;
    if (!m || !l || !ts) return;
    const value = paintValue(l, erase);
    if (value === undefined) return;
    const changed: Cell[] = [];
    for (const c of cells) {
      const did = l.mode === 'auto' ? setTerrain(m, l, c.cx, c.cy, value as TerrainId) : setManual(m, l, c.cx, c.cy, value as ManualCell | null);
      if (did) changed.push(c);
    }
    if (!changed.length) return;
    if (l.mode === 'auto') cacheRef.current.updateCells(m, l, ts, changed);
    hostRef.current.touch();
    setDrawTick((t) => t + 1);
  }

  function lineCells(a: Cell, b: Cell): Cell[] {
    const out: Cell[] = [];
    let x0 = a.cx; let y0 = a.cy;
    const dx = Math.abs(b.cx - x0); const dy = Math.abs(b.cy - y0);
    const sx = x0 < b.cx ? 1 : -1; const sy = y0 < b.cy ? 1 : -1;
    let err = dx - dy;
    for (;;) {
      out.push({ cx: x0, cy: y0 });
      if (x0 === b.cx && y0 === b.cy) break;
      const e2 = 2 * err;
      if (e2 > -dy) { err -= dy; x0 += sx; }
      if (e2 < dx) { err += dx; y0 += sy; }
    }
    return out;
  }

  function cellAt(e: React.PointerEvent<HTMLCanvasElement>): Cell {
    const r = e.currentTarget.getBoundingClientRect();
    const wx = (e.clientX - r.left - view.offsetX) / view.scale;
    const wy = (e.clientY - r.top - view.offsetY) / view.scale;
    return geo.worldToCell(wx, wy);
  }

  function requireLayer(): { l: TilemapLayer; ts: Tileset } | null {
    if (!layer) { host.status('请先新建 Tilemap 图层'); return null; }
    if (!tileset) { host.status('图层绑定的 Tileset 已不存在'); return null; }
    if (!layer.visible) { host.status('当前图层已隐藏'); return null; }
    return { l: layer, ts: tileset };
  }

  function onPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    if (e.button === 0 && inspect && !props.spaceHeld) {
      const target = requireLayer();
      if (!target) return;
      const { l, ts } = target;
      const x = (e.clientX - r.left - view.offsetX) / view.scale;
      const y = (e.clientY - r.top - view.offsetY) / view.scale;
      const scene = buildLayerScene(map, geo, l, ts, cacheRef.current);
      const hit = hitSource(scene.quads, x, y, map.geometry === 'iso');
      if (!hit) { host.status('此处没有可编辑的 Tile，请检查当前图层和缺失标记'); return; }
      const source = ts.tiles[hit.tileIndex];
      let context: (Id | null)[] | undefined;
      if (l.mode === 'auto') {
        const resolved = cacheRef.current.get(map, l, ts);
        const grid = geo.worldToGrid(x, y);
        const pad = resolved.dual ? 0.5 : 0;
        const ids = neighborhood(resolved, ts.tiles.map(t => t.id), Math.floor(grid.x + pad), Math.floor(grid.y + pad));
        if (ids[4] === source.id) context = ids;
      }
      host.editTile(ts.id, source.id, context);
      host.status('已请求编辑源 Tile · ' + source.name);
      return;
    }
    if (e.button === 1 || props.spaceHeld || (!inspect && tool === 'hand')) {
      panRef.current = { sx: e.clientX - r.left, sy: e.clientY - r.top, ox: view.offsetX, oy: view.offsetY };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }
    if (inspect) return;
    const rightErase = e.button === 2 && tool === 'paint';
    if (e.button !== 0 && !rightErase) return;
    const c = cellAt(e);
    const target = requireLayer();
    if (!target) return;
    const { l, ts } = target;
    if (tool === 'picker') {
      if (c.cx < 0 || c.cy < 0 || c.cx >= map.width || c.cy >= map.height) return;
      if (l.mode === 'auto') {
        const v = l.cells[c.cy * map.width + c.cx];
        setTerrainBySet((p) => ({ ...p, [ts.id]: v }));
      } else {
        const cell = l.cells[c.cy * map.width + c.cx];
        if (cell) { setTileBySet((p) => ({ ...p, [ts.id]: cell.tileId })); setStampXf({ flipX: cell.flipX, flipY: cell.flipY, rot: cell.rot }); }
      }
      setTool('paint');
      return;
    }
    if (tool === 'fill') {
      const value = paintValue(l, false);
      if (value === undefined) { host.status(l.mode === 'auto' ? '请先选择地形' : '请先选择 tile'); return; }
      const next = mapTilemapLayer(host.doc, map.id, l.id, (layer0) => {
        const copy = cloneLayerCells(layer0);
        const m = host.doc.tilemaps.find((x) => x.id === map.id)!;
        floodFillLayer(m, copy, c.cx, c.cy, value);
        return copy;
      });
      host.commit(next, '已填充');
      return;
    }
    if (tool === 'rect') {
      setRectDraft({ a: c, b: c });
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }
    // 绘制 / 橡皮：记撤销点并复制目标图层格缓冲，随后原位写入
    const erase = tool === 'eraser' || rightErase;
    if (paintValue(l, erase) === undefined) { host.status(l.mode === 'auto' ? '请先选择地形' : '请先选择 tile'); return; }
    strokeDocRef.current = host.checkpoint((d) => detachTilemapLayer(d, map.id, l.id));
    strokeRef.current = { mapId: map.id, layerId: l.id, last: c, erase };
    applyCells(brushCells(c), erase);
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function onPointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    const pan = panRef.current;
    if (pan) {
      setView((v) => ({ ...v, offsetX: pan.ox + (e.clientX - r.left) - pan.sx, offsetY: pan.oy + (e.clientY - r.top) - pan.sy }));
      return;
    }
    if (inspect) { setProbe({ x: e.clientX - r.left, y: e.clientY - r.top }); return; }
    const c = cellAt(e);
    setHover((h) => (h && h.cx === c.cx && h.cy === c.cy ? h : c));
    if (rectDraft) { setRectDraft({ a: rectDraft.a, b: c }); return; }
    const s = strokeRef.current;
    if (s && s.last && (s.last.cx !== c.cx || s.last.cy !== c.cy)) {
      const cells = lineCells(s.last, c).flatMap((p) => brushCells(p));
      s.last = c;
      applyCells(cells, s.erase);
    }
  }

  function onPointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
    if (panRef.current) { panRef.current = null; return; }
    if (rectDraft && layer && tileset) {
      const value = paintValue(layer, false);
      const draft = rectDraft;
      setRectDraft(null);
      if (value === undefined) return;
      const next = mapTilemapLayer(host.doc, map.id, layer.id, (l0) => {
        const copy = cloneLayerCells(l0);
        const m = host.doc.tilemaps.find((x) => x.id === map.id)!;
        for (const c of rectCells(draft.a, draft.b)) {
          if (copy.mode === 'auto') setTerrain(m, copy, c.cx, c.cy, value as TerrainId);
          else setManual(m, copy, c.cx, c.cy, value as ManualCell | null);
        }
        return copy;
      });
      host.commit(next, '已矩形填充');
    }
    if (strokeRef.current) {
      strokeRef.current = null;
      strokeDocRef.current = null;
      host.settle();
    }
    try { if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* 忽略 */ }
  }

  // ---- 图层 / 地图属性 ----
  const updateMap = (fn: (m: Tilemap) => Tilemap, status?: string) => host.commit(mapTilemap(host.doc, map.id, fn), status);
  const moveLayer = (id: Id, delta: number) => updateMap((m) => {
    const i = m.layers.findIndex((l) => l.id === id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= m.layers.length) return m;
    const layers = m.layers.slice();
    [layers[i], layers[j]] = [layers[j], layers[i]];
    return { ...m, layers };
  });
  const compatibleSets = host.doc.tilesets.filter((ts) => ts.geometry === map.geometry);

  const cursor = props.spaceHeld || (!inspect && tool === 'hand') ? (panRef.current ? 'grabbing' : 'grab') : 'crosshair';
  const hoverValue = (() => {
    if (!hover || !layer || hover.cx < 0 || hover.cy < 0 || hover.cx >= map.width || hover.cy >= map.height) return '';
    const i = hover.cy * map.width + hover.cx;
    if (layer.mode === 'auto') {
      const v = layer.cells[i];
      return v === EMPTY_TERRAIN ? '空' : tileset?.ruleset.terrains.find((t) => t.id === v)?.name ?? `地形 ${v}`;
    }
    const c = layer.cells[i];
    return c ? tileset?.tiles.find((t) => t.id === c.tileId)?.name ?? '缺失 tile' : '空';
  })();

  return (
    <div className="tilemap-view">
      <div className="studio-toolbar">
        <strong className="studio-title">{map.name}</strong>
        <span className="hint">{GRID_KIND_LABELS[map.geometry]} · {map.width}×{map.height} 格 · 格 {map.cellWidth}×{map.cellHeight} · 已绘 {countPlaced(map)} 格</span>
        <span className="tab-spacer" />
        <button className={'small-btn' + (inspect ? ' active' : '')} aria-pressed={inspect}
          title="单击当前图层中的贴图，回到画布编辑源 Tile" onClick={() => setInspect(v => !v)}>定位源块</button>
        {(Object.keys(TOOL_LABELS) as MapTool[]).map((t) => (
          <button key={t} type="button" className={`small-btn ${!inspect && tool === t ? 'active' : ''}`} onClick={() => { setInspect(false); setTool(t); }}>
            {t === 'paint' ? (layer?.mode === 'manual' ? 'Tile 图章' : '地形画刷') : TOOL_LABELS[t]}
          </button>
        ))}
        <label className="option-field" title="地形画刷大小（格）· [ / ] 调整">
          笔刷
          <input className="num-input" type="number" min={1} max={16} value={brushSize} onChange={(e) => setBrushSize(Math.max(1, Math.min(16, Math.round(Number(e.target.value) || 1))))} />
        </label>
      </div>
      <div className="tilemap-body">
        <div ref={containerRef} className="tilemap-viewport">
          <canvas ref={underRef} className="tilemap-canvas" />
          <canvas ref={glRef} className="tilemap-canvas" />
          <canvas
            ref={overRef}
            className="tilemap-canvas"
            style={{ cursor }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onPointerLeave={() => { setHover(null); setProbe(null); }}
            onContextMenu={(e) => e.preventDefault()}
          />
          <div className="viewport-hint">
            {inspect && sourceHint && <div className="source-hint">{sourceHint}</div>}
            {!inspect && hover ? `格 (${hover.cx}, ${hover.cy}) ${hoverValue} · ` : ''}
            {inspect ? '单击定位源 Tile · Esc 返回绘制' : TOOL_LABELS[tool] + ' · 右键擦除 · 滚轮缩放 · 空格或中键平移'}
            {missingCount > 0 && <span className="missing-count"> · 当前层缺失 {missingCount} 格</span>}
            <span hidden>{drawTick}{props.renderTick}</span>
          </div>
        </div>
        <aside className="tilemap-side">
          <section>
            <div className="studio-section-head">
              <strong>图层</strong>
              <span className="tab-spacer" />
              <button type="button" className="small-btn" disabled={!compatibleSets.length} title={compatibleSets.length ? '' : '没有同几何的 Tileset'} onClick={() => setDialog('add-layer')}>+ 图层</button>
            </div>
            <div className="map-layer-list">
              {[...map.layers].reverse().map((l) => {
                const ts = findTileset(host.doc, l.tilesetId);
                return (
                  <div key={l.id} className={`map-layer-row ${l.id === layer?.id ? 'selected' : ''}`} onClick={() => setActiveLayerId(l.id)} onDoubleClick={() => setDialog({ kind: 'rename-layer', id: l.id })}>
                    <input type="checkbox" checked={l.visible} title="显示" onClick={(e) => e.stopPropagation()} onChange={() => updateMap((m) => ({ ...m, layers: m.layers.map((x) => (x.id === l.id ? { ...x, visible: !x.visible } : x)) }))} />
                    <span className="map-layer-name">{l.name}</span>
                    <span className="hint">{l.mode === 'auto' ? '自动' : '手动'} · {ts?.name ?? '缺失'}</span>
                    <button type="button" className="icon-btn" title="上移" onClick={(e) => { e.stopPropagation(); moveLayer(l.id, 1); }}>↑</button>
                    <button type="button" className="icon-btn" title="下移" onClick={(e) => { e.stopPropagation(); moveLayer(l.id, -1); }}>↓</button>
                    <button type="button" className="icon-btn" title="删除图层" onClick={(e) => { e.stopPropagation(); updateMap((m) => ({ ...m, layers: m.layers.filter((x) => x.id !== l.id) }), `已删除图层 ${l.name}`); }}>×</button>
                  </div>
                );
              })}
              {!map.layers.length && <div className="panel-hint">还没有图层：点击「+ 图层」绑定一个 Tileset</div>}
            </div>
            {layer && (
              <label className="mini-field opacity-field">
                <span>不透明度</span>
                <input type="range" min={0} max={1} step={0.05} value={layer.opacity}
                  onChange={(e) => updateMap((m) => ({ ...m, layers: m.layers.map((x) => (x.id === layer.id ? { ...x, opacity: Number(e.target.value) } : x)) }))} />
                <span className="mono">{Math.round(layer.opacity * 100)}%</span>
              </label>
            )}
          </section>
          {layer && tileset && layer.mode === 'auto' && (
            <section>
              <div className="studio-section-head"><strong>地形</strong><span className="hint">{tileset.name}</span></div>
              <div className="terrain-palette">
                {tileset.ruleset.terrains.map((t) => (
                  <button key={t.id} type="button" className={`terrain-chip ${t.id === activeTerrain ? 'selected' : ''}`}
                    onClick={() => { setInspect(false); setTerrainBySet((p) => ({ ...p, [tileset.id]: t.id })); if (tool !== 'rect' && tool !== 'fill') setTool('paint'); }}>
                    <span className="terrain-swatch alpha-checker" style={{ backgroundColor: rgbaCss(t.color) }} />
                    {t.name}{t.id === tileset.ruleset.baseTerrain ? '（默认）' : ''}
                  </button>
                ))}
              </div>
            </section>
          )}
          {layer && tileset && layer.mode === 'manual' && (
            <section>
              <div className="studio-section-head">
                <strong>Tile</strong>
                <span className="tab-spacer" />
                <label className="check-label"><input type="checkbox" checked={stampXf.flipX} onChange={(e) => setStampXf((s) => ({ ...s, flipX: e.target.checked }))} />X 翻</label>
                <label className="check-label"><input type="checkbox" checked={stampXf.flipY} onChange={(e) => setStampXf((s) => ({ ...s, flipY: e.target.checked }))} />Y 翻</label>
                <button type="button" className="small-btn" onClick={() => setStampXf((s) => rotateCellCW({ tileId: '', ...s }))}>旋转 {stampXf.rot * 90}°</button>
              </div>
              <div className="tile-grid studio-palette-grid">
                {tileset.tiles.map((t) => (
                  <button key={t.id} type="button" className={`tile-slot ${t.id === activeTileId ? 'selected' : ''}`} title={t.name}
                    onClick={() => { setInspect(false); setTileBySet((p) => ({ ...p, [tileset.id]: t.id })); if (tool !== 'rect' && tool !== 'fill') setTool('paint'); }}
                    onDoubleClick={() => host.editTile(tileset.id, t.id)}>
                    <TileThumb image={tileImageCache.get(t)} size={32} />
                  </button>
                ))}
              </div>
            </section>
          )}
          <section>
            <div className="studio-section-head"><strong>显示</strong>
              {!!missingCount && <button type="button" className="small-btn" onClick={nextMissing}>下一处缺失 ({missingCount})</button>}
            </div>
            {layer?.mode === 'auto' && tileset && <button className="small-btn" onClick={() => {
              const summary = missingSummary(map, layer, tileset.ruleset, cacheRef.current.get(map, layer, tileset));
              host.status(`${layer.name} · 缺少 ${summary.combinations} 种组合，共 ${summary.cells} 处`);
            }}>检查当前层</button>}
            {missingCount > 0 && layer?.mode === 'auto' && <button className="small-btn" onClick={createMissing}>
              {located ? '补画刚定位的组合' : '补画首个缺失组合'}
            </button>}
            <div className="studio-checks">
              <label className="check-label"><input type="checkbox" checked={showGrid} onChange={(e) => setShowGrid(e.target.checked)} />逻辑网格</label>
              <label className="check-label"><input type="checkbox" checked={showDisplayGrid} onChange={(e) => setShowDisplayGrid(e.target.checked)} />双网格显示格</label>
              <label className="check-label"><input type="checkbox" checked={showTerrain} onChange={(e) => setShowTerrain(e.target.checked)} />地形高亮</label>
              <label className="check-label"><input type="checkbox" checked={showMissing} onChange={(e) => setShowMissing(e.target.checked)} />缺失标记</label>
            </div>
          </section>
          <section>
            <div className="studio-section-head"><strong>地图</strong></div>
            <div className="studio-section-actions">
              <button type="button" className="small-btn" onClick={() => setView(fitMapView(geo, anyDual, size.width, size.height))}>适应视图</button>
              <button type="button" className="small-btn" onClick={() => setDialog('rename-map')}>重命名</button>
              {layer && <button type="button" className="small-btn" onClick={() => updateMap(m => ({ ...m, layers: m.layers.map(l => {
                if (l.id !== layer.id) return l;
                return l.mode === 'auto' ? { ...l, cells: new Int16Array(l.cells.length).fill(EMPTY_TERRAIN) }
                  : { ...l, cells: Array.from(l.cells, () => null) };
              }) }), '已清空当前图层，可在主窗口撤销')}>清空当前层</button>}
              <button type="button" className="small-btn" onClick={() => setDialog('resize')}>调整尺寸</button>
              <button type="button" className="small-btn" onClick={() => host.exportTilemap(map.id, 'png')}>导出 PNG</button>
              <button type="button" className="small-btn" disabled title="Tiled 导出尚未开放">导出 Tiled</button>
            </div>
          </section>
        </aside>
      </div>
      {dialog === 'add-layer' && (
        <FormDialog
          title="添加预览图层"
          description="自动层按地形拼接，手动层可直接放置任意 Tile。透明叠加时选择空白底。"
          fields={[
            { key: 'name', label: '名称', kind: 'text' },
            { key: 'mode', label: '图层类型', kind: 'select', options: [
              { value: 'auto', label: '自动地形 · 默认底' },
              ...(compatibleSets[0]?.ruleset.baseTerrain !== EMPTY_TERRAIN ? [{ value: 'transparent', label: '自动地形 · 空白底' }] : []),
              { value: 'manual', label: '手动绘制' },
            ] },
          ]}
          initial={{ name: `图层 ${map.layers.length + 1}`, mode: 'auto' }}
          confirmLabel="创建"
          onCancel={() => setDialog(null)}
          onConfirm={(v) => {
            const ts = compatibleSets[0];
            if (!ts) return '请选择 Tileset';
            const name = String(v.name).trim() || `图层 ${map.layers.length + 1}`;
            const fill = v.mode === 'transparent' ? EMPTY_TERRAIN : ts.ruleset.baseTerrain;
            const created = v.mode === 'manual' ? createManualLayer(map, ts.id, name) : createAutoLayer(map, ts.id, name, fill);
            updateMap((m) => ({ ...m, layers: [...m.layers, created] }), `已新建图层 ${name}`);
            setActiveLayerId(created.id);
            setDialog(null);
          }}
        />
      )}
      {dialog === 'resize' && (
        <FormDialog
          title="调整地图尺寸"
          description="保留左上角对齐的已有数据；自动层新增格使用该层的边界地形，手动图层为空。"
          fields={[{ key: 'w', label: '宽（格）', kind: 'number' }, { key: 'h', label: '高（格）', kind: 'number' }]}
          initial={{ w: String(map.width), h: String(map.height) }}
          confirmLabel="调整"
          onCancel={() => setDialog(null)}
          onConfirm={(v) => {
            const w = intField(v, 'w', 1, 1024);
            const h = intField(v, 'h', 1, 1024);
            if (w === null || h === null) return '宽高需为 1–1024 的整数';
            updateMap((m) => resizeTilemap(m, w, h, (l) => {
              const ts = findTileset(host.doc, l.tilesetId);
              return l.boundary ?? ts?.ruleset.baseTerrain ?? EMPTY_TERRAIN;
            }), `地图尺寸已调整为 ${w}×${h}`);
            fittedRef.current = null;
            setDialog(null);
          }}
        />
      )}
      {dialog === 'rename-map' && (
        <FormDialog
          title="重命名 Tilemap"
          fields={[{ key: 'name', label: '名称', kind: 'text' }]}
          initial={{ name: map.name }}
          confirmLabel="确定"
          onCancel={() => setDialog(null)}
          onConfirm={(v) => {
            const name = String(v.name).trim();
            if (!name) return '请输入名称';
            updateMap((m) => ({ ...m, name }));
            setDialog(null);
          }}
        />
      )}
      {dialog && typeof dialog === 'object' && dialog.kind === 'rename-layer' && (
        <FormDialog
          title="重命名图层"
          fields={[{ key: 'name', label: '名称', kind: 'text' }]}
          initial={{ name: map.layers.find((l) => l.id === dialog.id)?.name ?? '' }}
          confirmLabel="确定"
          onCancel={() => setDialog(null)}
          onConfirm={(v) => {
            const name = String(v.name).trim();
            if (!name) return '请输入名称';
            updateMap((m) => ({ ...m, layers: m.layers.map((l) => (l.id === dialog.id ? { ...l, name } : l)) }));
            setDialog(null);
          }}
        />
      )}
    </div>
  );
}
