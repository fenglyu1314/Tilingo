import { useEffect, useRef, useState } from 'react';
import { emitTo } from '@tauri-apps/api/event';
import { newId } from '../core/surface';
import { isTauri, loadTemplateLibrary, saveTemplateLibrary } from '../ipc/commands';
import type { RGBA } from '../types';
import { ColorButton } from '../ui/ColorPicker';
import { decodeImageFile, intField } from '../ui/tiles/common';
import { importTemplateFromPng, type ImageRGBA, type ImportedTemplate } from '../tiles/templates/import';
import {
  createBuiltinTemplates, deserializeTemplate, serializeTemplate, TEMPLATE_FILE_VERSION,
  type TemplateLibraryFile, type TemplateSlot, type TileTemplate,
} from '../tiles/templates/model';
import { defaultTerrainColor } from '../tiles/terrain/model';

const MODE_LABELS = { 'dual-corner': '4 角', blob: '8 邻', edge: '4 边' };

function makeSlots(count: number): TemplateSlot[] {
  const keys = ['A', 'B', 'C', 'D'];
  return Array.from({ length: count }, (_, i) => ({
    key: keys[i], label: `槽位 ${keys[i]}`, color: defaultTerrainColor(i),
  }));
}

/** 模板预览：按 4 列绘制自带占位像素 */
function TemplatePreview({ template }: { template: TileTemplate }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return;
    const cell = 48;
    c.width = cell * 4;
    c.height = cell * Math.ceil(template.tiles.length / 4);
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.imageSmoothingEnabled = false;
    template.tiles.forEach((t, i) => {
      const tmp = document.createElement('canvas');
      tmp.width = template.width;
      tmp.height = template.height;
      tmp.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(t.rgba), template.width, template.height), 0, 0);
      ctx.drawImage(tmp, (i % 4) * cell, Math.floor(i / 4) * cell, cell, cell);
    });
  }, [template]);
  return <canvas ref={ref} className="template-preview-canvas alpha-checker" />;
}

