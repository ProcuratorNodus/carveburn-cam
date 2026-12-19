// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { loadProfile, loadTools, matchTool } = require('../src/profile');

const PROFILE_PATH = path.join(__dirname, 'fixtures', 'profile-test.json');
const PROGRAM_PATH = path.join(__dirname, 'fixtures', 'profile-program-test.json');
const TOOLS_PATH = path.join(__dirname, 'fixtures', 'tools-test.json');
const P = require(PROFILE_PATH);
const PP = require(PROGRAM_PATH);
const TOOL_DATA = require(TOOLS_PATH);

function writeFixture(t, data) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-profile-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'input.json');
  // JSON.parse accepts an overflowing number, unlike JSON.stringify(Infinity).
  const json = JSON.stringify(data, (_, value) => value === Infinity ? 'test-overflow' : value)
    .replaceAll('"test-overflow"', '1e999');
  fs.writeFileSync(file, json);
  return file;
}

function setField(data, field, value) {
  const parts = field.split('.');
  const key = parts.pop();
  const parent = parts.reduce((obj, part) => obj[part], data);
  if (value === undefined) delete parent[key];
  else parent[key] = value;
  return data;
}

function refuses(t, loader, data, field) {
  const file = writeFixture(t, data);
  assert.throws(() => loader(file), { message: new RegExp(field.replaceAll('.', '\\.')) });
}

test('loads the sender profile and preserves the synthetic limits and custom post', () => {
  assert.deepEqual(loadProfile(PROFILE_PATH), P);
  assert.deepEqual(P.jig.xyWindowMm, { minX: -60, maxX: 60, minY: -60, maxY: 60 });
  assert.deepEqual(P.clearanceMm, { min: 3, max: 15 });
  assert.deepEqual(P.maxFeed, { xy: 2500, z: 750 });
  assert.deepEqual(P.spindle, { mode: 'sender' });
  assert.deepEqual(P.post.extraWords, ['G4']);
});

test('loads program spindle mode at 18000 RPM with or without a spin-up', (t) => {
  assert.deepEqual(loadProfile(PROGRAM_PATH), PP);
  assert.deepEqual(PP.spindle, { mode: 'program', rpm: 18000, spinUpSec: 3 });
  const noSpinUp = setField(structuredClone(PP), 'spindle.spinUpSec', undefined);
  assert.deepEqual(loadProfile(writeFixture(t, noSpinUp)), noSpinUp);
});

test('loads the other controller and preserves added custom post snippets', (t) => {
  const profile = structuredClone(P);
  profile.controller = 'grbl';
  profile.post = { startGcode: 'G90 G94 G17 G54\nG4 P1', endGcode: 'M9\nM30', extraWords: ['G4', 'M9'] };
  assert.deepEqual(loadProfile(writeFixture(t, profile)), profile);
});

test('refuses a profile with TODO-from-gSender markers and names their fields', (t) => {
  refuses(t, loadProfile, setField(structuredClone(P), 'workMm.x', 'TODO-from-gSender'), 'workMm.x');
  const nested = { ...P, notes: ['value: TODO-from-gSender'] };
  refuses(t, loadProfile, nested, 'notes.0');
  refuses(t, loadProfile, { ...P, 'TODO-from-gSender': true }, 'TODO-from-gSender');
});

const requiredNumbers = [
  'workMm.x', 'workMm.y', 'workMm.z', 'maxFeed.xy', 'maxFeed.z',
  'jig.originMm.0', 'jig.originMm.1',
  'jig.xyWindowMm.minX', 'jig.xyWindowMm.maxX', 'jig.xyWindowMm.minY', 'jig.xyWindowMm.maxY',
  'clearanceMm.min', 'clearanceMm.max', 'breakthroughMm'
];

test('refuses missing required fields and names each field', (t) => {
  const otherRequired = [
    'id', 'controller', 'workMm', 'maxFeed', 'jig', 'jig.originMm', 'jig.xyWindowMm',
    'clearanceMm', 'spindle', 'spindle.mode', 'post', 'post.startGcode', 'post.endGcode', 'post.extraWords'
  ];
  for (const field of [...requiredNumbers, ...otherRequired]) {
    refuses(t, loadProfile, setField(structuredClone(P), field, undefined), field);
  }
  refuses(t, loadProfile, setField(structuredClone(PP), 'spindle.rpm', undefined), 'spindle.rpm');
});

test('refuses non-finite required numbers and names each field', (t) => {
  for (const field of requiredNumbers) {
    refuses(t, loadProfile, setField(structuredClone(P), field, Infinity), field);
  }
  for (const field of ['spindle.rpm', 'spindle.spinUpSec']) {
    refuses(t, loadProfile, setField(structuredClone(PP), field, Infinity), field);
  }
});

