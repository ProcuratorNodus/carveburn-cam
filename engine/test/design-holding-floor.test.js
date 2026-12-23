// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const test = require('node:test');
const assert = require('node:assert/strict');
const { readDesign } = require('../src/design');
const { holdingDesign } = require('./support/holding-data');

const read = doc => readDesign(JSON.stringify(doc));
const bare = () => {
  const doc = holdingDesign();
  doc.layers = doc.layers.filter(l => !['bowl', 'label'].includes(l.id));
  return doc;
};
const refusedBeyondStock = (doc, id) => {
  const result = read(doc);
  assert.equal(result.doc, null);
  assert.ok(result.checks.some(c => c.code === 'depth-beyond-stock' && c.layer === id), JSON.stringify(result.checks));
};

test('0.2 channel skin: exactly 1 mm publishes, 0.9999 refuses', () => {
  const doc = bare();
  doc.holding.skinMm = 1;
  assert.deepEqual(read(doc).checks, []);
  doc.holding.skinMm = 0.9999;
  refusedBeyondStock(doc, 'channel');
  doc.holding.skinMm = 0.5;
  refusedBeyondStock(doc, 'channel');
});

test('0.2 roundover radius: equal to stock minus floor publishes, one unit over refuses', () => {
  const doc = bare();
  doc.limits = { minFloorMm: 22.225 };
  assert.deepEqual(read(doc).checks, []);
  doc.limits = { minFloorMm: 22.2251 };
  refusedBeyondStock(doc, 'edge');
  doc.limits = { minFloorMm: 23 };
  refusedBeyondStock(doc, 'edge');
});

test('a floor under 1 mm on thin stock is not called "less than stock"', () => {
  const doc = bare();
  doc.blank.thicknessMm = 0.5;
  doc.limits = { minFloorMm: 0.1 };
  const result = read(doc);
  assert.ok(result.checks.some(c => c.code === 'depth-beyond-stock'));
  assert.ok(!result.checks.some(c => c.code === 'field-invalid' && /less than stock/.test(c.message)), JSON.stringify(result.checks));
});
