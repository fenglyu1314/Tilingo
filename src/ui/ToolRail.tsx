import type { EditorTool } from '../types';
import { useShortcuts, type ShortcutId, type ShortcutMap } from '../ipc/shortcuts';
import { Icon, type IconName } from './icons';

/** 工具显示名（工具箱 / 状态栏共用） */
export const TOOL_NAMES: Record<EditorTool, string> = {
  select: '选择/移动',
  marquee: '矩形选区',
  transform: '自由变换',
  hand: '抓手',
  brush: '画笔',
  line: '直线',
  eraser: '橡皮',
  bucket: '油漆桶',
  picker: '吸管',
};

export interface ToolRailProps {
  /** 持久激活工具（临时切换前的工具） */
  tool: EditorTool;
  /** 当前生效工具（含临时切换与自由变换） */
  effectiveTool: EditorTool;
  /** 触发临时切换的按键名；非临时态为 null */
  tempKey?: string | null;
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
      { id: 'select', name: TOOL_NAMES.select, key: k('tool.select'), icon: 'cursor', description: `空白处拖动框选 Tile，拖动选中对象整体移动或平移参考图；按住 ${k('hold.tempSelect')} 可临时切换；${k('mod.duplicate')}+拖动复制 Tile 或选区像素` },
      { id: 'marquee', name: TOOL_NAMES.marquee, key: k('tool.marquee'), icon: 'marquee', description: `拖拽框选；${k('mod.selectAdd')} 加选 / ${k('mod.selectSubtract')} 减选；Tile 图层选择完整对象，像素图层限制编辑范围；${k('edit.selectAll')} 全选，${k('edit.deselect')} / ${k('edit.escape')} 取消` },
      { id: 'transform', name: TOOL_NAMES.transform, key: k('tool.transform'), icon: 'transform', description: `缩放/旋转/平移当前像素图层，${k('transform.commit')} 提交栅格化` },
      { id: 'hand', name: TOOL_NAMES.hand, key: k('tool.hand'), icon: 'hand', description: `拖动平移画布，或按住 ${k('hold.pan')} 临时平移` },
    ],
    [
      { id: 'brush', name: TOOL_NAMES.brush, key: k('tool.brush'), icon: 'brush', description: `在像素图层落笔；左键前景色 / 右键背景色；按住 ${k('hold.tempPicker')} 临时吸管；按住 ${k('mod.brushLine')} 点击从上一笔拉直线`, paint: true },
      { id: 'line', name: TOOL_NAMES.line, key: k('tool.line'), icon: 'line', description: `按住拖动拉出一根直线，松开写入；左键前景色 / 右键背景色；使用当前笔刷形状与大小；按住 ${k('hold.tempPicker')} 临时吸管`, paint: true },
      { id: 'eraser', name: TOOL_NAMES.eraser, key: k('tool.eraser'), icon: 'eraser', description: '擦除当前像素图层', paint: true },
      { id: 'bucket', name: TOOL_NAMES.bucket, key: k('tool.bucket'), icon: 'bucket', description: `用前景色填充同色区域；容差与「连续」在工具选项栏设置；有选区时仅限选区内；按住 ${k('hold.tempPicker')} 临时吸管`, paint: true },
    ],
    [{ id: 'picker', name: TOOL_NAMES.picker, key: k('tool.picker'), icon: 'picker', description: '取当前图层或所有可见图层的颜色，支持参考图和 Tile。左键取前景色，右键取背景色' }],
  ];
};

export function ToolRail(props: ToolRailProps) {
  const groups = GROUPS(useShortcuts());
  const isTemporary = props.effectiveTool !== props.tool;
  return (
    <aside className={`tool-rail ${props.disabled ? 'disabled' : ''}`}>
      {groups.map((group, gi) => (
        <div key={gi} className="tool-group-rail">
          {gi > 0 && <div className="rail-divider" />}
          {group.map((t) => {
            const hint = props.disabled ? '（需先新建画布）'
              : t.paint && !props.canPaint ? '（当前图层不可绘制）' : '';
            const active = props.effectiveTool === t.id;
            const temporaryBase = isTemporary && props.tool === t.id;
            const tempHint = isTemporary && props.tempKey
              ? active ? `（按住 ${props.tempKey} 临时切换中）` : `（松开 ${props.tempKey} 恢复）`
              : '';
            return (
              <button
                key={t.id}
                type="button"
                className={`rail-tool ${active ? 'active' : ''} ${temporaryBase ? 'temporary-base' : ''}`}
                disabled={props.disabled || (!!t.paint && !props.canPaint)}
                onClick={() => props.onSelectTool(t.id)}
                aria-pressed={active}
                aria-label={`${t.name} (${t.key})：${t.description}${hint}${tempHint}`}
              >
                <Icon name={t.icon} size={28} />
                <span className="rail-tooltip" role="tooltip">
                  <span className="rail-tooltip-title">{t.name}<span className="rail-tooltip-key">{t.key}</span></span>
                  <span className="rail-tooltip-desc">{t.description}{hint}{tempHint}</span>
                </span>
              </button>
            );
          })}
        </div>
      ))}
    </aside>
  );
}
