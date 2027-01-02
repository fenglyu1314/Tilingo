import { useEffect, useLayoutEffect, useRef, useState, useMemo } from 'react';
import type { TerrainSetDef } from '../../types';
import type { TerrainId } from '../../tiles/autotile/model';
import { AUTOTILE_MODE_LABELS } from '../../tiles/autotile/model';
import { terrainOptions } from '../../tiles/terrain/model';
import { connectionTemplate, instantiateTemplate, type TileDraft, type TileTemplate } from '../../tiles/templates/model';
import { rgbaCss } from './common';

export interface NewTileResult {
  set: TerrainSetDef;
  template: TileTemplate;
  name: string;
  drafts: TileDraft[];
}

export interface NewTileDialogProps {
  terrainSet: TerrainSetDef | null;
  templates: TileTemplate[];
  defaultName: string;
  onSave: (result: NewTileResult) => void;
  onCancel: () => void;
  onManageTemplates: (selectTemplate: (id: string) => void) => void;
}

/** 模板预览（最近邻缩放） */
function TemplatePreview({ drafts }: { drafts: TileDraft[] }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const cell = 48;
  useEffect(() => {
    const c = ref.current;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return;
    if (!drafts.length) return;
    const columns = Math.min(drafts.length, drafts.length > 16 ? 7 : 4);
    const count = Math.min(drafts.length, 49);
    const ratio = drafts[0].width / drafts[0].height;
    const w = Math.max(1, Math.round(cell * Math.min(1, ratio)));
    const h = Math.max(1, Math.round(cell / Math.max(1, ratio)));
    c.width = w * columns;
    c.height = h * Math.ceil(count / columns);
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.imageSmoothingEnabled = false;
    drafts.slice(0, count).forEach((d, i) => {
      const tmp = document.createElement('canvas');
      tmp.width = d.width; tmp.height = d.height;
      tmp.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(d.rgba), d.width, d.height), 0, 0);
      ctx.drawImage(tmp, (i % columns) * w, Math.floor(i / columns) * h, w, h);
    });
  }, [drafts]);
  return (
    <div className="template-preview">
      <canvas ref={ref} className="alpha-checker" />
      {drafts.length > 49 && <div className="hint">仅预览前 49 张，共 {drafts.length} 张</div>}
    </div>
  );
}

function defaultMapping(template: TileTemplate, set: TerrainSetDef): Record<string, TerrainId> {
  const map: Record<string, TerrainId> = {};
  template.slots.forEach((s, i) => { map[s.key] = set.terrains[i]?.id ?? -1; });
  return map;
}

/** 新建 Tile：画布唯一地形集 + 模板库模板 + 槽位映射（单组），不再绑定 PNG 模板 */
export function NewTileDialog(props: NewTileDialogProps) {
  const [templateId, setTemplateId] = useState<string>(props.templates[0]?.id ?? '');
  const [name, setName] = useState(props.defaultName);
  const [error, setError] = useState('');
  const set = props.terrainSet;
  const templates = useMemo(() => {
    if (!set) return [];
    const matching = props.templates.filter(t => t.mode === set.mode);
    return set.mode === 'dual-corner' ? matching : [connectionTemplate(set.mode), ...matching];
  }, [set, props.templates]);
  const template = templates.find(t => t.id === templateId) ?? templates[0] ?? null;
  const [mapping, setMapping] = useState<Record<string, TerrainId> | null>(null);
  const manageTemplates = () => props.onManageTemplates(setTemplateId);

  // 下拉切换、管理器回传及删除后的自动回退都只重置槽位，不改变名称前缀。
  useLayoutEffect(() => {
    setMapping(null);
    setError('');
  }, [template?.id]);
  const effectiveMapping = template && set ? { ...defaultMapping(template, set), ...mapping } : {};

  const drafts = useMemo(() => template && set
    ? instantiateTemplate(template, set, effectiveMapping, set.tileWidth, set.tileHeight, name)
    : [], [template, set, mapping, name]);

  const confirm = () => {
    if (!set) { setError('当前画布没有地形集'); return; }
    if (!template || !drafts.length) { setError('请先选择模板'); return; }
    if (template.id.startsWith('preset-') && new Set(Object.values(effectiveMapping)).size < template.slots.length) {
      setError('各槽位请选择不同的地形'); return;
    }
    props.onSave({ set, template, name: name.trim(), drafts });
  };

  return (
    <div className="modal-backdrop">
      <div className="modal-box modal-box-wide new-tile-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="modal-title">从模板创建 Tile</div>
        <div className="modal-description">
          选择模板库中的模板，再把模板自带的地形槽位映射到当前地形集的地形，即可批量创建并写入邻接位。
        </div>
        {!set ? (
          <div className="empty-template"><p>当前画布没有地形集。</p></div>
        ) : !templates.length ? (
          <div className="empty-template">
            <p>没有适合当前拼接模式的模板。</p>
            <button type="button" className="primary" onClick={manageTemplates}>模板管理…</button>
          </div>
        ) : (
          <>
            <div className="modal-fields">
              <label className="modal-field">
                <span>地形集</span>
                <span className="hint">{AUTOTILE_MODE_LABELS[set.mode]} · {set.tileWidth}×{set.tileHeight} · {terrainOptions(set).map((t) => t.name).join(' / ')}</span>
              </label>
              <label className="modal-field">
                <span>模板</span>
                <span className="template-select-row">
                  <select value={template?.id ?? ''} onChange={(e) => setTemplateId(e.target.value)}>
                    {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                  <button type="button" className="small-btn" onClick={manageTemplates}>模板管理…</button>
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
                      {terrainOptions(set).filter(t => t.id !== -1 || set.mode === 'dual-corner' || slot !== template.slots[0]).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </select>
                  </div>
                ))}
              </div>
            )}
            {drafts.length > 0 && <TemplatePreview drafts={drafts} />}
            {error && <div className="modal-error">{error}</div>}
          </>
        )}
        <div className="modal-actions">
          <button type="button" onClick={props.onCancel}>取消</button>
          {template && set && <button type="button" className="primary" onClick={confirm}>创建 {drafts.length} 张</button>}
        </div>
      </div>
    </div>
  );
}

