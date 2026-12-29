import { useEffect, useRef, useState } from 'react';
import type { TerrainSetDef } from '../../types';
import type { TerrainId } from '../../tiles/autotile/model';
import { AUTOTILE_MODE_LABELS } from '../../tiles/autotile/model';
import { instantiateTemplate, type TileDraft, type TileTemplate } from '../../tiles/templates/model';
import { rgbaCss } from './common';

export interface NewTileResult {
  set: TerrainSetDef;
  template: TileTemplate;
  name: string;
  drafts: TileDraft[];
}

export interface NewTileDialogProps {
  terrainSets: TerrainSetDef[];
  templates: TileTemplate[];
  initialSetId: string | null;
  defaultName: string;
  onSave: (result: NewTileResult) => void;
  onCancel: () => void;
  onManageTerrainSets: () => void;
  onManageTemplates: () => void;
}

/** 模板预览（最近邻缩放） */
function TemplatePreview({ drafts }: { drafts: TileDraft[] }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const cell = 48;
  useEffect(() => {
    const c = ref.current;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return;
    c.width = cell * 4;
    c.height = cell * Math.ceil(Math.min(drafts.length, 16) / 4);
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.imageSmoothingEnabled = false;
    drafts.slice(0, 16).forEach((d, i) => {
      const tmp = document.createElement('canvas');
      tmp.width = d.width; tmp.height = d.height;
      tmp.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(d.rgba), d.width, d.height), 0, 0);
      ctx.drawImage(tmp, (i % 4) * cell, Math.floor(i / 4) * cell, cell, cell);
    });
  }, [drafts]);
  return (
    <div className="template-preview">
      <canvas ref={ref} className="alpha-checker" />
      {drafts.length > 16 && <div className="hint">仅预览前 16 张，共 {drafts.length} 张</div>}
    </div>
  );
}

function defaultMapping(template: TileTemplate, set: TerrainSetDef): Record<string, TerrainId> {
  const map: Record<string, TerrainId> = {};
  template.slots.forEach((s, i) => { map[s.key] = set.terrains[Math.min(i, set.terrains.length - 1)]?.id ?? set.baseTerrain; });
  return map;
}

/** 新建 Tile：选地形集 + 模板库模板 + 槽位映射（单组），不再绑定 PNG 模板 */
export function NewTileDialog(props: NewTileDialogProps) {
  const [setId, setSetId] = useState<string>(props.initialSetId ?? props.terrainSets[0]?.id ?? '');
  const [templateId, setTemplateId] = useState<string>(props.templates[0]?.id ?? '');
  const [name, setName] = useState(props.defaultName);
  const [error, setError] = useState('');
  const set = props.terrainSets.find((s) => s.id === setId) ?? null;
  const template = props.templates.find((t) => t.id === templateId) ?? props.templates[0] ?? null;
  const [mapping, setMapping] = useState<Record<string, TerrainId>>(() =>
    template && set ? defaultMapping(template, set) : {},
  );

  const effectiveMapping = template && set
    ? Object.fromEntries(template.slots.map((s) => [s.key, mapping[s.key] ?? defaultMapping(template, set)[s.key]]))
    : mapping;

  const drafts = template && set
    ? instantiateTemplate(template, set, effectiveMapping, set.tileWidth, set.tileHeight, name)
    : [];

  const confirm = () => {
    if (!set) { setError('请先创建地形集'); return; }
    if (!template || !drafts.length) { setError('请先选择模板'); return; }
    props.onSave({ set, template, name: name.trim(), drafts });
  };

  return (
    <div className="modal-backdrop">
      <div className="modal-box modal-box-wide new-tile-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="modal-title">新建 Tile</div>
        <div className="modal-description">
          选择地形集与模板库中的模板，再把模板自带的地形槽位映射到该地形集的地形，即可批量创建并写入邻接位。
        </div>
        {!props.terrainSets.length ? (
          <div className="empty-template">
            <p>当前画布还没有地形集，无法为 Tile 设置邻接位。</p>
            <button type="button" className="primary" onClick={props.onManageTerrainSets}>创建地形集…</button>
          </div>
        ) : !props.templates.length ? (
          <div className="empty-template">
            <p>模板库为空，请先创建模板。</p>
            <button type="button" className="primary" onClick={props.onManageTemplates}>模板管理…</button>
          </div>
        ) : (
          <>
            <div className="modal-fields">
              <label className="modal-field">
                <span>地形集</span>
                <select value={setId} onChange={(e) => {
                  setSetId(e.target.value);
                  const next = props.terrainSets.find((s) => s.id === e.target.value);
                  if (next && template) setMapping(defaultMapping(template, next));
                  setError('');
                }}>
                  {props.terrainSets.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
                {set && <span className="hint">{AUTOTILE_MODE_LABELS[set.mode]} · {set.tileWidth}×{set.tileHeight} · {set.terrains.map((t) => t.name).join(' / ')}</span>}
              </label>
              <label className="modal-field">
                <span>模板</span>
                <span className="template-select-row">
                  <select value={template?.id ?? ''} onChange={(e) => {
                    setTemplateId(e.target.value);
                    const next = props.templates.find((t) => t.id === e.target.value);
                    if (next && set) setMapping(defaultMapping(next, set));
                    setError('');
                  }}>
                    {props.templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                  <button type="button" className="small-btn" onClick={props.onManageTemplates}>模板管理…</button>
                </span>
                {template && <span className="hint">{template.slots.length} 个地形槽位 · {template.tiles.length} 张</span>}
              </label>
              <label className="modal-field">
                <span>名称前缀</span>
                <input type="text" value={name} onChange={(e) => setName(e.target.value)} />
              </label>
            </div>
            {template && set && (
              <div className="template-mapping-list">
                <div className="studio-section-head"><strong>槽位映射</strong><span className="hint">模板槽位 → 目标地形集地形</span></div>
                {template.slots.map((slot) => (
                  <div key={slot.key} className="template-mapping-row">
                    <span className="template-mapping-swatch" style={{ backgroundColor: rgbaCss(slot.color) }} />
                    <span className="template-mapping-key">{slot.label}</span>
                    <span className="hint">→</span>
                    <select
                      value={effectiveMapping[slot.key] ?? ''}
                      onChange={(e) => setMapping((prev) => ({ ...prev, [slot.key]: Number(e.target.value) }))}
                    >
                      {set.terrains.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </select>
                  </div>
                ))}
              </div>
            )}
            {drafts.length > 0 && <TemplatePreview drafts={drafts} />}
            {error && <div className="modal-error">{error}</div>}
            <div className="modal-actions">
              <button type="button" onClick={props.onCancel}>取消</button>
              <button type="button" className="primary" onClick={confirm}>创建 {drafts.length} 张</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

