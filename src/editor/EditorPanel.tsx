import { useEffect, useMemo, useRef, useState } from 'react';
import { selectTileRect, affineCorners, brushMask, clipSelection, combineSelection, compositeCanvas, compositeCanvasDocument, getTileById, wrapPixel, cutTransformSource, hitTile, inSelection, isReferenceLayer, sampleCanvasColor, blendLayer, selectionRectFromPoints, transformSelection, writeTransformResult } from '../model/document';
import type { AffineMatrix, BrushShape, CanvasDocument, CanvasLayer, EditorTool, FloatingPixels, Id, PixelLayer, RGBA, SelectionMask, SelectionMode, SelectionRect, TileInstance, TransformSession, ViewTransform } from '../types';
import { getShortcuts, isModifierHeld, useShortcuts, type ShortcutId } from '../ipc/shortcuts';
import { Ruler } from '../ui/Ruler';
import { TOOL_NAMES } from '../ui/ToolRail';
import { useTheme } from '../theme/store';
import { brushOutlineEdges, rectOutlinePath, screenToWorld, selectionOutlinePath, zoomAt } from './view';

export interface ViewCommand { kind: 'in' | 'out' | 'fit' | '100'; seq: number }
export interface HoverInfo { worldX: number | null; worldY: number | null; pixelX: number | null; pixelY: number | null }
export type StrokeTarget = { kind: 'tile'; tileId: Id; layerId: Id } | { kind: 'canvas'; layerId: Id };
/** 颜色来源：左键前景色、右键背景色（画笔、油漆桶、吸管通用）；画笔一笔内固定 */
export type StrokeColorSource = 'foreground' | 'background';

/** 上色工具（画笔 / 直线 / 油漆桶）按住 hold.tempPicker 可临时切换为吸管；橡皮只写透明像素，不需要取色 */
export function supportsTempPicker(tool: EditorTool): boolean {
  return tool === 'brush' || tool === 'line' || tool === 'bucket';
}

function sameStrokeTarget(a: StrokeTarget, b: StrokeTarget): boolean {
  return a.kind === b.kind && a.layerId === b.layerId && (a.kind !== 'tile' || (b.kind === 'tile' && a.tileId === b.tileId));
}

export interface EditorPanelProps {
  doc: CanvasDocument;
  /** 当前生效工具（含临时切换与自由变换，由主窗口统一计算） */
  effectiveTool: EditorTool;
  /** 触发临时切换的按键名；非临时态为 null */
  tempKey: string | null;
  /** 按住临时抓手键（自由变换中也保留平移光标反馈） */
  spaceHeld: boolean;
  foreground: RGBA;
  activeLayerId: Id | null;
  activeTileId: Id | null;
  activeTileLayerId: Id | null;
  renderTick: number;
  actualSize: boolean;
  repeat: boolean;
  neighbors: (Id | null)[] | null;
  onCloseActualSize: () => void;
  onToggleRepeat: () => void;
  hideReferences: boolean;
  peekReference: boolean;
  showGrid: boolean;
  brushSize: number;
  brushShape: BrushShape;
  /** 选区工具的当前模式；Shift / Alt 在落笔时临时覆盖为加选 / 减选 */
  selectionMode: SelectionMode;
  /** Tile 单独编辑模式（D-030）：只编辑该 Tile，父画布淡化为背景 */
  isolatedTileId: Id | null;
  onEnterTileIsolation: (tileId: Id) => void;
  onExitTileIsolation: () => void;
  /** 悬浮像素（D-032）：选择工具拖动 / Alt 拖动产生的选区像素，退出选区状态写入前单独绘制 */
  floating: FloatingPixels | null;
  /** 开始复制选区像素为悬浮像素，成功返回 true */
  onBeginFloatingCopy: () => boolean;
  /** 开始移动（剪切）选区像素为悬浮像素，成功返回 true */
  onBeginSelectionMove: () => boolean;
  onMoveFloating: (dx: number, dy: number) => void;
  /** Alt 拖动 Tile：原位复制出新 Tile 并返回其 ID */
  onDuplicateTileForDrag: (tileId: Id) => Id | null;
  canPaint: boolean;
  sampleAllLayers: boolean;
  transform: TransformSession | null;
  /** 当前画布的位图选区（世界像素坐标），null 表示无选区 */
  selection: SelectionMask | null;
  /** 透明底棋盘格单格边长（文档像素） */
  checkerSize: number;
  /** 网格辅助线间距（像素，0 关闭），全局设置 */
  gridSize: number;
  viewCommand?: ViewCommand;
  onSelectLayer: (id: Id) => void;
  onSelectTile: (id: Id | null, toggle?: boolean) => void;
  selectedIds: ReadonlySet<Id>;
  tileLayer?: import('../types').TileLayer;
  onMoveTile: (tileId: Id, x: number, y: number) => void;
  onMoveTileEnd: () => void;
  onMoveLayerStart: () => void;
  /** 平移参考图像素；tileId 非空时为 Tile 内部参考图（D-031） */
  onMoveLayerPixels: (layerId: Id, dx: number, dy: number, tileId?: Id) => void;
  onMoveLayerEnd: () => void;
  onOpenTileContextMenu: (tileId: Id, clientX: number, clientY: number) => void;
  onStrokeStart: (color: StrokeColorSource) => void;
  onStrokeMove: (target: StrokeTarget, x: number, y: number) => void;
  /** 直线预览 / 写入：在 onStrokeStart 与 onStrokeEnd 之间可反复调用，每次以落笔前像素为底重画整条直线 */
  onStrokeLine: (target: StrokeTarget, x0: number, y0: number, x1: number, y1: number) => void;
  onStrokeEnd: () => void;
  onSelectionChange: (rect: SelectionRect | null, mode: SelectionMode) => void;
  onBucketFill: (target: StrokeTarget, x: number, y: number, color: StrokeColorSource) => void;
  onPickColor: (color: RGBA, target: StrokeColorSource) => void;
  onStatus: (text: string) => void;
  onViewChange: (view: ViewTransform) => void;
  /** 视口尺寸与变换同步，供外部粘贴计算「视图中心」世界坐标 */
  onViewportChange?: (view: ViewTransform, width: number, height: number) => void;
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
  | { kind: 'line'; target: StrokeTarget; startX: number; startY: number; lastX: number; lastY: number }
  | { kind: 'float'; startWx: number; startWy: number; baseDx: number; baseDy: number }
  | { kind: 'marquee'; startWx: number; startWy: number; startSx: number; startSy: number; mode: SelectionMode; moved: boolean }
  | { kind: 'transform'; part: TransformPart; startWx: number; startWy: number; startMatrix: AffineMatrix }
  | { kind: 'transform-rotate'; centerX: number; centerY: number; startAngle: number; startMatrix: AffineMatrix };

/**
 * 自由变换命中部位（PS 语义，D-022）：框内移动；角锚点整体缩放；边锚点单轴缩放；
 * 边锚点外侧一圈斜切；其余框外区域（含角外侧）旋转。handle 序号见 HANDLE_UV。
 */
type TransformPart =
  | { kind: 'move' }
  | { kind: 'scale'; handle: number }
  | { kind: 'skew'; handle: number }
  | { kind: 'rotate' };

type Point = { x: number; y: number };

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

/** 锚点命中半径（屏幕像素） */
const HANDLE_HIT_PX = 12;
/** 边锚点外侧斜切区半径（屏幕像素）：锚点命中区以外、框外且离该边锚点最近时为斜切 */
const SKEW_HIT_PX = 30;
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

/** 8 个锚点在单位方形中的位置：0 左上 1 右上 2 右下 3 左下 4 上边 5 右边 6 下边 7 左边（与 transformHandles 一致） */
const HANDLE_UV: readonly [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1], [0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]];

