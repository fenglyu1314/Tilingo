import { useEffect, useRef, useState } from 'react';
import type { BrushShape, EditorTool, SelectionMode } from '../types';
import { Icon, type IconName } from './icons';
import { isModifierHeld, useShortcuts, type ShortcutId } from '../ipc/shortcuts';

const SELECTION_MODES = (k: (id: ShortcutId) => string): { mode: SelectionMode; icon: IconName; label: string; title: string }[] => [
  { mode: 'replace', icon: 'selectionNew', label: '新选区', title: '新选区：拖拽范围替换当前选区' },
  { mode: 'add', icon: 'selectionAdd', label: '加选', title: `加选：与当前选区取并集（${k('mod.selectAdd')} 拖拽可临时加选）` },
  { mode: 'subtract', icon: 'selectionSubtract', label: '减选', title: `减选：从当前选区扣除拖拽范围（${k('mod.selectSubtract')} 拖拽可临时减选）` },
  { mode: 'intersect', icon: 'selectionIntersect', label: '相交选区', title: '相交选区：仅保留与当前选区重叠的部分' },
];

export interface ToolOptionsBarProps {
  tool: EditorTool;
  /** 无画布时整条选项栏禁用（灰色不可使用） */
  disabled?: boolean;
  canPaint: boolean;
  sampleAllLayers: boolean;
  onSampleAllLayersChange: (all: boolean) => void;
  brushSize: number;
  brushShape: BrushShape;
  selectionMode: SelectionMode;
  hasSelection: boolean;
  tileCount?: number;
  onEditTile: () => void;
  onCloneTiles: () => void;
  onDeleteTiles: () => void;
  bucketTolerance: number;
  bucketContiguous: boolean;
  onSelectAll: () => void;
  onDeselect: () => void;
  onBucketToleranceChange: (value: number) => void;
  onBucketContiguousChange: (value: boolean) => void;
  onTransformCommit: () => void;
  onTransformCancel: () => void;
  onBrushSizeChange: (size: number) => void;
  onBrushShapeChange: (shape: BrushShape) => void;
  onSelectionModeChange: (mode: SelectionMode) => void;
  onFit: () => void;
  onZoom100: () => void;
  actualSize: boolean;
  repeat: boolean;
  onToggleActualSize: () => void;
  onToggleRepeat: () => void;
  onSelectTool: (tool: EditorTool) => void;
}

