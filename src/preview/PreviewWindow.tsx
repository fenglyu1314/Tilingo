import { useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from '../ipc/commands';
import { base64ToBytes, type TilesUpdatedPayload } from '../ipc/events';
import { Atlas, type TileAsset } from '../renderer/atlas';
import type { PreviewScene } from '../renderer/renderer';
import type { EditorTool, Id } from '../types';
import { Icon } from '../ui/icons';
import { PreviewPanel } from './PreviewPanel';

export function PreviewWindow() {
  const atlasRef = useRef(new Atlas());
  const [tiles, setTiles] = useState<TileAsset[]>([]);
  const [selectedTileId, setSelectedTileId] = useState<Id | null>(null);
  const [gridWidth, setGridWidth] = useState('16');
  const [gridHeight, setGridHeight] = useState('16');
  const [cellSize, setCellSize] = useState('32');
  const [cells, setCells] = useState<(Id | null)[]>(Array(16 * 16).fill(null));
  const [tool, setTool] = useState<EditorTool>('brush');
  const [useWebGL2, setUseWebGL2] = useState(true);
  const [renderTick, setRenderTick] = useState(0);
  const [status, setStatus] = useState('等待主窗口发送 Tile 数据');

  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | null = null;
    void listen<TilesUpdatedPayload>('tiles://updated', (event) => {
      const decoded: TileAsset[] = event.payload.tiles.map((t) => ({
        id: t.id, name: t.name, width: t.width, height: t.height, rgba: base64ToBytes(t.rgba),
      }));
      setTiles(decoded);
      setSelectedTileId(event.payload.selectedTileId);
      setStatus(`已同步 ${decoded.length} 个 Tile`);
    }).then((fn) => { unlisten = fn; });
    return () => unlisten?.();
  }, []);

  const gw = Math.max(1, Math.min(128, Number(gridWidth) || 16));
  const gh = Math.max(1, Math.min(128, Number(gridHeight) || 16));
  const cs = Math.max(8, Math.min(128, Number(cellSize) || 32));

  useEffect(() => {
    setCells((prev) => {
      const next = Array<(Id | null)>(gw * gh).fill(null);
      for (let y = 0; y < Math.min(gh, Math.sqrt(prev.length)); y++) {
        for (let x = 0; x < Math.min(gw, Math.sqrt(prev.length)); x++) {
          next[y * gw + x] = prev[y * Math.sqrt(prev.length) + x] ?? null;
        }
      }
      return next;
    });
  }, [gw, gh]);

  const scene: PreviewScene = useMemo(() => {
    atlasRef.current.sync(tiles);
    return { atlas: atlasRef.current, cellSize: cs, gridWidth: gw, gridHeight: gh, cells };
  }, [tiles, cells, gw, gh, cs]);

  function handlePlaceCell(index: number, tileId: Id | null) {
    setCells((prev) => {
      if (prev[index] === tileId) return prev;
      const next = [...prev];
      next[index] = tileId;
      return next;
    });
    setRenderTick((t) => t + 1);
  }

  return (
    <div className="standalone-window">
      <div className="standalone-toolbar">
        <strong>拼接预览</strong>
        <span className="badge">{useWebGL2 ? 'WebGL2' : 'Canvas2D'}</span>
        <span className="option-sep" />
        <button type="button" className={tool === 'hand' ? 'active' : ''} onClick={() => setTool('hand')} title="抓手 (H)"><Icon name="hand" size={14} /></button>
        <button type="button" className={tool === 'brush' ? 'active' : ''} onClick={() => setTool('brush')} title="放置"><Icon name="brush" size={14} /></button>
        <select value={selectedTileId ?? ''} onChange={(e) => setSelectedTileId(e.target.value || null)} title="当前放置的 Tile">
          <option value="">未选择 Tile</option>
          {tiles.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.width}×{t.height})</option>)}
        </select>
        <span className="option-sep" />
        <label className="mini-field">格宽<input type="number" min={1} max={128} value={gridWidth} onChange={(e) => setGridWidth(e.target.value)} /></label>
        <label className="mini-field">格高<input type="number" min={1} max={128} value={gridHeight} onChange={(e) => setGridHeight(e.target.value)} /></label>
        <label className="mini-field">格尺寸<input type="number" min={8} max={128} value={cellSize} onChange={(e) => setCellSize(e.target.value)} /></label>
        <button type="button" onClick={() => setCells(Array(gw * gh).fill(null))}>清空格阵</button>
      </div>
      <PreviewPanel
        scene={scene}
        selectedTileId={selectedTileId}
        tool={tool}
        renderTick={renderTick}
        useWebGL2={useWebGL2}
        onToggleRenderer={() => setUseWebGL2((v) => !v)}
        onPlaceCell={handlePlaceCell}
      />
      <div className="standalone-status">{status} · 左键放置 · Shift/右键清除 · 滚轮缩放 · 空格/抓手平移</div>
    </div>
  );
}
