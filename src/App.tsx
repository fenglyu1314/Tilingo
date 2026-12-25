import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { EditorPanel, type HoverInfo, type StrokeTarget, type ViewCommand } from './editor/EditorPanel';
import { isTauri, loadDocument, saveDocument } from './ipc/commands';
import {
  bytesToBase64,
  emitTileOpen,
  emitTilesUpdated,
  openPreviewWindow,
  openTileEditorWindow,
  type SerializedTileAsset,
} from './ipc/events';
import {
  closePanelWindow,
  emitPanelSync,
  openPanelWindow,
  PANEL_TITLES,
  type PanelAction,
  type PanelId,
  type PanelSyncPayload,
} from './ipc/panels';
import {
  allTiles,
  cloneDocument,
  cloneTileInstance,
  compositeCanvas,
  compositeCanvasDocument,
  createEmptyDocument,
  createPixelLayer,
  createTileInstance,
  createTileLayer,
  drawLine,
  findCanvasLayerById,
  findFirstTileLayer,
  findLayerById,
  getTileById,
} from './model/document';
import { History } from './model/history';
import { deserializeDocument, serializeDocument } from './model/serialize';
import { type BrushShape, type CanvasDocument, type EditorTool, type Id, type PixelLayer, type RGBA, type ViewTransform } from './types';
import { ContextMenu, ModalDialog, type ContextMenuItem } from './ui/Dialogs';
import { DockPanel } from './ui/DockPanel';
import { MenuBar, type MenuGroup } from './ui/MenuBar';
import { LayerPanel, PalettePanel, TileSetPanel } from './ui/Panels';
import { StatusBar } from './ui/StatusBar';
import { ToolOptionsBar } from './ui/ToolOptionsBar';
import { ToolRail } from './ui/ToolRail';

