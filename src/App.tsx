import { useCallback, useEffect, useRef, useState } from 'react';
import { EditorPanel } from './editor/EditorPanel';
import { ToolBar } from './editor/ToolBar';
import { loadDocument, saveDocument } from './ipc/commands';
import {
  cloneDocument,
  cloneTile,
  compositeTile,
  createEmptyLayer,
  createInitialDocument,
  createTile,
  drawLine,
  findLayer,
  getTile,
  isTileReferenced,
} from './model/document';
import { History } from './model/history';
import { deserializeDocument, serializeDocument } from './model/serialize';
import { PreviewPanel } from './preview/PreviewPanel';
import { Atlas } from './renderer/atlas';
import {
  type Document,
  type EditorMode,
  type EditorTool,
  type LayerId,
  type RGBA,
  type TileId,
} from './types';

export default function App() {
  const [doc, setDoc] = useState<Document>(() => createInitialDocument());
  const [mode, setMode] = useState<EditorMode>('select');
  const [editingTileId, setEditingTileId] = useState<TileId | null>(null);
  const [tool, setTool] = useState<EditorTool>('brush');
  const [color, setColor] = useState<RGBA>([240, 220, 130, 255]);
  const [activeTileId, setActiveTileId] = useState<TileId | null>(() => doc.tileLayer.tiles[0]?.id ?? null);
  const [activeLayerId, setActiveLayerId] = useState<LayerId | null>(() => doc.tileLayer.tiles[0]?.layers[0]?.id ?? null);
  const [selectedTileId, setSelectedTileId] = useState<TileId | null>(() => doc.tileLayer.tiles[0]?.id ?? null);
  const [renderTick, setRenderTick] = useState(0);
  const [useWebGL2, setUseWebGL2] = useState(true);
  const [savePath, setSavePath] = useState('tilingo-project.json');
  const [status, setStatus] = useState('就绪');

  const historyRef = useRef(new History<Document>(100));
  const atlasRef = useRef(new Atlas());
  const [, forceHistoryState] = useState(0);
  const refreshHistory = () => forceHistoryState((v) => v + 1);

  const docRef = useRef(doc);
  docRef.current = doc;
  const colorRef = useRef(color);
  colorRef.current = color;
  const toolRef = useRef(tool);
  toolRef.current = tool;
  const historyStateRef = useRef({ canUndo: false, canRedo: false });
  historyStateRef.current = { canUndo: historyRef.current.canUndo, canRedo: historyRef.current.canRedo };

  const activeTile = getTile(doc, activeTileId);
  const layerTile = getTile(doc, editingTileId ?? activeTileId) ?? activeTile;
  const activeCanvas = activeTile ? compositeTile(activeTile) : null;

  const markDirty = useCallback((ids: TileId[] | 'all' | 'none') => {
    if (ids === 'all') {
      for (const tile of docRef.current.tileLayer.tiles) atlasRef.current.markDirty(tile.id);
    } else if (ids !== 'none') {
      for (const id of ids) atlasRef.current.markDirty(id);
    }
  }, []);

  const commit = useCallback((next: Document, dirty: TileId[] | 'all' | 'none' = 'all') => {
    historyRef.current.push(docRef.current);
    markDirty(dirty);
    docRef.current = next;
    setDoc(next);
    setRenderTick((t) => t + 1);
    refreshHistory();
  }, [markDirty]);

  const selectTile = useCallback((id: TileId) => {
    setActiveTileId(id);
    setSelectedTileId(id);
    const tile = getTile(docRef.current, id);
    setActiveLayerId(tile?.layers[tile.layers.length - 1]?.id ?? null);
  }, []);

  const enterEdit = useCallback((id: TileId) => {
    selectTile(id);
    setEditingTileId(id);
    setMode('edit');
  }, [selectTile]);

  const exitEdit = useCallback(() => {
    setEditingTileId(null);
    setMode('select');
  }, []);

  const handleNewTile = () => {
    const tile = createTile(`瓦片 ${doc.tileLayer.tiles.length + 1}`, 30 + (doc.tileLayer.tiles.length % 6) * 70, 110);
    commit({ ...doc, tileLayer: { tiles: [...doc.tileLayer.tiles, tile] } }, [tile.id]);
    selectTile(tile.id);
    setStatus(`已创建 ${tile.name}`);
  };

  const handleCloneTile = () => {
    if (!activeTile) return;
    const copy = cloneTile(activeTile);
    commit({ ...doc, tileLayer: { tiles: [...doc.tileLayer.tiles, copy] } }, [copy.id]);
    selectTile(copy.id);
    setStatus(`已复制为 ${copy.name}（新 ID）`);
  };

  const handleDeleteTile = () => {
    if (!activeTile) return;
    if (isTileReferenced(doc, activeTile.id)) {
      setStatus('该 Tile 仍被预览格阵引用，禁止删除（未决项：禁止删除或置空引用）');
      return;
    }
    const remaining = doc.tileLayer.tiles.filter((t) => t.id !== activeTile.id);
    commit({ ...doc, tileLayer: { tiles: remaining } }, 'none');
    if (editingTileId === activeTile.id) exitEdit();
    const next = remaining[0] ?? null;
    if (next) selectTile(next.id);
    else {
      setActiveTileId(null);
      setSelectedTileId(null);
      setActiveLayerId(null);
    }
    setStatus('已删除 Tile');
  };

  const handleMoveTileStart = () => {
    historyRef.current.push(cloneDocument(docRef.current));
    refreshHistory();
  };

  const handleMoveTile = (id: TileId, x: number, y: number) => {
    const tile = getTile(docRef.current, id);
    if (!tile) return;
    tile.x = x;
    tile.y = y;
    setRenderTick((t) => t + 1);
  };

  const handleMoveTileEnd = () => {
    setDoc({ ...docRef.current, tileLayer: { tiles: [...docRef.current.tileLayer.tiles] } });
  };

  const handleStrokeStart = () => {
    historyRef.current.push(cloneDocument(docRef.current));
    refreshHistory();
  };

  const handleStrokeMove = (tileId: TileId, layerId: LayerId, x: number, y: number) => {
    const tile = getTile(docRef.current, tileId);
    const layer = tile ? findLayer(tile, layerId) : undefined;
    if (!layer) return;
    drawLine(layer, x, y, x, y, colorRef.current, toolRef.current === 'eraser');
    atlasRef.current.markDirty(tileId);
    setRenderTick((t) => t + 1);
  };

  const handleStrokeEnd = () => {
    setDoc({ ...docRef.current, tileLayer: { tiles: [...docRef.current.tileLayer.tiles] } });
  };

  const handleLayerChange = (mutate: (tile: Document['tileLayer']['tiles'][number]) => void) => {
    if (!layerTile) return;
    const nextDoc = cloneDocument(docRef.current);
    const tile = getTile(nextDoc, layerTile.id);
    if (!tile) return;
    mutate(tile);
    commit(nextDoc, [tile.id]);
    setActiveLayerId(tile.layers[tile.layers.length - 1]?.id ?? null);
  };

  const handleUndo = () => {
    const previous = historyRef.current.undo(docRef.current);
    if (!previous) return;
    docRef.current = previous;
    markDirty('all');
    setDoc(previous);
    setRenderTick((t) => t + 1);
    refreshHistory();
    setStatus('已撤销');
  };

  const handleRedo = () => {
    const next = historyRef.current.redo(docRef.current);
    if (!next) return;
    docRef.current = next;
    markDirty('all');
    setDoc(next);
    setRenderTick((t) => t + 1);
    refreshHistory();
    setStatus('已重做');
  };

  const handlePlaceCell = (index: number, tileId: TileId | null) => {
    if (doc.grid[index]?.tileId === tileId) return;
    const grid = doc.grid.map((cell, i) => (i === index ? { tileId } : cell));
    commit({ ...doc, grid }, 'none');
  };

  const handleSave = async () => {
    try {
      await saveDocument(savePath, serializeDocument(docRef.current));
      setStatus(`已保存到 ${savePath}`);
    } catch (e) {
      setStatus(`保存失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const handleLoad = async () => {
    try {
      const content = await loadDocument(savePath);
      const loaded = deserializeDocument(content);
      historyRef.current.clear();
      docRef.current = loaded;
      markDirty('all');
      setDoc(loaded);
      setRenderTick((t) => t + 1);
      refreshHistory();
      exitEdit();
      const first = loaded.tileLayer.tiles[0] ?? null;
      if (first) selectTile(first.id);
      else {
        setActiveTileId(null);
        setSelectedTileId(null);
        setActiveLayerId(null);
      }
      setStatus(`已加载 ${savePath}`);
    } catch (e) {
      setStatus(`加载失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      const ctrl = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (ctrl && key === 'z') { e.preventDefault(); handleUndo(); }
      else if (ctrl && key === 'y') { e.preventDefault(); handleRedo(); }
      else if (ctrl && key === 'd') { e.preventDefault(); handleCloneTile(); }
      else if (!ctrl && key === 'h') setTool('hand');
      else if (!ctrl && key === 'b') setTool('brush');
      else if (!ctrl && key === 'e') setTool('eraser');
      else if (!ctrl && key === 'i') setTool('picker');
      else if (e.key === 'Escape') exitEdit();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  return (
    <div className="app">
      <header className="menu-bar">
        <div className="brand">Tilingo <span>原型</span></div>
        <div className="menu-group">
          <button type="button" onClick={handleNewTile}>+ 新建 Tile</button>
          <button type="button" disabled={!activeTile} onClick={handleCloneTile}>复制</button>
          <button type="button" disabled={!activeTile} onClick={handleDeleteTile}>删除</button>
        </div>
        <div className="menu-group">
          <button type="button" disabled={!historyStateRef.current.canUndo} onClick={handleUndo}>撤销</button>
          <button type="button" disabled={!historyStateRef.current.canRedo} onClick={handleRedo}>重做</button>
        </div>
        <div className="menu-group save-group">
          <input value={savePath} onChange={(e) => setSavePath(e.target.value)} title="保存路径" />
          <button type="button" onClick={handleSave}>保存</button>
          <button type="button" onClick={handleLoad}>加载</button>
        </div>
      </header>

      <main className="main-layout">
        <ToolBar tool={tool} color={color} onSelectTool={setTool} onPickColor={setColor} />
        <EditorPanel
          doc={doc}
          mode={mode}
          tool={tool}
          color={color}
          activeTileId={activeTileId}
          editingTileId={editingTileId}
          activeLayerId={activeLayerId}
          renderTick={renderTick}
          onSelectTile={selectTile}
          onEnterEdit={enterEdit}
          onExitEdit={exitEdit}
          onMoveTileStart={handleMoveTileStart}
          onMoveTile={handleMoveTile}
          onMoveTileEnd={handleMoveTileEnd}
          onStrokeStart={handleStrokeStart}
          onStrokeMove={handleStrokeMove}
          onStrokeEnd={handleStrokeEnd}
          onPickColor={setColor}
          onStatus={setStatus}
        />
        <aside className="right-column">
          <div className="panel layer-panel">
            <div className="panel-header">
              <h2>图层 · {layerTile?.name ?? '无 Tile'}</h2>
              <button type="button" onClick={propsAddLayer} disabled={!layerTile}>+ 新建</button>
            </div>
            <div className="layer-list">
              {layerTile ? [...layerTile.layers].reverse().map((layer) => (
                <div
                  key={layer.id}
                  className={`layer-row ${layer.id === activeLayerId ? 'selected' : ''}`}
                  onClick={() => setActiveLayerId(layer.id)}
                >
                  <input
                    type="checkbox"
                    checked={layer.visible}
                    onChange={() => propsToggleLayer(layer.id)}
                    onClick={(e) => e.stopPropagation()}
                    title="显示/隐藏"
                  />
                  <span className="layer-name">{layer.name}</span>
                  <span className="layer-ops">
                    <button type="button" title="上移" onClick={(e) => { e.stopPropagation(); propsMoveLayer(layer.id, 1); }}>↑</button>
                    <button type="button" title="下移" onClick={(e) => { e.stopPropagation(); propsMoveLayer(layer.id, -1); }}>↓</button>
                    <button type="button" title="删除" disabled={layerTile.layers.length <= 1} onClick={(e) => { e.stopPropagation(); propsDeleteLayer(layer.id); }}>×</button>
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={layer.opacity}
                    onChange={(e) => propsOpacity(layer.id, Number(e.target.value))}
                    onClick={(e) => e.stopPropagation()}
                    title="不透明度"
                  />
                </div>
              )) : <div className="empty-hint">未选择 Tile</div>}
            </div>
          </div>

          <div className="panel tile-list-panel">
            <div className="panel-header"><h2>Tile 列表</h2><span className="hint">{doc.tileLayer.tiles.length} 个</span></div>
            <div className="tile-list">
              {doc.tileLayer.tiles.map((tile) => (
                <button
                  key={tile.id}
                  type="button"
                  className={`tile-chip ${tile.id === activeTileId ? 'selected' : ''} ${tile.id === editingTileId ? 'editing' : ''}`}
                  onClick={() => (mode === 'edit' ? enterEdit(tile.id) : selectTile(tile.id))}
                  onDoubleClick={() => enterEdit(tile.id)}
                  title={`${tile.name} (${tile.id.slice(0, 8)})`}
                >
                  {tile.name}
                </button>
              ))}
            </div>
          </div>

          <PreviewPanel
            doc={doc}
            atlas={atlasRef.current}
            selectedTileId={selectedTileId}
            tool={tool}
            renderTick={renderTick}
            useWebGL2={useWebGL2}
            onToggleRenderer={() => {
              setUseWebGL2((v) => !v);
              markDirty('all');
              setStatus(useWebGL2 ? '已切换到 Canvas2D 回退' : '已切换到 WebGL2');
            }}
            onPlaceCell={handlePlaceCell}
          />

          <div className="panel info-panel">
            <div className="panel-header"><h2>当前 Tile</h2><span className="badge">{activeTile?.id.slice(0, 8) ?? '—'}</span></div>
            {activeCanvas && activeTile ? (
              <div className="tile-preview-row">
                <canvas
                  ref={(node) => {
                    if (!node) return;
                    node.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(activeCanvas), 32, 32), 0, 0);
                  }}
                  width={32}
                  height={32}
                  className="tile-thumb"
                />
                <div>
                  <div><strong>{activeTile.name}</strong></div>
                  <div className="hint">图层数：{activeTile.layers.length} · ID：{activeTile.id}</div>
                </div>
              </div>
            ) : <div className="hint">未选择 Tile</div>}
          </div>
        </aside>
      </main>
      <footer className="statusbar">{status} · Tile 实例：{doc.tileLayer.tiles.length} · 已放置格：{doc.grid.filter((c) => c.tileId).length} · 模式：{mode === 'edit' ? '原地编辑' : '选择/移动'}</footer>
    </div>
  );

  function propsAddLayer() {
    handleLayerChange((tile) => tile.layers.push(createEmptyLayer(`图层 ${tile.layers.length + 1}`)));
  }
  function propsDeleteLayer(layerId: LayerId) {
    handleLayerChange((tile) => {
      if (tile.layers.length > 1) tile.layers = tile.layers.filter((l) => l.id !== layerId);
    });
  }
  function propsToggleLayer(layerId: LayerId) {
    handleLayerChange((tile) => {
      const layer = findLayer(tile, layerId);
      if (layer) layer.visible = !layer.visible;
    });
  }
  function propsMoveLayer(layerId: LayerId, delta: number) {
    handleLayerChange((tile) => {
      const index = tile.layers.findIndex((l) => l.id === layerId);
      const target = index + delta;
      if (index < 0 || target < 0 || target >= tile.layers.length) return;
      const [layer] = tile.layers.splice(index, 1);
      tile.layers.splice(target, 0, layer);
    });
  }
  function propsOpacity(layerId: LayerId, opacity: number) {
    handleLayerChange((tile) => {
      const layer = findLayer(tile, layerId);
      if (layer) layer.opacity = opacity;
    });
  }
}
