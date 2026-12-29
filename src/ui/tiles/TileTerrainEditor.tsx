import type { PointerEvent as ReactPointerEvent, MouseEvent as ReactMouseEvent } from 'react';
import { useRef, useState } from 'react';
import type { SampleKey } from '../../tiles/geometry';
import type { CanvasDocument, Id, TerrainSetDef, TileTerrainConfig } from '../../types';
import { reducedCornerKeys } from '../../tiles/autotile/godot';
import { EMPTY_TERRAIN, type TerrainId } from '../../tiles/autotile/model';
import {
  addTerrain, canAddTerrain, canRemoveTerrain, countTerrainRefs, countTerrainSetRefs,
  removeTerrain, renameTerrain, setBaseTerrain, setTerrainColor,
} from '../../tiles/terrain/model';
import { ColorButton } from '../ColorPicker';
import { Icon } from '../icons';

export interface TerrainEditableTile {
  id: Id;
  name: string;
  width?: number;
  height?: number;
  terrain?: TileTerrainConfig;
}

export type TerrainPaintValue = TerrainId | 'empty' | 'any';
export type TerrainPaintTarget = SampleKey | 'center';

export interface TileTerrainPaint {
  active: boolean;
  brush: TerrainPaintValue;
}

export interface TileTerrainEditorProps {
  tile: TerrainEditableTile | null;
  terrainSets: TerrainSetDef[];
  onChange: (tileId: Id, config: TileTerrainConfig) => void;
  onManageTerrainSets: (id?: Id) => void;
  paint?: TileTerrainPaint | null;
  onPaintChange?: (next: TileTerrainPaint) => void;
  /** 外部（Tile 网格顶部）已提供画笔条时隐藏重复控件 */
  showPaintBar?: boolean;
  /** 地形集列表管理（颜色即绘制邻接位时的覆盖颜色） */
  doc?: CanvasDocument | null;
  tileRefCount?: (setId: Id) => number;
  onChangeSet?: (set: TerrainSetDef) => void;
  onCreateSet?: () => void;
  onDeleteSet?: (id: Id) => void;
  onSelectSet?: (id: Id) => void;
}

const MODE_LABELS: Record<TerrainSetDef['mode'], string> = {
  'dual-corner': '4 角 / 双网格 tile16',
  blob: 'blob47（8 邻位，3×3 minimal 归约）',
  edge: '4 边（16）',
};

/** 遮罩区域几何：SVG viewBox 0 0 100 100，角/边圆角留缝，双网格四角以圆弧无缝相接 */
interface RegionSpec { key: TerrainPaintTarget; path: string }

const CENTER_SQUARE = 'M 28 28 H 72 V 72 H 28 Z';
const CENTER_DOT = 'M 50 41 A 9 9 0 1 0 50 59 A 9 9 0 1 0 50 41 Z';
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
  if (mode === 'dual-corner') return [...DUAL_REGIONS, { key: 'center', path: CENTER_DOT }];
  const regions = [...EDGE_REGIONS];
  if (mode === 'blob') regions.push(...CORNER_REGIONS);
  regions.push({ key: 'center', path: CENTER_SQUARE });
  return regions;
}

export function paintValueToBit(value: TerrainPaintValue): TerrainId | undefined {
  return value === 'empty' ? EMPTY_TERRAIN : value === 'any' ? undefined : value;
}

export function bitToPaintValue(value: TerrainId | undefined): TerrainPaintValue {
  return value === undefined ? 'any' : value === EMPTY_TERRAIN ? 'empty' : value;
}

/** 切换地形集后修正失效画笔（保留空白 / 任意工具） */
export function normalizeBrush(brush: TerrainPaintValue, set: TerrainSetDef | null): TerrainPaintValue {
  if (!set || brush === 'empty' || brush === 'any') return brush;
  return set.terrains.some((t) => t.id === brush) ? brush : set.baseTerrain;
}

function terrainColor(set: TerrainSetDef | undefined, id: TerrainId): string | undefined {
  const c = set?.terrains.find((t) => t.id === id)?.color;
  return c ? `rgb(${c[0]}, ${c[1]}, ${c[2]})` : undefined;
}

