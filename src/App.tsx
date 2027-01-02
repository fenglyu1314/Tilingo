import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { finishTask, startupProgress, startupTasks, type StartupTask } from './model/startup';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { emitTo, listen } from '@tauri-apps/api/event';
import { EditorPanel, supportsTempPicker, TILE_DIRECT_WRITE_NOTICE, type HoverInfo, type StrokeColorSource, type StrokeTarget, type ViewCommand } from './editor/EditorPanel';
import { chooseFile, droppedProjects, projectPathKey, isTauri, loadDocument, loadTemplateLibraryModels, openTemplatesWindow, readClipboardMarker, saveDocument, savePng, writeClipboardPixels } from './ipc/commands';
import {
  bytesToBase64,
  deserializeTilemaps,
  emitTilesUpdated,
  listenCreateTilemap,
  listenTilemapReady,
  listenTilemapUpdate,
  openPreviewWindow,
  openSettingsWindow,
  emitSettingsSync,
  emitShortcutsSync,
  serializeTilemaps,
  setMainTitle,
  type SerializedTileAsset,
  type SettingsUpdatePayload,
  type ShortcutsPayload,
} from './ipc/events';
import {
  applyShortcuts,
  commandBindingFromEvent,
  DEFAULT_SHORTCUTS,
  diffShortcuts,
  holdBindingFromEvent,
  isModifierHeld,
  isModifierName,
  loadShortcuts,
  resolveShortcuts,
  saveShortcuts,
  type ShortcutId,
  type ShortcutMap,
} from './ipc/shortcuts';
import {
  closePanelWindow,
  DEFAULT_DOCK_ORDER,
  DOCK_PANEL_MAX_HEIGHT,
  emitPanelSync,
  LAYOUT_VERSION,
  loadLayout,
  openPanelWindow,
  PANEL_IDS,
  PANEL_MIN_HEIGHTS,
  PANEL_TITLES,
  saveLayout,
  type PanelAction,
  type PanelDragPayload,
  type PanelGeometry,
  type PaletteActionPayload,
  type PanelId,
  type PanelSyncPayload,
  type PanelWindowPlacement,
  type PersistedLayout,
} from './ipc/panels';
import { loadPaletteLibrary, savePaletteLibrary } from './ipc/palettes';
import { DEFAULT_CANVAS_SIZE, DEFAULT_CHECKER_SIZE, DEFAULT_GRID_COLOR, DEFAULT_GRID_SIZE, DEFAULT_SETTINGS, DEFAULT_UNDO_DEPTH, loadSettings, saveSettings, type AppSettings } from './ipc/settings';
import { applyCheckerSize, applyGridSize, applyTheme, emitCheckerChanged, emitGridSizeChanged, emitThemeChanged, resolveFromSettings } from './theme/store';
import type { ThemePreset } from './theme/presets';
import type { ThemeTokens } from './theme/tokens';
import {
  MAX_RESOLUTION_SCALE,
  allTiles,
  blendLayer,
  cloneDocument,
  clonePixelLayer,
  duplicateTiles, cloneTileInstance, selectTileRect, hasManualTileReferences,
  clearPixels,
  compositeCanvas,
  compositeCanvasDocument,
  createEmptyDocument, newId,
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
  clipSelection,
  combineSelection,
  inSelection,
  isReferenceLayer,
  resampleRgba,
  selectionFromRect,
  transformedSessionSelection,
  cutTransformSource,
  writeTransformResult,
  translateLayer,
  translateSelection,
  type PixelWriteMask,
} from './model/document';
import { scheduleRecovery, type RecoveryCandidate } from './model/recovery';
import { DocumentSessions } from './model/history';
import {
  activePalette, appendPaletteColor, createPalette, defaultPaletteLibrary,
  clampSwatchSize, DEFAULT_PALETTE_HEX, makePalettePreview, MAX_PALETTE_COLORS,
  paletteSnapshot, parseHexColor,
  rgbaKey, rgbaToHex, sortPaletteColors, type Palette, type PaletteLibrary,
} from './model/palette';
import { deserializeDocument, serializeDocument } from './model/serialize';
import {
  type AffineMatrix, type BrushShape, type CanvasDocument, type CanvasLayer, type EditorTool, type FloatingPixels, type Id,
  type PixelLayer, type RGBA, type SelectionMask, type SelectionMode, type SelectionRect, type TerrainSetDef, type TileInstance,
  type TileTerrainConfig, type TransformSession, type TransformSource, type ViewTransform,
} from './types';

interface ClipboardPixels extends TransformSource {
  scale: number;
  /** 复制时选区包围盒在画布世界坐标中的左上角，供偏移 / 原地粘贴定位 */
  originX: number;
  originY: number;
  /** 复制时的选区位图（世界坐标）；null 表示整层复制 */
  selection: SelectionMask | null;
  /** 是否来自剪切（源像素已清除并独立记撤销） */
  cut: boolean;
  /** 写入系统剪贴板时附带的标记；空串表示系统剪贴板不可写，仅软件内可用 */
  marker: string;
}

/** PS 式面板拖动状态：index 为停靠列插入位置，null 表示松手将脱离（D-025） */
interface DockDragState {
  panel: PanelId;
  source: 'dock' | 'float';
  index: number | null;
}

/** 空选区：位图选区以 null 表示无选区 */
const EMPTY_SELECTION: SelectionMask | null = null;

const DOCK_SNAP_MARGIN = 48;
const DOCK_DRAG_SLOP = 4;
const DOCK_PANEL_GAP = 3; // 与 .dock-column 的 gap 一致

interface DockLayoutResult {
  /** 固定面板的高度；fill 面板不在此表中，由 flex 吸收剩余高度 */
  heights: Partial<Record<PanelId, number>>;
  fillPanel: PanelId | null;
}

/** 按各面板最小高度求解停靠列高度；总高不足时关闭填充并整列滚动（D-062） */
function resolveDockLayout(
  columnHeight: number,
  order: PanelId[],
  collapsed: PanelId[],
  saved: Partial<Record<PanelId, number>>,
): DockLayoutResult {
  const visible = order.filter((p) => !collapsed.includes(p));
  if (visible.length === 0 || columnHeight <= 0) return { heights: {}, fillPanel: null };
  const desired = (p: PanelId) => Math.min(DOCK_PANEL_MAX_HEIGHT, Math.max(PANEL_MIN_HEIGHTS[p], saved[p] ?? PANEL_MIN_HEIGHTS[p]));
  const available = columnHeight - (visible.length - 1) * DOCK_PANEL_GAP;
  const sumMin = visible.reduce((sum, p) => sum + PANEL_MIN_HEIGHTS[p], 0);
  const heights: Partial<Record<PanelId, number>> = {};
  if (sumMin > available) {
    for (const p of visible) heights[p] = desired(p);
    return { heights, fillPanel: null };
  }
  const fixed = visible.slice(0, -1);
  const fill = visible[visible.length - 1];
  const slack = available - sumMin;
  const extras = fixed.map((p) => desired(p) - PANEL_MIN_HEIGHTS[p]);
  const totalExtra = extras.reduce((sum, v) => sum + v, 0);
  const scale = totalExtra > slack ? slack / totalExtra : 1;
  fixed.forEach((p, i) => { heights[p] = Math.floor(PANEL_MIN_HEIGHTS[p] + extras[i] * scale); });
  return { heights, fillPanel: fill };
}

interface PasteDestination {
  kind: 'canvas' | 'tile';
  layerId: Id;
  tileId?: Id;
  width: number; // 可编辑可视区域：画布 W×H 或 Tile 宽高
  height: number;
  originX: number; // 可编辑区域在画布世界坐标中的左上角（Tile 为其位置）
  originY: number;
  scale: number; // 目标缓冲倍率
  label: string;
}

interface ImportQueueItem {
  source: TransformSource;
  name: string;
  visualWidth: number;
  visualHeight: number;
  destination?: PasteDestination; // 无则导入为新参考图图层
  scale?: number;
  centerWorld?: { x: number; y: number }; // 外部粘贴无坐标时的落点（视口中心）
}
import {
  ContextMenu, DEFAULT_NEW_CANVAS_CUSTOM_BG, ModalDialog, NEW_CANVAS_BG_COLORS, NewCanvasDialog,
  type ContextMenuItem, type NewCanvasBgMode,
} from './ui/Dialogs';
import { DockPanel } from './ui/DockPanel';
import { Home } from './ui/Home';
import { filename, pinnedFirst, useRecent } from './ipc/recent';
import { MenuBar, type MenuGroup } from './ui/MenuBar';
import { ColorPanel, LayerPanel, PalettePanel, TileSetPanel } from './ui/Panels';
import { ExtractPaletteDialog, type ExtractTarget } from './ui/PaletteDialogs';
import { StatusBar } from './ui/StatusBar';
import { TerrainSetDialog } from './ui/tiles/TerrainSetDialog';
import { paintRule, type TerrainPaintTarget, type TerrainPaintValue, type TileTerrainPaint } from './ui/tiles/TileTerrainEditor';
import { missingCombination } from './tiles/tilemap/scene';
import { completeRule, compileRulesFromTiles, defaultTileTerrain } from './tiles/autotile/godot';
import { NewTileDialog, type NewTileResult } from './ui/tiles/NewTileDialog';
import {
  createBuiltinTemplates, findTemplateOrigin,
  templateGridPositions, type TileDraft, type TileTemplate,
} from './tiles/templates/model';
import { createAutoLayer, createTilemap } from './tiles/tilemap/model';
import { ToolOptionsBar } from './ui/ToolOptionsBar';
import { TOOL_NAMES, ToolRail } from './ui/ToolRail';

/** 工具状态单一来源（方案 A）：画布、工具箱、工具选项栏、状态栏共用同一份判定 */
interface ToolState {
  /** 当前生效工具（含临时切换与自由变换） */
  effectiveTool: EditorTool;
  /** 临时切换前的持久工具 */
  baseTool: EditorTool;
  temporary: boolean;
  /** 触发临时切换的按键名；非临时态为 null */
  tempKey: string | null;
}

/** 优先级：自由变换 > 临时抓手 > 临时选择 > 临时吸管 > 持久工具 */
function resolveToolState(args: {
  tool: EditorTool;
  transform: TransformSession | null;
  spaceHeld: boolean;
  tempSelect: boolean;
  tempPicker: boolean;
  canPaint: boolean;
  shortcuts: ShortcutMap;
}): ToolState {
  const baseTool = args.tool;
  const make = (effectiveTool: EditorTool, tempKey: string | null): ToolState => ({
    effectiveTool,
    baseTool,
    temporary: effectiveTool !== baseTool,
    tempKey: effectiveTool !== baseTool ? tempKey : null,
  });
  if (args.transform) return make('transform', null);
  if (args.spaceHeld) return make('hand', args.shortcuts['hold.pan'] ?? null);
  if (args.tempSelect) return make('select', args.shortcuts['hold.tempSelect'] ?? null);
  if (args.tempPicker && args.canPaint && supportsTempPicker(baseTool)) return make('picker', args.shortcuts['hold.tempPicker'] ?? null);
  return make(baseTool, null);
}

