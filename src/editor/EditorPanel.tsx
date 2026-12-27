import { useEffect, useMemo, useRef, useState } from 'react';
import { addSelectionRect, affineCorners, compositeCanvas, findLayerById, hitTile, inSelection, intersectSelectionRect, isReferenceLayer, readPixel, selectionRectFromPoints, subtractSelectionRect } from '../model/document';
import type { AffineMatrix, BrushShape, CanvasDocument, CanvasLayer, EditorTool, FloatingPixels, Id, PixelLayer, RGBA, SelectionMode, SelectionRect, TileInstance, TransformSession, ViewTransform } from '../types';
import { getShortcuts, holdBindingFromEvent, isModifierHeld, isModifierName, useShortcuts, type ShortcutId } from '../ipc/shortcuts';
import { Ruler } from '../ui/Ruler';
import { useTheme } from '../theme/store';
import { brushOutlineEdges, fitView, screenToWorld, selectionOutlinePath, zoomAt } from './view';

export interface ViewCommand { kind: 'in' | 'out' | 'fit' | '100'; seq: number }
export interface HoverInfo { worldX: number | null; worldY: number | null; pixelX: number | null; pixelY: number | null }
export type StrokeTarget = { kind: 'tile'; tileId: Id; layerId: Id } | { kind: 'canvas'; layerId: Id };
/** 颜色来源：左键前景色、右键背景色（画笔、油漆桶、吸管通用）；画笔一笔内固定 */
export type StrokeColorSource = 'foreground' | 'background';

function usesColorButtons(tool: EditorTool): boolean {
  return tool === 'brush' || tool === 'bucket' || tool === 'picker';
}

export interface EditorPanelProps {
  doc: CanvasDocument;
  tool: EditorTool;
  foreground: RGBA;
  activeLayerId: Id | null;
  activeTileId: Id | null;
  activeTileLayerId: Id | null;
  renderTick: number;
  showGrid: boolean;
  brushSize: number;
  brushShape: BrushShape;
  /** 选区工具的当前模式；Shift / Alt 在落笔时临时覆盖为加选 / 减选 */
  selectionMode: SelectionMode;
  tempSelect: boolean;
  /** 画笔工具下按住 Alt：临时切换为画布吸管 */
  tempPicker: boolean;
  /** Tile 单独编辑模式（D-030）：只编辑该 Tile，父画布淡化为背景 */
  isolatedTileId: Id | null;
  onEnterTileIsolation: (tileId: Id) => void;
  onExitTileIsolation: () => void;
  /** 悬浮像素（D-032）：Alt 拖动复制的选区像素，叠加写入前单独绘制 */
  floating: FloatingPixels | null;
  /** 开始复制选区像素为悬浮像素，成功返回 true */
  onBeginFloatingCopy: () => boolean;
  onMoveFloating: (dx: number, dy: number) => void;
  /** Alt 拖动 Tile：原位复制出新 Tile 并返回其 ID */
  onDuplicateTileForDrag: (tileId: Id) => Id | null;
  canPaint: boolean;
  transform: TransformSession | null;
  /** 当前画布的选区（世界像素坐标） */
  selection: SelectionRect[];
  /** 透明底棋盘格单格边长（文档像素） */
  checkerSize: number;
  /** 网格辅助线间距（像素，0 关闭），全局设置 */
  gridSize: number;
  viewCommand?: ViewCommand;
  onSelectLayer: (id: Id) => void;
  onSelectTile: (id: Id | null) => void;
  onMoveTileStart: () => void;
  onMoveTile: (tileId: Id, x: number, y: number) => void;
  onMoveTileEnd: () => void;
  onMoveLayerStart: () => void;
  /** 平移参考图像素；tileId 非空时为 Tile 内部参考图（D-031） */
  onMoveLayerPixels: (layerId: Id, dx: number, dy: number, tileId?: Id) => void;
  onMoveLayerEnd: () => void;
  onOpenTileContextMenu: (tileId: Id, clientX: number, clientY: number) => void;
  onStrokeStart: (color: StrokeColorSource) => void;
  onStrokeMove: (target: StrokeTarget, x: number, y: number) => void;
  onStrokeEnd: () => void;
  onSelectionChange: (rect: SelectionRect | null, mode: SelectionMode) => void;
  onBucketFill: (target: StrokeTarget, x: number, y: number, color: StrokeColorSource) => void;
  onPickColor: (color: RGBA, target: StrokeColorSource) => void;
  onStatus: (text: string) => void;
  onViewChange: (view: ViewTransform) => void;
  onHoverInfo: (info: HoverInfo) => void;
  onTransformMatrixChange: (matrix: AffineMatrix) => void;
  onTransformCommit: () => void;
  onTransformCancel: () => void;
}

type DragState =
  | { kind: 'pan'; startX: number; startY: number; originX: number; originY: number }
  | { kind: 'move'; tileId: Id; offsetX: number; offsetY: number }
  | { kind: 'move-layer'; layerId: Id; tileId?: Id; scale: number; startWx: number; startWy: number; appliedDx: number; appliedDy: number }
  | { kind: 'stroke'; target: StrokeTarget; lastX: number; lastY: number }
  | { kind: 'float'; startWx: number; startWy: number; baseDx: number; baseDy: number }
  | { kind: 'marquee'; startWx: number; startWy: number; startSx: number; startSy: number; mode: SelectionMode; moved: boolean }
  | { kind: 'transform'; handle: number | 'move'; startWx: number; startWy: number; startMatrix: AffineMatrix }
  | { kind: 'transform-rotate'; centerX: number; centerY: number; startAngle: number; startMatrix: AffineMatrix };

type Point = { x: number; y: number };

function isInput(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName);
}

function activeTileOf(doc: CanvasDocument, id: Id | null | undefined): TileInstance | undefined {
  if (!id) return undefined;
  for (const layer of doc.layers) {
    if (layer.type === 'tile') {
      const tile = layer.tiles.find((t) => t.id === id);
      if (tile) return tile;
    }
  }
  return undefined;
}

function tileCanvas(off: HTMLCanvasElement, pixels: Uint8ClampedArray, width: number, height: number): HTMLCanvasElement {
  off.width = width;
  off.height = height;
  off.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0);
  return off;
}