export default function App() {
  const [documents, setDocuments] = useState<CanvasDocument[]>([]);
  const [activeDocId, setActiveDocId] = useState<Id | null>(null);
  const [tool, setTool] = useState<EditorTool>('brush');
  const [brushSize, setBrushSize] = useState(1);
  const [brushShape, setBrushShape] = useState<BrushShape>('circle');
  const [tempSelect, setTempSelect] = useState(false);
  const [foreground, setForeground] = useState<RGBA>([240, 220, 130, 255]);
  const [background, setBackground] = useState<RGBA>([29, 43, 83, 255]);
  const [activeLayerId, setActiveLayerId] = useState<Id | null>(null);
  const [activeTileId, setActiveTileId] = useState<Id | null>(null);
  const [activeTileLayerId, setActiveTileLayerId] = useState<Id | null>(null);
  const [renderTick, setRenderTick] = useState(0);
  const [status, setStatus] = useState('就绪');
  const [editorView, setEditorView] = useState<ViewTransform>({ scale: 2, offsetX: 80, offsetY: 80 });
  const [hoverInfo, setHoverInfo] = useState<HoverInfo>({ worldX: null, worldY: null, pixelX: null, pixelY: null });
  const [viewCommand, setViewCommand] = useState<ViewCommand | undefined>(undefined);
  const [dialog, setDialog] = useState<'new-canvas' | 'new-tile' | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; tileId: Id } | null>(null);
  const [dockWidth, setDockWidth] = useState(300);
  const [detachedPanels, setDetachedPanels] = useState<PanelId[]>([]);

  const [newCanvasName, setNewCanvasName] = useState('未命名画布');
  const [newCanvasWidth, setNewCanvasWidth] = useState('512');
  const [newCanvasHeight, setNewCanvasHeight] = useState('512');
  const [newCanvasGrid, setNewCanvasGrid] = useState('32');
  const [newCanvasBg, setNewCanvasBg] = useState<RGBA>([255, 255, 255, 255]);
  const [newTileName, setNewTileName] = useState('新瓦片');
  const [newTileWidth, setNewTileWidth] = useState('32');
  const [newTileHeight, setNewTileHeight] = useState('32');
  const [newTileBg, setNewTileBg] = useState<RGBA>([128, 144, 168, 255]);
  const [dialogError, setDialogError] = useState('');

  const commandSeq = useRef(0);
  const historyRef = useRef(new History<CanvasDocument>(100));
  const [, forceHistoryState] = useState(0);
  const refreshHistory = () => forceHistoryState((v) => v + 1);

  const doc = documents.find((d) => d.id === activeDocId) ?? null;
  const docRef = useRef(doc);
  docRef.current = doc;
  const documentsRef = useRef(documents);
  documentsRef.current = documents;
  const foregroundRef = useRef(foreground);
  foregroundRef.current = foreground;
  const toolRef = useRef(tool);
  toolRef.current = tool;
  const brushSizeRef = useRef(brushSize);
  brushSizeRef.current = brushSize;
  const brushShapeRef = useRef(brushShape);
  brushShapeRef.current = brushShape;
  const historyStateRef = useRef({ canUndo: false, canRedo: false });
  historyStateRef.current = { canUndo: historyRef.current.canUndo, canRedo: historyRef.current.canRedo };

  const activeLayer = doc ? findCanvasLayerById(doc.layers, activeLayerId) : undefined;
  const activeTile = doc ? getTileById(doc, activeTileId) : undefined;

  const sendViewCommand = useCallback((kind: ViewCommand['kind']) => {
    commandSeq.current += 1;
    setViewCommand({ kind, seq: commandSeq.current });
  }, []);

  const commit = useCallback((next: CanvasDocument) => {
    historyRef.current.push(docRef.current!);
    setDocuments((prev) => prev.map((d) => (d.id === next.id ? next : d)));
    docRef.current = next;
    setRenderTick((t) => t + 1);
    refreshHistory();
  }, []);

  const broadcastTiles = useCallback((target: CanvasDocument | null, tileId: Id | null = null) => {
    if (!target) return;
    const assets: SerializedTileAsset[] = allTiles(target).map((t) => ({
      id: t.id,
      name: t.name,
      width: t.width,
      height: t.height,
      rgba: bytesToBase64(compositeCanvas(t)),
    }));
    void emitTilesUpdated({ tiles: assets, selectedTileId: tileId });
  }, []);

  const selectTile = useCallback((id: Id | null) => {
    setActiveTileId(id);
    const target = id && docRef.current ? getTileById(docRef.current, id) : undefined;
    if (target) setActiveTileLayerId(target.layers[target.layers.length - 1]?.id ?? null);
  }, []);

  // 接收独立编辑窗口回传的像素增量
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | null = null;
    void listen<{ tileId: Id; layerId: Id; x: number; y: number; color: RGBA; erase: boolean; size: number; shape: BrushShape }>(
      'tile://stroke',
      (event) => {
        const current = docRef.current;
        if (!current) return;
        const next = cloneDocument(current);
        const tile = getTileById(next, event.payload.tileId);
        const layer = tile ? findLayerById(tile.layers, event.payload.layerId) : undefined;
        if (!layer) return;
        drawLine(layer, event.payload.x, event.payload.y, event.payload.x, event.payload.y, event.payload.color, event.payload.erase, event.payload.size, event.payload.shape);
        setDocuments((prev) => prev.map((d) => (d.id === next.id ? next : d)));
        docRef.current = next;
        setRenderTick((t) => t + 1);
        broadcastTiles(next, event.payload.tileId);
      },
    ).then((fn) => { unlisten = fn; });
    return () => unlisten?.();
  }, [broadcastTiles]);

  function handleCreateCanvas() {
    const w = Number(newCanvasWidth);
    const h = Number(newCanvasHeight);
    const g = Number(newCanvasGrid);
    if (!Number.isInteger(w) || w < 1 || w > 8192 || !Number.isInteger(h) || h < 1 || h > 8192) {
      setDialogError('宽高需为 1–8192 的整数像素');
      return;
    }
    if (!Number.isInteger(g) || g < 0 || g > 512) {
      setDialogError('网格辅助线需为 0–512 的整数像素（0 表示关闭）');
      return;
    }
    const created = createEmptyDocument(newCanvasName.trim() || '未命名画布', w, h, g, newCanvasBg);
    created.showGrid = g > 0;
    setDocuments((prev) => [...prev, created]);
    setActiveDocId(created.id);
    setActiveLayerId(created.layers[created.layers.length - 1]?.id ?? null);
    setActiveTileId(null);
    setActiveTileLayerId(null);
    historyRef.current.clear();
    refreshHistory();
    setDialog(null);
    setDialogError('');
    setStatus(`已创建画布 ${created.name} (${w}×${h})`);
    broadcastTiles(created);
  }

  function handleCloseCanvas(id: Id) {
    const remaining = documents.filter((d) => d.id !== id);
    setDocuments(remaining);
    if (activeDocId === id) {
      const next = remaining[remaining.length - 1] ?? null;
      setActiveDocId(next?.id ?? null);
      setActiveLayerId(next?.layers[next.layers.length - 1]?.id ?? null);
      setActiveTileId(null);
        historyRef.current.clear();
      refreshHistory();
    }
    setStatus('已关闭画布');
  }

  function handleCreateTile() {
    if (!doc) return;
    const w = Number(newTileWidth);
    const h = Number(newTileHeight);
    if (!Number.isInteger(w) || w < 1 || w > 1024 || !Number.isInteger(h) || h < 1 || h > 1024) {
      setDialogError('Tile 宽高需为 1–1024 的整数像素');
      return;
    }
    const next = cloneDocument(doc);
    let layer = findFirstTileLayer(next);
    if (!layer) {
      layer = createTileLayer();
      next.layers.push(layer);
    }
    const tile = createTileInstance(w, h, newTileName.trim() || '新瓦片', 8, 8, doc.gridSize, newTileBg);
    layer.tiles.push(tile); // 默认按创建顺序
    commit(next);
    setActiveLayerId(layer.id);
    setActiveTileId(tile.id);
    setActiveTileLayerId(tile.layers[0]?.id ?? null);
    setDialog(null);
    setDialogError('');
    setStatus(`已创建 ${tile.name} (${w}×${h})`);
    broadcastTiles(next, tile.id);
  }

  function handleCloneTile() {
    if (!doc || !activeTile) return;
    const next = cloneDocument(doc);
    const layer = next.layers.find((l) => l.type === 'tile' && l.tiles.some((t) => t.id === activeTile.id));
    if (!layer || layer.type !== 'tile') return;
    const copy = cloneTileInstance(activeTile);
    copy.name = `${activeTile.name} 副本`;
    copy.x += 8;
    copy.y += 8;
    layer.tiles.push(copy);
    commit(next);
    setActiveTileId(copy.id);
    setActiveTileLayerId(copy.layers[copy.layers.length - 1]?.id ?? null);
    setStatus(`已复制为 ${copy.name}（新 ID）`);
    broadcastTiles(next, copy.id);
  }

  function handleDeleteTile() {
    if (!doc || !activeTile) return;
    const next = cloneDocument(doc);
    for (const layer of next.layers) {
      if (layer.type === 'tile') layer.tiles = layer.tiles.filter((t) => t.id !== activeTile.id);
    }
    commit(next);
    setActiveTileId(null);
    setStatus('已删除 Tile');
    broadcastTiles(next);
  }

  function handleOpenTileEditor(tileId: Id) {
    const tile = doc ? getTileById(doc, tileId) : undefined;
    if (!tile) return;
    void openTileEditorWindow(tile.name);
    void emitTileOpen({
      tile: {
        id: tile.id,
        name: tile.name,
        width: tile.width,
        height: tile.height,
        rgba: bytesToBase64(compositeCanvas(tile)),
        gridSize: tile.gridSize,
        showGrid: tile.showGrid,
        layers: tile.layers.map((l) => ({
          id: l.id, name: l.name, visible: l.visible, opacity: l.opacity,
          width: l.width, height: l.height, rgba: bytesToBase64(l.rgba),
        })),
      },
      tileLayerId: activeTileLayerId ?? tile.layers[tile.layers.length - 1]?.id ?? '',
    });
    setStatus(`已打开独立编辑窗口：${tile.name}`);
  }

  function handleOpenPreview() {
    void openPreviewWindow();
    broadcastTiles(doc, activeTileId);
    setStatus('已打开独立预览窗口');
  }

  function handleLayerChange(mutate: (next: CanvasDocument) => void) {
    if (!doc) return;
    const next = cloneDocument(doc);
    mutate(next);
    commit(next);
    setActiveLayerId(next.layers[next.layers.length - 1]?.id ?? null);
    broadcastTiles(next, activeTileId);
  }

  const handleAddPixelLayer = () => handleLayerChange((d) => d.layers.push(createPixelLayer(d.width, d.height, `图层 ${d.layers.length + 1}`)));
  const handleAddTileLayer = () => handleLayerChange((d) => d.layers.push(createTileLayer(`Tile 图层 ${d.layers.filter((l) => l.type === 'tile').length + 1}`)));
  const handleDeleteLayer = (id: Id) => handleLayerChange((d) => { if (d.layers.length > 1) d.layers = d.layers.filter((l) => l.id !== id); });
  const handleToggleLayer = (id: Id) => handleLayerChange((d) => { const l = findCanvasLayerById(d.layers, id); if (l) l.visible = !l.visible; });
  const handleMoveLayer = (id: Id, delta: number) => handleLayerChange((d) => {
    const index = d.layers.findIndex((l) => l.id === id);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= d.layers.length) return;
    const [layer] = d.layers.splice(index, 1);
    d.layers.splice(target, 0, layer);
  });
  const handleOpacity = (id: Id, opacity: number) => handleLayerChange((d) => { const l = findCanvasLayerById(d.layers, id); if (l) l.opacity = opacity; });

  const buildPanelSync = useCallback((panel: PanelId): PanelSyncPayload => {
    const current = docRef.current;
    return {
      panel,
      layers: (current?.layers ?? []).map((l) => ({
        id: l.id, name: l.name, type: l.type, visible: l.visible, opacity: l.opacity,
        rgbaBase64: l.type === 'pixel' ? bytesToBase64(l.rgba) : undefined,
        width: l.type === 'pixel' ? l.width : undefined,
        height: l.type === 'pixel' ? l.height : undefined,
        tileCount: l.type === 'tile' ? l.tiles.length : undefined,
        active: l.id === activeLayerId,
      })),
      activeLayerId,
      tiles: current ? allTiles(current).map((t) => ({
        id: t.id, name: t.name, width: t.width, height: t.height,
        rgbaBase64: bytesToBase64(compositeCanvas(t)), active: t.id === activeTileId,
      })) : [],
      activeTileId,
      foreground,
      background,
    };
  }, [activeLayerId, activeTileId, foreground, background]);

  const handleDetachPanel = (panel: PanelId) => {
    setDetachedPanels((prev) => (prev.includes(panel) ? prev : [...prev, panel]));
    void openPanelWindow(panel);
    setTimeout(() => void emitPanelSync(panel, buildPanelSync(panel)), 400);
    setStatus(`${PANEL_TITLES[panel]}已脱离为独立窗口`);
  };

  const handleDockPanel = (panel: PanelId) => {
    setDetachedPanels((prev) => prev.filter((p) => p !== panel));
    void closePanelWindow(panel);
    setStatus(`${PANEL_TITLES[panel]}已停靠回主窗口`);
  };

  const splitterRef = useRef<{ startX: number; startWidth: number } | null>(null);
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (!splitterRef.current) return;
      const next = splitterRef.current.startWidth + (splitterRef.current.startX - e.clientX);
      setDockWidth(Math.max(220, Math.min(560, next)));
    };
    const onUp = () => { splitterRef.current = null; };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); };
  }, []);

  function handleMoveTileStart() {
    if (!doc) return;
    historyRef.current.push(cloneDocument(doc));
    refreshHistory();
  }

  function handleMoveTile(tileId: Id, x: number, y: number) {
    if (!doc) return;
    const tile = getTileById(doc, tileId);
    if (!tile) return;
    tile.x = x;
    tile.y = y;
    setRenderTick((t) => t + 1);
  }

  function handleMoveTileEnd() {
    if (!doc) return;
    setDocuments((prev) => prev.map((d) => (d.id === doc.id ? { ...doc, layers: [...doc.layers] } : d)));
    broadcastTiles(doc, activeTileId);
  }

  function handleStrokeStart() {
    if (!doc) return;
    historyRef.current.push(cloneDocument(doc));
    refreshHistory();
  }

  function handleStrokeMove(target: StrokeTarget, x: number, y: number) {
    if (!doc) return;
    const layer: PixelLayer | undefined = target.kind === 'tile'
      ? findLayerById(getTileById(doc, target.tileId)?.layers ?? [], target.layerId)
      : doc.layers.find((l): l is PixelLayer => l.id === target.layerId && l.type === 'pixel');
    if (!layer) return;
    drawLine(layer, x, y, x, y, foregroundRef.current, toolRef.current === 'eraser', brushSizeRef.current, brushShapeRef.current);
    setRenderTick((t) => t + 1);
  }

  function handleStrokeEnd() {
    if (!doc) return;
    setDocuments((prev) => prev.map((d) => (d.id === doc.id ? { ...doc, layers: [...doc.layers] } : d)));
    broadcastTiles(doc, activeTileId);
  }

  function handleUndo() {
    if (!doc) return;
    const previous = historyRef.current.undo(doc);
    if (!previous) return;
    setDocuments((prev) => prev.map((d) => (d.id === previous.id ? previous : d)));
    docRef.current = previous;
    setRenderTick((t) => t + 1);
    refreshHistory();
    broadcastTiles(previous, activeTileId);
    setStatus('已撤销');
  }

  function handleRedo() {
    if (!doc) return;
    const next = historyRef.current.redo(doc);
    if (!next) return;
    setDocuments((prev) => prev.map((d) => (d.id === next.id ? next : d)));
    docRef.current = next;
    setRenderTick((t) => t + 1);
    refreshHistory();
    broadcastTiles(next, activeTileId);
    setStatus('已重做');
  }

  async function handleSave() {
    if (!doc) return;
    try {
      await saveDocument(doc.savePath, serializeDocument(doc));
      setStatus(`已保存 ${doc.savePath}`);
    } catch (e) {
      setStatus(`保存失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async function handleLoad() {
    if (!doc) return;
    try {
      const json = await loadDocument(doc.savePath);
      const loaded = deserializeDocument(json);
      loaded.id = doc.id;
      historyRef.current.clear();
      setDocuments((prev) => prev.map((d) => (d.id === loaded.id ? loaded : d)));
      docRef.current = loaded;
      setActiveLayerId(loaded.layers[loaded.layers.length - 1]?.id ?? null);
      setActiveTileId(null);
        setRenderTick((t) => t + 1);
      refreshHistory();
      broadcastTiles(loaded);
      setStatus(`已加载 ${doc.savePath}`);
    } catch (e) {
      setStatus(`加载失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async function handleExportPng() {
    if (!doc) return;
    const pixels = compositeCanvasDocument(doc);
    const canvas = document.createElement('canvas');
    canvas.width = doc.width;
    canvas.height = doc.height;
    canvas.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(pixels), doc.width, doc.height), 0, 0);
    const dataUrl = canvas.toDataURL('image/png');
    const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    const path = doc.savePath.replace(/\.json$/, '') + '.png';
    try {
      await invoke('save_document', { path, content: base64 });
      setStatus(`已按画布尺寸导出 PNG：${path}`);
    } catch {
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = path.split(/[\\/]/).pop() || 'canvas.png';
      a.click();
      setStatus('已按画布尺寸导出 PNG');
    }
  }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey) setTempSelect(true);
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      const ctrl = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (ctrl && key === 'z') { e.preventDefault(); handleUndo(); }
      else if (ctrl && key === 'y') { e.preventDefault(); handleRedo(); }
      else if (ctrl && key === 's') { e.preventDefault(); void handleSave(); }
      else if (ctrl && key === 'd') { e.preventDefault(); handleCloneTile(); }
      else if (!ctrl && key === 'v') setTool('select');
      else if (!ctrl && key === 'h') setTool('hand');
      else if (!ctrl && key === 'b') setTool('brush');
      else if (!ctrl && key === 'e') setTool('eraser');
      else if (!ctrl && key === 'i') setTool('picker');
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Control' || e.key === 'Meta' || (!e.ctrlKey && !e.metaKey)) setTempSelect(false);
    };
    const onBlur = () => setTempSelect(false);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  });

  useEffect(() => {
    for (const panel of detachedPanels) {
      void emitPanelSync(panel, buildPanelSync(panel));
    }
  }, [doc, activeLayerId, activeTileId, foreground, background, detachedPanels, buildPanelSync, renderTick]);

  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | null = null;
    void listen<PanelAction>('panel://action', (event) => {
      const a = event.payload;
      if (a.action === 'dock') { handleDockPanel(a.panel); return; }
      if (a.panel === 'layers') {
        switch (a.action) {
          case 'add-pixel-layer': handleAddPixelLayer(); break;
          case 'add-tile-layer': handleAddTileLayer(); break;
          case 'delete-layer': handleDeleteLayer(a.id); break;
          case 'toggle-layer': handleToggleLayer(a.id); break;
          case 'move-layer': handleMoveLayer(a.id, a.delta); break;
          case 'opacity': handleOpacity(a.id, a.opacity); break;
          case 'select-layer': setActiveLayerId(a.id); break;
        }
      } else if (a.panel === 'tiles') {
        switch (a.action) {
          case 'select-tile': selectTile(a.id); break;
          case 'new-tile': setDialogError(''); setDialog('new-tile'); break;
          case 'clone-tile': handleCloneTile(); break;
          case 'delete-tile': handleDeleteTile(); break;
          case 'open-tile-editor': handleOpenTileEditor(a.id); break;
        }
      } else if (a.panel === 'palette') {
        if (a.action === 'set-foreground') setForeground(a.color);
        else if (a.action === 'set-background') setBackground(a.color);
      }
    }).then((fn) => { unlisten = fn; });
    return () => unlisten?.();
  });

  const menuGroups: MenuGroup[] = [
    {
      label: '文件',
      items: [
        { label: '新建画布…', action: () => { setDialogError(''); setDialog('new-canvas'); } },
        { label: '保存画布  Ctrl+S', action: () => void handleSave(), disabled: !doc },
        { label: '加载画布', action: () => void handleLoad(), disabled: !doc },
        { label: '导出 PNG（按画布尺寸）', action: () => void handleExportPng(), disabled: !doc },
        { label: 'divider', divider: true },
        { label: '关闭当前画布', action: () => doc && handleCloseCanvas(doc.id), disabled: !doc },
      ],
    },
    {
      label: '编辑',
      items: [
        { label: '撤销  Ctrl+Z', action: handleUndo, disabled: !historyStateRef.current.canUndo },
        { label: '重做  Ctrl+Y', action: handleRedo, disabled: !historyStateRef.current.canRedo },
        { label: 'divider', divider: true },
        { label: '复制 Tile  Ctrl+D', action: handleCloneTile, disabled: !activeTile },
        { label: '删除 Tile', action: handleDeleteTile, disabled: !activeTile },
      ],
    },
    {
      label: '视图',
      items: [
        { label: '放大', action: () => sendViewCommand('in'), disabled: !doc },
        { label: '缩小', action: () => sendViewCommand('out'), disabled: !doc },
        { label: '适应画布', action: () => sendViewCommand('fit'), disabled: !doc },
        { label: '100%', action: () => sendViewCommand('100'), disabled: !doc },
        { label: 'divider', divider: true },
        { label: doc?.showGrid ? '隐藏网格辅助线' : '显示网格辅助线', action: () => doc && handleLayerChange((d) => { d.showGrid = !d.showGrid; }), disabled: !doc },
      ],
    },
    {
      label: '图层',
      items: [
        { label: '+ 像素图层', action: () => handleLayerChange((d) => d.layers.push(createPixelLayer(d.width, d.height, `图层 ${d.layers.length + 1}`))), disabled: !doc },
        { label: '+ Tile 图层', action: () => handleLayerChange((d) => d.layers.push(createTileLayer(`Tile 图层 ${d.layers.filter((l) => l.type === 'tile').length + 1}`))), disabled: !doc },
      ],
    },
    {
      label: '瓦片',
      items: [
        { label: '新建 Tile…', action: () => { setDialogError(''); setDialog('new-tile'); }, disabled: !doc },
        { label: '进入独立编辑模式', action: () => activeTile && handleOpenTileEditor(activeTile.id), disabled: !activeTile },
      ],
    },
    {
      label: '窗口',
      items: [
        { label: '打开独立预览窗口', action: handleOpenPreview },
        { label: '打开 Tile 独立编辑窗口', action: () => activeTile && handleOpenTileEditor(activeTile.id), disabled: !activeTile },
      ],
    },
  ];

  const contextItems: ContextMenuItem[] = contextMenu ? [
    { label: '进入独立编辑模式', action: () => handleOpenTileEditor(contextMenu.tileId) },
    { label: 'divider', divider: true } as ContextMenuItem,
    { label: '复制 Tile', action: handleCloneTile },
    { label: '删除 Tile', action: handleDeleteTile },
  ] : [];

  return (
    <div className="app">
      <MenuBar groups={menuGroups} />
      <ToolOptionsBar
        tool={tool}
        scale={editorView.scale}
        showGrid={doc?.showGrid ?? true}
        brushSize={brushSize}
        brushShape={brushShape}
        onBrushSizeChange={setBrushSize}
        onBrushShapeChange={setBrushShape}
        onToggleGrid={() => doc && handleLayerChange((d) => { d.showGrid = !d.showGrid; })}
        onZoomIn={() => sendViewCommand('in')}
        onZoomOut={() => sendViewCommand('out')}
        onFit={() => sendViewCommand('fit')}
        onZoom100={() => sendViewCommand('100')}
        onSelectTool={setTool}
      />
      <main className="main-layout">
        <ToolRail
          tool={tool}
          foreground={foreground}
          background={background}
          onSelectTool={setTool}
          onSetForeground={setForeground}
          onSetBackground={setBackground}
          onSwapColors={() => { setForeground(background); setBackground(foreground); }}
        />
        <section className="center-area">
          <div className="doc-tabs">
            {documents.map((d) => (
              <div key={d.id} className={`canvas-tab ${d.id === activeDocId ? 'active' : ''}`}>
                <button type="button" className="tab-label" onClick={() => {
                  setActiveDocId(d.id);
                  setActiveLayerId(d.layers[d.layers.length - 1]?.id ?? null);
                  setActiveTileId(null);
                  historyRef.current.clear();
                  refreshHistory();
                  broadcastTiles(d);
                }}>{d.name} <span className="mono">{d.width}×{d.height}</span></button>
                <button type="button" className="tab-close" title="关闭画布" onClick={() => handleCloseCanvas(d.id)}>×</button>
              </div>
            ))}
            <button type="button" className="tab-add" onClick={() => { setDialogError(''); setDialog('new-canvas'); }} title="新建画布">+</button>
            <span className="tab-spacer" />
            <span className="tab-mode">{doc ? (activeLayer?.type === 'tile' ? 'Tile 图层' : '像素图层') : '无画布'}</span>
          </div>
          {doc ? (
            <EditorPanel
              doc={doc}
              tool={tool}
              foreground={foreground}
              activeLayerId={activeLayerId}
              activeTileId={activeTileId}
              activeTileLayerId={activeTileLayerId}
              renderTick={renderTick}
              showGrid={doc.showGrid}
              brushSize={brushSize}
              brushShape={brushShape}
              tempSelect={tempSelect}
              viewCommand={viewCommand}
              onSelectLayer={setActiveLayerId}
              onSelectTile={selectTile}
              onMoveTileStart={handleMoveTileStart}
              onMoveTile={handleMoveTile}
              onMoveTileEnd={handleMoveTileEnd}
              onOpenTileContextMenu={(tileId, x, y) => setContextMenu({ tileId, x, y })}
              onStrokeStart={handleStrokeStart}
              onStrokeMove={handleStrokeMove}
              onStrokeEnd={handleStrokeEnd}
              onPickColor={setForeground}
              onStatus={setStatus}
              onViewChange={setEditorView}
              onHoverInfo={setHoverInfo}
            />
          ) : (
            <div className="empty-workspace">
              <div className="empty-workspace-title">Tilingo</div>
              <p>尚未打开画布。新建画布以设置像素尺寸与网格辅助线。</p>
              <button type="button" className="primary" onClick={() => { setDialogError(''); setDialog('new-canvas'); }}>新建画布</button>
            </div>
          )}
        </section>
        <div
          className="dock-splitter"
          onPointerDown={(e) => { splitterRef.current = { startX: e.clientX, startWidth: dockWidth }; }}
          title="拖拽调整面板宽度"
        />
        <aside className="dock-column" style={{ '--dock-width': `${dockWidth}px` } as React.CSSProperties}>
          {!detachedPanels.includes('layers') && (
            <DockPanel title="图层" actions={<span className="hint">{doc?.layers.length ?? 0} 层</span>} onDetach={() => handleDetachPanel('layers')}>
              <LayerPanel
                layers={doc?.layers ?? []}
                activeLayerId={activeLayerId}
                onSelectLayer={setActiveLayerId}
                onAddPixelLayer={handleAddPixelLayer}
                onAddTileLayer={handleAddTileLayer}
                onDeleteLayer={handleDeleteLayer}
                onToggleLayer={handleToggleLayer}
                onMoveLayer={handleMoveLayer}
                onOpacity={handleOpacity}
              />
            </DockPanel>
          )}
          {!detachedPanels.includes('tiles') && (
            <DockPanel title="Tile 集" actions={<button type="button" className="small-btn" disabled={!doc} onClick={() => { setDialogError(''); setDialog('new-tile'); }}>+ 新建</button>} onDetach={() => handleDetachPanel('tiles')}>
              <TileSetPanel
                tiles={doc ? allTiles(doc) : []}
                activeTileId={activeTileId}
                onSelectTile={selectTile}
                onEnterEdit={selectTile}
                onAddTile={() => { setDialogError(''); setDialog('new-tile'); }}
                onContextMenu={(tileId, x, y) => setContextMenu({ tileId, x, y })}
              />
            </DockPanel>
          )}
          {!detachedPanels.includes('palette') && (
            <DockPanel title="调色板" onDetach={() => handleDetachPanel('palette')}>
              <PalettePanel foreground={foreground} onSetForeground={setForeground} onSetBackground={setBackground} />
            </DockPanel>
          )}
        </aside>
      </main>
      <StatusBar
        info={{
          worldX: hoverInfo.worldX,
          worldY: hoverInfo.worldY,
          pixelX: hoverInfo.pixelX,
          pixelY: hoverInfo.pixelY,
          zoom: editorView.scale,
          status,
          tileName: activeTile?.name ?? '—',
          layerName: activeLayer?.name ?? '—',
          tileCount: doc ? allTiles(doc).length : 0,
          placedCount: 0,
          mode: doc ? (activeLayer?.type === 'tile' ? 'Tile 图层' : '像素图层') : '无画布',
        }}
      />
      {dialog === 'new-canvas' && (
        <ModalDialog
          title="新建画布"
          confirmLabel="创建画布"
          onCancel={() => setDialog(null)}
          onConfirm={handleCreateCanvas}
          error={dialogError}
          fields={[
            { label: '名称', value: newCanvasName, onChange: setNewCanvasName },
            { label: '宽度', value: newCanvasWidth, onChange: setNewCanvasWidth, unit: 'px' },
            { label: '高度', value: newCanvasHeight, onChange: setNewCanvasHeight, unit: 'px' },
            { label: '网格辅助线', value: newCanvasGrid, onChange: setNewCanvasGrid, unit: 'px（0 关闭）' },
            { label: '背景颜色', kind: 'color', color: newCanvasBg, onColorChange: setNewCanvasBg },
          ]}
        />
      )}
      {dialog === 'new-tile' && (
        <ModalDialog
          title="新建 Tile（独立子画布）"
          confirmLabel="创建 Tile"
          onCancel={() => setDialog(null)}
          onConfirm={handleCreateTile}
          error={dialogError}
          fields={[
            { label: '名称', value: newTileName, onChange: setNewTileName },
            { label: '宽度', value: newTileWidth, onChange: setNewTileWidth, unit: 'px' },
            { label: '高度', value: newTileHeight, onChange: setNewTileHeight, unit: 'px' },
            { label: '背景颜色', kind: 'color', color: newTileBg, onColorChange: setNewTileBg },
          ]}
        />
      )}
      {contextMenu && <ContextMenu x={contextMenu.x} y={contextMenu.y} items={contextItems} onClose={() => setContextMenu(null)} />}
    </div>
  );
}
