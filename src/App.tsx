import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { EditorPanel, type HoverInfo, type StrokeColorSource, type StrokeTarget, type ViewCommand } from './editor/EditorPanel';
import { isTauri, loadDocument, saveDocument } from './ipc/commands';
import {
  bytesToBase64,
  emitTileOpen,
  emitTilesUpdated,
  openPreviewWindow,
  openSettingsWindow,
  openTileEditorWindow,
  emitSettingsSync,
  setMainTitle,
  type SerializedTileAsset,
  type SettingsUpdatePayload,
} from './ipc/events';
import {
  closePanelWindow,
  DEFAULT_DOCK_ORDER,
  emitPanelSync,
  LAYOUT_VERSION,
  loadLayout,
  openPanelWindow,
  PANEL_IDS,
  PANEL_TITLES,
  saveLayout,
  type PanelAction,
  type PanelDragPayload,
  type PanelGeometry,
  type PanelId,
  type PanelSyncPayload,
  type PanelWindowPlacement,
  type PersistedLayout,
} from './ipc/panels';
import { DEFAULT_CANVAS_SIZE, DEFAULT_CHECKER_SIZE, DEFAULT_GRID_COLOR, DEFAULT_GRID_SIZE, DEFAULT_UNDO_DEPTH, loadSettings, saveSettings, type AppSettings } from './ipc/settings';
import { applyCheckerSize, applyGridSize, applyTheme, emitCheckerChanged, emitGridSizeChanged, emitThemeChanged, resolveFromSettings } from './theme/store';
import type { ThemePreset } from './theme/presets';
import type { ThemeTokens } from './theme/tokens';
import {
  MAX_RESOLUTION_SCALE,
  allTiles,
  cloneDocument,
  clonePixelLayer,
  cloneTileInstance,
  clearPixels,
  compositeCanvas,
  compositeCanvasDocument,
  createEmptyDocument,
  createPixelLayer,
  createReferenceLayer,
  createTileInstance,
  createTileLayer,
  drawLine,
  findCanvasLayerById,
  findFirstTileLayer,
  findLayerById,
  floodFill,
  getTileById,
  inSelection,
  intersectSelectionRect,
  isReferenceLayer,
  rasterizeAffine,
  resampleRgba,
  subtractSelectionRect,
  translateLayer,
  addSelectionRect,
  type PixelWriteMask,
} from './model/document';
import { History } from './model/history';
import { deserializeDocument, serializeDocument } from './model/serialize';
import {
  type AffineMatrix, type BrushShape, type CanvasDocument, type EditorTool, type Id,
  type PixelLayer, type RGBA, type SelectionMode, type SelectionRect,
  type TransformSampling, type TransformSession, type TransformSource, type ViewTransform,
} from './types';

interface ClipboardPixels extends TransformSource {
  scale: number;
}

/** PS 式面板拖动状态：index 为停靠列插入位置，null 表示松手将脱离（D-025） */
interface DockDragState {
  panel: PanelId;
  source: 'dock' | 'float';
  index: number | null;
}

const EMPTY_SELECTION: SelectionRect[] = [];

const DOCK_SNAP_MARGIN = 48;
const DOCK_DRAG_SLOP = 4;
const DOCK_PANEL_MIN_HEIGHT = 72;
const DOCK_PANEL_MAX_HEIGHT = 1200;

interface PasteDestination {
  kind: 'canvas' | 'tile';
  layerId: Id;
  tileId?: Id;
  width: number; // 可编辑可视区域：画布 W×H 或 Tile 宽高
  height: number;
  scale: number; // 目标缓冲倍率
  smooth: boolean;
  label: string;
}

interface ImportQueueItem {
  source: TransformSource;
  name: string;
  visualWidth: number;
  visualHeight: number;
  destination?: PasteDestination; // 无则导入为新参考图图层
  scale?: number;
}
import { ContextMenu, ModalDialog, type ContextMenuItem } from './ui/Dialogs';
import { DockPanel } from './ui/DockPanel';
import { MenuBar, type MenuGroup } from './ui/MenuBar';
import { ColorPanel, LayerPanel, PalettePanel, TileSetPanel } from './ui/Panels';
import { StatusBar } from './ui/StatusBar';
import { ToolOptionsBar } from './ui/ToolOptionsBar';
import { ToolRail } from './ui/ToolRail';

