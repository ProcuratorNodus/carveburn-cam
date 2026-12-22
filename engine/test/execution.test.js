// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { holdingDesign, holdingTools, holdingProfile, runHolding } = require('./support/holding-data');

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
function design(layers = 1, fill = false) {
  const doc = holdingDesign();
  delete doc.holding;
  doc.layers = doc.layers.slice(0, layers);
  if (fill) doc.fills = [{ id: 'ava-fill', layerId: 'bowl', outerPathIndex: 0,
    kind: 'paint', colour: '#123456', minCarveDepthMm: 0.1 }];
  return doc;
}
async function run(t, doc, profile = holdingProfile()) {
  const value = await runHolding(t, doc, holdingTools(), profile);
  assert.equal(value.result.ok, true, JSON.stringify(value.result.checks));
  t.diagnostic('program bytes ' + JSON.stringify(value.result.files.map((f, i) => [f.name, sha(value.programs[i])])));
  return value;
}
function record({ result, dir }) {
  assert.match(result.inputs.executionSha256 ?? '', /^[a-f0-9]{64}$/);
  const bytes = fs.readFileSync(path.join(dir, 'execution.json'));
  assert.equal(sha(bytes), result.inputs.executionSha256);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'result.json'))).inputs.executionSha256,
    result.inputs.executionSha256);
  return JSON.parse(bytes);
}

test('channel-skin result hashes the resolved fixture and effective web minimum', async t => {
  const value = await run(t, holdingDesign());
  assert.deepEqual(record(value), { fixture: holdingProfile().fixtures[0], minWebMm: 3 });
  // Captured at 41678e9 in RED, before adding execution publication.
  assert.deepEqual(value.programs.map(sha), [
    'f217f09a548e7d79f2a5c035387bab9989e2721c44fc63a3d7a8b12788237154',
    '5cf3446f405c2f4775194ccfa74efa63719f57d4d106395c69b7cc8e6fd9ceff',
    'ee54aa450877cd2f9608d664faab2fe1b3a01c9825e3e54678dd631b5aedbd73',
    'eae001ff63f895f668e1d433879914ad73a7756c63bab68b620ba0b85e16d315',
    'fb193db40a810035e62dc9130df4ff88d5bb2751547f01c915093d087c70d1dc'
  ]);
});
test('fill result hashes the fill policy', async t => {
  const value = await run(t, design(1, true));
  assert.deepEqual(record(value), { fillPolicy: holdingProfile().fillPolicy });
});
test('multi-layer result hashes the effective web minimum', async t => {
  const value = await run(t, design(2));
  assert.deepEqual(record(value), { minWebMm: 3 });
});
test('single layer without holding or fills has no execution digest or file', async t => {
  const value = await run(t, design());
  assert.equal(Object.hasOwn(value.result.inputs, 'executionSha256'), false);
  assert.equal(fs.existsSync(path.join(value.dir, 'execution.json')), false);
});

test('combined execution record has canonical bytes regardless of profile key order', async t => {
  const doc = holdingDesign(), profile = holdingProfile();
  doc.fills = design(1, true).fills;
  const first = await run(t, doc, profile);
  record(first);
  const expected = '{"fillPolicy":{"epoxyMinDepthMm":0.8,"id":"ava-solid@1","paintMinDepthMm":0.3},"fixture":{"id":"synthetic-ava","minSkinMm":2,"retainsAfterRelease":true,"verified":true},"minWebMm":3}';
  assert.equal(fs.readFileSync(path.join(first.dir, 'execution.json'), 'utf8'), expected);
  profile.fixtures[0] = Object.fromEntries(Object.entries(profile.fixtures[0]).reverse());
  profile.fillPolicy = Object.fromEntries(Object.entries(profile.fillPolicy).reverse());
  const second = await run(t, doc, Object.fromEntries(Object.entries(profile).reverse()));
  record(second);
  assert.equal(second.result.inputs.executionSha256, first.result.inputs.executionSha256);
  assert.notEqual(second.result.inputs.profileSha256, first.result.inputs.profileSha256);
  assert.deepEqual(second.programs, first.programs);
});

