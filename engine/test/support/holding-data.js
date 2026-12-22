// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { runDesign } = require('../../src/job');
const { bowlTool, rounded, designFor, fixtures } = require('./bowl-data');
const { cutter } = require('./cutter-data');

function holdingDesign() {
  const doc = designFor(rounded(32, 32, 8), { depthMm: 8 });
  doc.blank.widthMm = doc.blank.heightMm = 110;
  const geometry = [rounded(80, 80, 8)];
  doc.holding = { mode: 'channel-skin', fixtureRequirement: 'synthetic-ava', skinMm: 2,
    channelLayerId: 'channel', edgeLayerId: 'edge', releaseLayerId: 'release' };
  doc.layers.push(
    { id: 'label', operation: 'v-carve', tool: { kind: 'v', angleDeg: 90 }, startDepthMm: 8,
      floorLayerId: 'bowl', depthLimitMm: 1, geometry: [{ closed: true, points: [[-1,-3],[1,-3],[1,3],[-1,3]] }] },
    { id: 'channel', operation: 'perimeter-channel', tool: { kind: 'flat', diameterMm: 6.35 }, widthMm: 8, geometry },
    { id: 'edge', operation: 'edge-roundover', retainedSide: 'inside',
      tool: { kind: 'roundover', radiusMm: 3.175, tipDiameterMm: 0, datum: { kind: 'radius-bottom', tipBelowDatumMm: 0 } }, geometry },
    { id: 'release', operation: 'profile', side: 'outside', through: true, tool: { kind: 'flat', diameterMm: 6.35 }, geometry });
  // Independent wire contours: mutations to a reference must affect only it.
  doc.layers.forEach(l => { l.geometry = structuredClone(l.geometry); });
  return doc;
}
function holdingTools() {
  const round = cutter('roundover');
  Object.assign(round, holdingDesign().layers[3].tool);
  return [bowlTool(), round,
    { id: 'ava-flat', kind: 'flat', diameterMm: 6.35, cutLengthMm: 30,
      model: { id: 'ava-flat', version: '1', source: 'Synthetic Ava' },
      materials: { maple: { feed: 500, plunge: 100, stepdownMm: 4, stepover: 0.4 } } },
    { id: 'ava-v', kind: 'v', diameterMm: 6, angleDeg: 90, tipDiameterMm: 0, cutLengthMm: 20,
      model: { id: 'ava-v', version: '1', source: 'Synthetic Ava' },
      materials: { maple: { feed: 500, plunge: 100, stepdownMm: 1, stepover: 0.2 } } }];
}
const holdingProfile = () => JSON.parse(fs.readFileSync(path.join(fixtures, 'profile-test.json')));
async function runHolding(t, doc = holdingDesign(), tools = holdingTools(), profile = holdingProfile()) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'cb-holding-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (name, value) => { const p = path.join(root, name); fs.writeFileSync(p, JSON.stringify(value)); return p; };
  const result = await runDesign({ designPath: write('design.json', doc), toolsPath: write('tools.json', tools),
    profilePath: write('profile.json', profile), outDir: path.join(root, 'out') });
  require('./emitted-bowl-oracle').verifyEmittedBowl(result, doc, tools);
  const dir = path.join(root, 'out', doc.id.slice(0,8));
  return { result, dir, programs: result.files.map(f => fs.readFileSync(path.join(dir, f.name), 'utf8')) };
}
module.exports = { holdingDesign, holdingTools, holdingProfile, runHolding };
