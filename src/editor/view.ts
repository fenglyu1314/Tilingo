import { brushMask, inSelection } from '../model/document';
import type { BrushShape, SelectionRect, ViewTransform } from '../types';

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

/**
 * 选区并集轮廓：按矩形边界坐标压缩成网格，标记选中格子后只取外露边，
 * 再把有向边串成闭合环，返回世界像素坐标的 SVG path。
 * 重叠 / 相接矩形的内部边消失，孔洞边界仍保留。
 */
export function selectionOutlinePath(rects: SelectionRect[]): string {
  if (!rects.length) return '';
  const xs = [...new Set(rects.flatMap((r) => [r.x, r.x + r.width]))].sort((a, b) => a - b);
  const ys = [...new Set(rects.flatMap((r) => [r.y, r.y + r.height]))].sort((a, b) => a - b);
  const nx = xs.length - 1;
  const ny = ys.length - 1;
  const filled = new Uint8Array(nx * ny);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      if (inSelection(rects, (xs[i] + xs[i + 1]) / 2, (ys[j] + ys[j + 1]) / 2)) filled[j * nx + i] = 1;
    }
  }
  // 每个选中格子只给出外露的四条有向边（顺时针），内部相邻边不产生
  const edges: [number, number, number, number][] = [];
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      if (!filled[k]) continue;
      if (j === 0 || !filled[k - nx]) edges.push([xs[i], ys[j], xs[i + 1], ys[j]]);
      if (i === nx - 1 || !filled[k + 1]) edges.push([xs[i + 1], ys[j], xs[i + 1], ys[j + 1]]);
      if (j === ny - 1 || !filled[k + nx]) edges.push([xs[i + 1], ys[j + 1], xs[i], ys[j + 1]]);
      if (i === 0 || !filled[k - 1]) edges.push([xs[i], ys[j + 1], xs[i], ys[j]]);
    }
  }
  const starts = new Map<string, number[]>();
  edges.forEach((e, i) => {
    const key = `${e[0]},${e[1]}`;
    const list = starts.get(key);
    if (list) list.push(i);
    else starts.set(key, [i]);
  });
  const used = new Uint8Array(edges.length);
  const loops: string[] = [];
  for (let i = 0; i < edges.length; i++) {
    if (used[i]) continue;
    const start = edges[i];
    let cur = i;
    let d = `M${start[0]} ${start[1]}`;
    for (;;) {
      used[cur] = 1;
      const e = edges[cur];
      d += `L${e[2]} ${e[3]}`;
      if (e[2] === start[0] && e[3] === start[1]) break;
      const next = (starts.get(`${e[2]},${e[3]}`) ?? []).find((k) => !used[k]);
      if (next === undefined) break;
      cur = next;
    }
    loops.push(`${d}Z`);
  }
  return loops.join('');
}
