// 由 Rust 工程集成测试调用，标准输入和输出只传递二进制帧。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, path) => {
  const { outputText } = ts.transpileModule(fs.readFileSync(path, 'utf8'), {
    fileName: path, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  module._compile(outputText, path);
};
const d = require('./src/model/document.ts');
const maps = require('./src/tiles/tilemap/model.ts');
const { serializeDocument, deserializeDocument } = require('./src/model/serialize.ts');

function fixture() {
  const doc = d.createEmptyDocument('森林 + 草地 #1', 256, 256);
  doc.id = 'canvas-1';
  doc.terrainSet.id = 'terrain';
  doc.layers[0].id = 'base';
  doc.layers[0].rgba.set([7, 11, 13, 0]);
  const ref = d.createReferenceLayer(doc, 8);
  ref.id = 'reference';
  for (let i = 0; i < ref.rgba.length; i++) ref.rgba[i] = (i + (i >>> 13)) & 255;
  const group = d.createTileLayer();
  group.id = 'group';
  const t = d.createTileInstance(32, 32, '草', -3, 10);
  t.id = 'grass';
  t.createdAt = 1;
  t.layers[0].id = 'tile-layer';
  t.layers[0].rgba.fill(242);
  t.terrain = { terrainSetId: 'terrain', terrain: 1, peeringBits: { TL: -1, TR: 1 }, probability: 0.25 };
  group.tiles.push(t);
  doc.layers.push(ref, group);
  const map = maps.createTilemap({ name: '地图', width: 64, height: 32, cellWidth: 32, cellHeight: 32, geometry: 'ortho' });
  map.id = 'map';
  const auto = maps.createAutoLayer(map, 'terrain', '自动', -1);
  auto.id = 'auto';
  auto.cells[123] = 1;
  const manual = maps.createManualLayer(map, 'terrain', '手动');
  manual.id = 'manual';
  manual.cells[456] = { tileId: t.id, rot: 2, flipX: true, flipY: false };
  map.layers.push(auto, manual);
  doc.tilemaps.push(map);
  return doc;
}

if (process.argv[2] === 'write') {
  process.stdout.write(serializeDocument(fixture()));
} else {
  const chunks = [];
  process.stdin.on('data', chunk => chunks.push(chunk));
  process.stdin.on('end', () => assert.deepEqual(deserializeDocument(Buffer.concat(chunks)), fixture()));
}
