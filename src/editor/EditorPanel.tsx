import { useEffect, useRef, useState } from 'react';
import { compositeTile, findLayer, getTile, readPixel } from '../model/document';
import { TILE_SIZE, type Document, type EditorMode, type EditorTool, type LayerId, type RGBA, type Tile, type TileId, type ViewTransform } from '../types';
import { fitView, screenToWorld, zoomAt } from './view';

export interface EditorPanelProps {
  doc: Document;
  mode: EditorMode;
  tool: EditorTool;
  color: RGBA;
  activeTileId: TileId | null;
  editingTileId: TileId | null;
  activeLayerId: LayerId | null;
  renderTick: number;
  onSelectTile: (id: TileId) => void;
  onEnterEdit: (id: TileId) => void;
  onExitEdit: () => void;
  onMoveTileStart: () => void;
  onMoveTile: (id: TileId, x: number, y: number) => void;
  onMoveTileEnd: () => void;
  onStrokeStart: () => void;
  onStrokeMove: (tileId: TileId, layerId: LayerId, x: number, y: number) => void;
  onStrokeEnd: () => void;
  onPickColor: (color: RGBA) => void;
  onStatus: (text: string) => void;
}

type DragState =
  | { kind: 'pan'; startX: number; startY: number; originX: number; originY: number }
  | { kind: 'move'; tileId: TileId; offsetX: number; offsetY: number }
  | { kind: 'stroke'; tileId: TileId; layerId: LayerId; lastX: number; lastY: number };

function isInput(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA');
}

function hitTile(doc: Document, wx: number, wy: number): Tile | undefined {
  return [...doc.tileLayer.tiles].reverse().find(
    (t) => wx >= t.x && wx < t.x + TILE_SIZE && wy >= t.y && wy < t.y + TILE_SIZE,
  );
}

