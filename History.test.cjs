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
