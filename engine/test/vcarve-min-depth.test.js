// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const assert = require('node:assert/strict');
const test = require('node:test');
const { vCarveJob } = require('../src/vcarve');

const options = { angleDeg: 60, bitDiameterMm: 12.7, tipDiameterMm: 0,
  cutLengthMm: 25, depthLimitMm: 3, stockThicknessMm: 50.8, minFloorMm: 3,
  passDepthMm: 1, flatToolDiameterMm: 6.35 };
const stroke = [{ closed: true, points: [[0, 0], [2, 0], [2, 20], [0, 20]] }];
const MIN = '0.0001';

test('vCarveJob accepts a V limit of exactly the writer minimum', () => {
  assert.doesNotThrow(() => vCarveJob(stroke, { ...options, depthLimitMm: 0.0001 }));
});

test('vCarveJob refuses a V limit one grid unit below the minimum, in words', () => {
  assert.throws(() => vCarveJob(stroke, { ...options, depthLimitMm: 0.00009 }),
    e => e.message.includes(`at least ${MIN} mm`));
});

test('vCarveJob accepts a pass depth at the minimum and refuses one below it, in words', () => {
  assert.doesNotThrow(() => vCarveJob(stroke, { ...options, depthLimitMm: 0.0001, passDepthMm: 0.0001 }));
  assert.throws(() => vCarveJob(stroke, { ...options, passDepthMm: 0.00009 }),
    e => e.message.includes(`at least ${MIN} mm`));
});
