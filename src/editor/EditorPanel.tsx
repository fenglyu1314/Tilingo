import { useEffect, useRef, useState } from 'react';
import { brushMask, compositeCanvas, findLayerById, hitTile, readPixel } from '../model/document';
import type { BrushShape, CanvasDocument, CanvasLayer, EditorTool, Id, PixelLayer, RGBA, TileInstance, ViewTransform } from '../types';
import { Ruler } from '../ui/Ruler';
import { fitView, screenToWorld, zoomAt } from './view';

export interface ViewCommand { kind: 'in' | 'out' | 'fit' | '100'; seq: number }
export interface HoverInfo { worldX: number | null; worldY: number | null; pixelX: number | null; pixelY: number | null }
export type StrokeTarget = { kind: 'tile'; tileId: Id; layerId: Id } | { kind: 'canvas'; layerId: Id };

export interface EditorPanelProps {
  doc: CanvasDocument;
  tool: EditorTool;
  foreground: RGBA;
  activeLayerId: Id | null;
  activeTileId: Id | null;
  activeTileLayerId: Id | null;
  renderTick: number;
  showGrid: boolean;
  brushSize: number;
  brushShape: BrushShape;
  tempSelect: boolean;
  viewCommand?: ViewCommand;
  onSelectLayer: (id: Id) => void;
  onSelectTile: (id: Id | null) => void;
  onMoveTileStart: () => void;
  onMoveTile: (tileId: Id, x: number, y: number) => void;
  onMoveTileEnd: () => void;
  onOpenTileContextMenu: (tileId: Id, clientX: number, clientY: number) => void;
  onStrokeStart: () => void;
  onStrokeMove: (target: StrokeTarget, x: number, y: number) => void;
  onStrokeEnd: () => void;
  onPickColor: (color: RGBA) => void;
  onStatus: (text: string) => void;
  onViewChange: (view: ViewTransform) => void;
  onHoverInfo: (info: HoverInfo) => void;
}

type DragState =
  | { kind: 'pan'; startX: number; startY: number; originX: number; originY: number }
  | { kind: 'move'; tileId: Id; offsetX: number; offsetY: number }
  | { kind: 'stroke'; target: StrokeTarget; lastX: number; lastY: number };

function isInput(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName);
}

function activeTileOf(doc: CanvasDocument, id: Id | null): TileInstance | undefined {
  if (!id) return undefined;
  for (const layer of doc.layers) {
    if (layer.type === 'tile') {
      const tile = layer.tiles.find((t) => t.id === id);
      if (tile) return tile;
    }
  }
  return undefined;
}

function tileCanvas(off: HTMLCanvasElement, pixels: Uint8ClampedArray, width: number, height: number): HTMLCanvasElement {
  off.width = width;
  off.height = height;
  off.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0);
  return off;
}