function regionColors(value: TerrainPaintValue, set: TerrainSetDef | undefined): { fill: string; stroke: string } {
  if (value === 'empty') return { fill: 'url(#peering-empty-hatch)', stroke: 'var(--border-strong)' };
  if (value === 'any') return { fill: 'transparent', stroke: 'rgba(160,160,170,0.45)' };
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
  const cfg = tile.terrain;
  if (!enabled || !cfg || cfg.terrainSetId !== set.id) return null;
  const reduced = new Set(reducedCornerKeys(set.mode, cfg.terrain, cfg.peeringBits));
  const baseName = set.terrains.find((t) => t.id === cfg.terrain)?.name ?? String(cfg.terrain);
  return (
    <svg className="tile-peering-overlay" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <pattern id="peering-empty-hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="8" height="8" fill="rgba(20,22,28,0.55)" />
          <line x1="0" y1="0" x2="0" y2="8" stroke="rgba(210,215,225,0.45)" strokeWidth="2" />
        </pattern>
      </defs>
      {regionSpecs(set.mode).map(({ key, path }) => {
        const value: TerrainPaintValue = key === 'center'
          ? cfg.terrain
          : bitToPaintValue(cfg.peeringBits[key]);
        const isReduced = key !== 'center' && reduced.has(key as SampleKey);
        const colors = regionColors(value, set);
        const name = value === 'any' ? '任意' : value === 'empty' ? '空白' : set.terrains.find((t) => t.id === value)?.name ?? `地形 ${value}`;
        const sides = isReduced ? `（3×3 minimal 归约：需两侧边位均为「${baseName}」才生效）` : '';
        return (
          <path
            key={key}
            d={path}
            className={`peering-region ${isReduced ? 'reduced' : ''} ${value === 'any' ? 'any' : ''}`}
            data-paint-tile={tile.id}
            data-paint-key={key}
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

  const paintAt = (el: Element | null, buttons: number, altKey: boolean) => {
    const path = el?.closest<SVGPathElement>('[data-paint-key]');
    if (!path) return;
    const tileId = path.dataset.paintTile;
    const key = path.dataset.paintKey as TerrainPaintTarget | undefined;
    if (!tileId || !key) return;
    const value: TerrainPaintValue = (buttons & 2) !== 0 ? 'empty' : altKey ? 'any' : brushRef.current;
    const sig = `${tileId}|${key}|${value}`;
    if (sig === lastRef.current) return;
    lastRef.current = sig;
    optionsRef.current.onPaint(tileId, key, value);
  };

  const moveDrag = (e: PointerEvent) => {
    if (!draggingRef.current || e.buttons === 0) return;
    paintAt(document.elementFromPoint(e.clientX, e.clientY), e.buttons, e.altKey);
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
      paintAt(e.target as Element, e.buttons, e.altKey);
    },
    onContextMenu: (e: ReactMouseEvent<HTMLElement>) => {
      if (!(e.target as Element).closest?.('[data-paint-key]')) return;
      e.preventDefault();
      e.stopPropagation();
      paintAt(e.target as Element, 2, false);
    },
  };
}

/** 地形画笔条：选地形 / 空白(-1) / 任意(清除)，左键涂、右键空白、Alt+左键清除 */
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
        <button
          type="button"
          className={`terrain-paint-special ${brush === 'any' ? 'active' : ''}`}
          title="清除为任意（不限制该方向邻接）"
          onClick={() => onChange('any')}
        >任意</button>
      </div>
      <div className="panel-hint">左键涂邻接位 · 右键空白 · Alt+左键任意 · Shift+拖动换位 · 双击编辑像素</div>
    </div>
  );
}

const SET_MODE_LABELS: Record<TerrainSetDef['mode'], string> = {
  'dual-corner': '4角',
  blob: '8邻',
  edge: '4边',
};

export interface TerrainSetListProps {
  terrainSets: TerrainSetDef[];
  activeSetId: Id | null;
  doc?: CanvasDocument | null;
  tileRefCount?: (setId: Id) => number;
  onChangeSet: (set: TerrainSetDef) => void;
  onCreateSet: () => void;
  onDeleteSet: (id: Id) => void;
  onSelectSet?: (id: Id) => void;
  onManageSet?: (id: Id) => void;
}

/** 地形集列表：每项为地形集，展开管理地形种类与颜色（颜色决定邻接位遮罩覆盖色） */
export function TerrainSetList(props: TerrainSetListProps) {
  const { terrainSets, activeSetId, doc, onChangeSet, onCreateSet, onDeleteSet, onManageSet } = props;
  const [expanded, setExpanded] = useState<Id | null>(activeSetId ?? terrainSets[0]?.id ?? null);
  const [confirmTerrain, setConfirmTerrain] = useState<{ setId: Id; terrainId: TerrainId } | null>(null);
  const refCount = (setId: Id) => doc ? countTerrainSetRefs(doc, setId) : props.tileRefCount?.(setId) ?? 0;

  return (
    <div className="terrain-set-list">
      <div className="studio-section-head">
        <strong>地形集</strong>
        <span className="tab-spacer" />
        <button type="button" className="small-btn" title="新建地形集" onClick={onCreateSet}>+ 新建</button>
        {onManageSet && activeSetId && (
          <button type="button" className="small-btn" title="设置地形集模式与 tile 尺寸" onClick={() => onManageSet(activeSetId)}>设置…</button>
        )}
      </div>
      <div className="terrain-set-list-items">
        {terrainSets.map((set) => {
          const open = expanded === set.id;
          const refs = refCount(set.id);
          return (
            <div key={set.id} className={`terrain-set-item ${activeSetId === set.id ? 'active' : ''}`}>
              <div
                className="terrain-set-item-head"
                onClick={() => { setExpanded(open ? null : set.id); props.onSelectSet?.(set.id); }}
                title={refs > 0 ? `被 ${refs} 处引用 · 点击${open ? '折叠' : '展开'}` : `点击${open ? '折叠' : '展开'}`}
              >
                <span className={`terrain-set-caret ${open ? 'expanded' : ''}`}><Icon name="chevron" size={10} /></span>
                <span className="terrain-set-item-name">{set.name}</span>
                <span className="hint mono">{SET_MODE_LABELS[set.mode]}</span>
                <button
                  type="button" className="icon-btn terrain-set-del"
                  disabled={refs > 0}
                  title={refs > 0 ? `该地形集被 ${refs} 处引用，无法删除` : '删除地形集'}
                  onClick={(e) => { e.stopPropagation(); onDeleteSet(set.id); }}
                ><Icon name="trash" size={11} /></button>
              </div>
              {open && (
                <div className="terrain-set-item-body">
                  <input
                    type="text" className="terrain-set-name-input" value={set.name}
                    title="地形集名称"
                    onChange={(e) => { const name = e.target.value.trim(); if (name) onChangeSet({ ...set, name }); }}
                  />
                  {set.terrains.map((t) => {
                    const tRefs = doc ? countTerrainRefs(doc, set, t.id).total : 0;
                    const confirming = confirmTerrain?.setId === set.id && confirmTerrain.terrainId === t.id;
                    return (
                      <div key={t.id} className="terrain-set-list-row">
                        <ColorButton
                          value={t.color}
                          onChange={(color) => onChangeSet(setTerrainColor(set, t.id, color))}
                          title={`设置「${t.name}」的覆盖颜色（决定绘制邻接位时的遮罩颜色）`}
                        />
                        <input
                          type="text" className="terrain-name" value={t.name}
                          onChange={(e) => onChangeSet(renameTerrain(set, t.id, e.target.value))}
                        />
                        <label className="check-label" title="底地形：新建 Tilemap 自动层的填充地形">
                          <input
                            type="radio" name={`base-${set.id}`}
                            checked={set.baseTerrain === t.id}
                            onChange={() => onChangeSet(setBaseTerrain(set, t.id))}
                          />底
                        </label>
                        {canRemoveTerrain(set) && (confirming ? (
                          <span className="terrain-delete-confirm">
                            <button type="button" className="small-btn" onClick={() => { onChangeSet(removeTerrain(set, t.id)); setConfirmTerrain(null); }}>确认</button>
                            <button type="button" className="small-btn" onClick={() => setConfirmTerrain(null)}>取消</button>
                          </span>
                        ) : (
                          <button
                            type="button" className="icon-btn"
                            title={tRefs > 0 ? `被 ${tRefs} 处引用，删除后按缺失兜底` : '删除地形（id 不复用）'}
                            onClick={() => tRefs > 0 ? setConfirmTerrain({ setId: set.id, terrainId: t.id }) : onChangeSet(removeTerrain(set, t.id))}
                          ><Icon name="trash" size={11} /></button>
                        ))}
                      </div>
                    );
                  })}
                  {canAddTerrain(set) && (
                    <button type="button" className="small-btn" onClick={() => onChangeSet(addTerrain(set))}>+ 地形</button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** 逐 tile 地形配置（D-056）：涂色模式下直接在 Tile 缩略图覆盖遮罩，不再逐格点击循环 */
export function TileTerrainEditor(props: TileTerrainEditorProps) {
  const { tile, terrainSets, onChange, onManageTerrainSets, paint, onPaintChange } = props;
  const showBar = props.showPaintBar !== false;
  const cfg = tile?.terrain;
  const set = terrainSets.find((s) => s.id === cfg?.terrainSetId);
  const painting = !!paint?.active && !!onPaintChange && !!set;

  function update(patch: Partial<TileTerrainConfig>) {
    if (!tile || !cfg) return;
    onChange(tile.id, { ...cfg, ...patch });
  }

  return (
    <div className="tile-terrain-editor">
      <div className="studio-side-head">
        <strong>地形配置</strong>
        <button type="button" className="small-btn" onClick={() => onManageTerrainSets()}>地形集…</button>
      </div>
      {props.onChangeSet && props.onCreateSet && props.onDeleteSet && (
        <TerrainSetList
          terrainSets={terrainSets}
          activeSetId={cfg?.terrainSetId ?? terrainSets[0]?.id ?? null}
          doc={props.doc}
          tileRefCount={props.tileRefCount}
          onChangeSet={props.onChangeSet}
          onCreateSet={props.onCreateSet}
          onDeleteSet={props.onDeleteSet}
          onSelectSet={props.onSelectSet}
          onManageSet={onManageTerrainSets}
        />
      )}
      {!tile && <div className="panel-hint">先选中一个 Tile 以设置其地形与邻接位</div>}
      {tile && !cfg && (
        <div className="panel-hint">该 Tile 尚未归属地形集，请新建地形集后再按模板创建 Tile</div>
      )}
      {tile && cfg && set && (
        <>
          <label className="mini-field">地形集
            <select value={cfg.terrainSetId} onChange={(e) => {
              const nextSet = terrainSets.find((s) => s.id === e.target.value);
              if (nextSet) onChange(tile.id, { ...cfg, terrainSetId: nextSet.id, terrain: nextSet.baseTerrain, peeringBits: {} });
            }}>
              {terrainSets.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          <div className="terrain-row">
            <label className="mini-field">本格地形
              <select value={cfg.terrain} onChange={(e) => update({ terrain: Number(e.target.value) })}>
                {set.terrains.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </label>
            <label className="mini-field" title="概率系数（相对权重，默认 1）：满足同一邻接位的多张 Tile 按此比例随机出现">
              概率<input type="number" min={0.01} max={100} step={0.1} value={cfg.probability} onChange={(e) => update({ probability: Math.max(0.01, Number(e.target.value) || 1) })} />
            </label>
          </div>
          <div className="panel-hint">邻接位（{MODE_LABELS[set.mode]}）</div>
          {showBar && painting && paint && (
            <TerrainPaintBar set={set} brush={paint.brush} onChange={(brush) => onPaintChange({ ...paint, brush })} />
          )}
          {showBar && !painting && <div className="panel-hint">可通过 Tile 集菜单进入「绘制邻接位」</div>}
          {set.mode === 'blob' && <div className="panel-hint">角位仅在两侧边位为本格地形时生效（3×3 minimal 归约，归约角在遮罩上灰显）</div>}
        </>
      )}
    </div>
  );
}
