import type { EditorTool } from '../types';
import { Icon, type IconName } from './icons';

export interface ToolRailProps {
  tool: EditorTool;
  /** 无画布时整条工具栏禁用（灰色不可使用） */
  disabled?: boolean;
  canPaint: boolean;
  onSelectTool: (tool: EditorTool) => void;
}

const GROUPS: { id: EditorTool; name: string; key: string; icon: IconName; description: string; paint?: boolean }[][] = [
  [
    { id: 'select', name: '选择/移动', key: 'V', icon: 'cursor', description: '整体平移 Tile 或参考图图层；按住 Ctrl 可临时切换' },
    { id: 'marquee', name: '矩形选区', key: 'M', icon: 'marquee', description: '拖拽框选；Shift 加选 / Alt 减选；选区内才允许编辑像素；Ctrl+A 全选，Ctrl+D / Esc 取消' },
    { id: 'transform', name: '自由变换', key: 'Ctrl+T', icon: 'transform', description: '缩放/旋转/平移当前像素图层，Enter 提交栅格化' },
    { id: 'hand', name: '抓手', key: 'H', icon: 'hand', description: '拖动平移画布，或按住空格临时平移' },
  ],
  [
    { id: 'brush', name: '画笔', key: 'B', icon: 'brush', description: '在像素图层落笔；左键前景色 / 右键背景色', paint: true },
    { id: 'eraser', name: '橡皮', key: 'E', icon: 'eraser', description: '擦除当前像素图层', paint: true },
    { id: 'bucket', name: '油漆桶', key: 'G', icon: 'bucket', description: '用前景色填充同色区域；容差与「连续」在工具选项栏设置；有选区时仅限选区内', paint: true },
  ],
  [{ id: 'picker', name: '拾色器', key: 'I', icon: 'picker', description: '从当前像素图层取色', paint: true }],
];

export function ToolRail(props: ToolRailProps) {
  return (
    <aside className={`tool-rail ${props.disabled ? 'disabled' : ''}`}>
      {GROUPS.map((group, gi) => (
        <div key={gi} className="tool-group-rail">
          {gi > 0 && <div className="rail-divider" />}
          {group.map((t) => {
            const hint = props.disabled ? '（需先新建画布）'
              : t.paint && !props.canPaint ? '（参考图图层不可用）' : '';
            return (
              <button
                key={t.id}
                type="button"
                className={`rail-tool ${props.tool === t.id ? 'active' : ''}`}
                disabled={props.disabled || (!!t.paint && !props.canPaint)}
                onClick={() => props.onSelectTool(t.id)}
                aria-label={`${t.name} (${t.key})：${t.description}${hint}`}
              >
                <Icon name={t.icon} size={28} />
                <span className="rail-tooltip" role="tooltip">
                  <span className="rail-tooltip-title">{t.name}<span className="rail-tooltip-key">{t.key}</span></span>
                  <span className="rail-tooltip-desc">{t.description}{hint}</span>
                </span>
              </button>
            );
          })}
        </div>
      ))}
    </aside>
  );
}
