// node --test History.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.tsx'] = require.extensions['.ts'] = (module, path) => {
  const { outputText } = ts.transpileModule(fs.readFileSync(path, 'utf8'), {
    fileName: path, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  module._compile(outputText, path);
};
const d = require('./src/model/document.ts');
const { serializeDocument, deserializeDocument } = require('./src/model/serialize.ts');
const { DocumentSessions } = require('./src/model/history.ts');
const { createTilemap } = require('./src/tiles/tilemap/model.ts');

test('Tile 框选按交叠面积命中，四种模式保持图层顺序并排除隐藏层', () => {
  const layer = d.createTileLayer();
  const [a, b, c] = layer.tiles = [0, 8, 16].map(x => d.createTileInstance(8, 8, 'T', x, 0));
  const pick = mode => d.selectTileRect(layer, new Set([b.id, c.id]), { x: 7, y: 0, width: 9, height: 1 }, mode);
  assert.deepEqual(pick('replace'), [a.id, b.id]);
  assert.deepEqual(pick('add'), [a.id, b.id, c.id]);
  assert.deepEqual(pick('subtract'), [c.id]);
  assert.deepEqual(pick('intersect'), [b.id]);
  layer.visible = false;
  assert.deepEqual(pick('replace'), []);
});

test('Tile 成组复制保留偏移与叠放次序，内部图层、像素、地形位彼此独立', () => {
  const a = d.createTileInstance(8, 8, 'A', -1, 1);
  const b = d.createTileInstance(8, 8, 'B', 7, 3);
  a.createdAt = 2;
  b.createdAt = 1;
  a.terrain = { terrain: 1, peeringBits: { top: 2 } };
  const [x, y] = d.duplicateTiles([a, b], 5, -1);
  assert.deepEqual([x.x, x.y, y.x, y.y], [4, 0, 12, 2]);
  assert.ok(x.createdAt > y.createdAt);
  assert.notEqual(x.id, a.id);
  assert.notEqual(x.layers[0].id, a.layers[0].id);
  x.layers[0].rgba[0] = 37;
  x.terrain.peeringBits.top = 3;
  assert.equal(a.layers[0].rgba[0], 0);
  assert.equal(a.terrain.peeringBits.top, 2);
});

test('手动地图只要引用组中一个 Tile，整组都受删除保护', () => {
  const doc = d.createEmptyDocument('A', 8, 8);
  const map = createTilemap({ name: 'Map', geometry: 'ortho', width: 2, height: 2, cellWidth: 8, cellHeight: 8 });
  const layer = require('./src/tiles/tilemap/model.ts').createManualLayer(map, 'set', '手动');
  map.layers.push(layer);
  doc.tilemaps.push(map);
  layer.cells[2] = { tileId: 'b', flipX: false, flipY: false, rot: 0 };
  assert.equal(d.hasManualTileReferences(doc, new Set(['a', 'b'])), true);
  assert.equal(d.hasManualTileReferences(doc, new Set(['a'])), false);
});

function paint(session, layer, value, tileId) {
  const before = layer.rgba.slice();
  d.writePixel(layer, 0, 0, [value, 0, 0, 255], false);
  return session.pushPixels(layer, before, tileId);
}

test('地图与画笔交替撤销、重做不污染旧像素', () => {
  let doc = d.createEmptyDocument('A', 8, 8);
  const session = new DocumentSessions().get(doc.id);
  session.markSaved('A.json', 0);
  session.pushMaps(doc.tilemaps);
  doc.tilemaps = [createTilemap({ name: 'Map', geometry: 'ortho', width: 2, height: 2, cellWidth: 8, cellHeight: 8 })];
  paint(session, doc.layers[0], 230);
  doc = session.undo(doc);
  assert.equal(doc.layers[0].rgba[0], 0);
  doc = session.undo(doc);
  assert.equal(doc.tilemaps.length, 0);
  assert.equal(doc.layers[0].rgba[0], 0);
  assert.equal(session.dirty, false);
  doc = session.redo(session.redo(doc));
  assert.equal(doc.tilemaps.length, 1);
  assert.equal(doc.layers[0].rgba[0], 230);
});

test('同名画布、保存点、空笔画、分支与关闭', () => {
  const sessions = new DocumentSessions();
  let a = d.createEmptyDocument('A', 8, 8);
  const b = d.createEmptyDocument('A', 8, 8);
  const h = sessions.get(a.id);
  paint(h, a.layers[0], 42);
  h.markSaved('a.json', h.revision);
  assert.equal(sessions.get(b.id).canUndo, false);
  assert.equal(sessions.get(b.id).dirty, true);
  assert.equal(h.undo(b), null);
  a = sessions.get(a.id).undo(a);
  assert.equal(h.pushPixels(a.layers[0], a.layers[0].rgba.slice()), false);
  assert.equal(h.canRedo, true);
  paint(h, a.layers[0], 22);
  assert.equal(h.dirty, true);
  assert.equal(h.canRedo, false);
  sessions.close(a.id);
  assert.equal(sessions.get(a.id).canUndo, false);
});

test('Tile 内部像素与结构快照可以交替回放', () => {
  let doc = d.createEmptyDocument('Tile', 32, 32);
  const s = new DocumentSessions().get(doc.id);
  const group = d.createTileLayer();
  const tile = d.createTileInstance(8, 8, 'T', 0, 0);
  group.tiles.push(tile);
  doc.layers.push(group);
  paint(s, tile.layers[0], 100, tile.id);
  const next = d.cloneDocument(doc);
  next.layers.pop();
  s.push(doc);
  doc = s.undo(s.undo(next));
  assert.equal(d.getTileById(doc, tile.id).layers[0].rgba[0], 0);
  doc = s.redo(doc);
  assert.equal(d.getTileById(doc, tile.id).layers[0].rgba[0], 100);
  assert.equal(s.redo(doc).layers.length, 1);
});

test('多段差异逐字节重放与历史深度', () => {
  let doc = d.createEmptyDocument('A', 32, 16);
  const sessions = new DocumentSessions();
  const h = sessions.get(doc.id);
  const layer = doc.layers[0];
  const frames = [layer.rgba.slice()];
  for (let i = 1; i <= 30; i++) {
    for (let j = i; j < layer.rgba.length; j += 67) layer.rgba[j] ^= i;
    h.pushPixels(layer, frames.at(-1));
    frames.push(layer.rgba.slice());
  }
  sessions.setLimit(12);
  for (let i = 29; i >= 18; i--) {
    doc = h.undo(doc);
    assert.deepEqual(doc.layers[0].rgba, frames[i]);
  }
  assert.equal(h.canUndo, false);
  for (let i = 19; i <= 30; i++) {
    doc = h.redo(doc);
    assert.deepEqual(doc.layers[0].rgba, frames[i]);
  }
});

test('参考层随画布保存并排除在合成结果之外', () => {
  const doc = d.createEmptyDocument('A', 8, 8);
  const ref = d.createReferenceLayer(doc, 4);
  d.fillLayer(ref, [200, 20, 10, 255]);
  doc.layers.push(ref);
  const loaded = deserializeDocument(serializeDocument(doc));
  assert.deepEqual(loaded.layers.at(-1).rgba, ref.rgba);
  assert.equal(d.compositeCanvasDocument(loaded).some(Boolean), false);
});

const maps = require('./src/tiles/tilemap/model.ts');
const { createTerrainSet } = require('./src/tiles/terrain/model.ts');
const { describeNeighborhood, hitSource, mapGeometry } = require('./src/tiles/tilemap/scene.ts');
const presets = require('./src/tiles/autotile/presets.ts');
const { compileRuleset, resolveAll } = require('./src/tiles/autotile/resolve.ts');

for (const [mode, total] of [['dual-corner', 16], ['edge', 16], ['blob', 47]]) {
  test(mode + ' 测试地图的每个样本命中对应素材', () => {
    const set = createTerrainSet(mode, 16, 24, ['草', '泥']);
    const sample = maps.createSampleMap(set, 1, 0, '测试');
    const geo = mapGeometry(sample);
    const rules = presets.createRuleset(mode, ['草', '泥']);
    const combos = presets.presetCombos(rules, 1);
    assert.equal(combos.length, total);
    rules.rules = combos.map((combo, i) => ({
      ...combo, id: String(i), tiles: [{ tileId: String(i), weight: 1 }]
    }));
    const compiled = compileRuleset(rules, new Map(combos.map((_, i) => [String(i), i])));
    const out = resolveAll(compiled, maps.terrainGrid(sample, sample.layers[0]), k => geo.sampleOffset(k));
    const columns = Math.ceil(Math.sqrt(total));
    for (let i = 0; i < total; i++) {
      const pos = (4 * Math.floor(i / columns) + 1) * out.width + 4 * (i % columns) + 1;
      assert.equal(out.missing[pos], 0);
      assert.equal(out.tiles[pos], i);
    }
    assert.throws(() => maps.createSampleMap(set, 1, 1, '重复'));
    const doc = d.createEmptyDocument('测试', 32, 32);
    doc.terrainSet = set;
    doc.tilemaps.push(sample);
    const restored = deserializeDocument(serializeDocument(doc));
    assert.deepEqual(restored.tilemaps[0].layers[0].cells, sample.layers[0].cells);
  });
}

test('双网格外圈、空格与非连续地形编号', () => {
  const set = createTerrainSet('dual-corner', 16, 16, ['草', '泥']);
  set.terrains[1].id = 7;
  set.baseTerrain = 0;
  const map = maps.createSampleMap(set, 7, 0, '地形');
  const layer = map.layers[0];
  layer.boundary = set.baseTerrain;
  assert(layer.cells.includes(7));
  const geo = mapGeometry(map);
  layer.cells[0] = 7;
  assert.equal(describeNeighborhood(map, layer, set, geo, 0, 0), '左上 草  右上 草  左下 草  右下 泥');
  layer.cells[0] = -1;
  assert.equal(describeNeighborhood(map, layer, set, geo, 0, 0), '左上 草  右上 草  左下 草  右下 空');
  assert(maps.createSampleMap(set, 7, -1, '空').layers[0].cells.includes(-1));
});

test('单地形 Blob 支持空背景，忽略无效角位', () => {
  const set = createTerrainSet('blob', 8, 8, ['石']);
  const map = maps.createSampleMap(set, 0, -1, '石');
  const text = describeNeighborhood(map, map.layers[0], set, mapGeometry(map), 1, 1);
  assert.equal(text, '中心 石  上 空  右 空  下 空  左 空');
});

test('定位源块按绘制顺序选择顶层，右下边界不重复命中', () => {
  const quads = [{ x: 0, y: 0, w: 16, h: 16 }, { x: 8, y: 0, w: 16, h: 16 }];
  assert.equal(hitSource(quads, 8, 0), quads[1]);
  assert.equal(hitSource(quads, 24, 15), undefined);
  assert.equal(hitSource(quads, 0, 16), undefined);
  assert.equal(quads[0].x, 0);
});

test('平铺直线横跨左右边缘，单笔撤销与重做保持一致', () => {
  let doc = d.createEmptyDocument('纹理', 8, 5);
  const h = new DocumentSessions().get(doc.id);
  const layer = doc.layers[0];
  const before = layer.rgba.slice();
  d.drawLine(layer, 6, 1, 9, 1, [255, 0, 0, 255], false, 1, 'square', undefined, true);
  const line = layer.rgba.slice();
  assert.deepEqual(Array.from({length: 8}, (_, x) => d.readPixel(layer, x, 1)[0]), [255,255,0,0,0,0,255,255]);
  h.pushPixels(layer, before);
  doc = h.undo(doc);
  assert.deepEqual(doc.layers[0].rgba, before);
  doc = h.redo(doc);
  assert.deepEqual(doc.layers[0].rgba, line);
});

test('平铺四角、负数、擦除、选区与普通画笔相互隔离', () => {
  const layer = d.createPixelLayer(4, 3);
  const c = [8, 12, 16, 255];
  d.stampBrush(layer, 0, 0, 3, c, false, 'square');
  assert.equal(d.readPixel(layer, 3, 2)[3], 0);
  d.stampBrush(layer, 0, 0, 3, c, false, 'square', undefined, true);
  assert.deepEqual(d.readPixel(layer, 3, 2), c);
  d.stampBrush(layer, -1, -1, 3, c, true, 'square', (x,y) => x === 3 && y === 2, true);
  assert.equal(d.readPixel(layer, 3, 2)[3], 0);
  assert.deepEqual(d.readPixel(layer, 0, 0), c);
  assert.equal(d.wrapPixel(-9, 4), 3);
});

test('邻接快照按显示格取样，边界外和缺块保留空位', () => {
  const { neighborhood } = require('./src/tiles/tilemap/scene.ts');
  const grid = {width: 3, height: 2, tiles: new Int32Array([0,1,2,-1,2,1])};
  assert.deepEqual(neighborhood(grid, ['草','泥','水'], 0, 0),
    [null,null,null,null,'草','泥',null,null,'水']);
  assert.deepEqual(neighborhood(grid, ['草','泥','水'], 1, 1),
    ['草','泥','水',null,'水','泥',null,null,null]);
});

test('首选项兼容旧设置，默认 60 秒并保留自定义间隔', () => {
  const { DEFAULT_SETTINGS, parseSettings } = require('./src/ipc/settings.ts');
  const read = s => parseSettings(JSON.stringify(s)).autoSaveSeconds;
  assert.equal(DEFAULT_SETTINGS.autoSaveSeconds, 60);
  assert.equal(read({version: 1}), 60);
  assert.equal(read({version: 2, themeId: 'dark'}), 60);
  for (const value of [1, 30, 120, 86400]) {
    assert.equal(read({...DEFAULT_SETTINGS, autoSaveSeconds: value}), value);
  }
  for (const value of [0, -1, 0.5, 86401, '15', null]) {
    assert.equal(read({...DEFAULT_SETTINGS, autoSaveSeconds: value}), 60);
  }
});

test('每张画布独立备份，副本不移动手动保存点，未修改不重复写入', async () => {
  const sessions = new DocumentSessions();
  const a = d.createEmptyDocument('同名', 8, 8), b = d.createEmptyDocument('同名', 8, 8);
  const h = sessions.get(a.id);
  h.markSaved('original.json', 0);
  paint(h, a.layers[0], 10);
  const files = new Map();
  const write = async content => files.set(deserializeDocument(content).id, content);
  assert(await h.recovery.update(a, h.revision, write));
  assert(!await h.recovery.update(a, h.revision, write));
  assert(await sessions.get(b.id).recovery.update(b, 0, write));
  assert.equal(files.size, 2);
  assert(h.dirty);
  assert.equal(h.path, 'original.json');
  paint(h, a.layers[0], 50);
  await h.recovery.update(a, h.revision, write);
  assert.equal(deserializeDocument(files.get(a.id)).layers[0].rgba[0], 50);
  h.markSaved('original.json', h.revision);
  await h.recovery.discard(async () => files.delete(a.id));
  assert.equal(files.size, 1);
  assert(files.has(b.id));
});

test('自动保存写入与关闭串行，失败可重试，恢复后保留副本直到保存', async () => {
  const doc = d.createEmptyDocument('恢复', 8, 8);
  const h = new DocumentSessions().get(doc.id);
  const copy = h.recovery;
  let done;
  const events = [];
  const first = copy.update(doc, 0, () => new Promise(resolve => { done = resolve; }));
  assert(!await copy.update(doc, 0, async () => assert.fail('并发写入')));
  const cleanup = copy.discard(async () => events.push('清理'));
  events.push('完成写入');
  done();
  await Promise.all([first, cleanup]);
  assert.deepEqual(events, ['完成写入','清理']);
  await assert.rejects(copy.update(doc, 1, async () => { throw new Error('写入失败'); }));
  assert(await copy.update(doc, 1, async () => {}));
  copy.restored(0);
  assert(h.dirty);
  assert(!await copy.update(doc, 0, async () => assert.fail('恢复后重复写入')));
  await copy.discard(async () => events.push('清理恢复副本'));
  assert.equal(events.at(-1), '清理恢复副本');
});

test('自动保存按秒调度，更改间隔和退出时清理原定时器', () => {
  const { scheduleRecovery } = require('./src/model/recovery.ts');
  const timers = new Map();
  let seq = 0, count = 0;
  const clock = {
    setInterval(fn, ms) { timers.set(++seq, {fn, ms}); return seq; },
    clearInterval(id) { timers.delete(id); }
  };
  const start = seconds => scheduleRecovery(seconds, () => count++, clock);
  const stop = start(60);
  assert.equal(timers.get(1).ms, 60000);
  timers.get(1).fn();
  stop();
  const reset = start(15);
  assert.equal(timers.size, 1);
  assert.equal(timers.get(2).ms, 15000);
  timers.get(2).fn();
  reset();
  assert.equal(count, 2);
  assert.equal(timers.size, 0);
});

test('自动保存跨编码分块保持全部 RGBA 字节和原始二进制格式', async () => {
  const doc = d.createEmptyDocument('分块', 257, 129);
  const layer = doc.layers[0];
  for (let i = 0; i < layer.rgba.length; i++) layer.rgba[i] = (i * 13 + (i >>> 9)) % 256;
  const session = new DocumentSessions().get(doc.id);
  let text;
  await session.recovery.update(doc, 0, async value => { text = value; });
  assert.ok(text instanceof Uint8Array);
  assert.deepEqual(Buffer.from(text.slice(-layer.rgba.length)), Buffer.from(layer.rgba));
  assert.deepEqual(deserializeDocument(text).layers[0].rgba, layer.rgba);
  assert.ok(session.recovery.savedAt);
  await session.recovery.discard(async () => {});
  assert.equal(session.recovery.savedAt, null);
});

test('V1 快照独立于后续编辑，保留透明颜色、地形、嵌套参考层和手动地图标志', () => {
  const doc = d.createEmptyDocument('混合工程', 16, 8);
  const group = d.createTileLayer();
  const t = d.createTileInstance(4, 4, '水', -1, 2);
  t.layers.push(d.createReferenceLayer(t, 2));
  t.terrain = { terrainSetId: doc.terrainSet.id, terrain: 0, peeringBits: { TL: -1 }, probability: 0 };
  t.layers[0].rgba.set([1, 2, 3, 0, 50, 60, 70, 255]);
  group.tiles.push(t);
  doc.layers.push(group);
  const map = createTilemap({ name: 'M', width: 2, height: 1, cellWidth: 4, cellHeight: 4, geometry: 'iso' });
  map.layers.push(maps.createManualLayer(map, doc.terrainSet.id, '手动'));
  map.layers[0].cells[1] = { tileId: t.id, rot: 3, flipX: true, flipY: true };
  doc.tilemaps.push(map);
  const expected = structuredClone(doc);
  const snapshot = serializeDocument(doc);
  assert.deepEqual(new Uint8ClampedArray(snapshot.slice(12, 12 + 16 * 8 * 4)), d.compositeCanvasDocument(doc));
  t.layers[0].rgba.fill(255);
  map.layers[0].cells[1] = null;
  assert.deepEqual(deserializeDocument(snapshot), expected);
  const native = new Uint8Array(snapshot.length - 16 * 8 * 4);
  native.set(snapshot.subarray(0, 4));
  native.set(snapshot.subarray(12 + 16 * 8 * 4), 12);
  assert.deepEqual(deserializeDocument(native), expected);
  native[native.length - 1] = 255;
  assert.throws(() => deserializeDocument(native), /地图索引/);
});

test('损坏快照、旧 JSON 及多余字节不会作为有效画布打开', () => {
  const doc = d.createEmptyDocument('损坏', 8, 8);
  const frame = serializeDocument(doc);
  assert.throws(() => deserializeDocument(frame.slice(0, -1)));
  assert.throws(() => deserializeDocument(new TextEncoder().encode('{"format":"tilingo-canvas","version":6}')));
  const oversized = new Uint8Array(frame.length + 1);
  oversized.set(frame);
  assert.throws(() => deserializeDocument(oversized), /多余/);
  new DataView(frame.buffer).setUint32(0, 0xffffffff, true);
  assert.throws(() => deserializeDocument(frame), /快照长度/);
});

test('吸管当前层读取原始 RGBA，所有图层按可见性和透明度合成', () => {
  const doc = d.createEmptyDocument('取色', 2, 1);
  const base = doc.layers[0];
  d.fillLayer(base, [255, 0, 0, 255]);
  const top = d.createPixelLayer(2, 1);
  top.rgba.set([0, 0, 255, 255, 4, 5, 6, 0]);
  top.opacity = 0.5;
  doc.layers.push(top);
  const current = { allLayers: false, activeId: top.id };
  const all = { ...current, allLayers: true };
  assert.deepEqual(d.sampleCanvasColor(doc, 0, 0, current), [0, 0, 255, 255]);
  assert.deepEqual(d.sampleCanvasColor(doc, 1, 0, current), [4, 5, 6, 0]);
  assert.deepEqual(d.sampleCanvasColor(doc, 0, 0, all), [128, 0, 128, 255]);
  assert.deepEqual(d.sampleCanvasColor(doc, 1, 0, all), [255, 0, 0, 255]);
  top.visible = false;
  assert.equal(d.sampleCanvasColor(doc, 0, 0, current), null);
  assert.deepEqual(d.sampleCanvasColor(doc, 0, 0, all), [255, 0, 0, 255]);
  assert.equal(d.sampleCanvasColor(doc, -0.01, 0, all), null);
  assert.equal(d.sampleCanvasColor(doc, 2, 0, all), null);
  base.visible = false;
  assert.deepEqual(d.sampleCanvasColor(doc, 0, 0, all), [0, 0, 0, 0]);
});

test('高清参考图按源像素取色，支持隐藏和临时仅显示参考图', () => {
  const doc = d.createEmptyDocument('参考图', 2, 1);
  const ref = d.createReferenceLayer(doc, 4);
  ref.opacity = 0.5;
  d.writePixel(ref, 7, 3, [40, 80, 150, 240], false);
  doc.layers.unshift(ref);
  const current = { allLayers: false, activeId: ref.id };
  const all = { allLayers: true, activeId: doc.layers[1].id };
  assert.deepEqual(d.sampleCanvasColor(doc, 1.74, 0.99, current), [0, 0, 0, 0]);
  assert.deepEqual(d.sampleCanvasColor(doc, 1.75, 0.99, current), [40, 80, 150, 240]);
  assert.deepEqual(d.sampleCanvasColor(doc, 1.99, 0.99, all), [40, 80, 150, 120]);
  assert.deepEqual(d.sampleCanvasColor(doc, 1.99, 0.99, { ...all, hideReferences: true }), [0, 0, 0, 0]);
  d.fillLayer(doc.layers[1], [70, 30, 10, 255]);
  assert.deepEqual(d.sampleCanvasColor(doc, 1.99, 0.99, { ...all, peekReference: true }), [40, 80, 150, 240]);
});

test('吸管按画布层序采样重叠 Tile，子参考层只在单独编辑中可见', () => {
  const doc = d.createEmptyDocument('拼格', 3, 2);
  const group = d.createTileLayer();
  const a = d.createTileInstance(2, 2, 'A', -1, 0);
  const b = d.createTileInstance(2, 2, 'B', 0, 1);
  d.writePixel(a.layers[0], 1, 1, [230, 20, 70, 255], false);
  d.fillLayer(b.layers[0], [10, 60, 130, 255]);
  b.layers[0].opacity = 0.5;
  const ref = d.createReferenceLayer(b, 2);
  d.fillLayer(ref, [4, 5, 6, 255]);
  b.layers.push(ref);
  group.tiles.push(a, b);
  doc.layers.push(group);
  const all = { allLayers: true, activeId: doc.layers[0].id };
  const current = { allLayers: false, activeId: group.id };
  const raw = d.sampleCanvasColor(doc, 0.5, 1.5, current);
  assert.deepEqual(raw, Array.from(d.compositeCanvasDocument(doc).slice(12, 16)));
  assert.deepEqual(d.sampleCanvasColor(b, 0.5, 0.5, all), [4, 5, 6, 255]);
  group.opacity = 0.4;
  d.fillLayer(doc.layers[0], [12, 20, 30, 255]);
  assert.deepEqual(d.sampleCanvasColor(doc, 0, 1, current), raw);
  const composite = d.compositeCanvasDocument(doc);
  for (let i = 0; i < 6; i++) {
    assert.deepEqual(d.sampleCanvasColor(doc, i % 3, Math.floor(i / 3), all), Array.from(composite.slice(i * 4, i * 4 + 4)));
  }
});

test('文件快捷键区分保存和另存为，保留已自定义的同组组合键', () => {
  const sc = require('./src/ipc/shortcuts.ts');
  const defaults = sc.resolveShortcuts({});
  const keys = { 'file.new': 'Ctrl+N', 'file.open': 'Ctrl+O', 'edit.save': 'Ctrl+S',
    'file.saveAs': 'Ctrl+Shift+S', 'file.close': 'Ctrl+W', 'file.exportPng': 'Ctrl+Shift+E' };
  for (const [id, key] of Object.entries(keys)) {
    assert.equal(defaults[id], key);
    assert.deepEqual(sc.findConflicts(defaults, id, key), []);
    assert.equal(sc.commandBindingFromEvent({ code: 'Key' + key.at(-1), ctrlKey: true, shiftKey: key.includes('Shift') }), key);
  }
  const saved = sc.resolveShortcuts({ 'tool.brush': 'Ctrl+Shift+S', 'file.new': null });
  assert.equal(saved['tool.brush'], 'Ctrl+Shift+S');
  assert.equal(saved['file.saveAs'], null);
  assert.equal(saved['file.new'], null);
  assert.deepEqual(sc.resolveShortcuts(sc.diffShortcuts(saved)), saved);
});

test('工程拖放按 Windows 路径去重，只打开 .tilingo 并保留首次出现的顺序', () => {
  const { droppedProjects } = require('./src/ipc/commands.ts');
  const paths = ['D:/拼格/森林.TILINGO', 'D:/a.png', 'd:\\拼格\\森林.tilingo', 'D:/草地 + #.tilingo', 'D:/bad.tilingo.json'];
  assert.deepEqual(droppedProjects(paths), [paths[0], paths[3]]);
  assert.deepEqual(droppedProjects(['D:/x.json', 'D:/a.png']), []);
});

test('启动进度只统计已结束的任务，支持乱序、重复通知和资源回退', () => {
  const { finishTask, startupProgress, startupTasks } = require('./src/model/startup.ts');
  let pending = Object.keys(startupTasks);
  assert.equal(startupProgress(pending).remaining, 6);
  pending = finishTask(pending, 'palette');
  assert.equal(startupProgress(pending).status, startupTasks.settings);
  assert.equal(finishTask(pending, 'palette'), pending);
  for (const task of ['settings', 'layout', 'templates', 'shortcuts']) pending = finishTask(pending, task);
  assert.deepEqual(startupProgress(pending), { remaining: 1, status: startupTasks.recovery });
  assert.equal(startupProgress(finishTask(pending, 'recovery')).remaining, 0);
});

const tileRules = require('./src/tiles/autotile/godot.ts');
const resolver = require('./src/tiles/autotile/resolve.ts');
const scene = require('./src/tiles/tilemap/scene.ts');
const templateModel = require('./src/tiles/templates/model.ts');

function compiledTiles(set, configs) {
  const tiles = configs.map((terrain, i) => ({ id: String(i), terrain }));
  const rules = tileRules.compileRulesFromTiles(set, tiles);
  return compileRuleset(rules, new Map(tiles.map((t, i) => [t.id, i])));
}

test('四角精确匹配空白与三、四地形交界，未配置、被禁用和已删除地形不匹配', () => {
  const set = createTerrainSet('dual-corner', 16, 8, ['草', '泥', '水', '沙']);
  assert.equal(set.baseTerrain, -1);
  set.baseTerrain = 0;
  const map = maps.createSampleMap(set, 0, -1, '混合');
  const geo = mapGeometry(map);
  const grid = { width: 2, height: 2, cells: Int16Array.of(0, 1, 2, -1) };
  const make = BR => ({ terrainSetId: set.id, probability: 1, peeringBits: { TL: 0, TR: 1, BL: 2, BR } });
  const compiled = compiledTiles(set, [make(-1), make(3), make(1), make(undefined), { ...make(0), enabled: false }, make(9)]);
  assert.equal(compiled.ruleset.rules.length, 3);
  const resolve = () => resolver.resolveCell(compiled, grid, 1, 1, k => geo.sampleOffset(k));
  assert.deepEqual(resolve(), [0, false]);
  grid.cells[3] = 3;
  assert.deepEqual(resolve(), [1, false]);
  grid.cells[3] = 1;
  assert.deepEqual(resolve(), [2, false]);
  grid.cells[3] = 0;
  assert.deepEqual(resolve(), [-1, true]);
  grid.cells.fill(-1);
  assert.deepEqual(resolve(), [-1, false]);
});

for (const mode of ['dual-corner', 'edge', 'blob']) {
  test(mode + ' 透明背景模板与样本逐一匹配，增量解算等同全量', () => {
    const set = createTerrainSet(mode, 16, 8, ['草']);
    set.geometry = 'iso';
    const template = mode === 'dual-corner' ? templateModel.createBuiltinTile16Template() : templateModel.connectionTemplate(mode);
    const drafts = templateModel.instantiateTemplate(template, set, { A: 0, B: -1 }, 16, 8);
    assert(drafts.every(t => !t.rgba[3]));
    const compiled = compiledTiles(set, drafts.map(t => t.terrain));
    const map = maps.createSampleMap(set, 0, -1, '透明');
    assert.equal(map.geometry, 'iso');
    const geo = mapGeometry(map);
    const grid = maps.terrainGrid(map, map.layers[0]);
    const offset = k => geo.sampleOffset(k);
    const resolved = resolveAll(compiled, grid, offset);
    const columns = Math.ceil(Math.sqrt(drafts.length));
    const hits = new Set();
    for (let i = 0; i < drafts.length; i++) {
      const x = 4 * (i % columns) + 1, y = 4 * Math.floor(i / columns) + 1;
      const pos = y * resolved.width + x;
      assert.equal(resolved.missing[pos], 0);
      hits.add(resolved.tiles[pos]);
      const pt = geo.gridToWorld(x + 0.5, y + 0.5);
      assert.deepEqual(geo.worldToCell(pt.x, pt.y), { cx: x, cy: y });
    }
    assert.equal(hits.size, drafts.length);
    assert.equal(hits.has(-1), mode === 'dual-corner');
    grid.cells[0] = 0;
    resolver.resolveChanged(compiled, grid, resolved, [{ cx: 0, cy: 0 }], offset);
    assert.deepEqual(resolved, resolveAll(compiled, grid, offset));
  });
}

test('菱形工程保留透明边界、禁用状态和无中心配置，缺失组合可补画且不重复创建', () => {
  const doc = d.createEmptyDocument('透明', 32, 32);
  const set = doc.terrainSet;
  set.geometry = 'iso';
  set.baseTerrain = 1;
  const map = maps.createSampleMap(set, 0, -1, '样本');
  const layer = map.layers[0];
  const cfg = scene.missingCombination(map, layer, compiledTiles(set, []).ruleset, 5, 1);
  assert(cfg && cfg.terrain === undefined);
  assert.equal(scene.missingCombination(map, layer, compiledTiles(set, [cfg]).ruleset, 5, 1), undefined);
  doc.tilemaps.push(map);
  const tiles = d.createTileLayer();
  const tile = d.createTileInstance(32, 32, '过渡', 0, 0);
  tile.terrain = { ...cfg, enabled: false };
  tiles.tiles.push(tile);
  doc.layers.push(tiles);
  const round = deserializeDocument(serializeDocument(doc));
  assert.equal(round.terrainSet.geometry, 'iso');
  assert.equal(round.tilemaps[0].layers[0].boundary, -1);
  assert.equal(d.allTiles(round)[0].terrain.enabled, false);
  assert.equal(d.allTiles(round)[0].terrain.terrain, undefined);
});

test('空白槽位写入透明像素，透明自动层保留下方手动图章', () => {
  const { createTile } = require('./src/tiles/tileset/model.ts');
  const { renderTilemapImage } = require('./src/tiles/io/export.ts');
  const set = createTerrainSet('edge', 8, 8, ['草']);
  const drafts = templateModel.instantiateTemplate(templateModel.connectionTemplate('edge'), set, { A: 0, B: -1 }, 8, 8);
  assert.equal(drafts[0].rgba[3], 0);
  assert.equal(drafts[0].rgba[4 * 36 + 3], 255);
  const bottom = createTile(set, '底', [22, 33, 44, 255]);
  const top = createTile(set, '草');
  top.surface.layers[0].rgba = drafts[0].rgba;
  const ruleset = tileRules.compileRulesFromTiles(set, [{ id: top.id, terrain: drafts[0].terrain }]);
  const ts = { ...set, anchor: { x: 0, y: 0 }, tiles: [bottom, top], ruleset };
  const map = maps.createTilemap({ geometry: 'ortho', width: 1, height: 1, cellWidth: 8, cellHeight: 8, name: '叠加' });
  const manual = maps.createManualLayer(map, set.id, '底层');
  manual.cells[0] = { tileId: bottom.id, flipX: false, flipY: false, rot: 0 };
  const auto = maps.createAutoLayer(map, set.id, '上层', -1);
  auto.cells[0] = 0;
  map.layers.push(manual, auto);
  const image = renderTilemapImage({ tilesets: [ts] }, map);
  assert.deepEqual([...image.rgba.slice(0, 4)], [22, 33, 44, 255]);
  assert.deepEqual([...image.rgba.slice(144, 148)], set.terrains[0].color);
});

test('旧双网格中心不参与匹配，重复缺失组合按规则去重', () => {
  const set = createTerrainSet('dual-corner', 16, 16, ['草', '泥']);
  const map = maps.createTilemap({ geometry: 'ortho', width: 3, height: 2, cellWidth: 16, cellHeight: 16, name: '重复' });
  const layer = maps.createAutoLayer(map, set.id, '草', 0);
  const grid = maps.terrainGrid(map, layer);
  const offset = k => mapGeometry(map).sampleOffset(k);
  const empty = compiledTiles(set, []);
  const out = resolveAll(empty, grid, offset);
  assert.deepEqual(scene.missingSummary(map, layer, empty.ruleset, out), { combinations: 1, cells: 12 });
  const legacy = { ...tileRules.defaultTileTerrain(set, 0), terrain: 1 };
  const full = compiledTiles(set, [legacy]);
  assert.equal(full.ruleset.rules[0].terrain, undefined);
  assert(resolveAll(full, grid, offset).tiles.every(v => v === 0));
});
