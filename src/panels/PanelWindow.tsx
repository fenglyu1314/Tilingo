import { useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from '../ipc/commands';
import { DEFAULT_SWATCH_SIZE } from '../model/palette';
import { base64ToBytes } from '../ipc/events';
import {
  closePanelWindow,
  emitPanelAction,
  PANEL_TITLES,
  panelDragBegin,
  panelDragMove,
  type PaletteActionPayload,
  type PanelAction,
  type PanelId,
  type PanelSyncPayload,
} from '../ipc/panels';
import { ContextMenu } from '../ui/Dialogs';
import { Icon } from '../ui/icons';
import { ColorPanel, LayerFooter, PalettePanel, useLayerDrag, useSwatchDrag, useTileGrid } from '../ui/Panels';
import {
  normalizeBrush, TerrainPaintBar, TilePeeringOverlay, TileTerrainEditor, usePeeringPaint,
  paintValueToBit, type TerrainPaintTarget, type TerrainPaintValue, type TileTerrainPaint,
} from '../ui/tiles/TileTerrainEditor';
import type { TileTerrainConfig } from '../types';

function Thumb({ rgba, width, height, size = 24, smooth = false }: { rgba: string; width: number; height: number; size?: number; smooth?: boolean }) {
  return (
    <canvas
      ref={(node) => {
        if (!node) return;
        node.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(base64ToBytes(rgba)), width, height), 0, 0);
      }}
      width={width}
      height={height}
      className={`thumb-canvas ${smooth ? 'thumb-smooth' : ''}`}
      style={{ width: size, height: size }}
    />
  );
}