test('refuses wrong field types, invalid controller and malformed origins', (t) => {
  for (const [field, value] of [
    ['id', 42], ['controller', 'other'], ['maxFeed.xy', '2500'], ['workMm.z', null],
    ['jig.originMm', [0, 0, 0]], ['post.endGcode', null], ['post.extraWords', 'G4'], ['post.extraWords.0', 4]
  ]) {
    refuses(t, loadProfile, setField(structuredClone(P), field, value), field);
  }
});

test('refuses a start snippet without the required G90 G94 G17 G54 prefix', (t) => {
  for (const start of ['G21 G90 G94 G17 G54', 'G90 G94 G17', 'G90 G94 G17 G540', '']) {
    refuses(t, loadProfile, setField(structuredClone(P), 'post.startGcode', start), 'post.startGcode');
  }
});

test('refuses a spindle mode other than sender or program', (t) => {
  refuses(t, loadProfile, setField(structuredClone(P), 'spindle.mode', 'manual'), 'spindle.mode');
});

test('loads tools and preserves their preference order and fractional stepover', () => {
  const tools = loadTools(TOOLS_PATH);
  assert.deepEqual(tools, TOOL_DATA);
  assert.deepEqual(tools.map(tool => tool.id), ['flat-6.35', 'flat-3.175']);
  assert.ok(tools.every(tool => tool.materials.maple.stepover === 0.4));
});

test('loads all tool kinds and optional V-bit dimensions', (t) => {
  const data = [TOOL_DATA[0], ...['v', 'ball', 'drill'].map(kind => ({
    ...TOOL_DATA[1], id: kind, kind, ...(kind === 'v' ? { angleDeg: 60, tipDiameterMm: 0 } : {})
  }))];
  assert.deepEqual(loadTools(writeFixture(t, data)), data);
});

test('refuses malformed tools and recipes, including non-fractional stepover', (t) => {
  for (const [field, value] of [
    ['0.id', undefined], ['0.kind', 'other'], ['0.diameterMm', Infinity], ['0.cutLengthMm', undefined],
    ['0.angleDeg', Infinity], ['0.tipDiameterMm', null], ['0.materials', []],
    ['0.materials.maple.feed', undefined], ['0.materials.maple.plunge', Infinity],
    ['0.materials.maple.stepdownMm', '2'], ['0.materials.maple.stepover', 40], ['0.materials.maple.stepover', 0]
  ]) {
    refuses(t, loadTools, setField(structuredClone(TOOL_DATA), field, value), field);
  }
});

test('matchTool takes the first flat bit within the limit, with a maple recipe', () => {
  const TOOLS = TOOL_DATA;
  const TOOLS_NO_V = TOOLS;
  assert.equal(matchTool({ kind: 'flat', maxDiameterMm: 3.175 }, TOOLS, 'maple').id, 'flat-3.175');
  assert.equal(matchTool({ kind: 'v', angleDeg: 60 }, TOOLS_NO_V, 'maple'), null);
  assert.equal(matchTool({ kind: 'flat', maxDiameterMm: 3.175 }, TOOLS, 'walnut'), null);
});

test('matchTool honors every stated field, inclusive limits and material recipes', () => {
  const tools = TOOL_DATA;
  const large = tools[0];
  const small = tools[1];
  assert.equal(matchTool({ kind: 'flat' }, tools, 'maple'), large);
  assert.equal(matchTool({ kind: 'flat', diameterMm: 3.175, minDiameterMm: 3.175, maxDiameterMm: 3.175 }, tools, 'maple'), small);
  assert.equal(matchTool({ kind: 'flat', diameterMm: 3.175, minDiameterMm: 4 }, tools, 'maple'), null);
  assert.equal(matchTool({ kind: 'flat', minDiameterMm: 7 }, tools, 'maple'), null);
  assert.equal(matchTool({ kind: 'flat' }, [{ ...large, materials: {} }, small], 'maple'), small);
  assert.equal(matchTool({ kind: 'flat' }, tools, 'toString'), null);
  const v60 = { ...large, kind: 'v', angleDeg: 60 };
  const v90 = { ...large, kind: 'v', angleDeg: 90 };
  assert.equal(matchTool({ kind: 'v', angleDeg: 90 }, [v60, v90], 'maple'), v90);
  assert.equal(matchTool({ kind: 'v', angleDeg: 45 }, [v60, v90], 'maple'), null);
});
