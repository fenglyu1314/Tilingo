import { useEffect, useRef, useState } from 'react';
import { fitView, zoomAt } from '../editor/view';
import { createPreviewRenderer, type PreviewRenderer, type PreviewScene } from '../renderer/renderer';
import type { EditorTool, Id, ViewTransform } from '../types';

export interface PreviewPanelProps {
  scene: PreviewScene;
  selectedTileId: Id | null;
  tool: EditorTool;
  renderTick: number;
  useWebGL2: boolean;
  onToggleRenderer: () => void;
  onPlaceCell: (index: number, tileId: Id | null) => void;
  compact?: boolean;
}

function isInput(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName);
}

export function PreviewPanel(props: PreviewPanelProps) {
  const { scene, tool, renderTick, useWebGL2 } = props;
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<PreviewRenderer | null>(null);
  const panRef = useRef<{ startX: number; startY: number; originX: number; originY: number } | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  const [size, setSize] = useState({ width: 420, height: 380 });
  const [view, setView] = useState<ViewTransform>({ scale: 1, offsetX: 0, offsetY: 0 });
  const [spaceHeld, setSpaceHeld] = useState(false);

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
    return () => { renderer.dispose(); rendererRef.current = null; };
  }, [useWebGL2]);

  useEffect(() => {
    rendererRef.current?.render(scene, view);
  }, [scene, view, size, renderTick, useWebGL2]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const renderer = rendererRef.current;
    if (renderer) renderer.resize(size.width, size.height, window.devicePixelRatio || 1);
    renderer?.render(scene, view);
  }, [size, useWebGL2]);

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
      if (e.code === 'Space' && !isInput(e.target)) { e.preventDefault(); setSpaceHeld(true); }
    };
    const up = (e: KeyboardEvent) => { if (e.code === 'Space') setSpaceHeld(false); };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); };
  }, []);

  function localPoint(e: React.PointerEvent<HTMLCanvasElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    return { sx: e.clientX - rect.left, sy: e.clientY - rect.top };
  }

  function handlePointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    const { sx, sy } = localPoint(e);
    if (e.button === 1 || tool === 'hand' || spaceHeld || e.button === 2) {
      panRef.current = { startX: sx, startY: sy, originX: view.offsetX, originY: view.offsetY };
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
      return;
    }
    if (e.button !== 0) return;
    const cell = scene.cellSize * view.scale;
    const gx = Math.floor((sx - view.offsetX) / cell);
    const gy = Math.floor((sy - view.offsetY) / cell);
    if (gx < 0 || gy < 0 || gx >= scene.gridWidth || gy >= scene.gridHeight) return;
    propsRef.current.onPlaceCell(gy * scene.gridWidth + gx, e.shiftKey ? null : propsRef.current.selectedTileId);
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

  const cell = scene.cellSize * view.scale;
  const cursor = spaceHeld || tool === 'hand' ? 'grab' : 'cell';
  const fit = () => setView(fitView(scene.gridWidth * scene.cellSize, size.width, size.height));

  return (
    <section className={`preview-panel ${props.compact ? 'compact' : ''}`}>
      {!props.compact && (
        <div className="panel-header">
          <h2>拼接预览</h2>
          <div className="preview-controls">
            <span className="badge">{useWebGL2 ? 'WebGL2' : 'Canvas2D'}</span>
            <button type="button" onClick={fit}>适应</button>
            <button type="button" onClick={props.onToggleRenderer}>切换渲染</button>
          </div>
        </div>
      )}
      <div ref={containerRef} className="preview-viewport checkerboard">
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
        <div className="grid-overlay" style={{ backgroundSize: `${cell}px ${cell}px`, backgroundPosition: `${view.offsetX}px ${view.offsetY}px` }} />
        <div className="viewport-hint">滚轮缩放 · 空格/中键平移 · 左键放置 · Shift/右键清除</div>
      </div>
    </section>
  );
}
