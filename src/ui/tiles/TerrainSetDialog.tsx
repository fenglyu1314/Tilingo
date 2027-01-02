import { useState } from 'react';
import type { RGBA, TerrainDef, TerrainSetDef } from '../../types';
import { AUTOTILE_MODE_LABELS, type AutotileMode } from '../../tiles/autotile/model';
import {
  addTerrain, canAddTerrain, canRemoveTerrain, countTerrainRefs,
  removeTerrain, renameTerrain, setBaseTerrain,
} from '../../tiles/terrain/model';
import { allTiles } from '../../model/document';
import { ColorButton } from '../ColorPicker';
import { intField } from './common';
import type { CanvasDocument } from '../../types';

export interface TerrainSetDialogProps {
  doc: CanvasDocument | null;
  set: TerrainSetDef;
  onSave: (set: TerrainSetDef) => void;
  onCancel: () => void;
}

/** 单一地形集设置对话框（主窗口权威写入；无新建 / 删除地形集入口） */
export function TerrainSetDialog(props: TerrainSetDialogProps) {
  const initialSet = props.set;
  const [mode, setMode] = useState<AutotileMode>(initialSet.mode);
  const [tw, setTw] = useState(String(initialSet.tileWidth));
  const [th, setTh] = useState(String(initialSet.tileHeight));
  const [set, setSet] = useState<TerrainSetDef>(initialSet);
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);
  // 已有 Tile 或 Tilemap 时锁定模式与 tile 尺寸，避免与既有像素格尺寸冲突
  const locked = !!props.doc && (allTiles(props.doc).length > 0 || props.doc.tilemaps.length > 0);

  const refs = (id: number) => props.doc ? countTerrainRefs(props.doc, set, id) : { tiles: 0, peeringBits: 0, cells: 0, total: 0 };
  const save = () => {
    const w = intField({ tw }, 'tw', 1, 1024);
    const h = intField({ th }, 'th', 1, 1024);
    if (w === null || h === null) { setError('tile 宽高需为 1–1024 的整数'); return; }
    props.onSave({ ...set, tileWidth: w!, tileHeight: h! });
  };

  const updateTerrain = (id: number, patch: Partial<TerrainDef>) => {
    setSet((prev) => ({
      ...prev,
      terrains: prev.terrains.map((t) => (t.id === id ? { ...t, ...patch } : t)),
    }));
  };

  return (
    <div className="modal-backdrop">
      <div className="modal-box modal-box-wide terrain-set-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="modal-title">地形集设置</div>
        <div className="modal-description">
          创建首张 Tile 或地图后，视角、模式与尺寸锁定。默认地形用于新图层的填充和边界。
        </div>
        <div className="modal-fields">
          <label className="modal-field">
            <span>画布视角</span>
            <select disabled={locked} value={set.geometry ?? 'ortho'} onChange={e => setSet({ ...set, geometry: e.target.value === 'iso' ? 'iso' : 'ortho' })}>
              <option value="ortho">矩形正交</option><option value="iso">菱形等距</option>
            </select>
          </label>
          <label className="modal-field">
            <span>拼接模式</span>
            <select value={mode} disabled={locked} title={locked ? '已有 Tile 或 Tilemap，模式已锁定' : undefined} onChange={(e) => {
              const next = e.target.value as AutotileMode;
              setMode(next);
              setSet((prev) => ({ ...prev, mode: next }));
            }}>
              {(Object.keys(AUTOTILE_MODE_LABELS) as AutotileMode[]).map((m) => <option key={m} value={m}>{AUTOTILE_MODE_LABELS[m]}</option>)}
            </select>
          </label>
          <label className="modal-field">
            <span>tile 宽</span>
            <input type="text" inputMode="numeric" value={tw} disabled={locked} title={locked ? '已有 Tile 或 Tilemap，尺寸已锁定' : undefined} onChange={(e) => setTw(e.target.value)} />
            <span className="hint">px</span>
          </label>
          <label className="modal-field">
            <span>tile 高</span>
            <input type="text" inputMode="numeric" value={th} disabled={locked} title={locked ? '已有 Tile 或 Tilemap，尺寸已锁定' : undefined} onChange={(e) => setTh(e.target.value)} />
            <span className="hint">px</span>
          </label>
        </div>
        <div className="terrain-set-dialog-list">
          <div className="studio-section-head">
            <strong>地形</strong>
            <span className="hint">{set.terrains.length + 1} 种 · 颜色用于邻接位编辑与 Tilemap 色板</span>
            <span className="tab-spacer" />
            <button type="button" className="small-btn" disabled={!canAddTerrain(set)} onClick={() => setSet((prev) => addTerrain(prev))}>+ 地形</button>
          </div>
          <div className="terrain-set-row">
            <span className="terrain-swatch alpha-checker" />
            <span className="terrain-name">空白（透明）</span>
            <label className="check-label"><input type="radio" checked={set.baseTerrain === -1} onChange={() => setSet(prev => setBaseTerrain(prev, -1))} />默认</label>
          </div>
          {set.terrains.map((t) => {
            const r = refs(t.id);
            return (
              <div key={t.id} className="terrain-set-row">
                <ColorButton value={t.color} onChange={(c: RGBA) => updateTerrain(t.id, { color: c })} title="地形颜色" />
                <input
                  type="text" className="terrain-name" value={t.name}
                  onChange={(e) => setSet((prev) => renameTerrain(prev, t.id, e.target.value))}
                />
                <span className="mono hint">#{t.id}</span>
                <label className="check-label" title="底地形：新建 Tilemap 自动层的填充地形">
                  <input type="radio" checked={set.baseTerrain === t.id} onChange={() => setSet((prev) => setBaseTerrain(prev, t.id))} />
                  默认
                </label>
                {r.total > 0 && <span className="hint">引用 {r.total}（tile {r.tiles} / 邻接位 {r.peeringBits} / 地图格 {r.cells}）</span>}
                {canRemoveTerrain(set) && (confirmDelete === t.id ? (
                  <span className="terrain-delete-confirm">
                    <button type="button" className="small-btn" onClick={() => {
                      setSet((prev) => removeTerrain(prev, t.id));
                      setConfirmDelete(null);
                    }}>确认删除</button>
                    <button type="button" className="small-btn" onClick={() => setConfirmDelete(null)}>取消</button>
                  </span>
                ) : (
                  <button type="button" className="small-btn" onClick={() => {
                    if (r.total > 0) setConfirmDelete(t.id);
                    else setSet((prev) => removeTerrain(prev, t.id));
                  }} title="删除地形（id 不复用）">
                    {r.total > 0 ? '删除…' : '删除'}
                  </button>
                ))}
              </div>
            );
          })}
        </div>
        {error && <div className="modal-error">{error}</div>}
        <div className="modal-actions">
          <button type="button" onClick={props.onCancel}>取消</button>
          <button type="button" className="primary" onClick={save}>保存</button>
        </div>
      </div>
    </div>
  );
}
