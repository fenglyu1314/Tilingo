import type { EditorTool, RGBA } from '../types';
import { ColorButton } from './ColorPicker';
import { Icon, type IconName } from './icons';

export interface ToolRailProps {
  tool: EditorTool;
  /** 无画布时整条工具栏禁用（灰色不可使用） */
  disabled?: boolean;
  canPaint: boolean;
  foreground: RGBA;
  background: RGBA;
  onSelectTool: (tool: EditorTool) => void;
  onSetForeground: (color: RGBA) => void;
  onSetBackground: (color: RGBA) => void;
  onSwapColors: () => void;
  onCanvasPick?: () => void;
}

const GROUPS: { id: EditorTool; name: string; key: string; icon: IconName; title: string; paint?: boolean }[][] = [
  [
    { id: 'select', name: '选择/移动', key: 'V', icon: 'cursor', title: '选择/移动 (V)：整体平移 Tile 或参考图图层；按住 Ctrl 可临时切换' },
    { id: 'marquee', name: '矩形选区', key: 'M', icon: 'marquee', title: '矩形选区 (M)：拖拽框选；Shift 加选 / Alt 减选；选区内才允许编辑像素；Ctrl+A 全选，Ctrl+D / Esc 取消' },
    { id: 'transform', name: '自由变换', key: 'T', icon: 'transform', title: '自由变换 (Ctrl+T)：缩放/旋转/平移当前像素图层，Enter 提交栅格化' },
    { id: 'hand', name: '抓手', key: 'H', icon: 'hand', title: '抓手 (H)：拖动平移画布，或按住空格临时平移' },
  ],
  [
    { id: 'brush', name: '画笔', key: 'B', icon: 'brush', title: '画笔 (B)：在像素图层落笔', paint: true },
    { id: 'eraser', name: '橡皮', key: 'E', icon: 'eraser', title: '橡皮 (E)：擦除当前像素图层', paint: true },
    { id: 'bucket', name: '油漆桶', key: 'G', icon: 'bucket', title: '油漆桶 (G)：用前景色填充同色区域；容差与「连续」在工具选项栏设置；有选区时仅限选区内', paint: true },
  ],
  [{ id: 'picker', name: '拾色器', key: 'I', icon: 'picker', title: '拾色器 (I)：从当前像素图层取色', paint: true }],
];

export function ToolRail(props: ToolRailProps) {
  return (
    <aside className={`tool-rail ${props.disabled ? 'disabled' : ''}`}>
      {GROUPS.map((group, gi) => (
        <div key={gi} className="tool-group-rail">
          {gi > 0 && <div className="rail-divider" />}
          {group.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`rail-tool ${props.tool === t.id ? 'active' : ''}`}
              disabled={props.disabled || (!!t.paint && !props.canPaint)}
              onClick={() => props.onSelectTool(t.id)}
              title={props.disabled ? `${t.title}（需先新建画布）` : t.paint && !props.canPaint ? `${t.title}（参考图图层不可用）` : t.title}
            >
              <Icon name={t.icon} size={17} />
              <span className="rail-tool-key">{t.key}</span>
            </button>
          ))}
        </div>
      ))}
      <div className="rail-spacer" />
      <div className="color-swatches">
        <div className="color-swatch-front">
          <ColorButton className="color-btn-cover" placement="right" value={props.foreground} disabled={props.disabled} onChange={props.onSetForeground} onCanvasPick={props.onCanvasPick} title="前景色" />
        </div>
        <div className="color-swatch-back">
          <ColorButton className="color-btn-cover" placement="right" value={props.background} disabled={props.disabled} onChange={props.onSetBackground} onCanvasPick={props.onCanvasPick} title="背景色" />
        </div>
        <button type="button" className="swap-btn" disabled={props.disabled} onClick={props.onSwapColors} title="交换前景色与背景色">
          <Icon name="swap" size={12} />
        </button>
        <span className="swatch-alpha mono">{Math.round((props.foreground[3] / 255) * 100)}%</span>
      </div>
    </aside>
  );
}
