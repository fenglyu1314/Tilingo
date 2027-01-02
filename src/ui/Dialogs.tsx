import { useState } from 'react';
import type { RGBA } from '../types';
import { ColorButton, rgbaToCss, rgbaToHex } from './ColorPicker';

export interface DialogField {
  label: string;
  value?: string;
  onChange?: (v: string) => void;
  unit?: string;
  kind?: 'text' | 'color';
  color?: RGBA;
  onColorChange?: (c: RGBA) => void;
}

export function ModalDialog(props: {
  title: string;
  fields: DialogField[];
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  error?: string;
  description?: string;
}) {
  return (
    <div className="modal-backdrop">
      <div className="modal-box" onClick={(e) => e.stopPropagation()}>
        <div className="modal-title">{props.title}</div>
        {props.description && <div className="modal-description">{props.description}</div>}
        <div className="modal-fields">
          {props.fields.map((f) => f.kind === 'color' && f.color && f.onColorChange ? (
            <div key={f.label} className="modal-field modal-color-field">
              <span>{f.label}</span>
              <div className="modal-color-controls">
                <ColorButton value={f.color} onChange={f.onColorChange} title={f.label} />
                <span className="mono">{rgbaToHex(f.color)}</span>
              </div>
            </div>
          ) : (
            <label key={f.label} className="modal-field">
              <span>{f.label}</span>
              <input
                type="text"
                value={f.value ?? ''}
                autoFocus={f.label === '名称'}
                onChange={(e) => f.onChange?.(e.target.value)}
              />
              {f.unit && <span className="hint">{f.unit}</span>}
            </label>
          ))}
        </div>
        {props.error && <div className="modal-error">{props.error}</div>}
        <div className="modal-actions">
          <button type="button" onClick={props.onCancel}>取消</button>
          <button type="button" className="primary" onClick={props.onConfirm}>{props.confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}

export function useNumberField(initial: number) {
  return useState(String(initial));
}

export interface SizePreset { group: string; width: number; height: number }

/** 新建画布常用尺寸预设（D-036），按用途分组 */
export const CANVAS_SIZE_PRESETS: SizePreset[] = [
  { group: '像素方块', width: 16, height: 16 },
  { group: '像素方块', width: 32, height: 32 },
  { group: '像素方块', width: 64, height: 64 },
  { group: '像素方块', width: 128, height: 128 },
  { group: '像素方块', width: 256, height: 256 },
  { group: '像素方块', width: 512, height: 512 },
  { group: '地图 / 大画布', width: 512, height: 256 },
  { group: '地图 / 大画布', width: 1024, height: 512 },
  { group: '地图 / 大画布', width: 1024, height: 1024 },
  { group: '地图 / 大画布', width: 2048, height: 1024 },
  { group: '地图 / 大画布', width: 2048, height: 2048 },
  { group: '屏幕比例', width: 320, height: 180 },
  { group: '屏幕比例', width: 640, height: 360 },
  { group: '屏幕比例', width: 1280, height: 720 },
];

/** 新建 Tile 常用尺寸预设（D-041），按图块 / 精灵 / 大图块分组 */
export const TILE_SIZE_PRESETS: SizePreset[] = [
  { group: '常用方块', width: 8, height: 8 },
  { group: '常用方块', width: 16, height: 16 },
  { group: '常用方块', width: 24, height: 24 },
  { group: '常用方块', width: 32, height: 32 },
  { group: '常用方块', width: 48, height: 48 },
  { group: '常用方块', width: 64, height: 64 },
  { group: '精灵 / 非方形', width: 16, height: 24 },
  { group: '精灵 / 非方形', width: 16, height: 32 },
  { group: '精灵 / 非方形', width: 32, height: 48 },
  { group: '精灵 / 非方形', width: 32, height: 64 },
  { group: '精灵 / 非方形', width: 64, height: 32 },
  { group: '精灵 / 非方形', width: 64, height: 128 },
  { group: '大图块', width: 96, height: 96 },
  { group: '大图块', width: 128, height: 64 },
  { group: '大图块', width: 128, height: 128 },
  { group: '大图块', width: 256, height: 256 },
];

const sizeGroups = (presets: readonly SizePreset[]) => presets.reduce<Array<{ group: string; items: SizePreset[] }>>(
  (acc, preset) => {
    let entry = acc.find((g) => g.group === preset.group);
    if (!entry) { entry = { group: preset.group, items: [] }; acc.push(entry); }
    entry.items.push(preset);
    return acc;
  },
  [],
);

export const CUSTOM_CANVAS_SIZE = 'custom';

/** 宽高命中预设时返回 `WxH`，否则返回自定义 */
function presetKey(presets: readonly SizePreset[], width: number, height: number): string {
  const hit = presets.find((p) => p.width === width && p.height === height);
  return hit ? `${hit.width}x${hit.height}` : CUSTOM_CANVAS_SIZE;
}

export function canvasPresetKey(width: number, height: number): string {
  return presetKey(CANVAS_SIZE_PRESETS, width, height);
}

export function tilePresetKey(width: number, height: number): string {
  return presetKey(TILE_SIZE_PRESETS, width, height);
}

export type NewCanvasBgMode = 'transparent' | 'black' | 'white' | 'custom';

export const NEW_CANVAS_BG_COLORS: Record<Exclude<NewCanvasBgMode, 'custom'>, RGBA> = {
  transparent: [0, 0, 0, 0],
  black: [0, 0, 0, 255],
  white: [255, 255, 255, 255],
};

export const DEFAULT_NEW_CANVAS_CUSTOM_BG: RGBA = [128, 144, 168, 255];

const NEW_CANVAS_BG_OPTIONS: Array<{ mode: NewCanvasBgMode; label: string; swatch: RGBA }> = [
  { mode: 'transparent', label: '透明', swatch: NEW_CANVAS_BG_COLORS.transparent },
  { mode: 'black', label: '黑色', swatch: NEW_CANVAS_BG_COLORS.black },
  { mode: 'white', label: '白色', swatch: NEW_CANVAS_BG_COLORS.white },
  { mode: 'custom', label: '自定义', swatch: DEFAULT_NEW_CANVAS_CUSTOM_BG },
];

export interface NewSurfaceDialogProps {
  geometry?: 'ortho' | 'iso';
  onGeometryChange?: (geometry: 'ortho' | 'iso') => void;
  title: string;
  confirmLabel: string;
  sizePresets: readonly SizePreset[];
  radioName: string;
  name: string;
  width: string;
  height: string;
  bgMode: NewCanvasBgMode;
  customBg: RGBA;
  error?: string;
  onNameChange: (v: string) => void;
  onSizeChange: (w: string, h: string) => void;
  onBgModeChange: (mode: NewCanvasBgMode) => void;
  onCustomBgChange: (c: RGBA) => void;
  onConfirm: () => void;
  onCancel: () => void;
}

/** 新建画布 / 新建 Tile 共享模态对话框：常用尺寸预设、宽高输入与背景快捷选项（D-036 / D-041） */
function NewSurfaceDialog(props: NewSurfaceDialogProps) {
  const w = Number(props.width);
  const h = Number(props.height);
  const preset = Number.isFinite(w) && Number.isFinite(h) ? presetKey(props.sizePresets, w, h) : CUSTOM_CANVAS_SIZE;
  return (
    <div className="modal-backdrop">
      <div
        className="modal-box modal-box-wide"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          const target = e.target as HTMLElement;
          if (e.key === 'Escape') { e.preventDefault(); props.onCancel(); }
          else if (e.key === 'Enter' && target.tagName === 'INPUT' && (target as HTMLInputElement).type === 'text') {
            e.preventDefault();
            props.onConfirm();
          }
        }}
      >
        <div className="modal-title">{props.title}</div>
        <div className="modal-fields new-canvas-fields">
          <label className="modal-field">
            <span>名称</span>
            <input type="text" value={props.name} autoFocus onChange={(e) => props.onNameChange(e.target.value)} />
          </label>
          <label className="modal-field">
            <span>常用尺寸</span>
            <select
              value={preset}
              onChange={(e) => {
                const hit = props.sizePresets.find((p) => `${p.width}x${p.height}` === e.target.value);
                if (hit) props.onSizeChange(String(hit.width), String(hit.height));
              }}
            >
              {sizeGroups(props.sizePresets).map((g) => (
                <optgroup key={g.group} label={g.group}>
                  {g.items.map((p) => (
                    <option key={`${p.width}x${p.height}`} value={`${p.width}x${p.height}`}>{p.width} × {p.height} px</option>
                  ))}
                </optgroup>
              ))}
              <option value={CUSTOM_CANVAS_SIZE}>自定义</option>
            </select>
          </label>
          {props.onGeometryChange && <label className="modal-field">
            <span>Tile 视角</span>
            <select value={props.geometry} onChange={e => props.onGeometryChange?.(e.target.value === 'iso' ? 'iso' : 'ortho')}>
              <option value="ortho">矩形正交 · 32 × 32</option>
              <option value="iso">菱形等距 · 64 × 32</option>
            </select>
          </label>}
          <div className="modal-field nc-size-field">
            <span>宽 / 高</span>
            <div className="nc-size-controls">
              <input type="text" inputMode="numeric" aria-label="宽度" value={props.width}
                onChange={(e) => props.onSizeChange(e.target.value, props.height)} />
              <span className="hint">px</span>
              <button type="button" className="icon-btn nc-swap-btn" title="交换宽高"
                onClick={() => props.onSizeChange(props.height, props.width)}>⇄</button>
              <input type="text" inputMode="numeric" aria-label="高度" value={props.height}
                onChange={(e) => props.onSizeChange(props.width, e.target.value)} />
              <span className="hint">px</span>
            </div>
          </div>
          <div className="modal-field nc-bg-field">
            <span>背景颜色</span>
            <div className="nc-bg-modes" role="radiogroup" aria-label="背景颜色">
              {NEW_CANVAS_BG_OPTIONS.map((opt) => {
                const color = opt.mode === 'custom' ? props.customBg : opt.swatch;
                return (
                  <label key={opt.mode} className={`nc-bg-option ${props.bgMode === opt.mode ? 'active' : ''}`}>
                    <input type="radio" name={props.radioName} value={opt.mode}
                      checked={props.bgMode === opt.mode} onChange={() => props.onBgModeChange(opt.mode)} />
                    <span className={`nc-bg-swatch alpha-checker ${opt.mode === 'transparent' ? 'nc-bg-swatch-transparent' : ''}`}>
                      <span className="nc-bg-swatch-fill" style={{ background: rgbaToCss(color) }} />
                    </span>
                    <span>{opt.label}</span>
                  </label>
                );
              })}
            </div>
          </div>
          {props.bgMode === 'custom' && (
            <div className="modal-field nc-custom-bg-field">
              <span>自定义色</span>
              <div className="modal-color-controls">
                <ColorButton value={props.customBg} onChange={props.onCustomBgChange} title="自定义背景颜色" />
                <span className="mono">{rgbaToHex(props.customBg)}</span>
              </div>
            </div>
          )}
        </div>
        {props.error && <div className="modal-error">{props.error}</div>}
        <div className="modal-actions">
          <button type="button" onClick={props.onCancel}>取消</button>
          <button type="button" className="primary" onClick={props.onConfirm}>{props.confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}

export type NewCanvasDialogProps = Omit<NewSurfaceDialogProps, 'title' | 'confirmLabel' | 'sizePresets' | 'radioName'>;

/** 新建画布专用模态对话框：常用尺寸预设、宽高输入与背景快捷选项（D-036） */
export function NewCanvasDialog(props: NewCanvasDialogProps) {
  return <NewSurfaceDialog {...props} title="新建画布" confirmLabel="创建画布" sizePresets={CANVAS_SIZE_PRESETS} radioName="new-canvas-bg" />;
}

/** 新建 Tile 专用模态对话框：Tile 尺寸预设、宽高输入与背景快捷选项（D-041） */
export interface ContextMenuItem {
  label: string;
  action?: () => void;
  disabled?: boolean;
  divider?: boolean;
}

export function ContextMenu(props: { x: number; y: number; items: ContextMenuItem[]; onClose: () => void }) {
  return (
    <div className="context-backdrop" onClick={props.onClose} onContextMenu={(e) => e.preventDefault()}>
      <div className="context-menu" style={{ left: Math.min(props.x, window.innerWidth - 190), top: Math.min(props.y, window.innerHeight - 150) }} onClick={(e) => e.stopPropagation()}>
        {props.items.map((item, i) => item.divider ? (
          <div key={i} className="menu-divider" />
        ) : (
          <button
            key={item.label}
            type="button"
            disabled={item.disabled}
            onClick={() => { props.onClose(); item.action?.(); }}
          >
            {item.label}
          </button>
        ))}
      </div>
    </div>
  );
}