export default function App() {
  const [startupPending, finishStartupTask] = useReducer(finishTask, Object.keys(startupTasks) as StartupTask[]);
  const restorePanels = useRef<PanelGeometry[]>([]);
  const [workspaceReady, setWorkspaceReady] = useState(false);
  // 隐藏的 WebView 可能暂停动画帧。等待 React 提交包含最后一项结果的界面即可交接。
  useEffect(() => {
    if (!isTauri()) return;
    let live = true;
    void invoke('startup_progress', startupProgress(startupPending)).then(() => {
      if (!live || startupPending.length) return;
      setWorkspaceReady(true);
    }).catch(error => console.error('无法更新启动窗口', error));
    return () => { live = false; };
  }, [startupPending]);
  const [documents, setDocuments] = useState<CanvasDocument[]>([]);
  const [activeDocId, setActiveDocId] = useState<Id | null>(null);
  const [tool, setTool] = useState<EditorTool>('brush');
  const [sampleAllLayers, setSampleAllLayers] = useState(false);
  const [brushSize, setBrushSize] = useState(1);
  const [brushShape, setBrushShape] = useState<BrushShape>('circle');
  const [selectionMode, setSelectionMode] = useState<SelectionMode>('replace');
  /** 选区按画布分别保存，不进入文档、序列化与撤销栈 */
  const [selectionByDoc, setSelectionByDoc] = useState<Record<Id, SelectionMask | null>>({});
  const [bucketTolerance, setBucketTolerance] = useState(0);
  const [bucketContiguous, setBucketContiguous] = useState(true);
  const [tempSelect, setTempSelect] = useState(false);
  const [tempPicker, setTempPicker] = useState(false);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [shortcuts, setShortcuts] = useState<ShortcutMap>(DEFAULT_SHORTCUTS);
  const shortcutsRef = useRef(shortcuts);
  shortcutsRef.current = shortcuts;
  /** Windows 宿主 Alt 物理键权威状态；null 表示尚未收到宿主事件，回退 DOM 键盘状态 */
  const nativeAltRef = useRef<boolean | null>(null);
  /** 提示文案中的按键名，随快捷键配置变化（D-033） */
  const keyLabel = (id: ShortcutId) => shortcutsRef.current[id] ?? '未设置';
  /** 选择工具拖动 / Alt 拖动产生的悬浮像素（D-032），退出选区状态写入前不进入文档 */
  const [floating, setFloating] = useState<FloatingPixels | null>(null);
  /** 非阻塞提示浮层（D-034）：尝试在 Tile 图层直接写入像素时显示 */
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const lastNoticeAtRef = useRef(0);
  const floatingRef = useRef(floating);
  floatingRef.current = floating;
  const [foreground, setForeground] = useState<RGBA>([240, 220, 130, 255]);
  const [background, setBackground] = useState<RGBA>([29, 43, 83, 255]);
  /** 调色板库（D-037）：主窗口为权威，持久化到 palettes.json */
  const [paletteLib, setPaletteLib] = useState<PaletteLibrary>(defaultPaletteLibrary);
  const paletteLibRef = useRef(paletteLib);
  paletteLibRef.current = paletteLib;
  const paletteLibLoadedRef = useRef(false);
  const [paletteDialog, setPaletteDialog] = useState<
    | null
    | { kind: 'name'; mode: 'create' | 'rename'; title: string; confirmLabel: string; value: string }
    | { kind: 'confirm'; title: string; description: string; confirmLabel: string; action: () => void }
    | { kind: 'extract'; source: 'canvas' | 'image' }
  >(null);
  const [paletteDialogError, setPaletteDialogError] = useState('');
  const [paletteDialogName, setPaletteDialogName] = useState('');
  const [themeId, setThemeId] = useState<string>('dark');
  const [themeOverrides, setThemeOverrides] = useState<Partial<ThemeTokens>>({});
  const [customThemes, setCustomThemes] = useState<ThemePreset[]>([]);
  const [autoSaveSeconds, setAutoSaveSeconds] = useState(DEFAULT_SETTINGS.autoSaveSeconds);
  const [undoDepth, setUndoDepth] = useState(DEFAULT_UNDO_DEPTH);
  const [defaultCanvasWidth, setDefaultCanvasWidth] = useState(DEFAULT_CANVAS_SIZE);
  const [defaultCanvasHeight, setDefaultCanvasHeight] = useState(DEFAULT_CANVAS_SIZE);
  const [checkerSize, setCheckerSize] = useState(DEFAULT_CHECKER_SIZE);
  const [gridSize, setGridSize] = useState(DEFAULT_GRID_SIZE);
  const [gridColor, setGridColor] = useState(DEFAULT_GRID_COLOR);
  const [activeLayerId, setActiveLayerId] = useState<Id | null>(null);
  const [tileIds, setTileIds] = useState<Id[]>([]);
  const activeTileId = tileIds.at(0) ?? null;
  const setActiveTileId = useCallback((id: Id | null) => setTileIds(id ? [id] : []), []);
  const tileClipboard = useRef<{ docId: Id; tiles: TileInstance[] } | null>(null);
  const [activeTileLayerId, setActiveTileLayerId] = useState<Id | null>(null);
  /** Tile 集面板的邻接位涂色模式与地形画笔 */
  const [paintState, setPaintState] = useState<TileTerrainPaint>({ active: false, brush: 0 });
  /** 模板库（自带槽位与邻接位数据，由模板管理窗口维护） */
  const [templates, setTemplates] = useState<TileTemplate[]>(() => createBuiltinTemplates());
  /** 仅从新建 Tile 进入管理器时保留该次对话框的选中回调。 */
  const templateTargetRef = useRef<((id: string) => void) | null>(null);
  const paintStrokeRef = useRef<CanvasDocument | null>(null);
  const paintStrokePushedRef = useRef(false);
  /** Tile 单独编辑模式（D-030）：非空时视口只编辑该 Tile，父画布淡化为背景 */
  const [repeat, setRepeat] = useState(false);
  const [actualSize, setActualSize] = useState(false);
  const [neighbors, setNeighbors] = useState<(Id | null)[] | null>(null);
  const [isolatedTileId, setIsolatedTileId] = useState<Id | null>(null);
  const [renderTick, setRenderTick] = useState(0);
  const [status, setStatus] = useState('就绪');
  const [editorView, setEditorView] = useState<ViewTransform>({ scale: 2, offsetX: 80, offsetY: 80 });
  const viewportRef = useRef({ view: editorView, width: 800, height: 600 });
  /** 当前视口中心对应的画布世界坐标（无坐标的外部粘贴落点） */
  const viewCenterWorld = (): { x: number; y: number } => {
    const { view, width, height } = viewportRef.current;
    return { x: (width / 2 - view.offsetX) / view.scale, y: (height / 2 - view.offsetY) / view.scale };
  };
  const [hoverInfo, setHoverInfo] = useState<HoverInfo>({ worldX: null, worldY: null, pixelX: null, pixelY: null });
  const [viewCommand, setViewCommand] = useState<ViewCommand | undefined>(undefined);
  const [transform, setTransform] = useState<TransformSession | null>(null);
  const [dialog, setDialog] = useState<'new-canvas' | 'new-tile' | 'new-reference' | 'terrain-set' | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; tileId: Id } | null>(null);
  const [dockWidth, setDockWidth] = useState(300);
  const [dockOrder, setDockOrder] = useState<PanelId[]>(DEFAULT_DOCK_ORDER);
  const [floatingPanels, setFloatingPanels] = useState<PanelId[]>([]);
  const [panelHeights, setPanelHeights] = useState<Partial<Record<PanelId, number>>>({});
  const [collapsedPanels, setCollapsedPanels] = useState<PanelId[]>([]);
  const [dockColumnHeight, setDockColumnHeight] = useState(0);
  const [dockDrag, setDockDrag] = useState<DockDragState | null>(null);

  const [newGeometry, setNewGeometry] = useState<'ortho' | 'iso'>('ortho');
  const [newCanvasName, setNewCanvasName] = useState('未命名画布');
  const [newCanvasWidth, setNewCanvasWidth] = useState('512');
  const [newCanvasHeight, setNewCanvasHeight] = useState('512');
  const [newCanvasBgMode, setNewCanvasBgMode] = useState<NewCanvasBgMode>('transparent');
  const [newCanvasCustomBg, setNewCanvasCustomBg] = useState<RGBA>(DEFAULT_NEW_CANVAS_CUSTOM_BG);
  const newTileName = '草泥';
  const [newReferenceScale, setNewReferenceScale] = useState('2');
  const [dialogError, setDialogError] = useState('');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const importQueueRef = useRef<ImportQueueItem[]>([]);
  const internalClipboardRef = useRef<ClipboardPixels | null>(null);
  const clipboardWriteRef = useRef<Promise<void> | null>(null);
  const clipboardSeqRef = useRef(0);
  const pasteInPlaceGuardRef = useRef(0);
  const toolBeforeTransformRef = useRef<EditorTool>('select');
  const commandSeq = useRef(0);
  const [sessions] = useState(() => new DocumentSessions());
  const historyRef = useRef(sessions.get(''));
  historyRef.current = sessions.get(activeDocId ?? '');
  const movingRef = useRef<Id | null>(null);
  const strokeRef = useRef<{ layer: PixelLayer; before: Uint8ClampedArray; tileId?: Id; docId: Id } | null>(null);
  const dirty = (id: Id) => sessions.get(id).dirty || (id === activeDocId && !!(transform || floating));
  useEffect(() => {
    if (activeDocId) sessions.get(activeDocId).activeLayer = activeLayerId;
  }, [activeDocId, activeLayerId, sessions]);
  const [, forceHistoryState] = useState(0);
  const refreshHistory = () => forceHistoryState((v) => v + 1);

  const doc = documents.find((d) => d.id === activeDocId) ?? null;
  const swapColors = () => { setForeground(background); setBackground(foreground); };
  const docRef = useRef(doc);
  docRef.current = doc;
  const docTitleName = doc ? doc.name + (dirty(doc.id) ? ' *' : '') : null;
  useEffect(() => { void setMainTitle(docTitleName).catch(() => {}); }, [docTitleName]);
  const documentsRef = useRef(documents);
  documentsRef.current = documents;
  const foregroundRef = useRef(foreground);
  foregroundRef.current = foreground;
  const backgroundRef = useRef(background);
  backgroundRef.current = background;
  /** 当前笔画颜色：落笔时按键决定，整笔不随颜色面板变化 */
  const strokeColorRef = useRef<RGBA>(foreground);
  /** 直线预览底图：直线拖动中目标层的落笔前像素，每次移动先按上次脏矩形恢复再重画；笔画结束清空 */
  const lineBaseRef = useRef<{ layer: PixelLayer; rgba: Uint8ClampedArray; dirty: { x0: number; y0: number; x1: number; y1: number } | null } | null>(null);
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
  const selectionMask = (sel: SelectionMask | null, originX = 0, originY = 0, scale = 1): PixelWriteMask | undefined => {
    if (!sel) return undefined;
    return (x, y) => inSelection(sel, Math.floor(x / scale) + originX, Math.floor(y / scale) + originY);
  };

  const updateSelection = (next: SelectionMask | null) => {
    const id = docRef.current?.id;
    if (!id) return;
    selectionRef.current = next;
    setSelectionByDoc((prev) => ((prev[id] ?? EMPTY_SELECTION) === next ? prev : { ...prev, [id]: next }));
  };
  const brushSizeRef = useRef(brushSize);
  brushSizeRef.current = brushSize;
  const brushShapeRef = useRef(brushShape);
  brushShapeRef.current = brushShape;
  const historyStateRef = useRef({ canUndo: false, canRedo: false });
  historyStateRef.current = { canUndo: historyRef.current.canUndo, canRedo: historyRef.current.canRedo };

  const activeLayer = doc ? findCanvasLayerById(doc.layers, activeLayerId) : undefined;
  const activeTile = doc ? getTileById(doc, activeTileId) : undefined;
  const isolatedTile = doc ? getTileById(doc, isolatedTileId) : undefined;
  const tileLayer = !isolatedTile && activeLayer?.type === 'tile' ? activeLayer : undefined;
  const selectedIds = useMemo(() => new Set(tileIds), [tileIds]);
  const selectedTiles = useMemo(() => tileLayer?.tiles.filter(t => selectedIds.has(t.id)) ?? [], [tileLayer, selectedIds]);
  useEffect(() => {
    if (!isolatedTile && tileIds.length !== selectedTiles.length) setTileIds(selectedTiles.map(t => t.id));
  }, [isolatedTile, tileIds, selectedTiles]);
  const isolatedTileRef = useRef(isolatedTile);
  isolatedTileRef.current = isolatedTile;
  /** 单独编辑时图层面板的当前图层：Tile 内部激活图层（D-031） */
  const activeTileLayer = isolatedTile
    ? (isolatedTile.layers.find((l) => l.id === activeTileLayerId) ?? isolatedTile.layers[isolatedTile.layers.length - 1])
    : undefined;
  useEffect(() => {
    setRepeat(false);
    if (!isolatedTileId) setNeighbors(null);
  }, [activeDocId, isolatedTileId]);
  const [hideReferences, setHideReferences] = useState(false);
  const [peekReference, setPeekReference] = useState(false);
  useEffect(() => {
    const release = () => setPeekReference(false);
    window.addEventListener('blur', release);
    return () => window.removeEventListener('blur', release);
  }, []);
  useEffect(() => setPeekReference(false), [activeDocId, isolatedTileId, transform?.targetLayerId]);
  useEffect(() => setHideReferences(false), [activeDocId, isolatedTileId, transform?.targetLayerId]);
  const editLayer = isolatedTile ? activeTileLayer : activeLayer;
  const editMode = !doc ? '无画布' : !editLayer ? '未选择图层' : editLayer.type === 'tile' ? 'Tile 图层'
    : editLayer.role === 'reference' ? '参考图 ' + editLayer.resolutionScale + '× · 不参与导出' : '像素图层';
  useEffect(() => {
    if (doc && !activeLayer && doc.layers.length) setActiveLayerId(doc.layers.at(-1)!.id);
  }, [doc, activeLayer]);
  const canPaint = !!doc && (isolatedTile ? !isReferenceLayer(activeTileLayer) : !isReferenceLayer(activeLayer));
  const transformRef = useRef(transform);
  transformRef.current = transform;
  const canPaintRef = useRef(canPaint);
  canPaintRef.current = canPaint;
  const toolState = resolveToolState({ tool, transform, spaceHeld, tempSelect, tempPicker, canPaint, shortcuts });

  /** 弹出提示：短时显示并写到状态栏；连续尝试时 1.2s 内只弹一次，避免刷屏 */
  const showNotice = (text: string) => {
    const now = Date.now();
    setStatus(text);
    if (now - lastNoticeAtRef.current < 1200) return;
    lastNoticeAtRef.current = now;
    setNotice(text);
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(null), 2600);
  };

  const recent = useRecent(showNotice, workspaceReady);
  const clearRecent = useRef<HTMLDialogElement>(null);
  const showClearRecent = () => clearRecent.current?.showModal();
  const editing = !!doc;
  useEffect(() => {
    if (!workspaceReady || !isTauri()) return;
    void invoke('set_panels_visible', { visible: editing }).catch(error => console.error(error));
    if (!editing) return;
    for (const { panel, x, y, width, height } of restorePanels.current) {
      void openPanelWindow(panel, { x, y, width, height });
      setTimeout(() => void emitPanelSync(panel, buildPanelSyncRef.current(panel)), 400);
    }
    restorePanels.current = [];
  }, [workspaceReady, editing]);

  /** 主画布是否激活 Tile 图层（此时 Tile 内部像素不可直接写入，D-034） */
  const isTileLayerActive = (current: CanvasDocument | null): boolean =>
    !!current && !isolatedTileRef.current && findCanvasLayerById(current.layers, activeLayerId)?.type === 'tile';

  const sendViewCommand = useCallback((kind: ViewCommand['kind']) => {
    commandSeq.current += 1;
    setViewCommand({ kind, seq: commandSeq.current });
  }, []);

  /**
   * 静默结束自由变换会话（不写入像素），同步清空 ref，保证同一事件内后续逻辑立即看到「无会话」。
   * 只依赖 ref 与 setter，可在任意闭包中安全调用。
   */
  const dropTransform = useCallback((): boolean => {
    if (!transformRef.current) return false;
    transformRef.current = null;
    importQueueRef.current = [];
    setTransform(null);
    setTool(toolBeforeTransformRef.current === 'transform' ? 'select' : toolBeforeTransformRef.current);
    return true;
  }, []);

  const commit = useCallback((next: CanvasDocument, before?: CanvasDocument, skipHistory = false) => {
    // 变换期间任何文档修改（增删图层、显隐、新建 Tile 等）都先结束变换：
    // 否则提交变换时以变换前快照为底，会把这些修改覆盖掉
    dropTransform();
    if (!skipHistory) historyRef.current.push(before ?? docRef.current!);
    setDocuments((prev) => prev.map((d) => (d.id === next.id ? next : d)));
    docRef.current = next;
    setRenderTick((t) => t + 1);
    refreshHistory();
  }, []);

  const broadcastTiles = useCallback((target: CanvasDocument | null, tileId: Id | null = null) => {
    if (!target) { void emitTilesUpdated(null); return; }
    const assets: SerializedTileAsset[] = allTiles(target).map((t) => ({
      id: t.id,
      name: t.name,
      width: t.width,
      height: t.height,
      rgba: bytesToBase64(compositeCanvas(t)),
      terrain: t.terrain,
    }));
    void emitTilesUpdated({
      docId: target.id,
      docName: target.name,
      terrainSet: target.terrainSet,
      tilemaps: serializeTilemaps(target.tilemaps),
      tiles: assets,
      selectedTileId: tileId,
    });
  }, []);

  const selectTile = useCallback((id: Id | null) => {
    const parent = id && docRef.current?.layers.find(l => l.type === 'tile' && l.tiles.some(t => t.id === id));
    if (parent) setActiveLayerId(parent.id);
    setActiveTileId(id);
    const target = id && docRef.current ? getTileById(docRef.current, id) : undefined;
    if (target) setActiveTileLayerId(target.layers[target.layers.length - 1]?.id ?? null);
  }, []);

  // 地图不改像素。同步临时操作的基准，避免地图更新取消变换或在确认时被旧快照覆盖。
  const commitMaps = useCallback((current: CanvasDocument, next: CanvasDocument) => {
    historyRef.current.pushMaps(current.tilemaps);
    const t = transformRef.current;
    if (t && t.beforeDoc.id === current.id) {
      const updated = { ...t, beforeDoc: { ...t.beforeDoc, tilemaps: next.tilemaps } };
      transformRef.current = updated;
      setTransform(updated);
    }
    const f = floatingRef.current;
    if (f?.beforeDoc && f.docId === current.id) {
      const updated = { ...f, beforeDoc: { ...f.beforeDoc, tilemaps: next.tilemaps } };
      floatingRef.current = updated;
      setFloating(updated);
    }
    docRef.current = next;
    setDocuments(prev => prev.map(d => d.id === next.id ? next : d));
    broadcastTiles(next, activeTileId);
  }, [broadcastTiles, activeTileId]);

  // 独立 tilemap 窗口就绪 / 回传地图修改（D-057）：主窗口为权威
  useEffect(() => listenTilemapReady(() => broadcastTiles(docRef.current, activeTileId)), [broadcastTiles, activeTileId]);
  useEffect(() => listenTilemapUpdate((payload) => {
    const cur = docRef.current;
    if (!cur || payload.docId !== cur.id) return;
    const next: CanvasDocument = { ...cur, tilemaps: deserializeTilemaps(payload.tilemaps) };
    commitMaps(cur, next);
  }), [commitMaps]);
  useEffect(() => listenCreateTilemap((payload) => {
    const cur = docRef.current;
    if (!cur || payload.docId !== cur.id) return;
    const set = cur.terrainSet;
    const map = createTilemap({
      name: payload.name,
      geometry: set.geometry ?? 'ortho',
      cellWidth: set.tileWidth,
      cellHeight: set.tileHeight,
      width: payload.width,
      height: payload.height,
    });
    map.layers.push(createAutoLayer(map, set.id, '自动地块', set.baseTerrain));
    const next: CanvasDocument = { ...cur, tilemaps: [...cur.tilemaps, map] };
    commitMaps(cur, next);
    setStatus(`已新建 Tilemap「${map.name}」`);
  }), [commitMaps]);

  // 单独编辑的 Tile 不复存在（被删除、撤销到创建前、切换 / 关闭画布）时自动退出
  useEffect(() => {
    if (isolatedTileId && !isolatedTile) setIsolatedTileId(null);
  }, [isolatedTileId, isolatedTile]);

  // 兜底：自由变换会话只属于发起它的画布，活动画布变化（含全部关闭）时一律结束
  useEffect(() => {
    if (transformRef.current && transformRef.current.beforeDoc.id !== activeDocId) dropTransform();
  }, [activeDocId, transform, dropTransform]);

  /**
   * 画布级切换（新建 / 关闭当前 / 切换标签 / 加载）前退出所有与当前画布绑定的临时状态：
   * 自由变换会话（放弃）、悬浮像素（commit 写入或 drop 丢弃）、Tile 单独编辑、临时选择 / 吸管、右键菜单。
   */
  function exitTransientStates(floatingMode: 'commit' | 'drop') {
    if (dropTransform()) setStatus('已取消自由变换');
    if (floatingMode === 'commit') commitFloating();
    else { floatingRef.current = null; setFloating(null); }
    setRepeat(false);
    setIsolatedTileId(null);
    setTempSelect(false);
    setTempPicker(false);
    setSpaceHeld(false);
    setContextMenu(null);
  }

  function handleCreateCanvas() {
    const w = Number(newCanvasWidth);
    const h = Number(newCanvasHeight);
    if (!Number.isInteger(w) || w < 1 || w > 8192 || !Number.isInteger(h) || h < 1 || h > 8192) {
      setDialogError('宽高需为 1–8192 的整数像素');
      return;
    }
    if (transformRef.current) { setDialogError('请先确认或取消自由变换'); return; }
    exitTransientStates('commit');
    // gridSize 由首选项「网格」页全局控制，工程记录创建时的网格尺寸
    const bg = newCanvasBgMode === 'custom' ? newCanvasCustomBg : NEW_CANVAS_BG_COLORS[newCanvasBgMode];
    const created = createEmptyDocument(newCanvasName.trim() || '未命名画布', w, h, gridSize, bg);
    created.terrainSet.geometry = newGeometry;
    if (newGeometry === 'iso') created.terrainSet.tileWidth = 64;
    setDocuments((prev) => [...prev, created]);
    setActiveDocId(created.id);
    setActiveLayerId(created.layers[created.layers.length - 1]?.id ?? null);
    setActiveTileId(null);
    setActiveTileLayerId(null);
    refreshHistory();
    setDialog(null);
    setDialogError('');
    setStatus(`已创建画布 ${created.name} (${w}×${h})`);
    broadcastTiles(created);
  }

  function handleCloseCanvas(id: Id) {
    // 关闭当前画布：其上的变换 / 悬浮像素没有写入意义，直接丢弃；关闭其他画布不影响当前画布的会话
    if (activeDocId === id) exitTransientStates('drop');
    else setContextMenu(null);
    const remaining = documents.filter((d) => d.id !== id);
    sessions.close(id);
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
      setActiveLayerId(next ? sessions.get(next.id).activeLayer ?? next.layers.at(-1)?.id ?? null : null);
      setActiveTileId(null);
      setActiveTileLayerId(null);
      broadcastTiles(next);
      refreshHistory();
    }
    setStatus('已关闭画布');
  }

  function addTileDrafts(set: TerrainSetDef, drafts: TileDraft[], label = '已创建') {
    if (!doc || !drafts.length) return;
    const next = cloneDocument(doc);
    let layer = next.layers.find((l): l is NonNullable<typeof tileLayer> => l.type === 'tile' && l.visible && l.id === tileLayer?.id)
      ?? findFirstTileLayer(next);
    if (!layer?.visible) layer = undefined;
    if (!layer) {
      layer = createTileLayer();
      next.layers.push(layer);
    }
    const existing = layer.tiles.map((t) => ({ x: t.x, y: t.y, width: t.width, height: t.height }));
    const origin = findTemplateOrigin(existing);
    const positions = templateGridPositions(drafts.length, set.tileWidth, set.tileHeight, origin.x, origin.y, drafts.length > 16 ? 7 : 4, 0);
    const created = drafts.map((d, i) => {
      const pos = positions[i];
      const tile = createTileInstance(set.tileWidth, set.tileHeight, d.name, pos.x, pos.y, doc.gridSize);
      tile.layers[0].rgba = new Uint8ClampedArray(d.rgba);
      tile.terrain = { ...d.terrain, peeringBits: { ...d.terrain.peeringBits } };
      layer.tiles.push(tile);
      return tile;
    });
    commit(next);
    setActiveLayerId(layer.id);
    setActiveTileId(created[0].id);
    setActiveTileLayerId(created[0].layers[0]?.id ?? null);
    setDialog(null);
    setDialogError('');
    setStatus(`${label} ${created.length} 张 ${set.tileWidth}×${set.tileHeight} Tile`);
    broadcastTiles(next, created[0].id);
    return created[0].id;
  }

  function handleCreateTile(result: NewTileResult) {
    addTileDrafts(result.set, result.drafts, '已按模板创建');
  }

  /** Tile 集「+」号：默认创建单个空白 Tile（默认只参与手动放置） */
  function handleAddBlankTile() {
    if (!doc) return;
    const set = doc.terrainSet;
    const drafts = [{
      name: `Tile ${allTiles(doc).length + 1}`, width: set.tileWidth, height: set.tileHeight,
      rgba: new Uint8ClampedArray(set.tileWidth * set.tileHeight * 4),
      terrain: { ...defaultTileTerrain(set), enabled: false },
    }];
    addTileDrafts(set, drafts, '已创建');
  }

  function handleTerrainChange(tileId: Id, config: TileTerrainConfig, inStroke = false) {
    if (!doc) return;
    const next = cloneDocument(doc);
    for (const layer of next.layers) {
      if (layer.type !== 'tile') continue;
      const target = layer.tiles.find((t) => t.id === tileId);
      if (target) target.terrain = { ...config, peeringBits: { ...config.peeringBits } };
    }
    const stroke = paintStrokeRef.current;
    if (inStroke && stroke && stroke.id === doc.id) {
      if (!paintStrokePushedRef.current) {
        historyRef.current.push(stroke);
        paintStrokePushedRef.current = true;
      }
      commit(next, undefined, true);
    } else {
      paintStrokeRef.current = null;
      paintStrokePushedRef.current = false;
      commit(next);
    }
    broadcastTiles(next, activeTileId);
  }

  function handlePaintBegin() {
    if (!doc) return;
    paintStrokeRef.current = cloneDocument(doc);
    paintStrokePushedRef.current = false;
  }

  function handlePaintEnd() {
    paintStrokeRef.current = null;
    paintStrokePushedRef.current = false;
  }

  /** Tile 集手动排序：按全局显示顺序重排，保持每张 tile 原属图层不变 */
  function handleReorderTile(fromIndex: number, toIndex: number) {
    if (!doc) return;
    const next = cloneDocument(doc);
    const flat = allTiles(next);
    if (fromIndex < 0 || fromIndex >= flat.length || toIndex < 0 || toIndex >= flat.length || fromIndex === toIndex) return;
    const [moved] = flat.splice(fromIndex, 1);
    flat.splice(toIndex, 0, moved);
    let k = 0;
    for (const layer of next.layers) {
      if (layer.type !== 'tile') continue;
      const count = layer.tiles.length;
      layer.tiles = flat.slice(k, k + count);
      k += count;
    }
    commit(next);
    broadcastTiles(next, activeTileId);
  }

  function handlePaintTile(tileId: Id, target: TerrainPaintTarget, value: TerrainPaintValue) {
    if (!doc) return;
    const tile = allTiles(doc).find((t) => t.id === tileId);
    const set = doc.terrainSet;
    const config = paintRule(set, tile?.terrain, target, value);
    if (!config) return;
    handleTerrainChange(tileId, config, true);
  }

  function handleManageTerrainSet() {
    if (!doc) return;
    setDialog('terrain-set');
  }

  function handleSaveTerrainSet(set: TerrainSetDef) {
    if (!doc) return;
    const next: CanvasDocument = { ...cloneDocument(doc), terrainSet: set };
    commit(next);
    broadcastTiles(next, activeTileId);
    setDialog(null);
    setStatus('已更新地形集');
  }

  function insertTiles(tiles: TileInstance[], dx: number, dy: number, anchor = tiles[0]?.id, destination = tileLayer) {
    if (!doc || !destination?.visible || !tiles.length || movingRef.current) return null;
    const next = cloneDocument(doc);
    const layer = next.layers.find(l => l.id === destination.id);
    if (layer?.type !== 'tile') return null;
    const copies = duplicateTiles(tiles, dx, dy);
    layer.tiles.push(...copies);
    const primary = copies[tiles.findIndex(t => t.id === anchor)] ?? copies[0];
    commit(next);
    setActiveLayerId(destination.id);
    setTileIds([primary.id, ...copies.filter(t => t !== primary).map(t => t.id)]);
    setActiveTileLayerId(primary.layers.at(-1)?.id ?? null);
    broadcastTiles(next, primary.id);
    setStatus(`已创建 ${copies.length} 个 Tile 副本`);
    return primary.id;
  }

  function handleCloneTile() {
    insertTiles(selectedTiles, 8, 8);
  }

  function editTiles(action: 'copy' | 'cut' | 'delete') {
    if (!doc || !tileLayer || movingRef.current) return;
    if (!tileLayer.visible) { showNotice('请先显示当前 Tile 图层'); return; }
    if (!selectedTiles.length) { setStatus('请先框选或点选 Tile'); return; }
    if (action !== 'copy' && hasManualTileReferences(doc, selectedIds)) {
      showNotice('所选 Tile 已用于手动地图图层，请先移除地图中的引用');
      return;
    }
    if (action !== 'delete') {
      tileClipboard.current = { docId: doc.id, tiles: selectedTiles.map(cloneTileInstance) };
      internalClipboardRef.current = null;
    }
    if (action !== 'copy') {
      const next = cloneDocument(doc);
      const layer = next.layers.find(l => l.id === tileLayer.id);
      if (layer?.type !== 'tile') return;
      layer.tiles = layer.tiles.filter(t => !selectedIds.has(t.id));
      commit(next);
      selectTile(null);
      broadcastTiles(next);
    }
    const verb = action === 'copy' ? '复制' : action === 'cut' ? '剪切' : '删除';
    setStatus(`已${verb} ${selectedTiles.length} 个 Tile` + (action === 'delete' ? '' : ' · 可在当前画布的 Tile 图层粘贴'));
  }

  function handleDeleteTile() { editTiles('delete'); }

  /** 进入 Tile 单独编辑模式（D-030）：激活其所在 Tile 图层与该 Tile，视口切换为隔离显示 */
  function handleEnterTileIsolation(tileId: Id, context?: (Id | null)[]) {
    const current = docRef.current;
    const tile = current ? getTileById(current, tileId) : undefined;
    if (!current || !tile) return;
    if (transformRef.current) { setStatus('请先提交或取消自由变换'); return; }
    const parent = current.layers.find((l) => l.type === 'tile' && l.tiles.some((t) => t.id === tileId));
    if (parent) setActiveLayerId(parent.id);
    selectTile(tileId);
    setNeighbors(context?.length === 9 && context[4] === tileId ? context : null);
    setRepeat(false);
    setIsolatedTileId(tileId);
    setStatus(`单独编辑 ${tile.name}（${tile.width}×${tile.height}）· ${keyLabel('edit.escape')} 返回父画布`);
  }

  /** Tile 集面板单击：单独编辑中则切换到该 Tile 的单独编辑，否则仅选中 */
  function handlePanelSelectTile(tileId: Id, toggle = false) {
    if (isolatedTileRef.current) handleEnterTileIsolation(tileId);
    else if (toggle && tileLayer?.tiles.some(t => t.id === tileId)) {
      setTileIds(selectedIds.has(tileId) ? tileIds.filter(id => id !== tileId) : [tileId, ...tileIds]);
    } else selectTile(tileId);
  }

  function createMissing({ docId, mapId, layerId, x, y }: { docId: Id; mapId: Id; layerId: Id; x: number; y: number }) {
    if (!doc || doc.id !== docId || doc !== docRef.current || dialog || transformRef.current) return;
    const map = doc.tilemaps.find(m => m.id === mapId);
    const layer = map?.layers.find(l => l.id === layerId);
    if (!map || layer?.mode !== 'auto') return;
    const set = doc.terrainSet;
    const cfg = missingCombination(map, layer, compileRulesFromTiles(set, allTiles(doc)), x, y);
    if (!cfg) { setStatus('该位置已无需补画'); return; }
    if (!completeRule(set, cfg)) { setStatus('组合包含已删除的地形，请先修正地图'); return; }
    const id = addTileDrafts(set, [{
      name: `补画 ${allTiles(doc).length + 1}`, width: set.tileWidth, height: set.tileHeight,
      rgba: new Uint8ClampedArray(set.tileWidth * set.tileHeight * 4), terrain: cfg,
    }]);
    if (id) handleEnterTileIsolation(id);
  }
  const createMissingRef = useRef(createMissing);
  createMissingRef.current = createMissing;
  useEffect(() => {
    if (!isTauri()) return;
    const listener = listen<Parameters<typeof createMissing>[0]>('tilemap://create-missing',
      event => createMissingRef.current(event.payload));
    return () => { void listener.then(dispose => dispose()); };
  }, []);

  // 独立 tilemap 窗口请求编辑某张 tile：切到主窗口的隔离编辑模式
  const enterTileIsolationRef = useRef(handleEnterTileIsolation);
  enterTileIsolationRef.current = handleEnterTileIsolation;
  useEffect(() => {
    if (!isTauri()) return;
    let dispose: (() => void) | null = null;
    void listen<{ docId: Id; tileId: Id; neighbors?: (Id | null)[] }>('tilemap://edit-tile', ({ payload }) => {
      if (payload.docId === docRef.current?.id) enterTileIsolationRef.current(payload.tileId, payload.neighbors);
    })
      .then((fn) => { dispose = fn; });
    return () => dispose?.();
  }, []);

  function handleExitTileIsolation() {
    if (!isolatedTileRef.current) return;
    // 变换目标是 Tile 内部图层，离开单独编辑即结束变换
    dropTransform();
    setRepeat(false);
    setIsolatedTileId(null);
    setStatus('已返回父画布');
  }

  function handleOpenPreview() {
    void openPreviewWindow();
    broadcastTiles(doc, activeTileId);
    setStatus('已打开拼接预览');
  }

  function handleLayerChange(mutate: (next: CanvasDocument) => void) {
    if (!doc) return;
    const next = cloneDocument(doc);
    mutate(next);
    commit(next);
    const added = next.layers.find(l => !doc.layers.some(old => old.id === l.id));
    setActiveLayerId(added?.id ?? next.layers.find(l => l.id === activeLayerId)?.id ?? next.layers.at(-1)?.id ?? null);
    broadcastTiles(next, activeTileId);
  }

  /** 单独编辑模式下修改 Tile 内部图层栈（D-031）；nextActive 为修改后要选中的内部图层 */
  function handleTileLayerChange(mutate: (tile: TileInstance) => void, nextActive?: Id) {
    const iso = isolatedTileRef.current;
    const current = docRef.current;
    if (!iso || !current) return;
    const next = cloneDocument(current);
    const tile = getTileById(next, iso.id);
    if (!tile) return;
    mutate(tile);
    commit(next);
    const keep = nextActive ?? activeTileLayerId;
    setActiveTileLayerId(keep && tile.layers.some((l) => l.id === keep) ? keep : tile.layers[tile.layers.length - 1]?.id ?? null);
    broadcastTiles(next, iso.id);
  }

  /** 图层面板选中：单独编辑时选中 Tile 内部图层，否则选中文档图层 */
  const handleSelectLayer = (id: Id) => {
    // 变换中切换图层：变换目标不再是当前图层，先结束变换
    if (dropTransform()) setStatus('已取消自由变换');
    if (isolatedTileRef.current) setActiveTileLayerId(id);
    else setActiveLayerId(id);
  };
  const handleAddPixelLayer = () => {
    const iso = isolatedTileRef.current;
    if (iso) {
      const layer = createPixelLayer(iso.width, iso.height, `图层 ${iso.layers.length + 1}`);
      handleTileLayerChange((t) => { t.layers.push(layer); }, layer.id);
      return;
    }
    handleLayerChange((d) => d.layers.push(createPixelLayer(d.width, d.height, `图层 ${d.layers.length + 1}`)));
  };
  const handleAddTileLayer = () => {
    if (isolatedTileRef.current) { setStatus('Tile 内部不允许新建 Tile 图层'); return; }
    handleLayerChange((d) => d.layers.push(createTileLayer(`Tile 图层 ${d.layers.filter((l) => l.type === 'tile').length + 1}`)));
  };
  const handleDeleteLayer = (id: Id) => {
    if (isolatedTileRef.current) {
      handleTileLayerChange((t) => { if (t.layers.length > 1) t.layers = t.layers.filter((l) => l.id !== id); });
      return;
    }
    handleLayerChange((d) => { if (d.layers.length > 1) d.layers = d.layers.filter((l) => l.id !== id); });
  };
  const handleToggleLayer = (id: Id) => {
    if (isolatedTileRef.current) {
      handleTileLayerChange((t) => { const l = findLayerById(t.layers, id); if (l) l.visible = !l.visible; });
      return;
    }
    handleLayerChange((d) => { const l = findCanvasLayerById(d.layers, id); if (l) l.visible = !l.visible; });
  };
  /** 拖拽排序：把图层移到目标索引（0 = 最底层），并保持被拖图层为选中图层 */
  const handleReorderLayer = (id: Id, toIndex: number) => {
    const iso = isolatedTileRef.current;
    const list: { id: Id }[] = iso ? iso.layers : doc?.layers ?? [];
    const from = list.findIndex((l) => l.id === id);
    const target = Math.max(0, Math.min(list.length - 1, toIndex));
    if (from < 0 || from === target) return;
    if (iso) {
      handleTileLayerChange((t) => {
        const [layer] = t.layers.splice(from, 1);
        t.layers.splice(target, 0, layer);
      }, id);
      return;
    }
    handleLayerChange((d) => {
      const [layer] = d.layers.splice(from, 1);
      d.layers.splice(target, 0, layer);
    });
    setActiveLayerId(id);
  };
  const handleOpacity = (id: Id, opacity: number) => {
    if (isolatedTileRef.current) {
      handleTileLayerChange((t) => { const l = findLayerById(t.layers, id); if (l) l.opacity = opacity; });
      return;
    }
    handleLayerChange((d) => { const l = findCanvasLayerById(d.layers, id); if (l) l.opacity = opacity; });
  };

  const refFrame = isolatedTile ?? doc;
  const refScale = Number(newReferenceScale);
  const refEstimate = refFrame && Number.isInteger(refScale) && refScale >= 2 && refScale <= MAX_RESOLUTION_SCALE
    ? (refFrame.width * refFrame.height * refScale * refScale * 4 / 1048576).toFixed(1) : null;

  function handleAddReferenceLayer() {
    if (!doc) return;
    const scale = Math.max(2, Math.min(MAX_RESOLUTION_SCALE, Math.round(Number(newReferenceScale) || 2)));
    const iso = isolatedTileRef.current;
    if (iso) {
      // Tile 内参考图按 Tile 宽高取整数倍，只在单独编辑模式下渲染（D-031）
      const layer = createReferenceLayer(iso, scale, `参考图 ${scale}×`);
      handleTileLayerChange((t) => { t.layers.unshift(layer); }, layer.id);
      setTool('select');
      setStatus(`已在 ${iso.name} 内新增 ${scale}× 参考图图层（${layer.width}×${layer.height}），仅单独编辑时显示`);
      return;
    }
    const layer = createReferenceLayer(doc, scale, `参考图 ${scale}×`);
    const next = cloneDocument(doc);
    next.layers.unshift(layer); // 参考图置于底层，便于在像素画下方描画
    commit(next);
    setActiveLayerId(layer.id);
    setTool('select');
    setStatus(`已新增 ${scale}× 参考图图层（${layer.width}×${layer.height}），可导入或粘贴图片`);
  }

  function beginLayerTransform() {
    commitFloating();
    const current = docRef.current;
    if (!current) return;
    // 单独编辑时变换 Tile 内部激活图层（D-031）；矩阵统一用画布世界坐标，提交时再换算到 Tile 本地
    const iso = isolatedTileRef.current;
    const isoLayer = iso
      ? findLayerById(iso.layers, activeTileLayerId ?? '') ?? iso.layers[iso.layers.length - 1]
      : undefined;
    const docLayer = iso ? undefined : findCanvasLayerById(current.layers, activeLayerId);
    const layer = iso ? isoLayer : docLayer?.type === 'pixel' ? docLayer : undefined;
    if (!layer) {
      setStatus('请选择像素图层或参考图图层后自由变换');
      return;
    }
    const n = layer.resolutionScale || 1;
    const originX = iso?.x ?? 0;
    const originY = iso?.y ?? 0;
    let source: TransformSource = { rgba: new Uint8ClampedArray(layer.rgba), width: layer.width, height: layer.height };
    let matrix: AffineMatrix = { a: layer.width / n, b: 0, c: 0, d: layer.height / n, e: originX, f: originY };
    let selection: TransformSession['selection'] | undefined;
    if (selectionRef.current) {
      // 框选后只把选区包围盒内的选区像素作为变换源（选区外 alpha=0），变换框贴合选区包围盒
      const sel = clipSelection(selectionRef.current, originX, originY, originX + layer.width / n, originY + layer.height / n);
      if (!sel) { setStatus('选区不在当前图层范围内'); return; }
      const { x: bx, y: by, width: bw, height: bh } = sel;
      const bx1 = bx + bw;
      const by1 = by + bh;
      const rgba = new Uint8ClampedArray(bw * n * bh * n * 4);
      let any = false;
      for (let wy = by; wy < by1; wy++) {
        for (let wx = bx; wx < bx1; wx++) {
          if (!inSelection(sel, wx, wy)) continue;
          for (let j = 0; j < n; j++) {
            for (let i = 0; i < n; i++) {
              const sx = (wx - originX) * n + i;
              const sy = (wy - originY) * n + j;
              const si = (sy * layer.width + sx) * 4;
              const di = (((wy - by) * n + j) * bw * n + (wx - bx) * n + i) * 4;
              rgba[di] = layer.rgba[si];
              rgba[di + 1] = layer.rgba[si + 1];
              rgba[di + 2] = layer.rgba[si + 2];
              rgba[di + 3] = layer.rgba[si + 3];
              if (layer.rgba[si + 3]) any = true;
            }
          }
        }
      }
      if (!any) { setStatus('选区内没有可变换的像素'); return; }
      source = { rgba, width: bw * n, height: bh * n };
      matrix = { a: bw, b: 0, c: 0, d: bh, e: bx, f: by };
      selection = { mask: sel, bounds: { x: bx, y: by, width: bw, height: bh }, originX, originY };
    }
    toolBeforeTransformRef.current = toolRef.current === 'transform' ? 'select' : toolRef.current;
    setTempSelect(false);
    setTempPicker(false);
    setTransform({
      source, matrix,
      targetLayerId: iso ? '' : layer.id,
      targetTile: iso ? { tileId: iso.id, layerId: layer.id } : undefined,
      replace: true,
      selection,
      beforeDoc: cloneDocument(current),
    });
    // 进入自由变换保持当前视图缩放与位置，不强制适应屏幕
    setStatus(`自由变换${selection ? '（选区内容 · 选区随变换）' : ''}：角锚点缩放 / 边锚点单向缩放 / 边锚点外斜切 / 框外旋转 / 框内移动，${keyLabel('transform.commit')} 提交栅格化，${keyLabel('transform.cancel')} 取消`);
  }

  function handleTransformMatrixChange(matrix: AffineMatrix) {
    setTransform((prev) => (prev ? { ...prev, matrix } : null));
  }

  function startImportTransform(
    targetDoc: CanvasDocument, source: TransformSource, scale: number, name: string,
    centerWorld?: { x: number; y: number },
  ) {
    const tile = isolatedTileRef.current;
    const frame = tile ?? targetDoc;
    let layer: PixelLayer;
    try {
      layer = createReferenceLayer(frame, scale, name.replace(/\.[^.]+$/, '').slice(0, 40) || '参考图');
    } catch {
      importQueueRef.current = [];
      showNotice('无法分配参考层，请降低倍率或画布尺寸');
      return;
    }
    const fit = Math.min(frame.width / source.width, frame.height / source.height, 1);
    const w = source.width * fit;
    const h = source.height * fit;
    setTransform({
      source,
      matrix: {
        a: w, b: 0, c: 0, d: h,
        e: centerWorld ? centerWorld.x - w / 2 : (tile?.x ?? 0) + (frame.width - w) / 2,
        f: centerWorld ? centerWorld.y - h / 2 : (tile?.y ?? 0) + (frame.height - h) / 2,
      },
      targetLayerId: layer.id,
      targetTile: tile ? { tileId: tile.id, layerId: layer.id } : undefined,
      replace: true,
      beforeDoc: cloneDocument(targetDoc),
      newLayer: layer,
    });
    if (!centerWorld) sendViewCommand('fit');
    setStatus(`已导入 ${source.width}×${source.height}，调整后按 ${keyLabel('transform.commit')} 栅格化到 ${scale}× 参考图图层`);
  }

  /** 可写入 / 可删除像素的 Tile 内部图层：只在 Tile 单独编辑模式中存在（D-031 / D-034） */
  function resolveTileTarget(current: CanvasDocument): { tile: TileInstance; layer: PixelLayer } | null {
    const iso = isolatedTileRef.current;
    const tile = iso ? getTileById(current, iso.id) : undefined;
    if (!tile) return null;
    const layer = findLayerById(tile.layers, activeTileLayerId ?? '') ?? tile.layers[tile.layers.length - 1];
    return layer ? { tile, layer } : null;
  }

  /** 当前唯一可编辑的粘贴目标：主画布的普通/参考像素层，或单独编辑模式下 Tile 的当前内部图层（D-034） */
  function getPasteDestination(current: CanvasDocument): PasteDestination | null {
    const active = isolatedTileRef.current ? undefined : findCanvasLayerById(current.layers, activeLayerId);
    if (active?.type === 'pixel') {
      const scale = active.resolutionScale || 1;
      return {
        kind: 'canvas', layerId: active.id, width: current.width, height: current.height, originX: 0, originY: 0,
        scale, label: active.name,
      };
    }
    const target = resolveTileTarget(current);
    if (!target) return null;
    const { tile, layer } = target;
    return {
      kind: 'tile', layerId: layer.id, tileId: tile.id, width: tile.width, height: tile.height, originX: tile.x, originY: tile.y,
      scale: layer.resolutionScale || 1, label: `${tile.name} · ${layer.name}`,
    };
  }

  /** 粘贴到当前可编辑目标：Enter 提交时合成栅格化，不新建图层 */
  function startPasteSession(
    targetDoc: CanvasDocument, source: TransformSource,
    visualWidth: number, visualHeight: number, dest: PasteDestination, name = '图片',
    centerWorld?: { x: number; y: number },
  ) {
    const fit = Math.min(dest.width / visualWidth, dest.height / visualHeight, 1);
    const w = visualWidth * fit;
    const h = visualHeight * fit;
    setTransform({
      source,
      matrix: {
        a: w, b: 0, c: 0, d: h,
        e: centerWorld ? centerWorld.x - w / 2 : dest.originX + (dest.width - w) / 2,
        f: centerWorld ? centerWorld.y - h / 2 : dest.originY + (dest.height - h) / 2,
      },
      targetLayerId: dest.kind === 'canvas' ? dest.layerId : '',
      targetTile: dest.kind === 'tile' ? { tileId: dest.tileId!, layerId: dest.layerId } : undefined,
      replace: false,
      beforeDoc: cloneDocument(targetDoc),
    });
    if (!centerWorld) sendViewCommand('fit');
    setStatus(`已粘贴 ${name} 到「${dest.label}」：调整后按 ${keyLabel('transform.commit')} 栅格化，${keyLabel('transform.cancel')} 取消`);
  }

  /** 把变换结果栅格化到目标层：与画布实时预览共用 cutTransformSource / writeTransformResult，提交结果即预览所见 */
  function rasterizeTransformInto(
    t: TransformSession, layer: PixelLayer, matrix: AffineMatrix, originX: number, originY: number,
    nextSelection: SelectionMask | null,
  ) {
    cutTransformSource(t, layer, originX, originY);
    writeTransformResult(t, layer, matrix, originX, originY, nextSelection, selectionRef.current);
  }

  function commitTransform() {
    const t = transformRef.current;
    if (!t) return;
    // 会话不属于当前画布（理论上已被兜底清理）时只结束会话，绝不把其他画布的快照写回 docRef
    if (!docRef.current || docRef.current.id !== t.beforeDoc.id) {
      dropTransform();
      setStatus('自由变换已失效（画布已切换），已取消');
      return;
    }
    const next = cloneDocument(t.beforeDoc);
    let targetLabel = '';
    let targetScale = 1;
    let nextSelection: SelectionMask | null = null;
    if (t.targetTile) {
      const tile = getTileById(next, t.targetTile.tileId);
      if (tile && t.newLayer) tile.layers.unshift(clonePixelLayer(t.newLayer));
      const layer = tile ? findLayerById(tile.layers, t.targetTile.layerId) : undefined;
      if (!tile || !layer) { dropTransform(); setStatus('变换目标图层已不存在，已取消自由变换'); return; }
      targetScale = layer.resolutionScale || 1;
      nextSelection = transformedSessionSelection(t, tile.x, tile.y, tile.x + tile.width, tile.y + tile.height);
      // 矩阵为画布世界坐标，换算到 Tile 本地坐标后按目标层倍率栅格化
      const local = { ...t.matrix, e: t.matrix.e - tile.x, f: t.matrix.f - tile.y };
      rasterizeTransformInto(t, layer, local, tile.x, tile.y, nextSelection);
      targetLabel = `${tile.name} · ${layer.name}`;
      if (isolatedTileRef.current?.id === tile.id) setActiveTileLayerId(layer.id);
    } else {
      if (t.newLayer) next.layers.unshift(clonePixelLayer(t.newLayer));
      const layer = findCanvasLayerById(next.layers, t.targetLayerId);
      if (!layer || layer.type !== 'pixel') { dropTransform(); setStatus('变换目标图层已不存在，已取消自由变换'); return; }
      targetScale = layer.resolutionScale || 1;
      nextSelection = transformedSessionSelection(t, 0, 0, next.width, next.height);
      rasterizeTransformInto(t, layer, t.matrix, 0, 0, nextSelection);
      targetLabel = layer.name;
      setActiveLayerId(layer.id);
    }
    historyRef.current.push(t.beforeDoc);
    setDocuments((prev) => prev.map((d) => (d.id === next.id ? next : d)));
    docRef.current = next;
    const remainingImports = importQueueRef.current;
    dropTransform();
    importQueueRef.current = remainingImports;
    // 选区随变换（旋转 / 斜切后为精确形状）
    if (t.selection) updateSelection(nextSelection);
    setRenderTick((v) => v + 1);
    refreshHistory();
    broadcastTiles(next, activeTileId);

    const queued = importQueueRef.current.shift();
    if (queued) {
      if (queued.destination) {
        startPasteSession(next, queued.source, queued.visualWidth, queued.visualHeight, queued.destination, queued.name, queued.centerWorld);
      } else {
        startImportTransform(next, queued.source, queued.scale ?? t.newLayer?.resolutionScale ?? 2, queued.name, queued.centerWorld);
      }
    } else {
      setStatus(`已栅格化到「${targetLabel}」（${targetScale}×）`);
    }
  }

  function cancelTransform() {
    if (dropTransform()) setStatus('已取消自由变换');
  }

  /** 切换工具（工具箱 / 选项栏下拉 / 快捷键共用）：变换中切到其他工具即取消变换 */
  function handleSelectTool(nextTool: EditorTool) {
    if (!docRef.current) return;
    if (nextTool === 'transform') {
      // 已在变换中时不重复开启新会话
      if (!transformRef.current) beginLayerTransform();
      return;
    }
    cancelTransform();
    setTempSelect(false);
    setTempPicker(false);
    const allowed = canPaintRef.current || nextTool === 'picker' || nextTool === 'select' || nextTool === 'hand' || nextTool === 'marquee';
    setTool(allowed ? nextTool : 'select');
  }

  function handleSelectAll() {
    if (tileLayer) {
      const ids = tileLayer.visible ? tileLayer.tiles.map(t => t.id) : [];
      setTileIds(ids);
      setStatus(`已选中 ${ids.length} 个 Tile`);
      return;
    }
    // 全选即新建选区：先落下当前选区的悬浮像素
    commitFloating();
    const current = docRef.current;
    if (!current) return;
    const iso = isolatedTileRef.current;
    if (iso) {
      updateSelection(selectionFromRect({ x: iso.x, y: iso.y, width: iso.width, height: iso.height }));
      setStatus(`已全选 Tile (${iso.width}×${iso.height})，仅选区内像素可编辑`);
      return;
    }
    updateSelection(selectionFromRect({ x: 0, y: 0, width: current.width, height: current.height }));
    setStatus(`已全选画布 (${current.width}×${current.height})，仅选区内像素可编辑`);
  }

  function handleDeselect() {
    if (tileLayer) { selectTile(null); setStatus('已取消 Tile 选择'); return; }
    commitFloating();
    if (!selectionRef.current) return;
    updateSelection(EMPTY_SELECTION);
    setStatus('已取消选择');
  }

  function handleSelectionChange(rect: SelectionRect | null, mode: SelectionMode) {
    if (tileLayer) {
      if (!rect && mode !== 'replace') return;
      const ids = selectTileRect(tileLayer, selectedIds, rect, mode);
      setTileIds(ids);
      setStatus(ids.length ? `已选中 ${ids.length} 个 Tile · 拖动移动 · ${keyLabel('edit.copy')} 复制 · ${keyLabel('edit.deletePixels')} 删除` : '未选择 Tile');
      return;
    }
    commitFloating();
    if (!rect) {
      if (mode === 'replace') { updateSelection(EMPTY_SELECTION); setStatus('已取消选择'); }
      return;
    }
    const next = combineSelection(selectionRef.current, rect, mode);
    updateSelection(next);
    setStatus(next
      ? `${mode === 'intersect' ? '相交选区' : '选区'} ${next.width}×${next.height} @ (${next.x}, ${next.y}) · 仅选区内像素可编辑 · ${keyLabel('edit.deselect')} 取消`
      : `${mode === 'intersect' ? '相交选区：与原选区无交集' : '减选后无剩余区域'}，选区已清空`);
  }

  /** Delete：清除当前激活图层（或激活 Tile 实例内部图层）在选区内的像素 */
  function handleDeleteSelectionPixels() {
    if (tileLayer) { handleDeleteTile(); return; }
    // 悬浮期间 Delete 直接删除悬浮像素及其选区（D-032）；移动时即删除被剪切的内容
    if (floatingRef.current) {
      const cut = floatingRef.current.cut;
      discardFloating(false);
      updateSelection(EMPTY_SELECTION);
      setStatus(cut ? '已删除移动的像素' : '已删除悬浮像素');
      return;
    }
    const current = docRef.current;
    if (!current || !selectionRef.current) return;
    const next = cloneDocument(current);
    const active = isolatedTileRef.current ? undefined : findCanvasLayerById(next.layers, activeLayerId);
    let layer: PixelLayer | undefined;
    let label = '';
    let originX = 0;
    let originY = 0;
    let tileId: Id | null = null;
    if (active?.type === 'pixel') {
      if (!isReferenceLayer(active)) { layer = active; label = active.name; }
    } else {
      const target = resolveTileTarget(next);
      if (target && !isReferenceLayer(target.layer)) {
        layer = target.layer;
        originX = target.tile.x; originY = target.tile.y; tileId = target.tile.id;
        label = `${target.tile.name} · ${target.layer.name}`;
      }
    }
    if (!layer) {
      showNotice(TILE_DIRECT_WRITE_NOTICE);
      return;
    }
    const cleared = clearPixels(layer, selectionMask(selectionRef.current, originX, originY, layer.resolutionScale || 1));
    if (!cleared) { setStatus('选区内没有可清除的像素'); return; }
    commit(next);
    broadcastTiles(next, tileId ?? activeTileId);
    setStatus(`已清除「${label}」选区内 ${cleared} 个像素`);
  }

  /** 油漆桶：填充当前激活层（或激活 Tile 内部层）的同色区域，选区外不改 */
  function handleBucketFill(target: StrokeTarget, x: number, y: number, source: StrokeColorSource) {
    const current = docRef.current;
    if (!current) return;
    const next = { ...current, layers: [...current.layers] };
    const tile = target.kind === 'tile' ? getTileById(next, target.tileId) : undefined;
    const layer = target.kind === 'tile'
      ? findLayerById(tile?.layers ?? [], target.layerId)
      : next.layers.find((l): l is PixelLayer => l.id === target.layerId && l.type === 'pixel');
    if (!layer) return;
    const mask = selectionMask(selectionRef.current, tile?.x ?? 0, tile?.y ?? 0, layer.resolutionScale || 1);
    const fillColor = source === 'background' ? backgroundRef.current : foregroundRef.current;
    const colorName = source === 'background' ? '背景色' : '前景色';
    const before = layer.rgba.slice();
    const changed = floodFill(layer, x, y, fillColor, bucketToleranceRef.current, bucketContiguousRef.current, mask);
    if (!changed) { setStatus(`油漆桶：该处已是${colorName}或位于选区外，无像素被修改`); return; }
    if (!historyRef.current.pushPixels(layer, before, tile?.id)) return;
    commit(next, undefined, true);
    if (tile) broadcastTiles(next, tile.id);
    setStatus(`油漆桶已填充${selectionRef.current ? '（仅限选区内）' : ''}`);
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

  /** 通用粘贴：写入当前激活的可编辑像素层或 Tile 内部层，无目标时才新建参考图图层；centerWorld 为空时按画布居中 */
  async function importImageFiles(files: File[], centerWorld?: { x: number; y: number }, asReference = false) {
    const current = docRef.current;
    if (!current || !files.length) return;
    const tileId = isolatedTileRef.current?.id;
    const decoded = await decodeImageFiles(files);
    if (!decoded.length) return;
    if (transformRef.current || floatingRef.current || docRef.current !== current || tileId !== isolatedTileRef.current?.id) {
      showNotice('编辑目标已变化，请重新导入');
      return;
    }
    const dest = asReference ? null : getPasteDestination(current);
    const scale = Math.max(2, Math.min(MAX_RESOLUTION_SCALE, Math.round(Number(newReferenceScale) || 2)));
    toolBeforeTransformRef.current = toolRef.current === 'transform' ? 'select' : toolRef.current;
    if (dest) {
      importQueueRef.current = decoded.slice(1).map((d) => ({
        ...d, visualWidth: d.source.width, visualHeight: d.source.height, destination: dest, centerWorld,
      }));
      startPasteSession(current, decoded[0].source, decoded[0].source.width, decoded[0].source.height, dest, decoded[0].name, centerWorld);
    } else {
      importQueueRef.current = decoded.slice(1).map((d) => ({
        ...d, visualWidth: d.source.width, visualHeight: d.source.height, scale, centerWorld,
      }));
      startImportTransform(current, decoded[0].source, scale, decoded[0].name, centerWorld);
    }
  }

  /** 粘贴快捷键非 Ctrl+V 时：主动读取系统剪贴板图片（WebView 不支持 Clipboard API 时仅能走 Ctrl+V 原生 paste 事件） */
  async function pasteFromSystemClipboard() {
    if (isTileLayerActive(docRef.current)) { showNotice(TILE_DIRECT_WRITE_NOTICE); return; }
    const files: File[] = [];
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((t) => t.startsWith('image/'));
        if (type) files.push(new File([await item.getType(type)], 'clipboard', { type }));
      }
    } catch {
      /* WebView 未授权或不支持 Clipboard API */
    }
    if (files.length) { void importImageFiles(files, viewCenterWorld()); return; }
    setStatus('剪贴板中没有可粘贴的图片');
  }

  /** 复制 / 剪切当前可编辑图层选区内像素到内部剪贴板；无选区时回退整层（cut=true 时清除源像素并记一次撤销） */
  function handleCopySelection(cut: boolean) {
    if (tileLayer) { editTiles(cut ? 'cut' : 'copy'); return; }
    commitFloating();
    const current = docRef.current;
    if (!current) return;
    let layer: PixelLayer | undefined;
    let label = '';
    let target: FloatingPixels['target'] | null = null;
    const active = isolatedTileRef.current ? undefined : findCanvasLayerById(current.layers, activeLayerId);
    if (active?.type === 'pixel') {
      layer = active;
      label = active.name;
      target = { kind: 'canvas', layerId: active.id };
    } else {
      const resolved = resolveTileTarget(current);
      if (resolved) {
        layer = resolved.layer;
        label = `${resolved.tile.name} · ${resolved.layer.name}`;
        target = { kind: 'tile', tileId: resolved.tile.id, layerId: resolved.layer.id };
      }
    }
    if (!layer || !target) {
      setStatus('请选中像素图层或 Tile 实例后复制');
      return;
    }
    const loc = locateFloatingTarget(current, target);
    if (!loc) return;
    const n = layer.resolutionScale || 1;
    const sel = selectionRef.current;
    const worldSelection = sel
      ? clipSelection(sel, loc.originX, loc.originY, loc.originX + layer.width / n, loc.originY + layer.height / n)
      : selectionFromRect({ x: loc.originX, y: loc.originY, width: layer.width / n, height: layer.height / n });
    if (!worldSelection) { setStatus('选区不在当前图层范围内'); return; }
    const { x: bx0, y: by0, width: bw, height: bh } = worldSelection;
    const rgba = new Uint8ClampedArray(bw * n * bh * n * 4);
    let any = false;
    for (let wy = by0; wy < by0 + bh; wy++) {
      for (let wx = bx0; wx < bx0 + bw; wx++) {
        if (!inSelection(worldSelection, wx, wy)) continue;
        for (let j = 0; j < n; j++) {
          for (let i = 0; i < n; i++) {
            const sx = (wx - loc.originX) * n + i;
            const sy = (wy - loc.originY) * n + j;
            const si = (sy * layer.width + sx) * 4;
            const di = (((wy - by0) * n + j) * bw * n + (wx - bx0) * n + i) * 4;
            rgba[di] = layer.rgba[si];
            rgba[di + 1] = layer.rgba[si + 1];
            rgba[di + 2] = layer.rgba[si + 2];
            rgba[di + 3] = layer.rgba[si + 3];
            if (layer.rgba[si + 3]) any = true;
          }
        }
      }
    }
    if (!any) { setStatus('选区内没有可复制的像素'); return; }
    clipboardSeqRef.current += 1;
    const marker = `tilingo-${Date.now()}-${clipboardSeqRef.current}`;
    tileClipboard.current = null;
    internalClipboardRef.current = {
      rgba, width: bw * n, height: bh * n, scale: n,
      originX: bx0, originY: by0, selection: sel ? worldSelection : null, cut, marker,
    };
    // 同步写入系统剪贴板（CF_DIB + 标记）：外部复制会覆盖它，粘贴时据标记判定来源
    clipboardWriteRef.current = writeClipboardPixels(rgba, bw * n, bh * n, marker).catch(() => {
      if (internalClipboardRef.current?.marker === marker) {
        internalClipboardRef.current = { ...internalClipboardRef.current, marker: '' };
        setStatus('无法写入系统剪贴板，仅软件内可用');
      }
    });
    if (cut) {
      const next = cloneDocument(current);
      const locNext = locateFloatingTarget(next, target);
      if (!locNext) return;
      clearPixels(locNext.layer, selectionMask(worldSelection, locNext.originX, locNext.originY, locNext.layer.resolutionScale || 1));
      commit(next);
      broadcastTiles(next, locNext.tileId ?? activeTileId);
    }
    setStatus(`${cut ? '已剪切' : '已复制'}「${label}」${sel ? '选区' : '整层'}像素，按 ${keyLabel('edit.paste')} 粘贴`);
  }

  /** 把内部剪贴板像素按原位置偏移（dx, dy）粘贴为带选区的悬浮像素，复用 Alt 拖拽的 FloatingPixels 语义（D-032） */
  function pasteInternalPixelsAsFloating(clip: ClipboardPixels, dx: number, dy: number, placement: 'origin' | 'center' = 'origin') {
    const current = docRef.current;
    if (!current) return;
    if (isTileLayerActive(current)) { showNotice(TILE_DIRECT_WRITE_NOTICE); return; }
    commitFloating();
    const dest = getPasteDestination(current);
    if (!dest) { showNotice(TILE_DIRECT_WRITE_NOTICE); return; }
    const n = dest.scale;
    const bw = Math.max(1, Math.round(clip.width * n / clip.scale));
    const bh = Math.max(1, Math.round(clip.height * n / clip.scale));
    const rgba = resampleRgba(clip.rgba, clip.width, clip.height, bw, bh);
    const bx = clip.originX + dx;
    const by = clip.originY + dy;
    const pasteSelection = clip.selection
      ? translateSelection(clip.selection, dx, dy)
      : selectionFromRect({ x: bx, y: by, width: bw / n, height: bh / n });
    if (!pasteSelection) return;
    const inBounds = clipSelection(
      pasteSelection, dest.originX, dest.originY, dest.originX + dest.width, dest.originY + dest.height,
    );
    if (!inBounds) { setStatus('粘贴位置不在当前图层范围内'); return; }
    const target: FloatingPixels['target'] = dest.kind === 'tile'
      ? { kind: 'tile', tileId: dest.tileId!, layerId: dest.layerId }
      : { kind: 'canvas', layerId: dest.layerId };
    const loc = locateFloatingTarget(current, target);
    if (!loc) return;
    const f: FloatingPixels = {
      docId: current.id, target, scale: n, smooth: isReferenceLayer(loc.layer),
      bx, by, bw: bw / n, bh: bh / n, rgba, baseSelection: pasteSelection, dx: 0, dy: 0, cut: false,
    };
    floatingRef.current = f;
    setFloating(f);
    updateSelection(pasteSelection);
    setStatus(placement === 'center'
      ? '已粘贴到视图中心为悬浮像素：拖动调整 · 取消选择或创建新选区时写入 · Delete 删除'
      : '已原地粘贴为悬浮像素：拖动调整 · 取消选择或创建新选区时写入 · Delete 删除');
  }

  /** 校验内部剪贴板是否仍是系统剪贴板当前内容；外部复制会清空标记，使内部副本失效 */
  async function validInternalClipboard(): Promise<ClipboardPixels | null> {
    const clip = internalClipboardRef.current;
    if (!clip) return null;
    if (!clip.marker) return clip; // 系统剪贴板不可写时的软件内回退
    if (clipboardWriteRef.current) await clipboardWriteRef.current;
    if (internalClipboardRef.current?.marker !== clip.marker) return null;
    let marker = '';
    try { marker = await readClipboardMarker(); } catch { return clip; }
    if (marker !== clip.marker) {
      internalClipboardRef.current = null;
      return null;
    }
    return clip;
  }

  /** 以系统剪贴板为准粘贴：标记匹配则按选区悬浮粘贴，否则粘贴系统剪贴板图片（D-019 / D-024 / D-033） */
  async function pasteFromClipboard(inPlace = false, files?: File[]) {
    const clipTiles = tileClipboard.current;
    if (tileLayer && clipTiles && clipTiles.docId !== doc?.id) { showNotice('Tile 只能在原画布内粘贴'); return; }
    if (tileLayer && clipTiles) {
      const tiles = clipTiles.tiles;
      const center = viewCenterWorld();
      const midX = (Math.min(...tiles.map(t => t.x)) + Math.max(...tiles.map(t => t.x + t.width))) / 2;
      const midY = (Math.min(...tiles.map(t => t.y)) + Math.max(...tiles.map(t => t.y + t.height))) / 2;
      insertTiles(tiles, inPlace ? 0 : Math.round(center.x - midX), inPlace ? 0 : Math.round(center.y - midY));
      return;
    }
    if (isTileLayerActive(docRef.current)) { showNotice(TILE_DIRECT_WRITE_NOTICE); return; }
    const clip = await validInternalClipboard();
    if (clip && docRef.current) {
      if (inPlace) {
        pasteInternalPixelsAsFloating(clip, 0, 0, 'origin');
      } else {
        // Ctrl+V 统一粘贴到视图中心；只有 Ctrl+Shift+V 回到复制时的原坐标
        const center = viewCenterWorld();
        const dx = Math.round(center.x - clip.width / clip.scale / 2) - clip.originX;
        const dy = Math.round(center.y - clip.height / clip.scale / 2) - clip.originY;
        pasteInternalPixelsAsFloating(clip, dx, dy, 'center');
      }
      return;
    }
    // 外部内容没有原坐标：无论 Ctrl+V 还是原地粘贴，都放到当前视口中心
    if (files?.length) { void importImageFiles(files, viewCenterWorld()); return; }
    if (inPlace) { setStatus('系统剪贴板中没有可粘贴的 Tilingo 像素'); return; }
    await pasteFromSystemClipboard();
  }

  function handleMoveLayerStart() {
    if (!doc) return;
    movingRef.current = doc.id;
    historyRef.current.push(cloneDocument(doc));
    refreshHistory();
  }

  /** 选择/移动工具平移参考图像素；tileId 非空时为 Tile 内部参考图（D-031） */
  function handleMoveLayerPixels(layerId: Id, dx: number, dy: number, tileId?: Id) {
    if (!doc) return;
    const tile = tileId ? getTileById(doc, tileId) : undefined;
    if (tileId && !tile) return;
    const layer = tile ? findLayerById(tile.layers, layerId) : findCanvasLayerById(doc.layers, layerId);
    if (!layer || layer.type !== 'pixel') return;
    translateLayer(layer, dx, dy, selectionMask(selectionRef.current, tile?.x ?? 0, tile?.y ?? 0, layer.resolutionScale || 1));
    setRenderTick((t) => t + 1);
  }

  function handleMoveLayerEnd() {
    movingRef.current = null;
    if (!doc) return;
    setDocuments((prev) => prev.map((d) => (d.id === doc.id ? { ...doc, layers: [...doc.layers] } : d)));
  }

  // ---- 悬浮像素（D-032）----

  /** 在给定文档中定位悬浮像素的目标图层及其缓冲左上角（世界坐标） */
  function locateFloatingTarget(d: CanvasDocument, target: FloatingPixels['target']): { layer: PixelLayer; originX: number; originY: number; tileId: Id | null } | null {
    if (target.kind === 'tile') {
      const tile = getTileById(d, target.tileId);
      const layer = tile ? findLayerById(tile.layers, target.layerId) : undefined;
      return tile && layer ? { layer, originX: tile.x, originY: tile.y, tileId: tile.id } : null;
    }
    const layer = findCanvasLayerById(d.layers, target.layerId);
    return layer?.type === 'pixel' ? { layer, originX: 0, originY: 0, tileId: null } : null;
  }

  /** 把悬浮像素按 source-over 叠加写入目标图层，记一次撤销；只在退出选区状态或文档级操作时调用，文档已切换时丢弃 */
  function commitFloating() {
    const f = floatingRef.current;
    if (!f) return;
    floatingRef.current = null;
    setFloating(null);
    const current = docRef.current;
    if (!current || current.id !== f.docId) return;
    const next = cloneDocument(current);
    const loc = locateFloatingTarget(next, f.target);
    if (!loc) return;
    const n = f.scale;
    blendLayer(
      loc.layer.rgba, loc.layer.width, loc.layer.height, f.rgba, f.bw * n, f.bh * n, 1,
      (f.bx + f.dx - loc.originX) * n, (f.by + f.dy - loc.originY) * n,
    );
    // 移动（剪切）以剪切前快照为唯一撤销点，避免剪切与写入各占一次撤销
    commit(next, f.beforeDoc);
    broadcastTiles(next, loc.tileId ?? activeTileId);
    setStatus(f.cut ? '已写入移动的像素' : '已写入悬浮像素');
  }

  /** 放弃悬浮像素；restoreSelection 为 true 时选区回到复制 / 移动前的位置 */
  function discardFloating(restoreSelection: boolean) {
    const f = floatingRef.current;
    if (!f) return;
    floatingRef.current = null;
    setFloating(null);
    // 移动已剪切源像素：放弃时恢复剪切前文档；Delete 丢弃时保留删除结果并留一个撤销点
    if (f.cut && f.beforeDoc) {
      const before = f.beforeDoc;
      if (!restoreSelection) {
        historyRef.current.push(before);
        refreshHistory();
        broadcastTiles(docRef.current, activeTileId);
        return;
      }
      setDocuments((prev) => prev.map((d) => (d.id === before.id ? before : d)));
      docRef.current = before;
      setRenderTick((t) => t + 1);
      broadcastTiles(before, activeTileId);
    }
    if (restoreSelection) updateSelection(f.baseSelection);
  }

  /** 选择工具命中选区拖动：把当前编辑图层选区内像素提取为悬浮像素；cut=true 时剪切源像素形成移动 */
  function beginFloating(cut: boolean): boolean {
    commitFloating();
    const current = docRef.current;
    const selection = selectionRef.current;
    if (!current || !selection) return false;
    let target: FloatingPixels['target'] | null = null;
    const iso = isolatedTileRef.current;
    const active = iso ? undefined : findCanvasLayerById(current.layers, activeLayerId);
    if (active?.type === 'pixel') target = { kind: 'canvas', layerId: active.id };
    else {
      const t = resolveTileTarget(current);
      if (t) target = { kind: 'tile', tileId: t.tile.id, layerId: t.layer.id };
    }
    const loc = target ? locateFloatingTarget(current, target) : null;
    if (!target || !loc) { showNotice(TILE_DIRECT_WRITE_NOTICE); return false; }
    const { layer, originX, originY } = loc;
    const n = layer.resolutionScale || 1;
    // 选区裁切到目标图层覆盖范围（世界坐标），包围盒即悬浮缓冲范围
    const clipped = clipSelection(selection, originX, originY, originX + layer.width / n, originY + layer.height / n);
    if (!clipped) { setStatus('选区不在当前图层范围内'); return false; }
    const { x: bx0, y: by0, width: bw, height: bh } = clipped;
    const bx1 = bx0 + bw;
    const by1 = by0 + bh;
    const rgba = new Uint8ClampedArray(bw * n * bh * n * 4);
    let any = false;
    for (let wy = by0; wy < by1; wy++) {
      for (let wx = bx0; wx < bx1; wx++) {
        if (!inSelection(clipped, wx, wy)) continue;
        for (let j = 0; j < n; j++) {
          for (let i = 0; i < n; i++) {
            const sx = (wx - originX) * n + i;
            const sy = (wy - originY) * n + j;
            const si = (sy * layer.width + sx) * 4;
            const di = (((wy - by0) * n + j) * bw * n + (wx - bx0) * n + i) * 4;
            rgba[di] = layer.rgba[si];
            rgba[di + 1] = layer.rgba[si + 1];
            rgba[di + 2] = layer.rgba[si + 2];
            rgba[di + 3] = layer.rgba[si + 3];
            if (layer.rgba[si + 3]) any = true;
          }
        }
      }
    }
    if (!any) { setStatus('选区内没有可复制的像素'); return false; }
    const beforeDoc = cut ? cloneDocument(current) : undefined;
    if (beforeDoc) {
      const next = cloneDocument(beforeDoc);
      const locNext = locateFloatingTarget(next, target);
      if (!locNext) return false;
      clearPixels(locNext.layer, selectionMask(clipped, locNext.originX, locNext.originY, locNext.layer.resolutionScale || 1));
      // 剪切不单独记撤销点：悬浮期间撤销 / 放弃按 beforeDoc 恢复，写入时统一记一次
      setDocuments((prev) => prev.map((d) => (d.id === next.id ? next : d)));
      docRef.current = next;
      setRenderTick((t) => t + 1);
      broadcastTiles(next, locNext.tileId ?? activeTileId);
    }
    const f: FloatingPixels = {
      docId: current.id, target, scale: n, smooth: isReferenceLayer(layer),
      bx: bx0, by: by0, bw, bh, rgba, baseSelection: selection, dx: 0, dy: 0, cut, beforeDoc,
    };
    floatingRef.current = f;
    setFloating(f);
    setStatus(cut
      ? '已剪切为悬浮像素：拖动调整位置，取消选择或创建新选区时写入'
      : '已复制为悬浮像素：拖动调整位置，取消选择或创建新选区时写入');
    return true;
  }

  function handleBeginFloatingCopy(): boolean { return beginFloating(false); }
  function handleBeginSelectionMove(): boolean { return beginFloating(true); }

  /** 拖动悬浮像素：dx / dy 为相对复制位置的世界像素偏移，选区随之移动 */
  function handleMoveFloating(dx: number, dy: number) {
    const f = floatingRef.current;
    if (!f || (f.dx === dx && f.dy === dy)) return;
    const next = { ...f, dx, dy };
    floatingRef.current = next;
    setFloating(next);
    updateSelection(translateSelection(f.baseSelection, dx, dy));
  }

  /** 选择工具 Alt 拖动 Tile：原位复制出新 Tile（新 ID）并返回其 ID，随后拖动副本 */
  function handleDuplicateTileForDrag(tileId: Id): Id | null {
    const layer = doc?.layers.find(l => l.type === 'tile' && l.tiles.some(t => t.id === tileId));
    if (layer?.type !== 'tile') return null;
    const tile = layer.tiles.find(t => t.id === tileId);
    if (!tile) return null;
    const copy = insertTiles(selectedIds.has(tileId) ? selectedTiles : [tile], 0, 0, tileId, layer);
    if (copy && doc) movingRef.current = doc.id;
    return copy;
  }

  const buildPanelSync = useCallback((panel: PanelId): PanelSyncPayload => {
    const current = docRef.current;
    // 单独编辑时图层面板显示 Tile 内部图层（D-031）
    const iso = isolatedTileRef.current;
    const panelLayers: CanvasLayer[] = iso ? iso.layers : current?.layers ?? [];
    const panelActiveId = iso
      ? (findLayerById(iso.layers, activeTileLayerId ?? '') ?? iso.layers[iso.layers.length - 1])?.id ?? null
      : activeLayerId;
    return {
      panel,
      disabled: !current,
      layers: panelLayers.map((l) => ({
        id: l.id, name: l.name, type: l.type,
        role: l.type === 'pixel' ? l.role : undefined,
        resolutionScale: l.type === 'pixel' ? l.resolutionScale : undefined,
        visible: l.visible, opacity: l.opacity,
        rgbaBase64: l.type === 'pixel' ? bytesToBase64(l.rgba) : undefined,
        width: l.type === 'pixel' ? l.width : undefined,
        height: l.type === 'pixel' ? l.height : undefined,
        tileCount: l.type === 'tile' ? l.tiles.length : undefined,
        active: l.id === panelActiveId,
      })),
      activeLayerId: panelActiveId,
      allowTileLayer: !iso,
      tiles: current ? allTiles(current).map((t) => ({
        id: t.id, name: t.name, width: t.width, height: t.height,
        rgbaBase64: bytesToBase64(compositeCanvas(t)), active: t.id === activeTileId, selected: selectedIds.has(t.id), terrain: t.terrain,
      })) : [],
      activeTileId,
      terrainSet: current?.terrainSet ?? null,
      foreground,
      background,
      palette: paletteSnapshot(paletteLib),
    };
  }, [activeLayerId, activeTileId, selectedIds, activeTileLayerId, isolatedTileId, foreground, background, paletteLib]);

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

  /** 停靠列高度变化与高度求解（D-062）：最小高度之和超出时整列滚动 */
  useLayoutEffect(() => {
    const el = dockColumnRef.current;
    if (!el) return;
    const measure = () => setDockColumnHeight(el.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [editing]);

  const dockLayout = useMemo(
    () => resolveDockLayout(dockColumnHeight, dockOrder, collapsedPanels, panelHeights),
    [dockColumnHeight, dockOrder, collapsedPanels, panelHeights],
  );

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
          for (const g of layout.floating) floatGeometryRef.current[g.panel] = g;
          restorePanels.current = layout.floating;
        }
        layoutLoadedRef.current = true;
        finishStartupTask('layout');
      });
    return () => { cancelled = true; };
  }, []);

  const handleResetLayout = () => {
    restorePanels.current = [];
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
    const fillId = dockLayout.fillPanel;
    const fillEl = fillId && fillId !== panel ? panelElsRef.current[fillId] : null;
    panelResizeRef.current = {
      panel, startY: e.clientY, startHeight: el.getBoundingClientRect().height,
      fillPanel: fillEl ? fillId : null, fillHeight: fillEl ? fillEl.getBoundingClientRect().height : 0,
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
        const min = PANEL_MIN_HEIGHTS[resize.panel];
        // 填充面板要保持至少最小高度：限制被拖面板的最大高度，差值由填充面板吸收
        const maxByFill = resize.fillPanel
          ? resize.startHeight + (resize.fillHeight - PANEL_MIN_HEIGHTS[resize.fillPanel])
          : DOCK_PANEL_MAX_HEIGHT;
        const h = Math.max(min, Math.min(DOCK_PANEL_MAX_HEIGHT, maxByFill, resize.startHeight + delta));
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

  function handleMoveTile(tileId: Id, x: number, y: number) {
    const current = docRef.current;
    if (!current || !tileLayer?.visible) return;
    const tile = getTileById(current, tileId);
    if (!tile) return;
    const dx = x - tile.x, dy = y - tile.y;
    if (!dx && !dy) return;
    if (!movingRef.current) {
      movingRef.current = current.id;
      historyRef.current.push(cloneDocument(current));
      refreshHistory();
    }
    for (const t of selectedIds.has(tileId) ? selectedTiles : [tile]) {
      t.x += dx;
      t.y += dy;
    }
    setRenderTick(t => t + 1);
  }

  function handleMoveTileEnd() {
    if (!movingRef.current) return;
    movingRef.current = null;
    if (!doc) return;
    setDocuments((prev) => prev.map((d) => (d.id === doc.id ? { ...doc, layers: [...doc.layers] } : d)));
    broadcastTiles(doc, activeTileId);
  }

  function handleStrokeStart(color: StrokeColorSource) {
    if (!doc) return;
    strokeColorRef.current = color === 'background' ? backgroundRef.current : foregroundRef.current;
    strokeRef.current = null;
  }

  function strokeLayerOf(target: StrokeTarget): { layer: PixelLayer; mask: ReturnType<typeof selectionMask> } | null {
    if (!doc) return null;
    const layer: PixelLayer | undefined = target.kind === 'tile'
      ? findLayerById(getTileById(doc, target.tileId)?.layers ?? [], target.layerId)
      : doc.layers.find((l): l is PixelLayer => l.id === target.layerId && l.type === 'pixel');
    if (!layer) return null;
    const tile = target.kind === 'tile' ? getTileById(doc, target.tileId) : undefined;
    strokeRef.current ??= { layer, before: layer.rgba.slice(), tileId: tile?.id, docId: doc.id };
    return { layer, mask: selectionMask(selectionRef.current, tile?.x ?? 0, tile?.y ?? 0, layer.resolutionScale || 1) };
  }

  function handleStrokeMove(target: StrokeTarget, x: number, y: number) {
    const hit = strokeLayerOf(target);
    if (!hit) return;
    drawLine(hit.layer, x, y, x, y, strokeColorRef.current, toolRef.current === 'eraser', brushSizeRef.current, brushShapeRef.current, hit.mask, repeat);
    setRenderTick((t) => t + 1);
  }

  /** 直线（直线工具 / 画笔 Shift 从上一笔拉直线）：拖动中反复调用，恢复落笔前像素后重画 (x0,y0)→(x1,y1)，所见即松手结果 */
  function handleStrokeLine(target: StrokeTarget, x0: number, y0: number, x1: number, y1: number) {
    const hit = strokeLayerOf(target);
    if (!hit) return;
    const { layer } = hit;
    let base = lineBaseRef.current;
    if (!base || base.layer !== layer) {
      base = { layer, rgba: strokeRef.current!.before, dirty: null };
      lineBaseRef.current = base;
    }
    const w = layer.width;
    if (repeat) layer.rgba.set(base.rgba);
    else if (base.dirty) {
      const d = base.dirty;
      for (let y = d.y0; y < d.y1; y++) {
        const start = (y * w + d.x0) * 4;
        const end = (y * w + d.x1) * 4;
        layer.rgba.set(base.rgba.subarray(start, end), start);
      }
    }
    // 笔刷模板相对中心的偏移不超过 size，脏矩形按端点外扩 size 并裁切到图层
    const r = brushSizeRef.current;
    base.dirty = {
      x0: Math.max(0, Math.min(w, Math.min(x0, x1) - r)),
      y0: Math.max(0, Math.min(layer.height, Math.min(y0, y1) - r)),
      x1: Math.max(0, Math.min(w, Math.max(x0, x1) + r + 1)),
      y1: Math.max(0, Math.min(layer.height, Math.max(y0, y1) + r + 1)),
    };
    drawLine(layer, x0, y0, x1, y1, strokeColorRef.current, false, r, brushShapeRef.current, hit.mask, repeat);
    setRenderTick((t) => t + 1);
  }

  function handleStrokeEnd() {
    lineBaseRef.current = null;
    const stroke = strokeRef.current;
    strokeRef.current = null;
    if (!stroke || !doc || stroke.docId !== doc.id) return;
    if (!historyRef.current.pushPixels(stroke.layer, stroke.before, stroke.tileId)) return;
    const next = { ...(docRef.current ?? doc), layers: [...doc.layers] };
    commit(next, undefined, true);
    if (stroke.tileId) broadcastTiles(next, stroke.tileId);
  }

  function handleUndo() {
    // 变换期间撤销即取消本次变换（文档尚未改动），不再回退历史，避免提交时以旧快照覆盖
    if (transformRef.current) { cancelTransform(); return; }
    // 悬浮期间撤销即放弃本次复制 / 移动，选区回到原位（D-032）
    if (floatingRef.current) {
      const cut = floatingRef.current.cut;
      discardFloating(true);
      setStatus(cut ? '已撤销移动' : '已撤销复制');
      return;
    }
    if (!doc) return;
    if (strokeRef.current) return;
    if (movingRef.current) return;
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
    if (transformRef.current) { cancelTransform(); return; }
    // 移动悬浮期间源已被剪切：先定稿本次移动再重做，避免把剪切态记成撤销点
    if (floatingRef.current?.cut) commitFloating();
    else discardFloating(true);
    const current = docRef.current;
    if (!current) return;
    if (strokeRef.current) return;
    if (movingRef.current) return;
    const next = historyRef.current.redo(current);
    if (!next) return;
    setDocuments((prev) => prev.map((d) => (d.id === next.id ? next : d)));
    docRef.current = next;
    setRenderTick((t) => t + 1);
    refreshHistory();
    broadcastTiles(next, activeTileId);
    setStatus('已重做');
  }

  function pathOwner(path: string) {
    const key = projectPathKey(path);
    return documentsRef.current.find(d => {
      const current = sessions.get(d.id).path;
      return current && projectPathKey(current) === key;
    });
  }

  async function handleSave(asCopy = false, id = docRef.current?.id): Promise<boolean> {
    if (!id) return false;
    const session = sessions.get(id);
    if (session.saving || strokeRef.current || movingRef.current === id) return false;
    session.saving = true;
    try {
      const initial = documentsRef.current.find(d => d.id === id);
      if (!initial) return false;
      const path = !asCopy && session.path ? session.path :
        await chooseFile('save', initial.name + '.tilingo');
      if (!path) return false;
      if (!/\.tilingo$/i.test(path)) throw new Error('工程文件请使用 .tilingo 扩展名');
      const owner = pathOwner(path);
      if (owner && owner.id !== id) throw new Error('此文件已在其他标签打开，请另选路径');
      if (docRef.current?.id === id) {
        if (importQueueRef.current.length) throw new Error('请先完成多张图片的导入');
        if (transformRef.current) commitTransform();
        commitFloating();
      }
      const current = docRef.current?.id === id ? docRef.current : documentsRef.current.find(d => d.id === id);
      if (!current) return false;
      const revision = session.revision;
      await saveDocument(path, serializeDocument(current));
      session.markSaved(path, revision);
      await recent.change({ kind: 'use', path, width: current.width, height: current.height });
      refreshHistory();
      setStatus('已保存 ' + path);
      if (!session.dirty) await clearRecovery(id).catch(error =>
        showNotice('画布已保存，恢复副本清理失败 · ' + String(error)));
      return !session.dirty;
    } catch (error) {
      const message = '保存失败 · ' + String(error);
      showNotice(message);
      setCloseError(message);
      return false;
    } finally {
      session.saving = false;
    }
  }

  const [closing, setClosing] = useState<{ id?: Id } | null>(null);
  const [closeBusy, setCloseBusy] = useState(false);
  const [closeError, setCloseError] = useState('');
  const closeDialog = useRef<HTMLDialogElement>(null);
  const pending = documents.filter(d => (!closing?.id || d.id === closing.id) && dirty(d.id));
  const [candidates, setCandidates] = useState<RecoveryCandidate[]>([]);
  const [recovering, setRecovering] = useState(false);
  const [recoveryError, setRecoveryError] = useState('');
  const [discardId, setDiscardId] = useState<Id | null>(null);
  const recoveryDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!isTauri()) return;
    let live = true;
    void invoke<RecoveryCandidate[]>('recovery_list').then(items => {
      if (live) setCandidates(items);
    }).catch(error => { if (live) setStatus('无法检查恢复副本 · ' + String(error)); })
      .finally(() => { if (live) finishStartupTask('recovery'); });
    return () => { live = false; };
  }, []);
  useEffect(() => {
    if (candidates.length && !closing && !recoveryDialog.current?.open) recoveryDialog.current?.showModal();
  }, [candidates, closing]);

  async function resolveRecovery(id: Id, discard: boolean) {
    if (recovering) return;
    setRecovering(true);
    setRecoveryError('');
    let acquired = false;
    try {
      if (discard) {
        await invoke('recovery_release', { id, discard: true });
      } else {
        const raw = await invoke<ArrayBuffer>('recovery_read', { id });
        acquired = true;
        const restored = deserializeDocument(new Uint8Array(raw));
        if (restored.id !== id || documentsRef.current.some(d => d.id === id)) throw new Error('画布编号冲突');
        if (transformRef.current || floatingRef.current || strokeRef.current) throw new Error('请先完成当前编辑');
        restored.savePath = restored.name + '.tilingo';
        const session = sessions.get(id);
        session.recovery.restored(session.revision);
        acquired = false;
        exitTransientStates('commit');
        setDocuments(prev => [...prev, restored]);
        setActiveDocId(id);
        setActiveLayerId(restored.layers.at(-1)?.id ?? null);
        setActiveTileId(null);
        setActiveTileLayerId(null);
        broadcastTiles(restored);
        setStatus('已恢复「' + restored.name + '」，请保存到所需位置');
      }
      setCandidates(items => items.filter(item => item.id !== id));
      setDiscardId(null);
    } catch (error) {
      if (acquired) await invoke('recovery_release', { id, discard: false }).catch(() => {});
      setRecoveryError('处理失败，副本仍保留 · ' + String(error));
    } finally {
      setRecovering(false);
    }
  }

  const removing = useRef(new Set<Id>());
  function activateCanvas(target: CanvasDocument) {
    if (target.id === docRef.current?.id) return;
    if (transformRef.current) { showNotice('请先确认或取消自由变换'); return; }
    exitTransientStates('commit');
    setActiveDocId(target.id);
    setActiveLayerId(sessions.get(target.id).activeLayer ?? target.layers.at(-1)?.id ?? null);
    setActiveTileId(null);
    setActiveTileLayerId(null);
    refreshHistory();
    broadcastTiles(target);
  }

  const opening = useRef(false);
  const [dropCount, setDropCount] = useState(0);
  const openState = useRef({ blocked: false, activateCanvas });
  openState.current = {
    blocked: !!(dialog || paletteDialog || closing || candidates.length || recovering),
    activateCanvas,
  };
  function canOpenProjects() {
    if (openState.current.blocked || removing.current.size) return false;
    if (transformRef.current || strokeRef.current || movingRef.current || paintStrokeRef.current) {
      showNotice('请先完成当前编辑再打开画布');
      return false;
    }
    return true;
  }

  async function handleLoad(dropped?: string[], relocate?: string) {
    if (opening.current) { showNotice('正在打开工程，请稍候'); return; }
    if (!canOpenProjects()) return;
    opening.current = true;
    try {
      const paths = dropped ?? [await chooseFile('open')];
      const loaded: CanvasDocument[] = [];
      const used: { path: string; width: number; height: number }[] = [];
      const failed: string[] = [];
      let target: CanvasDocument | undefined;
      for (const path of paths) {
        if (!path || !canOpenProjects()) return;
        const existing = pathOwner(path);
        if (existing) {
          target = existing;
          used.push({ path, width: existing.width, height: existing.height });
          continue;
        }
        try {
          const canvas = deserializeDocument(await loadDocument(path));
          if (!canOpenProjects()) return;
          const owner = pathOwner(path);
          used.push({ path, width: canvas.width, height: canvas.height });
          if (owner) { target = owner; continue; }
          canvas.id = newId();
          canvas.savePath = path;
          loaded.push(canvas);
          target = canvas;
        } catch (error) {
          failed.push((path.split(/[\\/]/).pop() ?? path) + ' · ' + String(error));
        }
      }
      if (!canOpenProjects()) return;
      for (const canvas of loaded) sessions.get(canvas.id).markSaved(canvas.savePath, 0);
      if (loaded.length) setDocuments(prev => [...prev, ...loaded]);
      if (target) {
        openState.current.activateCanvas(target);
        setStatus(loaded.length > 1 ? `已打开 ${loaded.length} 个画布` :
          loaded.length ? '已打开 ' + loaded[0].savePath : '画布已打开 · ' + target.name);
      }
      for (const file of used) void recent.change({ kind: 'use', ...file, relocate });
      if (failed.length) showNotice(`${failed.length} 个工程打开失败 · ${failed[0]}`);
    } catch (error) {
      showNotice('打开失败 · ' + String(error));
    } finally {
      opening.current = false;
    }
  }

  // 主窗口只注册一次原生文件拖放监听，使用最新会话处理异步事件。
  const dropHandler = useRef(handleLoad);
  dropHandler.current = handleLoad;
  useEffect(() => {
    if (!isTauri()) return;
    let live = true;
    const subscription = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (!live || payload.type === 'over') return;
      if (payload.type === 'leave') { setDropCount(0); return; }
      const projects = droppedProjects(payload.paths);
      if (payload.type === 'enter') {
        setDropCount(openState.current.blocked || opening.current ? 0 : projects.length);
        return;
      }
      setDropCount(0);
      if (projects.length) void dropHandler.current(projects);
    });
    void subscription.catch(error => {
      if (live) showNotice('工程拖放不可用 · ' + String(error));
    });
    return () => {
      live = false;
      void subscription.then(dispose => dispose()).catch(() => {});
    };
  }, []);


  const autoSaving = useRef(false);
  const autoSave = useRef(async () => {});
  autoSave.current = async () => {
    if (autoSaving.current || closing || !settingsLoadedRef.current) return;
    autoSaving.current = true;
    try {
      for (const item of documentsRef.current) {
        if (removing.current.has(item.id) || !documentsRef.current.includes(item)) continue;
        const session = sessions.get(item.id);
        if (session.saving || movingRef.current === item.id || strokeRef.current?.docId === item.id ||
            paintStrokeRef.current?.id === item.id || floatingRef.current?.docId === item.id) continue;
        try {
          if (session.dirty) {
            const saved = await session.recovery.update(item, session.revision, content =>
              invoke<void>('recovery_write', content, { headers: { 'x-tilingo-id': item.id } }));
            if (saved) refreshHistory();
          } else {
            await clearRecovery(item.id);
          }
        } catch (error) {
          showNotice('「' + item.name + '」自动保存失败 · ' + String(error));
        }
      }
    } finally {
      autoSaving.current = false;
    }
  };
  useEffect(() => {
    if (!isTauri()) return;
    return scheduleRecovery(autoSaveSeconds, () => void autoSave.current());
  }, [autoSaveSeconds]);

  function recoveryHint(id: Id) {
    const time = sessions.get(id).recovery.savedAt;
    return time ? '尚未手动保存 · 最近恢复副本 ' + new Date(time).toLocaleTimeString() : '未保存';
  }

  function clearRecovery(id: Id) {
    return sessions.get(id).recovery.discard(() => invoke<void>('recovery_release', { id, discard: true }));
  }

  async function closeAfterCleanup(id?: Id) {
    const targets = documentsRef.current.filter(d => !id || d.id === id);
    const versions = targets.map(d => sessions.get(d.id).revision);
    targets.forEach(d => removing.current.add(d.id));
    try {
      await Promise.all(targets.map(d => clearRecovery(d.id)));
      if (strokeRef.current || movingRef.current || targets.some((d, i) => sessions.get(d.id).revision !== versions[i])
          || (!id && documentsRef.current.length !== targets.length)) {
        throw new Error('关闭期间画布有新修改，请确认后再关闭');
      }
      if (id) handleCloseCanvas(id);
      else await invoke('finish_exit');
    } finally {
      targets.forEach(d => removing.current.delete(d.id));
    }
  }

  const requestClose = (id?: Id) => {
    if (closing || recovering || removing.current.size) return;
    if (opening.current) { showNotice('请等待工程打开完成'); return; }
    if (strokeRef.current || movingRef.current || documents.some(d => sessions.get(d.id).saving)) {
      showNotice('请等待当前绘制或保存结束');
      return;
    }
    if (id ? !dirty(id) : !documents.some(d => dirty(d.id))) {
      void closeAfterCleanup(id).catch(error => showNotice('关闭失败 · ' + String(error)));
      return;
    }
    setCloseError('');
    setClosing({ id });
  };
  const requestExit = useRef(requestClose);
  requestExit.current = requestClose;
  useEffect(() => {
    if (!isTauri()) return;
    const stop = listen('canvas://exit', () => requestExit.current());
    return () => { void stop.then(fn => fn()); };
  }, []);
  useEffect(() => {
    if (closing) closeDialog.current?.showModal();
  }, [closing]);

  async function finishClose(save: boolean) {
    if (!closing || closeBusy) return;
    setCloseBusy(true);
    setCloseError('');
    try {
      if (save) {
        for (const item of pending) if (!await handleSave(false, item.id)) return;
        if (documentsRef.current.some(d => (!closing.id || closing.id === d.id) && sessions.get(d.id).dirty)) {
          setCloseError('保存期间画布有新修改，请再次保存');
          return;
        }
      }
      await closeAfterCleanup(closing.id);
      setClosing(null);
    } catch (error) {
      setCloseError(String(error));
    } finally {
      setCloseBusy(false);
    }
  }

  function newCanvas() {
    if (transformRef.current) { showNotice('请先确认或取消自由变换'); return; }
    setDialogError('');
    setDialog('new-canvas');
  }

  const fileCommands = {
    'file.new': newCanvas,
    'file.open': () => void handleLoad(),
    'edit.save': () => void handleSave(),
    'file.saveAs': () => void handleSave(true),
    'file.exportPng': () => void handleExportPng(),
    'file.close': () => { if (doc) requestClose(doc.id); },
  } satisfies Partial<Record<ShortcutId, () => void>>;

  async function handleExportPng() {
    // 导出所见即所得：未提交的变换与悬浮像素先写入再导出
    if (transformRef.current) commitTransform();
    commitFloating();
    const doc = docRef.current;
    if (!doc) return;
    const path = (sessions.get(doc.id).path ?? doc.savePath).replace(/\.tilingo$/i, '') + '.png';
    try {
      const saved = await savePng(path, compositeCanvasDocument(doc), doc.width, doc.height);
      if (saved) setStatus('已导出 PNG（不含参考层） · ' + saved);
    } catch (error) {
      showNotice('导出失败 · ' + String(error));
    }
  }

  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | null = null;
    let cancelled = false;
    // 宿主级 Alt 物理状态为权威：绕开 WebView2 对 Alt 系统键的 keydown 延迟与 keyup 丢失
    const applyNativeAlt = (held: boolean) => {
      nativeAltRef.current = held;
      const sc = shortcutsRef.current;
      if (sc['hold.pan'] === 'Alt') setSpaceHeld(held);
      if (sc['hold.tempSelect'] === 'Alt') setTempSelect(held);
      if (sc['hold.tempPicker'] === 'Alt') {
        setTempPicker(held && supportsTempPicker(toolRef.current) && canPaintRef.current);
      }
    };
    void listen<boolean>('alt://state', (e) => applyNativeAlt(e.payload)).then((fn) => {
      if (cancelled) fn(); else unlisten = fn;
    });
    // 失焦期间可能漏收宿主事件：仅在已收到过宿主事件（宿主权威可用）时按物理状态同步，
    // 否则不启用宿主权威，避免屏蔽 DOM 快捷键路径
    const onFocus = () => {
      if (nativeAltRef.current === null) return;
      void invoke<boolean>('alt_key_held').then((held) => {
        if (!cancelled && document.hasFocus()) applyNativeAlt(held);
      }).catch(() => {});
    };
    window.addEventListener('focus', onFocus);
    return () => {
      cancelled = true;
      unlisten?.();
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  useEffect(() => {
    // 按住型临时键松开检测：绑定为修饰键时，事件里该修饰键不再按下即视为松开
    const holdReleased = (binding: string | null, e: KeyboardEvent) =>
      !!binding && (holdBindingFromEvent(e) === binding || (isModifierName(binding) && !isModifierHeld(binding, e)));
    // 绑定为 Alt 且已收到宿主权威状态时，DOM 的 Alt 事件仅作辅助，不覆盖权威状态
    const nativeManaged = (binding: string | null) => binding === 'Alt' && nativeAltRef.current !== null;

    const onKeyDown = (e: KeyboardEvent) => {
      if (clearRecent.current?.open || (e.key === ' ' && e.target instanceof HTMLElement && e.target.closest('.home button'))) return;
      if (closing || candidates.length || (e.target instanceof HTMLElement && e.target.closest('.peek-reference') && e.key === ' ')) return;
      // Alt 单按会激活窗口菜单并抢走焦点，统一阻止
      if (e.key === 'Alt') e.preventDefault();
      const target = e.target as HTMLElement | null;
      if (dialog || paletteDialog || e.isComposing || target?.isContentEditable ||
          (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return;
      const sc = shortcutsRef.current;
      const cmd = commandBindingFromEvent(e);
      const is = (id: ShortcutId) => !!cmd && cmd === sc[id];
      const fileCommand = (Object.keys(fileCommands) as (keyof typeof fileCommands)[]).find(is);
      if (fileCommand) {
        e.preventDefault();
        if (e.repeat || removing.current.size || opening.current) return;
        if (!docRef.current && fileCommand !== 'file.new' && fileCommand !== 'file.open') return;
        if (strokeRef.current || movingRef.current || paintStrokeRef.current) {
          showNotice('请先完成当前编辑');
          return;
        }
        fileCommands[fileCommand]();
        return;
      }
      // 临时抓手按住键（D-033，默认空格）：变换中或无画布时也保持平移响应
      const pan = sc['hold.pan'];
      if (pan && !nativeManaged(pan) && holdBindingFromEvent(e) === pan) { e.preventDefault(); setSpaceHeld(true); }
      if (!docRef.current) return;
      if (transformRef.current) {
        // 保存时提交当前变换，撤销或切换工具时取消。
        const toolKeys: [ShortcutId, EditorTool][] = [
          ['tool.select', 'select'], ['tool.marquee', 'marquee'], ['tool.hand', 'hand'], ['tool.bucket', 'bucket'],
          ['tool.brush', 'brush'], ['tool.line', 'line'], ['tool.eraser', 'eraser'], ['tool.picker', 'picker'],
        ];
        const toolHit = toolKeys.find(([id]) => is(id));
        if (is('transform.commit')) { e.preventDefault(); commitTransform(); }
        else if (is('transform.cancel') || is('edit.undo')) { e.preventDefault(); cancelTransform(); }
        else if (is('edit.deletePixels')) { e.preventDefault(); dropTransform(); setStatus('已删除浮动内容'); }
        else if (toolHit) { e.preventDefault(); handleSelectTool(toolHit[1]); }
        return;
      }
      // 按住型临时键（D-033）：临时选择 / 上色工具下临时吸管
      const hold = holdBindingFromEvent(e);
      if (hold) {
        if (hold === sc['hold.tempSelect'] && !nativeManaged(sc['hold.tempSelect'])) { e.preventDefault(); setTempSelect(true); }
        if (hold === sc['hold.tempPicker'] && !nativeManaged(sc['hold.tempPicker'])
          && supportsTempPicker(toolRef.current) && canPaintRef.current) { e.preventDefault(); setTempPicker(true); }
      }
      if (!cmd) return;
      const paint = canPaintRef.current;
      let handled = true;
      let keepTempSelect = false;
      if (is('tool.transform')) beginLayerTransform();
      else if (is('edit.copy')) handleCopySelection(false);
      else if (is('edit.cut')) handleCopySelection(true);
      else if (is('edit.paste')) {
        // 默认 Ctrl+V 由系统 paste 事件处理（可直接拿到剪贴板图片）；改键后由程序主动读取剪贴板
        if (cmd === 'Ctrl+V' && !tileLayer) handled = false;
        else pasteFromClipboard();
      }
      else if (is('edit.pasteInPlace')) { pasteInPlaceGuardRef.current = Date.now(); pasteFromClipboard(true); }
      else if (is('edit.undo')) { handleUndo(); keepTempSelect = true; }
      else if (is('edit.redo')) { handleRedo(); keepTempSelect = true; }
      else if (is('edit.selectAll')) handleSelectAll();
      else if (is('edit.deselect')) handleDeselect();
      else if (is('edit.escape')) {
        if (tileLayer ? selectedTiles.length : selectionRef.current) handleDeselect();
        else if (isolatedTileRef.current) handleExitTileIsolation();
        else handled = false;
      }
      else if (is('edit.deletePixels')) handleDeleteSelectionPixels();
      else if (is('tool.select')) setTool('select');
      else if (is('tool.marquee')) setTool('marquee');
      else if (is('tool.hand')) setTool('hand');
      else if (is('tool.bucket') && paint) setTool('bucket');
      else if (is('tool.brush') && paint) setTool('brush');
      else if (is('tool.line') && paint) setTool('line');
      else if (is('tool.eraser') && paint) setTool('eraser');
      else if (is('tool.picker') && doc) setTool('picker');
      else handled = false;
      if (handled) {
        e.preventDefault();
        if (!keepTempSelect) {
          const altHeld = nativeAltRef.current === true;
          setTempSelect(nativeManaged(sc['hold.tempSelect']) ? altHeld : false);
          setTempPicker(nativeManaged(sc['hold.tempPicker'])
            ? altHeld && supportsTempPicker(toolRef.current) && canPaintRef.current : false);
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Alt') e.preventDefault();
      const sc = shortcutsRef.current;
      const pan = sc['hold.pan'];
      if (pan && !nativeManaged(pan)
        && (holdBindingFromEvent(e) === pan || (isModifierName(pan) && !isModifierHeld(pan, e)))) setSpaceHeld(false);
      if (!nativeManaged(sc['hold.tempSelect']) && holdReleased(sc['hold.tempSelect'], e)) setTempSelect(false);
      if (!nativeManaged(sc['hold.tempPicker']) && holdReleased(sc['hold.tempPicker'], e)) setTempPicker(false);
    };
    const clearHolds = () => { setSpaceHeld(false); setTempSelect(false); setTempPicker(false); };
    const onVisibility = () => { if (document.hidden) clearHolds(); };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', clearHolds);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', clearHolds);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  });

  useEffect(() => {
    if (!canPaint && (tool === 'brush' || tool === 'line' || tool === 'eraser' || tool === 'bucket')) {
      setTool('select');
      setTempPicker(false);
    }
  }, [canPaint, tool]);

  // 悬浮像素随选区状态保持：切换工具 / 图层 / Tile 单独编辑不落下，只在取消选择、新建选区或文档级操作时写入

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      // 粘贴快捷键被改为非 Ctrl+V 时，系统 Ctrl+V 粘贴事件不再生效（D-033）
      if (shortcutsRef.current['edit.paste'] !== 'Ctrl+V') return;
      // Ctrl+Shift+V 已由 keydown 处理为原地粘贴，避免系统 paste 事件再触发一次偏移粘贴
      if (Date.now() - pasteInPlaceGuardRef.current < 200) return;
      // 同步取出系统剪贴板图片（事件结束后 clipboardData 失效），再异步校验内部标记决定来源
      const files: File[] = [];
      for (const item of Array.from(e.clipboardData?.items ?? [])) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) files.push(file);
        }
      }
      e.preventDefault();
      void pasteFromClipboard(false, files);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  });

  useEffect(() => {
    for (const panel of floatingPanels) {
      void emitPanelSync(panel, buildPanelSync(panel));
    }
  }, [doc, activeLayerId, activeTileId, activeTileLayerId, isolatedTileId, foreground, background, paletteLib, floatingPanels, buildPanelSync, renderTick]);

  // ---- 调色板库（D-037）----
  const MAX_PALETTES = 32;

  const mutateActivePalette = (fn: (p: Palette) => Palette) => {
    setPaletteLib((lib) => {
      const current = activePalette(lib);
      if (!current) return lib;
      const next = fn(current);
      if (next === current) return lib;
      const finalized = next.colors === current.colors ? next : { ...next, preview: makePalettePreview(next.colors) };
      return { ...lib, palettes: lib.palettes.map((p) => (p.id === current.id ? finalized : p)) };
    });
  };

  const handlePaletteAction = (a: PaletteActionPayload) => {
    switch (a.action) {
      case 'set-foreground': setForeground(a.color); return;
      case 'set-background': setBackground(a.color); return;
      case 'select-palette':
        setPaletteLib((lib) => (lib.palettes.some((p) => p.id === a.id) ? { ...lib, activePaletteId: a.id } : lib));
        return;
      case 'create-palette':
        if (paletteLibRef.current.palettes.length >= MAX_PALETTES) { showNotice(`调色板数量已达上限（${MAX_PALETTES}）`); return; }
        setPaletteDialogError('');
        setPaletteDialogName(`调色板 ${paletteLibRef.current.palettes.length + 1}`);
        setPaletteDialog({ kind: 'name', mode: 'create', title: '新建调色板', confirmLabel: '创建', value: '' });
        return;
      case 'duplicate-palette': {
        const lib = paletteLibRef.current;
        const current = activePalette(lib);
        if (!current) return;
        if (lib.palettes.length >= MAX_PALETTES) { showNotice(`调色板数量已达上限（${MAX_PALETTES}）`); return; }
        const copy = createPalette(`${current.name} 副本`, current.colors, {
          locked: true, sortMode: current.sortMode,
        });
        setPaletteLib({ ...lib, palettes: [...lib.palettes, copy], activePaletteId: copy.id });
        showNotice(`已复制为「${copy.name}」`);
        return;
      }
      case 'rename-palette': {
        const current = activePalette(paletteLibRef.current);
        if (!current) return;
        setPaletteDialogError('');
        setPaletteDialogName(current.name);
        setPaletteDialog({ kind: 'name', mode: 'rename', title: '重命名调色板', confirmLabel: '重命名', value: '' });
        return;
      }
      case 'delete-palette': {
        const lib = paletteLibRef.current;
        const current = activePalette(lib);
        if (!current || lib.palettes.length <= 1) return;
        setPaletteDialog({
          kind: 'confirm', title: `删除调色板「${current.name}」？`,
          description: '该色板的色块将被移除，此操作不可撤销。', confirmLabel: '删除',
          action: () => setPaletteLib((l) => {
            const idx = l.palettes.findIndex((p) => p.id === current.id);
            const rest = l.palettes.filter((p) => p.id !== current.id);
            const activePaletteId = l.activePaletteId === current.id ? rest[Math.max(0, idx - 1)].id : l.activePaletteId;
            return { ...l, palettes: rest, activePaletteId };
          }),
        });
        return;
      }
      case 'reset-palette': {
        const current = activePalette(paletteLibRef.current);
        if (!current || current.locked) { showNotice('请先解锁色板'); return; }
        setPaletteDialog({
          kind: 'confirm', title: '恢复内置 32 色？',
          description: '当前色板的色块将被内置 32 色预设替换，并重新锁定。', confirmLabel: '恢复',
          action: () => mutateActivePalette((p) => ({
            ...p, colors: DEFAULT_PALETTE_HEX.map((h) => parseHexColor(h)!),
            sortMode: 'custom', locked: true,
          })),
        });
        return;
      }
      case 'toggle-lock':
        mutateActivePalette((p) => ({ ...p, locked: a.locked }));
        return;
      case 'set-swatch-size':
        setPaletteLib((lib) => {
          const size = clampSwatchSize(a.size);
          return size === lib.swatchSize ? lib : { ...lib, swatchSize: size };
        });
        return;
      case 'set-sort-mode':
        mutateActivePalette((p) => (p.locked ? p : { ...p, sortMode: a.mode, colors: sortPaletteColors(p.colors, a.mode) }));
        return;
      case 'add-color': {
        const current = activePalette(paletteLibRef.current);
        if (!current) return;
        const { palette: next, duplicateIndex } = appendPaletteColor(current, a.color);
        if (duplicateIndex === -2) { showNotice(`色板色块已达上限（${MAX_PALETTE_COLORS} 色）`); return; }
        if (duplicateIndex >= 0) { showNotice('该颜色已在色板中'); return; }
        mutateActivePalette(() => next);
        setStatus(`已添加色块 ${rgbaToHex(a.color)}`);
        return;
      }
      case 'update-color':
        mutateActivePalette((p) => {
          if (p.locked || a.index < 0 || a.index >= p.colors.length) return p;
          const colors = p.colors.slice();
          colors[a.index] = a.color;
          return { ...p, colors, sortMode: 'custom' };
        });
        return;
      case 'delete-color':
        mutateActivePalette((p) => (p.locked || a.index < 0 || a.index >= p.colors.length
          ? p : { ...p, colors: p.colors.filter((_, i) => i !== a.index), sortMode: 'custom' }));
        return;
      case 'reorder-color': {
        const current = activePalette(paletteLibRef.current);
        if (!current || current.locked) { showNotice('请先解锁色板'); return; }
        const { fromIndex, toIndex } = a;
        if (fromIndex < 0 || fromIndex >= current.colors.length || toIndex < 0 || toIndex >= current.colors.length || fromIndex === toIndex) return;
        mutateActivePalette((p) => {
          const colors = p.colors.slice();
          const [moved] = colors.splice(fromIndex, 1);
          colors.splice(toIndex, 0, moved);
          return { ...p, colors, sortMode: 'custom' };
        });
        return;
      }
      case 'clear-colors': {
        const current = activePalette(paletteLibRef.current);
        if (!current || current.locked || current.colors.length === 0) return;
        setPaletteDialog({
          kind: 'confirm', title: '清空当前色板？',
          description: '将移除当前色板的全部色块。', confirmLabel: '清空',
          action: () => mutateActivePalette((p) => ({ ...p, colors: [], sortMode: 'custom' })),
        });
        return;
      }
      case 'open-extract-dialog':
        setPaletteDialog({ kind: 'extract', source: a.source });
        return;
    }
  };

  const handleExtractConfirm = (colors: RGBA[], target: ExtractTarget, name: string) => {
    const dlg = paletteDialog;
    if (!dlg || dlg.kind !== 'extract' || colors.length === 0) return;
    const lib = paletteLibRef.current;
    const current = activePalette(lib);
    if (target === 'new') {
      if (lib.palettes.length >= MAX_PALETTES) { showNotice(`调色板数量已达上限（${MAX_PALETTES}）`); return; }
      const created = createPalette(name, colors, { locked: true, sortMode: 'custom' });
      setPaletteLib({ ...lib, palettes: [...lib.palettes, created], activePaletteId: created.id });
      setStatus(`已新建色板「${created.name}」，提取 ${colors.length} 色`);
    } else {
      if (!current || current.locked) { showNotice('请先解锁色板'); return; }
      let nextColors: RGBA[];
      if (target === 'replace') {
        nextColors = colors.slice(0, MAX_PALETTE_COLORS);
      } else {
        nextColors = current.colors.slice();
        const existing = new Set(nextColors.map(rgbaKey));
        for (const c of colors) {
          if (nextColors.length >= MAX_PALETTE_COLORS) break;
          const k = rgbaKey(c);
          if (!existing.has(k)) { existing.add(k); nextColors.push(c); }
        }
      }
      mutateActivePalette((p) => ({ ...p, colors: nextColors, sortMode: 'custom' }));
      setStatus(target === 'replace' ? `已替换当前色板，共 ${nextColors.length} 色` : `已追加 ${nextColors.length - current.colors.length} 色`);
    }
    setPaletteDialog(null);
  };

  // 启动时加载 palettes.json；后续变化自动持久化
  useEffect(() => {
    let cancelled = false;
    void loadPaletteLibrary().catch(() => null).then((lib) => {
      if (!cancelled && lib) setPaletteLib(lib);
    }).finally(() => {
      if (cancelled) return;
      paletteLibLoadedRef.current = true;
      finishStartupTask('palette');
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!paletteLibLoadedRef.current) return;
    void savePaletteLibrary(paletteLib).catch((err) => setStatus(`保存调色板失败：${String(err)}`));
  }, [paletteLib]);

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
          case 'select-layer': handleSelectLayer(a.id); break;
        }
      } else if (a.panel === 'tiles') {
        switch (a.action) {
          case 'select-tile': handlePanelSelectTile(a.id, a.toggle); break;
          case 'add-blank-tile': handleAddBlankTile(); break;
          case 'create-from-template': setDialogError(''); setDialog('new-tile'); break;
          case 'clone-tile': handleCloneTile(); break;
          case 'delete-tile': handleDeleteTile(); break;
          case 'isolate-tile': handleEnterTileIsolation(a.id); break;
          case 'paint-begin': handlePaintBegin(); break;
          case 'paint-end': handlePaintEnd(); break;
          case 'reorder-tile': handleReorderTile(a.fromIndex, a.toIndex); break;
          case 'set-terrain': handleTerrainChange(a.id, a.terrain, !!paintStrokeRef.current); break;
          case 'manage-terrain-set': handleManageTerrainSet(); break;
          case 'update-terrain-set': handleSaveTerrainSet(a.set); break;
        }
      } else if (a.panel === 'palette') {
        handlePaletteAction(a);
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
  const settingsRef = useRef<AppSettings>({ version: 2, themeId, themeOverrides, customThemes, undoDepth, autoSaveSeconds, defaultCanvasWidth, defaultCanvasHeight, checkerSize, gridSize, gridColor });
  settingsRef.current = { version: 2, themeId, themeOverrides, customThemes, undoDepth, autoSaveSeconds, defaultCanvasWidth, defaultCanvasHeight, checkerSize, gridSize, gridColor };

  /** 应用一份完整设置：写入状态、应用主题、调整撤销上限、预填新建画布默认值 */
  const applySettings = useCallback((s: AppSettings) => {
    setThemeId(s.themeId);
    setThemeOverrides(s.themeOverrides);
    setCustomThemes(s.customThemes);
    applyTheme(resolveFromSettings(s));
    applyCheckerSize(s.checkerSize);
    setUndoDepth(s.undoDepth);
    setAutoSaveSeconds(s.autoSaveSeconds);
    sessions.setLimit(s.undoDepth);
    setDefaultCanvasWidth(s.defaultCanvasWidth);
    setDefaultCanvasHeight(s.defaultCanvasHeight);
    setNewCanvasWidth(String(s.defaultCanvasWidth));
    setNewCanvasHeight(String(s.defaultCanvasHeight));
    setCheckerSize(s.checkerSize);
    applyGridSize(s.gridSize);
    setGridSize(s.gridSize);
    setGridColor(s.gridColor);
  }, []);

  // 设置变化时持久化到 settings.json，同步给首选项窗口，并应用与广播主题到全部窗口
  useEffect(() => {
    if (!settingsLoadedRef.current) return;
    const settings = settingsRef.current;
    applyTheme(resolveFromSettings(settings));
    void saveSettings(settings).catch((err) => setStatus(`保存设置失败：${String(err)}`));
    void emitSettingsSync(settings);
    void emitThemeChanged(resolveFromSettings(settings));
    void emitCheckerChanged(settings.checkerSize);
    void emitGridSizeChanged(settings.gridSize);
  }, [themeId, themeOverrides, customThemes, undoDepth, autoSaveSeconds, defaultCanvasWidth, defaultCanvasHeight, checkerSize, gridSize, gridColor]);

  // 启动时从 settings.json 加载设置；文件缺失时仍应用默认设置，避免画布沿用内置暗色主题的淡网格线
  useEffect(() => {
    let cancelled = false;
    void loadSettings()
      .catch(() => null)
      .then((settings) => {
        if (cancelled) return;
        applySettings(settings ?? DEFAULT_SETTINGS);
      })
      .finally(() => {
        if (cancelled) return;
        settingsLoadedRef.current = true;
        finishStartupTask('settings');
      });
    return () => { cancelled = true; };
  }, [applySettings]);

  const syncTemplateContext = useCallback(() => {
    if (!isTauri()) return;
    void emitTo('templates', 'templates://context', templateTargetRef.current !== null)
      .catch((err) => setStatus(`同步模板入口失败：${String(err)}`));
  }, []);

  async function handleManageTemplates(selectTemplate: ((id: string) => void) | null) {
    templateTargetRef.current = selectTemplate;
    try {
      await openTemplatesWindow();
      syncTemplateContext(); // 已打开的窗口不会再发 ready
    } catch (err) {
      templateTargetRef.current = null;
      setStatus(`打开模板管理失败：${String(err)}`);
    }
  }

  useLayoutEffect(() => {
    if (dialog === 'new-tile' || !templateTargetRef.current) return;
    templateTargetRef.current = null;
    syncTemplateContext();
  }, [dialog, syncTemplateContext]);

  // 使用时也从磁盘同步，不能假设保存通知已送达或之前的刷新已完成。
  useEffect(() => {
    if (!isTauri()) return;
    let revision = 0;
    const refresh = async (useId?: string) => {
      const target = templateTargetRef.current;
      if (useId !== undefined && !target) { syncTemplateContext(); return; }
      const request = ++revision;
      try {
        const next = await loadTemplateLibraryModels();
        if (request !== revision) return;
        setTemplates(next);
        if (useId === undefined || !target || target !== templateTargetRef.current) return;
        if (!next.some((t) => t.id === useId)) throw new Error('所选模板已不存在');
        target(useId);
        await emitTo('templates', 'templates://close-request');
      } catch (err) {
        if (request !== revision) return;
        const message = `同步模板失败：${String(err)}`;
        setStatus(message);
        if (useId !== undefined && target === templateTargetRef.current) {
          void emitTo('templates', 'templates://use-error', message).catch(() => {});
        }
      }
    };
    // 大型模板库可在工作区内继续加载，不让非关键资源阻止打开文件。
    let active = true;
    const ready = () => { if (active) finishStartupTask('templates'); };
    const timeout = window.setTimeout(ready, 5000);
    void refresh().finally(() => { window.clearTimeout(timeout); ready(); });
    const listeners = [
      listen('templates://ready', syncTemplateContext),
      listen('templates://changed', () => { void refresh(); }),
      listen<string>('templates://use', (event) => { void refresh(event.payload); }),
      listen('templates://closed', () => { templateTargetRef.current = null; }),
    ];
    void Promise.all(listeners).catch((err) => setStatus(`模板窗口通信失败：${String(err)}`));
    return () => {
      active = false;
      window.clearTimeout(timeout);
      revision++;
      listeners.forEach((listener) => { void listener.then((unlisten) => unlisten(), () => {}); });
    };
  }, [syncTemplateContext]);

  // 首选项窗口就绪时回推当前设置与快捷键；收到修改时即时生效
  useEffect(() => {
    if (!isTauri()) return;
    let unlistenReady: (() => void) | null = null;
    let unlistenUpdate: (() => void) | null = null;
    let unlistenShortcuts: (() => void) | null = null;
    void listen('settings://ready', () => {
      void emitSettingsSync(settingsRef.current);
      void emitShortcutsSync(shortcutsRef.current);
    }).then((fn) => { unlistenReady = fn; });
    void listen<SettingsUpdatePayload>('settings://update', (event) => {
      applySettings(event.payload.settings);
    }).then((fn) => { unlistenUpdate = fn; });
    void listen<ShortcutsPayload>('shortcuts://update', (event) => {
      setShortcuts(resolveShortcuts(event.payload.shortcuts));
    }).then((fn) => { unlistenShortcuts = fn; });
    return () => { unlistenReady?.(); unlistenUpdate?.(); unlistenShortcuts?.(); };
  }, [applySettings]);

  // ---- 快捷键（D-033）：单独持久化到 shortcuts.json ----
  const shortcutsLoadedRef = useRef(false);
  useEffect(() => {
    applyShortcuts(shortcuts);
    if (!shortcutsLoadedRef.current) return;
    void saveShortcuts(diffShortcuts(shortcuts)).catch((err) => setStatus(`保存快捷键失败：${String(err)}`));
    void emitShortcutsSync(shortcuts);
  }, [shortcuts]);

  useEffect(() => {
    let cancelled = false;
    void loadShortcuts()
      .catch(() => null)
      .then((overrides) => {
        if (cancelled || !overrides) return;
        setShortcuts(resolveShortcuts(overrides));
      })
      .finally(() => {
        if (cancelled) return;
        shortcutsLoadedRef.current = true;
        finishStartupTask('shortcuts');
      });
    return () => { cancelled = true; };
  }, []);

  const menuGroups: MenuGroup[] = [
    {
      label: '文件',
      items: [
        { label: '新建画布…', shortcut: keyLabel('file.new'), action: fileCommands['file.new'] },
        { label: '打开画布…', shortcut: keyLabel('file.open'), action: fileCommands['file.open'] },
        { label: '最近打开', disabled: !recent.rows.length, children: [
          ...[...recent.rows].sort(pinnedFirst).map(row => ({
            label: (row.pinned ? '★  ' : '') + filename(row.path), title: row.path, action: () => void handleLoad([row.path]),
          })),
          { label: 'divider', divider: true },
          { label: '清除最近记录…', action: showClearRecent },
        ] },
        { label: 'divider', divider: true },
        { label: '保存画布', shortcut: keyLabel('edit.save'), action: fileCommands['edit.save'], disabled: !doc },
        { label: '画布另存为…', shortcut: keyLabel('file.saveAs'), action: fileCommands['file.saveAs'], disabled: !doc },
        { label: 'divider', divider: true },
        { label: '导入参考图…', action: () => fileInputRef.current?.click(), disabled: !doc },
        { label: '导出 PNG（按画布尺寸）', shortcut: keyLabel('file.exportPng'), action: fileCommands['file.exportPng'], disabled: !doc },
        { label: 'divider', divider: true },
        { label: '关闭当前画布', shortcut: keyLabel('file.close'), action: fileCommands['file.close'], disabled: !doc },
      ],
    },
    {
      label: '编辑',
      items: [
        { label: `撤销  ${keyLabel('edit.undo')}`, action: handleUndo, disabled: !historyStateRef.current.canUndo },
        { label: `重做  ${keyLabel('edit.redo')}`, action: handleRedo, disabled: !historyStateRef.current.canRedo },
        { label: 'divider', divider: true },
        { label: `全选  ${keyLabel('edit.selectAll')}`, action: handleSelectAll, disabled: !doc },
        { label: `取消选择  ${keyLabel('edit.deselect')} / ${keyLabel('edit.escape')}`, action: handleDeselect, disabled: tileLayer ? !selectedTiles.length : !selection },
        { label: 'divider', divider: true },
        { label: `自由变换  ${keyLabel('tool.transform')}`, action: beginLayerTransform, disabled: !doc || !!transform || (isolatedTile ? !activeTileLayer : !activeLayer || activeLayer.type !== 'pixel') },
        { label: `复制  ${keyLabel('edit.copy')}`, action: () => handleCopySelection(false), disabled: tileLayer ? !selectedTiles.length : !editLayer },
        { label: `剪切  ${keyLabel('edit.cut')}`, action: () => handleCopySelection(true), disabled: tileLayer ? !selectedTiles.length : !editLayer },
        { label: `粘贴  ${keyLabel('edit.paste')}`, action: () => void pasteFromClipboard(), disabled: !doc },
        { label: `原地粘贴  ${keyLabel('edit.pasteInPlace')}`, action: () => void pasteFromClipboard(true), disabled: !doc || (tileLayer ? tileClipboard.current?.docId !== doc.id : !internalClipboardRef.current) },
        { label: 'divider', divider: true },
        { label: '创建 Tile 副本', action: handleCloneTile, disabled: !selectedTiles.length },
        { label: '删除 Tile', action: handleDeleteTile, disabled: !selectedTiles.length },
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
        { label: actualSize ? '关闭 1:1 预览' : '打开 1:1 预览', action: () => setActualSize(v => !v), disabled: !doc },
        { label: repeat ? '退出无缝平铺' : '无缝平铺绘制', action: () => setRepeat(v => !v), disabled: !doc || !!transform },
        { label: '100%', action: () => sendViewCommand('100'), disabled: !doc },
        { label: 'divider', divider: true },
        { label: doc?.showGrid ? '隐藏网格辅助线' : '显示网格辅助线', action: () => doc && handleLayerChange((d) => { d.showGrid = !d.showGrid; }), disabled: !doc },
      ],
    },
    {
      label: '图层',
      items: [
        { label: '+ 像素图层', action: handleAddPixelLayer, disabled: !doc },
        { label: '+ Tile 图层', action: handleAddTileLayer, disabled: !doc || !!isolatedTile },
        { label: '+ 参考图图层…', action: () => { setDialogError(''); setDialog('new-reference'); }, disabled: !doc },
        { label: '导入参考图…', action: () => fileInputRef.current?.click(), disabled: !doc },
      ],
    },
    {
      label: '瓦片',
      items: [
        { label: '拼接预览…', action: handleOpenPreview, disabled: !doc },
        { label: '地形设置…', action: handleManageTerrainSet, disabled: !doc },
        { label: '模板管理…', action: () => void handleManageTemplates(null) },
        { label: '+ 新建 Tile', action: handleAddBlankTile, disabled: !doc },
        { label: '从模板创建 Tile…', action: () => { setDialogError(''); setDialog('new-tile'); }, disabled: !doc },
        isolatedTile
          ? { label: '返回父画布', action: handleExitTileIsolation }
          : { label: '单独编辑 Tile', action: () => activeTile && handleEnterTileIsolation(activeTile.id), disabled: !activeTile },
      ],
    },
    {
      label: '窗口',
      items: [
        { label: '打开拼接预览', action: handleOpenPreview, disabled: !doc },
        { label: 'divider', divider: true },
        ...PANEL_IDS.map((p) => ({
          label: `显示「${PANEL_TITLES[p]}」面板`,
          action: () => handleShowPanel(p),
          disabled: !doc || dockOrder.includes(p),
        })),
        { label: 'divider', divider: true },
        { label: '复位布局', action: handleResetLayout },
      ],
    },
  ];

  const contextItems: ContextMenuItem[] = contextMenu ? [
    { label: '单独编辑 Tile', action: () => handleEnterTileIsolation(contextMenu.tileId), disabled: contextMenu.tileId === isolatedTileId },
    { label: 'divider', divider: true } as ContextMenuItem,
    ...(selectedTiles.length ? [
      { label: `复制 ${selectedTiles.length} 个 Tile  ${keyLabel('edit.copy')}`, action: () => editTiles('copy') },
      { label: `剪切  ${keyLabel('edit.cut')}`, action: () => editTiles('cut') },
      { label: '创建副本', action: handleCloneTile },
      { label: `删除  ${keyLabel('edit.deletePixels')}`, action: handleDeleteTile },
    ] : []),
  ] : [];

  return (
    <div className="app">
      {dropCount > 0 && <div className="project-drop" role="status">
        <span>松开以打开 {dropCount} 个 .tilingo 工程</span>
      </div>}
      {!!candidates.length && (
        <dialog ref={recoveryDialog} className="save-dialog recovery-dialog" aria-labelledby="recovery-title"
          onCancel={e => { e.preventDefault(); if (!recovering) setCandidates([]); }}>
          <h2 id="recovery-title">发现未保存的画布</h2>
          <p>恢复后会打开独立画布。保存时可重新选择位置，原文件保持不变。</p>
          <ul>{candidates.map(item => (
            <li key={item.id}>
              <div><strong>{item.name}</strong>
                <div className="hint">{item.modified ? new Date(item.modified).toLocaleString() : '时间未知'}</div>
              </div>
              {discardId === item.id ? <>
                <button disabled={recovering} onClick={() => setDiscardId(null)}>取消</button>
                <button className="discard-copy" disabled={recovering} onClick={() => void resolveRecovery(item.id, true)}>确认删除副本</button>
              </> : <>
                <button disabled={recovering} onClick={() => setDiscardId(item.id)}>丢弃…</button>
                <button className="primary" disabled={recovering} onClick={() => void resolveRecovery(item.id, false)}>恢复</button>
              </>}
            </li>
          ))}</ul>
          {recoveryError && <div role="alert" className="modal-error">{recoveryError}</div>}
          <div className="modal-actions">
            <button disabled={recovering} onClick={() => setCandidates([])}>其余下次提醒</button>
          </div>
        </dialog>
      )}
      {closing && (
        <dialog ref={closeDialog} className="save-dialog" aria-labelledby="save-title"
          onCancel={e => { e.preventDefault(); if (!closeBusy) setClosing(null); }}>
          <h2 id="save-title">{pending.length ? '保存画布中的更改？' : '退出 Tilingo？'}</h2>
          {pending.length > 0 && <>
            <ul>{pending.map(d => <li key={d.id}>{d.name} · {d.width} × {d.height}</li>)}</ul>
            <p>不保存将丢失以上画布的未保存更改。</p>
          </>}
          {closeError && <div className="modal-error" role="alert">{closeError}</div>}
          <div className="modal-actions">
            {!!pending.length && <button disabled={closeBusy} onClick={() => void finishClose(false)}>不保存</button>}
            <button disabled={closeBusy} onClick={() => setClosing(null)}>取消</button>
            <button className="primary" autoFocus disabled={closeBusy} onClick={() => void finishClose(true)}>
              {closeBusy ? '处理中…' : pending.length > 1 ? '全部保存' : pending.length ? '保存' : '退出'}
            </button>
          </div>
        </dialog>
      )}
      <dialog ref={clearRecent} className="save-dialog" aria-label="清除最近记录">
        <h2>清除所有最近记录？</h2>
        <p>将移除全部记录和缩略图缓存，包括已固定的画布。磁盘上的工程文件会保留。</p>
        <form method="dialog" className="workspace-actions">
          <button autoFocus>取消</button>
          <button className="primary" onClick={() => void recent.change({ kind: 'clear' })}>清除记录</button>
        </form>
      </dialog>
      <MenuBar groups={menuGroups} />
      {!doc ? <Home recent={recent} create={newCanvas} clear={showClearRecent} notify={showNotice}
        open={(path, relocate) => void handleLoad(path ? [path] : undefined, relocate)}
        keys={[keyLabel('file.new'), keyLabel('file.open')]} /> : <>
      <ToolOptionsBar
        tool={toolState.effectiveTool}
        disabled={!doc}
        canPaint={canPaint}
        sampleAllLayers={sampleAllLayers}
        onSampleAllLayersChange={setSampleAllLayers}
        brushSize={brushSize}
        brushShape={brushShape}
        selectionMode={selectionMode}
        hasSelection={tileLayer ? !!selectedTiles.length : !!selection}
        tileCount={tileLayer ? selectedTiles.length : undefined}
        onEditTile={() => activeTile && handleEnterTileIsolation(activeTile.id)}
        onCloneTiles={handleCloneTile}
        onDeleteTiles={handleDeleteTile}
        bucketTolerance={bucketTolerance}
        bucketContiguous={bucketContiguous}
        onSelectAll={handleSelectAll}
        onDeselect={handleDeselect}
        onBucketToleranceChange={setBucketTolerance}
        onBucketContiguousChange={setBucketContiguous}
        onTransformCommit={commitTransform}
        onTransformCancel={cancelTransform}
        onBrushSizeChange={setBrushSize}
        onBrushShapeChange={setBrushShape}
        onSelectionModeChange={setSelectionMode}
        onFit={() => sendViewCommand('fit')}
        onZoom100={() => sendViewCommand('100')}
        repeat={repeat}
        actualSize={actualSize}
        onToggleRepeat={() => setRepeat(v => !v)}
        onToggleActualSize={() => setActualSize(v => !v)}
        onSelectTool={handleSelectTool}
      />
      <main className="main-layout">
        <ToolRail
          tool={toolState.baseTool}
          effectiveTool={toolState.effectiveTool}
          tempKey={toolState.tempKey}
          disabled={!doc}
          canPaint={canPaint}
          onSelectTool={handleSelectTool}
        />
        <section className="center-area">
          <div className="doc-tabs">
            {documents.map((d) => (
              <div key={d.id} className={`canvas-tab ${d.id === activeDocId ? 'active' : ''}`}>
                <button type="button" className="tab-label" onClick={() => activateCanvas(d)}>{d.name}{dirty(d.id) && <span className="unsaved-dot" title={recoveryHint(d.id)}> ●</span>} <span className="mono">{d.width}×{d.height}</span></button>
                <button type="button" className="tab-close" title={`关闭画布 (${keyLabel('file.close')})`} onClick={() => requestClose(d.id)}>×</button>
              </div>
            ))}
            <button type="button" className="tab-add" onClick={newCanvas} title={`新建画布 (${keyLabel('file.new')})`}>+</button>
            <span className="tab-spacer" />
            {(isolatedTile ?? doc)?.layers.some(isReferenceLayer) && (
              <div className="reference-switch">
              <button type="button" className="compare-reference" aria-pressed={hideReferences}
                title="仅切换参考图预览，不修改图层或撤销记录" onClick={() => setHideReferences(v => !v)}>
                {hideReferences ? '显示参考图' : '隐藏参考图'}
              </button>
              <button type="button" className="peek-reference" aria-pressed={peekReference}
                disabled={!!transform || !(isolatedTile ?? doc)?.layers.some(l => l.visible && isReferenceLayer(l))}
                title="按住只看可见参考层，松开恢复 · 支持空格键"
                onPointerDown={e => {
                  if (e.button !== 0) return;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setPeekReference(true);
                }}
                onPointerUp={() => setPeekReference(false)}
                onPointerCancel={() => setPeekReference(false)}
                onLostPointerCapture={() => setPeekReference(false)}
                onBlur={() => setPeekReference(false)}
                onKeyDown={e => { if (e.key === ' ') { e.preventDefault(); setPeekReference(true); } }}
                onKeyUp={e => { if (e.key === ' ') setPeekReference(false); }}>
                按住看参考
              </button>
              </div>
            )}
            <span className="tab-mode">{isolatedTile && isolatedTile.name + ' › '}{editMode}</span>
          </div>
            <EditorPanel
              doc={doc}
              effectiveTool={toolState.effectiveTool}
              tempKey={toolState.tempKey}
              spaceHeld={spaceHeld}
              foreground={foreground}
              activeLayerId={activeLayerId}
              activeTileId={activeTileId}
              activeTileLayerId={activeTileLayerId}
              renderTick={renderTick}
              repeat={repeat}
              actualSize={actualSize}
              neighbors={isolatedTile ? neighbors : null}
              onCloseActualSize={() => setActualSize(false)}
              onToggleRepeat={() => setRepeat(v => !v)}
              hideReferences={hideReferences && !peekReference}
              peekReference={peekReference}
              showGrid={doc.showGrid}
              brushSize={brushSize}
              brushShape={brushShape}
              selectionMode={selectionMode}
              isolatedTileId={isolatedTile?.id ?? null}
              onEnterTileIsolation={handleEnterTileIsolation}
              onExitTileIsolation={handleExitTileIsolation}
              floating={floating}
              onBeginFloatingCopy={handleBeginFloatingCopy}
              onBeginSelectionMove={handleBeginSelectionMove}
              onMoveFloating={handleMoveFloating}
              onDuplicateTileForDrag={handleDuplicateTileForDrag}
              canPaint={canPaint}
              sampleAllLayers={sampleAllLayers}
              transform={transform && transform.beforeDoc.id === doc.id ? transform : null}
              selection={tileLayer ? null : selection}
              selectedIds={selectedIds}
              tileLayer={tileLayer}
              onSelectionChange={handleSelectionChange}
              onBucketFill={handleBucketFill}
              checkerSize={checkerSize}
              gridSize={gridSize}
              viewCommand={viewCommand}
              onSelectLayer={setActiveLayerId}
              onSelectTile={(id, toggle) => {
                if (id && toggle) handlePanelSelectTile(id, true);
                else if (!id || !selectedIds.has(id)) selectTile(id);
              }}
              onMoveTile={handleMoveTile}
              onMoveTileEnd={handleMoveTileEnd}
              onMoveLayerStart={handleMoveLayerStart}
              onMoveLayerPixels={handleMoveLayerPixels}
              onMoveLayerEnd={handleMoveLayerEnd}
              onOpenTileContextMenu={(tileId, x, y) => setContextMenu({ tileId, x, y })}
              onStrokeStart={handleStrokeStart}
              onStrokeMove={handleStrokeMove}
              onStrokeLine={handleStrokeLine}
              onStrokeEnd={handleStrokeEnd}
              onPickColor={(color, target) => (target === 'background' ? setBackground : setForeground)(color)}
              onStatus={showNotice}
              onViewChange={setEditorView}
              onViewportChange={(view, width, height) => { viewportRef.current = { view, width, height }; }}
              onHoverInfo={setHoverInfo}
              onTransformMatrixChange={handleTransformMatrixChange}
              onTransformCommit={commitTransform}
              onTransformCancel={cancelTransform}
            />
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
              height: dockLayout.heights[panel],
              minHeight: PANEL_MIN_HEIGHTS[panel],
              fill: panel === dockLayout.fillPanel,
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
            <DockPanel key={panel} {...common} title="图层" actions={<span className="hint">{isolatedTile ? `${isolatedTile.name} · ${isolatedTile.layers.length} 层` : `${doc?.layers.length ?? 0} 层`}</span>}>
              <LayerPanel
                layers={isolatedTile ? isolatedTile.layers : doc?.layers ?? []}
                activeLayerId={isolatedTile ? activeTileLayer?.id ?? null : activeLayerId}
                allowTileLayer={!isolatedTile}
                onSelectLayer={handleSelectLayer}
                onAddPixelLayer={handleAddPixelLayer}
                onAddTileLayer={handleAddTileLayer}
                onAddReferenceLayer={() => { setDialogError(''); setDialog('new-reference'); }}
                onImportReference={() => fileInputRef.current?.click()}
                onDeleteLayer={() => { const id = isolatedTile ? activeTileLayer?.id : activeLayer?.id; if (id) handleDeleteLayer(id); }}
                onToggleLayer={handleToggleLayer}
                onReorderLayer={handleReorderLayer}
                onOpacity={handleOpacity}
              />
            </DockPanel>
            );
            if (panel === 'tiles') return (
            <DockPanel key={panel} {...common} title="Tile 集" actions={(
              <>
                <button type="button" className="small-btn" disabled={!doc} onClick={handleManageTerrainSet}>地形设置</button>
                <button type="button" className="small-btn" disabled={!doc} onClick={() => { setDialogError(''); setDialog('new-tile'); }}>从模板创建</button>
              </>
            )}>
              <TileSetPanel
                tiles={doc ? allTiles(doc) : []}
                selectedIds={selectedIds}
                activeTileId={activeTileId}
                terrainSet={doc?.terrainSet ?? null}
                onSelectTile={handlePanelSelectTile}
                onEnterEdit={handleEnterTileIsolation}
                onAddTile={handleAddBlankTile}
                onContextMenu={(tileId, x, y) => { if (!selectedIds.has(tileId)) handlePanelSelectTile(tileId); setContextMenu({ tileId, x, y }); }}
                onTerrainChange={handleTerrainChange}
                onReorderTile={handleReorderTile}
                paint={paintState}
                onPaintChange={setPaintState}
                onPaintTile={handlePaintTile}
                onPaintBegin={handlePaintBegin}
                onPaintEnd={handlePaintEnd}
              />
            </DockPanel>
            );
            if (panel === 'palette') return (
            <DockPanel key={panel} {...common} title="调色板">
              <PalettePanel foreground={foreground} palette={paletteSnapshot(paletteLib)} onAction={handlePaletteAction} />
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
          toolName: TOOL_NAMES[toolState.effectiveTool],
          baseToolName: toolState.temporary ? TOOL_NAMES[toolState.baseTool] : undefined,
          tempKey: toolState.tempKey,
          tileName: activeTile?.name ?? '—',
          layerName: editLayer?.name ?? '—',
          tileCount: doc ? allTiles(doc).length : 0,
          mode: editMode,
        }}
      />
      </>}
      {dialog === 'new-canvas' && (
        <NewCanvasDialog
          geometry={newGeometry} onGeometryChange={setNewGeometry}
          name={newCanvasName}
          width={newCanvasWidth}
          height={newCanvasHeight}
          bgMode={newCanvasBgMode}
          customBg={newCanvasCustomBg}
          error={dialogError}
          onNameChange={setNewCanvasName}
          onSizeChange={(w, h) => { setNewCanvasWidth(w); setNewCanvasHeight(h); }}
          onBgModeChange={setNewCanvasBgMode}
          onCustomBgChange={setNewCanvasCustomBg}
          onCancel={() => setDialog(null)}
          onConfirm={handleCreateCanvas}
        />
      )}
      {dialog === 'new-tile' && (
        <NewTileDialog
          terrainSet={doc?.terrainSet ?? null}
          templates={templates}
          defaultName={newTileName}
          onSave={handleCreateTile}
          onCancel={() => setDialog(null)}
          onManageTemplates={handleManageTemplates}
        />
      )}
      {dialog === 'terrain-set' && doc && (
        <TerrainSetDialog
          doc={doc}
          set={doc.terrainSet}
          onSave={handleSaveTerrainSet}
          onCancel={() => setDialog(null)}
        />
      )}
      {dialog === 'new-reference' && (
        <ModalDialog
          title="新增参考图图层"
          description={refFrame && refEstimate ? (refFrame.width * refScale) + ' × ' + (refFrame.height * refScale) +
            ' 像素 · 单层 RGBA 约 ' + refEstimate + ' MiB，不含历史和预览。参考图不会参与导出。' : undefined}
          confirmLabel="创建图层"
          onCancel={() => setDialog(null)}
          onConfirm={() => {
            const s = Number(newReferenceScale);
            if (!Number.isInteger(s) || s < 2 || s > MAX_RESOLUTION_SCALE) {
              setDialogError(`分辨率倍率需为 2–${MAX_RESOLUTION_SCALE} 的整数`);
              return;
            }
            try {
              handleAddReferenceLayer();
              setDialog(null);
              setDialogError('');
            } catch {
              setDialogError('无法创建参考层，请降低倍率或画布尺寸');
            }
          }}
          error={dialogError}
          fields={[
            { label: '分辨率倍率', value: newReferenceScale, onChange: setNewReferenceScale, unit: `2–${MAX_RESOLUTION_SCALE} 倍画布分辨率` },
          ]}
        />
      )}
      {paletteDialog?.kind === 'extract' && (
        <ExtractPaletteDialog
          source={paletteDialog.source}
          canvasPixels={isolatedTile ? compositeCanvas(isolatedTile) : doc ? compositeCanvasDocument(doc) : null}
          unlocked={activePalette(paletteLib)?.locked === false}
          onConfirm={handleExtractConfirm}
          onCancel={() => setPaletteDialog(null)}
        />
      )}
      {paletteDialog?.kind === 'name' && (
        <ModalDialog
          title={paletteDialog.title}
          confirmLabel={paletteDialog.confirmLabel}
          error={paletteDialogError}
          fields={[{ label: '名称', value: paletteDialogName, onChange: setPaletteDialogName }]}
          onCancel={() => setPaletteDialog(null)}
          onConfirm={() => {
            const name = paletteDialogName.trim();
            if (!name) { setPaletteDialogError('请输入名称'); return; }
            if (paletteDialog.mode === 'create') {
              const created = createPalette(name, [], { locked: true });
              setPaletteLib((lib) => ({ ...lib, palettes: [...lib.palettes, created], activePaletteId: created.id }));
            } else {
              mutateActivePalette((p) => ({ ...p, name }));
            }
            setPaletteDialog(null);
            setPaletteDialogError('');
          }}
        />
      )}
      {paletteDialog?.kind === 'confirm' && (
        <ModalDialog
          title={paletteDialog.title}
          description={paletteDialog.description}
          confirmLabel={paletteDialog.confirmLabel}
          fields={[]}
          onCancel={() => setPaletteDialog(null)}
          onConfirm={() => { paletteDialog.action(); setPaletteDialog(null); }}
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
          void importImageFiles(files, undefined, true);
        }}
      />
      {contextMenu && <ContextMenu x={contextMenu.x} y={contextMenu.y} items={contextItems} onClose={() => setContextMenu(null)} />}
      {notice && <div className="app-notice" role="alert" onClick={() => setNotice(null)}>{notice}</div>}
    </div>
  );
}
