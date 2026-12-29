import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { RGBA } from '../../core/types';
import type { TileImage } from '../../tiles/tileset/cache';

export function rgbaCss(c: RGBA, alpha = 1): string {
  return `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${(c[3] / 255) * alpha})`;
}

/** tile 缩略图：直接画合成结果；version 变化时重画 */
export function TileThumb({ image, size = 40, className = '' }: { image: TileImage | null; size?: number; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c || !image) return;
    c.width = image.width;
    c.height = image.height;
    c.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(image.rgba), image.width, image.height), 0, 0);
  }, [image, image?.version]);
  const aspect = image ? image.height / image.width : 1;
  const w = aspect > 1 ? size / aspect : size;
  const h = aspect > 1 ? size : size * aspect;
  return (
    <span className={`tile-thumb alpha-checker ${className}`} style={{ width: size, height: size }}>
      {image ? <canvas ref={ref} style={{ width: w, height: h }} /> : <span className="tile-thumb-missing">?</span>}
    </span>
  );
}

export type FormFieldDef =
  | { key: string; label: string; kind: 'text'; hint?: string }
  | { key: string; label: string; kind: 'number'; min?: number; max?: number; hint?: string }
  | { key: string; label: string; kind: 'select'; options: { value: string; label: string; disabled?: boolean }[]; hint?: string }
  | { key: string; label: string; kind: 'check'; hint?: string };

export type FormValues = Record<string, string | boolean>;

/** 通用表单模态对话框（Tile Studio 新建 / 导入等） */
export function FormDialog(props: {
  title: string;
  fields: FormFieldDef[];
  initial: FormValues;
  confirmLabel: string;
  description?: ReactNode;
  /** 返回错误文案则阻止关闭 */
  onConfirm: (values: FormValues) => string | void;
  onCancel: () => void;
  /** 字段联动：返回需要合并的新值 */
  onChange?: (values: FormValues, key: string) => FormValues | void;
  visible?: (values: FormValues, key: string) => boolean;
}) {
  const [values, setValues] = useState<FormValues>(props.initial);
  const [error, setError] = useState('');
  const set = (key: string, v: string | boolean) => {
    setValues((prev) => {
      const next = { ...prev, [key]: v };
      const patch = props.onChange?.(next, key);
      return patch ? { ...next, ...patch } : next;
    });
  };
  const confirm = () => {
    const err = props.onConfirm(values);
    if (typeof err === 'string' && err) setError(err);
  };
  return (
    <div className="modal-backdrop">
      <div
        className="modal-box modal-box-wide"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { e.preventDefault(); props.onCancel(); }
          else if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT' && (e.target as HTMLInputElement).type !== 'checkbox') { e.preventDefault(); confirm(); }
        }}
      >
        <div className="modal-title">{props.title}</div>
        {props.description && <div className="modal-description">{props.description}</div>}
        <div className="modal-fields">
          {props.fields.filter((f) => props.visible?.(values, f.key) ?? true).map((f, i) => {
            if (f.kind === 'check') {
              return (
                <label key={f.key} className="modal-field modal-check-field">
                  <span>{f.label}</span>
                  <span className="check-label">
                    <input type="checkbox" checked={!!values[f.key]} onChange={(e) => set(f.key, e.target.checked)} />
                    {f.hint && <span className="hint">{f.hint}</span>}
                  </span>
                </label>
              );
            }
            if (f.kind === 'select') {
              return (
                <label key={f.key} className="modal-field">
                  <span>{f.label}</span>
                  <select value={String(values[f.key] ?? '')} onChange={(e) => set(f.key, e.target.value)}>
                    {f.options.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
                  </select>
                  {f.hint && <span className="hint">{f.hint}</span>}
                </label>
              );
            }
            return (
              <label key={f.key} className="modal-field">
                <span>{f.label}</span>
                <input
                  type="text"
                  inputMode={f.kind === 'number' ? 'numeric' : undefined}
                  autoFocus={i === 0}
                  value={String(values[f.key] ?? '')}
                  onChange={(e) => set(f.key, e.target.value)}
                />
                {f.hint && <span className="hint">{f.hint}</span>}
              </label>
            );
          })}
        </div>
        {error && <div className="modal-error">{error}</div>}
        <div className="modal-actions">
          <button type="button" onClick={props.onCancel}>取消</button>
          <button type="button" className="primary" onClick={confirm}>{props.confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}

/** 校验整数输入 */
export function intField(values: FormValues, key: string, min: number, max: number): number | null {
  const n = Number(values[key]);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

/** 解码图片文件或 Blob 为 RGBA */
export async function decodeImageFile(file: Blob): Promise<{ rgba: Uint8ClampedArray; width: number; height: number }> {
  const bitmap = await createImageBitmap(file);
  const c = document.createElement('canvas');
  c.width = bitmap.width;
  c.height = bitmap.height;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('Canvas2D 不可用');
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close?.();
  return { rgba: ctx.getImageData(0, 0, c.width, c.height).data, width: c.width, height: c.height };
}

/** RGBA → PNG（base64，不含 data: 前缀） */
export function rgbaToPngBase64(rgba: Uint8ClampedArray, width: number, height: number): string {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  c.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
  const url = c.toDataURL('image/png');
  return url.slice(url.indexOf(',') + 1);
}
