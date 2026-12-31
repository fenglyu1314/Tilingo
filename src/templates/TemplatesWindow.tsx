import { useEffect, useMemo, useRef, useState } from 'react';
import { emitTo, listen } from '@tauri-apps/api/event';
import { newId } from '../core/surface';
import { closeTemplatesWindow, isTauri, loadTemplateLibrary, saveTemplateLibrary } from '../ipc/commands';
import type { RGBA } from '../types';
import { ContextMenu, type ContextMenuItem } from '../ui/Dialogs';
import { decodeImageFile } from '../ui/tiles/common';
import { changeCorner, importTemplateFromPng, inspectCorners } from '../tiles/templates/import';
import {
  createBuiltinTemplates, deserializeTemplate, serializeTemplate, TEMPLATE_FILE_VERSION,
  type TemplateLibraryFile, type TemplateSlot, type TileTemplate,
} from '../tiles/templates/model';
import { defaultTerrainColor } from '../tiles/terrain/model';
import { TemplateCanvas, TileThumbnail, type CornerHit } from './TemplateCanvas';
import { CombinationList, TemplateInspector, type ImportSource } from './TemplateInspector';
import './TemplatesWindow.css';

interface Draft {
  value: TileTemplate;
  source?: ImportSource;
  splitError?: string;
  brush?: string;
  modified?: boolean;
  manual?: boolean;
  stroke?: symbol;
  undo?: CornerFrame[];
  redo?: CornerFrame[];
}

// 只记录邻接位及其派生名称，撤销不会覆盖此后改过的像素或槽位色。
function cornerFrame(draft: Draft) {
  return { manual: draft.manual, tiles: draft.value.tiles.map(({ name, corners }) => ({ name, corners })) };
}
type CornerFrame = ReturnType<typeof cornerFrame>;

function paintCorners(draft: Draft, hits: CornerHit[], slot: string, stroke: symbol): Draft {
  const { value } = draft;
  let tiles = value.tiles;
  for (const { index, key } of hits) {
    if (tiles[index].corners[key] === slot) continue;
    if (tiles === value.tiles) tiles = tiles.slice();
    tiles[index] = changeCorner(tiles[index], key, slot, value.slots);
  }
  if (tiles === value.tiles) return draft;
  const undo = draft.stroke === stroke ? draft.undo : [...(draft.undo ?? []).slice(-99), cornerFrame(draft)];
  return { ...draft, value: { ...value, tiles }, stroke, manual: true, undo, redo: [] };
}

function restoreCorners(draft: Draft, direction: 'undo' | 'redo'): Draft {
  const stack = draft[direction];
  const frame = stack?.at(-1);
  if (!stack || !frame) return draft;
  const reverse = direction === 'undo' ? 'redo' : 'undo';
  const tiles = draft.value.tiles.map((tile, i) => ({ ...tile, ...frame.tiles[i] }));
  return { ...draft, value: { ...draft.value, tiles }, manual: frame.manual, stroke: undefined,
    [direction]: stack.slice(0, -1), [reverse]: [...(draft[reverse] ?? []), cornerFrame(draft)] };
}

interface Prompt {
  title: string;
  message: string;
  confirm: string;
  action: () => void;
}

function makeSlots(count: number, old: TemplateSlot[] = []): TemplateSlot[] {
  return Array.from({ length: count }, (_, i) => old[i] ?? {
    key: 'ABCD'[i], label: `槽位 ${'ABCD'[i]}`, color: defaultTerrainColor(i),
  });
}

function split(value: TileTemplate, source: ImportSource): Draft {
  try {
    const { width, height, tiles } = importTemplateFromPng(source.image, value.slots, {
      margin: source.margin === '' ? NaN : Number(source.margin), spacing: source.spacing === '' ? NaN : Number(source.spacing),
    });
    return { value: { ...value, width, height, tiles }, source };
  } catch (error) {
    return { value: { ...value, tiles: [] }, source, splitError: error instanceof Error ? error.message : String(error) };
  }
}

function recolor(value: TileTemplate, old: RGBA, color: RGBA) {
  return value.tiles.map((tile) => {
    const rgba = new Uint8ClampedArray(tile.rgba);
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i] === old[0] && rgba[i + 1] === old[1] && rgba[i + 2] === old[2] && rgba[i + 3] === old[3]) {
        rgba.set(color, i);
      }
    }
    return { ...tile, rgba };
  });
}

