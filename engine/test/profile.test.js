// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { loadProfile, loadTools, matchTool, checkProgram } = require('../src/profile');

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

test('spin-up seconds must be non-negative and zero is allowed', (t) => {
  refuses(t, loadProfile, setField(structuredClone(PP), 'spindle.spinUpSec', -2), 'spindle.spinUpSec');
  const zero = setField(structuredClone(PP), 'spindle.spinUpSec', 0);
  assert.deepEqual(loadProfile(writeFixture(t, zero)), zero);
});

for (const raw of ['-2', '-0', '-1e-324', '0', '3']) {
  test(`spin-up seconds checks signed JSON literal ${raw}`, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-spin-up-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'profile.json');
    // Preserve the literal: stringify would erase negative zero and underflow.
    fs.writeFileSync(file, fs.readFileSync(PROGRAM_PATH, 'utf8')
      .replace('"spinUpSec": 3', `"spinUpSec": ${raw}`));
    if (raw.startsWith('-')) {
      assert.throws(() => loadProfile(file), /spindle\.spinUpSec/);
    } else {
      assert.equal(loadProfile(file).spindle.spinUpSec, Number(raw));
    }
  });
}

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

const PRE = 'G21\nG90 G94 G17 G54\n';
const B = { minZ: -3 };

// A program must end with M2 or M30, last. Add one unless the case has its own.
function good(gcode, profile = P) {
  const ended = /\bM(?:2|30)\b/i.test(gcode);
  assert.deepEqual(checkProgram(PRE + gcode + (ended ? '' : 'M30\n'), profile, B), { ok: true, errors: [] });
}

function refusesProgram(gcode, line, profile = P) {
  const result = checkProgram(gcode, profile, B);
  assert.equal(result.ok, false, gcode);
  assert.ok(result.errors.some(error => new RegExp(`^Line ${line}:`, 'i').test(error)),
    `Expected line ${line} in ${JSON.stringify(result.errors)}`);
  assert.ok(result.errors.every(error => /^Line \d+:/i.test(error)));
}

function bad(gcode, line, profile = P) {
  refusesProgram(PRE + gcode, line + 2, profile);
}

test('a clean program passes', () => {
  good('G0 Z5\nG0 X1 Y1\nG1 Z-1 F300\nG1 X5 F1000\nG0 Z5\n');
});

test('refuses motion before G21/G90, and a first move that is not Z up', () => {
  refusesProgram('G0 Z5\nG21\n', 1);
  refusesProgram('G21\nG0 Z5\n', 2);
  refusesProgram('G90\nG0 Z5\n', 2);
  bad('G0 X1 Y1 Z5\n', 1);
  bad('G0 Z2.9\n', 1);
  bad('G0 X0 Z5\n', 1);
});

test('refuses a lateral rapid at stock top, and any rapid below Z 0', () => {
  bad('G0 Z5\nG0 Z0\nG0 X5\n', 3);
  bad('G0 Z5\nG0 Z-0.5\n', 2);
});

test('allows a straight-up rapid from a cut', () => {
  good('G0 Z5\nG0 X1\nG1 Z-1 F300\nG0 Z5\n');
});

test('refuses lateral rapids below clearance at either endpoint', () => {
  bad('G0 Z5\nG0 Z1\nG0 X5 Z5\n', 3);
  bad('G0 Z5\nG0 X5 Z1\n', 2);
  bad('G0 Z5\nG1 Z-2 F300\nG0 Z-1\n', 3);
  good('G0 Z3\nG0 X1 Y1\nG0 Z0\nG0 X1 Y1 Z3\nG0 X2\n');
});

test('refuses Z beyond the ceiling or the file depth, and XY outside the window', () => {
  bad('G0 Z40\n', 1);
  bad('G0 Z5\nG1 Z-3.5 F300\n', 2);
  bad('G0 Z5\nG0 X70\n', 2);
  for (const axis of ['X-61', 'Y-61', 'Y61']) {
    bad(`G0 Z5\nG1 ${axis} F500\n`, 2);
  }
  good('G0 Z15\nG0 X-60 Y60\nG1 Z-3 F750\nG1 X60 Y-60 F2500\nG0 Z3\n');
});

test('refuses a move whose starting endpoint was outside the window or Z bounds', () => {
  bad('G0 Z40\nG0 Z5\n', 2);
  bad('G0 Z5\nG0 X70\nG0 X60\n', 3);
  bad('G0 Z5\nG1 Z-4 F300\nG0 Z5\n', 3);
});