function matrixPoint(m: AffineMatrix, u: number, v: number): Point {
  return { x: m.e + u * m.a + v * m.c, y: m.f + u * m.b + v * m.d };
}

/** 把世界向量按矩阵基向量 U=(a,b)、V=(c,d) 分解：D = ku·U + kv·V */
function decompose(m: AffineMatrix, dx: number, dy: number): { ku: number; kv: number } | null {
  const det = m.a * m.d - m.b * m.c;
  if (Math.abs(det) < 1e-9) return null;
  return { ku: (m.d * dx - m.c * dy) / det, kv: (-m.b * dx + m.a * dy) / det };
}

function hitTransform(m: AffineMatrix, wx: number, wy: number, scale: number): TransformPart {
  const handles = transformHandles(m);
  let nearest = 0;
  let nearestDist = Infinity;
  handles.forEach((h, i) => {
    const dist = Math.hypot(h.x - wx, h.y - wy);
    if (dist < nearestDist) { nearest = i; nearestDist = dist; }
  });
  if (nearestDist <= HANDLE_HIT_PX / scale) return { kind: 'scale', handle: nearest };
  const k = decompose(m, wx - m.e, wy - m.f);
  if (k && k.ku >= 0 && k.ku <= 1 && k.kv >= 0 && k.kv <= 1) return { kind: 'move' };
  // 框外：离边锚点最近且在斜切半径内为斜切，其余（角外侧及更远处）为旋转
  if (nearest >= 4 && nearestDist <= SKEW_HIT_PX / scale) return { kind: 'skew', handle: nearest };
  return { kind: 'rotate' };
}

/** 缩放系数下限，避免矩阵退化为 0 面积（保留符号以支持翻转） */
function clampFactor(k: number): number {
  return Math.abs(k) < 0.01 ? (k < 0 ? -0.01 : 0.01) : k;
}

/**
 * 锚点缩放：角锚点默认等比（toggle=Shift 切换为非等比），边锚点只缩放该轴（toggle 切换为等比）；
 * fromCenter=Alt 以中心为固定点，否则固定对角 / 对边。按矩阵基向量计算，旋转 / 斜切后的框同样适用。
 */
function scaleMatrix(start: AffineMatrix, handle: number, wx: number, wy: number, toggle: boolean, fromCenter: boolean): AffineMatrix {
  const [hu, hv] = HANDLE_UV[handle];
  const au = fromCenter ? 0.5 : 1 - hu;
  const av = fromCenter ? 0.5 : 1 - hv;
  const anchor = matrixPoint(start, au, av);
  const dx = wx - anchor.x;
  const dy = wy - anchor.y;
  const k = decompose(start, dx, dy);
  if (!k) return start;
  const su = hu - au;
  const sv = hv - av;
  let fu = 1;
  let fv = 1;
  if (handle < 4) {
    if (!toggle) {
      // 等比：指针位移投影到锚点对角线方向
      const hx = su * start.a + sv * start.c;
      const hy = su * start.b + sv * start.d;
      const len2 = hx * hx + hy * hy;
      fu = fv = len2 > 1e-9 ? (dx * hx + dy * hy) / len2 : 1;
    } else {
      fu = k.ku / su;
      fv = k.kv / sv;
    }
  } else if (su !== 0) {
    fu = k.ku / su;
    if (toggle) fv = Math.abs(fu);
  } else {
    fv = k.kv / sv;
    if (toggle) fu = Math.abs(fv);
  }
  fu = clampFactor(fu);
  fv = clampFactor(fv);
  const a = start.a * fu; const b = start.b * fu;
  const c = start.c * fv; const d = start.d * fv;
  return { a, b, c, d, e: anchor.x - au * a - av * c, f: anchor.y - au * b - av * d };
}

/**
 * 边锚点外侧斜切：拖动的边沿自身方向平移，对边固定；symmetric=Alt 时对边反向等量平移（以中心对称）。
 * 位移按指针位移在该边方向上的正交投影计算。
 */
function skewMatrix(start: AffineMatrix, handle: number, dx: number, dy: number, symmetric: boolean): AffineMatrix {
  const { a, b, c, d, e, f } = start;
  const k = symmetric ? 2 : 1;
  if (handle === 4 || handle === 6) {
    const len2 = a * a + b * b;
    if (len2 < 1e-9) return start;
    const s = (dx * a + dy * b) / len2;
    // 上边：v=0 处平移 s·U；下边：v=1 处平移 s·U
    if (handle === 4) {
      return { a, b, c: c - k * s * a, d: d - k * s * b, e: e + s * a, f: f + s * b };
    }
    return { a, b, c: c + k * s * a, d: d + k * s * b, e: symmetric ? e - s * a : e, f: symmetric ? f - s * b : f };
  }
  const len2 = c * c + d * d;
  if (len2 < 1e-9) return start;
  const s = (dx * c + dy * d) / len2;
  // 右边：u=1 处平移 s·V；左边：u=0 处平移 s·V
  if (handle === 5) {
    return { a: a + k * s * c, b: b + k * s * d, c, d, e: symmetric ? e - s * c : e, f: symmetric ? f - s * d : f };
  }
  return { a: a - k * s * c, b: b - k * s * d, c, d, e: e + s * c, f: f + s * d };
}

function applyTransformDrag(
  start: AffineMatrix, part: TransformPart,
  wx: number, wy: number, startWx: number, startWy: number, toggle: boolean, fromCenter: boolean,
): AffineMatrix {
  if (part.kind === 'move') return { ...start, e: start.e + (wx - startWx), f: start.f + (wy - startWy) };
  if (part.kind === 'scale') return scaleMatrix(start, part.handle, wx, wy, toggle, fromCenter);
  if (part.kind === 'skew') return skewMatrix(start, part.handle, wx - startWx, wy - startWy, fromCenter);
  return start;
}

