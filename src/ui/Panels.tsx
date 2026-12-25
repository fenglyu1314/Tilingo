import { compositeCanvas } from '../model/document';
import type { CanvasLayer, Id, RGBA, TileInstance } from '../types';
import { Icon } from './icons';

const PALETTE = [
  '#000000', '#1d2b53', '#7e2553', '#008751', '#ab5236', '#5f574f', '#c2c3c7', '#fff1e8',
  '#ff004d', '#ffa300', '#ffec27', '#00e436', '#29adff', '#83769c', '#ff77a8', '#ffccaa',
  '#291814', '#111d35', '#422136', '#125359', '#742f29', '#49333b', '#a28879', '#f3ef7d',
  '#be1250', '#ff8c72', '#18cc86', '#51c5be', '#8168d8', '#b278be', '#ff3d68', '#ffd478',
];

function Thumb({ pixels, width, height, size = 32 }: { pixels: Uint8ClampedArray; width: number; height: number; size?: number }) {
  return (
    <canvas
      ref={(node) => {
        if (!node) return;
        node.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0);
      }}
      width={width}
      height={height}
      className="thumb-canvas"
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
              ? <Thumb pixels={layer.rgba} width={layer.width} height={layer.height} size={24} />
              : <div className="tile-layer-icon">▦</div>}
            <span className="layer-title">{layer.name}{layer.type === 'tile' ? ` (${layer.tiles.length})` : ''}</span>
            <span className="layer-row-actions">
              <button type="button" className="icon-btn" title="上移" onClick={(e) => { e.stopPropagation(); props.onMoveLayer(layer.id, 1); }}><Icon name="up" size={12} /></button>
              <button type="button" className="icon-btn" title="下移" onClick={(e) => { e.stopPropagation(); props.onMoveLayer(layer.id, -1); }}><Icon name="down" size={12} /></button>
              <button type="button" className="icon-btn" title="删除" disabled={props.layers.length <= 1} onClick={(e) => { e.stopPropagation(); props.onDeleteLayer(layer.id); }}><Icon name="trash" size={12} /></button>
            </span>
          </div>
        ))}
      </div>
      <div className="panel-footer two-actions">
        <button type="button" onClick={props.onAddPixelLayer}><Icon name="plus" size={12} /> 像素图层</button>
        <button type="button" onClick={props.onAddTileLayer}><Icon name="plus" size={12} /> Tile 图层</button>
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
}

export function PalettePanel(props: PalettePanelProps) {
  const fg = `#${[props.foreground[0], props.foreground[1], props.foreground[2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  const alpha = props.foreground[3] / 255;
  const parse = (hex: string): RGBA => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16), 255];
  return (
    <div className="palette-panel-body">
      <div className="palette-grid">
        {PALETTE.map((hex) => (
          <button
            key={hex}
            type="button"
            className={`palette-swatch ${fg.toLowerCase() === hex ? 'selected' : ''}`}
            style={{ background: hex }}
            onClick={() => props.onSetForeground(parse(hex))}
            onContextMenu={(e) => { e.preventDefault(); props.onSetBackground(parse(hex)); }}
            title={`${hex.toUpperCase()} · 左键前景 / 右键背景`}
          />
        ))}
      </div>
      <div className="palette-custom">
        <span>自定义</span>
        <input type="color" value={fg} onChange={(e) => props.onSetForeground(parse(e.target.value))} />
        <span className="mono">{fg.toUpperCase()}</span>
      </div>
      <label className="palette-alpha">
        <span>颜色 Alpha</span>
        <input
          type="range" min={0} max={1} step={0.05} value={alpha}
          onChange={(e) => props.onSetForeground([props.foreground[0], props.foreground[1], props.foreground[2], Math.round(Number(e.target.value) * 255)])}
        />
        <span className="mono">{Math.round(alpha * 100)}%</span>
      </label>
    </div>
  );
}
