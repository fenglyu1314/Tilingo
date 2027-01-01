import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import type { PaletteActionPayload } from '../ipc/panels';
import { compositeCanvas } from '../model/document';
import { MAX_SWATCH_SIZE, MIN_SWATCH_SIZE, PALETTE_SORT_MODES, type PaletteSnapshot, type PaletteSortMode } from '../model/palette';
import type { CanvasDocument, CanvasLayer, Id, RGBA, TerrainSetDef, TileInstance, TileTerrainConfig } from '../types';
import {
  normalizeBrush, TerrainPaintBar, TilePeeringOverlay, TileTerrainEditor, usePeeringPaint,
  type TerrainPaintTarget, type TerrainPaintValue, type TileTerrainPaint,
} from './tiles/TileTerrainEditor';
import {
  ColorButton, dragHandlers, hsvToRgb, parseHexColor, rgbToHsv,
  rgbaToCss, rgbaToHex, sameRgba, SliderRow, type ColorTarget, type Hsv,
} from './ColorPicker';
import { ContextMenu, type ContextMenuItem } from './Dialogs';
import { Icon } from './icons';

function Thumb({ pixels, width, height, size = 32, smooth = false }: { pixels: Uint8ClampedArray; width: number; height: number; size?: number; smooth?: boolean }) {
  return (
    <canvas
      ref={(node) => {
        if (!node) return;
        node.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0);
      }}
      width={width}
      height={height}
      className={`thumb-canvas ${smooth ? 'thumb-smooth' : ''}`}
      style={{ width: size, height: size }}
    />
  );
}

/**
 * 图层行拖拽排序：拖到两行之间的缝隙插入，缝隙高亮、其余行让位、被拖行浮动跟随指针。
 * onReorder 的 toIndex 为底层数组索引（0 = 最底层）。
 * 不使用 HTML5 drag&drop：Tauri 在 Windows 上启用 dragDropEnabled 时会替换 WebView2 的拖拽处理器，禁用 draggable。
 */
const LAYER_DRAG_MS = 160;

interface LayerDragSession {
  id: Id;
  source: HTMLElement;
  container: HTMLElement;
  rest: HTMLElement[];
  ghost: HTMLElement | null;
  line: HTMLElement | null;
  slot: HTMLElement | null;
  grabX: number;
  grabY: number;
  rowLeft: number;
  downX: number;
  downY: number;
  paddingTop: number;
  paddingBottom: string;
  height: number;
  gapPx: number;
  space: number;
  baseTops: number[];
  total: number;
  gap: number;
  started: boolean;
  ending: boolean;
  ghostTimer: number | null;
  settleTimer: number | null;
}

/** 缝隙中心（容器内容坐标）：gap = 0..rest.length，对应插入到第 gap 个剩余行之前 */
const layerDragCenter = (d: LayerDragSession, gap: number): number => {
  const m = d.rest.length;
  if (m === 0) return d.paddingTop + d.space / 2;
  return gap < m ? d.baseTops[gap] + d.space / 2 : d.baseTops[m - 1] + d.height + d.space / 2;
};

/** 松手后被拖行应落入的槽位顶部（容器内容坐标） */
const layerDragSlotTop = (d: LayerDragSession, gap: number): number => {
  const m = d.rest.length;
  if (m === 0) return d.paddingTop;
  return gap < m ? d.baseTops[gap] : d.baseTops[m - 1] + d.height + d.gapPx;
};

const applyLayerGap = (d: LayerDragSession, gap: number) => {
  d.gap = gap;
  d.rest.forEach((row, j) => { row.style.transform = j >= gap ? `translateY(${d.space}px)` : 'translateY(0px)'; });
  if (d.line) d.line.style.top = `${layerDragSlotTop(d, gap) - d.gapPx / 2 - 1}px`;
  if (d.slot) d.slot.style.top = `${layerDragSlotTop(d, gap)}px`;
};

const gapFromPointer = (d: LayerDragSession, clientY: number): number => {
  const cRect = d.container.getBoundingClientRect();
  const y = clientY - cRect.top + d.container.scrollTop;
  let best = 0;
  let dist = Infinity;
  for (let gap = 0; gap <= d.rest.length; gap++) {
    const delta = Math.abs(y - layerDragCenter(d, gap));
    if (delta < dist) { dist = delta; best = gap; }
  }
  return best;
};

const moveLayerGhost = (d: LayerDragSession, x: number, y: number) => {
  if (d.ghost) d.ghost.style.transform = `translate3d(${x}px, ${y}px, 0)`;
};

const cancelLayerTimers = (d: LayerDragSession) => {
  if (d.ghostTimer !== null) window.clearTimeout(d.ghostTimer);
  if (d.settleTimer !== null) window.clearTimeout(d.settleTimer);
  d.ghostTimer = null;
  d.settleTimer = null;
};

/** 还原让位动画留下的 inline 样式；ghost 由落位动画结束后单独移除 */
const clearLayerLayout = (d: LayerDragSession) => {
  const s = d.source.style;
  s.position = ''; s.visibility = ''; s.height = ''; s.padding = ''; s.border = ''; s.overflow = '';
  for (const row of d.rest) { row.style.transform = ''; row.style.transition = ''; }
  d.container.style.position = '';
  d.container.style.paddingBottom = d.paddingBottom;
  d.line?.remove();
  d.slot?.remove();
  d.line = null;
  d.slot = null;
};

const abortLayerDrag = (d: LayerDragSession) => {
  cancelLayerTimers(d);
  clearLayerLayout(d);
  d.ghost?.remove();
  d.ghost = null;
};