export function PanelWindow() {
  const filename = location.pathname.split('/').pop() ?? '';
  const panel = (filename.replace(/^panel-/, '').replace(/\.html$/, '') || 'layers') as PanelId;
  const [state, setState] = useState<PanelSyncPayload | null>(null);

  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | null = null;
    void listen<PanelSyncPayload>('panel://sync', (event) => {
      if (event.payload.panel === panel) setState(event.payload);
    }).then((fn) => { unlisten = fn; });
    return () => unlisten?.();
  }, [panel]);

  const send = (action: PanelAction) => void emitPanelAction(action);
  const [paint, setPaint] = useState<TileTerrainPaint>({ active: false, brush: 0 });
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const activeTileSnapshot = state?.tiles.find((t) => t.active) ?? null;
  const paintSet = state?.terrainSet ?? null;
  const [inspect, setInspect] = useState(false);
  const painting = paint.active && !!paintSet;
  const grid = useTileGrid(state?.activeTileId ?? null, painting, inspect);
  const suppressClickRef = useRef(false);
  const { swatchDrag } = useSwatchDrag(
    (fromIndex, toIndex) => send({ panel: 'tiles', action: 'reorder-tile', fromIndex, toIndex }),
    true,
    () => {
      suppressClickRef.current = true;
      window.setTimeout(() => { suppressClickRef.current = false; }, 0);
    },
    { itemSelector: '.tile-slot:not(.add-slot)', ghostClass: 'tile-drag-ghost', keyAttr: 'tileId', requireShift: painting },
  );
  const paintHandlers = usePeeringPaint({
    brush: paint.brush,
    onPaint: (tileId, target: TerrainPaintTarget, value: TerrainPaintValue) => {
      const snap = state?.tiles.find((t) => t.id === tileId);
      const set = paintSet;
      if (!set) return;
      const base: TileTerrainConfig = snap?.terrain ?? { terrainSetId: set.id, terrain: set.baseTerrain, peeringBits: {}, probability: 1 };
      const next: TileTerrainConfig = { ...base, peeringBits: { ...base.peeringBits } };
      const bit = paintValueToBit(value);
      if (target === 'center') {
        if (typeof bit === 'number' && bit >= 0) next.terrain = bit;
      } else if (bit === undefined) {
        delete next.peeringBits[target];
      } else {
        next.peeringBits[target] = bit;
      }
      send({ panel: 'tiles', action: 'set-terrain', id: tileId, terrain: next });
    },
    onStrokeBegin: () => send({ panel: 'tiles', action: 'paint-begin' }),
    onStrokeEnd: () => send({ panel: 'tiles', action: 'paint-end' }),
  });
  const { rowDrag } = useLayerDrag(
    (id, toIndex) => send({ panel: 'layers', action: 'reorder-layer', id, toIndex }),
    (id) => send({ panel: 'layers', action: 'select-layer', id }),
  );
  const sendPalette = (action: PaletteActionPayload) => send({ panel: 'palette', ...action });

  // 自绘标题栏拖动（D-025）：Rust 按光标移动窗口并通知主窗口判定吸附；松手即提交
  const dragRef = useRef<{ offset: Promise<[number, number]>; inFlight: boolean; pending: boolean } | null>(null);
  const pumpMove = () => {
    const drag = dragRef.current;
    if (!drag || drag.inFlight) { if (drag) drag.pending = true; return; }
    drag.inFlight = true;
    drag.pending = false;
    void drag.offset
      .then((offset) => (dragRef.current === drag ? panelDragMove(panel, offset, false) : undefined))
      .catch(() => undefined)
      .finally(() => {
        drag.inFlight = false;
        if (drag.pending && dragRef.current === drag) pumpMove();
      });
  };
  const endDrag = () => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (drag) void drag.offset.then((offset) => panelDragMove(panel, offset, true)).catch(() => undefined);
  };

  return (
    <div className="standalone-window floating-panel">
      <div
        className="float-titlebar"
        title="拖动标题栏移动；拖到主窗口右侧停靠列松手即停靠"
        onPointerDown={(e) => {
          if (!isTauri() || e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          dragRef.current = { offset: panelDragBegin(panel), inFlight: false, pending: false };
        }}
        onPointerMove={() => pumpMove()}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <span className="dock-grip" aria-hidden="true" />
        <strong className="dock-tab">{PANEL_TITLES[panel]}</strong>
        <button type="button" className="float-close" title="关闭（可在主窗口「窗口」菜单重新显示）" onClick={() => void closePanelWindow(panel)}>×</button>
      </div>
      <div className={`panel-window-body ${state?.disabled ? 'disabled' : ''}`} inert={!!state?.disabled}>
        {panel === 'layers' && (
          <>
            <div className="layer-controls">
              <label className="mini-field"><span>混合</span><select disabled value="normal"><option>正常</option></select></label>
              <label className="mini-field opacity-field">
                <span>不透明度</span>
                <input
                  type="range" min={0} max={1} step={0.05}
                  value={state?.layers.find((l) => l.active)?.opacity ?? 1}
                  disabled={!state?.layers.length}
                  onChange={(e) => {
                    const active = state?.layers.find((l) => l.active);
                    if (active) send({ panel: 'layers', action: 'opacity', id: active.id, opacity: Number(e.target.value) });
                  }}
                />
                <span className="mono">{Math.round((state?.layers.find((l) => l.active)?.opacity ?? 1) * 100)}%</span>
              </label>
            </div>
            <div className="layer-rows">
              {[...(state?.layers ?? [])].reverse().map((l) => (
                <div
                  key={l.id}
                  className={`layer-row ${l.active ? 'selected' : ''}`}
                  title="拖动可调整图层顺序"
                  {...rowDrag(l.id)}
                >
                  <button type="button" className="icon-btn" title={l.visible ? '隐藏' : '显示'} onClick={(e) => { e.stopPropagation(); send({ panel: 'layers', action: 'toggle-layer', id: l.id }); }}>
                    <Icon name={l.visible ? 'eye' : 'eyeOff'} size={14} />
                  </button>
                  {l.type === 'pixel' && l.rgbaBase64 && l.width && l.height
                    ? <Thumb rgba={l.rgbaBase64} width={l.width} height={l.height} smooth={l.role === 'reference'} />
                    : <div className="tile-layer-icon">▦</div>}
                  <span className="layer-title">{l.name}{l.type === 'tile' ? ` (${l.tileCount ?? 0})` : l.role === 'reference' ? ` (${l.resolutionScale ?? 1}×)` : ''}</span>
                </div>
              ))}
            </div>
            <LayerFooter
              disabled={!!state?.disabled || !state?.layers.length}
              canDelete={(state?.layers.length ?? 0) > 1 && !!state?.layers.find((l) => l.active)}
              onDelete={() => {
                const active = state?.layers.find((l) => l.active);
                if (active) send({ panel: 'layers', action: 'delete-layer', id: active.id });
              }}
              onAddPixelLayer={() => send({ panel: 'layers', action: 'add-pixel-layer' })}
              onAddTileLayer={() => send({ panel: 'layers', action: 'add-tile-layer' })}
              onAddReferenceLayer={() => send({ panel: 'layers', action: 'add-reference-layer' })}
              onImportReference={() => send({ panel: 'layers', action: 'import-reference' })}
              allowTileLayer={state?.allowTileLayer}
            />
          </>
        )}
        {panel === 'tiles' && (
          <div className="tile-set-panel-body">
            <div className="tile-set-terrain-bar">
              <span className="hint">Tile {state?.tiles.length ?? 0} 个</span>
              {painting ? <button type="button" className="small-btn active" onClick={() => setPaint({ ...paint, active: false })}>结束绘制</button> :
              <button type="button" className={inspect ? 'small-btn active' : 'small-btn'}
                aria-expanded={inspect && !painting}
                onClick={() => setInspect(v => !v)}>地形配置 {inspect ? '▾' : '▸'}</button>}
              <button
                type="button" className="icon-btn" title="Tile 集菜单" aria-label="Tile 集菜单"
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
                  { label: '从模板创建 Tile…', action: () => send({ panel: 'tiles', action: 'create-from-template' }) },
                  { label: 'divider', divider: true },
                  {
                    label: painting ? '✓ 绘制邻接位（退出）' : '绘制邻接位',
                    disabled: !paintSet,
                    action: () => setPaint({ active: !painting, brush: normalizeBrush(paint.brush, paintSet) }),
                  },
                ]}
              />
            )}
            {painting && paintSet && (
              <TerrainPaintBar
                set={paintSet}
                brush={normalizeBrush(paint.brush, paintSet)}
                onChange={(brush) => setPaint({ active: true, brush })}
              />
            )}
            <div ref={grid} className={`tile-grid ${painting ? 'painting' : ''}`} {...(painting ? paintHandlers : {})}>
              {(state?.tiles ?? []).map((t, index) => {
                const set = paintSet;
                const terrainName = t.terrain ? set?.terrains.find((x) => x.id === t.terrain?.terrain)?.name ?? `地形 ${t.terrain.terrain}` : '未归属';
                const bits = t.terrain ? Object.values(t.terrain.peeringBits).filter((v) => v !== undefined) : [];
                const empty = bits.filter((v) => v === -1).length;
                const tips = painting
                  ? '左键涂 · Shift+拖动换位 · 右键空白 · Alt+左键任意 · 双击编辑像素'
                  : '单击选中 · 拖动换位 · 双击编辑像素 · 右键菜单';
                const detail = `${t.name}\n${t.width}×${t.height} px · ID ${t.id.slice(0, 8)}\n本格 ${terrainName}\n邻接位 ${bits.length} 项（空白 ${empty}）\n${tips}`;
                return (
                  <button
                    key={t.id}
                    type="button"
                    data-tile-id={t.id}
                    className={`tile-slot ${t.selected || t.active ? 'selected' : ''}`}
                    {...swatchDrag(index, t.id)}
                    aria-current={t.active}
                    aria-pressed={t.selected ?? t.active}
                    onClick={e => { if (!suppressClickRef.current) send({ panel: 'tiles', action: 'select-tile', id: t.id, toggle: !painting && e.ctrlKey }); }}
                    onDoubleClick={() => send({ panel: 'tiles', action: 'isolate-tile', id: t.id })}
                    onContextMenu={(e) => {
                      if (painting && (e.target as Element).closest?.('[data-paint-key]')) return;
                      e.preventDefault();
                    }}
                    title={detail}
                  >
                    <span className="tile-thumb-wrap">
                      <Thumb rgba={t.rgbaBase64} width={t.width} height={t.height} size={40} />
                      {painting && set && <TilePeeringOverlay tile={t} set={set} />}
                    </span>
                  </button>
                );
              })}
              <button type="button" className="tile-slot add-slot" onClick={() => send({ panel: 'tiles', action: 'add-blank-tile' })} title="新建单个 Tile"><Icon name="plus" size={18} /></button>
            </div>
            <div className="panel-footer two-actions">
              <button type="button" disabled={!state?.activeTileId || !state.allowTileLayer} onClick={() => send({ panel: 'tiles', action: 'clone-tile' })}>复制</button>
              <button type="button" disabled={!state?.activeTileId || !state.allowTileLayer} onClick={() => send({ panel: 'tiles', action: 'delete-tile' })}>删除</button>
            </div>
            {inspect && !painting && <TileTerrainEditor
              tile={activeTileSnapshot}
              terrainSet={paintSet}
              onChange={(id, terrain) => send({ panel: 'tiles', action: 'set-terrain', id, terrain })}
              onManageTerrainSet={() => send({ panel: 'tiles', action: 'manage-terrain-set' })}
              paint={paint}
              onPaintChange={setPaint}
              showPaintBar={false}
              onChangeSet={(set) => send({ panel: 'tiles', action: 'update-terrain-set', set })}
            />}
          </div>
        )}
        {panel === 'palette' && (
          <PalettePanel
            foreground={state?.foreground ?? [240, 220, 130, 255]}
            palette={state?.palette ?? { swatchSize: DEFAULT_SWATCH_SIZE, palettes: [], active: null }}
            onAction={sendPalette}
          />
        )}
        {panel === 'color' && (
          <ColorPanel
            foreground={state?.foreground ?? [240, 220, 130, 255]}
            background={state?.background ?? [29, 43, 83, 255]}
            onSetForeground={(color) => send({ panel: 'color', action: 'set-foreground', color })}
            onSetBackground={(color) => send({ panel: 'color', action: 'set-background', color })}
            onSwapColors={() => send({ panel: 'color', action: 'swap-colors' })}
            onCanvasPick={() => send({ panel: 'color', action: 'activate-canvas-picker' })}
          />
        )}
      </div>
    </div>
  );
}