test('refuses a modal plunge over the Z rate, and a G1 with no feed', () => {
  bad('G0 Z5\nG1 X1 F2000\nG1 Z-1\n', 3);
  bad('G0 Z5\nG1 X1\n', 2);
  bad('G0 Z5\nG1 X1 F2000\nZ-1\n', 3);
  bad('G0 Z5\nG1 X1 F2000\nX1 Y0 Z-1\n', 3);
  bad('G0 Z5\nG1\n', 2);
  bad('G0 Z5\nG1 X1 F0\n', 2);
});

test('refuses XY feed over the limit, including an inherited feed', () => {
  bad('G0 Z5\nG1 X1 F2501\n', 2);
  bad('G0 Z5\nF2501\nG1 Y1\n', 3);
  good('G0 Z5\nF2500\nG1 X1\nF750\nZ-3\nG0 Z5\nX2\n');
  good('G0 Z5\nG1 X1 F2500\nX1 Y0 Z5\n');
});

test('tracks modal motion and feed across lines without motion codes', () => {
  good('G0\nZ5\nX1 Y1\nG1 F300\nZ-1\nX5 F1000\nG0 Z5\n');
  bad('G0 Z5\nZ0\nX1\n', 3);
  bad('G0 Z5\nG1 Z-1 F300\nX70\n', 3);
  bad('Z5\n', 1);
});

test('reads compact lowercase words', () => {
  bad('g0z5\ng1x70f500\n', 2);
  good('g0z5\ng0x1y1\n');
  good('g00z+5.\ng01x.5y-.5f500\n');
});

test('strips semicolon and parenthesis comments and preserves original line numbers', () => {
  good('(G91 and ; S18000)g0z5; G20\r\n(g1x99)g0x1(y70)y1\n; G91\n');
  bad('(comment)\n\nG0 Z5\nG1 X70 F500 ; X1\n', 4);
  bad('G0 Z5\n(G20\n', 2);
});

test('refuses a mode change mid-file, inches, tool changes and non-finite numbers', () => {
  for (const word of ['G91', 'G20', 'M6 T2', 'G1 X1e999 F500']) {
    bad(`G0 Z5\n${word}\n`, 2);
  }
});

test('refuses the remaining prohibited commands and unknown words', () => {
  for (const word of ['G92', 'G28', 'G30', 'G53', 'G55', 'G56', 'G57', 'G58', 'G59', 'T2', 'Q1', 'G2', 'M4']) {
    bad(`G0 Z5\n${word}\n`, 2);
  }
  for (const word of ['XInfinity', 'XNaN', `X${'9'.repeat(400)}`, 'X', 'X1.2.3', 'X1!']) {
    bad(`G0 Z5\nG1 ${word} F500\n`, 2);
  }
});

test('refuses conflicting motion words, duplicate coordinates and conflicting spindle commands', () => {
  bad('G0 Z5\nG0 G1 X1 F500\n', 2);
  bad('G0 Z5\nG1 X1 X70 F500\n', 2);
  bad('M3 M5 S18000\nG0 Z5\n', 1, PP);
});

test('sender mode refuses spindle words; program mode needs M3 before a cut', () => {
  bad('G0 Z5\nM3 S18000\n', 2);
  bad('G0 Z5\nG0 X1\nG1 Z-1 F300\n', 3, PP);
  good('M3 S18000\nG4 P3\nG0 Z5\nG0 X1\nG1 Z-1 F300\nG0 Z5\nM5\n', PP);
});

test('refuses M5 or S alone in sender mode, including on a motion line', () => {
  bad('G0 Z5\nM5\n', 2);
  bad('G0 Z5\nS18000\n', 2);
  bad('G0 Z5\nG1 X1 F500 S18000\n', 2);
});

test('program mode requires the configured RPM and an active spindle for each cut', () => {
  bad('M3\nG0 Z5\nG1 Z-1 F300\n', 3, PP);
  bad('M3 S12000\nG0 Z5\nG1 Z-1 F300\n', 3, PP);
  bad('M3 S18000\nG0 Z5\nG1 Z-1 F300\nM5\nX1\n', 5, PP);
  bad('M3 S18000\nG0 Z5\nG1 Z-1 F300\nS0\nX1\n', 5, PP);
  good('S18000\nM3\nG0 Z5\nG1 Z-1 F300\nG0 Z5\nM5\nM30\n', PP);
});

