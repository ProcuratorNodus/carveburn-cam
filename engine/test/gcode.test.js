// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { loadLegacy } = require('../src/legacy');
const { pathsToToolpathObject } = require('../src/shapes');

const { generateGcode, toolpathGcode, assembleProgram } = require('../src/gcode');

const repoRoot = path.resolve(__dirname, '../..');
const originalWriter = path.join(repoRoot, 'js/advanced-cam-gcode.js');
const originalGeometry = path.join(repoRoot, 'js/advanced-cam-geometryutils.js');
const basePost = {
  g0: 'G0', g1: 'G1', sCommand: 'S', sScale: 1000, sNewline: false,
  startGcode: 'G90\nG54', endGcode: 'M5', rapidSpeed: 1000,
  hasSpindle: false, ihsGcode: ''
};
const stamp = '2026-12-16';

function originalContext(tp, post) {
  const fields = {
    g0command: post.g0, g1command: post.g1, scommand: post.sCommand,
    scommandscale: post.sScale, scommandnewline: post.sNewline,
    startgcode: post.startGcode, endgcode: post.endGcode, ihsgcode: post.ihsGcode
  };
  const noop = () => {};
  const context = vm.createContext({
    toolpathsInScene: [tp], j: 0, i: 0,
    $(selector) {
      return {
        val() { return fields[selector.slice(1)]; },
        is(query) {
          assert.equal(query, ':checked');
          return fields[selector.slice(1)];
        },
        addClass: noop, removeClass: noop, html: noop, prop: noop, empty: noop
      };
    },
    document: { getElementById: id => ({ value: fields[id] }) },
    localStorage: { getItem: key => key === 'hasSpindle' ? String(post.hasSpindle) : null },
    console: { log: noop, error: noop },
    setTimeout: fn => fn(), parseGcodeInWebWorker: noop,
    date: { yyyymmdd: () => stamp }
  });
  for (const filename of [originalGeometry, originalWriter]) {
    vm.runInContext(fs.readFileSync(filename, 'utf8'), context, { filename });
  }
  return context;
}

function originalGenerate(context, tp, index, sp) {
  return context.generateGcode(index, tp.userData.inflated, sp.feed, sp.plunge,
    sp.spindleRpm, sp.laserPower, sp.rapidSpeed, sp.toolOn, sp.toolOff,
    sp.zClearance, sp.zOffset, sp.plasmaIHS, sp.rampPlunge);
}

async function run(paths, cam) {
  const L = loadLegacy();
  const grp = pathsToToolpathObject(paths, {
    camSpindleRpm: 12000, camLaserPower: 25, camPasses: 3,
    camPlasmaIHS: 'No', tRampPlunge: 'No', visible: true, ...cam
  }, L.THREE);
  return L.runWorker(JSON.stringify(grp.toJSON()), 0);
}

const square = { points: [[0, 0], [10, 0], [10, 10], [0, 10]], closed: true };
const circle = {
  points: Array.from({ length: 180 }, (_, i) => {
    const angle = 2 * Math.PI * i / 180;
    return [50 * Math.cos(angle), 50 * Math.sin(angle)];
  }),
  closed: true
};
const fixtures = [
  {
    name: 'Task 1 square', path: square,
    cam: {
      camOperation: 'CNC: Vector (path outside)', camToolDia: 3.175,
      camZStart: 0, camZStep: 1, camZDepth: 3, camStepover: 0.4,
      camTabWidth: 0, camTabSpace: 0, camTabDepth: 0,
      camDirection: 'Climb', camUnion: 'No', camFeedrate: 1000,
      camPlungerate: 300, camZClearance: 5
    }
  },
  {
    name: 'Task 2 tab circle', path: circle,
    cam: {
      camOperation: 'CNC: Vector (path outside)', camToolDia: 3.175,
      camZDepth: 6, camZStep: 2, camStepover: 40, camUnion: 'Yes',
      camTabDepth: 2, camTabWidth: 6, camTabSpace: 40
    }
  }
];

for (const fixture of fixtures) {
  test(`${fixture.name} matches the original writer`, async t => {
    const tp = await run([fixture.path], fixture.cam);
    assert.ok(tp.userData.inflated);
    for (const hasSpindle of [false, true]) {
      for (const sNewline of [false, true]) {
        await t.test(`hasSpindle=${hasSpindle}, sNewline=${sNewline}`, () => {
          const post = { ...basePost, hasSpindle, sNewline };
          const context = originalContext(tp, post);
          const sp = {
            feed: tp.userData.camFeedrate, plunge: tp.userData.camPlungerate,
            spindleRpm: tp.userData.camSpindleRpm, laserPower: tp.userData.camLaserPower,
            rapidSpeed: post.rapidSpeed, toolOn: '', toolOff: '',
            zClearance: tp.userData.camZClearance, zOffset: false,
            plasmaIHS: tp.userData.camPlasmaIHS, rampPlunge: false
          };
          const expected = originalGenerate(context, tp, 0, sp);
          assert.match(expected, /G1[^\n]* X/); // actual motion, beyond the header
          assert.equal(generateGcode(tp, 0, sp, post), expected);
          context.makeGcodeExec();
          assert.equal(tp.userData.gcode, expected); // CNC ignores camPasses
          assert.equal(toolpathGcode(tp, 0, post), expected);
        });
      }
    }
  });
}

