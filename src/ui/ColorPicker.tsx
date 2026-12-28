import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import { isTauri } from '../ipc/commands';
import type { RGBA } from '../types';
import { Icon } from './icons';

/** 颜色统一以 RGBA 元组（各通道 0–255）作为单一数据结构，透明度是颜色的一部分 */

export type Hsv = { h: number; s: number; v: number }; // h: 0–360，s / v: 0–1

const clamp255 = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
const clamp01 = (n: number) => Math.max(0, Math.min(1, n));
const hex2 = (n: number) => clamp255(n).toString(16).padStart(2, '0');

/** RGBA → `#RRGGBBAA`（大写） */
export function rgbaToHex(c: RGBA): string {
  return `#${hex2(c[0])}${hex2(c[1])}${hex2(c[2])}${hex2(c[3])}`.toUpperCase();
}

/** 解析 `#RGB` / `#RGBA` / `#RRGGBB` / `#RRGGBBAA`（`#` 可省略），省略 alpha 时为不透明 */
export function parseHexColor(text: string): RGBA | null {
  const s = text.trim().replace(/^#/, '');
  if (!/^[0-9a-f]+$/i.test(s)) return null;
  if (s.length === 3 || s.length === 4) {
    const v = [...s].map((ch) => parseInt(ch + ch, 16));
    return [v[0], v[1], v[2], v[3] ?? 255];
  }
  if (s.length === 6 || s.length === 8) {
    const v = [0, 2, 4, 6].map((i) => (i < s.length ? parseInt(s.slice(i, i + 2), 16) : 255));
    return [v[0], v[1], v[2], v[3]];
  }
  return null;
}

export function rgbaToCss(c: RGBA): string {
  return `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${(c[3] / 255).toFixed(3)})`;
}

export function sameRgba(a: RGBA, b: RGBA): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
}

export function rgbToHsv(c: RGBA, fallbackHue = 0): Hsv {
  const r = c[0] / 255, g = c[1] / 255, b = c[2] / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = fallbackHue;
  if (d > 0) {
    if (max === r) h = 60 * (((g - b) / d) % 6);
    else if (max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
    if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max };
}

export function hsvToRgb({ h, s, v }: Hsv): [number, number, number] {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return clamp255((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255);
  };
  return [f(5), f(3), f(1)];
}

export type ColorTarget = 'foreground' | 'background';

/** 指针拖动：按下即捕获，返回元素内归一化坐标与本次拖动的颜色目标（左键前景 / 右键背景） */
export function dragHandlers(onMove: (fx: number, fy: number, target: ColorTarget) => void, allowBackground = false) {
  const handle = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    // 由 buttons 判定而非闭包变量：重渲染会重建本函数，拖动过程须保持按下时的目标
    const target: ColorTarget = allowBackground && (e.buttons & 2) ? 'background' : 'foreground';
    onMove(clamp01((e.clientX - r.left) / r.width), clamp01((e.clientY - r.top) / r.height), target);
  };
  return {
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 && !(allowBackground && e.button === 2)) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      handle(e);
    },
    onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) handle(e);
    },
    ...(allowBackground ? { onContextMenu: (e: React.MouseEvent<HTMLDivElement>) => e.preventDefault() } : {}),
  };
}

interface SliderRowProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number | 'any';
  display: string;
  gradient: string;
  rangeHint: string;
  alpha?: boolean;
  onValue: (v: number) => void;
  onText: (raw: string) => void;
  /** 提供时轨道自行处理指针拖动（含右键），滑杆仅保留键盘输入 */
  onDrag?: (fx: number, target: ColorTarget) => void;
}

/** 通用滑杆 + 数值输入（RGBA、HSV 共用） */
export function SliderRow({ label, value, min, max, step, display, gradient, rangeHint, alpha, onValue, onText, onDrag }: SliderRowProps) {
  const [draft, setDraft] = useState<string | null>(null);
  useEffect(() => setDraft(null), [rangeHint]);
  return (
    <div className="rgba-channel-row">
      <span className="rgba-channel-label" title={`${label}（${rangeHint}）`}>{label}</span>
      <div
        className={`rgba-channel-track ${alpha ? 'alpha-checker' : ''}`}
        {...(onDrag ? dragHandlers((fx, _fy, target) => onDrag(fx, target), true) : {})}
      >
        <input
          type="range" className="rgba-channel-range" aria-label={`${label} 滑杆`}
          min={min} max={max} step={step} value={value}
          style={{ background: gradient, pointerEvents: onDrag ? 'none' : undefined }}
          onChange={(e) => onValue(Number(e.target.value))}
        />
      </div>
      <input
        type="text" inputMode="decimal" className="rgba-channel-input mono"
        aria-label={`${label} 数值`} title={`${label}（${rangeHint}）`}
        value={draft ?? display}
        onFocus={() => setDraft(display)}
        onChange={(e) => { setDraft(e.target.value); onText(e.target.value); }}
        onBlur={() => setDraft(null)}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
      />
    </div>
  );
}

