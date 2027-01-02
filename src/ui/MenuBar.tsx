import { useEffect, useState } from 'react';

export interface MenuItem {
  label: string;
  shortcut?: string;
  title?: string;
  children?: MenuItem[];
  action?: () => void;
  disabled?: boolean;
  divider?: boolean;
}

export interface MenuGroup {
  label: string;
  items: MenuItem[];
}

export function MenuBar({ groups }: { groups: MenuGroup[] }) {
  const [open, setOpen] = useState<string | null>(null);

  const [sub, setSub] = useState<string | null>(null);
  useEffect(() => { setSub(null); }, [open]);
  useEffect(() => {
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(null); };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, []);
  useEffect(() => {
    const close = () => setOpen(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, []);

  return (
    <header className="menu-bar" onClick={(e) => e.stopPropagation()}>
      <nav className="menu-groups">
        {groups.map((group) => (
          <div key={group.label} className="menu-group">
            <button
              type="button"
              className={`menu-trigger ${open === group.label ? 'open' : ''}`}
              onClick={() => setOpen((v) => (v === group.label ? null : group.label))}
            >
              {group.label}
            </button>
            {open === group.label && (
              <div className="menu-dropdown">
                {group.items.map((item, i) => item.divider ? (
                  <div key={i} className="menu-divider" />
                ) : item.children ? (
                  <div key={item.label} className="menu-sub" onMouseEnter={() => setSub(item.label)} onMouseLeave={() => setSub(null)}>
                    <button disabled={item.disabled} aria-expanded={sub === item.label} onClick={() => setSub(item.label)}>
                      {item.label}<kbd>▶</kbd>
                    </button>
                    {!item.disabled && sub === item.label && <div className="menu-dropdown">
                      {item.children.map((child, j) => child.divider ? <div key={j} className="menu-divider" /> :
                        <button key={j} title={child.title} onClick={() => { setOpen(null); child.action?.(); }}>{child.label}</button>)}
                    </div>}
                  </div>
                ) : (
                  <button
                    key={item.label}
                    type="button"
                    disabled={item.disabled}
                    onClick={() => { setOpen(null); item.action?.(); }}
                  >
                    {item.label}
                    {item.shortcut && <kbd>{item.shortcut}</kbd>}
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
      </nav>
    </header>
  );
}
