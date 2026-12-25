import type { EditorTool, RGBA } from '../types';
import { Icon, type IconName } from './icons';

export interface ToolRailProps {
  tool: EditorTool;
  foreground: RGBA;
  background: RGBA;
  onSelectTool: (tool: EditorTool) => void;
  onSetForeground: (color: RGBA) => void;
  onSetBackground: (color: RGBA) => void;
  onSwapColors: () => void;
}

const GROUPS: { id: EditorTool; name: string; key: string; icon: IconName; title: string }[][] = [
  [
    { id: 'select', name: '选择/移动', key: 'V', icon: 'cursor', title: '选择/移动 (V)：点选并整体平移 Tile，按住 Ctrl 可临时切换' },
    { id: 'hand', name: '抓手', key: 'H', icon: 'hand', title: '抓手 (H)：拖动平移画布，或按住空格临时平移' },
  ],
  [
    { id: 'brush', name: '画笔', key: 'B', icon: 'brush', title: '画笔 (B)：双击 Tile 进入编辑后直接落笔' },
    { id: 'eraser', name: '橡皮', key: 'E', icon: 'eraser', title: '橡皮 (E)：擦除当前 Tile 当前图层像素' },
  ],
  [{ id: 'picker', name: '拾色器', key: 'I', icon: 'picker', title: '拾色器 (I)：从当前 Tile 当前图层取色' }],
];

function toHex(c: RGBA): string {
  return `#${[c[0], c[1], c[2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

function toRgba(c: RGBA): string {
  return `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${(c[3] / 255).toFixed(2)})`;
}

function fromHex(hex: string): RGBA {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16), 255];
}

export function ToolRail(props: ToolRailProps) {
  return (
    <aside className="tool-rail">
      {GROUPS.map((group, gi) => (
        <div key={gi} className="tool-group-rail">
          {gi > 0 && <div className="rail-divider" />}
          {group.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`rail-tool ${props.tool === t.id ? 'active' : ''}`}
              onClick={() => props.onSelectTool(t.id)}
              title={t.title}
            >
              <Icon name={t.icon} size={17} />
              <span className="rail-tool-key">{t.key}</span>
            </button>
          ))}
        </div>
      ))}
      <div className="rail-spacer" />
      <div className="color-swatches">
        <div className="color-swatch-front" style={{ background: toRgba(props.foreground) }}>
          <input type="color" value={toHex(props.foreground)} onChange={(e) => props.onSetForeground(fromHex(e.target.value))} title="前景色" />
        </div>
        <div className="color-swatch-back" style={{ background: toRgba(props.background) }}>
          <input type="color" value={toHex(props.background)} onChange={(e) => props.onSetBackground(fromHex(e.target.value))} title="背景色" />
        </div>
        <button type="button" className="swap-btn" onClick={props.onSwapColors} title="交换前景色与背景色">
          <Icon name="swap" size={12} />
        </button>
        <span className="swatch-alpha mono">{Math.round((props.foreground[3] / 255) * 100)}%</span>
      </div>
    </aside>
  );
}
