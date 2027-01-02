import type { PointerEvent as ReactPointerEvent, MouseEvent as ReactMouseEvent } from 'react';
import { useRef } from 'react';
import type { SampleKey } from '../../tiles/geometry';
import type { Id, TerrainSetDef, TileTerrainConfig } from '../../types';
import { completeRule, defaultTileTerrain, reducedCornerKeys } from '../../tiles/autotile/godot';
import { AUTOTILE_MODE_LABELS, EMPTY_TERRAIN, type TerrainId } from '../../tiles/autotile/model';
export interface TerrainEditableTile {
  id: Id;
  name: string;
  width?: number;
  height?: number;
  terrain?: TileTerrainConfig;
}

export type TerrainPaintValue = TerrainId | 'empty';
export type TerrainPaintTarget = SampleKey | 'center';

export interface TileTerrainPaint {
  active: boolean;
  brush: TerrainPaintValue;
}

export interface TileTerrainEditorProps {
  tile: TerrainEditableTile | null;
  terrainSet: TerrainSetDef | null;
  onChange: (tileId: Id, config: TileTerrainConfig) => void;
}

/** 遮罩区域几何：SVG viewBox 0 0 100 100，角/边圆角留缝，双网格四角以圆弧无缝相接 */
interface RegionSpec { key: TerrainPaintTarget; path: string }

const CENTER_SQUARE = 'M 28 28 H 72 V 72 H 28 Z';
const EDGE_REGIONS: RegionSpec[] = [
  { key: 'N', path: 'M 20 2 H 80 V 24 H 20 Z' },
  { key: 'E', path: 'M 76 20 V 80 H 98 V 20 Z' },
  { key: 'S', path: 'M 20 76 H 80 V 98 H 20 Z' },
  { key: 'W', path: 'M 2 20 H 24 V 80 H 2 Z' },
];
const CORNER_REGIONS: RegionSpec[] = [
  { key: 'NE', path: 'M 76 2 H 98 V 24 Q 76 24 76 2 Z' },
  { key: 'SE', path: 'M 98 76 V 98 H 76 Q 76 76 98 76 Z' },
  { key: 'SW', path: 'M 24 98 H 2 V 76 Q 24 76 24 98 Z' },
  { key: 'NW', path: 'M 2 24 V 2 H 24 Q 24 24 2 24 Z' },
];
// 双网格四角以旋转对称的圆弧在中心汇合，无缝铺满且交界圆润（呼应 tile16 圆角过渡）
const DUAL_REGIONS: RegionSpec[] = [
  { key: 'TL', path: 'M 2 2 H 50 Q 40 26 50 50 Q 26 60 2 50 Z' },
  { key: 'TR', path: 'M 98 2 H 50 Q 40 26 50 50 Q 74 40 98 50 Z' },
  { key: 'BL', path: 'M 2 98 H 50 Q 60 74 50 50 Q 26 60 2 50 Z' },
  { key: 'BR', path: 'M 98 98 H 50 Q 60 74 50 50 Q 74 40 98 50 Z' },
];

export function regionSpecs(mode: TerrainSetDef['mode']): RegionSpec[] {
  if (mode === 'dual-corner') return DUAL_REGIONS;
  const regions = [...EDGE_REGIONS];
  if (mode === 'blob') regions.push(...CORNER_REGIONS);
  regions.push({ key: 'center', path: CENTER_SQUARE });
  return regions;
}

export function paintValueToBit(value: TerrainPaintValue): TerrainId {
  return value === 'empty' ? EMPTY_TERRAIN : value;
}

export function paintRule(set: TerrainSetDef, current: TileTerrainConfig | undefined, target: TerrainPaintTarget, value: TerrainPaintValue) {
  const cfg = current ?? defaultTileTerrain(set);
  const bit = paintValueToBit(value);
  if (target === 'center') {
    if (set.mode === 'dual-corner' || bit === EMPTY_TERRAIN) return null;
    return { ...cfg, enabled: true, terrain: bit };
  }
  return { ...cfg, enabled: true, peeringBits: { ...cfg.peeringBits, [target]: bit } };
}

export function normalizeBrush(brush: TerrainPaintValue, set: TerrainSetDef | null): TerrainPaintValue {
  if (!set || brush === 'empty') return brush;
  return set.terrains.some((t) => t.id === brush) ? brush : set.baseTerrain === EMPTY_TERRAIN ? 'empty' : set.baseTerrain;
}

