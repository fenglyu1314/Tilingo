import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CORNERS, type ImageRGBA } from '../tiles/templates/import';
import type { TileTemplate } from '../tiles/templates/model';
import type { RGBA } from '../types';
import { rgbaCss } from '../ui/tiles/common';
import './TemplateCanvas.css';

export interface CornerHit {
  index: number;
  key: typeof CORNERS[number];
}

interface CornerTools {
  brush?: string;
  onBrush: (key?: string) => void;
  onPaint: (hits: CornerHit[], slot: string, stroke: symbol) => void;
  undo?: () => void;
  redo?: () => void;
}

interface TemplateCanvasProps {
  tools?: CornerTools;
  template: TileTemplate;
  selected: number;
  onSelect: (index: number) => void;
  highlightSlot?: string;
  highlighted?: number[];
  source?: { image: ImageRGBA; margin: number; spacing: number };
  picking?: string;
  onPick: (color: RGBA) => void;
}

function sheetSize(template: TileTemplate, single = false) {
  const count = single ? 1 : template.tiles.length;
  const columns = Math.min(4, count);
  return { columns, width: columns * template.width, height: Math.ceil(count / columns) * template.height };
}

/** 按输出尺寸直接采样，列表中不为每个缩略图保留整张原图大小的位图。 */
export function TileThumbnail({ template, index, size }: { template: TileTemplate; index?: number; size: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const sheet = sheetSize(template, index !== undefined);
  const scale = size / Math.max(sheet.width, sheet.height);
  const w = Math.max(1, Math.round(sheet.width * scale));
  const h = Math.max(1, Math.round(sheet.height * scale));
  const { tiles, width, height } = template;
  useLayoutEffect(() => {
    const ctx = ref.current?.getContext('2d');
    if (!ctx) return;
    const pixels = ctx.createImageData(w, h);
    for (let y = 0; y < h; y++) {
      const sy = Math.floor((y + 0.5) * sheet.height / h);
      for (let x = 0; x < w; x++) {
        const sx = Math.floor((x + 0.5) * sheet.width / w);
        const tile = tiles[index ?? Math.floor(sy / height) * sheet.columns + Math.floor(sx / width)];
        if (!tile) continue;
        const start = ((sy % height) * width + sx % width) * 4;
        const dest = (y * w + x) * 4;
        for (let c = 0; c < 4; c++) pixels.data[dest + c] = tile.rgba[start + c];
      }
    }
    ctx.putImageData(pixels, 0, 0);
  }, [tiles, width, height, index, w, h, sheet.columns, sheet.width, sheet.height]);
  return (
    <span className="tc-thumb" style={{ width: size, height: size }}>
      <canvas ref={ref} width={w} height={h} className="alpha-checker" />
    </span>
  );
}

function Pixels({ width, height, rgba }: ImageRGBA) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const ctx = ref.current?.getContext('2d');
    ctx?.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
  }, [width, height, rgba]);
  return <canvas className="tc-pixels" ref={ref} width={width} height={height} />;
}

const modes = { source: '原图', image: '图像', corners: '邻接位', overlay: '叠加' };
type Mode = keyof typeof modes;
const fit = { zoom: 1, x: 0, y: 0 };

