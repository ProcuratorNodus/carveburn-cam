// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

// Shared runner and independent oracle for V labels on a bowl floor. The
// oracle never calls the engine's clearance rule: it samples the emitted
// program and the bowl cutter's own profile at every height.
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const h = require('./bowl-data');
const { runDesign } = require('../../src/job');
const { cutterGeometry } = require('../../src/cutters');

const materials = { maple: { feed: 900, plunge: 250, stepdownMm: 1, stepover: 0.4 } };
const vTool = (angleDeg = 90, change = () => {}) => {
  const tool = { id: 'ava-v-' + angleDeg, kind: 'v', diameterMm: 12.7, angleDeg, tipDiameterMm: 0, cutLengthMm: 25, materials,
    model: { id: 'ava-v-' + angleDeg, version: '1', source: 'Synthetic Ava drawing' } };
  change(tool);
  return tool;
};
const r4 = v => Math.round(v * 1e4) / 1e4;
const box = (x, y, w, height) => ({ closed: true, points: [[x, y], [x + w, y], [x + w, y + height], [x, y + height]].map(p => p.map(r4)) });

function labelled(geometry, label, { depthMm = 6, angleDeg = 90, depthLimitMm } = {}) {
  const doc = h.designFor(geometry, { depthMm });
  doc.layers.push({ id: 'label', operation: 'v-carve', tool: { kind: 'v', angleDeg }, startDepthMm: depthMm, floorLayerId: 'bowl',
    ...(depthLimitMm ? { depthLimitMm } : {}), geometry: [].concat(label) });
  return doc;
}

async function run(t, doc, tools = [h.bowlTool(), vTool()]) {
  const root = fs.mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), 'cb-floor-label-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const profile = JSON.parse(fs.readFileSync(path.join(h.fixtures, 'profile-test.json')));
  profile.workMm.x = profile.workMm.y = 500;
  profile.jig.originMm = [250, 250];
  profile.jig.xyWindowMm = { minX: -200, maxX: 200, minY: -200, maxY: 200 };
  for (const [name, value] of Object.entries({ design: doc, tools, profile })) fs.writeFileSync(path.join(root, name + '.json'), JSON.stringify(value));
  const result = await runDesign({ designPath: path.join(root, 'design.json'), toolsPath: path.join(root, 'tools.json'),
    profilePath: path.join(root, 'profile.json'), outDir: path.join(root, 'out') });
  if (!result.ok) {
    const dir = path.join(root, 'out', doc.id.slice(0, 8));
    require('node:assert/strict').ok(!fs.existsSync(dir) || !fs.readdirSync(dir).some(name => name.endsWith('.nc')), 'refusal writes no NC');
  }
  require('./emitted-bowl-oracle').verifyEmittedBowl(result, doc, tools);
  return result;
}

// Cone radius of a V at tool height u above its tip.
const coneRadius = (tool, u) => u < 0 ? 0 : Math.min(tool.diameterMm / 2, u * Math.tan(tool.angleDeg * Math.PI / 360));

// Smallest gap between the cutter and the bowl cavity over every emitted cut
// of the given tool kind (sampled every 0.1 mm along it) and every height from
// the floor plane to the stock top. Cavity at height z above the floor: wall
// distance at least rho - bowlRadius(z). radiusAt(u) is the cutter's radius at
// tool height u; wall distance is exact for the rounded and L-shaped bowls used.
function coneGap(result, bowlTool, startMm, wallGeometry, radiusAt, kind = 'v') {
  const geometry = cutterGeometry(bowlTool), rho = bowlTool.diameterMm / 2;
  let gap = Infinity, samples = 0;
  for (const tp of result.toolpaths) {
    if (result.files[tp.file - 1].tool.kind !== kind) continue;
    let prev;
    for (const move of tp.moves) for (const p of move.points) {
      if (move.kind === 'cut') {
        const a = prev ?? p, n = Math.max(1, Math.ceil(Math.hypot(p[0] - a[0], p[1] - a[1], p[2] - a[2]) / 0.1));
        for (let i = 0; i <= n; i++) {
          const q = a.map((v, k) => v + (p[k] - v) * i / n);
          if (q[2] > -startMm) continue;
          const tip = -q[2] - startMm; // depth of the tip below the floor plane
          const wd = h.wallDistance(wallGeometry, q[0], q[1]);
          for (let z = 0; z <= startMm + 1e-9; z += 0.05) {
            gap = Math.min(gap, wd - (rho - geometry.cuttingRadiusAtHeight(Math.min(z, bowlTool.cornerRadiusMm))) - radiusAt(z + tip));
          }
          samples++;
        }
      }
      prev = p;
    }
  }
  return { gap, samples };
}

module.exports = { vTool, box, labelled, run, coneRadius, coneGap, materials };