function terrainColor(set: TerrainSetDef | undefined, id: TerrainId): string | undefined {
  const c = set?.terrains.find((t) => t.id === id)?.color;
  return c ? `rgb(${c[0]}, ${c[1]}, ${c[2]})` : undefined;
}

function regionColors(value: TerrainPaintValue | undefined, set: TerrainSetDef | undefined): { fill: string; stroke: string } {
  if (value === 'empty') return { fill: 'url(#peering-empty-hatch)', stroke: 'var(--border-strong)' };
  if (value === undefined) return { fill: 'transparent', stroke: 'rgba(160,160,170,0.45)' };
  const color = terrainColor(set, value);
  return color
    ? { fill: color, stroke: color }
    : { fill: 'rgba(160,160,170,0.45)', stroke: 'rgba(160,160,170,0.7)' };
}

export interface TilePeeringOverlayProps {
  tile: TerrainEditableTile;
  set: TerrainSetDef;
  /** 是否为该 tile 分配了地形集（未归属时不画遮罩） */
  enabled?: boolean;
}

/** 涂在 tile 缩略图上的半透明邻接位遮罩（Tiled 风格色块 + Godot 单值语义） */
export function TilePeeringOverlay({ tile, set, enabled = true }: TilePeeringOverlayProps) {
  if (!enabled) return null;
  const cfg = tile.terrain ?? defaultTileTerrain(set);
  const reduced = new Set(reducedCornerKeys(set.mode, cfg.terrain, cfg.peeringBits));
  const baseName = set.terrains.find((t) => t.id === cfg.terrain)?.name ?? String(cfg.terrain);
  return (
    <svg style={{ opacity: tile.terrain && cfg.enabled !== false ? 1 : 0.55 }} className="tile-peering-overlay" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <pattern id="peering-empty-hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="8" height="8" fill="rgba(20,22,28,0.55)" />
          <line x1="0" y1="0" x2="0" y2="8" stroke="rgba(210,215,225,0.45)" strokeWidth="2" />
        </pattern>
      </defs>
      {regionSpecs(set.mode).map(({ key, path }) => {
        const bit = key === 'center' ? cfg.terrain : cfg.peeringBits[key];
        const value = bit === EMPTY_TERRAIN ? 'empty' : bit;
        const isReduced = key !== 'center' && reduced.has(key as SampleKey);
        const colors = regionColors(value, set);
        const name = value === undefined ? '未配置' : value === 'empty' ? '空白' : set.terrains.find((t) => t.id === value)?.name ?? `地形 ${value}`;
        const sides = isReduced ? `（3×3 minimal 归约：需两侧边位均为「${baseName}」才生效）` : '';
        return (
          <path
            key={key}
            transform={set.geometry === 'iso' ? 'matrix(.5 .5 -.5 .5 50 0)' : undefined}
            d={path}
            className={`peering-region ${isReduced ? 'reduced' : ''} ${value === undefined ? 'unconfigured' : ''}`}
            data-paint-tile={tile.id}
            data-paint-key={isReduced ? undefined : key}
            fill={colors.fill}
            stroke={colors.stroke}
            strokeWidth="1.4"
            vectorEffect="non-scaling-stroke"
          >
            <title>{`${tile.name}${tile.width && tile.height ? ` · ${tile.width}×${tile.height} px` : ''}\n${key === 'center' ? '本格地形' : key}：${name}${sides}`}</title>
          </path>
        );
      })}
    </svg>
  );
}

