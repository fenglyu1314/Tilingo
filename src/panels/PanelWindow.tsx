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
import { Icon } from '../ui/icons';
import { ColorPanel, LayerFooter, PalettePanel, useLayerDrag } from '../ui/Panels';
import { TileTerrainEditor } from '../ui/tiles/TileTerrainEditor';

function Thumb({ rgba, width, height, smooth = false }: { rgba: string; width: number; height: number; smooth?: boolean }) {
  return (
    <canvas
      ref={(node) => {
        if (!node) return;
        node.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(base64ToBytes(rgba)), width, height), 0, 0);
      }}
      width={width}
      height={height}
      className={`thumb-canvas ${smooth ? 'thumb-smooth' : ''}`}
      style={{ width: 24, height: 24 }}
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
          <>
            <div className="tile-grid">
              {(state?.tiles ?? []).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className={`tile-slot ${t.active ? 'selected' : ''}`}
                  onClick={() => send({ panel: 'tiles', action: 'select-tile', id: t.id })}
                  onDoubleClick={() => send({ panel: 'tiles', action: 'isolate-tile', id: t.id })}
                  title={`${t.name} (${t.width}×${t.height})\n双击单独编辑`}
                >
                  <canvas
                    ref={(node) => {
                      if (!node) return;
                      node.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(base64ToBytes(t.rgbaBase64)), t.width, t.height), 0, 0);
                    }}
                    width={t.width}
                    height={t.height}
                    className="thumb-canvas"
                    style={{ width: 36, height: 36 }}
                  />
                  <span className="tile-slot-name">{t.name}</span>
                  <span className="tile-slot-size mono">{t.width}×{t.height}</span>
                </button>
              ))}
              <button type="button" className="tile-slot add-slot" onClick={() => send({ panel: 'tiles', action: 'new-tile' })}><Icon name="plus" size={18} /></button>
            </div>
            <div className="panel-footer two-actions">
              <button type="button" disabled={!state?.activeTileId} onClick={() => send({ panel: 'tiles', action: 'clone-tile' })}>复制</button>
              <button type="button" disabled={!state?.activeTileId} onClick={() => send({ panel: 'tiles', action: 'delete-tile' })}>删除</button>
            </div>
            <TileTerrainEditor
              tile={(state?.tiles ?? []).find((t) => t.active) ?? null}
              terrainSets={state?.terrainSets ?? []}
              onChange={(id, terrain) => send({ panel: 'tiles', action: 'set-terrain', id, terrain })}
              onManageTerrainSets={() => send({ panel: 'tiles', action: 'manage-terrain-sets' })}
            />
            <div className="panel-hint">单击选中 · 双击单独编辑</div>
          </>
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
