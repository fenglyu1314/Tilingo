import { compositeCanvas } from '../model/document';
import type { CanvasLayer, Id, RGBA, TileInstance } from '../types';
import { ColorButton, parseHexColor, rgbaToCss, rgbaToHex, sameRgba } from './ColorPicker';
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

export interface LayerPanelProps {
  layers: CanvasLayer[];
  activeLayerId: Id | null;
  onSelectLayer: (id: Id) => void;
  onAddPixelLayer: () => void;
  onAddTileLayer: () => void;
  onAddReferenceLayer: () => void;
  onImportReference: () => void;
  onDeleteLayer: (id: Id) => void;
  onToggleLayer: (id: Id) => void;
  onMoveLayer: (id: Id, delta: number) => void;
  onOpacity: (id: Id, opacity: number) => void;
}

export function LayerPanel(props: LayerPanelProps) {
  const active = props.layers.find((l) => l.id === props.activeLayerId) ?? props.layers[props.layers.length - 1];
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
            onClick={() => props.onSelectLayer(layer.id)}
          >
            <button
              type="button" className="icon-btn" title={layer.visible ? '隐藏图层' : '显示图层'}
              onClick={(e) => { e.stopPropagation(); props.onToggleLayer(layer.id); }}
            ><Icon name={layer.visible ? 'eye' : 'eyeOff'} size={14} /></button>
            {layer.type === 'pixel'
              ? <Thumb pixels={layer.rgba} width={layer.width} height={layer.height} size={24} smooth={layer.role === 'reference'} />
              : <div className="tile-layer-icon">▦</div>}
            <span className="layer-title">{layer.name}{layer.type === 'tile' ? ` (${layer.tiles.length})` : layer.role === 'reference' ? ` (${layer.resolutionScale}×)` : ''}</span>
            <span className="layer-row-actions">
              <button type="button" className="icon-btn" title="上移" onClick={(e) => { e.stopPropagation(); props.onMoveLayer(layer.id, 1); }}><Icon name="up" size={12} /></button>
              <button type="button" className="icon-btn" title="下移" onClick={(e) => { e.stopPropagation(); props.onMoveLayer(layer.id, -1); }}><Icon name="down" size={12} /></button>
              <button type="button" className="icon-btn" title="删除" disabled={props.layers.length <= 1} onClick={(e) => { e.stopPropagation(); props.onDeleteLayer(layer.id); }}><Icon name="trash" size={12} /></button>
            </span>
          </div>
        ))}
      </div>
      <div className="panel-footer two-actions">
        <button type="button" onClick={props.onAddPixelLayer} title="新增普通像素图层"><Icon name="plus" size={12} /> 像素</button>
        <button type="button" onClick={props.onAddTileLayer} title="新增 Tile 图层"><Icon name="plus" size={12} /> Tile</button>
        <button type="button" onClick={props.onAddReferenceLayer} title="新增高分辨率参考图图层"><Icon name="plus" size={12} /> 参考图</button>
        <button type="button" onClick={props.onImportReference} title="导入外部图片到参考图图层">导入</button>
      </div>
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
      <div className="panel-hint">单击选中 · 双击绘制 · 右键独立编辑</div>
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