/** 在 tile 网格容器上统一处理邻接位涂色（支持跨 tile 连续拖动） */
export function usePeeringPaint(options: {
  brush: TerrainPaintValue;
  onPaint: (tileId: Id, target: TerrainPaintTarget, value: TerrainPaintValue) => void;
  onStrokeBegin?: () => void;
  onStrokeEnd?: () => void;
}) {
  const brushRef = useRef(options.brush);
  brushRef.current = options.brush;
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const draggingRef = useRef(false);
  const lastRef = useRef('');

  const paintAt = (el: Element | null, buttons: number) => {
    const path = el?.closest<SVGPathElement>('[data-paint-key]');
    if (!path) return;
    const tileId = path.dataset.paintTile;
    const key = path.dataset.paintKey as TerrainPaintTarget | undefined;
    if (!tileId || !key) return;
    const value: TerrainPaintValue = (buttons & 2) !== 0 ? 'empty' : brushRef.current;
    const sig = `${tileId}|${key}|${value}`;
    if (sig === lastRef.current) return;
    lastRef.current = sig;
    optionsRef.current.onPaint(tileId, key, value);
  };

  const moveDrag = (e: PointerEvent) => {
    if (!draggingRef.current || e.buttons === 0) return;
    paintAt(document.elementFromPoint(e.clientX, e.clientY), e.buttons);
  };
  const endDrag = () => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    lastRef.current = '';
    window.removeEventListener('pointermove', moveDrag);
    window.removeEventListener('pointerup', endDrag);
    window.removeEventListener('pointercancel', endDrag);
    optionsRef.current.onStrokeEnd?.();
  };

  return {
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      // Shift 留给地块拖动换位；不捕获指针，保证双击进入像素编辑仍可用
      if (!e.isPrimary || e.shiftKey) return;
      if (!(e.target as Element).closest?.('[data-paint-key]')) return;
      e.stopPropagation();
      draggingRef.current = true;
      lastRef.current = '';
      window.addEventListener('pointermove', moveDrag);
      window.addEventListener('pointerup', endDrag);
      window.addEventListener('pointercancel', endDrag);
      optionsRef.current.onStrokeBegin?.();
      paintAt(e.target as Element, e.buttons);
    },
    onContextMenu: (e: ReactMouseEvent<HTMLElement>) => {
      if (!(e.target as Element).closest?.('[data-paint-key]')) return;
      e.preventDefault();
      e.stopPropagation();
      paintAt(e.target as Element, 2);
    },
  };
}

/** 地形画笔条：选地形 / 空白(-1)，左键涂、右键空白 */
export function TerrainPaintBar(props: {
  set: TerrainSetDef;
  brush: TerrainPaintValue;
  onChange: (brush: TerrainPaintValue) => void;
}) {
  const { set, brush, onChange } = props;
  return (
    <div className="terrain-paint-bar">
      <div className="terrain-paint-swatches">
        {set.terrains.map((t) => (
          <button
            key={t.id}
            type="button"
            className={`terrain-paint-swatch ${brush === t.id ? 'active' : ''}`}
            title={`涂「${t.name}」`}
            aria-label={`涂 ${t.name}`}
            style={{ backgroundColor: `rgb(${t.color[0]}, ${t.color[1]}, ${t.color[2]})` }}
            onClick={() => onChange(t.id)}
          />
        ))}
        <button
          type="button"
          className={`terrain-paint-special ${brush === 'empty' ? 'active' : ''}`}
          title="涂空白（-1，表示邻接空格）"
          onClick={() => onChange('empty')}
        >空白</button>
      </div>
      <div className="panel-hint">左键涂色并启用拼接 · 右键空白 · Shift+拖动换位</div>
    </div>
  );
}

export function TileTerrainEditor({ tile, terrainSet: set, onChange }: TileTerrainEditorProps) {
  if (!tile || !set) return <div className="panel-hint">选择一张 Tile 查看属性</div>;
  const cfg = tile.terrain;
  const enabled = !!cfg && cfg.enabled !== false;
  return (
    <div className="tile-terrain-editor">
      <label className="check-label">
        <input type="checkbox" checked={enabled} onChange={e => onChange(tile.id, {
          ...(cfg ?? defaultTileTerrain(set)), enabled: e.target.checked,
        })} />参与自动拼接
      </label>
      {enabled && cfg ? <>
        <div className="panel-hint">{AUTOTILE_MODE_LABELS[set.mode]} · {set.mode === 'dual-corner' ? '只涂四角' : '涂中心设置本格地形'}</div>
        {!completeRule(set, cfg) && <div className="panel-hint">规则不完整或地形已删除，请编辑规则补齐。</div>}
        <label className="mini-field" title="相同组合的多张 Tile 按权重随机出现">
          随机权重<input type="number" min={0.01} max={100} step={0.1} value={cfg.probability}
            onChange={e => onChange(tile.id, { ...cfg, probability: Math.min(100, Math.max(0.01, Number(e.target.value) || 1)) })} />
        </label>
      </> : <div className="panel-hint">仅用于手动层。绘制规则会开启自动拼接。</div>}
    </div>
  );
}
