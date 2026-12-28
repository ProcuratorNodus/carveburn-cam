// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

// Synthetic Ava bowl cutter, design builder and an independent height-grid
// oracle for bowl-pocket tests. The oracle never calls the planner: the ideal
// surface is analytic (distance to the specified wall), the achieved surface is
// the cutter's own profile from src/cutters.js swept along the emitted moves.
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { cutter } = require('./cutter-data');
const { cutterGeometry } = require('../../src/cutters');
const { runDesign } = require('../../src/job');

const fixtures = path.join(__dirname, '..', 'fixtures');
const D = 12.7, R = 3.175;

function bowlTool(change = () => {}) {
  const tool = cutter('bowl');
  Object.assign(tool, { id: 'ava-bowl-12.7', diameterMm: D, cornerRadiusMm: R, cutLengthMm: 20, usableReachMm: 20,
    shankDiameterMm: 6.35, spindle: { id: 'ava-spindle', colletDiameterMm: 6.35 },
    envelope: { pilot: false, bearing: false, shank: { diameterMm: 6.35, bottomMm: 20, topMm: 30 },
      holder: { diameterMm: 30, bottomMm: 30, topMm: 45 } } });
  Object.assign(tool.materials.maple, { stepdownMm: 3, stepover: 0.45 });
  change(tool);
  return tool;
}

const rounded = (w, h, radius, steps = 24) => {
  const pts = [];
  for (const [cx, cy, a0] of [[w / 2 - radius, h / 2 - radius, 0], [-w / 2 + radius, h / 2 - radius, 90],
    [-w / 2 + radius, -h / 2 + radius, 180], [w / 2 - radius, -h / 2 + radius, 270]]) {
    for (let i = 0; i <= steps; i++) {
      const t = (a0 + 90 * i / steps) * Math.PI / 180;
      pts.push([+(cx + radius * Math.cos(t)).toFixed(4), +(cy + radius * Math.sin(t)).toFixed(4)]);
    }
  }
  return { closed: true, points: pts };
};
const ellipse = (rx, ry, n = 180) => ({ closed: true, points: Array.from({ length: n }, (_, i) => {
  const t = 2 * Math.PI * i / n;
  return [+(rx * Math.cos(t)).toFixed(4), +(ry * Math.sin(t)).toFixed(4)];
}) });
const circle = (radius, n = 180) => ellipse(radius, radius, n);
// Islands are retained material: clockwise.
const island = (x0, y0, x1, y1) => ({ closed: true, points: [[x0, y0], [x0, y1], [x1, y1], [x1, y0]] });

function designFor(geometry, { depthMm = 12.7, tool = { kind: 'bowl', diameterMm: D, cornerRadiusMm: R } } = {}) {
  const doc = JSON.parse(fs.readFileSync(path.join(fixtures, 'accept-0.1.json')));
  doc.version = '0.2';
  doc.blank = { shape: 'rect', widthMm: 119, heightMm: 119, thicknessMm: 25.4, material: 'maple', origin: 'center' };
  doc.geometryToleranceMm = 0.02;
  doc.layers = [{ id: 'bowl', operation: 'bowl-pocket', tool, depthMm, geometry: [].concat(geometry) }];
  return doc;
}

async function runBowl(t, doc, tools = [bowlTool()]) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'cb-bowl-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const designPath = path.join(root, 'design.json'), toolsPath = path.join(root, 'tools.json');
  fs.writeFileSync(designPath, JSON.stringify(doc));
  fs.writeFileSync(toolsPath, JSON.stringify(tools));
  const result = await runDesign({ designPath, toolsPath, profilePath: path.join(fixtures, 'profile-test.json'),
    outDir: path.join(root, 'out') });
  require('./emitted-bowl-oracle').verifyEmittedBowl(result, doc, tools);
  const dir = path.join(root, 'out', doc.id.slice(0, 8));
  return { result, dir, root };
}

// ---- oracle ----
function segmentDistance(x, y, [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
  const u = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2));
  return Math.hypot(x - (ax + u * dx), y - (ay + u * dy));
}
// Signed distance to the specified wall: positive inside the cavity (even-odd
// over all contours, so islands are outside), negative in retained material.
function wallDistance(contours, x, y) {
  let inside = false, best = Infinity;
  for (const { points } of contours) {
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const a = points[j], b = points[i];
      if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
      best = Math.min(best, segmentDistance(x, y, a, b));
    }
  }
  return inside ? best : -best;
}
const idealZ = (s, depth, radius) => s <= 0 ? 0 : -depth + (s >= radius ? 0 : radius - Math.sqrt(radius * radius - (radius - s) ** 2));

