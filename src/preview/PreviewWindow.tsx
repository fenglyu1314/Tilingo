import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { emitTo, listen } from '@tauri-apps/api/event';
import { base64ToBytes, deserializeTilemaps, emitCreateTilemap, emitTilemapReady, emitTilemapUpdate, serializeTilemaps, type TilesUpdatedPayload } from '../ipc/events';
import { isTauri, savePng } from '../ipc/commands';
import { createSurface, fillLayer } from '../core/surface';
import { compileRulesFromTiles, type GodotTileInput } from '../tiles/autotile/godot';
import { createTileDocument, type TileDocument } from '../tiles/document/model';
import { buildTilesetSheet, renderTilemapImage } from '../tiles/io/export';
import type { Tileset } from '../tiles/tileset/model';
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
  const [activeMapId, setActiveMapId] = useState<string | null>(null);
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
      setPayload(event.payload);
      if (event.payload?.docId !== payloadRef.current?.docId) { setShowNewMap(false); setActiveMapId(null); }
      if (!event.payload) { setStatus('请在主窗口打开画布'); return; }
      setStatus(`已同步 ${event.payload.tiles.length} 个 Tile · ${event.payload.terrainSet ? '地形集已就绪' : '无地形集'}`);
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
      geometry: 'ortho',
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
    editTile(tilesetId, tileId) {
      void emitTo('main', 'tilemap://edit-tile', { tilesetId, tileId });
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

  const confirmNewMap = (v: FormValues): string | void => {
    const cur = payloadRef.current;
    if (!cur) return '尚未连接到主窗口';
    const w = intField(v, 'w', 1, 1024);
    const h = intField(v, 'h', 1, 1024);
    const cw = intField(v, 'cw', 1, 1024);
    const ch = intField(v, 'ch', 1, 1024);
    if (w === null || h === null || cw === null || ch === null) return '宽高需为 1–1024 的整数';
    void emitCreateTilemap({
      docId: cur.docId,
      name: String(v.name).trim() || '新 Tilemap',
      width: w, height: h, cellWidth: cw, cellHeight: ch,
    });
    setShowNewMap(false);
    setStatus('已请求主窗口新建 Tilemap');
  };

  return (
    <div className="standalone-window">
      <div className="standalone-toolbar">
        <strong>Tilemap 预览</strong>
        {map && renderer && <span className="badge">{renderer === 'webgl2' ? 'WebGL2' : 'Canvas2D'}</span>}
        <span>{payload?.docName}</span>
        {maps.length > 1 && (
          <select value={map?.id ?? ''} onChange={(e) => setActiveMapId(e.target.value)} title="切换 Tilemap">
            {maps.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        )}
        <button type="button" className="small-btn" disabled={!terrainSet}
          title={terrainSet ? '新建 Tilemap 并绑定当前地形集' : '等待主窗口同步地形集'}
          onClick={() => setShowNewMap(true)}>+ 新地图</button>
        <span className="tab-spacer" />
      </div>
      {host && map ? (
        <TilemapView onRenderer={setRenderer} key={host.doc.id + ':' + map.id} host={host} map={map} renderTick={renderTick} spaceHeld={spaceHeld} checkerSize={16} />
      ) : (
        <div className="empty-workspace">
          <div className="empty-workspace-title">Tilemap</div>
          <p>{terrainSet
            ? '地形集已就绪，新建一张 Tilemap 即可绘制预览地形。'
            : '等待主窗口同步地形集…'}</p>
          <button type="button" className="primary" disabled={!terrainSet} onClick={() => setShowNewMap(true)}>新建 Tilemap</button>
        </div>
      )}
      <div className="standalone-status">{status}</div>
      {showNewMap && (
        <FormDialog
          title="新建 Tilemap"
          description="自动层将使用当前地形集的底地形填充。"
          fields={[
            { key: 'name', label: '名称', kind: 'text' },
            { key: 'w', label: '宽（格）', kind: 'number' },
            { key: 'h', label: '高（格）', kind: 'number' },
            { key: 'cw', label: '格宽', kind: 'number', hint: 'px' },
            { key: 'ch', label: '格高', kind: 'number', hint: 'px' },
          ]}
          initial={{
            name: '新 Tilemap',
            w: '16', h: '12',
            cw: String(terrainSet?.tileWidth ?? 32),
            ch: String(terrainSet?.tileHeight ?? 32),
          }}
          confirmLabel="创建"
          onCancel={() => setShowNewMap(false)}
          onConfirm={confirmNewMap}
        />
      )}
    </div>
  );
}
