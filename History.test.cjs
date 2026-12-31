// node --test History.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, path) => {
  const { outputText } = ts.transpileModule(fs.readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  module._compile(outputText, path);
};
const d = require('./src/model/document.ts');
const { serializeDocument, deserializeDocument } = require('./src/model/serialize.ts');
const { DocumentSessions } = require('./src/model/history.ts');
const { createTilemap } = require('./src/tiles/tilemap/model.ts');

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
  const map = maps.createSampleMap(set, 7, 0, '地形');
  const layer = map.layers[0];
  assert(layer.cells.includes(7));
  const geo = mapGeometry(map);
  layer.cells[0] = 7;
  assert.equal(describeNeighborhood(map, layer, set, geo, 0, 0), '左上 草  右上 草  左下 草  右下 泥');
  layer.cells[0] = -1;
  assert.equal(describeNeighborhood(map, layer, set, geo, 0, 0), '左上 草  右上 草  左下 草  右下 草');
  assert.throws(() => maps.createSampleMap(set, 7, -1, '空'));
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
