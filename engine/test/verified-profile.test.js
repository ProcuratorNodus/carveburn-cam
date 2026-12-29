// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');
const { assertSameBytes } = require('./support/same-output');
const { loadProfile } = require('../src/profile');
const { runDesign } = require('../src/job');

const fixtures = join(__dirname, 'fixtures');
const sender = join(fixtures, 'profile-test.json');
const library = join(fixtures, 'tools-accept-test.json');
const design = join(fixtures, 'accept-0.1.json');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));

function sandbox(t) {
  const root = fs.mkdtempSync(join(tmpdir(), 'cb-verified-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function write(root, name, data) {
  const file = join(root, name);
  fs.writeFileSync(file, JSON.stringify(data));
  return file;
}

function run(root, profilePath, toolsPath = library, designPath = design) {
  return runDesign({ profilePath, toolsPath, designPath, outDir: join(root, 'out') });
}

function assertRefused(root, result) {
  assert.equal(result.ok, false);
  assert.deepEqual(result.files, []);
  assert.deepEqual(result.toolpaths, []);
  assert.ok(result.layers.every(layer => layer.uses.length === 0));
  assert.deepEqual(fs.readdirSync(join(root, 'out', result.documentId.slice(0, 8))), ['result.json']);
  assert.ok(result.checks.some(c => c.code === 'profile-unverified' && c.severity === 'error' && /unverified/i.test(c.message)));
}

test('profile fixtures explicitly carry verification, ownership and synthetic provenance', () => {
  for (const name of ['profile-test.json', 'profile-program-test.json']) {
    const profile = loadProfile(join(fixtures, name));
    assert.equal(profile.verified, true);
    assert.equal(profile.owner, 'carveburn');
    assert.match(JSON.stringify(profile.sources), /synthetic test fixture/);
  }
});

test('loadProfile requires boolean verified and string owner', t => {
  const root = sandbox(t);
  for (const [field, values] of [['verified', [undefined, null, 'false', 0, 1, [], {}]], ['owner', [undefined, null, false, 123, [], {}]]]) {
    for (const value of values) {
      const profile = { ...read(sender), verified: true, owner: 'carveburn', [field]: value };
      assert.throws(() => loadProfile(write(root, 'invalid.json', profile)), new RegExp(field));
    }
  }
});

test('loadProfile preserves both verification states, maker owners and optional field sources', t => {
  const root = sandbox(t);
  for (const verified of [true, false]) {
    const profile = { ...read(sender), verified, owner: 'maker-ava', sources: {
      'workMm.x': { url: 'https://example.com/spec', date: '2026-12-21' },
      'maxFeed.xy': { measured: 'on the machine', date: '2026-12-21' }
    } };
    assert.deepEqual(loadProfile(write(root, 'profile.json', profile)), profile);
    delete profile.sources;
    assert.deepEqual(loadProfile(write(root, 'profile.json', profile)), profile);
  }
});

test('sources must map fields to a dated URL or measurement note', t => {
  const root = sandbox(t);
  for (const sources of [null, [], 'note', { 'workMm.x': null }, { 'workMm.x': 'note' },
    { 'workMm.x': { url: 123, date: '2026-12-21' } }, { 'workMm.x': { url: 'https://example.com' } },
    { 'workMm.x': { measured: false, date: '2026-12-21' } }, { 'workMm.x': { date: '2026-12-21' } }]) {
    const profile = { ...read(sender), verified: true, owner: 'carveburn', sources };
    assert.throws(() => loadProfile(write(root, 'profile.json', profile)), /sources/);
  }
});

test('unverified profiles retain every normal check and never write a program', async t => {
  const root = sandbox(t);
  const verified = await run(join(root, 'verified'), sender);
  assert.equal(verified.ok, true);
  assert.equal(verified.files.length, 2);
  const unverified = write(root, 'unverified.json', { ...read(sender), verified: false, owner: 'carveburn' });
  const result = await run(join(root, 'unverified'), unverified);
  assertRefused(join(root, 'unverified'), result);
  assert.deepEqual(result.checks.filter(c => c.code !== 'profile-unverified'), verified.checks);
  assert.equal(result.checks.length, verified.checks.length + 1);
});

test('unverified refusal retains generated program safety errors', async t => {
  const root = sandbox(t);
  const slow = read(library);
  for (const tool of slow) tool.materials.maple.feed = 100000;
  const tools = write(root, 'tools.json', slow);
  const verified = await run(join(root, 'verified'), sender, tools);
  assert.ok(verified.checks.some(c => c.code === 'program-unsafe'));
  const profile = write(root, 'unverified.json', { ...read(sender), verified: false, owner: 'carveburn' });
  const result = await run(join(root, 'unverified'), profile, tools);
  assertRefused(join(root, 'unverified'), result);
  assert.deepEqual(result.checks.filter(c => c.code !== 'profile-unverified'), verified.checks);
});

test('unverified refusal retains document validation errors', async t => {
  const root = sandbox(t);
  const profile = write(root, 'unverified.json', { ...read(sender), verified: false, owner: 'carveburn' });
  const result = await run(root, profile, library, join(fixtures, 'refuse-0.2.json'));
  assertRefused(root, result);
  assert.ok(result.checks.some(c => c.code === 'field-invalid'));
});

for (const id of ['sienci-longmill-mk2-30x30', 'foxalien-4040-xe']) {
  test(`${id} remains unverified with explicit placeholders and no published program`, async t => {
    const root = sandbox(t);
    const file = join(__dirname, '../profiles', id + '.json');
    const profile = read(file);
    assert.equal(profile.id, id);
    assert.equal(profile.verified, false);
    assert.equal(profile.owner, 'carveburn');
    // Escalation: shipped profiles cannot load while the existing TODO refusal remains unchanged.
    assert.throws(() => loadProfile(file), /TODO-from-gSender/);
    const result = await run(root, file);
    assertRefused(root, result);
    assert.ok(result.checks.some(c => c.code === 'field-invalid' && /TODO-from-gSender/.test(c.message)));
    if (id.startsWith('sienci')) {
      assert.deepEqual(profile.workMm, { x: 820, y: 868, z: 126 });
      assert.deepEqual(profile.maxFeed, { xy: 4000, z: 3000 });
      assert.equal(profile.controller, 'grblHAL');
      assert.equal(profile.spindle.mode, 'sender');
      for (const axis of ['x', 'y', 'z']) {
        assert.match(profile.sources['workMm.' + axis].url, /LongMill-MK2-48x30-30x30-and-12x30-dimensions\.pdf$/);
        assert.equal(profile.sources['workMm.' + axis].date, '2026-12-21');
      }
      for (const axis of ['xy', 'z']) {
        assert.equal(profile.sources['maxFeed.' + axis].url, 'https://resources.sienci.com/view/lmk2-mk2-specs/');
        assert.equal(profile.sources['maxFeed.' + axis].date, '2026-12-21');
      }
    } else {
      assert.equal(profile.workMm.x, 381);
      assert.equal(profile.workMm.y, 381);
      for (const axis of ['x', 'y']) assert.match(profile.sources['workMm.' + axis].measured, /Joel.*owner/);
      for (const field of [profile.controller, profile.workMm.z, profile.maxFeed.xy, profile.maxFeed.z,
        profile.spindle.mode, profile.post.startGcode, profile.post.endGcode, profile.post.extraWords]) {
        assert.equal(field, 'TODO-from-gSender');
      }
    }
    assert.equal(Object.hasOwn(profile, 'jig'), false);
    assert.equal(Object.hasOwn(profile, 'startSpotMm'), false);
    for (const value of [profile.clearanceMm.aboveStockMm, profile.clearanceMm.ceilingAboveSpoilboardMm, profile.breakthroughMm]) {
      assert.equal(value, 'TODO-from-gSender');
    }
  });
}


test('profile verification, settings and digest use the captured snapshot', async t => {
  const root = sandbox(t);
  const profilePath = write(root, 'snapshot.json', read(sender));
  const captured = fs.readFileSync(profilePath);
  const alternate = read(sender);
  alternate.verified = false;
  alternate.clearanceMm.aboveStockMm = 7;
  const changed = Buffer.from(JSON.stringify(alternate));
  const original = fs.readFileSync;
  let reads = 0;
  t.mock.method(fs, 'readFileSync', function(file, encoding) {
    if (file !== profilePath) return original.apply(this, arguments);
    const bytes = ++reads === 2 ? changed : captured;
    return encoding ? bytes.toString(encoding) : bytes;
  });
  const result = await run(root, profilePath);
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.equal(result.inputs.profileSha256, require('node:crypto').createHash('sha256').update(captured).digest('hex'));
  const firstRapid = result.toolpaths[0].moves.find(m => m.kind === 'rapid');
  assert.equal(firstRapid.points[0][2], JSON.parse(captured).clearanceMm.aboveStockMm);
  assert.equal(reads, 1);
});

test('retry retains profile-unverified and preserves the existing refusal bytes', async t => {
  const root = sandbox(t);
  const profile = write(root, 'unverified.json', { ...read(sender), verified: false });
  const first = await run(root, profile);
  assertRefused(root, first);
  const file = join(root, 'out', first.documentId.slice(0, 8), 'result.json');
  const before = fs.readFileSync(file);
  const retry = await run(root, profile);
  assertRefused(root, retry);
  assert.ok(retry.checks.some(c => c.code === 'destination-exists'));
  assertSameBytes(fs.readFileSync(file), before, 'result.json');
});
