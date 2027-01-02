import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { emitTo, listen } from '@tauri-apps/api/event';
import { base64ToBytes, deserializeTilemaps, emitCreateTilemap, emitTilemapReady, emitTilemapUpdate, serializeTilemaps, type TilesUpdatedPayload } from '../ipc/events';
import { isTauri, savePng } from '../ipc/commands';
import { createSurface, fillLayer } from '../core/surface';
import { compileRulesFromTiles, type GodotTileInput } from '../tiles/autotile/godot';
import { createTileDocument, type TileDocument } from '../tiles/document/model';
import { buildTilesetSheet, renderTilemapImage } from '../tiles/io/export';
import type { Tileset } from '../tiles/tileset/model';
import { TilemapResolveCache } from '../tiles/tilemap/scene';
import { createSampleMap } from '../tiles/tilemap/model';
import { EMPTY_TERRAIN } from '../tiles/autotile/model';
import { presetSize } from '../tiles/autotile/presets';
import { TilemapView } from '../ui/tiles/TilemapView';
import type { TileDocHost } from '../ui/tiles/host';
import { FormDialog, intField, type FormValues } from '../ui/tiles/common';


/** 独立 tilemap 窗口（D-057）：主窗口为权威，经 tiles://updated 同步，编辑经 tilemap://update 回传 */
export function PreviewWindow() {
  const [payload, setPayload] = useState<TilesUpdatedPayload | null>(null);
  const [status, setStatus] = useState('等待主窗口同步画布 Tile 数据');
  const [renderTick, setRenderTick] = useState(0);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [renderer, setRenderer] = useState<'webgl2' | 'canvas2d' | null>(null);
  const pendingCoverage = useRef<{ id: string; message: string } | null>(null);
  const pendingMap = useRef<Set<string> | null>(null);
  const [activeMapId, setActiveMapId] = useState<string | null>(null);
  const [showSamples, setShowSamples] = useState(false);
  const [showNewMap, setShowNewMap] = useState(false);
  const payloadRef = useRef<TilesUpdatedPayload | null>(null);
  payloadRef.current = payload;
  /** 笔画期间原地编辑的工作文档：松手时由 settle 上报主窗口，避免主窗口快照落后 */
  const workingRef = useRef<TileDocument | null>(null);

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let disposeUpdate: (() => void) | null = null;
    void listen<TilesUpdatedPayload | null>('tiles://updated', (event) => {
      if (workingRef.current && event.payload?.docId === workingRef.current.id) {
        setStatus('正在绘制，松开后重新同步');
        return;
      }
      workingRef.current = null;
      if (pendingMap.current && event.payload?.docId === payloadRef.current?.docId) {
        const created = event.payload?.tilemaps.find(m => !pendingMap.current?.has(m.id));
        if (created) { setActiveMapId(created.id); pendingMap.current = null; }
      } else pendingMap.current = null;
      setPayload(event.payload);
      if (event.payload?.docId !== payloadRef.current?.docId) { setShowSamples(false); setShowNewMap(false); setActiveMapId(null); }
      if (!event.payload) { setStatus('请在主窗口打开画布'); return; }
      const coverage = pendingCoverage.current;
      if (coverage && event.payload.tilemaps.some(m => m.id === coverage.id)) {
        setStatus(coverage.message);
        pendingCoverage.current = null;
      } else {
        setStatus(`已同步 ${event.payload.tiles.length} 个 Tile`);
      }
      setRenderTick((t) => t + 1);
    }).then((fn) => {
      if (disposed) { fn(); return; }
      disposeUpdate = fn;
      void emitTilemapReady();
    });
    return () => { disposed = true; disposeUpdate?.(); };
  }, []);

  useEffect(() => {
    const down = (e: KeyboardEvent) => { if (e.code === 'Space') setSpaceHeld(true); };
    const up = (e: KeyboardEvent) => { if (e.code === 'Space') setSpaceHeld(false); };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); };
  }, []);

  const tileDoc: TileDocument | null = useMemo(() => {
    if (!payload) return null;
    const set = payload.terrainSet;
    const tilesets: Tileset[] = set ? [{
      id: set.id,
      name: '地形集',
      geometry: set.geometry ?? 'ortho',
      tileWidth: set.tileWidth,
      tileHeight: set.tileHeight,
      anchor: { x: 0, y: 0 },
      tiles: payload.tiles.map((t) => {
        const surface = createSurface(t.width, t.height);
        fillLayer(surface.layers[0], [0, 0, 0, 0]);
        surface.layers[0].rgba = base64ToBytes(t.rgba);
        return { id: t.id, name: t.name, surface };
      }),
      ruleset: compileRulesFromTiles(set, payload.tiles.map((t): GodotTileInput => ({ id: t.id, terrain: t.terrain }))),
    }] : [];
    return { ...createTileDocument(payload.docName), id: payload.docId, name: payload.docName, tilesets, tilemaps: deserializeTilemaps(payload.tilemaps) };
  }, [payload]);

  const commitTilemaps = useCallback((next: TileDocument, text?: string) => {
    const cur = payloadRef.current;
    if (!cur || cur.docId !== next.id) return;
    const maps = serializeTilemaps(next.tilemaps);
    setPayload({ ...cur, tilemaps: maps });
    setRenderTick((t) => t + 1);
    void emitTilemapUpdate({ docId: cur.docId, tilemaps: maps }).catch(e => setStatus('地图同步失败 · ' + String(e)));
    if (text) setStatus(text);
  }, []);

  async function exportImage(name: string, render: () => { rgba: Uint8ClampedArray; width: number; height: number }) {
    try {
      const img = render();
      const path = await savePng(name + '.png', img.rgba, img.width, img.height);
      if (path) setStatus('已导出 ' + path);
    } catch (error) {
      setStatus('导出失败 · ' + String(error));
    }
  }

  const host: TileDocHost | null = tileDoc && payload ? {
    doc: tileDoc,
    commit(next, statusText) { commitTilemaps(next, statusText); },
    checkpoint(fn) {
      const working = fn(workingRef.current ?? tileDoc);
      workingRef.current = working;
      setPayload({ ...payload, tilemaps: serializeTilemaps(working.tilemaps) });
      setRenderTick((t) => t + 1);
      return working;
    },
    touch() { setRenderTick((t) => t + 1); },
    settle() {
      const working = workingRef.current;
      workingRef.current = null;
      if (working) commitTilemaps(working);
      else setRenderTick((t) => t + 1);
    },
    status(text) { setStatus(text); },
    createMissing(mapId, layerId, x, y) {
      void emitTo('main', 'tilemap://create-missing', { docId: tileDoc.id, mapId, layerId, x, y });
    },
    editTile(tilesetId, tileId, neighbors) {
      void emitTo('main', 'tilemap://edit-tile', { docId: tileDoc.id, tilesetId, tileId, neighbors });
    },
    exportTilemap(mapId, format) {
      const map = tileDoc.tilemaps.find((m) => m.id === mapId);
      if (!map) return;
      if (format === 'png') {
        void exportImage(map.name, () => renderTilemapImage(tileDoc, map));
      } else {
        setStatus('Tiled TMJ 导出尚未在独立窗口实现');
      }
    },
    exportTilesetSheet(tilesetId) {
      const ts = tileDoc.tilesets.find((t) => t.id === tilesetId);
      if (!ts) return;
      void exportImage(ts.name, () => buildTilesetSheet(ts));
    },
  } : null;

  const maps = tileDoc?.tilemaps ?? [];
  const map = maps.find((m) => m.id === activeMapId) ?? maps[0] ?? null;
  const terrainSet = payload?.terrainSet ?? null;

  const choices = terrainSet?.terrains.map(t => ({ value: String(t.id), label: t.name })) ?? [];
  const backgrounds = [...choices, { value: String(EMPTY_TERRAIN), label: '空白（透明）' }];
  const base = String(terrainSet?.baseTerrain);
  const other = choices.find(c => c.value !== base)?.value;
  const confirmSamples = (v: FormValues) => {
    if (!host || !terrainSet) return '请先打开画布';
    const name = String(v.name).trim();
    if (!name || maps.some(m => m.name === name)) return '请输入未使用的地图名称';
    try {
      const sample = createSampleMap(terrainSet, Number(v.front), Number(v.back), name);
      const layer = sample.layers[0];
      const ts = host.doc.tilesets[0];
      if (!ts || layer.mode !== 'auto') return '地形配置尚未就绪';
      const resolved = new TilemapResolveCache().get(sample, layer, ts);
      const total = presetSize(terrainSet.mode);
      const columns = Math.ceil(Math.sqrt(total));
      let covered = 0;
      for (let i = 0; i < total; i++) {
        const index = (4 * Math.floor(i / columns) + 1) * resolved.width + 4 * (i % columns) + 1;
        if (!resolved.missing[index]) covered++;
      }
      const message = `测试样本覆盖 ${covered} / ${total} · 只统计每组中心格`;
      pendingCoverage.current = { id: sample.id, message };
      host.commit({ ...host.doc, tilemaps: [...maps, sample] }, message);
      setActiveMapId(sample.id);
      setShowSamples(false);
    } catch (error) {
      return String(error);
    }
  };

  const confirmNewMap = (v: FormValues): string | void => {
    const cur = payloadRef.current;
    if (!cur) return '尚未连接到主窗口';
    const w = intField(v, 'w', 1, 1024);
    const h = intField(v, 'h', 1, 1024);
    const cw = cur.terrainSet?.tileWidth ?? null;
    const ch = cur.terrainSet?.tileHeight ?? null;
    if (w === null || h === null || cw === null || ch === null) return '宽高需为 1–1024 的整数';
    pendingMap.current = new Set(cur.tilemaps.map(m => m.id));
    void emitCreateTilemap({
      docId: cur.docId,
      name: String(v.name).trim() || '新 Tilemap',
      width: w, height: h, cellWidth: cw, cellHeight: ch,
    });
    setShowNewMap(false);
    setStatus('已请求主窗口新建预览地图');
  };

  return (
    <div className="standalone-window">
      <div className="standalone-toolbar">
        <strong>拼接预览</strong>
        {map && renderer && <span className="badge">{renderer === 'webgl2' ? 'WebGL2' : 'Canvas2D'}</span>}
        <span>{payload?.docName}</span>
        {maps.length > 1 && (
          <select value={map?.id ?? ''} onChange={(e) => setActiveMapId(e.target.value)} title="切换 Tilemap">
            {maps.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        )}
        <button type="button" className="small-btn" disabled={!terrainSet}
          title={terrainSet ? '新建预览地图并继承画布设置' : '等待主窗口同步地形集'}
          onClick={() => setShowNewMap(true)}>+ 新地图</button>
        <button type="button" className="small-btn" disabled={!host || backgrounds.length < 2}
          title="新建独立测试地图，检查各种邻接组合" onClick={() => setShowSamples(true)}>拼接测试…</button>
        <span className="tab-spacer" />
      </div>
      {host && map ? (
        <TilemapView onRenderer={setRenderer} key={host.doc.id + ':' + map.id} host={host} map={map} renderTick={renderTick} spaceHeld={spaceHeld} checkerSize={16} />
      ) : (
        <div className="empty-workspace">
          <div className="empty-workspace-title">Tilemap</div>
          <p>{terrainSet
            ? '新建地图自由绘制，或选择拼接测试检查素材组合。'
            : '等待主窗口同步地形集…'}</p>
          <button type="button" className="primary" disabled={!terrainSet} onClick={() => setShowNewMap(true)}>新建预览地图</button>
        </div>
      )}
      <div className="standalone-status">{status}</div>
      {showSamples && terrainSet && (
        <FormDialog title="生成拼接测试地图"
          description={'新建一张可编辑的地图，每个 4×4 区域展示一种邻接组合，共 ' +
            presetSize(terrainSet.mode) + ' 种。原地图保持不变，可在主画布撤销。'}
          fields={[
            { key: 'name', label: '地图名称', kind: 'text' },
            { key: 'front', label: '测试地形', kind: 'select', options: choices },
            { key: 'back', label: '背景地形', kind: 'select', options: backgrounds },
          ]}
          initial={{ name: '拼接测试 ' + (maps.length + 1), front: other ?? base, back: other ? base : String(EMPTY_TERRAIN) }}
          confirmLabel="生成地图" onConfirm={confirmSamples} onCancel={() => setShowSamples(false)} />
      )}
      {showNewMap && (
        <FormDialog
          title="新建预览地图"
          description={`${terrainSet?.geometry === 'iso' ? '菱形等距' : '矩形正交'} · ${terrainSet?.tileWidth} × ${terrainSet?.tileHeight} px · 自动层使用默认地形填充`}
          fields={[
            { key: 'name', label: '名称', kind: 'text' },
            { key: 'w', label: '宽（格）', kind: 'number' },
            { key: 'h', label: '高（格）', kind: 'number' },
          ]}
          initial={{
            name: '新 Tilemap',
            w: '16', h: '12',
          }}
          confirmLabel="创建"
          onCancel={() => setShowNewMap(false)}
          onConfirm={confirmNewMap}
        />
      )}
    </div>
  );
}
