import type { RGBA } from '../types';
import { ColorButton } from '../ui/ColorPicker';
import { rgbaCss } from '../ui/tiles/common';
import { CORNERS, type ImageRGBA, type inspectCorners } from '../tiles/templates/import';
import type { TileTemplate } from '../tiles/templates/model';
import { TileThumbnail } from './TemplateCanvas';

export interface ImportSource {
  image: ImageRGBA;
  filename: string;
  margin: string;
  spacing: string;
}

const MODE_LABELS = { 'dual-corner': '四角匹配', blob: '8 邻', edge: '4 边' };
const POSITIONS = { TL: '左上', TR: '右上', BL: '左下', BR: '右下' };

interface InspectorProps {
  template: TileTemplate;
  selected: number;
  editing: boolean;
  source?: ImportSource;
  picking?: string;
  onName: (name: string) => void;
  onLabel: (key: string, label: string) => void;
  onColor: (key: string, color: RGBA) => void;
  onHighlight: (slot?: string) => void;
  onPick: (key?: string) => void;
  onReplace: () => void;
  onSplit: (source: ImportSource) => void;
  onCount: (count: number) => void;
  onCorner: (corner: typeof CORNERS[number], key: string) => void;
}

export function TemplateInspector(props: InspectorProps) {
  const { template: t, selected, editing, source, picking } = props;
  const tile = t.tiles[selected];
  return (
    <aside className="tm-inspector" aria-label="模板属性">
      <section>
        <h3>模板属性 <span className="hint">{MODE_LABELS[t.mode]}</span></h3>
        {editing && <input aria-label="模板名称" type="text" placeholder="模板名称" value={t.name}
          autoFocus onFocus={(e) => e.target.select()} onChange={(e) => props.onName(e.target.value)} />}
        {source && <>
          <div className="tm-row"><span className="tm-truncate" title={source.filename}>{source.filename}</span>
            <button className="small-btn" onClick={props.onReplace}>更换图片</button></div>
          <div className="hint">原图 {source.image.width} × {source.image.height} px · 4 列 × 4 行</div>
          <div className="tm-pair">{(['margin', 'spacing'] as const).map((key) => (
            <label key={key}>{key === 'margin' ? '外边距' : '间距'} (px)
              <input className="num-input" type="number" min={0} max={1024} value={source[key]}
                onChange={(e) => props.onSplit({ ...source, [key]: e.target.value })} />
            </label>
          ))}</div>
        </>}
        {tile && <div className="tm-row"><span>单块 {t.width} × {t.height} px</span><span>{t.tiles.length} 张</span></div>}
      </section>
      <section onMouseLeave={() => props.onHighlight()}>
        <h3>地形槽位 {source ? <select aria-label="槽位数" value={t.slots.length} onChange={(e) => props.onCount(Number(e.target.value))}>
          {[2, 3, 4].map((n) => <option key={n} value={n}>{n} 个</option>)}
        </select> : <span className="hint">{t.slots.length} 个</span>}</h3>
        {t.slots.map((slot) => (
          <div key={slot.key} className="tm-slot" onMouseEnter={() => props.onHighlight(slot.key)} onMouseLeave={() => props.onHighlight()}>
            {editing ? <ColorButton value={slot.color} title={`槽位 ${slot.key} 占位色`} onChange={(color) => props.onColor(slot.key, color)} />
              : <span className="tm-swatch" style={{ backgroundColor: rgbaCss(slot.color) }} title={rgbaCss(slot.color)} />}
            <strong>{slot.key}</strong>
            {editing ? <input type="text" aria-label={`槽位 ${slot.key} 名称`} value={slot.label} onChange={(e) => props.onLabel(slot.key, e.target.value)} />
              : <span className="tm-truncate" title={slot.label}>{slot.label}</span>}
            {source && <button className="small-btn" disabled={!tile} aria-pressed={picking === slot.key}
              title={`从原图吸取槽位 ${slot.key} 的颜色`} onClick={() => props.onPick(picking === slot.key ? undefined : slot.key)}>
              {picking === slot.key ? '取消' : '取色'}</button>}
          </div>
        ))}
        <span className="hint">{source ? '按近似色识别四角，换色只替换完全相同的像素。' : '新建 Tile 时再映射到实际地形。'}</span>
      </section>
      {tile && <section>
        <h3>当前 Tile <span className="mono">#{String(selected + 1).padStart(2, '0')}</span></h3>
        <div className="tm-detail"><TileThumbnail template={t} size={96} index={selected} /></div>
        {t.mode === 'dual-corner' && <div className="tm-pair">{CORNERS.map((key) => {
          const slot = t.slots.find((s) => s.key === tile.corners[key]);
          return <label key={key} className={`tm-corner${slot ? '' : ' tm-invalid'}`}>{POSITIONS[key]}
            {slot && <i style={{ backgroundColor: rgbaCss(slot.color) }} />}
            {editing ? <select aria-label={`${POSITIONS[key]}角`} value={slot?.key ?? ''} onChange={(e) => props.onCorner(key, e.target.value)}>
              {!slot && <option value="" disabled>待选</option>}
              {t.slots.map((s) => <option key={s.key} value={s.key}>{s.key}</option>)}
            </select> : <strong title={slot?.label}>{slot?.key ?? '待选'}</strong>}
          </label>;
        })}</div>}
      </section>}
    </aside>
  );
}

export function CombinationList({ report, locate }: {
  report: ReturnType<typeof inspectCorners>;
  locate: (index: number) => void;
}) {
  const { incomplete, duplicates, groups, describe, missing } = report;
  const links = (indices: number[]) => indices.map((i) => <button key={i} className="small-btn" onClick={() => locate(i)}>#{i + 1}</button>);
  return <section className="tm-report" aria-label="组合检查">
    {incomplete.length > 0 && <div className="tm-invalid">有角未识别，请手动指定 {links(incomplete)}</div>}
    {duplicates.map((n) => <div key={n}>重复 <span className="mono">{describe(n)}</span> {links(groups.get(n)!)}</div>)}
    {missing.length > 0 && <details><summary>未覆盖 {missing.length} 种（左上、右上、左下、右下）</summary>
      <div className="tm-missing">{missing.map((n) => <span className="mono" key={n}>{describe(n)}</span>)}</div>
    </details>}
    {!missing.length && !duplicates.length && !incomplete.length && <span>全部组合均已覆盖，无重复。</span>}
  </section>;
}