export function ToolOptionsBar(props: ToolOptionsBarProps) {
  // 选项文案中的按键随首选项「快捷键」配置变化（D-033）
  const sc = useShortcuts();
  const scRef = useRef(sc);
  scRef.current = sc;
  const k = (id: ShortcutId) => sc[id] ?? '未设置';
  // 拖动修饰键按下时临时高亮对应选区模式，优先级与 EditorPanel 的框选判定一致（Shift 加选 > Alt 减选）
  const [heldModifierMode, setHeldModifierMode] = useState<SelectionMode | null>(null);
  useEffect(() => {
    const update = (e: KeyboardEvent) => {
      const current = scRef.current;
      setHeldModifierMode(
        isModifierHeld(current['mod.selectAdd'], e) ? 'add'
          : isModifierHeld(current['mod.selectSubtract'], e) ? 'subtract' : null,
      );
    };
    const clear = () => setHeldModifierMode(null);
    window.addEventListener('keydown', update);
    window.addEventListener('keyup', update);
    window.addEventListener('blur', clear);
    return () => {
      window.removeEventListener('keydown', update);
      window.removeEventListener('keyup', update);
      window.removeEventListener('blur', clear);
    };
  }, []);
  const paintTool = ['brush', 'line', 'eraser', 'bucket'].includes(props.tool);
  const tilePaint = props.tileCount !== undefined && paintTool;
  const unavailable = !props.canPaint && paintTool && !props.disabled;
  const effectiveSelectionMode = heldModifierMode ?? props.selectionMode;
  return (
    <div className={`tool-options-bar ${props.disabled ? 'disabled' : ''}`}>
      <label className="option-field">
        <span>工具</span>
        <select className={unavailable ? 'tool-unavailable' : undefined} value={props.tool} disabled={props.disabled} onChange={(e) => props.onSelectTool(e.target.value as EditorTool)}>
          <option value="select">选择/移动 ({k('tool.select')})</option>
          <option value="marquee">矩形选区 ({k('tool.marquee')})</option>
          <option value="transform">自由变换 ({k('tool.transform')})</option>
          <option value="hand">抓手 ({k('tool.hand')})</option>
          <option value="brush" disabled={!props.canPaint}>铅笔 ({k('tool.brush')})</option>
          <option value="line" disabled={!props.canPaint}>直线 ({k('tool.line')})</option>
          <option value="eraser" disabled={!props.canPaint}>橡皮 ({k('tool.eraser')})</option>
          <option value="bucket" disabled={!props.canPaint}>油漆桶 ({k('tool.bucket')})</option>
          <option value="picker">吸管 ({k('tool.picker')})</option>
        </select>
      </label>
      <span className="option-sep" />
      {props.tool === 'transform' ? (
        <>
          <button type="button" className="small-btn" disabled={props.disabled} onClick={props.onTransformCommit} title={`提交并栅格化 (${k('transform.commit')})`}>提交 {k('transform.commit')}</button>
          <button type="button" className="small-btn" disabled={props.disabled} onClick={props.onTransformCancel} title={`取消 (${k('transform.cancel')})`}>取消 {k('transform.cancel')}</button>
        </>
      ) : props.tool === 'select' && <span className="option-hint">{props.tileCount !== undefined ? `空白处框选 · 拖动移动 · ${k('mod.duplicate')}+拖动复制` : <>点选并拖动 Tile 实例或参考图图层；按住 {k('hold.tempSelect')} 可临时切换；{k('mod.duplicate')}+拖动复制 Tile 或选区像素</>}</span>}
      {props.tool === 'marquee' && (
        <>
          <span className="option-field">
            <span>模式</span>
            {SELECTION_MODES(k).map((m) => (
              <button
                key={m.mode}
                type="button"
                className={`icon-btn selection-mode-btn ${effectiveSelectionMode === m.mode ? 'active' : ''}`}
                disabled={props.disabled}
                onClick={() => props.onSelectionModeChange(m.mode)}
                title={m.title}
                aria-label={m.label}
                aria-pressed={effectiveSelectionMode === m.mode}
              ><Icon name={m.icon} viewBox="0.8 0.8 14.4 14.4" /></button>
            ))}
          </span>
          <button type="button" className="small-btn" disabled={props.disabled} onClick={props.onSelectAll} title={`全选${props.tileCount !== undefined ? '当前层 Tile' : '画布'} (${k('edit.selectAll')})`}>全选</button>
          <span className="option-hint">拖拽框选 · {k('mod.selectAdd')} 加选 · {k('mod.selectSubtract')} 减选 · {k('edit.deselect')} / {k('edit.escape')} 取消 · {props.tileCount !== undefined ? '选中相交的完整 Tile' : '仅选区内可编辑像素'}</span>
        </>
      )}
      {unavailable && !tilePaint && <span className="option-hint">当前图层不可绘制，切回可见像素层即可继续</span>}
      {tilePaint && <>
        <span className="option-hint">双击 Tile 编辑像素，或切换到框选工具选择多个 Tile</span>
        <button type="button" className="small-btn" onClick={() => props.onSelectTool('marquee')}>框选 Tile</button>
      </>}
      {!tilePaint && props.tool === 'bucket' && (
        <>
          <label className="option-field">
            <span>容差</span>
            <input
              type="number"
              className="brush-size-input"
              min={0}
              max={255}
              value={props.bucketTolerance}
              disabled={props.disabled || unavailable}
              onChange={(e) => props.onBucketToleranceChange(Math.max(0, Math.min(255, Math.round(Number(e.target.value) || 0))))}
              title="同色判定容差（RGBA 各通道最大差值，0–255）"
            />
          </label>
          <label className="option-check">
            <input type="checkbox" checked={props.bucketContiguous} disabled={props.disabled || unavailable} onChange={(e) => props.onBucketContiguousChange(e.target.checked)} />
            <span>连续</span>
          </label>
          {!unavailable && <span className="option-hint">前景色填充同色区域{props.hasSelection ? ' · 仅限选区内' : ''}</span>}
        </>
      )}
      {!tilePaint && (props.tool === 'brush' || props.tool === 'line' || props.tool === 'eraser') && (
        <>
          <label className="option-field">
            <span>形状</span>
            <select value={props.brushShape} disabled={props.disabled || unavailable} onChange={(e) => props.onBrushShapeChange(e.target.value as BrushShape)} title="笔刷形状">
              <option value="circle">圆形</option>
              <option value="square">方形</option>
              <option value="line">线</option>
            </select>
          </label>
          <label className="option-field">
            <span>大小</span>
            <input
              type="number"
              className="brush-size-input"
              min={1}
              max={64}
              value={props.brushSize}
              disabled={props.disabled || unavailable}
              onChange={(e) => props.onBrushSizeChange(Math.max(1, Math.min(64, Number(e.target.value) || 1)))}
              title="笔刷大小（1–64px）"
            />
            <span className="hint">px</span>
          </label>
          <button type="button" className={props.repeat ? 'active' : ''} disabled={props.disabled || unavailable}
            aria-pressed={props.repeat} onClick={props.onToggleRepeat} title="3×3 平铺，跨边界写入同一图层">无缝平铺</button>
          {!unavailable && props.tool === 'brush' && <span className="option-hint">按住 {k('mod.brushLine')} 点击：从上一笔位置拉出直线</span>}
          {!unavailable && props.tool === 'line' && <span className="option-hint">按住拖动拉出直线，松开写入</span>}
        </>
      )}
      {props.tool === 'hand' && (
        <>
          <button type="button" disabled={props.disabled} onClick={props.onFit}>适应窗口</button>
          <button type="button" disabled={props.disabled} onClick={props.onZoom100}>100%</button>
          <button type="button" disabled={props.disabled} aria-pressed={props.actualSize} onClick={props.onToggleActualSize}>
            {props.actualSize ? '关闭 1:1 预览' : '1:1 预览'}
          </button>
        </>
      )}
      {props.tool === 'picker' && (
        <>
          <label className="option-field">
            <span>取色范围</span>
            <select disabled={props.disabled} value={props.sampleAllLayers ? 'all' : 'current'}
              onChange={e => props.onSampleAllLayersChange(e.target.value === 'all')}>
              <option value="current">当前图层</option>
              <option value="all">所有图层</option>
            </select>
          </label>
          <span className="option-hint">
            {props.sampleAllLayers ? '合成所有可见图层，包含参考图和 Tile' : '仅取当前图层原色'} · 左键前景色 · 右键背景色
          </span>
        </>
      )}
      {!!props.tileCount && (
        <>
          <span>选中 {props.tileCount} 个 Tile</span>
          {props.tileCount === 1 && <button type="button" className="small-btn" onClick={props.onEditTile}>编辑像素</button>}
          <button type="button" className="small-btn" onClick={props.onCloneTiles}>创建副本</button>
          <button type="button" className="small-btn" onClick={props.onDeleteTiles}>删除</button>
        </>
      )}
      {props.hasSelection && (
        <div className="option-right">
          <button type="button" className="small-btn" disabled={props.disabled} onClick={props.onDeselect} title={`取消选择 (${k('edit.deselect')})`}>取消选择</button>
        </div>
      )}
    </div>
  );
}
