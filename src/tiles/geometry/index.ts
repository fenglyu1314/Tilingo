/**
 * 网格几何抽象（D-047）：统一「网格坐标 ↔ 世界像素」「邻域采样位置」「格多边形」「绘制顺序」。
 * 规则引擎、Tilemap 与 UI 只认 GridGeometry，不随几何改动。
 *
 * 网格坐标 g：格 (cx, cy) 覆盖 g ∈ [cx, cx+1) × [cy, cy+1)。
 * 正交：world = (gx·W, gy·H)。
 * 菱形等距（D-053）：world = ((gx − gy)·W/2 + H格数·W/2, (gx + gy)·H/2)，拓扑与正交相同，规则表与双网格直接复用。
 * 六边形（hex）只在枚举中预留，延后实现；顶点由 3 格共享，不适用双网格。
 */

export type GridKind = 'ortho' | 'iso' | 'hex';

export const GRID_KIND_LABELS: Record<GridKind, string> = {
  ortho: '正交',
  iso: '等距（菱形）',
  hex: '六边形（预留）',
};

/** 当前已实现的几何 */
export const IMPLEMENTED_GRID_KINDS: GridKind[] = ['ortho', 'iso'];

export interface Point { x: number; y: number }
export interface Cell { cx: number; cy: number }
export interface Rect { x: number; y: number; width: number; height: number }

/** 邻域采样位置名：边 N/E/S/W、角 NE/SE/SW/NW；双网格显示格四角 TL/TR/BL/BR */
export type SampleKey = 'N' | 'E' | 'S' | 'W' | 'NE' | 'SE' | 'SW' | 'NW' | 'TL' | 'TR' | 'BL' | 'BR';

export const EDGE_KEYS: SampleKey[] = ['N', 'E', 'S', 'W'];
export const BLOB_KEYS: SampleKey[] = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
export const DUAL_KEYS: SampleKey[] = ['TL', 'TR', 'BL', 'BR'];

export interface GridGeometry {
  kind: GridKind;
  cellWidth: number;
  cellHeight: number;
  /** 地图格数（等距需要它确定原点，使整张地图落在非负世界坐标） */
  mapWidth: number;
  mapHeight: number;
  gridToWorld(gx: number, gy: number): Point;
  worldToGrid(x: number, y: number): Point;
  /** 命中测试：世界坐标 → 逻辑格 */
  worldToCell(x: number, y: number): Cell;
  /** 逻辑格多边形（网格线 / 高亮 / 命中） */
  cellPolygon(cx: number, cy: number): Point[];
  /** 双网格显示格多边形：显示格 (i, j) 覆盖 g ∈ [i−½, i+½) × [j−½, j+½) */
  displayPolygon(i: number, j: number): Point[];
  /** 采样位置相对偏移：edge / blob 相对逻辑格，dual 相对显示格（四角对应的逻辑格） */
  sampleOffset(key: SampleKey): Cell;
  /** 按绘制顺序（由后往前）遍历 [0,w)×[0,h) 范围内的格 */
  drawOrder(w: number, h: number): Cell[];
  /** 整张地图（含双网格外圈）在世界坐标中的包围盒 */
  mapBounds(dual: boolean): Rect;
}

const SAMPLE_OFFSETS: Record<SampleKey, Cell> = {
  N: { cx: 0, cy: -1 },
  E: { cx: 1, cy: 0 },
  S: { cx: 0, cy: 1 },
  W: { cx: -1, cy: 0 },
  NE: { cx: 1, cy: -1 },
  SE: { cx: 1, cy: 1 },
  SW: { cx: -1, cy: 1 },
  NW: { cx: -1, cy: -1 },
  // 显示格 (i, j) 的四角 = 逻辑格 (i−1, j−1)、(i, j−1)、(i−1, j)、(i, j)（D-054）
  TL: { cx: -1, cy: -1 },
  TR: { cx: 0, cy: -1 },
  BL: { cx: -1, cy: 0 },
  BR: { cx: 0, cy: 0 },
};

function polygonBounds(points: Point[]): Rect {
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (const p of points) {
    if (p.x < x0) x0 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.x > x1) x1 = p.x;
    if (p.y > y1) y1 = p.y;
  }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

export { polygonBounds };