export function EditorPanel(props: EditorPanelProps) {
  const { doc, mode, tool, activeTileId, editingTileId, activeLayerId, renderTick } = props;
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const viewRef = useRef<ViewTransform>({ scale: 4, offsetX: 80, offsetY: 80 });

  const [view, setView] = useState<ViewTransform>(viewRef.current);
  viewRef.current = view;
  const [size, setSize] = useState({ width: 800, height: 600 });
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [hover, setHover] = useState<{ wx: number; wy: number; px: number; py: number; tileId: TileId | null } | null>(null);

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
      if (e.code === 'Space' && !isInput(e.target)) {
        e.preventDefault();
        setSpaceHeld(true);
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceHeld(false);
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(size.width * dpr);
    const h = Math.round(size.height * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.width, size.height);
    ctx.imageSmoothingEnabled = false;

    const cell = TILE_SIZE * view.scale;
    const startX = ((view.offsetX % cell) + cell) % cell;
    const startY = ((view.offsetY % cell) + cell) % cell;
    ctx.strokeStyle = view.scale >= 2 ? '#2a3140' : 'rgba(255,255,255,0.05)';
    ctx.lineWidth = 1;
    if (cell >= 6) {
      for (let x = startX; x < size.width; x += cell) {
        ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, size.height); ctx.stroke();
      }
      for (let y = startY; y < size.height; y += cell) {
        ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(size.width, y + 0.5); ctx.stroke();
      }
    }

    for (const tile of doc.tileLayer.tiles) {
      const composed = compositeTile(tile);
      const off = document.createElement('canvas');
      off.width = TILE_SIZE;
      off.height = TILE_SIZE;
      off.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(composed), TILE_SIZE, TILE_SIZE), 0, 0);
      const sx = tile.x * view.scale + view.offsetX;
      const sy = tile.y * view.scale + view.offsetY;
      ctx.drawImage(off, sx, sy, cell, cell);

      if (tile.id === activeTileId) {
        ctx.strokeStyle = tile.id === editingTileId ? '#f2c14e' : '#6fa8ff';
        ctx.lineWidth = tile.id === editingTileId ? 2 : 1;
        ctx.strokeRect(sx + 0.5, sy + 0.5, cell - 1, cell - 1);
      }
      if (tile.id === editingTileId && view.scale >= 6) {
        const px = cell / TILE_SIZE;
        ctx.strokeStyle = 'rgba(255,255,255,0.18)';
        ctx.lineWidth = 1;
        for (let i = 1; i < TILE_SIZE; i++) {
          const p = Math.round(i * px) + 0.5;
          ctx.beginPath(); ctx.moveTo(sx + p, sy); ctx.lineTo(sx + p, sy + cell); ctx.stroke();
          ctx.beginPath(); ctx.moveTo(sx, sy + p); ctx.lineTo(sx + cell, sy + p); ctx.stroke();
        }
      }
    }

    if (mode === 'edit' && editingTileId && hover && hover.tileId === editingTileId && tool !== 'hand') {
      const tile = getTile(doc, editingTileId);
      if (tile) {
        const px = cell / TILE_SIZE;
        ctx.strokeStyle = 'rgba(255,255,255,0.75)';
        ctx.lineWidth = 1;
        ctx.strokeRect(
          tile.x * view.scale + view.offsetX + hover.px * px + 0.5,
          tile.y * view.scale + view.offsetY + hover.py * px + 0.5,
          px - 1,
          px - 1,
        );
      }
    }
  }, [doc, mode, tool, activeTileId, editingTileId, activeLayerId, view, size, renderTick, hover]);

  function localPoint(e: React.PointerEvent<HTMLCanvasElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    return { sx: e.clientX - rect.left, sy: e.clientY - rect.top };
  }

  function handlePointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    const { sx, sy } = localPoint(e);
    const { x: wx, y: wy } = screenToWorld(view, sx, sy);
    const hit = hitTile(doc, wx, wy);
    const p = propsRef.current;

    if (e.button === 1 || tool === 'hand' || spaceHeld) {
      dragRef.current = { kind: 'pan', startX: sx, startY: sy, originX: view.offsetX, originY: view.offsetY };
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 无活动指针时忽略 */ }
      return;
    }
    if (e.button !== 0) return;

    if (mode === 'select') {
      if (hit) {
        p.onSelectTile(hit.id);
        p.onMoveTileStart();
        dragRef.current = { kind: 'move', tileId: hit.id, offsetX: wx - hit.x, offsetY: wy - hit.y };
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 无活动指针时忽略 */ }
      } else {
        p.onExitEdit();
      }
      return;
    }

    // 编辑模式：原地对命中的 Tile 执行工具
    if (!hit) {
      p.onExitEdit();
      return;
    }
    if (hit.id !== editingTileId) {
      p.onEnterEdit(hit.id);
      p.onStatus(`编辑 ${hit.name}`);
    }
    const targetLayerId = hit.id === editingTileId
      ? (activeLayerId ?? hit.layers[hit.layers.length - 1]?.id)
      : hit.layers[hit.layers.length - 1]?.id;
    if (!targetLayerId) return;
    const px = Math.floor(wx - hit.x);
    const py = Math.floor(wy - hit.y);
    if (tool === 'picker') {
      const layer = findLayer(hit, targetLayerId);
      const picked = layer ? readPixel(layer, px, py) : null;
      if (picked && picked[3] > 0) p.onPickColor([picked[0], picked[1], picked[2], 255]);
      return;
    }
    p.onStrokeStart();
    dragRef.current = { kind: 'stroke', tileId: hit.id, layerId: targetLayerId, lastX: px, lastY: py };
    p.onStrokeMove(hit.id, targetLayerId, px, py);
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 无活动指针时忽略 */ }
  }

  function handlePointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const { sx, sy } = localPoint(e);
    const { x: wx, y: wy } = screenToWorld(view, sx, sy);
    const hit = hitTile(doc, wx, wy);
    setHover({ wx, wy, px: hit ? Math.floor(wx - hit.x) : 0, py: hit ? Math.floor(wy - hit.y) : 0, tileId: hit?.id ?? null });

    const drag = dragRef.current;
    if (!drag) return;
    const p = propsRef.current;
    if (drag.kind === 'pan') {
      setView((v) => ({ ...v, offsetX: drag.originX + sx - drag.startX, offsetY: drag.originY + sy - drag.startY }));
    } else if (drag.kind === 'move') {
      p.onMoveTile(drag.tileId, Math.round(wx - drag.offsetX), Math.round(wy - drag.offsetY));
    } else if (drag.kind === 'stroke') {
      let x0 = drag.lastX;
      let y0 = drag.lastY;
      const x1 = Math.floor(wx - (getTile(doc, drag.tileId)?.x ?? 0));
      const y1 = Math.floor(wy - (getTile(doc, drag.tileId)?.y ?? 0));
      const dx = Math.abs(x1 - x0);
      const dy = Math.abs(y1 - y0);
      const sxStep = x0 < x1 ? 1 : -1;
      const syStep = y0 < y1 ? 1 : -1;
      let err = dx - dy;
      for (;;) {
        p.onStrokeMove(drag.tileId, drag.layerId, x0, y0);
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

  function handleDoubleClick(e: React.MouseEvent<HTMLCanvasElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    const { x: wx, y: wy } = screenToWorld(view, e.clientX - rect.left, e.clientY - rect.top);
    const hit = hitTile(doc, wx, wy);
    if (!hit) return;
    propsRef.current.onEnterEdit(hit.id);
    propsRef.current.onStatus(`进入 ${hit.name} 的编辑模式`);
    if (view.scale < 8) {
      const centerX = (hit.x + TILE_SIZE / 2) * view.scale + view.offsetX;
      const centerY = (hit.y + TILE_SIZE / 2) * view.scale + view.offsetY;
      setView(zoomAt(view, 8 / view.scale, centerX, centerY));
    }
  }

  const cursor = spaceHeld || tool === 'hand' ? (dragRef.current?.kind === 'pan' ? 'grabbing' : 'grab') : mode === 'edit' ? 'crosshair' : 'default';

  return (
    <section className="editor-center">
      <div className="canvas-options">
        <span className="badge">{mode === 'edit' ? '原地编辑' : '选择 / 移动'}</span>
        <span className="hint">
          {mode === 'edit'
            ? '直接在画布上落笔；点击其他 Tile 切换编辑目标，Esc 或点击空白退出'
            : '单击选中并拖动 Tile；双击进入编辑模式'}
        </span>
        <div className="options-right">
          <span className="hint">{Math.round(view.scale * 100)}%</span>
          <button type="button" onClick={() => setView((v) => zoomAt(v, 1.25, size.width / 2, size.height / 2))}>+</button>
          <button type="button" onClick={() => setView((v) => zoomAt(v, 0.8, size.width / 2, size.height / 2))}>−</button>
          <button type="button" onClick={() => setView(fitView(320, size.width, size.height))}>适应</button>
        </div>
      </div>
      <div ref={containerRef} className="editor-viewport">
        <canvas
          ref={canvasRef}
          className="editor-canvas"
          style={{ cursor }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onDoubleClick={handleDoubleClick}
          onPointerLeave={() => setHover(null)}
        />
        <div className="viewport-hint">
          滚轮缩放 · 空格/中键/抓手平移 · {hover ? `世界 ${Math.floor(hover.wx)},${Math.floor(hover.wy)}` : '—'}
        </div>
      </div>
    </section>
  );
}