/** 进入拖拽：抬起被拖行、塌陷原位（FLIP）、显示插入缝隙 */
const startLayerDrag = (d: LayerDragSession, e: PointerEvent): boolean => {
  const rows = Array.from(d.container.querySelectorAll<HTMLElement>('.layer-row'));
  const from = rows.indexOf(d.source);
  if (from < 0) return false;
  const rects = rows.map((r) => r.getBoundingClientRect());
  const h = rects[from].height;
  const g = rows.length > 1 ? Math.max(0, rects[1].top - rects[0].bottom) : 0;
  d.height = h; d.gapPx = g; d.space = h + g; d.total = rows.length;
  d.rest = rows.filter((_, i) => i !== from);
  d.rowLeft = rects[from].left;

  // 浮动副本：克隆行节点，并复制缩略图 canvas 位图（cloneNode 不带绘制内容）
  const ghost = d.source.cloneNode(true) as HTMLElement;
  ghost.classList.remove('selected');
  ghost.classList.add('layer-drag-ghost');
  const canvases = Array.from(d.source.querySelectorAll('canvas'));
  Array.from(ghost.querySelectorAll('canvas')).forEach((cv, i) => {
    const src = canvases[i];
    const ctx = cv.getContext('2d');
    if (src && ctx) { cv.width = src.width; cv.height = src.height; ctx.drawImage(src, 0, 0); }
  });
  ghost.style.width = `${rects[from].width}px`;
  ghost.style.height = `${h}px`;
  document.body.appendChild(ghost);
  d.ghost = ghost;
  moveLayerGhost(d, e.clientX - d.grabX, e.clientY - d.grabY);

  const cs = getComputedStyle(d.container);
  d.paddingTop = parseFloat(cs.paddingTop) || 0;
  d.paddingBottom = d.container.style.paddingBottom;
  const bottom = parseFloat(cs.paddingBottom) || 0;
  const s = d.source.style;
  s.position = 'absolute'; s.visibility = 'hidden'; s.height = '0px';
  s.padding = '0'; s.border = '0'; s.overflow = 'hidden';
  d.container.style.position = 'relative';
  d.container.style.paddingBottom = `${bottom + d.space}px`;

  // 塌陷后测量基准位置，先让下方行补偿回原位，再过渡到让位后的位置
  const cRect = d.container.getBoundingClientRect();
  d.baseTops = d.rest.map((r) => r.getBoundingClientRect().top - cRect.top + d.container.scrollTop);
  d.rest.forEach((row) => {
    row.style.transition = 'none';
    row.style.transform = rows.indexOf(row) > from ? `translateY(${d.space}px)` : 'translateY(0px)';
  });
  void d.container.offsetHeight;
  d.rest.forEach((row) => { row.style.transition = `transform ${LAYER_DRAG_MS}ms ease`; });
  d.slot = document.createElement('div');
  d.slot.className = 'layer-drop-slot';
  d.slot.style.height = `${h}px`;
  d.slot.style.transition = 'none';
  d.container.appendChild(d.slot);
  d.line = document.createElement('div');
  d.line.className = 'layer-drop-gap';
  d.line.style.transition = 'none';
  d.container.appendChild(d.line);
  applyLayerGap(d, gapFromPointer(d, e.clientY));
  void d.container.offsetHeight;
  window.setTimeout(() => {
    if (d.slot) d.slot.style.transition = '';
    if (d.line) d.line.style.transition = '';
  }, 20);
  return true;
};

const layerDragMove = (e: PointerEvent, d: LayerDragSession | null) => {
  if (!d || d.ending) return;
  if (!d.started) {
    if (Math.hypot(e.clientX - d.downX, e.clientY - d.downY) <= 4) return;
    if (!startLayerDrag(d, e)) return;
    d.started = true;
    return;
  }
  moveLayerGhost(d, e.clientX - d.grabX, e.clientY - d.grabY);
  const gap = gapFromPointer(d, e.clientY);
  if (gap !== d.gap) applyLayerGap(d, gap);
};

/** 松手：副本滑入槽位，提交排序；等列表顺序落地后清掉让位样式 */
const finishLayerDrag = (d: LayerDragSession, onReorder: (id: Id, toIndex: number) => void) => {
  d.ending = true;
  const gap = d.gap;
  const cRect = d.container.getBoundingClientRect();
  const y = cRect.top - d.container.scrollTop + layerDragSlotTop(d, gap);
  if (d.ghost) {
    d.ghost.style.transition = `transform ${LAYER_DRAG_MS}ms ease, opacity ${LAYER_DRAG_MS}ms ease`;
    moveLayerGhost(d, d.rowLeft, y);
  }
  onReorder(d.id, d.total - 1 - gap);
  let tries = 40;
  const settle = () => {
    if (d.line === null) return;
    const rows = Array.from(d.container.querySelectorAll<HTMLElement>('.layer-row'));
    if (rows[gap] === d.source || tries-- <= 0) { clearLayerLayout(d); return; }
    d.settleTimer = window.setTimeout(settle, 16);
  };
  settle();
  d.ghostTimer = window.setTimeout(() => { d.ghost?.remove(); d.ghost = null; }, LAYER_DRAG_MS + 20);
};

export function useLayerDrag(onReorder: (id: Id, toIndex: number) => void, onSelect: (id: Id) => void) {
  const dragging = useRef<LayerDragSession | null>(null);
  const callbacks = useRef({ onReorder, onSelect });
  callbacks.current = { onReorder, onSelect };

  useEffect(() => {
    const onMove = (e: PointerEvent) => layerDragMove(e, dragging.current);
    const onUp = () => {
      const d = dragging.current;
      dragging.current = null;
      if (d?.started) finishLayerDrag(d, callbacks.current.onReorder);
    };
    const onCancel = () => {
      const d = dragging.current;
      dragging.current = null;
      if (d?.started) abortLayerDrag(d);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      const d = dragging.current;
      if (d?.started) abortLayerDrag(d);
    };
  }, []);

  const rowDrag = (id: Id) => ({
    'data-layer-id': id,
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
      const active = dragging.current;
      if (active?.started) abortLayerDrag(active);
      const el = e.currentTarget;
      const container = el.parentElement;
      if (!container) return;
      const rect = el.getBoundingClientRect();
      callbacks.current.onSelect(id);
      dragging.current = {
        id, source: el, container, rest: [], ghost: null, line: null, slot: null,
        grabX: e.clientX - rect.left, grabY: e.clientY - rect.top,
        rowLeft: rect.left, downX: e.clientX, downY: e.clientY,
        paddingTop: 0, paddingBottom: '', height: 0, gapPx: 0, space: 0,
        baseTops: [], total: 0, gap: -1, started: false, ending: false,
        ghostTimer: null, settleTimer: null,
      };
    },
  });
  return { rowDrag };
}