test('a custom-post word passes only when the profile lists it', () => {
  good('G4 P1\nG0 Z5\n');
  bad('M8\nG0 Z5\n', 1);
  const coolant = { ...P, post: { ...P.post, extraWords: ['g4', 'M8', 'M9'] } };
  good('M8\ng4p1\nG0 Z5\nM9\nM2\n', coolant);
  const noExtras = { ...P, post: { ...P.post, extraWords: [] } };
  bad('G4 P1\nG0 Z5\n', 1, noExtras);
  good('M3 S18000\nG4 P3\nG0 Z5\nM5\n', { ...PP, post: noExtras.post });
  bad('G0 Z5\nP1\n', 2);
});

test('refuses missing or negative dwell length and dwell mixed with motion', () => {
  const programs = ['G4', 'G4 P-1', 'G4 P1 X5'];
  const results = programs.map(block => ({
    block, ok: checkProgram(PRE + 'G0 Z5\n' + block + '\nM30\n', P, B).ok
  }));
  assert.deepEqual(results, programs.map(block => ({ block, ok: false })));
  for (const block of programs) bad(`G0 Z5\n${block}\nM30\n`, 2);
});

test('a dwell needs exactly one finite non-negative P and no other words', () => {
  const coolant = { ...P, post: { ...P.post, extraWords: ['G4', 'M8'] } };
  for (const profile of [coolant, PP]) {
    for (const block of [
      'G4', 'G4 P-0.001', 'G4 P1 P2', 'G4 G4 P1', 'G4 P1e999',
      'G4 PInfinity', 'G4 PNaN',
      ...['X5', 'Y5', 'Z5', 'F500', 'S18000', 'G0', 'G1', 'G21', 'M3', 'M8', 'M30']
        .map(word => `G4 P1 ${word}`)
    ]) {
      bad(`G0 Z5\n${block}\nM30\n`, 2, profile);
    }
    bad('G0 Z5\nP1\nM30\n', 2, profile);
  }
});

test('allows zero and positive standalone dwells in either spindle mode', () => {
  for (const profile of [P, PP]) {
    good('G4 P0\nG4 P1\ng04p.5 (seconds) ; dwell\nG0 Z5\n', profile);
  }
});

for (const parameter of ['-1', '-0', '-0.0000', '-0.' + '0'.repeat(323) + '1']) {
  test(`refuses a minus-signed dwell P${parameter} in bodies and snippets`, () => {
    const { assembleProgram } = require('../src/gcode');
    const dwell = `G4 P${parameter}`;
    for (const base of [P, PP]) {
      for (const location of ['body', 'startGcode', 'endGcode']) {
        const profile = structuredClone(base);
        let body = 'G0 Z5\n';
        if (location === 'body') body += dwell + '\n';
        else if (location === 'startGcode') profile.post.startGcode += '\n' + dwell;
        else profile.post.endGcode = dwell + '\n' + profile.post.endGcode;
        const code = assembleProgram([body], profile.post, '2026-12-16');
        const line = code.split('\n').indexOf(dwell) + 1;
        assert.ok(line > 0);
        const result = checkProgram(code, profile, B);
        assert.equal(result.ok, false, `${base.spindle.mode} ${location}: ${dwell}`);
        assert.ok(result.errors.length > 0);
        assert.ok(result.errors.every(error => error.startsWith(`Line ${line}:`)),
          JSON.stringify(result.errors));
      }
    }
  });
}

test('allows unsigned and plus-signed dwell lengths', () => {
  for (const profile of [P, PP]) {
    good('G4 P0\nG4 P+0.5\nG4 P.125\nG4 P3\nG0 Z5\n', profile);
  }
});

test('extra words cannot re-enable expressly prohibited modes or sender spindle words', () => {
  const profile = { ...P, post: { ...P.post, extraWords: ['G91', 'G20', 'M3', 'M5', 'S', 'T'] } };
  for (const word of ['G91', 'G20', 'M3', 'M5', 'S18000', 'T2']) {
    bad(`G0 Z5\n${word}\n`, 2, profile);
  }
});

test('checks the motion in assembled start and end snippets', () => {
  const profile = { ...P, post: { ...P.post, startGcode: 'G90 G94 G17 G54\nG0 X70 Z5', endGcode: 'G0 X80\nM30' } };
  const { assembleProgram } = require('../src/gcode');
  const gcode = assembleProgram(['G0 Z5\nG1 Z-1 F300\nG0 Z5\n'], profile.post, '2026-12-16');
  refusesProgram(gcode, 4, profile);
  refusesProgram(gcode, 9, profile);
});