function precut() {
  const doc = holdingDesign(), edge = doc.layers[3];
  doc.layers = [edge];
  doc.blank = { shape: 'outline', outline: edge.geometry[0], thicknessMm: 25.4, material: 'maple', origin: 'center' };
  doc.holding = { mode: 'precut-jig', fixtureRequirement: 'synthetic-ava', edgeLayerId: 'edge' };
  return doc;
}
test('pre-cut fixture changes affect the digest; unused profile data does not', async t => {
  const doc = precut(), profile = holdingProfile();
  const first = await run(t, doc, profile);
  assert.deepEqual(record(first), { fixture: profile.fixtures[0] });
  for (const [field, value] of [['id', 'synthetic-ava-v2'], ['minSkinMm', 1.875001], ['retainsAfterRelease', false]]) {
    const changedDoc = structuredClone(doc), changedProfile = structuredClone(profile);
    changedProfile.fixtures[0][field] = value;
    if (field === 'id') changedDoc.holding.fixtureRequirement = value;
    const changed = await run(t, changedDoc, changedProfile);
    assert.deepEqual(record(changed), { fixture: changedProfile.fixtures[0] });
    assert.notEqual(changed.result.inputs.executionSha256, first.result.inputs.executionSha256, field);
    assert.deepEqual(changed.programs, first.programs);
  }
  profile.owner = 'Synthetic Ava workshop';
  profile.fixtures.unshift({ id: 'unused-ava', verified: false });
  profile.fillPolicy.paintMinDepthMm = 0.333333;
  profile.minWebMm = 4;
  const unused = await run(t, doc, profile);
  record(unused);
  assert.equal(unused.result.inputs.executionSha256, first.result.inputs.executionSha256);
  assert.notEqual(unused.result.inputs.profileSha256, first.result.inputs.profileSha256);
  assert.deepEqual(unused.programs, first.programs);
});

test('every fill-policy value is retained without writer rounding and changes the digest', async t => {
  const doc = design(1, true), profile = holdingProfile();
  const first = await run(t, doc, profile);
  record(first);
  for (const [field, value] of [['id', 'ava-solid@2'], ['epoxyMinDepthMm', 0.8123456], ['paintMinDepthMm', 0.3123456]]) {
    const changedProfile = structuredClone(profile);
    changedProfile.fillPolicy[field] = value;
    const changed = await run(t, doc, changedProfile);
    assert.deepEqual(record(changed), { fillPolicy: changedProfile.fillPolicy });
    assert.notEqual(changed.result.inputs.executionSha256, first.result.inputs.executionSha256, field);
    assert.deepEqual(changed.programs, first.programs);
  }
});

test('web execution value is the maximum of maker, document and document default', async t => {
  const doc = design(2), profile = holdingProfile();
  profile.minWebMm = 2;
  const first = await run(t, doc, profile);
  assert.deepEqual(record(first), { minWebMm: 3 });
  profile.minWebMm = 2.5;
  const belowDefault = await run(t, doc, profile);
  record(belowDefault);
  assert.equal(belowDefault.result.inputs.executionSha256, first.result.inputs.executionSha256);
  doc.limits = { minWebMm: 4.1234567 };
  const documentMinimum = await run(t, doc, profile);
  assert.deepEqual(record(documentMinimum), { minWebMm: 4.1234567 });
  assert.notEqual(documentMinimum.result.inputs.executionSha256, first.result.inputs.executionSha256);
  profile.minWebMm = 5.1234567;
  const makerMinimum = await run(t, doc, profile);
  assert.deepEqual(record(makerMinimum), { minWebMm: 5.1234567 });
  assert.notEqual(makerMinimum.result.inputs.executionSha256, documentMinimum.result.inputs.executionSha256);
  assert.deepEqual(makerMinimum.programs, first.programs);
});

test('explicit none and finish alone need no execution record', async t => {
  const doc = design();
  doc.fills = [{ id: 'ava-none', layerId: 'bowl', outerPathIndex: 0, kind: 'none' }];
  doc.finish = { id: 'ava-clear@1' };
  const value = await run(t, doc);
  assert.equal(Object.hasOwn(value.result.inputs, 'executionSha256'), false);
  assert.equal(fs.existsSync(path.join(value.dir, 'execution.json')), false);
});

test('unverified fixtures and refused programs publish diagnostics alone', async t => {
  for (const change of [p => { p.fixtures[0].verified = false; }, p => { p.maxFeed.xy = 1; }]) {
    const profile = holdingProfile();
    change(profile);
    const { result, dir } = await runHolding(t, holdingDesign(), holdingTools(), profile);
    assert.equal(result.ok, false);
    assert.equal(Object.hasOwn(result.inputs, 'executionSha256'), false);
    assert.deepEqual(fs.readdirSync(dir), ['result.json']);
  }
});

test('a publication race leaves the winner intact and removes the refused execution digest', async t => {
  t.mock.method(fs, 'renameSync', (source, destination) => {
    fs.mkdirSync(destination);
    fs.writeFileSync(path.join(destination, 'result.json'), '{"winner":true}');
    throw Object.assign(new Error('Competing publication'), { code: 'EEXIST' });
  });
  const { result, dir } = await runHolding(t, design(1, true), holdingTools());
  assert.equal(result.ok, false);
  assert.ok(result.checks.some(c => c.code === 'destination-exists'));
  assert.equal(Object.hasOwn(result.inputs, 'executionSha256'), false);
  assert.deepEqual(fs.readdirSync(path.dirname(dir)), [path.basename(dir)]);
  assert.deepEqual(fs.readdirSync(dir), ['result.json']);
  assert.equal(fs.readFileSync(path.join(dir, 'result.json'), 'utf8'), '{"winner":true}');
});
