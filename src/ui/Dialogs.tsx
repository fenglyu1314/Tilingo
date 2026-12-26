import { useState } from 'react';
import type { RGBA } from '../types';
import { ColorButton, rgbaToHex } from './ColorPicker';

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
}) {
  return (
    <div className="modal-backdrop">
      <div className="modal-box" onClick={(e) => e.stopPropagation()}>
        <div className="modal-title">{props.title}</div>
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