export interface LayerFooterProps {
  disabled?: boolean;
  canDelete: boolean;
  onDelete: () => void;
  onAddPixelLayer: () => void;
  onAddTileLayer: () => void;
  onAddReferenceLayer: () => void;
  onImportReference: () => void;
  /** Tile 单独编辑时为 false：Tile 内部不允许新建 Tile 图层（D-031） */
  allowTileLayer?: boolean;
}

/** 图层面板底部：单个「添加图层」下拉 + 删除当前选中图层 */
export function LayerFooter(props: LayerFooterProps) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const items: ContextMenuItem[] = [
    { label: '像素图层', action: props.onAddPixelLayer },
    { label: 'Tile 图层', action: props.onAddTileLayer, disabled: props.allowTileLayer === false },
    { label: '参考图图层…', action: props.onAddReferenceLayer },
    { label: 'divider', divider: true },
    { label: '导入参考图…', action: props.onImportReference },
  ];
  return (
    <>
      <div className="panel-footer two-actions">
        <button
          type="button" disabled={props.disabled} title="添加图层：选择图层类型"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setMenu({ x: Math.max(4, Math.min(r.left, window.innerWidth - 190)), y: Math.max(4, r.top - 136) });
          }}
        ><Icon name="plus" size={12} /> 添加图层 ▾</button>
        <button type="button" disabled={!props.canDelete} title="删除当前选中图层" onClick={props.onDelete}>
          <Icon name="trash" size={12} /> 删除
        </button>
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}
    </>
  );
}

export interface LayerPanelProps {
  layers: CanvasLayer[];
  activeLayerId: Id | null;
  onSelectLayer: (id: Id) => void;
  onAddPixelLayer: () => void;
  onAddTileLayer: () => void;
  onAddReferenceLayer: () => void;
  onImportReference: () => void;
  onDeleteLayer: () => void;
  onToggleLayer: (id: Id) => void;
  onReorderLayer: (id: Id, toIndex: number) => void;
  onOpacity: (id: Id, opacity: number) => void;
  allowTileLayer?: boolean;
}

export function LayerPanel(props: LayerPanelProps) {
  const active = props.layers.find((l) => l.id === props.activeLayerId) ?? props.layers[props.layers.length - 1];
  const { rowDrag } = useLayerDrag(props.onReorderLayer, props.onSelectLayer);
  return (
    <div className="layer-panel-body">
      <div className="layer-controls">
        <label className="mini-field"><span>混合</span><select disabled value="normal"><option>正常</option></select></label>
        <label className="mini-field opacity-field">
          <span>不透明度</span>
          <input
            type="range" min={0} max={1} step={0.05}
            value={active?.opacity ?? 1}
            disabled={!active}
            onChange={(e) => active && props.onOpacity(active.id, Number(e.target.value))}
          />
          <span className="mono">{Math.round((active?.opacity ?? 1) * 100)}%</span>
        </label>
      </div>
      <div className="layer-rows">
        {[...props.layers].reverse().map((layer) => (
          <div
            key={layer.id}
            className={`layer-row ${layer.id === props.activeLayerId ? 'selected' : ''}`}
            title="拖动可调整图层顺序"
            {...rowDrag(layer.id)}
          >
            <button
              type="button" className="icon-btn" title={layer.visible ? '隐藏图层' : '显示图层'}
              onClick={(e) => { e.stopPropagation(); props.onToggleLayer(layer.id); }}
            ><Icon name={layer.visible ? 'eye' : 'eyeOff'} size={14} /></button>
            {layer.type === 'pixel'
              ? <Thumb pixels={layer.rgba} width={layer.width} height={layer.height} size={24} smooth={layer.role === 'reference'} />
              : <div className="tile-layer-icon">▦</div>}
            <span className="layer-title">{layer.name}{layer.type === 'tile' ? ` (${layer.tiles.length})` : layer.role === 'reference' ? ` (${layer.resolutionScale}×)` : ''}</span>
          </div>
        ))}
      </div>
      <LayerFooter
        disabled={!props.layers.length}
        canDelete={!!active && props.layers.length > 1}
        onDelete={props.onDeleteLayer}
        onAddPixelLayer={props.onAddPixelLayer}
        onAddTileLayer={props.onAddTileLayer}
        onAddReferenceLayer={props.onAddReferenceLayer}
        onImportReference={props.onImportReference}
        allowTileLayer={props.allowTileLayer}
      />
    </div>
  );
}

/** 只滚动缩略图区域，不改变外层停靠列的位置。 */
export function useTileGrid(id: Id | null, painting: boolean, inspect: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const grid = ref.current;
    if (!grid || !id || painting) return;
    const item = grid.querySelector<HTMLElement>('[aria-current="true"]')?.getBoundingClientRect();
    if (!item) return;
    const bounds = grid.getBoundingClientRect();
    if (item.top < bounds.top) grid.scrollTop += item.top - bounds.top - 3;
    else if (item.bottom > bounds.bottom) grid.scrollTop += item.bottom - bounds.bottom + 3;
  }, [id, painting, inspect]);
  return ref;
}

export interface TileSetPanelProps {
  tiles: TileInstance[];
  selectedIds: ReadonlySet<Id>;
  activeTileId: Id | null;
  terrainSet: TerrainSetDef | null;
  onSelectTile: (id: Id, toggle?: boolean) => void;
  onEnterEdit: (id: Id) => void;
  onAddTile: () => void;
  onCreateFromTemplate: () => void;
  onContextMenu: (tileId: Id, x: number, y: number) => void;
  onTerrainChange: (tileId: Id, config: TileTerrainConfig) => void;
  onManageTerrainSet: () => void;
  onReorderTile: (fromIndex: number, toIndex: number) => void;
  paint: TileTerrainPaint;
  onPaintChange: (next: TileTerrainPaint) => void;
  onPaintTile: (tileId: Id, target: TerrainPaintTarget, value: TerrainPaintValue) => void;
  onPaintBegin?: () => void;
  onPaintEnd?: () => void;
  doc?: CanvasDocument | null;
  onChangeSet?: (set: TerrainSetDef) => void;
}