/** 全屏取色：Rust 冻结屏幕 + 自绘放大预览；左键取色，右键 / Esc 取消返回 null（无时间限制） */
async function pickScreenColor(): Promise<RGBA | null> {
  if (isTauri()) {
    return await invoke<[number, number, number, number] | null>('pick_screen_color');
  }
  return null;
}

export interface RgbaPickerProps {
  value: RGBA;
  onChange: (color: RGBA) => void;
  /** 新旧颜色对比中的原颜色；缺省时取挂载时的 value */
  oldColor?: RGBA;
  /** 全屏吸管状态变化（供弹层阻止外部点击关闭） */
  onPickingChange?: (picking: boolean) => void;
  /** 启用「画布吸管」（切换到画布吸管工具，含悬停预览）；不提供时仅显示全屏吸管 */
  onCanvasPick?: () => void;
}

/** 弹出式 RGBA 拾色器：新旧对比 + SV 方块 + 色相条 + RGBA/HSV 滑杆与数值 + 画布/全屏吸管 + HEX */
export function RgbaPicker({ value, onChange, oldColor, onPickingChange, onCanvasPick }: RgbaPickerProps) {
  const [hsv, setHsv] = useState<Hsv>(() => rgbToHsv(value));
  const [defaultOld] = useState<RGBA>(value);
  const old = oldColor ?? defaultOld;
  const lastEmitted = useRef<RGBA>(value);
  const [hexText, setHexText] = useState(() => rgbaToHex(value));
  const hexFocused = useRef(false);
  const [colorMode, setColorMode] = useState<'rgb' | 'hsv'>('rgb');
  const [picking, setPicking] = useState(false);

  useEffect(() => { onPickingChange?.(picking); }, [picking, onPickingChange]);
  useEffect(() => {
    if (!picking) return;
    // 吸管期间拦截本窗口内的指针/键盘事件，避免点击画布落笔或 Esc 误触发其他快捷键
    const block = (e: Event) => { e.preventDefault(); e.stopPropagation(); };
    document.body.classList.add('eyedropper-active');
    for (const type of ['pointerdown', 'mousedown', 'click', 'keydown']) {
      document.addEventListener(type, block, true);
    }
    return () => {
      document.body.classList.remove('eyedropper-active');
      for (const type of ['pointerdown', 'mousedown', 'click', 'keydown']) {
        document.removeEventListener(type, block, true);
      }
    };
  }, [picking]);

  useEffect(() => {
    if (!sameRgba(value, lastEmitted.current)) {
      lastEmitted.current = value;
      setHsv((prev) => rgbToHsv(value, prev.h));
    }
    if (!hexFocused.current) setHexText(rgbaToHex(value));
  }, [value]);

  const emit = (c: RGBA) => {
    lastEmitted.current = c;
    onChange(c);
  };
  const emitHsv = (next: Hsv) => {
    setHsv(next);
    emit([...hsvToRgb(next), value[3]]);
  };
  const emitRgba = (c: RGBA) => {
    setHsv((prev) => rgbToHsv(c, prev.h));
    emit(c);
  };

  const [r, g, b] = value;
  const rgbaGradients = [
    `linear-gradient(to right, rgb(0, ${g}, ${b}), rgb(255, ${g}, ${b}))`,
    `linear-gradient(to right, rgb(${r}, 0, ${b}), rgb(${r}, 255, ${b}))`,
    `linear-gradient(to right, rgb(${r}, ${g}, 0), rgb(${r}, ${g}, 255))`,
    `linear-gradient(to right, rgba(${r}, ${g}, ${b}, 0), rgba(${r}, ${g}, ${b}, 1))`,
  ];
  const hueGradient = 'linear-gradient(to right, #f00 0%, #ff0 16.67%, #0f0 33.33%, #0ff 50%, #00f 66.67%, #f0f 83.33%, #f00 100%)';
  const svPercent = Math.round(hsv.s * 100);
  const vPercent = Math.round(hsv.v * 100);
  const hsvGradients = [
    hueGradient,
    `linear-gradient(to right, hsl(${hsv.h}, 0%, ${vPercent}%), hsl(${hsv.h}, 100%, ${vPercent}%))`,
    `linear-gradient(to right, #000, hsl(${hsv.h}, ${svPercent}%, 100%))`,
  ];
  const setChannel = (i: number, v: number) => {
    const next = [...value] as RGBA;
    next[i] = v;
    emitRgba(next);
  };
  const commitNumber = (raw: string, convert: (n: number) => number, apply: (n: number) => void) => {
    const n = Number(raw);
    if (raw.trim() === '' || !Number.isFinite(n)) return;
    apply(convert(n));
  };
  const applyHsv = (key: keyof Hsv, n: number) => emitHsv({ ...hsv, [key]: n });

  return (
    <div className="rgba-picker">
      <div className="rgba-compare">
        <div className="rgba-compare-swatch alpha-checker" title="左：原颜色 / 右：当前颜色">
          <span className="rgba-compare-half" title={`原颜色 ${rgbaToHex(old)}`} style={{ background: rgbaToCss(old) }} />
          <span className="rgba-compare-half" title={`当前颜色 ${rgbaToHex(value)}`} style={{ background: rgbaToCss(value) }} />
        </div>
        <button
          type="button" className="rgba-revert-btn" disabled={sameRgba(old, value)}
          onClick={() => emitRgba(old)} title="还原为原颜色"
        >↺</button>
      </div>
      <div className="rgba-sv" style={{ backgroundColor: `hsl(${hsv.h}, 100%, 50%)` }} {...dragHandlers((fx, fy) => emitHsv({ h: hsv.h, s: fx, v: 1 - fy }))}>
        <div className="rgba-sv-thumb" style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%` }} />
      </div>
      <div className="rgba-bar rgba-hue" title="色相" {...dragHandlers((fx) => emitHsv({ ...hsv, h: Math.min(fx * 360, 359.999) }))}>
        <div className="rgba-bar-thumb" style={{ left: `${(hsv.h / 360) * 100}%` }} />
      </div>
      <div className="rgba-mode-toggle">
        <button type="button" className={colorMode === 'rgb' ? 'active' : ''} onClick={() => setColorMode('rgb')}>RGB</button>
        <button type="button" className={colorMode === 'hsv' ? 'active' : ''} onClick={() => setColorMode('hsv')}>HSV</button>
      </div>
      <div className="rgba-sliders">
        {colorMode === 'rgb' ? (
          (['R', 'G', 'B', 'A'] as const).map((label, i) => (
            <SliderRow
              key={label} label={label}
              value={value[i]} min={0} max={255} step={1}
              display={String(value[i])}
              gradient={rgbaGradients[i]} alpha={i === 3}
              rangeHint="0–255"
              onValue={(n) => setChannel(i, n)}
              onText={(raw) => commitNumber(raw, clamp255, (v) => setChannel(i, v))}
            />
          ))
        ) : (
          <>
            <SliderRow
              label="H" value={Math.round(hsv.h)} min={0} max={360} step={1}
              display={String(Math.round(hsv.h))} gradient={hueGradient} rangeHint="0–360°"
              onValue={(n) => applyHsv('h', Math.max(0, Math.min(360, n)))}
              onText={(raw) => commitNumber(raw, (n) => Math.max(0, Math.min(360, Math.round(n))), (h) => applyHsv('h', h))}
            />
            <SliderRow
              label="S" value={svPercent} min={0} max={100} step={1}
              display={String(svPercent)} gradient={hsvGradients[1]} rangeHint="0–100%"
              onValue={(n) => applyHsv('s', clamp01(n / 100))}
              onText={(raw) => commitNumber(raw, (n) => clamp01(n / 100), (s) => applyHsv('s', s))}
            />
            <SliderRow
              label="V" value={vPercent} min={0} max={100} step={1}
              display={String(vPercent)} gradient={hsvGradients[2]} rangeHint="0–100%"
              onValue={(n) => applyHsv('v', clamp01(n / 100))}
              onText={(raw) => commitNumber(raw, (n) => clamp01(n / 100), (v) => applyHsv('v', v))}
            />
            <SliderRow
              label="A" value={value[3]} min={0} max={255} step={1}
              display={String(value[3])} gradient={rgbaGradients[3]} alpha rangeHint="0–255"
              onValue={(n) => setChannel(3, n)}
              onText={(raw) => commitNumber(raw, clamp255, (v) => setChannel(3, v))}
            />
          </>
        )}
      </div>
      <div className="rgba-eyedropper-row">
        {onCanvasPick && (
          <button type="button" className="rgba-eyedropper-btn" onClick={onCanvasPick} title="画布吸管：悬停预览并读取画布像素（含透明度）">
            <Icon name="picker" size={12} />画布吸管
          </button>
        )}
        <button
          type="button" className={`rgba-eyedropper-btn ${picking ? 'active' : ''}`}
          disabled={picking}
          title={picking ? '左键取色，右键或 Esc 取消' : '全屏吸管：方形放大镜位于光标左上方，左键取色、右键/Esc 取消'}
          onClick={async () => {
            setPicking(true);
            try {
              const c = await pickScreenColor();
              if (c) emitRgba(c);
            } finally {
              setPicking(false);
            }
          }}
        ><Icon name="cursor" size={12} />{picking ? '取色中' : '全屏吸管'}</button>
      </div>
      <div className="rgba-hex-row">
        <label className="rgba-channel rgba-hex" title="十六进制 #RRGGBBAA">
          <span>HEX</span>
          <input
            type="text" className="mono" value={hexText} spellCheck={false}
            onFocus={() => { hexFocused.current = true; }}
            onBlur={() => { hexFocused.current = false; setHexText(rgbaToHex(value)); }}
            onChange={(e) => {
              setHexText(e.target.value);
              const c = parseHexColor(e.target.value);
              if (c) emitRgba(c);
            }}
            onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
          />
        </label>
      </div>
    </div>
  );
}

export interface ColorButtonProps {
  value: RGBA;
  onChange: (color: RGBA) => void;
  title?: string;
  disabled?: boolean;
  className?: string;
  /** 弹出面板相对按钮的位置 */
  placement?: 'bottom' | 'right';
  /** 自定义触发按钮内容；缺省时显示色块 */
  children?: ReactNode;
  /** 启用拾色器内的「画布吸管」入口 */
  onCanvasPick?: () => void;
  /** 受控打开状态（可选）：供调色板色块就地编辑使用 */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

/** 色块按钮（或自定义「拾色器」按钮）：点击弹出 RGBA 拾色器，记录打开时的原色用于新旧对比 */
export function ColorButton(props: ColorButtonProps) {
  const [innerOpen, setInnerOpen] = useState(false);
  const open = props.open ?? innerOpen;
  const setOpen = (next: boolean) => {
    if (props.open === undefined) setInnerOpen(next);
    props.onOpenChange?.(next);
  };
  const [oldColor, setOldColor] = useState<RGBA>(props.value);
  const [draft, setDraft] = useState<RGBA>(props.value);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const pickingRef = useRef(false);

  useLayoutEffect(() => {
    if (!open || !btnRef.current || !popRef.current) return;
    const btn = btnRef.current.getBoundingClientRect();
    const pop = popRef.current.getBoundingClientRect();
    const margin = 4;
    let left = props.placement === 'right' ? btn.right + 6 : btn.left;
    let top = props.placement === 'right' ? btn.top : btn.bottom + margin;
    if (left + pop.width > window.innerWidth - margin) left = window.innerWidth - pop.width - margin;
    if (top + pop.height > window.innerHeight - margin) {
      top = props.placement === 'right' ? window.innerHeight - pop.height - margin : btn.top - pop.height - margin;
    }
    setPos({ left: Math.max(margin, left), top: Math.max(margin, top) });
  }, [open, props.placement]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (pickingRef.current) return;
      const t = e.target as Node;
      if (popRef.current?.contains(t) || btnRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (pickingRef.current) { e.stopPropagation(); return; }
      if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); }
    };
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  useEffect(() => { if (props.disabled) setOpen(false); }, [props.disabled]);

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={props.children ? `picker-trigger-btn ${props.className ?? ''}` : `color-btn alpha-checker ${props.className ?? ''}`}
        disabled={props.disabled}
        title={props.title ? `${props.title} ${rgbaToHex(props.value)}` : rgbaToHex(props.value)}
        onClick={() => { setOldColor(props.value); setDraft(props.value); setPos(null); setOpen(!open); }}
      >
        {props.children ?? <span className="color-btn-fill" style={{ background: rgbaToCss(props.value) }} />}
      </button>
      {open && createPortal(
        <div
          ref={popRef}
          className="color-popover"
          style={pos ? { left: pos.left, top: pos.top } : { left: 0, top: 0, visibility: 'hidden' }}
        >
          <RgbaPicker
            value={draft} oldColor={oldColor} onChange={setDraft}
            onPickingChange={(p) => { pickingRef.current = p; }}
            onCanvasPick={props.onCanvasPick ? () => { setOpen(false); props.onCanvasPick?.(); } : undefined}
          />
          <div className="color-popover-actions">
            <button type="button" onClick={() => setOpen(false)}>取消</button>
            <button type="button" className="primary" onClick={() => { props.onChange(draft); setOpen(false); }}>确认</button>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