function cutGrid(result, tool, bounds, step, profile) {
  const geom = profile ?? cutterGeometry(tool);
  const nx = Math.ceil((bounds.maxX - bounds.minX) / step) + 1, ny = Math.ceil((bounds.maxY - bounds.minY) / step) + 1;
  const z = new Float64Array(nx * ny); // stock top is 0
  const reach = Math.ceil(geom.maxRadiusMm / step);
  const touch = (px, py, pz) => {
    const ci = Math.round((px - bounds.minX) / step), cj = Math.round((py - bounds.minY) / step);
    for (let j = Math.max(0, cj - reach); j <= Math.min(ny - 1, cj + reach); j++) {
      for (let i = Math.max(0, ci - reach); i <= Math.min(nx - 1, ci + reach); i++) {
        const rho = Math.hypot(bounds.minX + i * step - px, bounds.minY + j * step - py);
        if (rho > geom.maxRadiusMm) continue;
        const v = pz + geom.cuttingHeightAtRadius(rho);
        if (v < z[j * nx + i]) z[j * nx + i] = v;
      }
    }
  };
  for (const { moves } of result.toolpaths) {
    let prev = [0, 0, 0];
    for (const { kind, points } of moves) {
      for (const p of points) {
        if (kind === 'cut') {
          const len = Math.hypot(p[0] - prev[0], p[1] - prev[1], p[2] - prev[2]);
          const n = Math.max(1, Math.ceil(len / (step / 2)));
          for (let k = 0; k <= n; k++) touch(prev[0] + (p[0] - prev[0]) * k / n, prev[1] + (p[1] - prev[1]) * k / n, prev[2] + (p[2] - prev[2]) * k / n);
        }
        prev = p;
      }
    }
  }
  return { z, nx, ny, step, ...bounds };
}

// Compare the achieved surface with the analytic bowl. The lateral band
// absorbs the document tolerance and the flattening of curved walls.
function compare(grid, contours, { depth, radius = R, lateral = 0.03, ztol = 0.01 }) {
  const out = { overcut: 0, undercut: 0, worst: null, floorCells: 0, wallCells: 0 };
  for (let j = 0; j < grid.ny; j++) {
    for (let i = 0; i < grid.nx; i++) {
      const x = grid.minX + i * grid.step, y = grid.minY + j * grid.step;
      const s = wallDistance(contours, x, y), got = grid.z[j * grid.nx + i];
      const over = idealZ(s + lateral, depth, radius) - ztol - got;  // deeper than the wall allows
      const under = got - (idealZ(s - lateral, depth, radius) + ztol); // material left in the bowl
      if (s >= radius + lateral) out.floorCells++;
      if (s > 0 && s < radius) out.wallCells++;
      if (over > out.overcut) { out.overcut = over; out.worst = { x, y, s, got, kind: 'over' }; }
      if (under > out.undercut) { out.undercut = under; out.worst = { x, y, s, got, kind: 'under' }; }
    }
  }
  return out;
}

function boundsOf(contours, margin = 2) {
  const xs = contours.flatMap(c => c.points.map(p => p[0])), ys = contours.flatMap(c => c.points.map(p => p[1]));
  return { minX: Math.min(...xs) - margin, maxX: Math.max(...xs) + margin, minY: Math.min(...ys) - margin, maxY: Math.max(...ys) + margin };
}

module.exports = { D, R, bowlTool, rounded, ellipse, circle, island, designFor, runBowl, wallDistance, idealZ,
  cutGrid, compare, boundsOf, fixtures };

// Achieved height at given points: the same sweep as cutGrid, evaluated only
// where asked (exact distance on level moves, sampled on sloped ones).
function probe(result, profile, points) {
  const best = points.map(() => 0);
  const eval1 = (px, py, pz) => points.forEach(([x, y], k) => {
    const rho = Math.hypot(x - px, y - py);
    if (rho <= profile.maxRadiusMm) best[k] = Math.min(best[k], pz + profile.cuttingHeightAtRadius(rho));
  });
  for (const { moves } of result.toolpaths) {
    let prev = [0, 0, 0];
    for (const { kind, points: pts } of moves) {
      for (const p of pts) {
        if (kind === 'cut') {
          if (Math.abs(p[2] - prev[2]) < 1e-9) {
            points.forEach(([x, y], k) => {
              const rho = segmentDistance(x, y, prev, p);
              if (rho <= profile.maxRadiusMm) best[k] = Math.min(best[k], p[2] + profile.cuttingHeightAtRadius(rho));
            });
          } else {
            const n = Math.ceil(Math.hypot(p[0] - prev[0], p[1] - prev[1], p[2] - prev[2]) / 0.05);
            for (let q = 0; q <= n; q++) eval1(prev[0] + (p[0] - prev[0]) * q / n, prev[1] + (p[1] - prev[1]) * q / n, prev[2] + (p[2] - prev[2]) * q / n);
          }
        }
        prev = p;
      }
    }
  }
  return best;
}

