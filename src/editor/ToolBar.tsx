import type { EditorTool, RGBA } from '../types';

export interface ToolBarProps {
  tool: EditorTool;
  color: RGBA;
  onSelectTool: (tool: EditorTool) => void;
  onPickColor: (color: RGBA) => void;
}

const TOOLS: { id: EditorTool; label: string; glyph: string; key: string; title: string }[] = [
  { id: 'hand', label: '抓手', glyph: '✋', key: 'H', title: '抓手工具 (H)：拖动平移画布，或按住空格临时平移' },
  { id: 'brush', label: '画笔', glyph: '✎', key: 'B', title: '画笔工具 (B)：双击 Tile 进入编辑后直接落笔' },
  { id: 'picker', label: '拾色器', glyph: '◉', key: 'I', title: '拾色器 (I)：从当前 Tile 当前图层取色' },
  { id: 'eraser', label: '橡皮', glyph: '▣', key: 'E', title: '橡皮工具 (E)：擦除当前 Tile 当前图层像素' },
];

export function ToolBar({ tool, color, onSelectTool, onPickColor }: ToolBarProps) {
  const hex = `#${[color[0], color[1], color[2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  return (
    <aside className="tool-rail">
      <div className="tool-rail-title">工具</div>
      {TOOLS.map((t) => (
        <button
          key={t.id}
          type="button"
          className={`tool-button ${tool === t.id ? 'active' : ''}`}
          onClick={() => onSelectTool(t.id)}
          title={t.title}
        >
          <span className="tool-glyph">{t.glyph}</span>
          <span className="tool-label">{t.label}</span>
          <span className="tool-key">{t.key}</span>
        </button>
      ))}
      <div className="rail-divider" />
      <div className="tool-rail-title">前景色</div>
      <div className="color-well">
        <input
          type="color"
          value={hex}
          onChange={(e) => {
            const v = e.target.value;
            onPickColor([parseInt(v.slice(1, 3), 16), parseInt(v.slice(3, 5), 16), parseInt(v.slice(5, 7), 16), 255]);
          }}
          title="前景色"
        />
        <span className="hint">{hex.toUpperCase()}</span>
      </div>
    </aside>
  );
}
