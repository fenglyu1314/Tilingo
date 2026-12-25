import { useState, type ReactNode } from 'react';
import { Icon } from './icons';

export interface DockPanelProps {
  title: string;
  actions?: ReactNode;
  defaultOpen?: boolean;
  onDetach?: () => void;
  children: ReactNode;
  className?: string;
}

export function DockPanel(props: DockPanelProps) {
  const [open, setOpen] = useState(props.defaultOpen ?? true);
  return (
    <section className={`dock-panel ${props.className ?? ''}`}>
      <div className="dock-header" onClick={() => setOpen((v) => !v)}>
        <span className={`dock-chevron ${open ? 'open' : ''}`}><Icon name="chevron" size={12} /></span>
        <h2>{props.title}</h2>
        <div className="dock-actions" onClick={(e) => e.stopPropagation()}>
          {props.actions}
          {props.onDetach && (
            <button type="button" className="dock-detach-btn" title="脱离为独立窗口" onClick={(e) => { e.stopPropagation(); props.onDetach?.(); }}>⧉ 脱离</button>
          )}
        </div>
      </div>
      {open && <div className="dock-body">{props.children}</div>}
    </section>
  );
}