const HANDLE_HIT_PX = 12;
/** 主画布激活 Tile 图层却尝试写入像素时的提示（D-034） */
export const TILE_DIRECT_WRITE_NOTICE = 'tile图层无法直接写入像素，请双击tile进入tile编辑模式';
/** Tile 单独编辑模式下父画布的淡化强度（视口底色覆盖的不透明度） */
const ISOLATION_DIM_ALPHA = 0.65;

/** 让世界坐标矩形适配视口居中显示 */
function fitRectView(x: number, y: number, w: number, h: number, vw: number, vh: number, padding = 48): ViewTransform {
  const scale = Math.max(0.05, Math.min((vw - padding * 2) / w, (vh - padding * 2) / h));
  return { scale, offsetX: (vw - w * scale) / 2 - x * scale, offsetY: (vh - h * scale) / 2 - y * scale };
}

// 吸管光标：沿用工具箱 picker 图标路径，白色外描边保证深浅背景都可见；热点在吸管尖端
const PICKER_CURSOR = (() => {
  const body = 'M7.7 5.95L9.45 3.35C11.25 .65 15.35 4.75 12.65 6.55L10.05 8.3Z';
  const outline = 'M7.35 5.85L3.65 9.55C3.05 10.15 3.15 10.85 3.15 11.4L2.45 12.6C2.05 13.3 2.7 13.95 3.4 13.55L4.6 12.85C5.15 12.85 5.85 12.95 6.45 12.35L10.15 8.65M6.15 4.65L11.35 9.85';
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 16 16'>`
    + `<g fill='none' stroke='#fff' stroke-width='2.4' stroke-linecap='round' stroke-linejoin='round'><path d='${body}'/><path d='${outline}'/></g>`
    + `<path d='${body}' fill='#000'/>`
    + `<path d='${outline}' fill='none' stroke='#000' stroke-width='1' stroke-linecap='round' stroke-linejoin='round'/>`
    + `</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 3 21, crosshair`;
})();

function transformHandles(m: AffineMatrix): Point[] {
  const [p0, p1, p2, p3] = affineCorners(m);
  const mid = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  return [p0, p1, p2, p3, mid(p0, p1), mid(p1, p2), mid(p2, p3), mid(p3, p0)];
}

function transformCenter(m: AffineMatrix): Point {
  return { x: m.e + (m.a + m.c) / 2, y: m.f + (m.b + m.d) / 2 };
}

function hitTransform(m: AffineMatrix, wx: number, wy: number, scale: number): number | 'move' | 'rotate' | null {
  const threshold = HANDLE_HIT_PX / scale;
  const handles = transformHandles(m);
  for (let i = 0; i < handles.length; i++) {
    if (Math.hypot(handles[i].x - wx, handles[i].y - wy) <= threshold) return i;
  }
  const det = m.a * m.d - m.b * m.c;
  if (Math.abs(det) > 1e-9) {
    const dx = wx - m.e;
    const dy = wy - m.f;
    const u = (m.d * dx - m.c * dy) / det;
    const v = (-m.b * dx + m.a * dy) / det;
    if (u >= 0 && u <= 1 && v >= 0 && v <= 1) return 'move';
  }
  const corners = affineCorners(m);
  const minX = Math.min(...corners.map((p) => p.x));
  const maxX = Math.max(...corners.map((p) => p.x));
  const minY = Math.min(...corners.map((p) => p.y));
  const maxY = Math.max(...corners.map((p) => p.y));
  const pad = 22 / scale;
  if (wx >= minX - pad && wx <= maxX + pad && wy >= minY - pad && wy <= maxY + pad) return 'rotate';
  return null;
}

function applyTransformDrag(
  start: AffineMatrix, handle: number | 'move',
  wx: number, wy: number, startWx: number, startWy: number, shift: boolean,
): AffineMatrix {
  let { a: ux, b: uy, c: vx, d: vy, e, f } = start;
  if (handle === 'move') {
    return { ...start, e: e + (wx - startWx), f: f + (wy - startWy) };
  }
  if (handle < 4) {
    const su = handle === 1 || handle === 2 ? 1 : 0;
    const sv = handle === 2 || handle === 3 ? 1 : 0;
    const fixedX = e + (1 - su) * ux + (1 - sv) * vx;
    const fixedY = f + (1 - su) * uy + (1 - sv) * vy;
    const sU = su ? -1 : 1;
    const sV = sv ? -1 : 1;
    const du = sU * ux; const dv = sU * uy;
    const eu = sV * vx; const ev = sV * vy;
    const dx = fixedX - wx;
    const dy = fixedY - wy;
    let nDu: number; let nDv: number; let nEu: number; let nEv: number;
    if (shift) {
      const len2u = du * du + dv * dv;
      const len2v = eu * eu + ev * ev;
      const ku = len2u > 1e-9 ? (dx * du + dy * dv) / len2u : 1;
      const kv = len2v > 1e-9 ? (dx * eu + dy * ev) / len2v : 1;
      nDu = du * ku; nDv = dv * ku; nEu = eu * kv; nEv = ev * kv;
    } else {
      const oldLen = Math.hypot(du + eu, dv + ev);
      const ratio = Math.max(0.02, oldLen > 1e-9 ? Math.hypot(dx, dy) / oldLen : 1);
      nDu = du * ratio; nDv = dv * ratio; nEu = eu * ratio; nEv = ev * ratio;
    }
    ux = sU * nDu; uy = sU * nDv; vx = sV * nEu; vy = sV * nEv;
    // 固定对角顶点，避免拖动控制点时整个变换框跟着平移
    e = fixedX - (1 - su) * ux - (1 - sv) * vx;
    f = fixedY - (1 - su) * uy - (1 - sv) * vy;
    return { a: ux, b: uy, c: vx, d: vy, e, f };
  }
  const isU = handle === 5 || handle === 7;
  const su = handle === 5 ? 1 : handle === 7 ? 0 : 0.5;
  const sv = handle === 6 ? 1 : handle === 4 ? 0 : 0.5;
  if (isU) {
    const fx = e + (1 - su) * ux + sv * vx;
    const fy = f + (1 - su) * uy + sv * vy;
    const nUx = su ? wx - fx : fx - wx;
    const nUy = su ? wy - fy : fy - wy;
    e = fx - (1 - su) * nUx - sv * vx;
    f = fy - (1 - su) * nUy - sv * vy;
    ux = nUx; uy = nUy;
  } else {
    const fx = e + su * ux + (1 - sv) * vx;
    const fy = f + su * uy + (1 - sv) * vy;
    const nVx = sv ? wx - fx : fx - wx;
    const nVy = sv ? wy - fy : fy - wy;
    e = fx - su * ux - (1 - sv) * nVx;
    f = fy - su * uy - (1 - sv) * nVy;
    vx = nVx; vy = nVy;
  }
  return { a: ux, b: uy, c: vx, d: vy, e, f };
}

