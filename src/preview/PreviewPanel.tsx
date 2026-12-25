import { useEffect, useRef, useState } from 'react';
import { fitView, zoomAt } from '../editor/view';
import { Atlas } from '../renderer/atlas';
import { createPreviewRenderer, type PreviewRenderer } from '../renderer/renderer';
import { TILE_SIZE, type Document, type EditorTool, type TileId, type ViewTransform } from '../types';

export interface PreviewPanelProps {
  doc: Document;
  atlas: Atlas;
  selectedTileId: TileId | null;
  tool: EditorTool;
  renderTick: number;
  useWebGL2: boolean;
  onToggleRenderer: () => void;
  onPlaceCell: (index: number, tileId: TileId | null) => void;
}

function isInput(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA');
}

export function PreviewPanel(props: PreviewPanelProps) {
  const { doc, atlas, selectedTileId, tool, renderTick, useWebGL2 } = props;
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<PreviewRenderer | null>(null);
  const panRef = useRef<{ startX: number; startY: number; originX: number; originY: number } | null>(null);
  const viewRef = useRef<ViewTransform>({ scale: 1, offsetX: 0, offsetY: 0 });
  const propsRef = useRef(props);
  propsRef.current = props;

  const [size, setSize] = useState({ width: 420, height: 380 });
  const [view, setView] = useState<ViewTransform>({ scale: 1, offsetX: 0, offsetY: 0 });
  const [spaceHeld, setSpaceHeld] = useState(false);
  viewRef.current = view;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (r) {
        const width = Math.max(1, Math.round(r.width));
        const height = Math.max(1, Math.round(r.height));
        setSize({ width, height });
        setView((v) => (v.scale === 1 && v.offsetX === 0 && v.offsetY === 0 ? fitView(512, width, height) : v));
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const renderer = createPreviewRenderer(canvas, useWebGL2);
    rendererRef.current = renderer;
    return () => {
      renderer.dispose();
      rendererRef.current = null;
    };
  }, [useWebGL2]);

  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer) return;
    renderer.resize(size.width, size.height, window.devicePixelRatio || 1);
    renderer.render(doc, atlas, view);
  }, [doc, atlas, view, size, renderTick, useWebGL2]);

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
  }, [useWebGL2]);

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

  function localPoint(e: React.PointerEvent<HTMLCanvasElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    return { sx: e.clientX - rect.left, sy: e.clientY - rect.top };
  }

  function handlePointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    const { sx, sy } = localPoint(e);
    if (e.button === 1 || tool === 'hand' || spaceHeld || e.button === 2) {
      panRef.current = { startX: sx, startY: sy, originX: view.offsetX, originY: view.offsetY };
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 无活动指针时忽略 */ }
      return;
    }
    if (e.button !== 0) return;
    const cell = TILE_SIZE * view.scale;
    const gx = Math.floor((sx - view.offsetX) / cell);
    const gy = Math.floor((sy - view.offsetY) / cell);
    if (gx < 0 || gy < 0 || gx >= doc.gridWidth || gy >= doc.gridHeight) return;
    propsRef.current.onPlaceCell(gy * doc.gridWidth + gx, e.shiftKey ? null : selectedTileId);
  }

  function handlePointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const pan = panRef.current;
    if (!pan) return;
    const { sx, sy } = localPoint(e);
    setView((v) => ({ ...v, offsetX: pan.originX + sx - pan.startX, offsetY: pan.originY + sy - pan.startY }));
  }

  function handlePointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!panRef.current) return;
    panRef.current = null;
    try { if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* 忽略 */ }
  }

  const cell = TILE_SIZE * view.scale;
  const cursor = spaceHeld || tool === 'hand' ? 'grab' : 'cell';

  return (
    <section className="panel preview-panel">
      <div className="panel-header">
        <h2>拼接预览</h2>
        <div className="preview-controls">
          <span className="badge">{useWebGL2 ? 'WebGL2' : 'Canvas2D'}</span>
          <button type="button" onClick={() => setView(fitView(512, size.width, size.height))}>适应</button>
          <button type="button" onClick={props.onToggleRenderer} title="切换 WebGL2 / Canvas2D 回退">切换渲染</button>
        </div>
      </div>
      <div ref={containerRef} className="preview-viewport">
        <canvas
          key={useWebGL2 ? 'webgl2' : 'canvas2d'}
          ref={canvasRef}
          className="preview-canvas"
          style={{ cursor }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onContextMenu={(e) => e.preventDefault()}
        />
        <div
          className="grid-overlay"
          style={{
            backgroundSize: `${cell}px ${cell}px`,
            backgroundPosition: `${view.offsetX}px ${view.offsetY}px`,
          }}
        />
        <div className="viewport-hint">滚轮缩放 · 空格/中键/抓手平移 · 左键放置 · Shift+左键或右键清除 · {Math.round(view.scale * 100)}%</div>
      </div>
    </section>
  );
}
