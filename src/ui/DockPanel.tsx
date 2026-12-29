import { useRef, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode, type Ref } from 'react';
import { Icon } from './icons';

export interface DockPanelProps {
  title: string;
  actions?: ReactNode;
  open: boolean;
  onToggle: () => void;
  /** 面板总高度（含标题栏），未设置时按内容自适应 */
  height?: number;
  /** 面板最小高度（含标题栏，D-062） */
  minHeight?: number;
  /** 填充停靠列剩余高度（最后一个展开的面板） */
  fill?: boolean;
  /** 无画布时禁用面板内容（标题栏仍可调整布局） */
  bodyInert?: boolean;
  dragging?: boolean;
  sectionRef?: Ref<HTMLElement>;
  /** 标题栏按下：用于 PS 式拖动重排 / 脱离（D-025） */
  onHeaderPointerDown?: (e: ReactPointerEvent<HTMLDivElement>) => void;
  /** 底边按下：用于拖动调整高度（D-025） */
  onResizePointerDown?: (e: ReactPointerEvent<HTMLDivElement>) => void;
  children: ReactNode;
  className?: string;
}

const CLICK_SLOP = 4;

export function DockPanel(props: DockPanelProps) {
  const downRef = useRef<{ x: number; y: number } | null>(null);
  const open = props.open;
  const sized = open && (props.height !== undefined || props.fill);
  const style: CSSProperties = {};
  if (props.minHeight !== undefined) (style as Record<string, string>)['--dock-panel-min-height'] = `${props.minHeight}px`;
  if (open && !props.fill && props.height !== undefined) style.height = props.height;
  return (
    <section
      ref={props.sectionRef}
      className={`dock-panel ${sized ? 'sized' : ''} ${props.fill ? 'fill' : ''} ${props.dragging ? 'dragging' : ''} ${props.className ?? ''}`}
      style={Object.keys(style).length ? style : undefined}
    >
      <div
        className="dock-header"
        title="拖动标题栏可重排或脱离为浮动窗口"
        onPointerDown={(e) => {
          if (e.button !== 0 || (e.target as HTMLElement).closest('.dock-actions')) return;
          downRef.current = { x: e.clientX, y: e.clientY };
          props.onHeaderPointerDown?.(e);
        }}
        onClick={(e) => {
          const down = downRef.current;
          downRef.current = null;
          if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > CLICK_SLOP) return;
          props.onToggle();
        }}
      >
        <span className="dock-grip" aria-hidden="true" />
        <h2 className="dock-tab">{props.title}</h2>
        <span className={`dock-chevron ${open ? 'open' : ''}`}><Icon name="chevron" size={12} /></span>
        <div className="dock-actions" onClick={(e) => e.stopPropagation()}>
          {props.actions}
        </div>
      </div>
      {open && <div className={`dock-body ${props.bodyInert ? 'disabled' : ''}`} inert={props.bodyInert}>{props.children}</div>}
      {open && !props.fill && props.onResizePointerDown && (
        <div className="dock-resize-handle" title="拖动调整面板高度" onPointerDown={props.onResizePointerDown} />
      )}
    </section>
  );
}
