import { useEffect, useState } from 'react';

export interface MenuItem {
  label: string;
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

  useEffect(() => {
    const close = () => setOpen(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, []);

  return (
    <header className="menu-bar" onClick={(e) => e.stopPropagation()}>
      <div className="app-title">Tilingo <span>Pixel Autotile &amp; Map Studio</span></div>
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
                ) : (
                  <button
                    key={item.label}
                    type="button"
                    disabled={item.disabled}
                    onClick={() => { setOpen(null); item.action?.(); }}
                  >
                    {item.label}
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