async function readLibrary() {
  const text = await loadTemplateLibrary();
  if (text === null) return createBuiltinTemplates();
  const file = JSON.parse(text) as TemplateLibraryFile;
  if (file?.version !== TEMPLATE_FILE_VERSION || !Array.isArray(file.templates)) throw new Error('模板库版本或结构不受支持');
  const list = file.templates.map(deserializeTemplate);
  const ids = new Set<string>();
  for (const t of list) {
    if (!t.id || ids.has(t.id) || typeof t.name !== 'string' || !t.slots.length || t.slots.length > 4 || !t.tiles.length
      || !Number.isInteger(t.width) || !Number.isInteger(t.height) || t.width < 1 || t.height < 1
      || t.tiles.some((tile) => !tile.corners || tile.rgba.length !== t.width * t.height * 4)
      || t.slots.some((s) => !s.key || typeof s.label !== 'string' || s.color.length !== 4)) {
      throw new Error(`模板数据无效：${t.name ?? '未知模板'}`);
    }
    ids.add(t.id);
  }
  return list;
}

export function TemplatesWindow() {
  const [templates, setTemplates] = useState<TileTemplate[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [reload, setReload] = useState(0);
  const [selectedId, setSelectedId] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [selected, setSelected] = useState(0);
  const [query, setQuery] = useState('');
  const [library, setLibrary] = useState(window.innerWidth >= 760);
  const [inspector, setInspector] = useState(true);
  const [checking, setChecking] = useState(false);
  const [highlight, setHighlight] = useState<string>();
  const [picking, setPicking] = useState<string>();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [canUse, setCanUse] = useState(false);
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const current = templates.find((t) => t.id === selectedId);
  const value = draft?.value ?? current;
  const source = draft?.source;
  const dirty = !!draft && (draft.value.id !== selectedId || !!draft.modified || !!draft.manual);
  const report = useMemo(() => value?.mode === 'dual-corner' && value.tiles.length ? inspectCorners(value.tiles, value.slots) : null, [value]);
  const duplicate = report?.groups.get(report.signatures[selected]);
  const invalid = draft?.splitError || (!value?.name.trim() ? '请输入模板名称' : '')
    || (value?.slots.some((s) => !s.label.trim()) ? '槽位名称不能为空' : '')
    || (value && new Set(value.slots.map((s) => s.color.join())).size !== value.slots.length ? '请为各槽位选择不同颜色' : '')
    || (report?.incomplete.length ? `${report.incomplete.length} 张有未识别的角，请在组合检查中定位并指定` : '');

  useEffect(() => {
    let live = true;
    void readLibrary().then((list) => {
      if (!live) return;
      setTemplates(list);
      setSelectedId(list[0]?.id ?? '');
      setLoaded(true);
    }).catch((e) => { if (live) setError(`加载模板库失败：${String(e)}`); });
    return () => { live = false; };
  }, [reload]);

  const reset = (id: string) => {
    setSelectedId(id); setDraft(null); setSelected(0); setPicking(undefined); setHighlight(undefined);
    setChecking(false); setError(''); setMessage('');
  };
  const leave = (action: () => void, closeMain = false) => {
    if (busy || prompt) return;
    if (!dirty) { action(); return; }
    setPrompt({ title: closeMain ? '放弃模板修改并退出 Tilingo？' : '放弃未保存的修改？',
      message: `「${value?.name || '未命名模板'}」的草稿将丢失。`, confirm: closeMain ? '放弃并退出' : '放弃修改', action });
  };
  const close = useRef<(closeMain: boolean) => void>(() => {});
  close.current = (closeMain) => {
    setMenu(null);
    leave(() => void closeTemplatesWindow(closeMain).catch((e) => setError(`关闭失败：${String(e)}`)), closeMain);
  };
  useEffect(() => {
    if (!isTauri()) return;
    let live = true;
    const listeners = [
      listen<boolean>('templates://close-request', ({ payload }) => { if (live) close.current(payload === true); }),
      listen<string>('templates://use-error', ({ payload }) => { if (live) setError(payload); }),
      listen<boolean>('templates://context', ({ payload }) => { if (live) setCanUse(payload); }),
    ];
    void Promise.all(listeners).then(async () => {
      if (live) await emitTo('main', 'templates://ready');
    }).catch((e) => { if (live) setError(`窗口通信失败：${String(e)}`); });
    return () => { live = false; listeners.forEach((p) => void p.then((off) => off(), () => {})); };
  }, []);

  const persist = async (list: TileTemplate[], id: string, status: string) => {
    if (!loaded || busy) return;
    setBusy('正在保存…'); setError(''); setMessage('');
    try {
      const file: TemplateLibraryFile = { version: TEMPLATE_FILE_VERSION, templates: list.map(serializeTemplate) };
      await saveTemplateLibrary(JSON.stringify(file));
      setTemplates(list); reset(id); setQuery(''); setMessage(status);
      if (isTauri()) {
        try { await emitTo('main', 'templates://changed'); }
        catch (e) { setError(`已保存，通知主窗口失败：${String(e)}`); }
      }
    } catch (e) { setError(`保存失败：${String(e)}`); }
    finally { setBusy(''); }
  };
  const save = () => {
    if (!draft || !dirty || invalid || busy || prompt) return;
    const item = { ...draft.value, name: draft.value.name.trim(), slots: draft.value.slots.map((s) => ({ ...s, label: s.label.trim() })) };
    const list = item.id === selectedId ? templates.map((t) => t.id === item.id ? item : t) : [...templates, item];
    void persist(list, item.id, `已保存「${item.name}」`);
  };
  const edit = (t: TileTemplate, copy: boolean) => {
    reset(t.id); setInspector(true);
    if (t.id === selectedId) setSelected(selected);
    if (window.innerWidth < 760) setLibrary(false);
    setDraft({
      value: copy ? { ...t, id: newId(), name: `${t.name} - 副本`, builtin: false } : t,
      brush: t.mode === 'dual-corner' ? t.slots[0].key : undefined,
    });
  };
  const remove = (t: TileTemplate) => {
    if (t.builtin) return;
    const next = templates.filter((x) => x.id !== t.id);
    setPrompt({ title: '删除模板？', message: `将从模板库永久删除「${t.name}」。`, confirm: '删除模板',
      action: () => void persist(next, selectedId === t.id ? next[0]?.id ?? '' : selectedId, `已删除「${t.name}」`) });
  };
  const actions = (t: TileTemplate): ContextMenuItem[] => [
    { label: '查看', action: () => reset(t.id) },
    { label: '复制并编辑', action: () => edit(t, true) },
    ...t.builtin ? [] : [
      { label: '重命名 / 编辑', action: () => edit(t, false) },
      { label: '删除模板…', action: () => remove(t) },
    ],
  ];
  const add = (x: number, y: number) => setMenu({ x, y, items: [
    { label: '从 PNG 导入…', action: () => fileRef.current?.click() },
    { label: '复制当前模板', disabled: !current, action: () => current && edit(current, true) },
  ] });

  const openImage = async (file: File) => {
    if (busy || prompt || !loaded || (draft && !source)) return;
    setBusy('正在读取图片…'); setError(''); setMessage('');
    try {
      if (file.type !== 'image/png' && (file.type || !/\.png$/i.test(file.name))) throw new Error('请选择 PNG 文件');
      const image = await decodeImageFile(file);
      const start = () => {
        const name = file.name.replace(/\.png$/i, '');
        const initial: TileTemplate = { id: newId(), name, mode: 'dual-corner', width: 0, height: 0, slots: makeSlots(2), tiles: [] };
        const next = source && value ? { ...value, name: value.name === source.filename.replace(/\.png$/i, '') ? name : value.name } : initial;
        reset(selectedId); setInspector(true);
        setDraft(split(next, { image, filename: file.name, margin: source?.margin ?? '0', spacing: source?.spacing ?? '0' }));
      };
      if (draft?.manual) setPrompt({ title: '更换原图？', message: '重新识别会清除手动修正的四角。', confirm: '更换', action: start });
      else start();
    } catch (e) { setError(`无法导入：${String(e)}`); }
    finally { setBusy(''); }
  };
  const resplit = (t: TileTemplate, params: ImportSource) => {
    const action = () => {
      setDraft(split(t, params)); setPicking(undefined); setError('');
    };
    if (draft?.manual) setPrompt({ title: '重新识别四角？', message: '调整识别参数会清除手动修正的四角。', confirm: '重新识别', action });
    else action();
  };
  const patch = (changes: Partial<TileTemplate>) => {
    if (!draft) return;
    setError('');
    setDraft({ ...draft, value: { ...draft.value, ...changes }, modified: true });
  };
  const setBrush = (brush?: string) => setDraft((prev) => prev && { ...prev, brush });
  const paint = (hits: CornerHit[], slot: string, stroke: symbol) => {
    setError('');
    setDraft((prev) => prev && paintCorners(prev, hits, slot, stroke));
  };
  const history = (direction: 'undo' | 'redo') => {
    setError('');
    setDraft((prev) => prev && restoreCorners(prev, direction));
  };
  const changeColor = (key: string, color: RGBA) => {
    if (!draft || !value) return;
    setPicking(undefined);
    const old = value.slots.find((s) => s.key === key)!.color;
    if (old.join() === color.join()) return;
    if (value.slots.some((s) => s.color.join() === color.join())) { setError('该颜色已被其他槽位使用'); return; }
    const slots = value.slots.map((s) => s.key === key ? { ...s, color } : s);
    if (source) resplit({ ...value, slots }, source);
    else patch({ slots, tiles: recolor(value, old, color) });
  };

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (busy || e.isComposing) return;
      if (e.ctrlKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (!menu && !document.querySelector('.color-popover')) save();
      } else if (draft && e.ctrlKey && ['z', 'y'].includes(e.key.toLowerCase())) {
        if (prompt || menu || picking || document.querySelector('.color-popover') || e.target instanceof HTMLInputElement) return;
        e.preventDefault();
        history(e.key.toLowerCase() === 'y' || e.shiftKey ? 'redo' : 'undo');
      } else if (e.key === 'Escape') {
        if (prompt) setPrompt(null);
        else if (menu) setMenu(null);
        else if (picking) setPicking(undefined);
        else if (draft?.brush) setBrush();
        else if (draft) leave(() => reset(selectedId));
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  });

  const showLibrary = library && !source;
  const filter = query.trim().toLowerCase();
  const visible = templates.filter((t) => t.name.toLowerCase().includes(filter));
  const creating = draft && draft.value.id !== selectedId;
  const feedback = error || (draft && invalid) || message;
  return (
    <div className="tm-window" onDragOver={(e) => e.preventDefault()} onDrop={(e) => {
      e.preventDefault();
      const file = e.dataTransfer.files[0];
      if (file && !menu) void openImage(file);
    }}>
      <input hidden ref={fileRef} type="file" accept="image/png" onChange={(e) => {
        const file = e.target.files?.[0]; e.target.value = ''; if (file) void openImage(file);
      }} />
      <div className="tm-workspace" inert={!!busy || !!prompt || !!menu}>
        {showLibrary && <aside className="tm-library">
          <header className="tm-bar"><strong>模板库</strong><button className="tm-add" title="新建模板" aria-label="新建模板" disabled={!loaded || !!draft}
            onClick={(e) => add(e.currentTarget.getBoundingClientRect().left, e.currentTarget.getBoundingClientRect().bottom)}>＋</button></header>
          <input type="text" aria-label="搜索模板" placeholder="搜索模板…" value={query} onChange={(e) => setQuery(e.target.value)} />
          <div className="tm-list">
            {[true, false].map((builtin) => {
              const group = visible.filter((t) => !!t.builtin === builtin);
              return <details open key={String(builtin)}>
                <summary>{builtin ? '内置模板' : '自定义模板'} <span>{group.length}</span></summary>
                {group.map((t) => <button key={t.id} className="tm-item" aria-pressed={selectedId === t.id && !creating} title={t.name}
                  onClick={() => { if (t.id !== selectedId || creating) leave(() => reset(t.id)); }}
                  onContextMenu={(e) => { e.preventDefault(); if (!draft) setMenu({ x: e.clientX, y: e.clientY, items: actions(t) }); }}>
                  <TileThumbnail template={t} size={38} />
                  <span className="tm-truncate">{t.name}<small>{t.tiles.length} 张 · {t.slots.length} 槽位</small></span>
                </button>)}
                {!group.length && <p className="hint">{filter ? '无匹配项' : builtin ? '暂无模板' : '从 PNG 导入或复制模板'}</p>}
              </details>;
            })}
          </div>
        </aside>}
        <main className="tm-main">
          <header className="tm-bar">
            {!source && <button className="tm-toggle" aria-pressed={library} title="显示或隐藏模板库" onClick={() => setLibrary(!library)}>模板库</button>}
            <strong className="tm-truncate" title={value?.name}>{source ? '从 PNG 创建' : value?.name || '模板管理'}</strong>
            {!draft && !showLibrary && <button disabled={!loaded} onClick={(e) => add(e.clientX, e.clientY)}>＋ 新建</button>}
            {current && !draft && <>
              <button onClick={() => edit(current, !!current.builtin)}>{current.builtin ? '复制并编辑' : '编辑'}</button>
              <button aria-label="更多操作" onClick={(e) => setMenu({ x: e.clientX, y: e.clientY, items: actions(current) })}>···</button>
            </>}
            {value && <button className="tm-toggle" aria-pressed={inspector} onClick={() => setInspector(!inspector)}>属性</button>}
          </header>
          {value?.tiles.length ? <TemplateCanvas key={value.id} template={value} selected={selected} onSelect={setSelected}
            tools={draft && value.mode === 'dual-corner' ? {
              brush: draft.brush, onBrush: setBrush, onPaint: paint,
              undo: draft.undo?.length ? () => history('undo') : undefined,
              redo: draft.redo?.length ? () => history('redo') : undefined,
            } : undefined}
            highlightSlot={highlight} highlighted={duplicate && duplicate.length > 1 ? duplicate : undefined}
            source={source && { image: source.image, margin: Number(source.margin), spacing: Number(source.spacing) }}
            picking={picking} onPick={(color) => picking && changeColor(picking, color)} />
            : <div className="tm-empty">
              {!loaded ? (error ? <button onClick={() => { setError(''); setReload(reload + 1); }}>重新加载</button> : '正在加载模板库…')
                : <><strong>{source ? '请调整切分参数' : '拖入一张 4 × 4 PNG'}</strong>
                  <button onClick={() => fileRef.current?.click()}>{source ? '更换图片' : '选择 PNG…'}</button></>}
            </div>}
          {checking && report && <CombinationList report={report} locate={(i) => { setSelected(i); setInspector(true); }} />}
          {report && <button className="tm-summary" aria-expanded={checking} onClick={() => setChecking(!checking)}>
            <span>{checking ? '▾' : '▸'} 组合检查</span><span>覆盖 {report.groups.size}/{report.total}</span>
            <span>重复 {report.duplicates.length}</span><span>未覆盖 {report.missing.length}</span>
            {!!report.incomplete.length && <span className="tm-invalid">待修正 {report.incomplete.length}</span>}
          </button>}
        </main>
        {inspector && value && <TemplateInspector template={value} editing={!!draft} selected={selected} source={source} picking={picking}
          onName={(name) => patch({ name })} onLabel={(key, label) => patch({ slots: value.slots.map((s) => s.key === key ? { ...s, label } : s) })}
          onColor={changeColor} onHighlight={setHighlight} onPick={setPicking} onReplace={() => fileRef.current?.click()}
          onSplit={(params) => resplit(value, params)} onCount={(n) => source && resplit({ ...value, slots: makeSlots(n, value.slots) }, source)}
          onCorner={(key, slot) => paint([{ index: selected, key }], slot, Symbol())} />}
      </div>
      <footer className="tm-footer" inert={!!busy || !!prompt || !!menu}>
        <span role="status" className={error || (draft && invalid) ? 'tm-invalid' : ''} title={feedback || undefined}>
          {busy || (picking ? `在原图上点击，吸取槽位 ${picking} 的颜色 · Esc 取消` : feedback)
            || (draft?.brush ? `${dirty ? '未保存 · ' : ''}画笔 ${draft.brush} · 左键拖绘 · 右键吸取槽位 · Esc 选择`
              : dirty ? '有未保存的修改' : draft ? '编辑中' : current?.builtin ? '内置模板 · 复制后可绘制邻接位' : '点击「编辑」可直接绘制邻接位')}
        </span>
        {draft ? <><button onClick={() => leave(() => reset(selectedId))}>取消</button>
          <button className="primary" title="Ctrl+S" disabled={!!invalid || !dirty} onClick={save}>{creating ? '创建模板' : '保存修改'}</button></>
          : canUse && current && <button className="primary" onClick={() => void emitTo('main', 'templates://use', current.id)
            .catch((e) => setError(`返回新建 Tile 失败：${String(e)}`))}>使用此模板</button>}
      </footer>
      {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />}
      {prompt && <div className="modal-backdrop"><div className="modal-box" role="alertdialog" aria-modal="true" aria-label={prompt.title}>
        <div className="modal-title">{prompt.title}</div><div className="tm-prompt">{prompt.message}</div>
        <div className="modal-actions"><button autoFocus onClick={() => setPrompt(null)}>取消</button>
          <button className="tm-danger" onClick={() => { setPrompt(null); prompt.action(); }}>{prompt.confirm}</button></div>
      </div></div>}
    </div>
  );
}