/** 模板管理独立窗口：创建与管理模板库；模板自带槽位与邻接位数据 */
export function TemplatesWindow() {
  const [templates, setTemplates] = useState<TileTemplate[]>(createBuiltinTemplates());
  const [selectedId, setSelectedId] = useState<string>(createBuiltinTemplates()[0].id);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('自定义模板');
  const [slotCount, setSlotCount] = useState(2);
  const [slots, setSlots] = useState<TemplateSlot[]>(makeSlots(2));
  const [margin, setMargin] = useState('0');
  const [spacing, setSpacing] = useState('0');
  const [image, setImage] = useState<ImageRGBA | null>(null);
  const [preview, setPreview] = useState<ImportedTemplate | null>(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const text = await loadTemplateLibrary();
        if (cancelled) return;
        if (text) {
          const parsed = JSON.parse(text) as TemplateLibraryFile;
          if (parsed?.version === TEMPLATE_FILE_VERSION && Array.isArray(parsed.templates)) {
            const list = parsed.templates.map(deserializeTemplate);
            setTemplates(list);
            if (list.length) setSelectedId(list[0].id);
          }
        }
      } catch (e) {
        if (!cancelled) setError(`模板库加载失败：${String(e)}`);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const persist = async (list: TileTemplate[], message?: string) => {
    setTemplates(list);
    if (message) setStatus(message);
    const file: TemplateLibraryFile = {
      version: TEMPLATE_FILE_VERSION,
      templates: list.map(serializeTemplate),
    };
    try {
      await saveTemplateLibrary(JSON.stringify(file));
      if (isTauri()) await emitTo('main', 'templates://changed');
    } catch (e) {
      setError(`模板库保存失败：${String(e)}`);
    }
  };

  const selected = templates.find((t) => t.id === selectedId) ?? null;
  const updateSelected = (patch: Partial<TileTemplate>) => {
    if (!selected) return;
    void persist(templates.map((t) => (t.id === selected.id ? { ...t, ...patch } : t)));
  };

  const setSlotColor = (slot: TemplateSlot, color: RGBA) => {
    if (!selected) return;
    const old = slot.color;
    const next = selected.slots.map((s) => (s.key === slot.key ? { ...s, color } : s));
    const replaceColor = (rgba: Uint8ClampedArray) => {
      const out = new Uint8ClampedArray(rgba);
      for (let i = 0; i < out.length; i += 4) {
        if (out[i] === old[0] && out[i + 1] === old[1] && out[i + 2] === old[2] && out[i + 3] === old[3]) {
          out[i] = color[0]; out[i + 1] = color[1]; out[i + 2] = color[2]; out[i + 3] = color[3];
        }
      }
      return out;
    };
    updateSelected({
      slots: next,
      tiles: selected.tiles.map((t) => ({ ...t, rgba: replaceColor(t.rgba) })),
    });
  };

  const changeSlotCount = (count: number) => {
    setSlotCount(count);
    setSlots(makeSlots(count));
    setPreview(null);
  };

  const onPickFile = async (file: File) => {
    try {
      const img = await decodeImageFile(file);
      setImage(img);
      setError('');
      setPreview(importTemplateFromPng(img, slots, {
        margin: intField({ margin }, 'margin', 0, 1024) ?? 0,
        spacing: intField({ spacing }, 'spacing', 0, 1024) ?? 0,
      }));
    } catch (e) {
      setError(`无法解码图片：${String(e)}`);
    }
  };

  const reidentify = () => {
    if (!image) return;
    setPreview(importTemplateFromPng(image, slots, {
      margin: intField({ margin }, 'margin', 0, 1024) ?? 0,
      spacing: intField({ spacing }, 'spacing', 0, 1024) ?? 0,
    }));
  };

  const createFromPng = () => {
    if (!preview) { setError('请先选择 4×4 PNG 模板图片'); return; }
    const sw = Math.floor((image!.width - (intField({ margin }, 'margin', 0, 1024) ?? 0) * 2
      - (intField({ spacing }, 'spacing', 0, 1024) ?? 0) * 3) / 4);
    const sh = Math.floor((image!.height - (intField({ margin }, 'margin', 0, 1024) ?? 0) * 2
      - (intField({ spacing }, 'spacing', 0, 1024) ?? 0) * 3) / 4);
    const name = newName.trim() || '自定义模板';
    const template: TileTemplate = {
      id: newId(), name, mode: 'dual-corner',
      width: Math.max(1, sw), height: Math.max(1, sh),
      slots: slots.map((s) => ({ ...s })), tiles: preview.tiles,
    };
    void persist([...templates, template], `已创建模板「${name}」（${template.tiles.length} 张）`);
    setSelectedId(template.id);
    setCreating(false);
    setPreview(null);
  };

  const restoreBuiltins = () => {
    const builtins = createBuiltinTemplates();
    const merged = [...builtins, ...templates.filter((t) => !t.builtin)];
    void persist(merged, '已恢复内置模板');
    setSelectedId(builtins[0].id);
  };

  return (
    <div className="settings-window templates-window">
      <div className="settings-nav">
        <div className="settings-theme-group-title" style={{ padding: '8px 10px' }}>模板库</div>
        {templates.map((t) => (
          <button
            key={t.id} type="button"
            className={!creating && selectedId === t.id ? 'active' : ''}
            onClick={() => { setCreating(false); setSelectedId(t.id); }}
            title={`${t.name} · ${t.slots.length} 个槽位 · ${t.tiles.length} 张`}
          >{t.name}{t.builtin ? '（内置）' : ''}</button>
        ))}
        <div className="menu-divider" />
        <button type="button" className={creating ? 'active' : ''} onClick={() => { setCreating(true); setError(''); }}>+ 从 PNG 新建</button>
        <button type="button" onClick={restoreBuiltins}>恢复内置模板</button>
      </div>
      <div className="settings-content">
        <div className="modal-title">{creating ? '从 4×4 PNG 新建模板' : selected?.name ?? '模板管理'}</div>
        <div className="modal-description">
          模板自带地形槽位与邻接位数据，不绑定具体地形集；新建 Tile 时再把槽位映射到目标地形集的地形。
        </div>
        {creating ? (
          <>
            <label className="settings-field">
              <span className="settings-label"><span>模板名称</span></span>
              <input type="text" value={newName} onChange={(e) => setNewName(e.target.value)} />
            </label>
            <label className="settings-field">
              <span className="settings-label"><span>槽位数（每角可取的地形种数）</span></span>
              <select value={slotCount} onChange={(e) => changeSlotCount(Number(e.target.value))}>
                <option value={2}>2（tile16）</option>
                <option value={3}>3（tile16×3）</option>
                <option value={4}>4（tile16×4）</option>
              </select>
            </label>
            <div className="template-slot-list">
              {slots.map((s) => (
                <div key={s.key} className="template-slot-row">
                  <ColorButton value={s.color} onChange={(c) => setSlots((prev) => prev.map((x) => x.key === s.key ? { ...x, color: c } : x))} title="槽位占位色（用于识别 PNG 四角）" />
                  <span>{s.label}</span>
                </div>
              ))}
            </div>
            <div className="studio-section-actions">
              <button type="button" className="small-btn" onClick={() => fileRef.current?.click()}>选择 4×4 PNG…</button>
              <label className="mini-field">外边距<input className="num-input" type="number" min={0} max={1024} value={margin} onChange={(e) => setMargin(e.target.value)} /></label>
              <label className="mini-field">间距<input className="num-input" type="number" min={0} max={1024} value={spacing} onChange={(e) => setSpacing(e.target.value)} /></label>
              {image && <button type="button" className="small-btn" onClick={reidentify}>重新识别</button>}
              <input ref={fileRef} type="file" accept="image/png,image/*" style={{ display: 'none' }}
                onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void onPickFile(f); }} />
            </div>
            {preview && (
              <div className="hint">
                共 {preview.tiles.length} 张 · 缺失 {preview.missing.length} 种 · 重复 {preview.duplicates.length} 种
              </div>
            )}
            {error && <div className="modal-error">{error}</div>}
            <div className="modal-actions">
              <button type="button" onClick={() => setCreating(false)}>取消</button>
              <button type="button" className="primary" disabled={!preview} onClick={createFromPng}>创建模板</button>
            </div>
          </>
        ) : selected && (
          <>
            <label className="settings-field">
              <span className="settings-label"><span>名称</span></span>
              <input type="text" value={selected.name} disabled={selected.builtin}
                onChange={(e) => { const name = e.target.value.trim(); if (name) updateSelected({ name }); }} />
            </label>
            <div className="hint">{MODE_LABELS[selected.mode]} · {selected.width}×{selected.height} · {selected.tiles.length} 张 · {selected.slots.length} 个槽位</div>
            <div className="template-slot-list">
              {selected.slots.map((s) => (
                <div key={s.key} className="template-slot-row">
                  <ColorButton value={s.color} onChange={(c) => setSlotColor(s, c)} title="槽位占位色（决定映射到该槽位的地形色替换）" />
                  <span>{s.label}</span>
                </div>
              ))}
            </div>
            <TemplatePreview template={selected} />
            {!selected.builtin && (
              <div className="modal-actions">
                <button type="button" onClick={() => {
                  const next = templates.filter((t) => t.id !== selected.id);
                  void persist(next, `已删除模板「${selected.name}」`);
                  if (next.length) setSelectedId(next[0].id);
                }}>删除模板</button>
              </div>
            )}
            {error && <div className="modal-error">{error}</div>}
            {status && <div className="hint">{status}</div>}
          </>
        )}
      </div>
    </div>
  );
}