/** Tile 图集：默认调色板式紧凑排布便于选中；经菜单进入「绘制邻接位」后压暗并叠遮罩 */
export function TileSetPanel(props: TileSetPanelProps) {
  const active = props.tiles.find((t) => t.id === props.activeTileId) ?? null;
  const paintSet = props.terrainSet;
  const [inspect, setInspect] = useState(false);
  const painting = props.paint.active && !!paintSet;
  const grid = useTileGrid(props.activeTileId, painting, inspect);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const suppressClickRef = useRef(false);
  const { swatchDrag } = useSwatchDrag(
    (fromIndex, toIndex) => props.onReorderTile(fromIndex, toIndex),
    true,
    () => {
      suppressClickRef.current = true;
      window.setTimeout(() => { suppressClickRef.current = false; }, 0);
    },
    { itemSelector: '.tile-slot:not(.add-slot)', ghostClass: 'tile-drag-ghost', keyAttr: 'tileId', requireShift: painting },
  );
  const paintHandlers = usePeeringPaint({
    brush: props.paint.brush,
    onPaint: (tileId, target, value) => {
      props.onPaintTile(tileId, target, value);
      if (tileId !== props.activeTileId) props.onSelectTile(tileId);
    },
    onStrokeBegin: props.onPaintBegin,
    onStrokeEnd: props.onPaintEnd,
  });
  const brush = normalizeBrush(props.paint.brush, paintSet);
  return (
    <div className="tile-set-panel-body">
      <div className="tile-set-terrain-bar">
        <span className="hint">{props.selectedIds.size ? `已选 ${props.selectedIds.size} / ` : 'Tile '}{props.tiles.length}</span>
        {painting ? <button type="button" className="small-btn active" onClick={() => props.onPaintChange({ ...props.paint, active: false })}>结束绘制</button> :
        <button type="button" className={inspect ? 'small-btn active' : 'small-btn'}
          aria-expanded={inspect && !painting}
          onClick={() => setInspect(v => !v)}>地形配置 {inspect ? '▾' : '▸'}</button>}
        <button
          type="button"
          className="icon-btn"
          title="Tile 集菜单"
          aria-label="Tile 集菜单"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setMenu({ x: r.right - 140, y: r.bottom + 2 });
          }}
        ><Icon name="chevron" size={12} /></button>
      </div>
      {menu && (
        <ContextMenu
          x={menu.x} y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            { label: '从模板创建 Tile…', action: props.onCreateFromTemplate },
            { label: 'divider', divider: true },
            {
              label: painting ? '✓ 绘制邻接位（退出）' : '绘制邻接位',
              disabled: !paintSet,
              action: () => props.onPaintChange({ active: !painting, brush }),
            },
          ]}
        />
      )}
      {painting && paintSet && (
        <TerrainPaintBar set={paintSet} brush={brush} onChange={(b) => props.onPaintChange({ active: true, brush: b })} />
      )}
      <div ref={grid} className={`tile-grid ${painting ? 'painting' : ''}`} {...(painting ? paintHandlers : {})}>
        {props.tiles.map((tile, index) => {
          const set = paintSet;
          const terrainName = tile.terrain ? set?.terrains.find((t) => t.id === tile.terrain?.terrain)?.name ?? `地形 ${tile.terrain.terrain}` : '未归属';
          const bits = tile.terrain ? Object.values(tile.terrain.peeringBits).filter((v) => v !== undefined) : [];
          const empty = bits.filter((v) => v === -1).length;
          const tips = painting
            ? '左键涂 · Shift+拖动换位 · 右键空白 · Alt+左键任意 · 双击编辑像素'
            : '单击选中 · Ctrl 单击多选 · 拖动换位 · 双击编辑像素 · 右键菜单';
          const detail = `${tile.name}\n${tile.width}×${tile.height} px · ID ${tile.id.slice(0, 8)}\n本格 ${terrainName}\n邻接位 ${bits.length} 项（空白 ${empty}）\n${tips}`;
          return (
            <button
              key={tile.id}
              type="button"
              data-tile-id={tile.id}
              className={`tile-slot ${props.selectedIds.has(tile.id) ? 'selected' : ''}`}
              {...swatchDrag(index, tile.id)}
              aria-current={tile.id === props.activeTileId}
              aria-pressed={props.selectedIds.has(tile.id)}
              onClick={e => { if (!suppressClickRef.current) props.onSelectTile(tile.id, !painting && e.ctrlKey); }}
              onDoubleClick={() => props.onEnterEdit(tile.id)}
              onContextMenu={(e) => {
                if (painting && (e.target as Element).closest?.('[data-paint-key]')) return;
                e.preventDefault(); props.onContextMenu(tile.id, e.clientX, e.clientY);
              }}
              title={detail}
            >
              <span className="tile-thumb-wrap">
                <Thumb pixels={compositeCanvas(tile)} width={tile.width} height={tile.height} size={40} />
                {painting && set && <TilePeeringOverlay tile={tile} set={set} />}
              </span>
            </button>
          );
        })}
        <button type="button" className="tile-slot add-slot" onClick={props.onAddTile} title="新建单个 Tile">
          <Icon name="plus" size={18} />
        </button>
      </div>
      {inspect && !painting && <TileTerrainEditor
        tile={active}
        terrainSet={props.terrainSet}
        onChange={props.onTerrainChange}
        onManageTerrainSet={props.onManageTerrainSet}
        paint={props.paint}
        onPaintChange={props.onPaintChange}
        showPaintBar={false}
        doc={props.doc}
        onChangeSet={props.onChangeSet}
      />}
    </div>
  );
}

const SWATCH_DRAG_MS = 160;

interface SwatchDragSession {
  source: HTMLElement;
  container: HTMLElement;
  cells: HTMLElement[];
  fromIndex: number;
  itemKey: string;
  keyAttr: string;
  itemSelector: string;
  ghostClass: string;
  slotCount: number;
  cols: number;
  originX: number;
  originY: number;
  stepX: number;
  stepY: number;
  cellW: number;
  cellH: number;
  baseLefts: number[];
  baseTops: number[];
  grabX: number;
  grabY: number;
  downX: number;
  downY: number;
  ghost: HTMLElement | null;
  slot: HTMLElement | null;
  gap: number;
  started: boolean;
  ending: boolean;
  ghostTimer: number | null;
  settleTimer: number | null;
}

