import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import logo from '../../src-tauri/icons/128x128.png';
import { filename, pinnedFirst, usePreviews, type Recent, type useRecent } from '../ipc/recent';
import { ContextMenu } from './Dialogs';
import './Home.css';

const paths = {
  pin: 'M6 3h12l-2 2v5l4 4v1H4v-1l4-4V5ZM12 15v7',
  grid: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  list: 'M4 5h16M4 12h16M4 19h16',
  folder: 'M3 19V5h7l2 3h9v11z M3 11h18',
  plus: 'M12 4v16M4 12h16',
  search: 'M16 16l5 5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
};
function Glyph({ icon }: { icon: keyof typeof paths }) {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" aria-hidden><path d={paths[icon]} /></svg>;
}

function when(time: number, now: number) {
  const minutes = Math.floor((now - time) / 60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return minutes + ' 分钟前';
  if (minutes < 1440) return Math.floor(minutes / 60) + ' 小时前';
  return new Date(time).toLocaleDateString('zh-CN');
}

interface Props {
  recent: ReturnType<typeof useRecent>;
  create: () => void;
  open: (path?: string, relocate?: string) => void;
  keys: string[];
  clear: () => void;
  notify: (message: string) => void;
}
export function Home({ recent: { rows, change }, create, open, keys, clear, notify }: Props) {
  const [pinned, setPinned] = useState(false);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('recent');
  const [list, setList] = useState(() => localStorage.getItem('home-view') === 'list');
  const [menu, setMenu] = useState<{ row: Recent; x: number; y: number } | null>(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => { if (!rows.length) setPinned(false); }, [rows.length]);
  const cards = useRef<HTMLDivElement>(null);
  const previews = usePreviews(rows);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60000);
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(null); };
    window.addEventListener('keydown', escape);
    return () => { clearInterval(timer); window.removeEventListener('keydown', escape); };
  }, []);
  const shown = rows.filter(r => (!pinned || r.pinned) && r.path.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => pinnedFirst(a, b) || (sort === 'name'
      ? filename(a.path).localeCompare(filename(b.path), 'zh-CN', { numeric: true }) : b.lastUsed - a.lastUsed));
  const pin = (id: string) => void change({ kind: 'pin', id });
  const selected = menu?.row;
  return <main className="home">
    <div className="home-inner">
      <header className="home-hero">
        <h1><img src={logo} alt="" />Tilingo <span>拼格</span></h1>
        <div className="home-actions">
          <button className="primary" onClick={create}><Glyph icon="plus" />新建画布<kbd>{keys[0]}</kbd></button>
          <button onClick={() => open()}><Glyph icon="folder" />打开画布<kbd>{keys[1]}</kbd></button>
        </div>
        <p>也可以将 .tilingo 文件拖到窗口中打开</p>
      </header>
      <div className="home-tools">
        <button aria-pressed={!pinned} onClick={() => setPinned(false)}>最近使用</button>
        <button aria-pressed={pinned} onClick={() => setPinned(true)}>已固定</button>
        <label><Glyph icon="search" /><input type="search" placeholder="搜索文件名或路径" aria-label="搜索最近文件" value={query} onChange={e => setQuery(e.target.value)} /></label>
        <select aria-label="排序" value={sort} onChange={e => setSort(e.target.value)}>
          <option value="recent">最近使用时间</option><option value="name">文件名</option>
        </select>
        {(['grid', 'list'] as const).map(icon => <button key={icon} title={icon === 'list' ? '列表视图' : '网格视图'}
          aria-pressed={list === (icon === 'list')} onClick={() => { setList(icon === 'list'); localStorage.setItem('home-view', icon); }}><Glyph icon={icon} /></button>)}
      </div>
      {!shown.length && <div className="home-empty"><Glyph icon={pinned ? 'pin' : 'folder'} />
        {query.trim() ? '没有匹配的画布' : pinned ? '点击画布上的图钉，将常用工程固定在这里' : '打开或保存画布后，就能在这里看到作品预览'}
      </div>}
      <div className={'home-cards' + (list ? ' as-list' : '')} ref={cards} onKeyDown={e => {
        if (!e.key.startsWith('Arrow')) return;
        const buttons = Array.from(cards.current!.querySelectorAll<HTMLButtonElement>('.home-open'));
        const i = buttons.indexOf(e.target as HTMLButtonElement);
        if (i < 0) return;
        const columns = buttons.findIndex(b => b.getBoundingClientRect().top > buttons[0].getBoundingClientRect().top);
        const step = columns < 1 ? buttons.length : columns;
        const offset = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -step, ArrowDown: step } as Record<string, number>)[e.key];
        e.preventDefault();
        buttons[i + offset]?.focus();
      }}>
        {shown.map(row => {
          const image = previews[row.id];
          const missing = image?.state === 'missing';
          const name = filename(row.path);
          return <article key={row.id} className={missing ? 'missing' : ''} onContextMenu={e => {
            e.preventDefault(); setMenu({ row, x: e.clientX, y: e.clientY });
          }}>
            <button title={row.path} className="home-open" onClick={() => missing ? open(undefined, row.id) : open(row.path)}>
              <span className="home-thumb checkerboard">
                {image?.url ? <img src={image.url} alt="" /> : <Glyph icon="folder" />}
              </span>
              <span className="home-file"><strong>{name.replace(/\.tilingo$/i, '')}</strong>
                <small>{missing ? '文件不可用' : image?.state === 'invalid' ? '预览不可用' : (image?.size || [row.width, row.height]).join(' × ') + ' px'}</small>
              </span>
              {list && <span className="home-path">{row.path}</span>}
              <time title={new Date(row.lastUsed).toLocaleString()}>{when(row.lastUsed, now)}</time>
            </button>
            {missing && <button className="home-locate" onClick={() => open(undefined, row.id)}>重新定位</button>}
            <button className="home-pin" title={row.pinned ? '取消固定' : '固定'} aria-pressed={row.pinned} onClick={() => pin(row.id)}><Glyph icon="pin" /></button>
            <button className="home-more" title="更多操作" onClick={e => {
              const r = e.currentTarget.getBoundingClientRect(); setMenu({ row, x: r.left, y: r.bottom });
            }}>•••</button>
          </article>;
        })}
      </div>
      {!!rows.length && <button className="home-clear" onClick={clear}>清除最近记录…</button>}
    </div>
    {selected && menu && <ContextMenu x={menu.x} y={Math.min(menu.y, innerHeight - 225)} onClose={() => setMenu(null)} items={[
      { label: '打开画布', action: () => open(selected.path) },
      { label: selected.pinned ? '取消固定' : '固定到列表', action: () => pin(selected.id) },
      { label: '在资源管理器中显示', action: () => void invoke('reveal_recent', { id: selected.id }).catch(err => notify(String(err))) },
      { label: '复制文件路径', action: () => void navigator.clipboard.writeText(selected.path).then(() => notify('路径已复制'), () => notify('无法复制路径')) },
      { label: '重新定位…', action: () => open(undefined, selected.id) },
      { label: 'divider', divider: true },
      { label: '从最近使用中移除', action: () => void change({ kind: 'remove', id: selected.id }) },
    ]} />}
  </main>;
}
