import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { emitTo, listen } from '@tauri-apps/api/event';
import { base64ToBytes, deserializeTilemaps, emitCreateTilemap, emitTilemapReady, emitTilemapUpdate, serializeTilemaps, type TilesUpdatedPayload } from '../ipc/events';
import { isTauri } from '../ipc/commands';
import { createSurface, fillLayer } from '../core/surface';
import { compileRulesFromTiles, type GodotTileInput } from '../tiles/autotile/godot';
import { createTileDocument, type TileDocument } from '../tiles/document/model';
import { buildTilesetSheet, renderTilemapImage } from '../tiles/io/export';
import type { Tileset } from '../tiles/tileset/model';
import { TilemapView } from '../ui/tiles/TilemapView';
import type { TileDocHost } from '../ui/tiles/host';
import { FormDialog, intField, rgbaToPngBase64, type FormValues } from '../ui/tiles/common';
import { Icon } from '../ui/icons';

/** 独立 tilemap 窗口（D-057）：主窗口为权威，经 tiles://updated 同步，编辑经 tilemap://update 回传 */
export function PreviewWindow() {
  const [payload, setPayload] = useState<TilesUpdatedPayload | null>(null);
  const [status, setStatus] = useState('等待主窗口同步画布 Tile 数据');
  const [renderTick, setRenderTick] = useState(0);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [useWebGL2, setUseWebGL2] = useState(true);
  const [activeMapId, setActiveMapId] = useState<string | null>(null);
  const [showNewMap, setShowNewMap] = useState(false);
  const payloadRef = useRef<TilesUpdatedPayload | null>(null);
  payloadRef.current = payload;
  /** 笔画期间原地编辑的工作文档：松手时由 settle 上报主窗口，避免主窗口快照落后 */
  const workingRef = useRef<TileDocument | null>(null);

  useEffect(() => {
    if (!isTauri()) return;
    let disposeUpdate: (() => void) | null = null;
    void listen<TilesUpdatedPayload>('tiles://updated', (event) => {
      workingRef.current = null;
      setPayload(event.payload);
      setStatus(`已同步 ${event.payload.tiles.length} 个 Tile · ${event.payload.terrainSets.length} 个地形集`);
      setRenderTick((t) => t + 1);
    }).then((fn) => { disposeUpdate = fn; });
    void emitTilemapReady();
    return () => { disposeUpdate?.(); };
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
    const tilesets: Tileset[] = payload.terrainSets.map((set) => {
      const members = payload.tiles.filter((t) => t.terrain?.terrainSetId === set.id);
      const inputs: GodotTileInput[] = members.map((t) => ({ id: t.id, terrain: t.terrain }));
      return {
        id: set.id,
        name: set.name,
        geometry: 'ortho',
        tileWidth: set.tileWidth,
        tileHeight: set.tileHeight,
        anchor: { x: 0, y: 0 },
        tiles: members.map((t) => {
          const surface = createSurface(t.width, t.height);
          fillLayer(surface.layers[0], [0, 0, 0, 0]);
          surface.layers[0].rgba = base64ToBytes(t.rgba);
          return { id: t.id, name: t.name, surface };
        }),
        ruleset: compileRulesFromTiles(set, inputs),
      };
    });
    return { ...createTileDocument(payload.docName), id: payload.docId, name: payload.docName, tilesets, tilemaps: deserializeTilemaps(payload.tilemaps) };
  }, [payload]);

  const commitTilemaps = useCallback((next: TileDocument, text?: string) => {
    const cur = payloadRef.current;
    if (!cur) return;
    const maps = serializeTilemaps(next.tilemaps);
    setPayload({ ...cur, tilemaps: maps });
    setRenderTick((t) => t + 1);
    void emitTilemapUpdate({ docId: cur.docId, tilemaps: maps });
    if (text) setStatus(text);
  }, []);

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
        const img = renderTilemapImage(tileDoc, map);
        void import('../ipc/commands').then(({ saveDocument }) => saveDocument(`${map.name}.png`, rgbaToPngBase64(img.rgba, img.width, img.height)))
          .then(() => setStatus(`已导出 ${map.name}.png`))
          .catch((e) => setStatus(`导出失败：${String(e)}`));
      } else {
        setStatus('Tiled TMJ 导出尚未在独立窗口实现');
      }
    },
    exportTilesetSheet(tilesetId) {
      const ts = tileDoc.tilesets.find((t) => t.id === tilesetId);
      if (!ts) return;
      const img = buildTilesetSheet(ts);
      void import('../ipc/commands').then(({ saveDocument }) => saveDocument(`${ts.name}.png`, rgbaToPngBase64(img.rgba, img.width, img.height)))
        .then(() => setStatus(`已导出 ${ts.name}.png`))
        .catch((e) => setStatus(`导出失败：${String(e)}`));
    },
  } : null;

  const maps = tileDoc?.tilemaps ?? [];
  const map = maps.find((m) => m.id === activeMapId) ?? maps[0] ?? null;
  const terrainSets = payload?.terrainSets ?? [];

  const confirmNewMap = (v: FormValues): string | void => {
    const cur = payloadRef.current;
    if (!cur) return '尚未连接到主窗口';
    const w = intField(v, 'w', 1, 1024);
    const h = intField(v, 'h', 1, 1024);
    const cw = intField(v, 'cw', 1, 1024);
    const ch = intField(v, 'ch', 1, 1024);
    if (w === null || h === null || cw === null || ch === null) return '宽高需为 1–1024 的整数';
    const setId = String(v.terrainSetId ?? '');
    if (!terrainSets.some((s) => s.id === setId)) return '请先在主窗口创建地形集';
    void emitCreateTilemap({
      docId: cur.docId,
      name: String(v.name).trim() || '新 Tilemap',
      width: w, height: h, cellWidth: cw, cellHeight: ch, terrainSetId: setId,
    });
    setShowNewMap(false);
    setStatus('已请求主窗口新建 Tilemap');
  };

  return (
    <div className="standalone-window">
      <div className="standalone-toolbar">
        <strong>Tilemap 预览</strong>
        <span className="badge">{useWebGL2 ? 'WebGL2' : 'Canvas2D'}</span>
        {maps.length > 1 && (
          <select value={map?.id ?? ''} onChange={(e) => setActiveMapId(e.target.value)} title="切换 Tilemap">
            {maps.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        )}
        <button type="button" className="small-btn" disabled={!terrainSets.length}
          title={terrainSets.length ? '新建 Tilemap 并绑定地形集' : '请先在主窗口创建地形集'}
          onClick={() => setShowNewMap(true)}>+ 新地图</button>
        <span className="tab-spacer" />
        <button type="button" className={useWebGL2 ? 'active' : ''} onClick={() => setUseWebGL2((v) => !v)} title="切换渲染器"><Icon name="eye" size={14} /></button>
      </div>
      {host && map ? (
        <TilemapView key={map.id} host={host} map={map} renderTick={renderTick} spaceHeld={spaceHeld} checkerSize={16} />
      ) : (
        <div className="empty-workspace">
          <div className="empty-workspace-title">Tilemap</div>
          <p>{terrainSets.length
            ? '地形集已就绪，新建一张 Tilemap 即可绘制预览地形。'
            : '请先在主窗口创建地形集，再回到此处新建 Tilemap。'}</p>
          <button type="button" className="primary" disabled={!terrainSets.length} onClick={() => setShowNewMap(true)}>新建 Tilemap</button>
        </div>
      )}
      <div className="standalone-status">{status}</div>
      {showNewMap && (
        <FormDialog
          title="新建 Tilemap"
          description="Tilemap 与地形集解耦：选择要绑定的地形集，自动层将以其底地形填充。"
          fields={[
            { key: 'name', label: '名称', kind: 'text' },
            { key: 'terrainSetId', label: '地形集', kind: 'select', options: terrainSets.map((s) => ({ value: s.id, label: `${s.name} (${s.tileWidth}×${s.tileHeight})` })) },
            { key: 'w', label: '宽（格）', kind: 'number' },
            { key: 'h', label: '高（格）', kind: 'number' },
            { key: 'cw', label: '格宽', kind: 'number', hint: 'px' },
            { key: 'ch', label: '格高', kind: 'number', hint: 'px' },
          ]}
          initial={{
            name: '新 Tilemap',
            terrainSetId: terrainSets[0]?.id ?? '',
            w: '16', h: '12',
            cw: String(terrainSets[0]?.tileWidth ?? 32),
            ch: String(terrainSets[0]?.tileHeight ?? 32),
          }}
          onChange={(v, key) => {
            if (key === 'terrainSetId') {
              const s = terrainSets.find((x) => x.id === v.terrainSetId);
              if (s) return { cw: String(s.tileWidth), ch: String(s.tileHeight) };
            }
            return undefined;
          }}
          confirmLabel="创建"
          onCancel={() => setShowNewMap(false)}
          onConfirm={confirmNewMap}
        />
      )}
    </div>
  );
}
