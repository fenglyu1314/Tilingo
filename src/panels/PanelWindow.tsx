import { useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from '../ipc/commands';
import { base64ToBytes } from '../ipc/events';
import { emitPanelAction, PANEL_TITLES, type PanelAction, type PanelId, type PanelSyncPayload } from '../ipc/panels';
import type { RGBA } from '../types';
import { Icon } from '../ui/icons';
import { PalettePanel } from '../ui/Panels';

function Thumb({ rgba, width, height }: { rgba: string; width: number; height: number }) {
  return (
    <canvas
      ref={(node) => {
        if (!node) return;
        node.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(base64ToBytes(rgba)), width, height), 0, 0);
      }}
      width={width}
      height={height}
      className="thumb-canvas"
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
  const setFg = (color: RGBA) => send({ panel: 'palette', action: 'set-foreground', color });
  const setBg = (color: RGBA) => send({ panel: 'palette', action: 'set-background', color });

  return (
    <div className="standalone-window">
      <div className="standalone-toolbar">
        <strong>{PANEL_TITLES[panel]}</strong>
        <span className="option-right">
          <button type="button" className="small-btn" onClick={() => send({ panel, action: 'dock' })}>停靠回主窗口</button>
        </span>
      </div>
      <div className="panel-window-body">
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
                <div key={l.id} className={`layer-row ${l.active ? 'selected' : ''}`} onClick={() => send({ panel: 'layers', action: 'select-layer', id: l.id })}>
                  <button type="button" className="icon-btn" title={l.visible ? '隐藏' : '显示'} onClick={(e) => { e.stopPropagation(); send({ panel: 'layers', action: 'toggle-layer', id: l.id }); }}>
                    <Icon name={l.visible ? 'eye' : 'eyeOff'} size={14} />
                  </button>
                  {l.type === 'pixel' && l.rgbaBase64 && l.width && l.height
                    ? <Thumb rgba={l.rgbaBase64} width={l.width} height={l.height} />
                    : <div className="tile-layer-icon">▦</div>}
                  <span className="layer-title">{l.name}{l.type === 'tile' ? ` (${l.tileCount ?? 0})` : ''}</span>
                  <span className="layer-row-actions">
                    <button type="button" className="icon-btn" title="上移" onClick={(e) => { e.stopPropagation(); send({ panel: 'layers', action: 'move-layer', id: l.id, delta: 1 }); }}><Icon name="up" size={12} /></button>
                    <button type="button" className="icon-btn" title="下移" onClick={(e) => { e.stopPropagation(); send({ panel: 'layers', action: 'move-layer', id: l.id, delta: -1 }); }}><Icon name="down" size={12} /></button>
                    <button type="button" className="icon-btn" title="删除" onClick={(e) => { e.stopPropagation(); send({ panel: 'layers', action: 'delete-layer', id: l.id }); }}><Icon name="trash" size={12} /></button>
                  </span>
                </div>
              ))}
            </div>
            <div className="panel-footer two-actions">
              <button type="button" onClick={() => send({ panel: 'layers', action: 'add-pixel-layer' })}><Icon name="plus" size={12} /> 像素图层</button>
              <button type="button" onClick={() => send({ panel: 'layers', action: 'add-tile-layer' })}><Icon name="plus" size={12} /> Tile 图层</button>
            </div>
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
                  onDoubleClick={() => send({ panel: 'tiles', action: 'open-tile-editor', id: t.id })}
                  title={`${t.name} (${t.width}×${t.height})\n双击进入独立编辑`}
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
            <div className="panel-hint">单击选中 · 双击打开独立编辑窗口</div>
          </>
        )}
        {panel === 'palette' && (
          <PalettePanel foreground={state?.foreground ?? [240, 220, 130, 255]} onSetForeground={setFg} onSetBackground={setBg} />
        )}
      </div>
    </div>
  );
}