// ---- 自由变换光标：SVG 自绘，按框的当前方向旋转（PS 风格）；同角度缓存 ----

const transformCursorCache = new Map<string, string>();

function arrowHead(tx: number, ty: number, dx: number, dy: number): string {
  const len = 4.2;
  const half = 3.1;
  const bx = tx - dx * len;
  const by = ty - dy * len;
  const r = (n: number) => n.toFixed(2);
  return `M${r(tx)} ${r(ty)}L${r(bx - dy * half)} ${r(by + dx * half)}L${r(bx + dy * half)} ${r(by - dx * half)}Z`;
}

const CURSOR_GLYPHS: Record<'resize' | 'rotate' | 'skew', { lines: string; heads: string; fallback: string }> = {
  // 双向箭头（基准方向沿 x 轴）
  resize: { lines: 'M7 12H17', heads: arrowHead(3, 12, -1, 0) + arrowHead(21, 12, 1, 0), fallback: 'ew-resize' },
  // 弧形双向箭头（基准为指针在中心右侧，弧向外凸）
  rotate: {
    lines: 'M10.2 5.2Q18.5 12 10.2 18.8',
    heads: arrowHead(7.6, 3.1, -0.77, -0.64) + arrowHead(7.6, 20.9, -0.77, 0.64),
    fallback: 'crosshair',
  },
  // 斜切：沿边方向的双向箭头 + 表示该边的短线（基准边沿 x 轴）
  skew: { lines: 'M7 9.5H17M6 15.5H18', heads: arrowHead(3, 9.5, -1, 0) + arrowHead(21, 9.5, 1, 0), fallback: 'ew-resize' },
};

function transformCursor(kind: 'resize' | 'rotate' | 'skew', angleRad: number): string {
  const deg = ((Math.round((angleRad * 180) / Math.PI) % 360) + 360) % 360;
  const key = `${kind}:${deg}`;
  const cached = transformCursorCache.get(key);
  if (cached) return cached;
  const g = CURSOR_GLYPHS[kind];
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'><g transform='rotate(${deg} 12 12)'>`
    + `<path d='${g.lines}' fill='none' stroke='#fff' stroke-width='3.6' stroke-linecap='round'/>`
    + `<path d='${g.heads}' fill='#fff' stroke='#fff' stroke-width='2.2' stroke-linejoin='round'/>`
    + `<path d='${g.lines}' fill='none' stroke='#000' stroke-width='1.4' stroke-linecap='round'/>`
    + `<path d='${g.heads}' fill='#000'/>`
    + `</g></svg>`;
  const css = `url("data:image/svg+xml,${encodeURIComponent(svg)}") 12 12, ${g.fallback}`;
  transformCursorCache.set(key, css);
  return css;
}