abstract class QuadGrid implements GridGeometry {
  abstract kind: GridKind;
  cellWidth: number;
  cellHeight: number;
  mapWidth: number;
  mapHeight: number;
  constructor(cellWidth: number, cellHeight: number, mapWidth: number, mapHeight: number) {
    this.cellWidth = cellWidth;
    this.cellHeight = cellHeight;
    this.mapWidth = mapWidth;
    this.mapHeight = mapHeight;
  }
  abstract gridToWorld(gx: number, gy: number): Point;
  abstract worldToGrid(x: number, y: number): Point;

  worldToCell(x: number, y: number): Cell {
    const g = this.worldToGrid(x, y);
    return { cx: Math.floor(g.x), cy: Math.floor(g.y) };
  }

  private quad(gx: number, gy: number): Point[] {
    return [this.gridToWorld(gx, gy), this.gridToWorld(gx + 1, gy), this.gridToWorld(gx + 1, gy + 1), this.gridToWorld(gx, gy + 1)];
  }

  cellPolygon(cx: number, cy: number): Point[] {
    return this.quad(cx, cy);
  }

  displayPolygon(i: number, j: number): Point[] {
    return this.quad(i - 0.5, j - 0.5);
  }

  sampleOffset(key: SampleKey): Cell {
    return SAMPLE_OFFSETS[key];
  }

  abstract drawOrder(w: number, h: number): Cell[];

  mapBounds(dual: boolean): Rect {
    const pad = dual ? 0.5 : 0;
    const pts = [
      this.gridToWorld(-pad, -pad), this.gridToWorld(this.mapWidth + pad, -pad),
      this.gridToWorld(this.mapWidth + pad, this.mapHeight + pad), this.gridToWorld(-pad, this.mapHeight + pad),
    ];
    return polygonBounds(pts);
  }
}

export class OrthogonalGrid extends QuadGrid {
  kind: GridKind = 'ortho';

  gridToWorld(gx: number, gy: number): Point {
    return { x: gx * this.cellWidth, y: gy * this.cellHeight };
  }

  worldToGrid(x: number, y: number): Point {
    return { x: x / this.cellWidth, y: y / this.cellHeight };
  }

  drawOrder(w: number, h: number): Cell[] {
    const out: Cell[] = [];
    for (let cy = 0; cy < h; cy++) for (let cx = 0; cx < w; cx++) out.push({ cx, cy });
    return out;
  }
}

export class IsometricGrid extends QuadGrid {
  kind: GridKind = 'iso';

  private get originX(): number { return this.mapHeight * this.cellWidth / 2; }

  gridToWorld(gx: number, gy: number): Point {
    return { x: (gx - gy) * this.cellWidth / 2 + this.originX, y: (gx + gy) * this.cellHeight / 2 };
  }

  worldToGrid(x: number, y: number): Point {
    const a = (x - this.originX) / (this.cellWidth / 2);
    const b = y / (this.cellHeight / 2);
    return { x: (a + b) / 2, y: (b - a) / 2 };
  }

  /** 由后往前：按 gx + gy 分层，同层按 gx 递增，保证高出格子的 tile 遮挡正确 */
  drawOrder(w: number, h: number): Cell[] {
    const out: Cell[] = [];
    for (let sum = 0; sum <= w + h - 2; sum++) {
      for (let cx = Math.max(0, sum - (h - 1)); cx <= Math.min(w - 1, sum); cx++) out.push({ cx, cy: sum - cx });
    }
    return out;
  }
}

export function createGeometry(kind: GridKind, cellWidth: number, cellHeight: number, mapWidth: number, mapHeight: number): GridGeometry {
  if (kind === 'iso') return new IsometricGrid(cellWidth, cellHeight, mapWidth, mapHeight);
  if (kind === 'hex') throw new Error('六边形网格延后实现（D-047）');
  return new OrthogonalGrid(cellWidth, cellHeight, mapWidth, mapHeight);
}

/**
 * tile 图在格中的绘制矩形：按格多边形包围盒的「底边中点」对齐 tile 图底边中点，再加 Tileset 的锚点偏移。
 * 正交且 tile 尺寸 = 格尺寸时与格完全重合；等距 tile 可高于格（立体块向上溢出）。
 */
export function tileDrawRect(polygon: Point[], tileWidth: number, tileHeight: number, anchor: Point): Rect {
  const b = polygonBounds(polygon);
  return {
    x: b.x + b.width / 2 - tileWidth / 2 + anchor.x,
    y: b.y + b.height - tileHeight + anchor.y,
    width: tileWidth,
    height: tileHeight,
  };
}