/** 2D 网格中第 k 个槽位的视口左上角（参照 useLayerDrag 的 1D 缝隙中心） */
const swatchSlotPos = (d: SwatchDragSession, k: number) => ({
  left: d.originX + (k % d.cols) * d.stepX,
  top: d.originY + Math.floor(k / d.cols) * d.stepY,
});

const moveSwatchGhost = (d: SwatchDragSession, x: number, y: number) => {
  d.ghost?.style.setProperty('transform', `translate3d(${x}px, ${y}px, 0)`);
};

/** 让位动画：被拖色块从原数组移除后，其余色块按插入间隙平移填入新槽位 */
const applySwatchGap = (d: SwatchDragSession, gap: number) => {
  d.gap = gap;
  d.cells.forEach((cell, i) => {
    if (i === d.fromIndex) return;
    const collapsed = i - (i > d.fromIndex ? 1 : 0);
    const displayed = collapsed >= gap ? collapsed + 1 : collapsed;
    const target = swatchSlotPos(d, displayed);
    cell.style.transform = `translate3d(${target.left - d.baseLefts[i]}px, ${target.top - d.baseTops[i]}px, 0)`;
  });
  if (d.slot) {
    const s = swatchSlotPos(d, gap);
    d.slot.style.transform = `translate3d(${s.left}px, ${s.top}px, 0)`;
  }
};

const swatchGapFromPointer = (d: SwatchDragSession, x: number, y: number): number => {
  let best = 0;
  let dist = Infinity;
  for (let gap = 0; gap < d.slotCount; gap++) {
    const s = swatchSlotPos(d, gap);
    const delta = Math.hypot(x - (s.left + d.cellW / 2), y - (s.top + d.cellH / 2));
    if (delta < dist) { dist = delta; best = gap; }
  }
  return best;
};

const cancelSwatchTimers = (d: SwatchDragSession) => {
  if (d.ghostTimer !== null) window.clearTimeout(d.ghostTimer);
  if (d.settleTimer !== null) window.clearTimeout(d.settleTimer);
  d.ghostTimer = null;
  d.settleTimer = null;
};

const clearSwatchLayout = (d: SwatchDragSession) => {
  d.source.style.visibility = '';
  for (const cell of d.container.querySelectorAll<HTMLElement>(d.itemSelector)) {
    cell.style.transform = '';
    cell.style.transition = '';
  }
  d.slot?.remove();
  d.slot = null;
};

const abortSwatchDrag = (d: SwatchDragSession) => {
  cancelSwatchTimers(d);
  clearSwatchLayout(d);
  d.ghost?.remove();
  d.ghost = null;
};

const startSwatchDrag = (d: SwatchDragSession, e: PointerEvent): boolean => {
  const cells = Array.from(d.container.querySelectorAll<HTMLElement>(d.itemSelector));
  const from = cells.indexOf(d.source);
  if (from < 0 || cells.length < 2) return false;
  const rects = cells.map((c) => c.getBoundingClientRect());
  const cs = getComputedStyle(d.container);
  const padL = parseFloat(cs.paddingLeft) || 0;
  const padT = parseFloat(cs.paddingTop) || 0;
  const padR = parseFloat(cs.paddingRight) || 0;
  const gapX = parseFloat(cs.columnGap) || 0;
  const gapY = parseFloat(cs.rowGap) || 0;
  const cRect = d.container.getBoundingClientRect();
  d.cells = cells;
  d.fromIndex = from;
  d.slotCount = cells.length - 1; // 去掉被拖色块后的颜色槽位数（末尾「+」不参与排序）
  d.cellW = rects[0].width;
  d.cellH = rects[0].height;
  d.stepX = d.cellW + gapX;
  d.stepY = d.cellH + gapY;
  d.cols = Math.max(1, Math.floor((d.container.clientWidth - padL - padR + gapX + 0.5) / d.stepX));
  d.originX = cRect.left + padL;
  d.originY = cRect.top + padT - d.container.scrollTop;
  d.baseLefts = rects.map((r) => r.left);
  d.baseTops = rects.map((r) => r.top);

  const ghost = d.source.cloneNode(true) as HTMLElement;
  ghost.classList.remove('selected');
  ghost.classList.add(d.ghostClass);
  ghost.style.setProperty('--palette-swatch-size', `${d.cellW}px`);
  ghost.style.width = `${d.cellW}px`;
  ghost.style.height = `${d.cellH}px`;
  // canvas 克隆不携带像素，手动复制缩略图供浮动副本显示
  const srcCanvas = d.source.querySelector('canvas');
  const ghostCanvas = ghost.querySelector('canvas');
  if (srcCanvas && ghostCanvas) ghostCanvas.getContext('2d')?.drawImage(srcCanvas, 0, 0);
  document.body.appendChild(ghost);
  d.ghost = ghost;
  moveSwatchGhost(d, e.clientX - d.grabX, e.clientY - d.grabY);
  d.source.style.visibility = 'hidden';

  const initialGap = swatchGapFromPointer(d, e.clientX, e.clientY);
  d.slot = document.createElement('div');
  d.slot.className = 'palette-drop-slot';
  d.slot.style.width = `${d.cellW}px`;
  d.slot.style.height = `${d.cellH}px`;
  d.slot.style.transition = 'none';
  document.body.appendChild(d.slot);
  cells.forEach((c) => { c.style.transition = 'none'; });
  // 先补偿回原视觉位置，再开启过渡并让位到当前指针所在槽位（与图层拖拽一致的 FLIP）
  d.cells.forEach((cell, i) => {
    if (i === d.fromIndex) return;
    const collapsed = i - (i > d.fromIndex ? 1 : 0);
    const target = swatchSlotPos(d, collapsed);
    cell.style.transform = `translate3d(${target.left - d.baseLefts[i]}px, ${target.top - d.baseTops[i]}px, 0)`;
  });
  const s0 = swatchSlotPos(d, initialGap);
  d.slot.style.transform = `translate3d(${s0.left}px, ${s0.top}px, 0)`;
  void d.container.offsetHeight;
  d.cells.forEach((c) => { c.style.transition = `transform ${SWATCH_DRAG_MS}ms ease`; });
  d.slot.style.transition = '';
  applySwatchGap(d, initialGap);
  return true;
};

