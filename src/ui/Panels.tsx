import { useEffect, useRef, useState } from 'react';
import { compositeCanvas } from '../model/document';
import type { CanvasLayer, Id, RGBA, TileInstance } from '../types';
import {
  ColorButton, dragHandlers, hsvToRgb, parseHexColor, rgbToHsv,
  rgbaToCss, rgbaToHex, sameRgba, SliderRow, type ColorTarget, type Hsv,
} from './ColorPicker';
import { ContextMenu, type ContextMenuItem } from './Dialogs';
import { Icon } from './icons';

/** 预设色板：每项为完整 RGBA（#RRGGBBAA，含透明度） */
const PALETTE: RGBA[] = [
  '#000000FF', '#1D2B53FF', '#7E2553FF', '#008751FF', '#AB5236FF', '#5F574FFF', '#C2C3C7FF', '#FFF1E8FF',
  '#FF004DFF', '#FFA300FF', '#FFEC27FF', '#00E436FF', '#29ADFFFF', '#83769CFF', '#FF77A8FF', '#FFCCAAFF',
  '#291814FF', '#111D35FF', '#422136FF', '#125359FF', '#742F29FF', '#49333BFF', '#A28879FF', '#F3EF7DFF',
  '#BE1250FF', '#FF8C72FF', '#18CC86FF', '#51C5BEFF', '#8168D8FF', '#B278BEFF', '#FF3D68FF', '#FFD478FF',
].map((hex) => parseHexColor(hex)!);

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

export interface TileSetPanelProps {
  tiles: TileInstance[];
  activeTileId: Id | null;
  onSelectTile: (id: Id) => void;
  onEnterEdit: (id: Id) => void;
  onAddTile: () => void;
  onContextMenu: (tileId: Id, x: number, y: number) => void;
}

export function TileSetPanel(props: TileSetPanelProps) {
  return (
    <div className="tile-set-panel-body">
      <div className="tile-grid">
        {props.tiles.map((tile) => (
          <button
            key={tile.id}
            type="button"
            className={`tile-slot ${tile.id === props.activeTileId ? 'selected' : ''}`}
            onClick={() => props.onSelectTile(tile.id)}
            onDoubleClick={() => props.onEnterEdit(tile.id)}
            onContextMenu={(e) => { e.preventDefault(); props.onContextMenu(tile.id, e.clientX, e.clientY); }}
            title={`${tile.name} · ${tile.width}×${tile.height} · ${tile.id.slice(0, 8)}`}
          >
            <Thumb pixels={compositeCanvas(tile)} width={tile.width} height={tile.height} size={36} />
            <span className="tile-slot-name">{tile.name}</span>
            <span className="tile-slot-size mono">{tile.width}×{tile.height}</span>
          </button>
        ))}
        <button type="button" className="tile-slot add-slot" onClick={props.onAddTile} title="新建 Tile">
          <Icon name="plus" size={18} />
        </button>
      </div>
      <div className="panel-hint">单击选中 · 双击单独编辑 · 右键菜单</div>
    </div>
  );
}

export interface PalettePanelProps {
  foreground: RGBA;
  onSetForeground: (color: RGBA) => void;
  onSetBackground: (color: RGBA) => void;
  onCanvasPick?: () => void;
}

export function PalettePanel(props: PalettePanelProps) {
  return (
    <div className="palette-panel-body">
      <div className="palette-grid">
        {PALETTE.map((color) => {
          const hex = rgbaToHex(color);
          return (
            <button
              key={hex}
              type="button"
              className={`palette-swatch alpha-checker ${sameRgba(props.foreground, color) ? 'selected' : ''}`}
              onClick={() => props.onSetForeground(color)}
              onContextMenu={(e) => { e.preventDefault(); props.onSetBackground(color); }}
              title={`${hex} · 左键前景 / 右键背景`}
            >
              <span className="color-btn-fill" style={{ background: rgbaToCss(color) }} />
            </button>
          );
        })}
      </div>
      <div className="palette-picker">
        <ColorButton value={props.foreground} onChange={props.onSetForeground} title="前景色拾色器" onCanvasPick={props.onCanvasPick}>
          <Icon name="picker" size={13} />
          <span>拾色器</span>
          <span className="picker-trigger-swatch alpha-checker">
            <span className="color-btn-fill" style={{ background: rgbaToCss(props.foreground) }} />
          </span>
        </ColorButton>
      </div>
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