export function TemplateCanvas({
  template, selected, onSelect, highlightSlot, highlighted, source, picking, onPick, tools,
}: TemplateCanvasProps) {
  const stage = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const stroke = useRef<{ id: symbol; pointer: number; last: { x: number; y: number } | null } | null>(null);
  const brush = !picking && tools?.brush ? template.slots.find((s) => s.key === tools.brush) : undefined;
  const pan = useRef<{ x: number; y: number } | null>(null);
  const [size, setSize] = useState({ width: 1, height: 1 });
  const [view, setView] = useState(fit);
  const [mode, setMode] = useState<Mode>(source ? 'source' : 'image');
  const [grid, setGrid] = useState(true);
  const [numbers, setNumbers] = useState(false);
  const [checker, setChecker] = useState(true);
  const active = source && picking ? 'source' : brush && mode !== 'corners' ? 'overlay'
    : !source && mode === 'source' ? 'image' : mode;
  useEffect(() => { stroke.current = null; }, [brush?.key, source?.image]);
  const original = active === 'source' ? source : undefined;
  const { margin = 0, spacing = 0 } = original ?? {};
  const sheet = sheetSize(template);
  const { width, height } = original?.image ?? sheet;
  const availableW = Math.max(1, size.width - 32);
  const availableH = Math.max(1, size.height - 32);
  const fitScale = Math.min(availableW / width, availableH / height);
  const scale = fitScale * view.zoom;
  const tileW = template.width * scale;
  const tileH = template.height * scale;
  const showCorners = active === 'corners' || active === 'overlay';

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setSize(entry.contentRect));
    observer.observe(stage.current!);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => setView(fit), [width, height, margin, spacing, source?.image]);

  // 从组合检查定位到屏外的格子时恢复全图。点击可见格、编辑邻接位时保留缩放。
  const selection = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const cell = selection.current?.getBoundingClientRect();
    const frame = stage.current!.getBoundingClientRect();
    if (cell && (cell.right <= frame.left || cell.left >= frame.right || cell.bottom <= frame.top || cell.top >= frame.bottom)) {
      setView(fit);
    }
  }, [selected]);

  // 偏移相对视口中心，缩放以鼠标落点为锚；工具栏 +/- 以视口中心为锚。
  const zoom = useCallback((factor: number, x = 0, y = 0) => {
    setView((prev) => {
      const next = Math.max(0.25, Math.min(Math.max(8, 64 / fitScale), prev.zoom * factor));
      const k = next / prev.zoom;
      return { zoom: next, x: x + (prev.x - x) * k, y: y + (prev.y - y) * k };
    });
  }, [fitScale]);

  useEffect(() => {
    const el = stage.current!;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      zoom(e.deltaY < 0 ? 1.2 : 1 / 1.2, e.clientX - rect.left - rect.width / 2, e.clientY - rect.top - rect.height / 2);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [zoom]);

  function focus(x: number, y: number) {
    const target = Math.min(availableW / template.width, availableH / template.height);
    setView({
      zoom: target / fitScale,
      x: (width / 2 - x - template.width / 2) * target,
      y: (height / 2 - y - template.height / 2) * target,
    });
  }

  // 将缩放、平移后的图像映射到每块 2 × 2 的四角网格。
  function pointAt(e: React.PointerEvent) {
    const rect = surface.current!.getBoundingClientRect();
    const x = Math.floor((e.clientX - rect.left) * sheet.columns * 2 / rect.width);
    const rows = Math.ceil(template.tiles.length / sheet.columns);
    const y = Math.floor((e.clientY - rect.top) * rows * 2 / rect.height);
    return x >= 0 && x < sheet.columns * 2 && y >= 0 && y < rows * 2 ? { x, y } : null;
  }

  function cornerAt(x: number, y: number): CornerHit {
    return { index: Math.floor(y / 2) * sheet.columns + Math.floor(x / 2), key: CORNERS[(y % 2) * 2 + x % 2] };
  }

  function paintTo(e: React.PointerEvent) {
    const line = stroke.current;
    if (!tools || !brush || !line || line.pointer !== e.pointerId) return;
    const point = pointAt(e);
    if (!point) { line.last = null; return; }
    const from = line.last ?? point;
    const dx = point.x - from.x, dy = point.y - from.y;
    const steps = Math.max(Math.abs(dx), Math.abs(dy));
    if (line.last && !steps) return;
    const hits: CornerHit[] = [];
    for (let n = 1; n < steps; n++) {
      hits.push(cornerAt(Math.round(from.x + n * dx / steps), Math.round(from.y + n * dy / steps)));
    }
    const hit = cornerAt(point.x, point.y);
    hits.push(hit);
    line.last = point;
    if (template.tiles[hit.index]) onSelect(hit.index);
    tools.onPaint(hits.filter((p) => template.tiles[p.index]), brush.key, line.id);
  }

  return (
    <div className="tc-root">
      <div className="tc-toolbar">
        <div className="tc-group" role="group" aria-label="视图">
          {(Object.keys(modes) as Mode[]).map((key) => key === 'source' && !source ? null : (
            <button type="button" key={key} aria-pressed={active === key} disabled={!!picking && key !== 'source'}
              onClick={() => {
                if (brush && (key === 'image' || key === 'source')) tools?.onBrush();
                setMode(key);
              }}>{key === 'image' && source ? '切分' : modes[key]}</button>
          ))}
        </div>
        <div className="tc-group" role="group" aria-label="显示选项">
          <button type="button" aria-pressed={grid} onClick={() => setGrid(!grid)}>{original ? '切分线' : '网格'}</button>
          <button type="button" aria-pressed={numbers} onClick={() => setNumbers(!numbers)}>编号</button>
          <button type="button" aria-pressed={checker} onClick={() => setChecker(!checker)}>棋盘格</button>
        </div>
        <div className="tc-group tc-zoom">
          <button type="button" aria-label="缩小" onClick={() => zoom(1 / 1.2)}>−</button>
          <span className="mono">{Math.round(scale * 100)}%</span>
          <button type="button" aria-label="放大" onClick={() => zoom(1.2)}>+</button>
          <button type="button" title="适应窗口" onClick={() => setView(fit)}>适应</button>
        </div>
      </div>
      {tools && !picking && <div className="tc-tools" role="group" aria-label="邻接位编辑">
        <div className="tc-group">
          <button aria-pressed={!brush} title="停止绘制，单击选择 Tile（Esc）" onClick={() => tools.onBrush()}>选择</button>
          <button aria-pressed={!!brush} onClick={() => tools.onBrush(brush?.key ?? template.slots[0].key)}>绘制邻接位</button>
        </div>
        <div className="tc-group" role="group" aria-label="槽位画笔">
          {template.slots.map((s) => <button key={s.key} className="tc-brush" title={`${s.key} · ${s.label}`}
            aria-label={`画笔 ${s.key}`} aria-pressed={brush?.key === s.key} onClick={() => tools.onBrush(s.key)}>
            <i style={{ backgroundColor: rgbaCss(s.color) }} />{s.key}
          </button>)}
        </div>
        <div className="tc-group tc-history">
          <button title="撤销邻接位修改 (Ctrl+Z)" disabled={!tools.undo} onClick={tools.undo}>撤销</button>
          <button title="重做邻接位修改 (Ctrl+Y)" disabled={!tools.redo} onClick={tools.redo}>重做</button>
        </div>
      </div>}
      <div ref={stage} className={`tc-stage${brush ? ' tc-paint' : ''}`} tabIndex={-1}
        title={brush ? '左键绘制 · 右键吸取槽位 · 中键平移' : '滚轮缩放 · 中键平移 · 双击聚焦'}
        onContextMenu={(e) => { if (brush) e.preventDefault(); }}
        onPointerDown={(e) => {
          if (!e.isPrimary) return;
          if (e.button === 1) {
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
            pan.current = { x: e.clientX - view.x, y: e.clientY - view.y };
            return;
          }
          if (!brush || !tools || (e.button !== 0 && e.button !== 2)) return;
          const point = pointAt(e);
          if (!point) return;
          e.preventDefault();
          e.currentTarget.focus({ preventScroll: true });
          if (e.button === 2) {
            const { index, key } = cornerAt(point.x, point.y);
            const slot = template.tiles[index]?.corners[key];
            if (slot) tools.onBrush(slot);
            return;
          }
          e.currentTarget.setPointerCapture(e.pointerId);
          stroke.current = { id: Symbol(), pointer: e.pointerId, last: null };
          paintTo(e);
        }}
        onPointerMove={(e) => {
          if (pan.current) setView({ ...view, x: e.clientX - pan.current.x, y: e.clientY - pan.current.y });
          else if (e.buttons & 1) paintTo(e);
        }}
        onPointerUp={(e) => { if (e.button === 0) paintTo(e); }}
        onLostPointerCapture={() => { pan.current = null; stroke.current = null; }}>
        <div ref={surface} className={`tc-sheet${checker ? ' alpha-checker' : ''}${picking ? ' tc-picking' : ''}`}
          style={{ width: width * scale, height: height * scale,
            left: (size.width - width * scale) / 2 + view.x, top: (size.height - height * scale) / 2 + view.y }}
          onClick={(e) => {
            if (!picking || !original) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const x = Math.floor((e.clientX - rect.left) * width / rect.width);
            const y = Math.floor((e.clientY - rect.top) * height / rect.height);
            if (x < 0 || x >= width || y < 0 || y >= height) return;
            const i = (y * width + x) * 4;
            const { rgba } = original.image;
            onPick([rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]]);
          }}>
          {original && <Pixels {...original.image} />}
          {template.tiles.map((tile, i) => {
            const x = margin + i % sheet.columns * (template.width + spacing);
            const y = margin + Math.floor(i / sheet.columns) * (template.height + spacing);
            const keys = CORNERS.map((key) => tile.corners[key] ?? '?').join(' ');
            const title = `#${i + 1} ${tile.name} · 左上 / 右上 / 左下 / 右下：${keys}`;
            return (
              <button type="button" key={i} ref={selected === i ? selection : null}
                title={title} aria-label={title} aria-pressed={selected === i}
                className={`tc-tile${grid ? ' tc-grid' : ''}${original ? ' tc-cut' : ''}${highlighted?.includes(i) ? ' tc-match' : ''}`}
                style={{ left: x * scale, top: y * scale, width: tileW, height: tileH }}
                disabled={!!picking} onClick={() => onSelect(i)} onDoubleClick={() => { if (!brush) focus(x, y); }}>
                {!original && active !== 'corners' && <Pixels width={template.width} height={template.height} rgba={tile.rgba} />}
                {(showCorners || highlightSlot) && (
                  <span className={active === 'corners' ? 'tc-corners' : 'tc-corners tc-markers'}>
                    {CORNERS.map((corner) => {
                      const slot = template.slots.find((s) => s.key === tile.corners[corner]);
                      const match = highlightSlot && slot?.key === highlightSlot;
                      return (
                        <span key={corner} className={match ? 'tc-hit' : ''} aria-hidden={!showCorners && !match}
                          style={{ backgroundColor: slot ? rgbaCss(slot.color) : 'var(--danger-strong)' }}>
                          {slot?.key ?? '?'}
                        </span>
                      );
                    })}
                  </span>
                )}
                {numbers && <span className="tc-number mono">{i + 1}</span>}
                {brush && <span className="tc-targets" aria-hidden="true" style={{ color: rgbaCss(brush.color) }}>
                  {CORNERS.map((key) => <i key={key} />)}
                </span>}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