const flatProfile = radius => ({ maxRadiusMm: radius, cuttingHeightAtRadius: () => 0 });

// A hand-written mirror of the shop's strict 0.2 result schema (shop
// src/lib/design/result.ts at 1c8198c), so engine tests need no shop import.
function resultV02Problems(r) {
  const bad = [];
  const keys = (o, allowed, label, required = allowed) => {
    for (const k of Object.keys(o)) if (!allowed.includes(k)) bad.push(`${label}: unexpected ${k}`);
    for (const k of required) if (!(k in o)) bad.push(`${label}: missing ${k}`);
  };
  const sha = s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
  keys(r, ['format', 'version', 'documentId', 'profileId', 'engine', 'inputs', 'ok', 'checks', 'layers', 'files', 'toolpaths', 'estimateMin', 'production', 'holding', 'placement'],
    'result', ['format', 'version', 'documentId', 'profileId', 'engine', 'inputs', 'ok', 'checks', 'layers', 'files', 'toolpaths', 'estimateMin', 'production']);
  if (r.format !== 'carveburn.result' || r.version !== '0.2') bad.push('format/version');
  keys(r.inputs ?? {}, ['documentSha256', 'profileSha256', 'toolsSha256', 'executionSha256'], 'inputs', ['documentSha256', 'profileSha256', 'toolsSha256']);
  for (const k of ['documentSha256', 'profileSha256', 'toolsSha256']) if (!sha(r.inputs?.[k])) bad.push('inputs.' + k);
  for (const c of r.checks) keys(c, ['code', 'severity', 'layer', 'at', 'message'], 'check', ['code', 'severity', 'message']);
  for (const l of r.layers) {
    keys(l, ['id', 'uses', 'limitMm', 'limitedBy', 'startDepthMm', 'flatFloor'], 'layer ' + l.id, ['id', 'uses']);
    for (const u of l.uses) keys(u, ['file', 'toolId', 'role'], 'use', ['file', 'toolId', 'role']);
    for (const p of l.flatFloor ?? []) {
      keys(p, ['closed', 'points'], 'flatFloor path');
      if (p.closed !== true || p.points.length < 3) bad.push('flatFloor path shape');
      p.points.forEach((q, i) => { const n = p.points[(i + 1) % p.points.length]; if (q[0] === n[0] && q[1] === n[1]) bad.push('flatFloor repeated point'); });
    }
  }
  const stages = ['clear', 'carve', 'blind', 'channel', 'edge', 'release'];
  const seen = new Set();
  let previous = -1;
  for (const f of r.files) {
    keys(f, ['name', 'tool', 'stage', 'dependsOn', 'estimateMin', 'sha256'], 'file');
    if (!sha(f.sha256)) bad.push('file.sha256');
    const t = f.tool ?? {};
    keys(t, t.kind === 'bowl' ? ['id', 'kind', 'diameterMm', 'model', 'cornerRadiusMm'] : ['id', 'kind', 'diameterMm', 'model'], 'tool');
    keys(t.model ?? {}, ['id', 'version'], 'tool.model');
    const index = stages.indexOf(f.stage);
    if (index < 0 || index < previous || seen.has(f.name) || f.dependsOn.some(d => !seen.has(d))) bad.push('sequence ' + f.name);
    seen.add(f.name); previous = index;
  }
  keys(r.production ?? {}, ['fills', 'finish'], 'production', ['fills']);
  if (r.ok !== ('placement' in r)) bad.push('placement is present exactly on a published job');
  if (r.placement) {
    keys(r.placement, ['footprintMm', 'startRangeMm', 'startSpotFits'], 'placement', ['footprintMm', 'startRangeMm']);
    keys(r.placement.footprintMm ?? {}, ['minX', 'maxX', 'minY', 'maxY'], 'placement.footprintMm');
    keys(r.placement.startRangeMm ?? {}, ['x', 'y'], 'placement.startRangeMm');
  }
  if (r.ok === r.checks.some(c => c.severity === 'error')) bad.push('ok vs errors');
  return bad;
}

Object.assign(module.exports, { probe, flatProfile, resultV02Problems });
