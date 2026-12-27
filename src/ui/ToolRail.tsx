import type { EditorTool } from '../types';
import { useShortcuts, type ShortcutId, type ShortcutMap } from '../ipc/shortcuts';
import { Icon, type IconName } from './icons';

export interface ToolRailProps {
  tool: EditorTool;
  /** 无画布时整条工具栏禁用（灰色不可使用） */
  disabled?: boolean;
  canPaint: boolean;
  onSelectTool: (tool: EditorTool) => void;
}

/** 工具定义；快捷键与说明中的按键随首选项「快捷键」配置变化（D-033） */
const GROUPS = (sc: ShortcutMap): { id: EditorTool; name: string; key: string; icon: IconName; description: string; paint?: boolean }[][] => {
  const k = (id: ShortcutId) => sc[id] ?? '未设置';
  return [
    [
      { id: 'select', name: '选择/移动', key: k('tool.select'), icon: 'cursor', description: `整体平移 Tile 或参考图图层；按住 ${k('hold.tempSelect')} 可临时切换；${k('mod.duplicate')}+拖动复制 Tile 或选区像素` },
      { id: 'marquee', name: '矩形选区', key: k('tool.marquee'), icon: 'marquee', description: `拖拽框选；${k('mod.selectAdd')} 加选 / ${k('mod.selectSubtract')} 减选；选区内才允许编辑像素；${k('edit.selectAll')} 全选，${k('edit.deselect')} / ${k('edit.escape')} 取消` },
      { id: 'transform', name: '自由变换', key: k('tool.transform'), icon: 'transform', description: `缩放/旋转/平移当前像素图层，${k('transform.commit')} 提交栅格化` },
      { id: 'hand', name: '抓手', key: k('tool.hand'), icon: 'hand', description: `拖动平移画布，或按住 ${k('hold.pan')} 临时平移` },
    ],
    [
      { id: 'brush', name: '画笔', key: k('tool.brush'), icon: 'brush', description: `在像素图层落笔；左键前景色 / 右键背景色；按住 ${k('hold.tempPicker')} 临时吸管；按住 ${k('mod.brushLine')} 点击从上一笔拉直线`, paint: true },
      { id: 'line', name: '直线', key: k('tool.line'), icon: 'line', description: `按住拖动拉出一根直线，松开写入；左键前景色 / 右键背景色；使用当前笔刷形状与大小；按住 ${k('hold.tempPicker')} 临时吸管`, paint: true },
      { id: 'eraser', name: '橡皮', key: k('tool.eraser'), icon: 'eraser', description: '擦除当前像素图层', paint: true },
      { id: 'bucket', name: '油漆桶', key: k('tool.bucket'), icon: 'bucket', description: `用前景色填充同色区域；容差与「连续」在工具选项栏设置；有选区时仅限选区内；按住 ${k('hold.tempPicker')} 临时吸管`, paint: true },
    ],
    [{ id: 'picker', name: '吸管', key: k('tool.picker'), icon: 'picker', description: '从当前像素图层取色', paint: true }],
  ];
};

export function ToolRail(props: ToolRailProps) {
  const groups = GROUPS(useShortcuts());
  return (
    <aside className={`tool-rail ${props.disabled ? 'disabled' : ''}`}>
      {groups.map((group, gi) => (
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