/** 部位对应的光标：缩放沿缩放方向，斜切沿边方向，旋转沿中心→指针方向 */
function cursorForTransformPart(m: AffineMatrix, part: TransformPart, wx: number, wy: number): string {
  if (part.kind === 'move') return 'move';
  const uAngle = Math.atan2(m.b, m.a);
  const vAngle = Math.atan2(m.d, m.c);
  if (part.kind === 'rotate') {
    const c = transformCenter(m);
    return transformCursor('rotate', Math.atan2(wy - c.y, wx - c.x));
  }
  if (part.kind === 'skew') return transformCursor('skew', part.handle === 4 || part.handle === 6 ? uAngle : vAngle);
  if (part.handle >= 4) return transformCursor('resize', part.handle === 5 || part.handle === 7 ? uAngle : vAngle);
  const c = transformCenter(m);
  const h = transformHandles(m)[part.handle];
  return transformCursor('resize', Math.atan2(h.y - c.y, h.x - c.x));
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
  const { doc, effectiveTool, tempKey, spaceHeld, foreground, activeLayerId, activeTileId, activeTileLayerId, renderTick, showGrid, brushSize, brushShape, canPaint, transform } = props;
  const theme = useTheme();
  const sc = useShortcuts();
  const key = (id: ShortcutId) => sc[id] ?? '未设置';
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  const [view, setView] = useState<ViewTransform>({ scale: 2, offsetX: 80, offsetY: 80 });
  const [size, setSize] = useState({ width: 800, height: 600 });
  const [hover, setHover] = useState<{ wx: number; wy: number; tile: TileInstance | null } | null>(null);
  const [marqueeDraft, setMarqueeDraft] = useState<SelectionRect | null>(null);
  /** 自由变换预览的剪切底图缓存（见 transformPreview）：按会话选区与目标层缓冲判定是否失效 */
  const cutPreviewRef = useRef<{ session: TransformSession['selection']; source: Uint8ClampedArray; rgba: Uint8ClampedArray } | null>(null);
  const [marqueeMode, setMarqueeMode] = useState<SelectionMode>('replace');
  /** 上一笔最后落点（目标层本地像素坐标）：画笔按住 mod.brushLine 点击时从这里拉直线（参考 Aseprite） */
  const lastPointRef = useRef<{ target: StrokeTarget; x: number; y: number } | null>(null);
  /** mod.brushLine 是否按下：用于画笔下显示「从上一笔拉直线」的引导线 */
  const [lineModHeld, setLineModHeld] = useState(false);

  // 切换画布：清掉进行中的拖动、框选草稿与变换预览缓存，避免旧画布的交互状态带到新画布
  useEffect(() => {
    dragRef.current = null;
    lastPointRef.current = null;
    setMarqueeDraft(null);
    cutPreviewRef.current = null;
  }, [doc.id]);
  // 变换会话结束（提交 / 取消 / 被边界清理）时，丢弃仍指向它的手柄拖动与预览缓存
  useEffect(() => {
    if (props.transform) return;
    if (dragRef.current?.kind === 'transform' || dragRef.current?.kind === 'transform-rotate') dragRef.current = null;
    cutPreviewRef.current = null;
  }, [props.transform]);

  // Tile 单独编辑模式：可编辑范围为该 Tile 矩形（含越界部分），否则为画布 W×H
  const isoTile = activeTileOf(doc, props.isolatedTileId);
  /** 单独编辑时的当前图层：Tile 内部激活图层（D-031） */
  const isoLayer = isoTile
    ? (isoTile.layers.find((l) => l.id === activeTileLayerId) ?? isoTile.layers[isoTile.layers.length - 1])
    : undefined;
  const editBounds = isoTile
    ? { x0: isoTile.x, y0: isoTile.y, x1: isoTile.x + isoTile.width, y1: isoTile.y + isoTile.height }
    : { x0: 0, y0: 0, x1: doc.width, y1: doc.height };
  const [showNeighbors, setShowNeighbors] = useState(true);
  useEffect(() => setShowNeighbors(true), [props.neighbors]);
  const context = showNeighbors && !props.repeat && isoTile ? props.neighbors : null;
  const frame = isoTile ?? doc;
  const expanded = props.repeat || !!context;
  const fitEditor = () => {
    const { width, height } = frame;
    const margin = expanded ? 1 : 0;
    return fitRectView(editBounds.x0 - margin * width, editBounds.y0 - margin * height,
      width * (1 + margin * 2), height * (1 + margin * 2), size.width, size.height);
  };
  const insideRepeat = (x: number, y: number) => props.repeat &&
    x >= editBounds.x0 - frame.width && x < editBounds.x1 + frame.width &&
    y >= editBounds.y0 - frame.height && y < editBounds.y1 + frame.height;
  const repeatTool = effectiveTool === 'brush' || effectiveTool === 'eraser' || effectiveTool === 'line';
  const previewRef = useRef<HTMLCanvasElement>(null);
  const composite = useMemo(() => {
    if (!props.actualSize && !props.repeat) return null;
    return tileCanvas(document.createElement('canvas'), isoTile ? compositeCanvas(isoTile) : compositeCanvasDocument(doc),
      frame.width, frame.height);
  }, [doc, isoTile, renderTick, props.actualSize, props.repeat]);
  useEffect(() => {
    const canvas = previewRef.current;
    if (!canvas || !composite) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = composite.width;
    canvas.height = composite.height;
    canvas.style.width = composite.width / dpr + 'px';
    canvas.style.height = composite.height / dpr + 'px';
    canvas.getContext('2d')?.drawImage(composite, 0, 0);
  }, [composite, props.actualSize, size]);
  const inEditBounds = (wx: number, wy: number) => wx >= editBounds.x0 && wy >= editBounds.y0 && wx < editBounds.x1 && wy < editBounds.y1;
  /** 选区变换期间：行军蚁跟随变换后的选区（旋转 / 斜切为精确形状）；undefined 表示不在选区变换中 */
  const transformedSelection = useMemo<SelectionMask | null | undefined>(() => {
    const t = props.transform;
    if (!t?.selection) return undefined;
    const moved = transformSelection(t.selection.mask, t.selection.bounds, t.matrix);
    return moved ? clipSelection(moved, editBounds.x0, editBounds.y0, editBounds.x1, editBounds.y1) : null;
  }, [props.transform, editBounds.x0, editBounds.y0, editBounds.x1, editBounds.y1]);
  /**
   * 自由变换实时预览：用与 Enter 提交相同的 cutTransformSource + writeTransformResult 得出目标层最终像素，
   * 变换过程中所见即提交结果。剪切底图只依赖会话选区与图层缓冲，缓存后逐帧只做栅格化。
   */
  const transformPreview = useMemo(() => {
    const t = props.transform;
    if (!t) return null;
    let base: PixelLayer | undefined;
    let originX = 0;
    let originY = 0;
    let matrix = t.matrix;
    if (t.targetTile) {
      const target = t.targetTile;
      const tile = activeTileOf(doc, target.tileId);
      if (!tile) return null;
      base = t.newLayer?.id === target.layerId ? t.newLayer : tile.layers.find((l) => l.id === target.layerId);
      originX = tile.x;
      originY = tile.y;
      matrix = { ...t.matrix, e: t.matrix.e - tile.x, f: t.matrix.f - tile.y };
    } else {
      base = t.newLayer?.id === t.targetLayerId
        ? t.newLayer
        : doc.layers.find((l): l is PixelLayer => l.type === 'pixel' && l.id === t.targetLayerId);
    }
    if (!base) return null;
    let cut = cutPreviewRef.current;
    if (!cut || cut.session !== t.selection || cut.source !== base.rgba) {
      const cutLayer = { ...base, rgba: new Uint8ClampedArray(base.rgba) };
      cutTransformSource(t, cutLayer, originX, originY);
      cut = { session: t.selection, source: base.rgba, rgba: cutLayer.rgba };
      cutPreviewRef.current = cut;
    }
    const layer: PixelLayer = { ...base, rgba: new Uint8ClampedArray(cut.rgba) };
    writeTransformResult(t, layer, matrix, originX, originY, transformedSelection ?? null, props.selection);
    return { layer, inTile: !!t.targetTile, isNew: base === t.newLayer };
  }, [props.transform, doc, renderTick, transformedSelection, props.selection]);
  /** 命中的 Tile：单独编辑模式下只认被编辑的 Tile */
  const tileAt = (wx: number, wy: number): TileInstance | undefined => (isoTile ? (inEditBounds(wx, wy) ? isoTile : undefined) : hitTile(doc, wx, wy));
  /** 框选矩形裁切到可编辑范围 */
  const marqueeRect = (ax: number, ay: number, bx: number, by: number): SelectionRect | null => {
    const r = selectionRectFromPoints(ax - editBounds.x0, ay - editBounds.y0, bx - editBounds.x0, by - editBounds.y0, editBounds.x1 - editBounds.x0, editBounds.y1 - editBounds.y0);
    return r && { ...r, x: r.x + editBounds.x0, y: r.y + editBounds.y0 };
  };

  // 进入单独编辑时视图适配该 Tile，退出时恢复进入前的视图
  const beforeRepeat = useRef<{ id: Id; view: ViewTransform } | null>(null);
  const viewBeforeIsolationRef = useRef<ViewTransform | null>(null);
  useEffect(() => {
    if (isoTile) {
      if (!viewBeforeIsolationRef.current) viewBeforeIsolationRef.current = beforeRepeat.current?.view ?? view;
      setView(fitEditor());
    } else if (viewBeforeIsolationRef.current) {
      setView(viewBeforeIsolationRef.current);
      viewBeforeIsolationRef.current = null;
    }
  }, [props.isolatedTileId]);

  useEffect(() => {
    lastPointRef.current = null;
    const previous = beforeRepeat.current;
    if (!isoTile && props.repeat && !previous) beforeRepeat.current = { id: doc.id, view };
    if (isoTile || props.repeat) setView(fitEditor());
    else if (previous?.id === doc.id) setView(previous.view);
    if (!props.repeat || isoTile) beforeRepeat.current = null;
  }, [props.repeat, context, doc.id, props.isolatedTileId]);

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
    // 画笔拉直线修饰键；临时抓手按住键已上提到主窗口统一计算（D-033）
    const update = (e: KeyboardEvent) => setLineModHeld(isModifierHeld(getShortcuts()['mod.brushLine'], e));
    const blur = () => setLineModHeld(false);
    window.addEventListener('keydown', update);
    window.addEventListener('keyup', update);
    window.addEventListener('blur', blur);
    return () => { window.removeEventListener('keydown', update); window.removeEventListener('keyup', update); window.removeEventListener('blur', blur); };
  }, []);

  useEffect(() => {
    props.onViewChange(view);
    props.onViewportChange?.(view, size.width, size.height);
  }, [view, size.width, size.height]);
  useEffect(() => {
    const tile = hover?.tile ?? null;
    if (hover && insideRepeat(hover.wx, hover.wy)) {
      const x = wrapPixel(Math.floor(hover.wx - editBounds.x0), frame.width);
      const y = wrapPixel(Math.floor(hover.wy - editBounds.y0), frame.height);
      props.onHoverInfo({ worldX: x + editBounds.x0, worldY: y + editBounds.y0, pixelX: x, pixelY: y });
      return;
    }
    props.onHoverInfo({
      worldX: hover ? Math.floor(hover.wx) : null,
      worldY: hover ? Math.floor(hover.wy) : null,
      pixelX: tile ? Math.floor(hover!.wx - tile.x) : null,
      pixelY: tile ? Math.floor(hover!.wy - tile.y) : null,
    });
  }, [hover, props.repeat, props.isolatedTileId]);

  useEffect(() => {
    const cmd = props.viewCommand;
    if (!cmd) return;
    setView((v) => {
      if (cmd.kind === 'in') return zoomAt(v, 1.25, size.width / 2, size.height / 2);
      if (cmd.kind === 'out') return zoomAt(v, 0.8, size.width / 2, size.height / 2);
      if (cmd.kind === 'fit') {
        return fitEditor();
      }
      return { scale: 1, offsetX: (size.width - frame.width) / 2 - editBounds.x0,
        offsetY: (size.height - frame.height) / 2 - editBounds.y0 };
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

    // 自由变换期间目标层改画实时预览的最终像素（新建的参考图层按提交时的位置置于栈底）
    const off = document.createElement('canvas');
    const pv = transformPreview;
    const drawPixelLayer = (layer: PixelLayer, x: number, y: number) => {
      const shown = pv && pv.layer.id === layer.id ? pv.layer : layer;
      if (props.peekReference && !isReferenceLayer(shown)) return;
      if (props.hideReferences && isReferenceLayer(shown)) return;
      const n = shown.resolutionScale || 1;
      ctx.globalAlpha = props.peekReference ? 1 : shown.opacity;
      ctx.imageSmoothingEnabled = isReferenceLayer(shown);
      ctx.drawImage(tileCanvas(off, shown.rgba, shown.width, shown.height), x, y, (shown.width / n) * s, (shown.height / n) * s);
      ctx.imageSmoothingEnabled = false;
    };

    const drawSurroundings = () => {
      if (!expanded || props.peekReference) return;
      ctx.save();
      ctx.globalAlpha = 1;
      ctx.imageSmoothingEnabled = false;
      const cache = new Map<Id, HTMLCanvasElement>();
      for (let i = 0; i < 9; i++) {
        if (i === 4) continue;
        const dx = i % 3 - 1, dy = Math.floor(i / 3) - 1;
        const diamond = context && doc.terrainSet.geometry === 'iso';
        const x = editBounds.x0 + (diamond ? (dx - dy) / 2 : dx) * frame.width;
        const y = editBounds.y0 + (diamond ? (dx + dy) / 2 : dy) * frame.height;
        if (!diamond) fillChecker(x, y, x + frame.width, y + frame.height);
        let image = props.repeat ? composite : null;
        const id = context?.[i];
        if (id) {
          const source = getTileById(doc, id);
          if (source && !cache.has(id)) cache.set(id, tileCanvas(document.createElement('canvas'),
            compositeCanvas(source), source.width, source.height));
          image = cache.get(id) ?? null;
        }
        if (image) ctx.drawImage(image, ox + x * s, oy + y * s, frame.width * s, frame.height * s);
      }
      ctx.restore();
    };
    if (!isoTile) drawSurroundings();

    // 按图层列表栈序合成，严格裁切到画布 W×H
    ctx.save();
    ctx.beginPath(); ctx.rect(ox, oy, cw, ch); ctx.clip();
    if (pv?.isNew && !pv.inTile && !props.peekReference) drawPixelLayer(pv.layer, ox, oy);
    for (const layer of doc.layers) {
      if (!layer.visible || (props.peekReference && (isoTile || !isReferenceLayer(layer)))) continue;
      ctx.globalAlpha = layer.opacity;
      if (layer.type === 'pixel') {
        drawPixelLayer(layer, ox, oy);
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
      drawSurroundings();
      const tx = ox + isoTile.x * s;
      const ty = oy + isoTile.y * s;
      const tw = isoTile.width * s;
      const th = isoTile.height * s;
      if (context && doc.terrainSet.geometry === 'iso') {
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(tx + tw / 2, ty); ctx.lineTo(tx + tw, ty + th / 2);
        ctx.lineTo(tx + tw / 2, ty + th); ctx.lineTo(tx, ty + th / 2); ctx.closePath(); ctx.clip();
      }
      fillChecker(isoTile.x, isoTile.y, isoTile.x + isoTile.width, isoTile.y + isoTile.height);
      if (context && doc.terrainSet.geometry === 'iso') ctx.restore();
      // 逐层绘制 Tile 内部图层；参考图按倍率缩放并平滑，只在单独编辑时可见（D-031）
      ctx.save();
      ctx.beginPath(); ctx.rect(tx, ty, tw, th); ctx.clip();
      if (pv?.isNew && pv.inTile && !props.peekReference) drawPixelLayer(pv.layer, tx, ty);
      for (const layer of isoTile.layers) {
        if (!layer.visible) continue;
        drawPixelLayer(layer, tx, ty);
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
      if (showGrid && doc.terrainSet.geometry === 'iso') {
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(tx + tw / 2, ty); ctx.lineTo(tx + tw, ty + th / 2);
        ctx.lineTo(tx + tw / 2, ty + th); ctx.lineTo(tx, ty + th / 2); ctx.closePath(); ctx.stroke();
      }
    }

    // 悬浮像素（D-032）：置顶绘制在偏移后的位置，裁切到可编辑范围
    const fl = props.peekReference ? null : props.floating;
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

    // PS 风格 8 手柄定界框（像素预览已在图层合成中按最终栅格化结果绘制）
    if (transform) {
      const m = transform.matrix;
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
    const tileLayer = props.tileLayer;
    const highlight = tileLayer && marqueeDraft
      ? new Set(selectTileRect(tileLayer, props.selectedIds, marqueeDraft, marqueeMode))
      : props.selectedIds;
    if (tileLayer?.visible) for (const activeTile of tileLayer.tiles) {
      if (!highlight.has(activeTile.id)) continue;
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

    // 画笔按住 mod.brushLine：按实际写入像素预览从上一笔落点到悬停像素的直线（同一目标层才显示；按下后由直线本身写入图层代替）
    const last = lastPointRef.current;
    if (effectiveTool === 'brush' && lineModHeld && hover && last && !dragRef.current && canPaint && !transform) {
      const target = strokeTargetAt(tileAt(hover.wx, hover.wy));
      if (target && sameStrokeTarget(target, last.target)) {
        const tile = target.kind === 'tile' ? activeTileOf(doc, target.tileId) : undefined;
        const tx = tile?.x ?? 0;
        const ty = tile?.y ?? 0;
        const ax = tx + last.x;
        const ay = ty + last.y;
        const bx = Math.floor(hover.wx);
        const by = Math.floor(hover.wy);
        const cells = brushMask(brushShape, brushSize);
        const r = brushSize;
        const left = Math.min(ax, bx) - r;
        const top = Math.min(ay, by) - r;
        const bw = Math.abs(bx - ax) + 2 * r + 1;
        const bh = Math.abs(by - ay) + 2 * r + 1;
        const buf = new Uint8ClampedArray(bw * bh * 4);
        const [cr, cg, cb, ca] = foreground;
        const plot = (x: number, y: number) => {
          for (const c of cells) {
            const wx = x + c.dx;
            const wy = y + c.dy;
            const i = ((wy - top) * bw + (wx - left)) * 4;
            if (buf[i + 3] || !inEditBounds(wx, wy)) continue;
            if (props.selection && !inSelection(props.selection, wx, wy)) continue;
            buf[i] = cr; buf[i + 1] = cg; buf[i + 2] = cb; buf[i + 3] = Math.max(ca, 1);
          }
        };
        const dx = Math.abs(bx - ax);
        const dy = Math.abs(by - ay);
        const sxStep = ax < bx ? 1 : -1;
        const syStep = ay < by ? 1 : -1;
        let err = dx - dy;
        let x = ax;
        let y = ay;
        for (;;) {
          plot(x, y);
          if (x === bx && y === by) break;
          const e2 = 2 * err;
          if (e2 > -dy) { err -= dy; x += sxStep; }
          if (e2 < dx) { err += dx; y += syStep; }
        }
        ctx.drawImage(tileCanvas(off, buf, bw, bh), ox + left * s, oy + top * s, bw * s, bh * s);
      }
    }

    // 悬停像素框（世界坐标，裁切到可编辑范围）
    const activeLayer = doc.layers.find((l) => l.id === activeLayerId);
    if (hover && (isoTile || activeLayer?.visible) && canPaint && !transform
      && effectiveTool !== 'hand' && effectiveTool !== 'select'
      && effectiveTool !== 'marquee' && effectiveTool !== 'bucket' && effectiveTool !== 'picker'
      && (inEditBounds(hover.wx, hover.wy) || (repeatTool && insideRepeat(hover.wx, hover.wy)))) {
      const tile = isoTile ? isoTile : null;
      if ((!isoTile && activeLayer?.type === 'pixel') || tile) {
        const cx = Math.floor(hover.wx);
        const cy = Math.floor(hover.wy);
        // 只描外轮廓，使用前景色（不透明），避免白色画布上看不见半透明白色描边
        const edges = brushOutlineEdges(brushShape, brushSize, (dx, dy) => {
          const wx = cx + dx;
          const wy = cy + dy;
          if (repeatTool && insideRepeat(wx, wy)) return !props.selection || inSelection(props.selection,
            editBounds.x0 + wrapPixel(wx - editBounds.x0, frame.width), editBounds.y0 + wrapPixel(wy - editBounds.y0, frame.height));
          if (!inEditBounds(wx, wy)) return false;
          return !props.selection || inSelection(props.selection, wx, wy);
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
  }, [doc, effectiveTool, foreground, activeLayerId, activeTileId, activeTileLayerId, view, size, renderTick, hover, context, composite, props.repeat, props.peekReference, props.hideReferences, showGrid, brushSize, brushShape, canPaint, transform, props.checkerSize, props.gridSize, props.selection, props.isolatedTileId, props.floating, theme, transformPreview, lineModHeld, props.tileLayer, props.selectedIds, marqueeDraft, marqueeMode]);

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

  // 取色是只读操作，不依赖图层是否允许画笔写入。
  function picking(altKey: boolean) {
    return effectiveTool === 'picker' || (altKey && sc['hold.tempPicker'] === 'Alt' && supportsTempPicker(effectiveTool));
  }

  function pickCanvasColor(wx: number, wy: number): RGBA | null {
    const copy = !inEditBounds(wx, wy);
    if (copy && (!insideRepeat(wx, wy) || props.peekReference)) return null;
    const x = wx - editBounds.x0, y = wy - editBounds.y0;
    const color = sampleCanvasColor(frame, copy ? wrapPixel(x, frame.width) : x, copy ? wrapPixel(y, frame.height) : y, {
      allLayers: props.sampleAllLayers,
      activeId: isoTile ? isoLayer?.id ?? null : activeLayerId,
      hideReferences: props.hideReferences || copy,
      peekReference: props.peekReference,
    });
    const fl = props.floating;
    if (!color || !props.sampleAllLayers || copy || props.peekReference || !fl || fl.docId !== doc.id) return color;
    const fx = Math.floor((wx - fl.bx - fl.dx) * fl.scale);
    const fy = Math.floor((wy - fl.by - fl.dy) * fl.scale);
    if (fx < 0 || fy < 0 || fx >= fl.bw * fl.scale || fy >= fl.bh * fl.scale) return color;
    const i = (fy * fl.bw * fl.scale + fx) * 4;
    const result = new Uint8ClampedArray(color);
    blendLayer(result, 1, 1, fl.rgba.subarray(i, i + 4), 1, 1, 1);
    return [result[0], result[1], result[2], result[3]];
  }

  function usesColorButtons(altKey: boolean) {
    return !spaceHeld && !transform && (picking(altKey) ||
      (!props.tileLayer && canPaint && (effectiveTool === 'brush' || effectiveTool === 'line' || effectiveTool === 'bucket')));
  }

  function handleContextMenu(e: React.MouseEvent<HTMLCanvasElement>) {
    e.preventDefault();
    // 画笔 / 油漆桶 / 吸管的右键用于背景色，此时不再弹出 Tile 上下文菜单
    if (usesColorButtons(e.altKey)) return;
    const { sx, sy } = localPoint(e);
    const { x: wx, y: wy } = screenToWorld(view, sx, sy);
    const hit = tileAt(wx, wy);
    if (!hit) return;
    if (!isoTile) propsRef.current.onSelectTile(hit.id);
    propsRef.current.onOpenTileContextMenu(hit.id, e.clientX, e.clientY);
  }

  /** 双击：主画布上双击 Tile 进入单独编辑（任意工具，D-034）；单独编辑时双击 Tile 画布以外返回父画布 */
  function handleDoubleClick(e: React.MouseEvent<HTMLCanvasElement>) {
    if (transform || spaceHeld || e.button !== 0) return;
    const { sx, sy } = localPoint(e);
    const { x: wx, y: wy } = screenToWorld(view, sx, sy);
    if (isoTile) {
      if (!inEditBounds(wx, wy) && !insideRepeat(wx, wy)) propsRef.current.onExitTileIsolation();
      return;
    }
    const hit = hitTile(doc, wx, wy);
    if (hit) propsRef.current.onEnterTileIsolation(hit.id);
  }

  function handlePointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    const { sx, sy } = localPoint(e);
    const { x: wx, y: wy } = screenToWorld(view, sx, sy);
    const p = propsRef.current;

    if (e.button === 1 || spaceHeld || effectiveTool === 'hand') {
      dragRef.current = { kind: 'pan', startX: sx, startY: sy, originX: view.offsetX, originY: view.offsetY };
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
      return;
    }
    // 取色 / 绘色工具（画笔、油漆桶、吸管）统一：左键前景色、右键背景色；其余工具右键沿用原有行为
    const backgroundStroke = e.button === 2 && usesColorButtons(e.altKey);
    if (e.button !== 0 && !backgroundStroke) return;
    const colorSource: StrokeColorSource = backgroundStroke ? 'background' : 'foreground';
    if (!transform && picking(e.altKey)) {
      const color = pickCanvasColor(wx, wy);
      if (color) p.onPickColor(color, colorSource);
      else if (inEditBounds(wx, wy)) p.onStatus('当前图层不可见，请显示图层或切换到所有图层取色');
      return;
    }
    const hit = tileAt(wx, wy);
    if (transform) {
      const part = hitTransform(transform.matrix, wx, wy, view.scale);
      if (part.kind === 'rotate') {
        const c = transformCenter(transform.matrix);
        dragRef.current = {
          kind: 'transform-rotate', centerX: c.x, centerY: c.y,
          startAngle: Math.atan2(wy - c.y, wx - c.x), startMatrix: transform.matrix,
        };
      } else {
        dragRef.current = { kind: 'transform', part, startWx: wx, startWy: wy, startMatrix: transform.matrix };
      }
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
      return;
    }

    // 空白处拖动可直接框选，矩形选区工具还允许从对象内部起框。
    const boxFromSelect = effectiveTool === 'select' && p.tileLayer && !hit;
    if (effectiveTool === 'select' && !boxFromSelect) {
      // Alt 拖动复制（D-032）：命中选区时复制选区像素为悬浮像素；已有悬浮像素时直接拖动它
      const duplicate = isModifierHeld(sc['mod.duplicate'], e);
      const insideSelection = inSelection(props.selection, Math.floor(wx), Math.floor(wy));
      if (insideSelection && (duplicate || props.floating)) {
        const base = duplicate ? null : props.floating;
        if (duplicate && !p.onBeginFloatingCopy()) return;
        dragRef.current = { kind: 'float', startWx: wx, startWy: wy, baseDx: base?.dx ?? 0, baseDy: base?.dy ?? 0 };
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
        return;
      }
      // 非 Alt 拖动命中选区：剪切选区内像素为悬浮像素并随拖动移动（选区同步移动）
      if (insideSelection && !props.floating && p.onBeginSelectionMove()) {
        dragRef.current = { kind: 'float', startWx: wx, startWy: wy, baseDx: 0, baseDy: 0 };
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
      if (hit && p.tileLayer && !duplicate && isModifierHeld(sc['mod.selectAdd'], e)) {
        p.onSelectTile(hit.id, true);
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
        dragRef.current = { kind: 'move', tileId: hit.id, offsetX: wx - hit.x, offsetY: wy - hit.y };
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
      } else {
        p.onSelectTile(null);
      }
      return;
    }

    if (effectiveTool === 'marquee' || boxFromSelect) {
      const mode = isModifierHeld(sc['mod.selectAdd'], e) ? 'add' : isModifierHeld(sc['mod.selectSubtract'], e) ? 'subtract' : p.selectionMode;
      dragRef.current = {
        kind: 'marquee', startWx: wx, startWy: wy, startSx: sx, startSy: sy,
        mode,
        moved: false,
      };
      setMarqueeMode(mode);
      setMarqueeDraft(null);
      // 新选区模式：按下左键即清除旧选区，不必等拖动结束
      if (!p.tileLayer && mode === 'replace') p.onSelectionChange(null, 'replace');
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
      return;
    }

    if (!canPaint) return;

    // 可编辑范围内绘制（画布 W×H，单独编辑时为 Tile 矩形）；目标由当前唯一激活图层决定
    const onCopy = repeatTool && insideRepeat(wx, wy);
    if (!inEditBounds(wx, wy) && !onCopy) return;
    const target = strokeTargetAt(onCopy ? isoTile : hit);
    if (!target) {
      // 主画布激活 Tile 图层时，写入类工具给出明确提示（D-034）
      if (!isoTile && doc.layers.find((l) => l.id === activeLayerId)?.type === 'tile'
        && (effectiveTool === 'brush' || effectiveTool === 'line' || effectiveTool === 'eraser' || effectiveTool === 'bucket')) {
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
    // 直线工具：按下处为起点；画笔按住 mod.brushLine 且同一目标层有上一笔落点：从上一笔落点起（Aseprite 语义），无落点时按普通落笔
    const last = lastPointRef.current;
    const fromLast = effectiveTool === 'brush' && isModifierHeld(sc['mod.brushLine'], e) && !!last && sameStrokeTarget(last.target, target);
    if (effectiveTool === 'line' || fromLast) {
      const startX = fromLast ? last!.x : px;
      const startY = fromLast ? last!.y : py;
      p.onStrokeStart(colorSource);
      dragRef.current = { kind: 'line', target, startX, startY, lastX: px, lastY: py };
      p.onStrokeLine(target, startX, startY, px, py);
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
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
    setLineModHeld(isModifierHeld(sc['mod.brushLine'], e));

    const drag = dragRef.current;
    if (!drag) return;
    const p = propsRef.current;
    if (props.repeat && (drag.kind === 'line' || drag.kind === 'stroke') && !insideRepeat(wx, wy)) return;
    if (drag.kind === 'line') {
      const tile = drag.target.kind === 'tile' ? activeTileOf(doc, drag.target.tileId) : undefined;
      const x1 = Math.floor(wx - (tile?.x ?? 0));
      const y1 = Math.floor(wy - (tile?.y ?? 0));
      if (x1 !== drag.lastX || y1 !== drag.lastY) {
        drag.lastX = x1;
        drag.lastY = y1;
        p.onStrokeLine(drag.target, drag.startX, drag.startY, x1, y1);
      }
    } else if (drag.kind === 'pan') {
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
      p.onTransformMatrixChange(applyTransformDrag(
        drag.startMatrix, drag.part, wx, wy, drag.startWx, drag.startWy,
        isModifierHeld(sc['mod.transformConstrain'], e), isModifierHeld(sc['mod.transformCenter'], e),
      ));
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
      // 点击时 Tile 按一个像素的命中范围选择，像素选区仍按原规则取消。
      const moved = drag.moved || Math.abs(sx - drag.startSx) > 1 || Math.abs(sy - drag.startSy) > 1;
      const click = props.tileLayer && inEditBounds(wx, wy)
        ? { x: Math.floor(wx), y: Math.floor(wy), width: 1, height: 1 } : null;
      propsRef.current.onSelectionChange(
        moved ? marqueeRect(drag.startWx, drag.startWy, wx, wy) : click,
        drag.mode,
      );
      setMarqueeDraft(null);
    } else if (drag.kind === 'move') propsRef.current.onMoveTileEnd();
    else if (drag.kind === 'move-layer') propsRef.current.onMoveLayerEnd();
    else if (drag.kind === 'stroke' || drag.kind === 'line') {
      lastPointRef.current = { target: drag.target, x: drag.lastX, y: drag.lastY };
      propsRef.current.onStrokeEnd();
    }
    dragRef.current = null;
    try { if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* 忽略 */ }
  }

  // 选区只显示外轮廓（含孔洞边界）；变换期间跟随变换后选区，框选拖动预览按当前模式提前算出结果
  const outlinePath = useMemo(() => {
    if (transformedSelection !== undefined) return selectionOutlinePath(transformedSelection);
    if (marqueeDraft) {
      if (props.tileLayer || marqueeMode === 'replace') return rectOutlinePath(marqueeDraft);
      return selectionOutlinePath(combineSelection(props.selection, marqueeDraft, marqueeMode));
    }
    return selectionOutlinePath(props.selection);
  }, [props.tileLayer, props.selection, marqueeDraft, marqueeMode, transformedSelection]);
  // 1px 描边落在物理像素中心，避免半像素抗锯齿把蚂蚁线冲淡成灰线
  const selectionTransform = `translate(${Math.round(view.offsetX) + 0.5} ${Math.round(view.offsetY) + 0.5}) scale(${view.scale})`;

  // 自由变换光标：拖动中保持按下时的部位，否则按悬停位置命中；方向随框当前的旋转 / 斜切
  const transformCursorNow = (): string => {
    if (!transform) return 'default';
    const drag = dragRef.current;
    const wx = hover?.wx ?? 0;
    const wy = hover?.wy ?? 0;
    if (drag?.kind === 'transform-rotate') return cursorForTransformPart(transform.matrix, { kind: 'rotate' }, wx, wy);
    if (drag?.kind === 'transform') return cursorForTransformPart(transform.matrix, drag.part, wx, wy);
    if (!hover) return 'move';
    return cursorForTransformPart(transform.matrix, hitTransform(transform.matrix, wx, wy, view.scale), wx, wy);
  };
  const cursor = transform
    ? (spaceHeld ? (dragRef.current?.kind === 'pan' ? 'grabbing' : 'grab') : transformCursorNow())
    : effectiveTool === 'hand'
      ? (dragRef.current?.kind === 'pan' ? 'grabbing' : 'grab')
      : effectiveTool === 'select'
        ? (dragRef.current?.kind === 'move' || dragRef.current?.kind === 'move-layer' || dragRef.current?.kind === 'float' ? 'move' : 'default')
        : effectiveTool === 'marquee' || effectiveTool === 'bucket' ? 'crosshair'
          : effectiveTool === 'picker' ? PICKER_CURSOR
            : !canPaint ? 'not-allowed' : 'crosshair';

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
        {props.actualSize && (
          <aside className="actual-preview">
            <header>1:1 · {frame.width} × {frame.height}
              <button type="button" aria-label="关闭实际尺寸预览" onClick={props.onCloseActualSize}>×</button>
            </header>
            <div className="checkerboard"><canvas ref={previewRef} /></div>
          </aside>
        )}
        {(isoTile || props.repeat) && (
          <div className="isolation-bar">
            {props.repeat && <><span>平铺 3×3 · 画笔、直线、橡皮跨边界</span>
              <button type="button" onClick={props.onToggleRepeat}>退出平铺</button></>}
            {isoTile && <>
            {props.neighbors && !props.repeat && <button type="button" aria-pressed={showNeighbors}
              title="显示定位时的地图邻块，外围只读" onClick={() => setShowNeighbors(v => !v)}>
              {showNeighbors ? '隐藏邻块' : '显示邻块'}
            </button>}
            <span className="isolation-bar-title">单独编辑 Tile：<strong>{isoTile.name}</strong></span>
            <span className="mono isolation-bar-size">{isoTile.width}×{isoTile.height}</span>
            <button type="button" onClick={props.onExitTileIsolation} title={`返回父画布（${key('edit.escape')}）`}>返回父画布</button>
            </>}
          </div>
        )}
        {outlinePath && (
          <svg className="selection-outline" aria-hidden="true">
            <path className="selection-outline-dark" d={outlinePath} transform={selectionTransform} vectorEffect="non-scaling-stroke" shapeRendering="crispEdges" />
            <path className="selection-outline-light" d={outlinePath} transform={selectionTransform} vectorEffect="non-scaling-stroke" shapeRendering="crispEdges" />
          </svg>
        )}
        <div className="viewport-hint">
          {transform ? `自由变换${transform.selection ? '（选区内容 · 选区随变换）' : ''}：角锚点缩放 · 边锚点单向缩放 · 边锚点外斜切 · 其余框外旋转 · 框内移动 · ${key('mod.transformConstrain')} 切换等比/15° · ${key('mod.transformCenter')} 以中心 · ${key('transform.commit')} 提交 · ${key('transform.cancel')} 取消 · `
            : tempKey ? `${tempKey} 临时${TOOL_NAMES[effectiveTool]} · ` : ''}
          {props.floating ? `${props.floating.cut ? '移动选区像素' : '悬浮像素'}：拖动调整 · 取消选择或创建新选区时写入 · ${key('edit.deletePixels')} 删除 · ` : ''}
          {props.selection ? `仅选区内像素可编辑 · ${key('edit.deselect')} / ${key('edit.escape')} 取消选择 · ` : ''}
          {isoTile ? `Tile 单独编辑 · 双击 Tile 外或 ${key('edit.escape')} 返回父画布 · ` : ''}
          当前图层：{(isoTile ? isoLayer?.name : doc.layers.find((l) => l.id === activeLayerId)?.name) ?? '—'} · 滚轮缩放 · {key('hold.pan')}/中键平移
        </div>
      </div>
    </div>
  );
}