const swatchDragMove = (e: PointerEvent, d: SwatchDragSession | null) => {
  if (!d || d.ending) return;
  if (!d.started) {
    if (Math.hypot(e.clientX - d.downX, e.clientY - d.downY) <= 4) return;
    if (!startSwatchDrag(d, e)) return;
    d.started = true;
    return;
  }
  moveSwatchGhost(d, e.clientX - d.grabX, e.clientY - d.grabY);
  const gap = swatchGapFromPointer(d, e.clientX, e.clientY);
  if (gap !== d.gap) applySwatchGap(d, gap);
};

/** 松手：副本滑入目标槽位，提交排序；等 DOM 顺序落地后清掉让位样式 */
const finishSwatchDrag = (d: SwatchDragSession, onReorder: (fromIndex: number, toIndex: number) => void) => {
  d.ending = true;
  const target = swatchSlotPos(d, d.gap);
  if (d.ghost) {
    d.ghost.style.transition = `transform ${SWATCH_DRAG_MS}ms ease, opacity ${SWATCH_DRAG_MS}ms ease`;
    moveSwatchGhost(d, target.left, target.top);
  }
  const toIndex = d.gap;
  onReorder(d.fromIndex, toIndex);
  let tries = 40;
  const settle = () => {
    if (d.slot === null) return;
    const cells = Array.from(d.container.querySelectorAll<HTMLElement>(d.itemSelector));
    const hit = cells[toIndex];
    if (hit === d.source || hit?.dataset[d.keyAttr] === d.itemKey || tries-- <= 0) {
      clearSwatchLayout(d);
      return;
    }
    d.settleTimer = window.setTimeout(settle, 16);
  };
  settle();
  d.ghostTimer = window.setTimeout(() => { d.ghost?.remove(); d.ghost = null; }, SWATCH_DRAG_MS + 20);
};

export interface SwatchDragOptions {
  itemSelector?: string;
  ghostClass?: string;
  keyAttr?: string;
  requireShift?: boolean;
}

/** 2D 网格拖拽重排序（参照 useLayerDrag）：让位位移 + 浮动副本 + 落位槽位；Tile 集复用同一套动画 */
export function useSwatchDrag(onReorder: (fromIndex: number, toIndex: number) => void, enabled: boolean, onDragged: () => void, options: SwatchDragOptions = {}) {
  const dragging = useRef<SwatchDragSession | null>(null);
  const callbacks = useRef({ onReorder, onDragged });
  callbacks.current = { onReorder, onDragged };
  const itemSelector = options.itemSelector ?? '.palette-swatch';
  const ghostClass = options.ghostClass ?? 'palette-drag-ghost';
  const keyAttr = options.keyAttr ?? 'swatchColor';

  useEffect(() => {
    const onMove = (e: PointerEvent) => swatchDragMove(e, dragging.current);
    const onUp = () => {
      const d = dragging.current;
      dragging.current = null;
      if (d?.started) {
        callbacks.current.onDragged();
        finishSwatchDrag(d, callbacks.current.onReorder);
      }
    };
    const onCancel = () => {
      const d = dragging.current;
      dragging.current = null;
      if (d?.started) abortSwatchDrag(d);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      const d = dragging.current;
      if (d?.started) abortSwatchDrag(d);
    };
  }, []);

  const swatchDrag = (index: number, itemKey: string) => ({
    onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => {
      if (!enabled || e.button !== 0 || (options.requireShift && !e.shiftKey)
        || (e.target as HTMLElement).closest('.palette-swatch-del')) return;
      const active = dragging.current;
      if (active?.started) abortSwatchDrag(active);
      const el = e.currentTarget;
      const container = el.parentElement;
      if (!container) return;
      const rect = el.getBoundingClientRect();
      dragging.current = {
        source: el, container, cells: [], fromIndex: index, itemKey, keyAttr, itemSelector, ghostClass,
        slotCount: 0, cols: 1,
        originX: 0, originY: 0, stepX: 0, stepY: 0, cellW: 0, cellH: 0,
        baseLefts: [], baseTops: [],
        grabX: e.clientX - rect.left, grabY: e.clientY - rect.top,
        downX: e.clientX, downY: e.clientY,
        ghost: null, slot: null, gap: -1,
        started: false, ending: false, ghostTimer: null, settleTimer: null,
      };
    },
  });
  return { swatchDrag };
}

