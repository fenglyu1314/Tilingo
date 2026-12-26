import type { BrushShape, EditorTool, TransformSampling } from '../types';
import { Icon } from './icons';

export interface ToolOptionsBarProps {
  tool: EditorTool;
  /** 无画布时整条选项栏禁用（灰色不可使用） */
  disabled?: boolean;
  canPaint: boolean;
  scale: number;
  showGrid: boolean;
  brushSize: number;
  brushShape: BrushShape;
  transformSampling: TransformSampling;
  onTransformSamplingChange: (sampling: TransformSampling) => void;
  onTransformCommit: () => void;
  onTransformCancel: () => void;
  onBrushSizeChange: (size: number) => void;
  onBrushShapeChange: (shape: BrushShape) => void;
  onToggleGrid: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFit: () => void;
  onZoom100: () => void;
  onSelectTool: (tool: EditorTool) => void;
}

export function ToolOptionsBar(props: ToolOptionsBarProps) {
  return (
    <div className={`tool-options-bar ${props.disabled ? 'disabled' : ''}`}>
      <label className="option-field">
        <span>工具</span>
        <select value={props.tool} disabled={props.disabled} onChange={(e) => props.onSelectTool(e.target.value as EditorTool)}>
          <option value="select">选择/移动 (V)</option>
          <option value="transform">自由变换 (Ctrl+T)</option>
          <option value="hand">抓手 (H)</option>
          <option value="brush" disabled={!props.canPaint}>铅笔 (B)</option>
          <option value="eraser" disabled={!props.canPaint}>橡皮 (E)</option>
          <option value="picker" disabled={!props.canPaint}>拾色器 (I)</option>
        </select>
      </label>
      <span className="option-sep" />
      {props.tool === 'transform' ? (
        <>
          <label className="option-field">
            <span>采样</span>
            <select value={props.transformSampling} disabled={props.disabled} onChange={(e) => props.onTransformSamplingChange(e.target.value as TransformSampling)} title="栅格化采样方式">
              <option value="smooth">平滑</option>
              <option value="nearest">最近邻</option>
            </select>
          </label>
          <button type="button" className="small-btn" disabled={props.disabled} onClick={props.onTransformCommit} title="提交并栅格化 (Enter)">提交 Enter</button>
          <button type="button" className="small-btn" disabled={props.disabled} onClick={props.onTransformCancel} title="取消 (Esc)">取消 Esc</button>
        </>
      ) : props.tool === 'select' && <span className="option-hint">点选并拖动 Tile 实例或参考图图层；按住 Ctrl 可临时切换</span>}
      {(props.tool === 'brush' || props.tool === 'eraser') && (
        <>
          <label className="option-field">
            <span>形状</span>
            <select value={props.brushShape} disabled={props.disabled} onChange={(e) => props.onBrushShapeChange(e.target.value as BrushShape)} title="笔刷形状">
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
              disabled={props.disabled}
              onChange={(e) => props.onBrushSizeChange(Math.max(1, Math.min(64, Number(e.target.value) || 1)))}
              title="笔刷大小（1–64px）"
            />
            <span className="hint">px</span>
          </label>
        </>
      )}
      {props.tool === 'hand' && (
        <>
          <button type="button" disabled={props.disabled} onClick={props.onFit}>适应窗口</button>
          <button type="button" disabled={props.disabled} onClick={props.onZoom100}>100%</button>
        </>
      )}
      {props.tool === 'picker' && <span className="option-hint">从当前 Tile 当前图层取样前景色</span>}
      <div className="option-right">
        <label className="option-check">
          <input type="checkbox" checked={props.showGrid} disabled={props.disabled} onChange={props.onToggleGrid} />
          <span>网格</span>
        </label>
        <span className="option-sep" />
        <Icon name="hand" size={13} />
        <span className="mono zoom-value">{Math.round(props.scale * 100)}%</span>
        <button type="button" className="small-btn" disabled={props.disabled} onClick={props.onZoomOut} title="缩小">−</button>
        <button type="button" className="small-btn" disabled={props.disabled} onClick={props.onZoomIn} title="放大">+</button>
        <button type="button" className="small-btn" disabled={props.disabled} onClick={props.onFit} title="适应窗口">适应</button>
      </div>
    </div>
  );
}
