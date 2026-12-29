import { useEffect, useRef, useState } from 'react';
import type { RGBA, TerrainSetDef } from '../../types';
import { AUTOTILE_MODE_LABELS } from '../../tiles/autotile/model';
import { importTile16Template, type ImportedTemplate, type ImageRGBA } from '../../tiles/templates/import';
import { buildTile16Drafts, type TileDraft } from '../../tiles/templates/model';
import { ColorButton } from '../ColorPicker';
import { decodeImageFile, intField, rgbaCss } from './common';

export type NewTileKind = 'tile16' | 'blank' | 'png';

export interface NewTileResult {
  set: TerrainSetDef;
  kind: NewTileKind;
  name: string;
  background: RGBA;
  imported?: ImportedTemplate;
}

export interface NewTileDialogProps {
  terrainSets: TerrainSetDef[];
  initialSetId: string | null;
  defaultName: string;
  defaultBgMode: 'transparent' | 'black' | 'white' | 'custom';
  defaultCustomBg: RGBA;
  onSave: (result: NewTileResult) => void;
  onCancel: () => void;
  onManageTerrainSets: () => void;
}

const BG_COLORS: Record<Exclude<NewTileDialogProps['defaultBgMode'], 'custom'>, RGBA> = {
  transparent: [0, 0, 0, 0],
  black: [0, 0, 0, 255],
  white: [255, 255, 255, 255],
};

/** 4×4 模板预览（最近邻缩放） */
function TemplatePreview({ drafts, error }: { drafts: TileDraft[]; error?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const cell = 56;
  useEffect(() => {
    const c = ref.current;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return;
    c.width = cell * 4;
    c.height = cell * 4;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.imageSmoothingEnabled = false;
    drafts.slice(0, 16).forEach((d, i) => {
      const sx = (i % 4) * cell;
      const sy = Math.floor(i / 4) * cell;
      const tmp = document.createElement('canvas');
      tmp.width = d.width; tmp.height = d.height;
      tmp.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(d.rgba), d.width, d.height), 0, 0);
      ctx.drawImage(tmp, sx, sy, cell, cell);
    });
  }, [drafts]);
  return (
    <div className="template-preview">
      <canvas ref={ref} className="alpha-checker" />
      {error && <div className="hint">{error}</div>}
    </div>
  );
}

