import { brushMask } from '../model/document';
import type { BrushShape, SelectionMask, SelectionRect, ViewTransform } from '../types';

export interface BrushOutlineEdge { x1: number; y1: number; x2: number; y2: number }

export const MIN_SCALE = 0.25;
export const MAX_SCALE = 24;

export function zoomAt(view: ViewTransform, factor: number, sx: number, sy: number): ViewTransform {
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, view.scale * factor));
  const k = scale / view.scale;
  return {
    scale,
    offsetX: sx - (sx - view.offsetX) * k,
    offsetY: sy - (sy - view.offsetY) * k,
  };
}

export function screenToWorld(view: ViewTransform, sx: number, sy: number): { x: number; y: number } {
  return { x: (sx - view.offsetX) / view.scale, y: (sy - view.offsetY) / view.scale };
}

export function fitView(contentSize: number, width: number, height: number, padding = 24): ViewTransform {
  const scale = Math.min((width - padding * 2) / contentSize, (height - padding * 2) / contentSize);
  return {
    scale,
    offsetX: (width - contentSize * scale) / 2,
    offsetY: (height - contentSize * scale) / 2,
  };
}

/**
 * 笔刷悬停外轮廓：由落笔共用的 brushMask 求可见单元格的暴露边。
 * 坐标以悬停中心格为 (0,0)，端点落在单元格网格线上，供调用方按视图缩放描边。
 */
export function brushOutlineEdges(
  shape: BrushShape,
  size: number,
  visible: (dx: number, dy: number) => boolean,
): BrushOutlineEdge[] {
  const half = Math.floor(size / 2);
  const cells = brushMask(shape, size);
  const grid = new Uint8Array(size * size);
  const index = (dx: number, dy: number) => (dy + half) * size + (dx + half);
  for (const cell of cells) {
    if (visible(cell.dx, cell.dy)) grid[index(cell.dx, cell.dy)] = 1;
  }
  const edges: BrushOutlineEdge[] = [];
  for (const cell of cells) {
    const { dx, dy } = cell;
    const i = index(dx, dy);
    if (!grid[i]) continue;
    if (dx + half === 0 || !grid[i - 1]) edges.push({ x1: dx, y1: dy, x2: dx, y2: dy + 1 });
    if (dx + half === size - 1 || !grid[i + 1]) edges.push({ x1: dx + 1, y1: dy, x2: dx + 1, y2: dy + 1 });
    if (dy + half === 0 || !grid[i - size]) edges.push({ x1: dx, y1: dy, x2: dx + 1, y2: dy });
    if (dy + half === size - 1 || !grid[i + size]) edges.push({ x1: dx, y1: dy + 1, x2: dx + 1, y2: dy + 1 });
  }
  return edges;
}

/** 矩形轮廓（框选拖拽预览的快速路径），世界像素坐标 SVG path */
export function rectOutlinePath(r: SelectionRect): string {
  return `M${r.x} ${r.y}H${r.x + r.width}V${r.y + r.height}H${r.x}Z`;
}

/**
 * 位图选区轮廓：每个选中像素只给出外露的有向边（顺时针），再把边串成闭合环，
 * 同方向的连续边合并为一段，返回世界像素坐标的 SVG path；孔洞边界保留，旋转 / 斜切后的锯齿边缘逐像素描出。
 */
export function selectionOutlinePath(sel: SelectionMask | null): string {
  if (!sel) return '';
  const { width: w, height: h, data } = sel;
  const vw = w + 1;
  const filled = (i: number, j: number) => i >= 0 && j >= 0 && i < w && j < h && data[j * w + i] !== 0;
  // 边：起点顶点、终点顶点（顶点索引 = vy * vw + vx）、方向（0 右 1 下 2 左 3 上）
  const from: number[] = [];
  const to: number[] = [];
  const dir: number[] = [];
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      if (!data[j * w + i]) continue;
      const tl = j * vw + i;
      const tr = tl + 1;
      const bl = tl + vw;
      const br = bl + 1;
      if (!filled(i, j - 1)) { from.push(tl); to.push(tr); dir.push(0); }
      if (!filled(i + 1, j)) { from.push(tr); to.push(br); dir.push(1); }
      if (!filled(i, j + 1)) { from.push(br); to.push(bl); dir.push(2); }
      if (!filled(i - 1, j)) { from.push(bl); to.push(tl); dir.push(3); }
    }
  }
  const n = from.length;
  if (!n) return '';
  // 按起点顶点建立链表（单像素相接的夹点处一个顶点可有两条出边）
  const head = new Map<number, number>();
  const nextOut = new Int32Array(n).fill(-1);
  for (let k = 0; k < n; k++) {
    const prev = head.get(from[k]);
    if (prev !== undefined) nextOut[k] = prev;
    head.set(from[k], k);
  }
  const used = new Uint8Array(n);
  const takeFrom = (v: number): number => {
    for (let k = head.get(v) ?? -1; k >= 0; k = nextOut[k]) if (!used[k]) return k;
    return -1;
  };
  const point = (v: number) => `${sel.x + (v % vw)} ${sel.y + Math.floor(v / vw)}`;
  let d = '';
  for (let k0 = 0; k0 < n; k0++) {
    if (used[k0]) continue;
    d += `M${point(from[k0])}`;
    let k = k0;
    for (;;) {
      used[k] = 1;
      const next = takeFrom(to[k]);
      // 方向改变或环结束时才输出拐点，直线段只保留端点
      if (next < 0 || dir[next] !== dir[k]) d += `L${point(to[k])}`;
      if (next < 0) break;
      k = next;
    }
    d += 'Z';
  }
  return d;
}
