import { useState } from 'react';
import type { RGBA, TerrainDef, TerrainSetDef } from '../../types';
import { AUTOTILE_MODE_LABELS, type AutotileMode } from '../../tiles/autotile/model';
import {
  addTerrain, canAddTerrain, canRemoveTerrain, countTerrainRefs, createTerrainSet,
  removeTerrain, renameTerrain, setBaseTerrain,
} from '../../tiles/terrain/model';
import { ColorButton } from '../ColorPicker';
import { intField } from './common';
import type { CanvasDocument } from '../../types';

export interface TerrainSetDialogProps {
  doc: CanvasDocument | null;
  /** 传入为编辑模式；null 为新建 */
  initialSet: TerrainSetDef | null;
  onSave: (set: TerrainSetDef) => void;
  onCancel: () => void;
}

/** 独立地形集管理对话框（稳定 id + 引用提示）；主窗口权威写入 */
export function TerrainSetDialog(props: TerrainSetDialogProps) {
  const { initialSet } = props;
  const editing = !!initialSet;
  const [name, setName] = useState(initialSet?.name ?? '地形集');
  const [mode, setMode] = useState<AutotileMode>(initialSet?.mode ?? 'dual-corner');
  const [tw, setTw] = useState(String(initialSet?.tileWidth ?? 32));
  const [th, setTh] = useState(String(initialSet?.tileHeight ?? 32));
  const [set, setSet] = useState<TerrainSetDef>(() => initialSet ?? createTerrainSet('地形集', 'dual-corner', 32, 32));
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);

  const refs = (id: number) => props.doc ? countTerrainRefs(props.doc, set, id) : { tiles: 0, peeringBits: 0, cells: 0, total: 0 };
  const save = () => {
    const w = intField({ tw }, 'tw', 1, 1024);
    const h = intField({ th }, 'th', 1, 1024);
    if (w === null || h === null) { setError('tile 宽高需为 1–1024 的整数'); return; }
    if (!name.trim()) { setError('请输入地形集名称'); return; }
    const finalSet: TerrainSetDef = { ...set, name: name.trim(), tileWidth: w!, tileHeight: h! };
    props.onSave(finalSet);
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
        <div className="modal-title">{editing ? `编辑地形集「${initialSet.name}」` : '新建地形集'}</div>
        <div className="modal-description">
          先配置地形种类与颜色，再按模板创建 Tile；地形 id 稳定不复用，删除时保留已有引用并标缺失。
          {set.mode === 'dual-corner' && ' 双网格角模式固定 2 种地形。'}
        </div>
        <div className="modal-fields">
          <label className="modal-field">
            <span>名称</span>
            <input type="text" value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="modal-field">
            <span>模式</span>
            <select value={mode} disabled={editing} onChange={(e) => {
              const next = e.target.value as AutotileMode;
              setMode(next);
              const fresh = createTerrainSet(name, next, Number(tw) || 32, Number(th) || 32);
              setSet(fresh);
            }}>
              {(Object.keys(AUTOTILE_MODE_LABELS) as AutotileMode[]).map((m) => <option key={m} value={m}>{AUTOTILE_MODE_LABELS[m]}</option>)}
            </select>
          </label>
          <label className="modal-field">
            <span>tile 宽</span>
            <input type="text" inputMode="numeric" value={tw} disabled={editing} onChange={(e) => setTw(e.target.value)} />
            <span className="hint">px</span>
          </label>
          <label className="modal-field">
            <span>tile 高</span>
            <input type="text" inputMode="numeric" value={th} disabled={editing} onChange={(e) => setTh(e.target.value)} />
            <span className="hint">px</span>
          </label>
        </div>
        <div className="terrain-set-dialog-list">
          <div className="studio-section-head">
            <strong>地形</strong>
            <span className="hint">{set.terrains.length} 种 · 颜色用于邻接位编辑与 Tilemap 色板</span>
            <span className="tab-spacer" />
            <button type="button" className="small-btn" disabled={!canAddTerrain(set)} onClick={() => setSet((prev) => addTerrain(prev))}>+ 地形</button>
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
                  底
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
          <button type="button" className="primary" onClick={save}>{editing ? '保存' : '创建'}</button>
        </div>
      </div>
    </div>
  );
}
