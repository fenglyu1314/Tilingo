import { useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from '../ipc/commands';
import { emitTileStroke, base64ToBytes, type TileOpenPayload } from '../ipc/events';
import { brushMask, compositeCanvas, drawLine, readPixel } from '../model/document';
import type { BrushShape, EditorTool, Id, PixelLayer, RGBA, ViewTransform } from '../types';
import { Icon } from '../ui/icons';
import { Ruler } from '../ui/Ruler';
import { fitView, screenToWorld, zoomAt } from './view';

interface EditableTile extends Omit<TileOpenPayload['tile'], 'layers'> {
  layers: PixelLayer[];
}

export function TileEditorWindow() {
  const [tile, setTile] = useState<EditableTile | null>(null);
  const [activeLayerId, setActiveLayerId] = useState<Id | null>(null);
  const [tool, setTool] = useState<EditorTool>('brush');
  const [brushSize, setBrushSize] = useState(1);
  const [brushShape, setBrushShape] = useState<BrushShape>('circle');
  const [foreground, setForeground] = useState<RGBA>([240, 220, 130, 255]);
  const [view, setView] = useState<ViewTransform>({ scale: 8, offsetX: 40, offsetY: 40 });
  const [size, setSize] = useState({ width: 600, height: 480 });
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [status, setStatus] = useState('等待主窗口打开 Tile');
  const [renderTick, setRenderTick] = useState(0);
  const [hoverCell, setHoverCell] = useState<{ x: number; y: number } | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const panRef = useRef<{ startX: number; startY: number; originX: number; originY: number } | null>(null);
  const strokeRef = useRef<{ x: number; y: number } | null>(null);
  const tileRef = useRef(tile);
  tileRef.current = tile;
  const activeLayerIdRef = useRef(activeLayerId);
  activeLayerIdRef.current = activeLayerId;
  const toolRef = useRef(tool);
  toolRef.current = tool;
  const brushSizeRef = useRef(brushSize);
  brushSizeRef.current = brushSize;
  const brushShapeRef = useRef(brushShape);
  brushShapeRef.current = brushShape;
  const foregroundRef = useRef(foreground);
  foregroundRef.current = foreground;

  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | null = null;
    void listen<TileOpenPayload>('tile://open', (event) => {
      const t = event.payload.tile;
      const layers: PixelLayer[] = t.layers.map((l) => ({
        id: l.id, name: l.name, type: 'pixel', visible: l.visible, opacity: l.opacity,
        width: l.width, height: l.height, rgba: base64ToBytes(l.rgba),
      }));
      setTile({ ...t, layers });
      setActiveLayerId(event.payload.tileLayerId || layers[layers.length - 1]?.id || null);
      setStatus(`编辑 ${t.name} (${t.width}×${t.height})`);
      setRenderTick((v) => v + 1);
    }).then((fn) => { unlisten = fn; });
    return () => unlisten?.();
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (r) {
        const width = Math.max(1, Math.round(r.width));
        const height = Math.max(1, Math.round(r.height));
        setSize({ width, height });
        setView((v) => (v.scale === 8 && v.offsetX === 40 && v.offsetY === 40 ? fitView(128, width, height) : v));
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      setView((v) => zoomAt(v, e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - rect.left, e.clientY - rect.top));
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, []);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !['INPUT', 'TEXTAREA', 'SELECT'].includes((e.target as HTMLElement)?.tagName)) {
        e.preventDefault(); setSpaceHeld(true);
      }
    };
    const up = (e: KeyboardEvent) => { if (e.code === 'Space') setSpaceHeld(false); };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(size.width * dpr) || canvas.height !== Math.round(size.height * dpr)) {
      canvas.width = Math.round(size.width * dpr);
      canvas.height = Math.round(size.height * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.width, size.height);
    ctx.imageSmoothingEnabled = false;
    if (!tile) return;

    const s = view.scale;
    const ox = view.offsetX;
    const oy = view.offsetY;
    const w = tile.width * s;
    const h = tile.height * s;
    ctx.fillStyle = '#14171d';
    ctx.fillRect(ox, oy, w, h);
    if (tile.showGrid && tile.gridSize > 0) {
      const step = tile.gridSize * s;
      if (step >= 4) {
        ctx.strokeStyle = 'rgba(255,255,255,0.12)';
        ctx.lineWidth = 1;
        for (let x = ox; x <= ox + w; x += step) {
          ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, oy); ctx.lineTo(Math.round(x) + 0.5, oy + h); ctx.stroke();
        }
        for (let y = oy; y <= oy + h; y += step) {
          ctx.beginPath(); ctx.moveTo(ox, Math.round(y) + 0.5); ctx.lineTo(ox + w, Math.round(y) + 0.5); ctx.stroke();
        }
      }
    }
    const pixels = compositeCanvas(tile);
    const off = document.createElement('canvas');
    off.width = tile.width;
    off.height = tile.height;
    off.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(pixels), tile.width, tile.height), 0, 0);
    ctx.drawImage(off, ox, oy, w, h);
    ctx.strokeStyle = '#e0a63c';
    ctx.lineWidth = 2;
    ctx.strokeRect(ox + 1, oy + 1, w - 2, h - 2);
    if (hoverCell && tool !== 'hand' && !spaceHeld) {
      ctx.fillStyle = 'rgba(255,255,255,0.28)';
      ctx.strokeStyle = 'rgba(255,255,255,0.85)';
      ctx.lineWidth = 1;
      for (const cell of brushMask(brushShape, brushSize)) {
        const px = hoverCell.x + cell.dx;
        const py = hoverCell.y + cell.dy;
        if (px < 0 || py < 0 || px >= tile.width || py >= tile.height) continue;
        const x = ox + px * s + 0.5;
        const y = oy + py * s + 0.5;
        ctx.fillRect(x, y, s - 1, s - 1);
        ctx.strokeRect(x, y, s - 1, s - 1);
      }
    }
  }, [tile, view, size, renderTick, hoverCell, brushShape, brushSize, tool, spaceHeld]);

  function localPoint(e: React.PointerEvent<HTMLCanvasElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    return { sx: e.clientX - rect.left, sy: e.clientY - rect.top };
  }

  function handlePointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    const t = tileRef.current;
    if (!t) return;
    const { sx, sy } = localPoint(e);
    if (e.button === 1 || tool === 'hand' || spaceHeld) {
      panRef.current = { startX: sx, startY: sy, originX: view.offsetX, originY: view.offsetY };
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
      return;
    }
    if (e.button !== 0) return;
    const { x: wx, y: wy } = screenToWorld(view, sx, sy);
    const px = Math.floor(wx);
    const py = Math.floor(wy);
    if (px < 0 || py < 0 || px >= t.width || py >= t.height) return;
    const layer = t.layers.find((l) => l.id === activeLayerIdRef.current) ?? t.layers[t.layers.length - 1];
    if (!layer) return;
    if (tool === 'picker') {
      const picked = readPixel(layer, px, py);
      if (picked && picked[3] > 0) setForeground([picked[0], picked[1], picked[2], 255]);
      return;
    }
    const erase = tool === 'eraser';
    drawLine(layer, px, py, px, py, foregroundRef.current, erase, brushSizeRef.current, brushShapeRef.current);
    void emitTileStroke({ tileId: t.id, layerId: layer.id, x: px, y: py, color: foregroundRef.current, erase, size: brushSizeRef.current, shape: brushShapeRef.current });
    strokeRef.current = { x: px, y: py };
    setRenderTick((v) => v + 1);
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
  }

  function handlePointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const { sx, sy } = localPoint(e);
    const pan = panRef.current;
    if (pan) {
      setView((v) => ({ ...v, offsetX: pan.originX + sx - pan.startX, offsetY: pan.originY + sy - pan.startY }));
      return;
    }
    const { x: wx, y: wy } = screenToWorld(view, sx, sy);
    setHoverCell({ x: Math.floor(wx), y: Math.floor(wy) });
    const stroke = strokeRef.current;
    const t = tileRef.current;
    if (!stroke || !t) return;
    const x1 = Math.floor(wx);
    const y1 = Math.floor(wy);
    const layer = t.layers.find((l) => l.id === activeLayerIdRef.current) ?? t.layers[t.layers.length - 1];
    if (!layer) return;
    let x0 = stroke.x;
    let y0 = stroke.y;
    const dx = Math.abs(x1 - x0);
    const dy = Math.abs(y1 - y0);
    const sxStep = x0 < x1 ? 1 : -1;
    const syStep = y0 < y1 ? 1 : -1;
    let err = dx - dy;
    const erase = toolRef.current === 'eraser';
    for (;;) {
      drawLine(layer, x0, y0, x0, y0, foregroundRef.current, erase, brushSizeRef.current, brushShapeRef.current);
      void emitTileStroke({ tileId: t.id, layerId: layer.id, x: x0, y: y0, color: foregroundRef.current, erase, size: brushSizeRef.current, shape: brushShapeRef.current });
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 > -dy) { err -= dy; x0 += sxStep; }
      if (e2 < dx) { err += dx; y0 += syStep; }
    }
    stroke.x = x1;
    stroke.y = y1;
    setRenderTick((v) => v + 1);
  }

  function handlePointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
    panRef.current = null;
    strokeRef.current = null;
    try { if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* 忽略 */ }
  }

  return (
    <div className="standalone-window">
      <div className="standalone-toolbar">
        <strong>独立编辑：{tile?.name ?? '未打开'}</strong>
        <span className="badge">{tile ? `${tile.width}×${tile.height}` : '—'}</span>
        <span className="option-sep" />
        <button type="button" className={tool === 'hand' ? 'active' : ''} onClick={() => setTool('hand')} title="抓手"><Icon name="hand" size={14} /></button>
        <button type="button" className={tool === 'brush' ? 'active' : ''} onClick={() => setTool('brush')} title="画笔"><Icon name="brush" size={14} /></button>
        <button type="button" className={tool === 'eraser' ? 'active' : ''} onClick={() => setTool('eraser')} title="橡皮"><Icon name="eraser" size={14} /></button>
        <button type="button" className={tool === 'picker' ? 'active' : ''} onClick={() => setTool('picker')} title="拾色器"><Icon name="picker" size={14} /></button>
        <input type="color" value={`#${[foreground[0], foreground[1], foreground[2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`} onChange={(e) => {
          const v = e.target.value;
          setForeground([parseInt(v.slice(1, 3), 16), parseInt(v.slice(3, 5), 16), parseInt(v.slice(5, 7), 16), foreground[3]]);
        }} />
        <label className="option-field"><span>形状</span>
          <select value={brushShape} onChange={(e) => setBrushShape(e.target.value as BrushShape)} title="笔刷形状">
            <option value="circle">圆形</option>
            <option value="square">方形</option>
            <option value="line">线</option>
          </select>
        </label>
        <label className="option-field"><span>大小</span>
          <input type="number" className="brush-size-input" min={1} max={64} value={brushSize}
            onChange={(e) => setBrushSize(Math.max(1, Math.min(64, Number(e.target.value) || 1)))} title="笔刷大小（1–64px）" />
        </label>
        <label className="option-field"><span>Alpha</span>
          <input type="range" min={0} max={1} step={0.05} value={foreground[3] / 255}
            onChange={(e) => setForeground([foreground[0], foreground[1], foreground[2], Math.round(Number(e.target.value) * 255)])} />
          <span className="mono">{Math.round((foreground[3] / 255) * 100)}%</span>
        </label>
        <span className="option-sep" />
        <select value={activeLayerId ?? ''} onChange={(e) => setActiveLayerId(e.target.value)} title="当前图层">
          {tile?.layers.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
        <button type="button" onClick={() => setView(fitView(Math.max(tile?.width ?? 32, tile?.height ?? 32), size.width, size.height))}>适应</button>
      </div>
      <div className="editor-stage">
        <div className="stage-corner" />
        <Ruler orientation="horizontal" view={view} length={size.width} />
        <Ruler orientation="vertical" view={view} length={size.height} />
        <div ref={containerRef} className="editor-viewport checkerboard">
          <canvas
            ref={canvasRef}
            className="editor-canvas"
            style={{ cursor: tool === 'hand' || spaceHeld ? 'grab' : 'crosshair' }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onPointerLeave={() => setHoverCell(null)}
            onContextMenu={(e) => e.preventDefault()}
          />
        </div>
      </div>
      <div className="standalone-status">{status} · 完整 Tile 视图（含超出画布边界部分）· 滚轮缩放 · 空格/抓手平移</div>
    </div>
  );
}