export default function App() {
  const [documents, setDocuments] = useState<CanvasDocument[]>([]);
  const [activeDocId, setActiveDocId] = useState<Id | null>(null);
  const [tool, setTool] = useState<EditorTool>('brush');
  const [brushSize, setBrushSize] = useState(1);
  const [brushShape, setBrushShape] = useState<BrushShape>('circle');
  const [selectionMode, setSelectionMode] = useState<SelectionMode>('replace');
  /** 选区按画布分别保存，不进入文档、序列化与撤销栈 */
  const [selectionByDoc, setSelectionByDoc] = useState<Record<Id, SelectionRect[]>>({});
  const [bucketTolerance, setBucketTolerance] = useState(0);
  const [bucketContiguous, setBucketContiguous] = useState(true);
  const [tempSelect, setTempSelect] = useState(false);
  const [foreground, setForeground] = useState<RGBA>([240, 220, 130, 255]);
  const [background, setBackground] = useState<RGBA>([29, 43, 83, 255]);
  const [themeId, setThemeId] = useState<string>('dark');
  const [themeOverrides, setThemeOverrides] = useState<Partial<ThemeTokens>>({});
  const [customThemes, setCustomThemes] = useState<ThemePreset[]>([]);
  const [undoDepth, setUndoDepth] = useState(DEFAULT_UNDO_DEPTH);
  const [defaultCanvasWidth, setDefaultCanvasWidth] = useState(DEFAULT_CANVAS_SIZE);
  const [defaultCanvasHeight, setDefaultCanvasHeight] = useState(DEFAULT_CANVAS_SIZE);
  const [checkerSize, setCheckerSize] = useState(DEFAULT_CHECKER_SIZE);
  const [gridSize, setGridSize] = useState(DEFAULT_GRID_SIZE);
  const [gridColor, setGridColor] = useState(DEFAULT_GRID_COLOR);
  const [activeLayerId, setActiveLayerId] = useState<Id | null>(null);
  const [activeTileId, setActiveTileId] = useState<Id | null>(null);
  const [activeTileLayerId, setActiveTileLayerId] = useState<Id | null>(null);
  const [renderTick, setRenderTick] = useState(0);
  const [status, setStatus] = useState('就绪');
  const [editorView, setEditorView] = useState<ViewTransform>({ scale: 2, offsetX: 80, offsetY: 80 });
  const [hoverInfo, setHoverInfo] = useState<HoverInfo>({ worldX: null, worldY: null, pixelX: null, pixelY: null });
  const [viewCommand, setViewCommand] = useState<ViewCommand | undefined>(undefined);
  const [transform, setTransform] = useState<TransformSession | null>(null);
  const [transformSampling, setTransformSampling] = useState<TransformSampling>('smooth');
  const [dialog, setDialog] = useState<'new-canvas' | 'new-tile' | 'new-reference' | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; tileId: Id } | null>(null);
  const [dockWidth, setDockWidth] = useState(300);
  const [dockOrder, setDockOrder] = useState<PanelId[]>(DEFAULT_DOCK_ORDER);
  const [floatingPanels, setFloatingPanels] = useState<PanelId[]>([]);
  const [panelHeights, setPanelHeights] = useState<Partial<Record<PanelId, number>>>({});
  const [collapsedPanels, setCollapsedPanels] = useState<PanelId[]>([]);
  const [dockDrag, setDockDrag] = useState<DockDragState | null>(null);

  const [newCanvasName, setNewCanvasName] = useState('未命名画布');
  const [newCanvasWidth, setNewCanvasWidth] = useState('512');
  const [newCanvasHeight, setNewCanvasHeight] = useState('512');
  const [newCanvasBg, setNewCanvasBg] = useState<RGBA>([255, 255, 255, 255]);
  const [newTileName, setNewTileName] = useState('新瓦片');
  const [newTileWidth, setNewTileWidth] = useState('32');
  const [newTileHeight, setNewTileHeight] = useState('32');
  const [newTileBg, setNewTileBg] = useState<RGBA>([128, 144, 168, 255]);
  const [newReferenceScale, setNewReferenceScale] = useState('2');
  const [dialogError, setDialogError] = useState('');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const importQueueRef = useRef<ImportQueueItem[]>([]);
  const internalClipboardRef = useRef<ClipboardPixels | null>(null);
  const toolBeforeTransformRef = useRef<EditorTool>('select');
  const commandSeq = useRef(0);
  const historyRef = useRef(new History<CanvasDocument>(100));
  const [, forceHistoryState] = useState(0);
  const refreshHistory = () => forceHistoryState((v) => v + 1);

  const doc = documents.find((d) => d.id === activeDocId) ?? null;
  const swapColors = () => { setForeground(background); setBackground(foreground); };
  const docRef = useRef(doc);
  docRef.current = doc;
  const docTitleName = doc?.name ?? null;
  useEffect(() => { void setMainTitle(docTitleName).catch(() => {}); }, [docTitleName]);
  const documentsRef = useRef(documents);
  documentsRef.current = documents;
  const foregroundRef = useRef(foreground);
  foregroundRef.current = foreground;
  const backgroundRef = useRef(background);
  backgroundRef.current = background;
  /** 当前笔画颜色：落笔时按键决定，整笔不随颜色面板变化 */
  const strokeColorRef = useRef<RGBA>(foreground);
  const toolRef = useRef(tool);
  toolRef.current = tool;
  const selection = activeDocId ? (selectionByDoc[activeDocId] ?? EMPTY_SELECTION) : EMPTY_SELECTION;
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const bucketToleranceRef = useRef(bucketTolerance);
  bucketToleranceRef.current = bucketTolerance;
  const bucketContiguousRef = useRef(bucketContiguous);
  bucketContiguousRef.current = bucketContiguous;

  /** 生成像素缓冲坐标的写入掩码：把缓冲像素换算成画布世界像素再做选区判定 */
  const selectionMask = (rects: SelectionRect[], originX = 0, originY = 0, scale = 1): PixelWriteMask | undefined => {
    if (!rects.length) return undefined;
    return (x, y) => inSelection(rects, Math.floor(x / scale) + originX, Math.floor(y / scale) + originY);
  };

  const updateSelection = (updater: SelectionRect[] | ((prev: SelectionRect[]) => SelectionRect[])) => {
    const id = docRef.current?.id;
    if (!id) return;
    setSelectionByDoc((prev) => {
      const current = prev[id] ?? EMPTY_SELECTION;
      const next = typeof updater === 'function' ? updater(current) : updater;
      if (next.length === current.length && next.every((r, i) => r === current[i])) return prev;
      return { ...prev, [id]: next };
    });
  };
  const brushSizeRef = useRef(brushSize);
  brushSizeRef.current = brushSize;
  const brushShapeRef = useRef(brushShape);
  brushShapeRef.current = brushShape;
  const historyStateRef = useRef({ canUndo: false, canRedo: false });
  historyStateRef.current = { canUndo: historyRef.current.canUndo, canRedo: historyRef.current.canRedo };

  const activeLayer = doc ? findCanvasLayerById(doc.layers, activeLayerId) : undefined;
  const activeTile = doc ? getTileById(doc, activeTileId) : undefined;
  const canPaint = !!doc && !isReferenceLayer(activeLayer);
  const transformRef = useRef(transform);
  transformRef.current = transform;
  const canPaintRef = useRef(canPaint);
  canPaintRef.current = canPaint;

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
        const mask = selectionMask(selectionRef.current, tile?.x ?? 0, tile?.y ?? 0, layer.resolutionScale || 1);
        drawLine(layer, event.payload.x, event.payload.y, event.payload.x, event.payload.y, event.payload.color, event.payload.erase, event.payload.size, event.payload.shape, mask);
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
    if (!Number.isInteger(w) || w < 1 || w > 8192 || !Number.isInteger(h) || h < 1 || h > 8192) {
      setDialogError('宽高需为 1–8192 的整数像素');
      return;
    }
    // gridSize 由首选项「网格」页全局控制，文档字段仅保留以兼容已存文件
    const created = createEmptyDocument(newCanvasName.trim() || '未命名画布', w, h, gridSize, newCanvasBg);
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
    setSelectionByDoc((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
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
  /** 拖拽排序：把图层移到目标索引（0 = 最底层），并保持被拖图层为选中图层 */
  const handleReorderLayer = (id: Id, toIndex: number) => {
    if (!doc) return;
    const from = doc.layers.findIndex((l) => l.id === id);
    const target = Math.max(0, Math.min(doc.layers.length - 1, toIndex));
    if (from < 0 || from === target) return;
    handleLayerChange((d) => {
      const [layer] = d.layers.splice(from, 1);
      d.layers.splice(target, 0, layer);
    });
    setActiveLayerId(id);
  };
  const handleOpacity = (id: Id, opacity: number) => handleLayerChange((d) => { const l = findCanvasLayerById(d.layers, id); if (l) l.opacity = opacity; });

  function handleAddReferenceLayer() {
    if (!doc) return;
    const scale = Math.max(2, Math.min(MAX_RESOLUTION_SCALE, Math.round(Number(newReferenceScale) || 2)));
    const layer = createReferenceLayer(doc, scale, `参考图 ${scale}×`);
    const next = cloneDocument(doc);
    next.layers.unshift(layer); // 参考图置于底层，便于在像素画下方描画
    commit(next);
    setActiveLayerId(layer.id);
    setTool('select');
    setStatus(`已新增 ${scale}× 参考图图层（${layer.width}×${layer.height}），可导入或粘贴图片`);
  }

  function beginLayerTransform() {
    const current = docRef.current;
    if (!current) return;
    const layer = findCanvasLayerById(current.layers, activeLayerId);
    if (!layer || layer.type !== 'pixel') {
      setStatus('请选择像素图层或参考图图层后自由变换');
      return;
    }
    const sampling: TransformSampling = isReferenceLayer(layer) ? 'smooth' : 'nearest';
    toolBeforeTransformRef.current = toolRef.current === 'transform' ? 'select' : toolRef.current;
    setTransformSampling(sampling);
    setTransform({
      source: { rgba: new Uint8ClampedArray(layer.rgba), width: layer.width, height: layer.height },
      matrix: { a: layer.width / (layer.resolutionScale || 1), b: 0, c: 0, d: layer.height / (layer.resolutionScale || 1), e: 0, f: 0 },
      targetLayerId: layer.id,
      sampling,
      replace: true,
      beforeDoc: cloneDocument(current),
    });
    sendViewCommand('fit');
    setStatus('自由变换：拖动 8 手柄缩放 / 框外旋转 / 框内移动，Enter 提交栅格化，Esc 取消');
  }

  function handleTransformMatrixChange(matrix: AffineMatrix) {
    setTransform((prev) => (prev ? { ...prev, matrix } : null));
  }

  function handleTransformSamplingChange(sampling: TransformSampling) {
    setTransformSampling(sampling);
    setTransform((prev) => (prev ? { ...prev, sampling } : null));
  }

  function startImportTransform(targetDoc: CanvasDocument, source: TransformSource, scale: number, name: string) {
    const layer = createReferenceLayer(targetDoc, scale, name.replace(/\.[^.]+$/, '').slice(0, 40) || '参考图');
    const fit = Math.min(targetDoc.width / source.width, targetDoc.height / source.height, 1);
    const w = source.width * fit;
    const h = source.height * fit;
    setTransformSampling('smooth');
    setTransform({
      source,
      matrix: { a: w, b: 0, c: 0, d: h, e: (targetDoc.width - w) / 2, f: (targetDoc.height - h) / 2 },
      targetLayerId: layer.id,
      sampling: 'smooth',
      replace: true,
      beforeDoc: cloneDocument(targetDoc),
      newLayer: layer,
    });
    sendViewCommand('fit');
    setStatus(`已导入 ${source.width}×${source.height}，调整后按 Enter 栅格化到 ${scale}× 参考图图层`);
  }

  /** 当前唯一可编辑的粘贴目标：普通/参考像素层整画布，Tile 层仅激活 Tile 实例内部图层 */
  function getPasteDestination(current: CanvasDocument): PasteDestination | null {
    const active = findCanvasLayerById(current.layers, activeLayerId);
    if (active?.type === 'pixel') {
      const scale = active.resolutionScale || 1;
      return {
        kind: 'canvas', layerId: active.id, width: current.width, height: current.height,
        scale, smooth: active.role === 'reference', label: active.name,
      };
    }
    if (active?.type === 'tile') {
      const tile = getTileById(current, activeTileId);
      if (!tile) return null;
      const layerId = activeTileLayerId && tile.layers.some((l) => l.id === activeTileLayerId)
        ? activeTileLayerId
        : tile.layers[tile.layers.length - 1]?.id;
      if (!layerId) return null;
      return {
        kind: 'tile', layerId, tileId: tile.id, width: tile.width, height: tile.height,
        scale: 1, smooth: false, label: `${tile.name} 内部图层`,
      };
    }
    return null;
  }

  /** 粘贴到当前可编辑目标：Enter 提交时合成栅格化，不新建图层 */
  function startPasteSession(
    targetDoc: CanvasDocument, source: TransformSource,
    visualWidth: number, visualHeight: number, dest: PasteDestination, name = '图片',
  ) {
    const fit = Math.min(dest.width / visualWidth, dest.height / visualHeight, 1);
    const w = visualWidth * fit;
    const h = visualHeight * fit;
    const sampling: TransformSampling = dest.smooth ? 'smooth' : 'nearest';
    setTransformSampling(sampling);
    setTransform({
      source,
      matrix: { a: w, b: 0, c: 0, d: h, e: (dest.width - w) / 2, f: (dest.height - h) / 2 },
      targetLayerId: dest.kind === 'canvas' ? dest.layerId : '',
      targetTile: dest.kind === 'tile' ? { tileId: dest.tileId!, layerId: dest.layerId } : undefined,
      sampling,
      replace: false,
      beforeDoc: cloneDocument(targetDoc),
    });
    sendViewCommand('fit');
    setStatus(`已粘贴 ${name} 到「${dest.label}」：调整后按 Enter 栅格化，Esc 取消`);
  }

  function commitTransform() {
    const t = transformRef.current;
    if (!t) return;
    const next = cloneDocument(t.beforeDoc);
    if (t.newLayer) next.layers.unshift(clonePixelLayer(t.newLayer));
    let targetLabel = '';
    let targetScale = 1;
    if (t.targetTile) {
      const tile = getTileById(next, t.targetTile.tileId);
      const layer = tile ? findLayerById(tile.layers, t.targetTile.layerId) : undefined;
      if (!tile || !layer) { setTransform(null); return; }
      const mask = selectionMask(selectionRef.current, tile.x, tile.y, layer.resolutionScale || 1);
      rasterizeAffine(
        layer.rgba, layer.width, layer.height, 1,
        t.source.rgba, t.source.width, t.source.height, t.matrix, t.sampling, t.replace, mask,
      );
      targetLabel = `${tile.name} 内部图层`;
    } else {
      const layer = findCanvasLayerById(next.layers, t.targetLayerId);
      if (!layer || layer.type !== 'pixel') { setTransform(null); return; }
      targetScale = layer.resolutionScale || 1;
      const mask = selectionMask(selectionRef.current, 0, 0, targetScale);
      rasterizeAffine(
        layer.rgba, layer.width, layer.height, targetScale,
        t.source.rgba, t.source.width, t.source.height, t.matrix, t.sampling, t.replace, mask,
      );
      targetLabel = layer.name;
      setActiveLayerId(layer.id);
    }
    historyRef.current.push(t.beforeDoc);
    setDocuments((prev) => prev.map((d) => (d.id === next.id ? next : d)));
    docRef.current = next;
    setTool(toolBeforeTransformRef.current === 'transform' ? 'select' : toolBeforeTransformRef.current);
    setTransform(null);
    setRenderTick((v) => v + 1);
    refreshHistory();
    broadcastTiles(next, activeTileId);

    const queued = importQueueRef.current.shift();
    if (queued) {
      if (queued.destination) {
        startPasteSession(next, queued.source, queued.visualWidth, queued.visualHeight, queued.destination, queued.name);
      } else if (!t.targetTile) {
        startImportTransform(next, queued.source, queued.scale ?? t.newLayer?.resolutionScale ?? 2, queued.name);
      }
    } else {
      setStatus(`已栅格化到「${targetLabel}」（${targetScale}×）`);
    }
  }

  function cancelTransform() {
    if (!transformRef.current) return;
    importQueueRef.current = [];
    setTransform(null);
    setTool(toolBeforeTransformRef.current === 'transform' ? 'select' : toolBeforeTransformRef.current);
    setStatus('已取消自由变换');
  }

  function handleSelectTool(nextTool: EditorTool) {
    if (!docRef.current) return;
    if (nextTool === 'transform') {
      beginLayerTransform();
      return;
    }
    if (transformRef.current) cancelTransform();
    const allowed = canPaintRef.current || nextTool === 'select' || nextTool === 'hand' || nextTool === 'marquee';
    setTool(allowed ? nextTool : 'select');
  }

  function handleSelectAll() {
    const current = docRef.current;
    if (!current) return;
    updateSelection([{ x: 0, y: 0, width: current.width, height: current.height }]);
    setStatus(`已全选画布 (${current.width}×${current.height})，仅选区内像素可编辑`);
  }

  function handleDeselect() {
    if (!selectionRef.current.length) return;
    updateSelection(EMPTY_SELECTION);
    setStatus('已取消选择');
  }

  function handleSelectionChange(rect: SelectionRect | null, mode: SelectionMode) {
    if (!rect) {
      if (mode === 'replace') { updateSelection(EMPTY_SELECTION); setStatus('已取消选择'); }
      return;
    }
    const prev = selectionRef.current;
    const next = mode === 'add' ? addSelectionRect(prev, rect)
      : mode === 'subtract' ? subtractSelectionRect(prev, rect)
        : mode === 'intersect' ? intersectSelectionRect(prev, rect)
          : [rect];
    updateSelection(next);
    setStatus(next.length
      ? `${mode === 'intersect' ? '相交选区' : '选区'} ${rect.width}×${rect.height} @ (${rect.x}, ${rect.y}) · 仅选区内像素可编辑 · Ctrl+D 取消`
      : '相交选区：与原选区无交集，选区已清空');
  }

  /** Delete：清除当前激活图层（或激活 Tile 实例内部图层）在选区内的像素 */
  function handleDeleteSelectionPixels() {
    const current = docRef.current;
    if (!current || !selectionRef.current.length) return;
    const next = cloneDocument(current);
    const active = findCanvasLayerById(next.layers, activeLayerId);
    let layer: PixelLayer | undefined;
    let label = '';
    let originX = 0;
    let originY = 0;
    let tileId: Id | null = null;
    if (active?.type === 'pixel' && !isReferenceLayer(active)) {
      layer = active;
      label = active.name;
    } else if (active?.type === 'tile') {
      const tile = active.tiles.find((t) => t.id === activeTileId);
      const layerId = tile && activeTileLayerId && tile.layers.some((l) => l.id === activeTileLayerId)
        ? activeTileLayerId
        : tile?.layers[tile.layers.length - 1]?.id;
      layer = tile ? findLayerById(tile.layers, layerId ?? '') : undefined;
      if (tile) { originX = tile.x; originY = tile.y; tileId = tile.id; label = `${tile.name} 内部图层`; }
    }
    if (!layer) {
      setStatus('清除选区像素：请先选中像素图层或激活 Tile 实例（参考图图层不可编辑）');
      return;
    }
    const cleared = clearPixels(layer, selectionMask(selectionRef.current, originX, originY, layer.resolutionScale || 1));
    if (!cleared) { setStatus('选区内没有可清除的像素'); return; }
    commit(next);
    broadcastTiles(next, tileId ?? activeTileId);
    setStatus(`已清除「${label}」选区内 ${cleared} 个像素`);
  }

  /** 油漆桶：填充当前激活层（或激活 Tile 内部层）的同色区域，选区外不改 */
  function handleBucketFill(target: StrokeTarget, x: number, y: number) {
    const current = docRef.current;
    if (!current) return;
    const next = cloneDocument(current);
    const tile = target.kind === 'tile' ? getTileById(next, target.tileId) : undefined;
    const layer = target.kind === 'tile'
      ? findLayerById(tile?.layers ?? [], target.layerId)
      : next.layers.find((l): l is PixelLayer => l.id === target.layerId && l.type === 'pixel');
    if (!layer) return;
    const mask = selectionMask(selectionRef.current, tile?.x ?? 0, tile?.y ?? 0, layer.resolutionScale || 1);
    const changed = floodFill(layer, x, y, foregroundRef.current, bucketToleranceRef.current, bucketContiguousRef.current, mask);
    if (!changed) { setStatus('油漆桶：该处已是前景色或位于选区外，无像素被修改'); return; }
    commit(next);
    broadcastTiles(next, tile?.id ?? activeTileId);
    setStatus(`油漆桶已填充${selectionRef.current.length ? '（仅限选区内）' : ''}`);
  }

  async function decodeImageFiles(files: File[]): Promise<{ source: TransformSource; name: string }[]> {
    const decoded: { source: TransformSource; name: string }[] = [];
    for (const file of files) {
      try {
        const bitmap = await createImageBitmap(file);
        const c = document.createElement('canvas');
        c.width = bitmap.width;
        c.height = bitmap.height;
        const ctx = c.getContext('2d');
        if (!ctx) { bitmap.close?.(); continue; }
        ctx.drawImage(bitmap, 0, 0);
        decoded.push({
          source: { rgba: ctx.getImageData(0, 0, c.width, c.height).data, width: c.width, height: c.height },
          name: file.name || '图片',
        });
        bitmap.close?.();
      } catch {
        setStatus(`无法解码图片：${file.name}`);
      }
    }
    return decoded;
  }

  /** 通用粘贴：写入当前激活的可编辑像素层或 Tile 内部层，无目标时才新建参考图图层 */
  async function importImageFiles(files: File[]) {
    const current = docRef.current;
    if (!current || !files.length) return;
    const decoded = await decodeImageFiles(files);
    if (!decoded.length) return;
    const dest = getPasteDestination(current);
    const scale = Math.max(2, Math.min(MAX_RESOLUTION_SCALE, Math.round(Number(newReferenceScale) || 2)));
    toolBeforeTransformRef.current = toolRef.current === 'transform' ? 'select' : toolRef.current;
    if (dest) {
      importQueueRef.current = decoded.slice(1).map((d) => ({
        ...d, visualWidth: d.source.width, visualHeight: d.source.height, destination: dest,
      }));
      startPasteSession(current, decoded[0].source, decoded[0].source.width, decoded[0].source.height, dest, decoded[0].name);
    } else {
      importQueueRef.current = decoded.slice(1).map((d) => ({
        ...d, visualWidth: d.source.width, visualHeight: d.source.height, scale,
      }));
      startImportTransform(current, decoded[0].source, scale, decoded[0].name);
    }
  }

  function pasteInternalSource(clip: ClipboardPixels) {
    const current = docRef.current;
    if (!current) return;
    const dest = getPasteDestination(current);
    const scale = dest ? dest.scale : Math.max(2, Math.min(MAX_RESOLUTION_SCALE, Math.round(Number(newReferenceScale) || 2)));
    const smooth = dest ? dest.smooth : true;
    const dstWidth = Math.max(1, Math.round(clip.width * scale / clip.scale));
    const dstHeight = Math.max(1, Math.round(clip.height * scale / clip.scale));
    const rgba = resampleRgba(clip.rgba, clip.width, clip.height, dstWidth, dstHeight, smooth);
    const source: TransformSource = { rgba, width: dstWidth, height: dstHeight };
    const visualWidth = clip.width / clip.scale;
    const visualHeight = clip.height / clip.scale;
    toolBeforeTransformRef.current = toolRef.current === 'transform' ? 'select' : toolRef.current;
    if (dest) {
      startPasteSession(current, source, visualWidth, visualHeight, dest, '图层像素');
    } else {
      const layer = createReferenceLayer(current, scale, `参考图 ${scale}×`);
      const fit = Math.min(current.width / visualWidth, current.height / visualHeight, 1);
      setTransformSampling('smooth');
      setTransform({
        source,
        matrix: { a: visualWidth * fit, b: 0, c: 0, d: visualHeight * fit, e: (current.width - visualWidth * fit) / 2, f: (current.height - visualHeight * fit) / 2 },
        targetLayerId: layer.id,
        sampling: 'smooth', replace: true,
        beforeDoc: cloneDocument(current), newLayer: layer,
      });
      sendViewCommand('fit');
      setStatus(`已粘贴到 ${scale}× 参考图图层：按 Enter 栅格化，Esc 取消`);
    }
  }

  function handleCopyLayer() {
    const current = docRef.current;
    if (!current) return;
    let layer: PixelLayer | undefined;
    let label = '';
    const active = findCanvasLayerById(current.layers, activeLayerId);
    if (active?.type === 'pixel') {
      layer = active;
      label = active.name;
    } else if (active?.type === 'tile') {
      const tile = getTileById(current, activeTileId);
      const internal = tile ? findLayerById(tile.layers, activeTileLayerId ?? tile.layers[tile.layers.length - 1]?.id ?? '') : undefined;
      if (tile && internal) { layer = internal; label = `${tile.name} 内部图层`; }
    }
    if (!layer) {
      setStatus('请选中像素图层或 Tile 实例后复制');
      return;
    }
    internalClipboardRef.current = {
      rgba: new Uint8ClampedArray(layer.rgba),
      width: layer.width,
      height: layer.height,
      scale: layer.resolutionScale || 1,
    };
    setStatus(`已复制「${label}」像素，按 Ctrl+V 粘贴`);
  }

  function handleMoveLayerStart() {
    if (!doc) return;
    historyRef.current.push(cloneDocument(doc));
    refreshHistory();
  }

  function handleMoveLayerPixels(layerId: Id, dx: number, dy: number) {
    if (!doc) return;
    const layer = findCanvasLayerById(doc.layers, layerId);
    if (!layer || layer.type !== 'pixel') return;
    translateLayer(layer, dx, dy, selectionMask(selectionRef.current, 0, 0, layer.resolutionScale || 1));
    setRenderTick((t) => t + 1);
  }

  function handleMoveLayerEnd() {
    if (!doc) return;
    setDocuments((prev) => prev.map((d) => (d.id === doc.id ? { ...doc, layers: [...doc.layers] } : d)));
  }

  const buildPanelSync = useCallback((panel: PanelId): PanelSyncPayload => {
    const current = docRef.current;
    return {
      panel,
      disabled: !current,
      layers: (current?.layers ?? []).map((l) => ({
        id: l.id, name: l.name, type: l.type,
        role: l.type === 'pixel' ? l.role : undefined,
        resolutionScale: l.type === 'pixel' ? l.resolutionScale : undefined,
        visible: l.visible, opacity: l.opacity,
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

  // ---- PS 式模块化面板（D-025） ----
  const buildPanelSyncRef = useRef(buildPanelSync);
  buildPanelSyncRef.current = buildPanelSync;
  const dockOrderRef = useRef(dockOrder);
  dockOrderRef.current = dockOrder;
  const floatingPanelsRef = useRef(floatingPanels);
  floatingPanelsRef.current = floatingPanels;
  const dockColumnRef = useRef<HTMLElement>(null);
  const panelElsRef = useRef<Partial<Record<PanelId, HTMLElement | null>>>({});
  const dockGhostRef = useRef<HTMLDivElement | null>(null);
  const dockPointerRef = useRef({ x: 0, y: 0 });
  const headerDragRef = useRef<{
    panel: PanelId; startX: number; startY: number; started: boolean;
    grabX: number; grabY: number; width: number; height: number;
  } | null>(null);
  const panelResizeRef = useRef<{
    panel: PanelId; startY: number; startHeight: number;
    fillPanel: PanelId | null; fillHeight: number;
  } | null>(null);

  /** 停靠列中最后一个展开的面板填满剩余高度（PS 式停靠） */
  const fillPanel = [...dockOrder].reverse().find((p) => !collapsedPanels.includes(p)) ?? null;

  /** 命中停靠列（含左侧吸附边距）时返回插入位置，否则返回 null */
  const hitDockIndex = (panel: PanelId, clientX: number, clientY: number): number | null => {
    const column = dockColumnRef.current;
    if (!column) return null;
    const r = column.getBoundingClientRect();
    if (clientX < r.left - DOCK_SNAP_MARGIN || clientX > r.right || clientY < r.top || clientY > r.bottom) return null;
    let index = 0;
    for (const p of dockOrderRef.current) {
      if (p === panel) continue;
      const el = panelElsRef.current[p];
      if (!el) continue;
      const pr = el.getBoundingClientRect();
      if (clientY > pr.top + pr.height / 2) index += 1;
    }
    return index;
  };

  const insertDockedPanel = (panel: PanelId, index: number) => {
    setDockOrder((prev) => {
      const rest = prev.filter((p) => p !== panel);
      rest.splice(Math.min(index, rest.length), 0, panel);
      return rest;
    });
  };

  const handleDetachPanel = (panel: PanelId, placement: PanelWindowPlacement) => {
    setDockOrder((prev) => prev.filter((p) => p !== panel));
    setFloatingPanels((prev) => (prev.includes(panel) ? prev : [...prev, panel]));
    void openPanelWindow(panel, placement);
    setTimeout(() => void emitPanelSync(panel, buildPanelSyncRef.current(panel)), 400);
    setStatus(`${PANEL_TITLES[panel]}已脱离为浮动窗口`);
  };

  const handleDockFloatingPanel = (panel: PanelId, index: number) => {
    setFloatingPanels((prev) => prev.filter((p) => p !== panel));
    insertDockedPanel(panel, index);
    void closePanelWindow(panel);
    setStatus(`${PANEL_TITLES[panel]}已停靠回主窗口`);
  };

  const handleShowPanel = (panel: PanelId) => {
    if (floatingPanels.includes(panel)) { void openPanelWindow(panel); return; }
    setDockOrder((prev) => (prev.includes(panel) ? prev : [...prev, panel]));
  };

  // ---- 布局持久化（D-026） ----
  /** 浮动窗口几何只放在 ref 中：拖动时每帧都会上报，不能触发整个 App 重渲染 */
  const floatGeometryRef = useRef<Partial<Record<PanelId, PanelGeometry>>>({});
  const layoutLoadedRef = useRef(false);
  const layoutSaveTimerRef = useRef<number | undefined>(undefined);
  const settingsLoadedRef = useRef(false);
  const layoutStateRef = useRef({ dockWidth, dockOrder, collapsedPanels, panelHeights, floatingPanels });
  layoutStateRef.current = { dockWidth, dockOrder, collapsedPanels, panelHeights, floatingPanels };

  const scheduleLayoutSave = useCallback(() => {
    if (!layoutLoadedRef.current) return;
    window.clearTimeout(layoutSaveTimerRef.current);
    layoutSaveTimerRef.current = window.setTimeout(() => {
      const s = layoutStateRef.current;
      const layout: PersistedLayout = {
        version: LAYOUT_VERSION,
        dockWidth: s.dockWidth,
        dockOrder: s.dockOrder,
        collapsed: s.collapsedPanels,
        heights: s.panelHeights,
        floating: s.floatingPanels
          .map((p) => floatGeometryRef.current[p])
          .filter((g): g is PanelGeometry => !!g),
      };
      void saveLayout(layout).catch((err) => setStatus(`保存布局失败：${String(err)}`));
    }, 300);
  }, []);

  useEffect(() => { scheduleLayoutSave(); }, [dockWidth, dockOrder, collapsedPanels, panelHeights, floatingPanels, scheduleLayoutSave]);

  useEffect(() => {
    let cancelled = false;
    void loadLayout()
      .catch(() => null)
      .then((layout) => {
        if (cancelled) return;
        if (layout) {
          setDockWidth(Math.max(220, Math.min(560, layout.dockWidth)));
          setDockOrder(layout.dockOrder);
          setCollapsedPanels(layout.collapsed);
          setPanelHeights(layout.heights);
          setFloatingPanels(layout.floating.map((g) => g.panel));
          for (const g of layout.floating) {
            floatGeometryRef.current[g.panel] = g;
            void openPanelWindow(g.panel, { x: g.x, y: g.y, width: g.width, height: g.height });
            setTimeout(() => void emitPanelSync(g.panel, buildPanelSyncRef.current(g.panel)), 400);
          }
        }
        layoutLoadedRef.current = true;
      });
    return () => { cancelled = true; };
  }, []);

  const handleResetLayout = () => {
    for (const p of floatingPanels) void closePanelWindow(p);
    floatGeometryRef.current = {};
    setFloatingPanels([]);
    setDockOrder(DEFAULT_DOCK_ORDER);
    setCollapsedPanels([]);
    setPanelHeights({});
    setDockWidth(300);
    setStatus('布局已复位');
  };

  const handlePanelHeaderPointerDown = (panel: PanelId, e: React.PointerEvent<HTMLDivElement>) => {
    const el = panelElsRef.current[panel];
    if (!el) return;
    const r = el.getBoundingClientRect();
    e.currentTarget.setPointerCapture(e.pointerId);
    headerDragRef.current = {
      panel, startX: e.clientX, startY: e.clientY, started: false,
      grabX: e.clientX - r.left, grabY: e.clientY - r.top, width: r.width, height: r.height,
    };
  };

  const handlePanelResizePointerDown = (panel: PanelId, e: React.PointerEvent<HTMLDivElement>) => {
    const el = panelElsRef.current[panel];
    if (!el || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const fillEl = fillPanel && fillPanel !== panel ? panelElsRef.current[fillPanel] : null;
    panelResizeRef.current = {
      panel, startY: e.clientY, startHeight: el.getBoundingClientRect().height,
      fillPanel: fillEl ? fillPanel : null, fillHeight: fillEl ? fillEl.getBoundingClientRect().height : 0,
    };
  };

  const placeDockGhost = (node: HTMLDivElement | null) => {
    dockGhostRef.current = node;
    if (node) node.style.transform = `translate(${dockPointerRef.current.x + 14}px, ${dockPointerRef.current.y + 10}px)`;
  };

  // 主窗口内：底边拖动调高、标题栏拖动重排 / 拖出脱离
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const resize = panelResizeRef.current;
      if (resize) {
        const delta = e.clientY - resize.startY;
        // 填充面板要保持至少最小高度：限制被拖面板的最大高度，差值由填充面板吸收
        const maxByFill = resize.fillPanel ? resize.startHeight + (resize.fillHeight - DOCK_PANEL_MIN_HEIGHT) : DOCK_PANEL_MAX_HEIGHT;
        const h = Math.max(DOCK_PANEL_MIN_HEIGHT, Math.min(DOCK_PANEL_MAX_HEIGHT, maxByFill, resize.startHeight + delta));
        setPanelHeights((prev) => ({ ...prev, [resize.panel]: Math.round(h) }));
        return;
      }
      const drag = headerDragRef.current;
      if (!drag) return;
      if (!drag.started) {
        if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) <= DOCK_DRAG_SLOP) return;
        drag.started = true;
      }
      dockPointerRef.current = { x: e.clientX, y: e.clientY };
      placeDockGhost(dockGhostRef.current);
      const index = hitDockIndex(drag.panel, e.clientX, e.clientY);
      setDockDrag((prev) => (prev && prev.source === 'dock' && prev.panel === drag.panel && prev.index === index
        ? prev : { panel: drag.panel, source: 'dock', index }));
    };
    const onUp = (e: PointerEvent) => {
      if (panelResizeRef.current) { panelResizeRef.current = null; return; }
      const drag = headerDragRef.current;
      headerDragRef.current = null;
      if (!drag?.started) return;
      setDockDrag(null);
      const index = hitDockIndex(drag.panel, e.clientX, e.clientY);
      if (index !== null) { insertDockedPanel(drag.panel, index); return; }
      if (!isTauri()) { setStatus('浏览器调试模式下不支持浮动窗口'); return; }
      handleDetachPanel(drag.panel, { width: drag.width, height: drag.height, grabX: drag.grabX, grabY: drag.grabY });
    };
    const onCancel = () => {
      panelResizeRef.current = null;
      headerDragRef.current = null;
      setDockDrag(null);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
    };
  }, []);

  // 浮动窗口：拖动吸附与关闭通知（坐标由 Rust 换算为主窗口客户区逻辑坐标）
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    const keep = (fn: () => void) => { if (disposed) fn(); else unlisteners.push(fn); };
    void listen<PanelDragPayload>('panel://drag', (event) => {
      const { panel, phase, clientX, clientY } = event.payload;
      const index = hitDockIndex(panel, clientX, clientY);
      if (phase === 'drop') {
        setDockDrag(null);
        if (index !== null) handleDockFloatingPanel(panel, index);
        return;
      }
      setDockDrag((prev) => (prev && prev.source === 'float' && prev.panel === panel && prev.index === index
        ? prev : { panel, source: 'float', index }));
    }).then(keep);
    void listen<string>('panel://closed', (event) => {
      const panel = event.payload as PanelId;
      if (!floatingPanelsRef.current.includes(panel)) return;
      setFloatingPanels((prev) => prev.filter((p) => p !== panel));
      setStatus(`${PANEL_TITLES[panel]}已关闭，可在「窗口」菜单重新显示`);
    }).then(keep);
    void listen<PanelGeometry>('panel://geometry', (event) => {
      const g = event.payload;
      floatGeometryRef.current[g.panel] = g;
      if (floatingPanelsRef.current.includes(g.panel)) scheduleLayoutSave();
    }).then(keep);
    return () => { disposed = true; unlisteners.forEach((fn) => fn()); };
  }, [scheduleLayoutSave]);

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

  function handleStrokeStart(color: StrokeColorSource) {
    if (!doc) return;
    strokeColorRef.current = color === 'background' ? backgroundRef.current : foregroundRef.current;
    historyRef.current.push(cloneDocument(doc));
    refreshHistory();
  }

  function handleStrokeMove(target: StrokeTarget, x: number, y: number) {
    if (!doc) return;
    const layer: PixelLayer | undefined = target.kind === 'tile'
      ? findLayerById(getTileById(doc, target.tileId)?.layers ?? [], target.layerId)
      : doc.layers.find((l): l is PixelLayer => l.id === target.layerId && l.type === 'pixel');
    if (!layer) return;
    const tile = target.kind === 'tile' ? getTileById(doc, target.tileId) : undefined;
    const mask = selectionMask(selectionRef.current, tile?.x ?? 0, tile?.y ?? 0, layer.resolutionScale || 1);
    drawLine(layer, x, y, x, y, strokeColorRef.current, toolRef.current === 'eraser', brushSizeRef.current, brushShapeRef.current, mask);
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
      setSelectionByDoc((prev) => ({ ...prev, [doc.id]: EMPTY_SELECTION }));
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
      const ctrl = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      if (!docRef.current) return;
      if (transformRef.current) {
        if (key === 'enter') { e.preventDefault(); commitTransform(); }
        else if (key === 'escape') { e.preventDefault(); cancelTransform(); }
        return;
      }
      if (ctrl) setTempSelect(key !== 't' && key !== 'v' && key !== 'c' && key !== 'a' && key !== 'd');
      if (ctrl && key === 't') { e.preventDefault(); beginLayerTransform(); }
      else if (ctrl && key === 'c') { e.preventDefault(); handleCopyLayer(); }
      else if (ctrl && key === 'v') { /* 由 paste 事件处理剪贴板图片与内部像素 */ }
      else if (ctrl && key === 'z') { e.preventDefault(); handleUndo(); }
      else if (ctrl && key === 'y') { e.preventDefault(); handleRedo(); }
      else if (ctrl && key === 's') { e.preventDefault(); void handleSave(); }
      else if (ctrl && key === 'a') { e.preventDefault(); handleSelectAll(); }
      else if (ctrl && key === 'd') { e.preventDefault(); if (selectionRef.current.length) handleDeselect(); else handleCloneTile(); }
      else if (!ctrl && key === 'escape') { if (selectionRef.current.length) { e.preventDefault(); handleDeselect(); } }
      else if (!ctrl && key === 'delete') { e.preventDefault(); handleDeleteSelectionPixels(); }
      else if (!ctrl && key === 'v') setTool('select');
      else if (!ctrl && key === 'm') setTool('marquee');
      else if (!ctrl && key === 'g' && canPaintRef.current) setTool('bucket');
      else if (!ctrl && key === 'h') setTool('hand');
      else if (!ctrl && key === 'b' && canPaintRef.current) setTool('brush');
      else if (!ctrl && key === 'e' && canPaintRef.current) setTool('eraser');
      else if (!ctrl && key === 'i' && canPaintRef.current) setTool('picker');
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
    if (!canPaint && (tool === 'brush' || tool === 'eraser' || tool === 'picker' || tool === 'bucket')) setTool('select');
  }, [canPaint, tool]);

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      const files: File[] = [];
      for (const item of Array.from(e.clipboardData?.items ?? [])) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) files.push(file);
        }
      }
      if (files.length) {
        e.preventDefault();
        void importImageFiles(files);
      } else if (internalClipboardRef.current && docRef.current) {
        e.preventDefault();
        pasteInternalSource(internalClipboardRef.current);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  });

  useEffect(() => {
    for (const panel of floatingPanels) {
      void emitPanelSync(panel, buildPanelSync(panel));
    }
  }, [doc, activeLayerId, activeTileId, foreground, background, floatingPanels, buildPanelSync, renderTick]);

  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | null = null;
    void listen<PanelAction>('panel://action', (event) => {
      const a = event.payload;
      if (a.panel === 'layers') {
        switch (a.action) {
          case 'add-pixel-layer': handleAddPixelLayer(); break;
          case 'add-tile-layer': handleAddTileLayer(); break;
          case 'add-reference-layer': setDialogError(''); setDialog('new-reference'); break;
          case 'import-reference': fileInputRef.current?.click(); break;
          case 'delete-layer': handleDeleteLayer(a.id); break;
          case 'toggle-layer': handleToggleLayer(a.id); break;
          case 'reorder-layer': handleReorderLayer(a.id, a.toIndex); break;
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
        else if (a.action === 'activate-canvas-picker') handleSelectTool('picker');
      } else if (a.panel === 'color') {
        if (a.action === 'set-foreground') setForeground(a.color);
        else if (a.action === 'set-background') setBackground(a.color);
        else if (a.action === 'swap-colors') swapColors();
        else if (a.action === 'activate-canvas-picker') handleSelectTool('picker');
      }
    }).then((fn) => { unlisten = fn; });
    return () => unlisten?.();
  });

  // ---- 应用设置（D-027 / D-028 / D-029）----
  const settingsRef = useRef<AppSettings>({ version: 2, themeId, themeOverrides, customThemes, undoDepth, defaultCanvasWidth, defaultCanvasHeight, checkerSize, gridSize, gridColor });
  settingsRef.current = { version: 2, themeId, themeOverrides, customThemes, undoDepth, defaultCanvasWidth, defaultCanvasHeight, checkerSize, gridSize, gridColor };

  /** 应用一份完整设置：写入状态、应用主题、调整撤销上限、预填新建画布默认值 */
  const applySettings = useCallback((s: AppSettings) => {
    setThemeId(s.themeId);
    setThemeOverrides(s.themeOverrides);
    setCustomThemes(s.customThemes);
    applyTheme(resolveFromSettings(s));
    applyCheckerSize(s.checkerSize);
    setUndoDepth(s.undoDepth);
    historyRef.current.setLimit(s.undoDepth);
    setDefaultCanvasWidth(s.defaultCanvasWidth);
    setDefaultCanvasHeight(s.defaultCanvasHeight);
    setNewCanvasWidth(String(s.defaultCanvasWidth));
    setNewCanvasHeight(String(s.defaultCanvasHeight));
    setCheckerSize(s.checkerSize);
    applyGridSize(s.gridSize);
    setGridSize(s.gridSize);
    setGridColor(s.gridColor);
  }, []);

  // 设置变化时持久化到 settings.json，同步给首选项窗口，并广播主题到全部窗口
  useEffect(() => {
    if (!settingsLoadedRef.current) return;
    const settings = settingsRef.current;
    void saveSettings(settings).catch((err) => setStatus(`保存设置失败：${String(err)}`));
    void emitSettingsSync(settings);
    void emitThemeChanged(resolveFromSettings(settings));
    void emitCheckerChanged(settings.checkerSize);
    void emitGridSizeChanged(settings.gridSize);
  }, [themeId, themeOverrides, customThemes, undoDepth, defaultCanvasWidth, defaultCanvasHeight, checkerSize, gridSize, gridColor]);

  // 启动时从 settings.json 加载设置
  useEffect(() => {
    let cancelled = false;
    void loadSettings()
      .catch(() => null)
      .then((settings) => {
        if (cancelled || !settings) return;
        applySettings(settings);
      })
      .finally(() => { if (!cancelled) settingsLoadedRef.current = true; });
    return () => { cancelled = true; };
  }, [applySettings]);

  // 首选项窗口就绪时回推当前设置；收到修改时即时生效
  useEffect(() => {
    if (!isTauri()) return;
    let unlistenReady: (() => void) | null = null;
    let unlistenUpdate: (() => void) | null = null;
    void listen('settings://ready', () => { void emitSettingsSync(settingsRef.current); }).then((fn) => { unlistenReady = fn; });
    void listen<SettingsUpdatePayload>('settings://update', (event) => {
      applySettings(event.payload.settings);
    }).then((fn) => { unlistenUpdate = fn; });
    return () => { unlistenReady?.(); unlistenUpdate?.(); };
  }, [applySettings]);

  const menuGroups: MenuGroup[] = [
    {
      label: '文件',
      items: [
        { label: '新建画布…', action: () => { setDialogError(''); setDialog('new-canvas'); } },
        { label: '导入参考图…', action: () => fileInputRef.current?.click(), disabled: !doc },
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
        { label: '全选  Ctrl+A', action: handleSelectAll, disabled: !doc },
        { label: '取消选择  Ctrl+D / Esc', action: handleDeselect, disabled: !selection.length },
        { label: 'divider', divider: true },
        { label: '自由变换  Ctrl+T', action: beginLayerTransform, disabled: !doc || !activeLayer || activeLayer.type !== 'pixel' || !!transform },
        { label: '复制图层像素  Ctrl+C', action: handleCopyLayer, disabled: !doc || !activeLayer || activeLayer.type !== 'pixel' },
        { label: '粘贴  Ctrl+V', action: () => internalClipboardRef.current && pasteInternalSource(internalClipboardRef.current), disabled: !doc || !internalClipboardRef.current },
        { label: 'divider', divider: true },
        { label: '复制 Tile', action: handleCloneTile, disabled: !activeTile },
        { label: '删除 Tile', action: handleDeleteTile, disabled: !activeTile },
        { label: 'divider', divider: true },
        { label: '首选项…', action: () => void openSettingsWindow() },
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
        { label: '+ 参考图图层…', action: () => { setDialogError(''); setDialog('new-reference'); }, disabled: !doc },
        { label: '导入参考图…', action: () => fileInputRef.current?.click(), disabled: !doc },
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
        { label: '打开独立预览窗口', action: handleOpenPreview, disabled: !doc },
        { label: '打开 Tile 独立编辑窗口', action: () => activeTile && handleOpenTileEditor(activeTile.id), disabled: !activeTile },
        { label: 'divider', divider: true },
        ...PANEL_IDS.map((p) => ({
          label: `显示「${PANEL_TITLES[p]}」面板`,
          action: () => handleShowPanel(p),
          disabled: dockOrder.includes(p),
        })),
        { label: 'divider', divider: true },
        { label: '复位布局', action: handleResetLayout },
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
        tool={transform ? 'transform' : tool}
        disabled={!doc}
        canPaint={canPaint}
        brushSize={brushSize}
        brushShape={brushShape}
        transformSampling={transformSampling}
        selectionMode={selectionMode}
        hasSelection={selection.length > 0}
        bucketTolerance={bucketTolerance}
        bucketContiguous={bucketContiguous}
        onSelectAll={handleSelectAll}
        onDeselect={handleDeselect}
        onBucketToleranceChange={setBucketTolerance}
        onBucketContiguousChange={setBucketContiguous}
        onTransformSamplingChange={handleTransformSamplingChange}
        onTransformCommit={commitTransform}
        onTransformCancel={cancelTransform}
        onBrushSizeChange={setBrushSize}
        onBrushShapeChange={setBrushShape}
        onSelectionModeChange={setSelectionMode}
        onFit={() => sendViewCommand('fit')}
        onZoom100={() => sendViewCommand('100')}
        onSelectTool={handleSelectTool}
      />
      <main className="main-layout">
        <ToolRail
          tool={transform ? 'transform' : tool}
          disabled={!doc}
          canPaint={canPaint}
          onSelectTool={handleSelectTool}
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
            <span className="tab-mode">{doc ? (activeLayer?.type === 'tile' ? 'Tile 图层' : activeLayer?.type === 'pixel' && activeLayer.role === 'reference' ? `参考图 ${activeLayer.resolutionScale}×` : '像素图层') : '无画布'}</span>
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
              selectionMode={selectionMode}
              tempSelect={tempSelect}
              canPaint={canPaint}
              transform={transform}
              selection={selection}
              onSelectionChange={handleSelectionChange}
              onBucketFill={handleBucketFill}
              checkerSize={checkerSize}
              gridSize={gridSize}
              viewCommand={viewCommand}
              onSelectLayer={setActiveLayerId}
              onSelectTile={selectTile}
              onMoveTileStart={handleMoveTileStart}
              onMoveTile={handleMoveTile}
              onMoveTileEnd={handleMoveTileEnd}
              onMoveLayerStart={handleMoveLayerStart}
              onMoveLayerPixels={handleMoveLayerPixels}
              onMoveLayerEnd={handleMoveLayerEnd}
              onOpenTileContextMenu={(tileId, x, y) => setContextMenu({ tileId, x, y })}
              onStrokeStart={handleStrokeStart}
              onStrokeMove={handleStrokeMove}
              onStrokeEnd={handleStrokeEnd}
              onPickColor={setForeground}
              onStatus={setStatus}
              onViewChange={setEditorView}
              onHoverInfo={setHoverInfo}
              onTransformMatrixChange={handleTransformMatrixChange}
              onTransformCommit={commitTransform}
              onTransformCancel={cancelTransform}
            />
          ) : (
            <div className="empty-workspace">
              <div className="empty-workspace-title">Tilingo</div>
              <p>尚未打开画布。新建画布以设置像素尺寸，网格辅助线在首选项中设置。</p>
              <button type="button" className="primary" onClick={() => { setDialogError(''); setDialog('new-canvas'); }}>新建画布</button>
            </div>
          )}
        </section>
        <div
          className="dock-splitter"
          onPointerDown={(e) => { splitterRef.current = { startX: e.clientX, startWidth: dockWidth }; }}
          title="拖拽调整面板宽度"
        />
        <aside
          ref={dockColumnRef}
          className={`dock-column ${dockDrag && dockDrag.index !== null ? 'snap-target' : ''}`}
          style={{ '--dock-width': `${dockWidth}px` } as React.CSSProperties}
        >
          {dockOrder.map((panel) => {
            const common = {
              sectionRef: (el: HTMLElement | null) => { panelElsRef.current[panel] = el; },
              height: panelHeights[panel],
              fill: panel === fillPanel,
              bodyInert: !doc,
              open: !collapsedPanels.includes(panel),
              onToggle: () => setCollapsedPanels((prev) => (prev.includes(panel) ? prev.filter((p) => p !== panel) : [...prev, panel])),
              dragging: dockDrag?.source === 'dock' && dockDrag.panel === panel,
              onHeaderPointerDown: (e: React.PointerEvent<HTMLDivElement>) => handlePanelHeaderPointerDown(panel, e),
              onResizePointerDown: (e: React.PointerEvent<HTMLDivElement>) => handlePanelResizePointerDown(panel, e),
            };
            if (panel === 'color') return (
            <DockPanel key={panel} {...common} title="颜色">
              <ColorPanel
                foreground={foreground}
                background={background}
                onSetForeground={setForeground}
                onSetBackground={setBackground}
                onSwapColors={swapColors}
                onCanvasPick={() => handleSelectTool('picker')}
              />
            </DockPanel>
            );
            if (panel === 'layers') return (
            <DockPanel key={panel} {...common} title="图层" actions={<span className="hint">{doc?.layers.length ?? 0} 层</span>}>
              <LayerPanel
                layers={doc?.layers ?? []}
                activeLayerId={activeLayerId}
                onSelectLayer={setActiveLayerId}
                onAddPixelLayer={handleAddPixelLayer}
                onAddTileLayer={handleAddTileLayer}
                onAddReferenceLayer={() => { setDialogError(''); setDialog('new-reference'); }}
                onImportReference={() => fileInputRef.current?.click()}
                onDeleteLayer={() => activeLayer && handleDeleteLayer(activeLayer.id)}
                onToggleLayer={handleToggleLayer}
                onReorderLayer={handleReorderLayer}
                onOpacity={handleOpacity}
              />
            </DockPanel>
            );
            if (panel === 'tiles') return (
            <DockPanel key={panel} {...common} title="Tile 集" actions={<button type="button" className="small-btn" disabled={!doc} onClick={() => { setDialogError(''); setDialog('new-tile'); }}>+ 新建</button>}>
              <TileSetPanel
                tiles={doc ? allTiles(doc) : []}
                activeTileId={activeTileId}
                onSelectTile={selectTile}
                onEnterEdit={selectTile}
                onAddTile={() => { setDialogError(''); setDialog('new-tile'); }}
                onContextMenu={(tileId, x, y) => setContextMenu({ tileId, x, y })}
              />
            </DockPanel>
            );
            if (panel === 'palette') return (
            <DockPanel key={panel} {...common} title="调色板">
              <PalettePanel foreground={foreground} onSetForeground={setForeground} onSetBackground={setBackground} onCanvasPick={() => handleSelectTool('picker')} />
            </DockPanel>
            );
            return null;
          })}
          {dockDrag && dockDrag.index !== null && (() => {
            const others = dockOrder
              .filter((p) => p !== dockDrag.panel)
              .map((p) => panelElsRef.current[p])
              .filter((el): el is HTMLElement => !!el);
            const last = others[others.length - 1];
            const top = dockDrag.index < others.length ? others[dockDrag.index].offsetTop : last ? last.offsetTop + last.offsetHeight : 0;
            return <div className="dock-drop-indicator" style={{ top: Math.max(0, top - 2) }} />;
          })()}
        </aside>
        {dockDrag?.source === 'dock' && (
          <div ref={placeDockGhost} className="dock-drag-ghost">
            <strong>{PANEL_TITLES[dockDrag.panel]}</strong>
            <span>{dockDrag.index !== null ? '松开：停靠到此处' : '松开：脱离为浮动窗口'}</span>
          </div>
        )}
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
          mode: doc ? (activeLayer?.type === 'tile' ? 'Tile 图层' : activeLayer?.type === 'pixel' && activeLayer.role === 'reference' ? `参考图 ${activeLayer.resolutionScale}×` : '像素图层') : '无画布',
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
      {dialog === 'new-reference' && (
        <ModalDialog
          title="新增参考图图层"
          confirmLabel="创建图层"
          onCancel={() => setDialog(null)}
          onConfirm={() => {
            const s = Number(newReferenceScale);
            if (!Number.isInteger(s) || s < 2 || s > MAX_RESOLUTION_SCALE) {
              setDialogError(`分辨率倍率需为 2–${MAX_RESOLUTION_SCALE} 的整数`);
              return;
            }
            setDialog(null);
            setDialogError('');
            handleAddReferenceLayer();
          }}
          error={dialogError}
          fields={[
            { label: '分辨率倍率', value: newReferenceScale, onChange: setNewReferenceScale, unit: `2–${MAX_RESOLUTION_SCALE} 倍画布分辨率` },
          ]}
        />
      )}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          void importImageFiles(files);
        }}
      />
      {contextMenu && <ContextMenu x={contextMenu.x} y={contextMenu.y} items={contextItems} onClose={() => setContextMenu(null)} />}
    </div>
  );
}
