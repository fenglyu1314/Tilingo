import { useMemo, useRef, useState } from 'react';
import type { RGBA } from '../types';
import {
  DEFAULT_EXTRACT_COLORS, extractPaletteColors, rgbaToHex,
  type ExtractMode, type ExtractOptions,
} from '../model/palette';
import { rgbaToCss } from './ColorPicker';

export type ExtractTarget = 'new' | 'append' | 'replace';

export interface ExtractPaletteDialogProps {
  source: 'canvas' | 'image';
  /** 当前画布 / Tile 合成像素（source = 'canvas' 时提供） */
  canvasPixels: Uint8ClampedArray | null;
  unlocked: boolean;
  onConfirm: (colors: RGBA[], target: ExtractTarget, name: string) => void;
  onCancel: () => void;
}

const COLOR_LIMITS = [8, 16, 32, 64, 128];

/** 从图片或当前画面提取色板（D-037）：精确频次优先，复杂图片可选中位切分量化 */
export function ExtractPaletteDialog(props: ExtractPaletteDialogProps) {
  const [mode, setMode] = useState<ExtractMode>('exact');
  const [maxColors, setMaxColors] = useState(DEFAULT_EXTRACT_COLORS);
  const [includeTransparent, setIncludeTransparent] = useState(false);
  const [target, setTarget] = useState<ExtractTarget>('new');
  const [name, setName] = useState('提取色板');
  const [imagePixels, setImagePixels] = useState<Uint8ClampedArray | null>(null);
  const [fileName, setFileName] = useState('');
  const [error, setError] = useState('');
  const bitmapRef = useRef<ImageBitmap | null>(null);

  const pixels = props.source === 'canvas' ? props.canvasPixels : imagePixels;
  const options: ExtractOptions = { mode, maxColors, includeTransparent };
  const preview = useMemo(() => (pixels ? extractPaletteColors(pixels, options) : []), [pixels, mode, maxColors, includeTransparent]);

  const loadImage = async (file: File | undefined) => {
    if (!file) return;
    try {
      const bitmap = await createImageBitmap(file);
      bitmapRef.current?.close();
      bitmapRef.current = bitmap;
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('无法读取图像数据');
      ctx.drawImage(bitmap, 0, 0);
      setImagePixels(ctx.getImageData(0, 0, canvas.width, canvas.height).data);
      setFileName(file.name);
      setError('');
    } catch (e) {
      setError(`读取图片失败：${String(e)}`);
    }
  };

  const canConfirm = !!pixels && preview.length > 0 && (target === 'new' || props.unlocked);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => {
      if (e.target === e.currentTarget) {
        bitmapRef.current?.close();
        bitmapRef.current = null;
        props.onCancel();
      }
    }}>
      <div className="modal-box modal-box-wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-title">提取色板 · {props.source === 'canvas' ? '当前画布' : '图片文件'}</div>
        <div className="modal-fields">
          {props.source === 'image' && (
            <label className="modal-field">
              <span>图片</span>
              <input type="file" accept="image/*" onChange={(e) => void loadImage(e.target.files?.[0])} />
            </label>
          )}
          <label className="modal-field">
            <span>取色方式</span>
            <select value={mode} onChange={(e) => setMode(e.target.value as ExtractMode)}>
              <option value="exact">精确频次（像素画保真）</option>
              <option value="quantize">中位切分量化（照片 / 抗锯齿图）</option>
            </select>
          </label>
          <label className="modal-field">
            <span>最大色数</span>
            <select value={maxColors} onChange={(e) => setMaxColors(Number(e.target.value))}>
              {COLOR_LIMITS.map((n) => <option key={n} value={n}>{n} 色</option>)}
            </select>
          </label>
          <label className="modal-field">
            <span>目标</span>
            <select value={target} onChange={(e) => setTarget(e.target.value as ExtractTarget)}>
              <option value="new">新建色板</option>
              <option value="append" disabled={!props.unlocked}>追加到当前色板（需解锁）</option>
              <option value="replace" disabled={!props.unlocked}>替换当前色板（需解锁）</option>
            </select>
          </label>
          {target === 'new' && (
            <label className="modal-field">
              <span>名称</span>
              <input type="text" value={name} onChange={(e) => setName(e.target.value)} />
            </label>
          )}
          <label className="modal-field modal-check-field">
            <span>透明像素</span>
            <label className="check-label">
              <input type="checkbox" checked={includeTransparent} onChange={(e) => setIncludeTransparent(e.target.checked)} />
              包含全透明色 [0,0,0,0]
            </label>
          </label>
        </div>
        <div className="palette-extract-preview-wrap">
          <div className="palette-extract-label">
            预览（{preview.length} 色）{fileName && <span className="hint"> · {fileName}</span>}
          </div>
          <div className="palette-extract-preview">
            {preview.map((c) => {
              const hex = rgbaToHex(c);
              return (
                <span key={hex} className="palette-swatch alpha-checker" title={hex}>
                  <span className="color-btn-fill" style={{ background: rgbaToCss(c) }} />
                </span>
              );
            })}
          </div>
        </div>
        {(error || (!pixels && props.source === 'canvas')) && (
          <div className="modal-error">{error || '当前没有可提取的画布'}</div>
        )}
        <div className="modal-actions">
          <button type="button" onClick={() => {
            bitmapRef.current?.close();
            bitmapRef.current = null;
            props.onCancel();
          }}>取消</button>
          <button
            type="button" className="primary" disabled={!canConfirm}
            onClick={() => {
              bitmapRef.current?.close();
              bitmapRef.current = null;
              props.onConfirm(preview, target, name.trim() || '提取色板');
            }}
          >
            应用
          </button>
        </div>
      </div>
    </div>
  );
}