export function EditorPanel(props: EditorPanelProps) {
  const { doc, tool, activeLayerId, activeTileId, activeTileLayerId, renderTick, showGrid, brushSize, brushShape, tempSelect } = props;
  const effectiveTool: EditorTool = tempSelect || tool === 'select' ? 'select' : tool;
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  const [view, setView] = useState<ViewTransform>({ scale: 2, offsetX: 80, offsetY: 80 });
  const [size, setSize] = useState({ width: 800, height: 600 });
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [hover, setHover] = useState<{ wx: number; wy: number; tile: TileInstance | null } | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (r) setSize({ width: Math.max(1, Math.round(r.width)), height: Math.max(1, Math.round(r.height)) });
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
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      setView((v) => zoomAt(v, factor, e.clientX - rect.left, e.clientY - rect.top));
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, []);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !isInput(e.target)) { e.preventDefault(); setSpaceHeld(true); }
    };
    const up = (e: KeyboardEvent) => { if (e.code === 'Space') setSpaceHeld(false); };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); };
  }, []);

  useEffect(() => { props.onViewChange(view); }, [view]);
  useEffect(() => {
    const tile = hover?.tile ?? null;
    props.onHoverInfo({
      worldX: hover ? Math.floor(hover.wx) : null,
      worldY: hover ? Math.floor(hover.wy) : null,
      pixelX: tile ? Math.floor(hover!.wx - tile.x) : null,
      pixelY: tile ? Math.floor(hover!.wy - tile.y) : null,
    });
  }, [hover]);

  useEffect(() => {
    const cmd = props.viewCommand;
    if (!cmd) return;
    setView((v) => {
      if (cmd.kind === 'in') return zoomAt(v, 1.25, size.width / 2, size.height / 2);
      if (cmd.kind === 'out') return zoomAt(v, 0.8, size.width / 2, size.height / 2);
      if (cmd.kind === 'fit') return fitView(Math.max(doc.width, doc.height), size.width, size.height);
      return { scale: 1, offsetX: 40, offsetY: 40 };
    });
  }, [props.viewCommand?.seq]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(size.width * dpr);
    const h = Math.round(size.height * dpr);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.width, size.height);
    ctx.imageSmoothingEnabled = false;

    const ox = view.offsetX;
    const oy = view.offsetY;
    const s = view.scale;
    const cw = doc.width * s;
    const ch = doc.height * s;

    // 画布区域底色与边界
    ctx.fillStyle = '#14171d';
    ctx.fillRect(ox, oy, cw, ch);

    // 画布级网格辅助线（仅画布内）
    if (showGrid && doc.gridSize > 0) {
      const step = doc.gridSize * s;
      if (step >= 4) {
        ctx.save();
        ctx.beginPath(); ctx.rect(ox, oy, cw, ch); ctx.clip();
        ctx.strokeStyle = 'rgba(255,255,255,0.07)';
        ctx.lineWidth = 1;
        for (let x = ox; x <= ox + cw; x += step) {
          ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, oy); ctx.lineTo(Math.round(x) + 0.5, oy + ch); ctx.stroke();
        }
        for (let y = oy; y <= oy + ch; y += step) {
          ctx.beginPath(); ctx.moveTo(ox, Math.round(y) + 0.5); ctx.lineTo(ox + cw, Math.round(y) + 0.5); ctx.stroke();
        }
        ctx.restore();
      }
    }

    // 按图层列表栈序合成，严格裁切到画布 W×H
    const off = document.createElement('canvas');
    ctx.save();
    ctx.beginPath(); ctx.rect(ox, oy, cw, ch); ctx.clip();
    for (const layer of doc.layers) {
      if (!layer.visible) continue;
      ctx.globalAlpha = layer.opacity;
      if (layer.type === 'pixel') {
        ctx.drawImage(tileCanvas(off, layer.rgba, layer.width, layer.height), ox, oy, cw, ch);
      } else {
        for (const tile of layer.tiles) {
          const pixels = compositeCanvas(tile);
          ctx.drawImage(
            tileCanvas(off, pixels, tile.width, tile.height),
            ox + tile.x * s, oy + tile.y * s, tile.width * s, tile.height * s,
          );
        }
      }
    }
    ctx.restore();
    ctx.globalAlpha = 1;

    // 画布边框
    ctx.strokeStyle = '#8e98ac';
    ctx.lineWidth = 1;
    ctx.strokeRect(ox + 0.5, oy + 0.5, cw - 1, ch - 1);

    // Tile 实例高亮与像素网格（仅主画布裁切范围内可见）
    const activeTile = activeTileOf(doc, activeTileId);
    if (activeTile) {
      const tx = ox + activeTile.x * s;
      const ty = oy + activeTile.y * s;
      ctx.strokeStyle = activeTile.id === activeTileId ? '#e0a63c' : '#5d9fd8';
      ctx.lineWidth = activeTile.id === activeTileId ? 2 : 1;
      ctx.strokeRect(tx + 0.5, ty + 0.5, activeTile.width * s - 1, activeTile.height * s - 1);
      if (activeTile.id === activeTileId && s >= 6 && showGrid) {
        const step = activeTile.gridSize > 0 ? activeTile.gridSize * s : s;
        ctx.strokeStyle = 'rgba(255,255,255,0.14)';
        ctx.lineWidth = 1;
        ctx.save();
        ctx.beginPath(); ctx.rect(ox, oy, cw, ch); ctx.clip();
        for (let x = tx + step; x < tx + activeTile.width * s; x += step) {
          ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, ty); ctx.lineTo(Math.round(x) + 0.5, ty + activeTile.height * s); ctx.stroke();
        }
        for (let y = ty + step; y < ty + activeTile.height * s; y += step) {
          ctx.beginPath(); ctx.moveTo(tx, Math.round(y) + 0.5); ctx.lineTo(tx + activeTile.width * s, Math.round(y) + 0.5); ctx.stroke();
        }
        ctx.restore();
      }
    }

    // 悬停像素框（世界坐标，与画布边界一致）
    const activeLayer = doc.layers.find((l) => l.id === activeLayerId);
    if (hover && activeLayer?.visible && effectiveTool !== 'hand' && effectiveTool !== 'select'
      && hover.wx >= 0 && hover.wy >= 0 && hover.wx < doc.width && hover.wy < doc.height) {
      const tile = activeLayer.type === 'tile' && hover.tile && activeLayer.tiles.some((t) => t.id === hover.tile!.id)
        ? hover.tile
        : null;
      if (activeLayer.type === 'pixel' || tile) {
        const cx = Math.floor(hover.wx);
        const cy = Math.floor(hover.wy);
        ctx.fillStyle = 'rgba(255,255,255,0.28)';
        ctx.strokeStyle = 'rgba(255,255,255,0.85)';
        ctx.lineWidth = 1;
        for (const cell of brushMask(brushShape, brushSize)) {
          const wx = cx + cell.dx;
          const wy = cy + cell.dy;
          if (wx < 0 || wy < 0 || wx >= doc.width || wy >= doc.height) continue;
          const x = ox + wx * s + 0.5;
          const y = oy + wy * s + 0.5;
          ctx.fillRect(x, y, s - 1, s - 1);
          ctx.strokeRect(x, y, s - 1, s - 1);
        }
      }
    }
  }, [doc, effectiveTool, activeLayerId, activeTileId, activeTileLayerId, view, size, renderTick, hover, showGrid, brushSize, brushShape]);

  function localPoint(e: React.MouseEvent<HTMLCanvasElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    return { sx: e.clientX - rect.left, sy: e.clientY - rect.top };
  }

  /** 绘制目标由当前唯一激活图层决定：像素层全画布可画，Tile 层仅其 Tile 实例内部可画 */
  function strokeTargetAt(hit: TileInstance | undefined): StrokeTarget | null {
    const active: CanvasLayer | undefined = doc.layers.find((l) => l.id === activeLayerId);
    if (!active || !active.visible) return null;
    if (active.type === 'pixel') return { kind: 'canvas', layerId: active.id };
    if (!hit || !active.tiles.some((t) => t.id === hit.id)) return null;
    const layerId = hit.id === activeTileId
      ? (activeTileLayerId ?? hit.layers[hit.layers.length - 1]?.id)
      : hit.layers[hit.layers.length - 1]?.id;
    return layerId ? { kind: 'tile', tileId: hit.id, layerId } : null;
  }

  function handleContextMenu(e: React.MouseEvent<HTMLCanvasElement>) {
    e.preventDefault();
    const { sx, sy } = localPoint(e);
    const { x: wx, y: wy } = screenToWorld(view, sx, sy);
    const hit = hitTile(doc, wx, wy);
    if (!hit) return;
    propsRef.current.onSelectTile(hit.id);
    propsRef.current.onOpenTileContextMenu(hit.id, e.clientX, e.clientY);
  }

  function handlePointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    const { sx, sy } = localPoint(e);
    const { x: wx, y: wy } = screenToWorld(view, sx, sy);
    const hit = hitTile(doc, wx, wy);
    const p = propsRef.current;

    if (e.button === 1 || tool === 'hand' || spaceHeld) {
      dragRef.current = { kind: 'pan', startX: sx, startY: sy, originX: view.offsetX, originY: view.offsetY };
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
      return;
    }
    if (e.button !== 0) return;

    if (effectiveTool === 'select') {
      if (hit) {
        p.onSelectTile(hit.id);
        p.onMoveTileStart();
        dragRef.current = { kind: 'move', tileId: hit.id, offsetX: wx - hit.x, offsetY: wy - hit.y };
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
      } else {
        p.onSelectTile(null);
      }
      return;
    }

    // 裁切范围内绘制；目标由当前唯一激活图层决定
    if (wx < 0 || wy < 0 || wx >= doc.width || wy >= doc.height) return;
    const target = strokeTargetAt(hit);
    if (!target) return;
    const tileForTarget = target.kind === 'tile' ? activeTileOf(doc, target.tileId) : undefined;
    const px = tileForTarget ? Math.floor(wx - tileForTarget.x) : Math.floor(wx);
    const py = tileForTarget ? Math.floor(wy - tileForTarget.y) : Math.floor(wy);
    if (tool === 'picker') {
      const layer = target.kind === 'tile'
        ? findLayerById(tileForTarget?.layers ?? [], target.layerId)
        : doc.layers.find((l): l is PixelLayer => l.id === target.layerId);
      const picked = layer ? readPixel(layer, px, py) : null;
      if (picked && picked[3] > 0) p.onPickColor([picked[0], picked[1], picked[2], 255]);
      return;
    }
    p.onStrokeStart();
    dragRef.current = { kind: 'stroke', target, lastX: px, lastY: py };
    p.onStrokeMove(target, px, py);
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
  }

  function handlePointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const { sx, sy } = localPoint(e);
    const { x: wx, y: wy } = screenToWorld(view, sx, sy);
    setHover({ wx, wy, tile: hitTile(doc, wx, wy) ?? null });

    const drag = dragRef.current;
    if (!drag) return;
    const p = propsRef.current;
    if (drag.kind === 'pan') {
      setView((v) => ({ ...v, offsetX: drag.originX + sx - drag.startX, offsetY: drag.originY + sy - drag.startY }));
    } else if (drag.kind === 'move') {
      p.onMoveTile(drag.tileId, Math.round(wx - drag.offsetX), Math.round(wy - drag.offsetY));
    } else if (drag.kind === 'stroke') {
      const tile = drag.target.kind === 'tile' ? activeTileOf(doc, drag.target.tileId) : undefined;
      const x1 = Math.floor(wx - (tile?.x ?? 0));
      const y1 = Math.floor(wy - (tile?.y ?? 0));
      let x0 = drag.lastX;
      let y0 = drag.lastY;
      const dx = Math.abs(x1 - x0);
      const dy = Math.abs(y1 - y0);
      const sxStep = x0 < x1 ? 1 : -1;
      const syStep = y0 < y1 ? 1 : -1;
      let err = dx - dy;
      for (;;) {
        p.onStrokeMove(drag.target, x0, y0);
        if (x0 === x1 && y0 === y1) break;
        const e2 = 2 * err;
        if (e2 > -dy) { err -= dy; x0 += sxStep; }
        if (e2 < dx) { err += dx; y0 += syStep; }
      }
      drag.lastX = x1;
      drag.lastY = y1;
    }
  }

  function handlePointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    if (drag.kind === 'move') propsRef.current.onMoveTileEnd();
    else if (drag.kind === 'stroke') propsRef.current.onStrokeEnd();
    dragRef.current = null;
    try { if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* 忽略 */ }
  }

  const cursor = effectiveTool === 'select'
    ? (dragRef.current?.kind === 'move' ? 'move' : 'default')
    : spaceHeld || tool === 'hand'
      ? (dragRef.current?.kind === 'pan' ? 'grabbing' : 'grab')
      : 'crosshair';

  return (
    <div className="editor-stage">
      <div className="stage-corner" />
      <Ruler orientation="horizontal" view={view} length={size.width} />
      <Ruler orientation="vertical" view={view} length={size.height} />
      <div ref={containerRef} className="editor-viewport checkerboard">
        <canvas
          ref={canvasRef}
          className="editor-canvas"
          style={{ cursor }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onContextMenu={handleContextMenu}
          onPointerLeave={() => setHover(null)}
        />
        <div className="viewport-hint">
          {tempSelect ? 'Ctrl 临时选择/移动 · ' : ''}
          当前图层：{doc.layers.find((l) => l.id === activeLayerId)?.name ?? '—'} · 滚轮缩放 · 空格/中键平移
        </div>
      </div>
    </div>
  );
}
