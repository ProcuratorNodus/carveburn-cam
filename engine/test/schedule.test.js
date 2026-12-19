// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const assert = require('node:assert/strict');
const test = require('node:test');

const schedule = layers => require('../src/schedule').schedule(layers);
const pocket = { id: 'name', operation: 'pocket', toolId: 'flat-3.175' };
const cutout = { id: 'cutout', operation: 'profile', toolId: 'flat-3.175', through: true };

test('one bit across stages shares a file, pocket first', () => {
  assert.deepEqual(schedule([cutout, pocket]), [
    { file: 1, toolId: 'flat-3.175', layerIds: ['name', 'cutout'] }
  ]);
});

test('two bits give two files, pocket before cutout', () => {
  assert.deepEqual(schedule([{ ...cutout, toolId: 'flat-6.35' }, pocket]), [
    { file: 1, toolId: 'flat-3.175', layerIds: ['name'] },
    { file: 2, toolId: 'flat-6.35', layerIds: ['cutout'] }
  ]);
});

test('floor, V-carve, cutout return to the flat bit in a new file', () => {
  const v = { id: 'v', operation: 'v-carve', toolId: 'v-60' };
  assert.deepEqual(schedule([cutout, v, { ...pocket, id: 'floor' }]), [
    { file: 1, toolId: 'flat-3.175', layerIds: ['floor'] },
    { file: 2, toolId: 'v-60', layerIds: ['v'] },
    { file: 3, toolId: 'flat-3.175', layerIds: ['cutout'] }
  ]);
});