/** 色板选择下拉：每个选项显示名称 + 1×N 预览小图（原生 select 的 option 无法渲染色块，D-038） */
function PaletteChooseDropdown(props: {
  snapshot: PaletteSnapshot;
  activeId: Id;
  onSelect: (id: Id) => void;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open || !btnRef.current || !popRef.current) return;
    const r = btnRef.current.getBoundingClientRect();
    const w = popRef.current.offsetWidth;
    const h = popRef.current.offsetHeight;
    const margin = 4;
    let left = r.left;
    let top = r.bottom + 3;
    if (left + w > window.innerWidth - margin) left = window.innerWidth - w - margin;
    if (top + h > window.innerHeight - margin) top = r.top - h - 3;
    setPos({ left: Math.max(margin, left), top: Math.max(margin, top) });
  }, [open, props.snapshot.palettes.length]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (popRef.current?.contains(t) || btnRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  const current = props.snapshot.palettes.find((p) => p.id === props.activeId);
  return (
    <>
      <button
        ref={btnRef} type="button" className="palette-select-btn"
        title={`切换调色板：${current?.name ?? ''}`}
        onClick={() => { setPos(null); setOpen((v) => !v); }}
      >
        <span className="palette-select-name">{current?.name ?? ''}</span>
        <span className="palette-select-caret"><Icon name="chevron" size={11} /></span>
      </button>
      {open && createPortal(
        <div
          ref={popRef} className="palette-choice-popover"
          style={pos ? { left: pos.left, top: pos.top } : { left: 0, top: 0, visibility: 'hidden' }}
        >
          {props.snapshot.palettes.map((p) => (
            <button
              key={p.id} type="button"
              className={`palette-choice ${p.id === props.activeId ? 'selected' : ''}`}
              onClick={() => { setOpen(false); props.onSelect(p.id); }}
            >
              <span className="palette-choice-name">{p.name}</span>
              <span className="palette-choice-preview">
                {p.preview.map((hex, i) => {
                  const c = parseHexColor(hex);
                  return (
                    <i key={i} className="palette-preview-cell alpha-checker">
                      {c && <span className="color-btn-fill" style={{ background: rgbaToCss(c) }} />}
                    </i>
                  );
                })}
                {p.preview.length === 0 && <span className="palette-preview-empty">空</span>}
              </span>
            </button>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}

export interface PalettePanelProps {
  foreground: RGBA;
  palette: PaletteSnapshot;
  onAction: (action: PaletteActionPayload) => void;
}

/** 2 维色块库 + 末尾加号 + 默认锁定 / 解锁编辑 + 排序与提取（D-037 / D-038） */
export function PalettePanel(props: PalettePanelProps) {
  const active = props.palette.active;
  const locked = active?.locked ?? true;
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const suppressClickRef = useRef(false);
  const { swatchDrag } = useSwatchDrag(
    (fromIndex, toIndex) => props.onAction({ action: 'reorder-color', fromIndex, toIndex }),
    !locked,
    () => {
      suppressClickRef.current = true;
      window.setTimeout(() => { suppressClickRef.current = false; }, 0);
    },
  );

  if (!active) return <div className="palette-panel-body" />;
  const act = props.onAction;
  const colors = active.colors;

  return (
    <div
      className={`palette-panel-body ${locked ? 'locked' : 'unlocked'}`}
      style={{ '--palette-swatch-size': `${props.palette.swatchSize}px` } as CSSProperties}
    >
      <div className="palette-toolbar">
        <PaletteChooseDropdown
          snapshot={props.palette} activeId={active.id}
          onSelect={(id) => { setEditingIndex(null); act({ action: 'select-palette', id }); }}
        />
        <button
          type="button" className={`icon-btn palette-lock ${locked ? '' : 'unlocked'}`}
          title={locked ? '色板已锁定：点击解锁以拖动 / 排序 / 编辑' : '色板已解锁：点击锁定'}
          onClick={() => act({ action: 'toggle-lock', locked: !locked })}
        >
          <Icon name={locked ? 'lock' : 'unlock'} size={13} />
        </button>
        <button type="button" className="icon-btn" title="新建调色板" onClick={() => act({ action: 'create-palette' })}>
          <Icon name="plus" size={13} />
        </button>
      </div>
      <div className="palette-toolbar">
        <Icon name="sort" size={12} />
        <select
          className="palette-sort-select" value={active.sortMode} disabled={locked}
          title={locked ? '解锁后可自动排序' : '自动排序模式'}
          onChange={(e) => act({ action: 'set-sort-mode', mode: e.target.value as PaletteSortMode })}
        >
          {PALETTE_SORT_MODES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
        </select>
        <input
          type="range" className="palette-size-slider" min={MIN_SWATCH_SIZE} max={MAX_SWATCH_SIZE} step={1}
          value={props.palette.swatchSize} title="色块边长（正方形）"
          onChange={(e) => act({ action: 'set-swatch-size', size: Number(e.target.value) })}
        />
        <span className="palette-size-value mono">{props.palette.swatchSize}px</span>
        <button
          type="button" className="small-btn palette-extract-btn" title="从当前画布或图片提取色板"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setMenu({ x: Math.min(r.left, window.innerWidth - 190), y: Math.min(r.bottom + 2, window.innerHeight - 90) });
          }}
        >
          <Icon name="image" size={12} /> 提取
        </button>
      </div>
      {!locked && (
        <div className="palette-actions">
          <button type="button" title="复制当前色板" onClick={() => act({ action: 'duplicate-palette' })}><Icon name="copy" size={11} /> 复制</button>
          <button type="button" title="重命名当前色板" onClick={() => act({ action: 'rename-palette' })}>重命名</button>
          <button type="button" title="恢复内置 32 色" onClick={() => act({ action: 'reset-palette' })}>恢复默认</button>
          <button type="button" title="清空当前色板" onClick={() => act({ action: 'clear-colors' })}>清空</button>
          <button type="button" title="删除当前色板" disabled={props.palette.palettes.length <= 1} onClick={() => act({ action: 'delete-palette' })}>
            <Icon name="trash" size={11} />
          </button>
        </div>
      )}
      <div className="palette-grid">
        {colors.map((color, index) => {
          const hex = rgbaToHex(color);
          const selected = sameRgba(props.foreground, color);
          if (editingIndex === index) {
            return (
              <ColorButton
                key={`${index}-${hex}`} className={`palette-swatch alpha-checker ${selected ? 'selected' : ''}`}
                value={color} open
                onChange={(c) => act({ action: 'update-color', index, color: c })}
                onOpenChange={(o) => { if (!o) setEditingIndex(null); }}
              >
                <span className="color-btn-fill" style={{ background: rgbaToCss(color) }} />
              </ColorButton>
            );
          }
          return (
            <button
              key={`${index}-${hex}`} type="button" data-palette-index={index} data-swatch-color={hex}
              className={`palette-swatch alpha-checker ${selected ? 'selected' : ''}`}
              {...swatchDrag(index, hex)}
              onClick={() => { if (!suppressClickRef.current) act({ action: 'set-foreground', color }); }}
              onContextMenu={(e) => { e.preventDefault(); act({ action: 'set-background', color }); }}
              onDoubleClick={() => { if (!locked) setEditingIndex(index); }}
              title={locked
                ? `${hex} · 左键前景 / 右键背景`
                : `${hex} · 左键前景 / 右键背景 · 双击改色 · 拖动换位`}
            >
              <span className="color-btn-fill" style={{ background: rgbaToCss(color) }} />
              {!locked && (
                <span
                  className="palette-swatch-del" title="删除色块"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => { e.stopPropagation(); act({ action: 'delete-color', index }); }}
                >×</span>
              )}
            </button>
          );
        })}
        <button
          type="button" className="palette-swatch palette-add"
          title={`将当前前景色 ${rgbaToHex(props.foreground)} 添加到色板`}
          onClick={() => act({ action: 'add-color', color: props.foreground })}
        >
          <Icon name="plus" size={13} />
        </button>
      </div>
      {!locked && <div className="panel-hint">已解锁：拖动换位 · 双击改色 · 右上角 × 删除</div>}
      {menu && (
        <ContextMenu
          x={menu.x} y={menu.y} onClose={() => setMenu(null)}
          items={[
            { label: '从当前画布提取…', action: () => act({ action: 'open-extract-dialog', source: 'canvas' }) },
            { label: '从图片提取…', action: () => act({ action: 'open-extract-dialog', source: 'image' }) },
          ]}
        />
      )}
    </div>
  );
}

const clamp255 = (n: number) => Math.max(0, Math.min(255, Math.round(n)));

export interface ColorPanelProps {
  foreground: RGBA;
  background: RGBA;
  onSetForeground: (color: RGBA) => void;
  onSetBackground: (color: RGBA) => void;
  onSwapColors: () => void;
  onCanvasPick?: () => void;
}

/** PS 式颜色面板：前景/背景目标 + SV 方块 + 色相条 + 透明度滑条 + HEX；颜色仍为完整 RGBA */
export function ColorPanel(props: ColorPanelProps) {
  const [target, setTarget] = useState<ColorTarget>('foreground');
  /** 与 target 同步，供同一事件内（setState 尚未生效）取色使用 */
  const targetRef = useRef<ColorTarget>('foreground');
  targetRef.current = target;
  const [hsv, setHsv] = useState<Hsv>(() => rgbToHsv(props.foreground));
  const [hexText, setHexText] = useState(() => rgbaToHex(props.foreground));
  const hexFocused = useRef(false);
  const value = target === 'foreground' ? props.foreground : props.background;

  useEffect(() => {
    setHsv((prev) => rgbToHsv(value, prev.h));
    if (!hexFocused.current) setHexText(rgbaToHex(value));
  }, [value, target]);

  const colorOf = (t: ColorTarget): RGBA => (t === 'background' ? props.background : props.foreground);
  const applyTarget = (t: ColorTarget) => { targetRef.current = t; setTarget(t); };
  const emit = (c: RGBA, t: ColorTarget = targetRef.current) => (t === 'background' ? props.onSetBackground(c) : props.onSetForeground(c));
  const emitHsv = (next: Hsv, t: ColorTarget) => { setHsv(next); emit([...hsvToRgb(next), colorOf(t)[3]], t); };
  const emitRgba = (c: RGBA, t: ColorTarget = targetRef.current) => { setHsv((prev) => rgbToHsv(c, prev.h)); emit(c, t); };
  const setAlpha = (v: number, t: ColorTarget = targetRef.current) => {
    const [r0, g0, b0] = colorOf(t);
    emitRgba([r0, g0, b0, v], t);
  };
  /** 以目标色的 HSV 为基准，避免切换目标的首帧沿用另一色的色相 / 饱和度 */
  const hsvOf = (t: ColorTarget) => rgbToHsv(colorOf(t), hsv.h);
  const commitNumber = (raw: string, convert: (n: number) => number, apply: (n: number) => void) => {
    const n = Number(raw);
    if (raw.trim() === '' || !Number.isFinite(n)) return;
    apply(convert(n));
  };

  const [r, g, b] = value;
  const alphaGradient = `linear-gradient(to right, rgba(${r}, ${g}, ${b}, 0), rgba(${r}, ${g}, ${b}, 1))`;

  return (
    <div className="color-panel-body">
      <div className="color-panel-head">
        <div className="color-panel-swatch-pair" onContextMenu={(e) => { e.preventDefault(); applyTarget('background'); }}>
          <button
            type="button" className={`color-target back alpha-checker ${target === 'background' ? 'active' : ''}`}
            title={`背景色 ${rgbaToHex(props.background)} · 点击编辑背景色`}
            onClick={() => setTarget('background')}
          ><span className="color-btn-fill" style={{ background: rgbaToCss(props.background) }} /></button>
          <button
            type="button" className={`color-target front alpha-checker ${target === 'foreground' ? 'active' : ''}`}
            title={`前景色 ${rgbaToHex(props.foreground)} · 点击编辑前景色`}
            onClick={() => setTarget('foreground')}
          ><span className="color-btn-fill" style={{ background: rgbaToCss(props.foreground) }} /></button>
        </div>
        <span className="color-panel-target mono">{rgbaToHex(value)}</span>
        <button type="button" className="icon-btn" title="交换前景色与背景色" onClick={props.onSwapColors}>⇄</button>
        {props.onCanvasPick && (
          <button type="button" className="icon-btn" title="画布吸管" onClick={props.onCanvasPick}><Icon name="picker" size={13} /></button>
        )}
      </div>
      <div
        className="rgba-sv color-panel-sv" style={{ backgroundColor: `hsl(${hsv.h}, 100%, 50%)` }}
        title="饱和度 / 明度 · 左键前景 / 右键背景"
        {...dragHandlers((fx, fy, t) => { applyTarget(t); emitHsv({ ...hsvOf(t), s: fx, v: 1 - fy }, t); }, true)}
      >
        <div className="rgba-sv-thumb" style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%` }} />
      </div>
      <div
        className="rgba-bar rgba-hue" title="色相 · 左键前景 / 右键背景"
        {...dragHandlers((fx, _fy, t) => { applyTarget(t); emitHsv({ ...hsvOf(t), h: Math.min(fx * 360, 359.999) }, t); }, true)}
      >
        <div className="rgba-bar-thumb" style={{ left: `${(hsv.h / 360) * 100}%` }} />
      </div>
      <div className="color-panel-sliders rgba-sliders">
        <SliderRow
          label="A" value={value[3]} min={0} max={255} step={1}
          display={String(value[3])} gradient={alphaGradient} alpha rangeHint="0–255"
          onValue={setAlpha}
          onText={(raw) => commitNumber(raw, clamp255, setAlpha)}
          onDrag={(fx, t) => { applyTarget(t); setAlpha(Math.round(fx * 255), t); }}
        />
      </div>
      <div className="color-panel-hex">
        <span>#</span>
        <input
          type="text" className="mono" spellCheck={false} title="十六进制 #RRGGBBAA"
          value={hexText.replace(/^#/, '')}
          onFocus={() => { hexFocused.current = true; }}
          onBlur={() => { hexFocused.current = false; setHexText(rgbaToHex(value)); }}
          onChange={(e) => {
            setHexText(e.target.value);
            const c = parseHexColor(e.target.value);
            if (c) emitRgba(c);
          }}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
        />
      </div>
    </div>
  );
}