function rotateMatrix(start: AffineMatrix, centerX: number, centerY: number, deltaRad: number): AffineMatrix {
  const cos = Math.cos(deltaRad);
  const sin = Math.sin(deltaRad);
  const rot = (x: number, y: number) => ({ x: x * cos - y * sin, y: x * sin + y * cos });
  const u = rot(start.a, start.b);
  const v = rot(start.c, start.d);
  const p = rot(start.e - centerX, start.f - centerY);
  return { a: u.x, b: u.y, c: v.x, d: v.y, e: centerX + p.x, f: centerY + p.y };
}

export function EditorPanel(props: EditorPanelProps) {
  const { doc, tool, foreground, activeLayerId, activeTileId, activeTileLayerId, renderTick, showGrid, brushSize, brushShape, tempSelect, tempPicker, canPaint, transform } = props;
  const theme = useTheme();
  const sc = useShortcuts();
  const key = (id: ShortcutId) => sc[id] ?? '未设置';
  const effectiveTool: EditorTool = tempSelect || tool === 'select' ? 'select'
    : tempPicker && tool === 'brush' ? 'picker'
      : tool;
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  const [view, setView] = useState<ViewTransform>({ scale: 2, offsetX: 80, offsetY: 80 });
  const [size, setSize] = useState({ width: 800, height: 600 });
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [hover, setHover] = useState<{ wx: number; wy: number; tile: TileInstance | null } | null>(null);
  const [marqueeDraft, setMarqueeDraft] = useState<SelectionRect | null>(null);
  const [marqueeMode, setMarqueeMode] = useState<SelectionMode>('replace');

  // Tile 单独编辑模式：可编辑范围为该 Tile 矩形（含越界部分），否则为画布 W×H
  const isoTile = activeTileOf(doc, props.isolatedTileId);
  /** 单独编辑时的当前图层：Tile 内部激活图层（D-031） */
  const isoLayer = isoTile
    ? (isoTile.layers.find((l) => l.id === activeTileLayerId) ?? isoTile.layers[isoTile.layers.length - 1])
    : undefined;
  const editBounds = isoTile
    ? { x0: isoTile.x, y0: isoTile.y, x1: isoTile.x + isoTile.width, y1: isoTile.y + isoTile.height }
    : { x0: 0, y0: 0, x1: doc.width, y1: doc.height };
  const inEditBounds = (wx: number, wy: number) => wx >= editBounds.x0 && wy >= editBounds.y0 && wx < editBounds.x1 && wy < editBounds.y1;
  /** 命中的 Tile：单独编辑模式下只认被编辑的 Tile */
  const tileAt = (wx: number, wy: number): TileInstance | undefined => (isoTile ? (inEditBounds(wx, wy) ? isoTile : undefined) : hitTile(doc, wx, wy));
  /** 框选矩形裁切到可编辑范围 */
  const marqueeRect = (ax: number, ay: number, bx: number, by: number): SelectionRect | null => {
    const r = selectionRectFromPoints(ax - editBounds.x0, ay - editBounds.y0, bx - editBounds.x0, by - editBounds.y0, editBounds.x1 - editBounds.x0, editBounds.y1 - editBounds.y0);
    return r && { ...r, x: r.x + editBounds.x0, y: r.y + editBounds.y0 };
  };

  // 进入单独编辑时视图适配该 Tile，退出时恢复进入前的视图
  const viewBeforeIsolationRef = useRef<ViewTransform | null>(null);
  useEffect(() => {
    if (isoTile) {
      if (!viewBeforeIsolationRef.current) viewBeforeIsolationRef.current = view;
      setView(fitRectView(isoTile.x, isoTile.y, isoTile.width, isoTile.height, size.width, size.height));
    } else if (viewBeforeIsolationRef.current) {
      setView(viewBeforeIsolationRef.current);
      viewBeforeIsolationRef.current = null;
    }
  }, [props.isolatedTileId]);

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

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      setView((v) => zoomAt(v, factor, e.clientX - rect.left, e.clientY - rect.top));
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, []);

  useEffect(() => {
    // 临时抓手按住键（D-033，默认空格）
    const down = (e: KeyboardEvent) => {
      const pan = getShortcuts()['hold.pan'];
      if (pan && holdBindingFromEvent(e) === pan && !isInput(e.target)) { e.preventDefault(); setSpaceHeld(true); }
    };
    const up = (e: KeyboardEvent) => {
      const pan = getShortcuts()['hold.pan'];
      if (pan && (holdBindingFromEvent(e) === pan || (isModifierName(pan) && !isModifierHeld(pan, e)))) setSpaceHeld(false);
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); };
  }, []);

  useEffect(() => { props.onViewChange(view); }, [view]);
  useEffect(() => {
    const tile = hover?.tile ?? null;
    props.onHoverInfo({
      worldX: hover ? Math.floor(hover.wx) : null,
      worldY: hover ? Math.floor(hover.wy) : null,
      pixelX: tile ? Math.floor(hover!.wx - tile.x) : null,
      pixelY: tile ? Math.floor(hover!.wy - tile.y) : null,
    });
  }, [hover]);

  useEffect(() => {
    const cmd = props.viewCommand;
    if (!cmd) return;
    setView((v) => {
      if (cmd.kind === 'in') return zoomAt(v, 1.25, size.width / 2, size.height / 2);
      if (cmd.kind === 'out') return zoomAt(v, 0.8, size.width / 2, size.height / 2);
      if (cmd.kind === 'fit') {
        return isoTile
          ? fitRectView(isoTile.x, isoTile.y, isoTile.width, isoTile.height, size.width, size.height)
          : fitView(Math.max(doc.width, doc.height), size.width, size.height);
      }
      return { scale: 1, offsetX: 40, offsetY: 40 };
    });
  }, [props.viewCommand?.seq]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(size.width * dpr);
    const h = Math.round(size.height * dpr);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.width, size.height);
    ctx.imageSmoothingEnabled = false;

    const ox = view.offsetX;
    const oy = view.offsetY;
    const s = view.scale;
    const cw = doc.width * s;
    const ch = doc.height * s;

    // 视口（画布以外区域）为纯色背景，来自主题 token canvas-bg
    ctx.fillStyle = theme['canvas-bg'];
    ctx.fillRect(0, 0, size.width, size.height);

    // 透明底棋盘格：铺满世界坐标矩形 [wx0, wx1) × [wy0, wy1)，透明像素透出棋盘格
    const fillChecker = (wx0: number, wy0: number, wx1: number, wy1: number) => {
      const left = Math.round(ox + wx0 * s);
      const top = Math.round(oy + wy0 * s);
      const right = Math.round(ox + wx1 * s);
      const bottom = Math.round(oy + wy1 * s);
      ctx.fillStyle = theme['checker-a'];
      ctx.fillRect(left, top, right - left, bottom - top);
      // 格线以文档坐标为基准（checkerSize 文档像素 × 缩放），与图层像素、网格线共用同一套坐标；
      // 屏幕边界统一取整避免缝隙，并裁切到矩形范围。步长不足 1 屏幕像素时无法分辨，退化为纯色底。
      const cs = props.checkerSize;
      const step = cs * s;
      if (step < 1) return;
      // 只遍历与视口相交的格子，平移出视口时不做无效循环
      const firstCx = Math.max(Math.floor(wx0 / cs), Math.floor(-ox / step));
      const firstCy = Math.max(Math.floor(wy0 / cs), Math.floor(-oy / step));
      const lastCx = Math.min(Math.ceil(wx1 / cs), Math.ceil((size.width - ox) / step));
      const lastCy = Math.min(Math.ceil(wy1 / cs), Math.ceil((size.height - oy) / step));
      ctx.fillStyle = theme['checker-b'];
      for (let cy = firstCy; cy < lastCy; cy++) {
        const y0 = Math.max(top, Math.round(oy + cy * step));
        const y1 = Math.min(bottom, Math.round(oy + (cy + 1) * step));
        if (y1 <= y0) continue;
        for (let cx = firstCx; cx < lastCx; cx++) {
          if ((((cx + cy) % 2) + 2) % 2 !== 0) continue;
          const x0 = Math.max(left, Math.round(ox + cx * step));
          const x1 = Math.min(right, Math.round(ox + (cx + 1) * step));
          if (x1 <= x0) continue;
          ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
        }
      }
    };
    fillChecker(0, 0, doc.width, doc.height);

    // 按图层列表栈序合成，严格裁切到画布 W×H
    const off = document.createElement('canvas');
    ctx.save();
    ctx.beginPath(); ctx.rect(ox, oy, cw, ch); ctx.clip();
    for (const layer of doc.layers) {
      if (!layer.visible) continue;
      if (transform?.replace && !transform.targetTile && transform.targetLayerId === layer.id) continue;
      ctx.globalAlpha = layer.opacity;
      if (layer.type === 'pixel') {
        const n = layer.resolutionScale || 1;
        ctx.imageSmoothingEnabled = isReferenceLayer(layer);
        ctx.drawImage(tileCanvas(off, layer.rgba, layer.width, layer.height), ox, oy, (layer.width / n) * s, (layer.height / n) * s);
        ctx.imageSmoothingEnabled = false;
      } else {
        for (const tile of layer.tiles) {
          if (isoTile && tile.id === isoTile.id) continue; // 单独编辑的 Tile 在淡化层之上单独绘制
          const pixels = compositeCanvas(tile);
          ctx.drawImage(
            tileCanvas(off, pixels, tile.width, tile.height),
            ox + tile.x * s, oy + tile.y * s, tile.width * s, tile.height * s,
          );
        }
      }
    }
    ctx.restore();
    ctx.globalAlpha = 1;

    // 画布级网格辅助线：绘制在所有图层之上（仅画布内）
    if (showGrid && props.gridSize > 0) {
      const step = props.gridSize * s;
      if (step >= 4) {
        ctx.save();
        ctx.beginPath(); ctx.rect(ox, oy, cw, ch); ctx.clip();
        ctx.strokeStyle = theme['grid-line'];
        ctx.lineWidth = 1;
        for (let x = ox; x <= ox + cw; x += step) {
          ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, oy); ctx.lineTo(Math.round(x) + 0.5, oy + ch); ctx.stroke();
        }
        for (let y = oy; y <= oy + ch; y += step) {
          ctx.beginPath(); ctx.moveTo(ox, Math.round(y) + 0.5); ctx.lineTo(ox + cw, Math.round(y) + 0.5); ctx.stroke();
        }
        ctx.restore();
      }
    }

    // 画布边框
    ctx.strokeStyle = theme['text-muted'];
    ctx.lineWidth = 1;
    ctx.strokeRect(ox + 0.5, oy + 0.5, cw - 1, ch - 1);

    // Tile 单独编辑模式（D-030）：父画布整体淡化，被编辑的 Tile 置顶完整显示（不按画布裁切，含越界部分）
    if (isoTile) {
      ctx.globalAlpha = ISOLATION_DIM_ALPHA;
      ctx.fillStyle = theme['canvas-bg'];
      ctx.fillRect(0, 0, size.width, size.height);
      ctx.globalAlpha = 1;
      const tx = ox + isoTile.x * s;
      const ty = oy + isoTile.y * s;
      const tw = isoTile.width * s;
      const th = isoTile.height * s;
      fillChecker(isoTile.x, isoTile.y, isoTile.x + isoTile.width, isoTile.y + isoTile.height);
      // 逐层绘制 Tile 内部图层；参考图按倍率缩放并平滑，只在单独编辑时可见（D-031）
      ctx.save();
      ctx.beginPath(); ctx.rect(tx, ty, tw, th); ctx.clip();
      for (const layer of isoTile.layers) {
        if (!layer.visible) continue;
        if (transform?.replace && transform.targetTile?.layerId === layer.id) continue;
        const n = layer.resolutionScale || 1;
        ctx.globalAlpha = layer.opacity;
        ctx.imageSmoothingEnabled = isReferenceLayer(layer);
        ctx.drawImage(tileCanvas(off, layer.rgba, layer.width, layer.height), tx, ty, (layer.width / n) * s, (layer.height / n) * s);
      }
      ctx.restore();
      ctx.globalAlpha = 1;
      ctx.imageSmoothingEnabled = false;
      const step = props.gridSize * s;
      if (showGrid && props.gridSize > 0 && step >= 4) {
        ctx.strokeStyle = theme['grid-line'];
        ctx.lineWidth = 1;
        for (let x = tx + step; x < tx + tw; x += step) {
          ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, ty); ctx.lineTo(Math.round(x) + 0.5, ty + th); ctx.stroke();
        }
        for (let y = ty + step; y < ty + th; y += step) {
          ctx.beginPath(); ctx.moveTo(tx, Math.round(y) + 0.5); ctx.lineTo(tx + tw, Math.round(y) + 0.5); ctx.stroke();
        }
      }
      ctx.strokeStyle = theme['accent'];
      ctx.lineWidth = 2;
      ctx.strokeRect(tx - 1, ty - 1, tw + 2, th + 2);
    }

    // 悬浮像素（D-032）：置顶绘制在偏移后的位置，裁切到可编辑范围
    const fl = props.floating;
    if (fl && fl.docId === doc.id) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(ox + editBounds.x0 * s, oy + editBounds.y0 * s, (editBounds.x1 - editBounds.x0) * s, (editBounds.y1 - editBounds.y0) * s);
      ctx.clip();
      ctx.imageSmoothingEnabled = fl.smooth;
      ctx.drawImage(
        tileCanvas(off, fl.rgba, fl.bw * fl.scale, fl.bh * fl.scale),
        ox + (fl.bx + fl.dx) * s, oy + (fl.by + fl.dy) * s, fl.bw * s, fl.bh * s,
      );
      ctx.restore();
      ctx.imageSmoothingEnabled = false;
    }

    // 自由变换实时预览与 PS 风格 8 手柄定界框
    if (transform) {
      const t = transform;
      const m = t.matrix;
      const srcCanvas = tileCanvas(document.createElement('canvas'), t.source.rgba, t.source.width, t.source.height);
      ctx.save();
      // 变换过程中不按画布裁切，仅 Enter 提交时由目标缓冲裁切
      ctx.globalAlpha = 0.9;
      ctx.imageSmoothingEnabled = t.sampling === 'smooth';
      ctx.setTransform(
        (dpr * s * m.a) / t.source.width, (dpr * s * m.b) / t.source.width,
        (dpr * s * m.c) / t.source.height, (dpr * s * m.d) / t.source.height,
        dpr * (ox + m.e * s), dpr * (oy + m.f * s),
      );
      ctx.drawImage(srcCanvas, 0, 0);
      ctx.restore();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const toScreen = (p: Point): Point => ({ x: ox + p.x * s, y: oy + p.y * s });
      const corners = affineCorners(m).map(toScreen);
      const handles = transformHandles(m).map(toScreen);
      const center = toScreen(transformCenter(m));
      ctx.save();
      ctx.strokeStyle = theme['transform-box'];
      ctx.lineWidth = 1.25;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      ctx.moveTo(corners[0].x, corners[0].y);
      for (let i = 1; i < 4; i++) ctx.lineTo(corners[i].x, corners[i].y);
      ctx.closePath();
      ctx.stroke();
      ctx.setLineDash([]);
      for (const h of handles) {
        ctx.fillStyle = theme['transform-handle-fill'];
        ctx.strokeStyle = theme['transform-handle-border'];
        ctx.lineWidth = 1;
        ctx.fillRect(h.x - 4.5, h.y - 4.5, 9, 9);
        ctx.strokeRect(h.x - 4.5, h.y - 4.5, 9, 9);
      }
      ctx.strokeStyle = theme['transform-box'];
      ctx.beginPath();
      ctx.moveTo(center.x - 5, center.y); ctx.lineTo(center.x + 5, center.y);
      ctx.moveTo(center.x, center.y - 5); ctx.lineTo(center.x, center.y + 5);
      ctx.stroke();
      ctx.restore();
    }

    // Tile 实例高亮与像素网格（仅主画布裁切范围内可见）
    const activeTile = isoTile ? undefined : activeTileOf(doc, activeTileId);
    if (activeTile) {
      const tx = ox + activeTile.x * s;
      const ty = oy + activeTile.y * s;
      ctx.strokeStyle = activeTile.id === activeTileId ? theme['accent'] : theme['select'];
      ctx.lineWidth = activeTile.id === activeTileId ? 2 : 1;
      ctx.strokeRect(tx + 0.5, ty + 0.5, activeTile.width * s - 1, activeTile.height * s - 1);
      if (activeTile.id === activeTileId && s >= 6 && showGrid) {
        const step = props.gridSize > 0 ? props.gridSize * s : s;
        ctx.strokeStyle = theme['grid-line'];
        ctx.lineWidth = 1;
        ctx.save();
        ctx.beginPath(); ctx.rect(ox, oy, cw, ch); ctx.clip();
        for (let x = tx + step; x < tx + activeTile.width * s; x += step) {
          ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, ty); ctx.lineTo(Math.round(x) + 0.5, ty + activeTile.height * s); ctx.stroke();
        }
        for (let y = ty + step; y < ty + activeTile.height * s; y += step) {
          ctx.beginPath(); ctx.moveTo(tx, Math.round(y) + 0.5); ctx.lineTo(tx + activeTile.width * s, Math.round(y) + 0.5); ctx.stroke();
        }
        ctx.restore();
      }
    }

    // 悬停像素框（世界坐标，裁切到可编辑范围）
    const activeLayer = doc.layers.find((l) => l.id === activeLayerId);
    if (hover && (isoTile || activeLayer?.visible) && canPaint && !transform
      && effectiveTool !== 'hand' && effectiveTool !== 'select'
      && effectiveTool !== 'marquee' && effectiveTool !== 'bucket'
      && inEditBounds(hover.wx, hover.wy)) {
      const tile = isoTile ? isoTile : null;
      if ((!isoTile && activeLayer?.type === 'pixel') || tile) {
        const cx = Math.floor(hover.wx);
        const cy = Math.floor(hover.wy);
        // 只描外轮廓，使用前景色（不透明），避免白色画布上看不见半透明白色描边
        const edges = brushOutlineEdges(brushShape, brushSize, (dx, dy) => {
          const wx = cx + dx;
          const wy = cy + dy;
          if (!inEditBounds(wx, wy)) return false;
          return !props.selection.length || inSelection(props.selection, wx, wy);
        });
        ctx.strokeStyle = `rgb(${foreground[0]}, ${foreground[1]}, ${foreground[2]})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (const e of edges) {
          ctx.moveTo(ox + (cx + e.x1) * s + 0.5, oy + (cy + e.y1) * s + 0.5);
          ctx.lineTo(ox + (cx + e.x2) * s + 0.5, oy + (cy + e.y2) * s + 0.5);
        }
        ctx.stroke();
      }
    }
  }, [doc, effectiveTool, foreground, activeLayerId, activeTileId, activeTileLayerId, view, size, renderTick, hover, showGrid, brushSize, brushShape, canPaint, transform, props.checkerSize, props.gridSize, props.selection, props.isolatedTileId, props.floating, theme]);

  function localPoint(e: React.MouseEvent<HTMLCanvasElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    return { sx: e.clientX - rect.left, sy: e.clientY - rect.top };
  }

  /** 绘制目标：单独编辑模式为被编辑 Tile 的内部图层；主画布只允许普通像素图层（D-034） */
  function strokeTargetAt(hit: TileInstance | undefined): StrokeTarget | null {
    if (isoTile) {
      if (!canPaint || hit?.id !== isoTile.id || !isoLayer || !isoLayer.visible || isReferenceLayer(isoLayer)) return null;
      return { kind: 'tile', tileId: isoTile.id, layerId: isoLayer.id };
    }
    const active: CanvasLayer | undefined = doc.layers.find((l) => l.id === activeLayerId);
    if (!active || !active.visible || !canPaint) return null;
    // 主画布激活 Tile 图层时不写 Tile 内部像素：需双击进入单独编辑模式
    return active.type === 'pixel' && !isReferenceLayer(active) ? { kind: 'canvas', layerId: active.id } : null;
  }

  /** 读取当前激活图层在画布世界坐标处的真实 RGBA（含 alpha），供吸管点击与悬停预览共用 */
  function pickCanvasColor(wx: number, wy: number, hit: TileInstance | undefined): RGBA | null {
    if (!inEditBounds(wx, wy)) return null;
    const target = strokeTargetAt(hit);
    if (!target) return null;
    const tileForTarget = target.kind === 'tile' ? activeTileOf(doc, target.tileId) : undefined;
    const px = tileForTarget ? Math.floor(wx - tileForTarget.x) : Math.floor(wx);
    const py = tileForTarget ? Math.floor(wy - tileForTarget.y) : Math.floor(wy);
    const layer = target.kind === 'tile'
      ? findLayerById(tileForTarget?.layers ?? [], target.layerId)
      : doc.layers.find((l): l is PixelLayer => l.id === target.layerId);
    return layer ? readPixel(layer, px, py) : null;
  }

  function handleContextMenu(e: React.MouseEvent<HTMLCanvasElement>) {
    e.preventDefault();
    // 画笔 / 油漆桶 / 吸管的右键用于背景色，此时不再弹出 Tile 上下文菜单
    if (usesColorButtons(effectiveTool) && canPaint && !transform && !spaceHeld) return;
    const { sx, sy } = localPoint(e);
    const { x: wx, y: wy } = screenToWorld(view, sx, sy);
    const hit = tileAt(wx, wy);
    if (!hit) return;
    propsRef.current.onSelectTile(hit.id);
    propsRef.current.onOpenTileContextMenu(hit.id, e.clientX, e.clientY);
  }

  /** 双击：主画布上双击 Tile 进入单独编辑（任意工具，D-034）；单独编辑时双击 Tile 画布以外返回父画布 */
  function handleDoubleClick(e: React.MouseEvent<HTMLCanvasElement>) {
    if (transform || spaceHeld || e.button !== 0) return;
    const { sx, sy } = localPoint(e);
    const { x: wx, y: wy } = screenToWorld(view, sx, sy);
    if (isoTile) {
      if (!inEditBounds(wx, wy)) propsRef.current.onExitTileIsolation();
      return;
    }
    const hit = hitTile(doc, wx, wy);
    if (hit) propsRef.current.onEnterTileIsolation(hit.id);
  }

  function handlePointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    const { sx, sy } = localPoint(e);
    const { x: wx, y: wy } = screenToWorld(view, sx, sy);
    const hit = tileAt(wx, wy);
    const p = propsRef.current;

    if (e.button === 1 || tool === 'hand' || spaceHeld) {
      dragRef.current = { kind: 'pan', startX: sx, startY: sy, originX: view.offsetX, originY: view.offsetY };
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
      return;
    }
    // 取色 / 绘色工具（画笔、油漆桶、吸管）统一：左键前景色、右键背景色；其余工具右键沿用原有行为
    const backgroundStroke = e.button === 2 && usesColorButtons(effectiveTool) && canPaint && !transform;
    if (e.button !== 0 && !backgroundStroke) return;
    const colorSource: StrokeColorSource = backgroundStroke ? 'background' : 'foreground';

    if (transform) {
      const part = hitTransform(transform.matrix, wx, wy, view.scale);
      if (part !== null) {
        if (part === 'rotate') {
          const c = transformCenter(transform.matrix);
          dragRef.current = {
            kind: 'transform-rotate', centerX: c.x, centerY: c.y,
            startAngle: Math.atan2(wy - c.y, wx - c.x), startMatrix: transform.matrix,
          };
        } else {
          dragRef.current = { kind: 'transform', handle: part, startWx: wx, startWy: wy, startMatrix: transform.matrix };
        }
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
      }
      return;
    }

    if (effectiveTool === 'select') {
      // Alt 拖动复制（D-032）：命中选区时复制选区像素为悬浮像素；已有悬浮像素时直接拖动它
      const duplicate = isModifierHeld(sc['mod.duplicate'], e);
      const insideSelection = props.selection.length > 0 && inSelection(props.selection, Math.floor(wx), Math.floor(wy));
      if (insideSelection && (duplicate || props.floating)) {
        const base = duplicate ? null : props.floating;
        if (duplicate && !p.onBeginFloatingCopy()) return;
        dragRef.current = { kind: 'float', startWx: wx, startWy: wy, baseDx: base?.dx ?? 0, baseDy: base?.dy ?? 0 };
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
        return;
      }
      // 单独编辑模式下 Tile 即画布：不移动 Tile、不选中其他 Tile；Tile 内参考图可平移（D-019 / D-031）
      if (isoTile) {
        if (isoLayer && isReferenceLayer(isoLayer)) {
          p.onMoveLayerStart();
          dragRef.current = {
            kind: 'move-layer', layerId: isoLayer.id, tileId: isoTile.id, scale: isoLayer.resolutionScale,
            startWx: wx, startWy: wy, appliedDx: 0, appliedDy: 0,
          };
          try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
        }
        return;
      }
      const active = doc.layers.find((l) => l.id === activeLayerId);
      if (active?.type === 'pixel' && active.role === 'reference') {
        p.onMoveLayerStart();
        dragRef.current = {
          kind: 'move-layer', layerId: active.id, scale: active.resolutionScale,
          startWx: wx, startWy: wy, appliedDx: 0, appliedDy: 0,
        };
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
        return;
      }
      if (hit && duplicate) {
        // Alt 拖动 Tile：原位复制出新 Tile（新 ID）后拖动副本，原 Tile 不动
        const copyId = p.onDuplicateTileForDrag(hit.id);
        if (!copyId) return;
        dragRef.current = { kind: 'move', tileId: copyId, offsetX: wx - hit.x, offsetY: wy - hit.y };
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
        return;
      }
      if (hit) {
        p.onSelectTile(hit.id);
        p.onMoveTileStart();
        dragRef.current = { kind: 'move', tileId: hit.id, offsetX: wx - hit.x, offsetY: wy - hit.y };
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
      } else {
        p.onSelectTile(null);
      }
      return;
    }

    if (effectiveTool === 'marquee') {
      const mode = isModifierHeld(sc['mod.selectAdd'], e) ? 'add' : isModifierHeld(sc['mod.selectSubtract'], e) ? 'subtract' : p.selectionMode;
      dragRef.current = {
        kind: 'marquee', startWx: wx, startWy: wy, startSx: sx, startSy: sy,
        mode,
        moved: false,
      };
      setMarqueeMode(mode);
      setMarqueeDraft(null);
      // 新选区模式：按下左键即清除旧选区，不必等拖动结束
      if (mode === 'replace') p.onSelectionChange(null, 'replace');
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
      return;
    }

    if (!canPaint) return;

    // 可编辑范围内绘制（画布 W×H，单独编辑时为 Tile 矩形）；目标由当前唯一激活图层决定
    if (!inEditBounds(wx, wy)) return;
    if (effectiveTool === 'picker') {
      const picked = pickCanvasColor(wx, wy, hit);
      if (picked) p.onPickColor([picked[0], picked[1], picked[2], picked[3]], colorSource);
      return;
    }
    const target = strokeTargetAt(hit);
    if (!target) {
      // 主画布激活 Tile 图层时，写入类工具给出明确提示（D-034）
      if (!isoTile && doc.layers.find((l) => l.id === activeLayerId)?.type === 'tile'
        && (effectiveTool === 'brush' || effectiveTool === 'eraser' || effectiveTool === 'bucket')) {
        p.onStatus(TILE_DIRECT_WRITE_NOTICE);
      }
      return;
    }
    const tileForTarget = target.kind === 'tile' ? activeTileOf(doc, target.tileId) : undefined;
    const px = tileForTarget ? Math.floor(wx - tileForTarget.x) : Math.floor(wx);
    const py = tileForTarget ? Math.floor(wy - tileForTarget.y) : Math.floor(wy);
    if (effectiveTool === 'bucket') {
      if (px < 0 || py < 0 || px >= (tileForTarget?.width ?? doc.width) || py >= (tileForTarget?.height ?? doc.height)) return;
      p.onBucketFill(target, px, py, colorSource);
      return;
    }
    p.onStrokeStart(colorSource);
    dragRef.current = { kind: 'stroke', target, lastX: px, lastY: py };
    p.onStrokeMove(target, px, py);
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
  }

  function handlePointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const { sx, sy } = localPoint(e);
    const { x: wx, y: wy } = screenToWorld(view, sx, sy);
    const hit = tileAt(wx, wy) ?? null;
    setHover({ wx, wy, tile: hit });

    const drag = dragRef.current;
    if (!drag) return;
    const p = propsRef.current;
    if (drag.kind === 'pan') {
      setView((v) => ({ ...v, offsetX: drag.originX + sx - drag.startX, offsetY: drag.originY + sy - drag.startY }));
    } else if (drag.kind === 'float') {
      p.onMoveFloating(drag.baseDx + Math.round(wx - drag.startWx), drag.baseDy + Math.round(wy - drag.startWy));
    } else if (drag.kind === 'move') {
      p.onMoveTile(drag.tileId, Math.round(wx - drag.offsetX), Math.round(wy - drag.offsetY));
    } else if (drag.kind === 'move-layer') {
      const targetDx = Math.round((wx - drag.startWx) * drag.scale);
      const targetDy = Math.round((wy - drag.startWy) * drag.scale);
      const dx = targetDx - drag.appliedDx;
      const dy = targetDy - drag.appliedDy;
      if (dx !== 0 || dy !== 0) {
        p.onMoveLayerPixels(drag.layerId, dx, dy, drag.tileId);
        drag.appliedDx = targetDx;
        drag.appliedDy = targetDy;
      }
    } else if (drag.kind === 'transform') {
      p.onTransformMatrixChange(applyTransformDrag(drag.startMatrix, drag.handle, wx, wy, drag.startWx, drag.startWy, isModifierHeld(sc['mod.transformConstrain'], e)));
    } else if (drag.kind === 'transform-rotate') {
      let delta = Math.atan2(wy - drag.centerY, wx - drag.centerX) - drag.startAngle;
      if (isModifierHeld(sc['mod.transformConstrain'], e)) delta = Math.round(delta / (Math.PI / 12)) * (Math.PI / 12);
      p.onTransformMatrixChange(rotateMatrix(drag.startMatrix, drag.centerX, drag.centerY, delta));
    } else if (drag.kind === 'marquee') {
      if (!drag.moved && (Math.abs(sx - drag.startSx) > 1 || Math.abs(sy - drag.startSy) > 1)) drag.moved = true;
      setMarqueeDraft(drag.moved ? marqueeRect(drag.startWx, drag.startWy, wx, wy) : null);
    } else if (drag.kind === 'stroke') {
      const tile = drag.target.kind === 'tile' ? activeTileOf(doc, drag.target.tileId) : undefined;
      const x1 = Math.floor(wx - (tile?.x ?? 0));
      const y1 = Math.floor(wy - (tile?.y ?? 0));
      let x0 = drag.lastX;
      let y0 = drag.lastY;
      const dx = Math.abs(x1 - x0);
      const dy = Math.abs(y1 - y0);
      const sxStep = x0 < x1 ? 1 : -1;
      const syStep = y0 < y1 ? 1 : -1;
      let err = dx - dy;
      for (;;) {
        p.onStrokeMove(drag.target, x0, y0);
        if (x0 === x1 && y0 === y1) break;
        const e2 = 2 * err;
        if (e2 > -dy) { err -= dy; x0 += sxStep; }
        if (e2 < dx) { err += dx; y0 += syStep; }
      }
      drag.lastX = x1;
      drag.lastY = y1;
    }
  }

  function handlePointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    if (drag.kind === 'marquee') {
      const { sx, sy } = localPoint(e);
      const { x: wx, y: wy } = screenToWorld(view, sx, sy);
      // 未拖动（允许 1px 抖动）视为点击：不框选；replace 模式按既有约定取消选择
      const moved = drag.moved || Math.abs(sx - drag.startSx) > 1 || Math.abs(sy - drag.startSy) > 1;
      propsRef.current.onSelectionChange(
        moved ? marqueeRect(drag.startWx, drag.startWy, wx, wy) : null,
        drag.mode,
      );
      setMarqueeDraft(null);
    } else if (drag.kind === 'move') propsRef.current.onMoveTileEnd();
    else if (drag.kind === 'move-layer') propsRef.current.onMoveLayerEnd();
    else if (drag.kind === 'stroke') propsRef.current.onStrokeEnd();
    dragRef.current = null;
    try { if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* 忽略 */ }
  }

  // 选区只显示并集的外轮廓（含孔洞边界）；拖动预览按当前模式提前算出结果
  const outlinePath = useMemo(() => {
    let rects = props.selection;
    if (marqueeDraft) {
      if (marqueeMode === 'add') rects = addSelectionRect(rects, marqueeDraft);
      else if (marqueeMode === 'subtract') rects = subtractSelectionRect(rects, marqueeDraft);
      else if (marqueeMode === 'intersect') rects = intersectSelectionRect(rects, marqueeDraft);
      else rects = [marqueeDraft];
    }
    return selectionOutlinePath(rects);
  }, [props.selection, marqueeDraft, marqueeMode]);
  // 1px 描边落在物理像素中心，避免半像素抗锯齿把蚂蚁线冲淡成灰线
  const selectionTransform = `translate(${Math.round(view.offsetX) + 0.5} ${Math.round(view.offsetY) + 0.5}) scale(${view.scale})`;

  const cursor = transform
    ? (dragRef.current?.kind === 'transform-rotate' ? 'grabbing' : 'move')
    : spaceHeld || tool === 'hand'
      ? (dragRef.current?.kind === 'pan' ? 'grabbing' : 'grab')
      : effectiveTool === 'select'
        ? (dragRef.current?.kind === 'move' || dragRef.current?.kind === 'move-layer' || dragRef.current?.kind === 'float' ? 'move' : 'default')
        : effectiveTool === 'marquee' || effectiveTool === 'bucket' ? 'crosshair'
          : !canPaint ? 'not-allowed'
            : effectiveTool === 'picker' ? PICKER_CURSOR : 'crosshair';

  return (
    <div className="editor-stage">
      <div className="stage-corner" />
      <Ruler orientation="horizontal" view={view} length={size.width} />
      <Ruler orientation="vertical" view={view} length={size.height} />
      <div ref={containerRef} className="editor-viewport checkerboard">
        <canvas
          ref={canvasRef}
          className="editor-canvas"
          style={{ cursor }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onContextMenu={handleContextMenu}
          onDoubleClick={handleDoubleClick}
          onPointerLeave={() => setHover(null)}
        />
        {isoTile && (
          <div className="isolation-bar">
            <span className="isolation-bar-title">单独编辑 Tile：<strong>{isoTile.name}</strong></span>
            <span className="mono isolation-bar-size">{isoTile.width}×{isoTile.height}</span>
            <button type="button" onClick={props.onExitTileIsolation} title={`返回父画布（${key('edit.escape')}）`}>返回父画布</button>
          </div>
        )}
        {outlinePath && (
          <svg className="selection-outline" aria-hidden="true">
            <path className="selection-outline-dark" d={outlinePath} transform={selectionTransform} vectorEffect="non-scaling-stroke" shapeRendering="crispEdges" />
            <path className="selection-outline-light" d={outlinePath} transform={selectionTransform} vectorEffect="non-scaling-stroke" shapeRendering="crispEdges" />
          </svg>
        )}
        <div className="viewport-hint">
          {transform ? `自由变换：拖动 8 手柄缩放 · 框外旋转 · 框内移动 · ${key('mod.transformConstrain')} 切换比例/15° · ${key('transform.commit')} 提交 · ${key('transform.cancel')} 取消 · `
            : tempSelect ? `${key('hold.tempSelect')} 临时选择/移动 · `
              : effectiveTool === 'picker' && tool === 'brush' ? `${key('hold.tempPicker')} 临时吸管 · ` : ''}
          {props.floating ? `悬浮像素：拖动调整 · 取消选择或切换工具时写入 · ${key('edit.deletePixels')} 丢弃 · ` : ''}
          {props.selection.length ? `仅选区内像素可编辑 · ${key('edit.deselect')} / ${key('edit.escape')} 取消选择 · ` : ''}
          {isoTile ? `Tile 单独编辑 · 双击 Tile 外或 ${key('edit.escape')} 返回父画布 · ` : ''}
          当前图层：{(isoTile ? isoLayer?.name : doc.layers.find((l) => l.id === activeLayerId)?.name) ?? '—'} · 滚轮缩放 · {key('hold.pan')}/中键平移
        </div>
      </div>
    </div>
  );
}