/** 模板化新建 Tile：先选地形集，再选 tile16 双网格 / 空白单张 / 导入 PNG 模板 */
export function NewTileDialog(props: NewTileDialogProps) {
  const [setId, setSetId] = useState<string>(props.initialSetId ?? props.terrainSets[0]?.id ?? '');
  const set = props.terrainSets.find((s) => s.id === setId) ?? null;
  const [name, setName] = useState(props.defaultName);
  const [kind, setKind] = useState<NewTileKind>('tile16');
  const [bgMode, setBgMode] = useState(props.defaultBgMode);
  const [customBg, setCustomBg] = useState<RGBA>(props.defaultCustomBg);
  const [margin, setMargin] = useState('0');
  const [spacing, setSpacing] = useState('0');
  const [image, setImage] = useState<ImageRGBA | null>(null);
  const [imported, setImported] = useState<ImportedTemplate | null>(null);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const isDual = set?.mode === 'dual-corner' && set.terrains.length >= 2;
  const effectiveKind: NewTileKind = !isDual && kind !== 'blank' ? 'blank' : kind;
  const background = bgMode === 'custom' ? customBg : BG_COLORS[bgMode];

  const reimport = (img: ImageRGBA, s: TerrainSetDef, m: number, sp: number) => {
    const result = importTile16Template(img, s, { margin: m, spacing: sp, namePrefix: name });
    setImported(result);
    return result;
  };

  const onFile = async (file: File) => {
    try {
      const img = await decodeImageFile(file);
      setImage(img);
      if (set) reimport(img, set, Number(margin) || 0, Number(spacing) || 0);
      setError('');
    } catch {
      setError(`无法解码图片：${file.name}`);
    }
  };

  const previewDrafts = set ? (
    effectiveKind === 'tile16' ? buildTile16Drafts(set, name)
      : effectiveKind === 'png' ? imported?.drafts ?? []
      : []
  ) : [];

  const confirm = () => {
    if (!set) { setError('请先创建地形集'); return; }
    if (effectiveKind === 'png' && !imported) { setError('请选择 4×4 PNG 模板图片'); return; }
    props.onSave({ set, kind: effectiveKind, name: name.trim(), background, imported: effectiveKind === 'png' ? imported ?? undefined : undefined });
  };

  return (
    <div className="modal-backdrop">
      <div className="modal-box modal-box-wide new-tile-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="modal-title">新建 Tile</div>
        <div className="modal-description">
          先配置地形集，再按模板批量创建 Tile 并自动写入邻接位；tile16 双网格按 4×4 排布到画布。
        </div>
        {!props.terrainSets.length ? (
          <div className="empty-template">
            <p>当前画布还没有地形集，无法为 Tile 设置邻接位。</p>
            <button type="button" className="primary" onClick={props.onManageTerrainSets}>创建地形集…</button>
          </div>
        ) : (
          <>
            <div className="modal-fields">
              <label className="modal-field">
                <span>地形集</span>
                <select value={setId} onChange={(e) => {
                  setSetId(e.target.value);
                  setImported(null);
                  setImage(null);
                  setError('');
                }}>
                  {props.terrainSets.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
                {set && <span className="hint">{AUTOTILE_MODE_LABELS[set.mode]} · {set.tileWidth}×{set.tileHeight} · {set.terrains.map((t) => t.name).join(' / ')}</span>}
              </label>
              <label className="modal-field">
                <span>{effectiveKind === 'blank' ? '名称' : '名称前缀'}</span>
                <input type="text" value={name} onChange={(e) => setName(e.target.value)} />
              </label>
            </div>
            <div className="template-options">
              <button type="button" className={`template-option ${effectiveKind === 'tile16' ? 'selected' : ''}`}
                disabled={!isDual} title={isDual ? '生成 16 张规范组合并填充草/泥占位像素' : '仅双网格且 2 种地形可用'}
                onClick={() => setKind('tile16')}>
                <strong>tile16 双网格</strong>
                <span>16 张 · 4×4 排布 · 已填占位图与邻接位</span>
              </button>
              <button type="button" className={`template-option ${effectiveKind === 'blank' ? 'selected' : ''}`}
                onClick={() => setKind('blank')}>
                <strong>空白单张</strong>
                <span>1 张 · 纯背景色 · 邻接位全指向底地形</span>
              </button>
              <button type="button" className={`template-option ${effectiveKind === 'png' ? 'selected' : ''}`}
                disabled={!isDual} title={isDual ? '导入 4×4 PNG 大图并自动识别角组合' : '仅双网格且 2 种地形可用'}
                onClick={() => setKind('png')}>
                <strong>导入 PNG 模板</strong>
                <span>4×4 切片 · 缩放到地形集尺寸 · 自动识别邻接位</span>
              </button>
            </div>
            {effectiveKind === 'blank' && (
              <div className="modal-fields">
                <label className="modal-field">
                  <span>背景</span>
                  <select value={bgMode} onChange={(e) => setBgMode(e.target.value as NewTileDialogProps['defaultBgMode'])}>
                    <option value="transparent">透明</option>
                    <option value="black">黑</option>
                    <option value="white">白</option>
                    <option value="custom">自定义</option>
                  </select>
                </label>
                {bgMode === 'custom' && (
                  <label className="modal-field modal-color-field">
                    <span>颜色</span>
                    <ColorButton value={customBg} onChange={setCustomBg} title="自定义背景色" />
                  </label>
                )}
              </div>
            )}
            {effectiveKind === 'png' && (
              <div className="png-template-fields">
                <div className="studio-section-actions">
                  <button type="button" className="small-btn" onClick={() => fileRef.current?.click()}>选择 4×4 PNG…</button>
                  <label className="mini-field">外边距<input className="num-input" type="number" min={0} max={1024} value={margin} onChange={(e) => setMargin(e.target.value)} /></label>
                  <label className="mini-field">间距<input className="num-input" type="number" min={0} max={1024} value={spacing} onChange={(e) => setSpacing(e.target.value)} /></label>
                  {set && image && <button type="button" className="small-btn" onClick={() => reimport(image, set, intField({ margin }, 'margin', 0, 1024) ?? 0, intField({ spacing }, 'spacing', 0, 1024) ?? 0)}>重新识别</button>}
                </div>
                <input ref={fileRef} type="file" accept="image/png,image/*" style={{ display: 'none' }}
                  onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void onFile(f); }} />
                {imported && (
                  <div className="hint">
                    已识别 16 块签名：{imported.signatures.join(', ')}
                    {imported.missing.length ? ` · 缺失 ${imported.missing.length} 种（${imported.missing.join(',')}）` : ' · 16 种齐全'}
                    {imported.duplicates.length ? ` · 重复 ${imported.duplicates.length} 种（${imported.duplicates.join(',')}）` : ''}
                    {set && <span>，每块缩放到 {set.tileWidth}×{set.tileHeight}</span>}
                  </div>
                )}
              </div>
            )}
            {effectiveKind !== 'blank' && (
              <TemplatePreview drafts={previewDrafts} error={imported?.missing.length ? '部分角组合缺失，对应邻接将走兜底' : undefined} />
            )}
            {set && <div className="hint">地形色：{set.terrains.map((t) => `${t.name} ${rgbaCss(t.color)}`).join(' · ')}</div>}
            {error && <div className="modal-error">{error}</div>}
            <div className="modal-actions">
              <button type="button" onClick={props.onCancel}>取消</button>
              <button type="button" className="primary" onClick={confirm}>
                {effectiveKind === 'blank' ? '创建 1 张' : '创建 16 张'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