test('assembleProgram preserves original ordering, snippets and whitespace after the new header', () => {
  const parts = ['; operation 0\nG0 Z5\n', '; operation 1\nG0 Z5\n'];
  for (const post of [basePost, { ...basePost, startGcode: '', endGcode: '' }]) {
    const context = originalContext(null, post);
    context.toolpathsInScene = parts.map(gcode => ({ userData: { visible: true, gcode } }));
    const original = context.prepgcodefile();
    const expected = `; GCODE Generated by cb-engine (based on OpenBuilds CAM) ${stamp}`
      + original.slice(original.indexOf('\n'));
    assert.equal(assembleProgram(parts, post, stamp), expected);
  }
});

test('missing or non-finite speeds and post fields have finite defaults', async () => {
  const tp = await run([square], fixtures[0].cam);
  const partialPost = { hasSpindle: true, sScale: NaN, rapidSpeed: Infinity };
  const defaults = generateGcode(tp, 0, {}, partialPost);
  assert.match(defaults, /G1[^\n]* X/);
  assert.doesNotMatch(defaults, /undefined|null|NaN|Infinity/);
  delete tp.userData.camSpindleRpm;
  delete tp.userData.camLaserPower;
  assert.doesNotMatch(toolpathGcode(tp, 0, partialPost), /undefined|null|NaN|Infinity/);
  assert.equal(assembleProgram(['G0 Z5\n'], {}, stamp),
    `; GCODE Generated by cb-engine (based on OpenBuilds CAM) ${stamp}\nG21 ; mm-mode\nG0 Z5\n\n`);
});

test('drill feed and laser repeats match the original makeGcodeExec', async () => {
  const drill = await run([square], {
    camOperation: 'Drill: Peck (Centered)', camZDepth: 2, camZStep: 1,
    camFeedrate: 900, camPlungerate: 250
  });
  const laser = await run([square], {
    camOperation: 'Laser: Vector (no path offset)', camSpotSize: 0.2, camPasses: 3
  });
  for (const [tp, hasSpindle] of [[drill, true], [laser, false]]) {
    const post = { ...basePost, hasSpindle };
    const context = originalContext(tp, post);
    context.makeGcodeExec();
    assert.match(tp.userData.gcode, /G1[^\n]* X/);
    assert.equal(toolpathGcode(tp, 0, post), tp.userData.gcode);
  }
  assert.match(drill.userData.gcode, /G1 F250 X/);
  assert.doesNotMatch(drill.userData.gcode, /F900|; Pass /);
  assert.equal((laser.userData.gcode.match(/; Pass /g) || []).length, 3);
});

test('custom post, index and speed reads preserve output without mutating inputs', async () => {
  const tp = await run([square], fixtures[0].cam);
  const post = Object.freeze({ ...basePost, g0: 'G00', g1: 'G01', sCommand: 'Q',
    sScale: 255.9, sNewline: true, rapidSpeed: 1234 });
  const sp = Object.freeze({
    feed: '912.50', plunge: 275, spindleRpm: 12000, laserPower: 25,
    rapidSpeed: post.rapidSpeed, toolOn: '', toolOff: '', zClearance: 7,
    zOffset: 0.5, plasmaIHS: 'No', rampPlunge: false
  });
  const before = JSON.stringify(tp.toJSON());
  const actual = generateGcode(tp, 2, sp, post);
  const derived = toolpathGcode(tp, 2, post);
  assert.equal(JSON.stringify(tp.toJSON()), before);
  assert.equal(generateGcode(tp, 2, sp, post), actual);
  assert.match(derived, /G00 F1234 X/);
  const context = originalContext(tp, post);
  context.toolpathsInScene = [null, null, tp];
  context.j = 2;
  assert.equal(actual, originalGenerate(context, tp, 2, sp));
  assert.equal(derived, originalGenerate(context, tp, 2, {
    ...sp, feed: tp.userData.camFeedrate, plunge: tp.userData.camPlungerate,
    zClearance: tp.userData.camZClearance, zOffset: false
  }));
});
