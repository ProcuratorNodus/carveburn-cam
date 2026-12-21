// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const assert = require('node:assert/strict');
const test = require('node:test');

const schedule = (layers, version) => require('../src/schedule').schedule(layers, version);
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

test('0.2 satisfies after and floor prerequisites stably and separates stages', () => {
  const layers = [
    { id: 'second', operation: 'pocket', toolId: 'flat', after: ['first'] },
    { id: 'first', operation: 'pocket', toolId: 'flat' },
    { id: 'label', operation: 'v-carve', toolId: 'v', floorLayerId: 'second' },
    { id: 'blind', operation: 'profile', side: 'on', toolId: 'v' }
  ];
  assert.deepEqual(schedule(layers, '0.2').map(f => f.layerIds), [['first', 'second'], ['label'], ['blind']]);
});
test('0.2 refuses unknown, cyclic and stage-conflicting prerequisites', () => {
  for (const layers of [
    [{ id: 'a', operation: 'pocket', after: ['missing'] }],
    [{ id: 'a', operation: 'pocket', after: ['b'] }, { id: 'b', operation: 'pocket', after: ['a'] }],
    [{ id: 'a', operation: 'pocket', after: ['b'] }, { id: 'b', operation: 'engrave' }]
  ]) assert.throws(() => schedule(layers, '0.2'), { code: 'sequence-invalid' });
});
