// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const assert = require('node:assert/strict');
const { wallDistance } = require('./bowl-data');

// Independent sampled solid-removal oracle. Uses final NC preview coordinates,
// including vertical entries, not the planner, cutter profile or clearance rule.
function segments(result, file) {
  const out = [];
  for (const tp of result.toolpaths.filter(tp => tp.file === file)) {
    let previous;
    for (const move of tp.moves) for (const point of move.points) {
      if (previous && move.kind === 'cut') out.push([previous, point]);
      previous = point;
    }
  }
  return out;
}
function verifyEmittedBowl(result, doc, tools) {
  if (!result.ok) return;
  for (const layer of doc.layers.filter(l => l.floorLayerId)) {
    const parent = doc.layers.find(l => l.id === layer.floorLayerId);
    if (parent.operation !== 'bowl-pocket') continue;
    const index = result.layers.find(l => l.id === parent.id).uses[0].file - 1;
    const bowl = tools.find(t => t.id === result.files[index].tool.id);
    // Several bowls and labels can share a file. Attribute their cuts by
    // their disjoint declared regions, rather than assigning the whole file
    // to every label in it.
    const tracks = segments(result, index + 1).filter(([a,b]) =>
      wallDistance(parent.geometry, a[0], a[1]) >= 0 || wallDistance(parent.geometry, b[0], b[1]) >= 0);
    const floor = Math.min(...tracks.flatMap(([a, b]) => [a[2], b[2]]));
    const R = bowl.cornerRadiusMm, radius = bowl.diameterMm / 2;
    // Spatial buckets avoid scanning distant tracks for each witness.
    const bins = new Map(), cell = 8;
    for (const seg of tracks) {
      const [a, b] = seg;
      assert.ok(a[2] === b[2] || a[0] === b[0] && a[1] === b[1]);
      for (let x = Math.floor((Math.min(a[0], b[0]) - radius) / cell); x <= Math.floor((Math.max(a[0], b[0]) + radius) / cell); x++)
        for (let y = Math.floor((Math.min(a[1], b[1]) - radius) / cell); y <= Math.floor((Math.max(a[1], b[1]) + radius) / cell); y++) {
          const key = x + ',' + y;
          if (!bins.has(key)) bins.set(key, []);
          bins.get(key).push(seg);
        }
    }
    function cleared(x, y, z) {
      if (z > 0) return true;
      for (const [a, b] of bins.get(Math.floor(x / cell) + ',' + Math.floor(y / cell)) ?? []) {
        const low = Math.max(0, z - Math.max(a[2], b[2]));
        const high = Math.min(bowl.cutLengthMm, z - Math.min(a[2], b[2]));
        if (high < low) continue;
        const h = Math.min(R, high), r = radius - R + Math.sqrt(Math.max(0, 2 * R * h - h * h));
        const dx = b[0] - a[0], dy = b[1] - a[1];
        const t = dx || dy ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy))) : 0;
        if (Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy) <= r + 0.001) return true;
      }
      return false;
    }
    const heights = new Set([floor, floor + R / 2, floor + R, 0]);
    for (const [, b] of tracks) for (const delta of [-0.000001, 0.000001]) heights.add(b[2] + bowl.cutLengthMm + delta);
    for (let i = 0; i < result.files.length; i++) {
      const file = result.files[i];
      if (!result.layers.find(l => l.id === layer.id).uses.some(u => u.file === i + 1)) continue;
      const peers = doc.layers.filter(l => l !== layer && l.floorLayerId &&
        result.layers.find(r => r.id === l.id).uses.some(u => u.file === i + 1));
      const tool = tools.find(t => t.id === file.tool.id);
      const slope = tool.kind === 'v' ? Math.tan(tool.angleDeg * Math.PI / 360) : 0;
      for (const [a, b] of segments(result, i + 1)) {
        const n = Math.max(1, Math.ceil(Math.hypot(...b.map((v, k) => v - a[k])) / 1));
        for (let k = 0; k <= n; k++) {
          const q = a.map((v, j) => v + (b[j] - v) * k / n);
          if (q[2] > 0) continue;
          if (wallDistance(layer.geometry,q[0],q[1]) < 0 &&
              peers.some(l => wallDistance(l.geometry,q[0],q[1]) >= 0)) continue;
          for (const z of [...heights, q[2], q[2] + (tool.diameterMm / 2) / slope]) {
            if (z < floor || z > 0 || z < q[2]) continue;
            const u = z - q[2];
            let r = tool.kind === 'v' ? Math.min(tool.diameterMm / 2, u * slope) : tool.diameterMm / 2;
            for (const part of [tool.envelope?.shank, tool.envelope?.holder]) if (part && u >= part.bottomMm && u <= part.topMm) r = Math.max(r, part.diameterMm / 2);
            assert.ok(cleared(q[0], q[1], z), 'uncleared cutter centre');
            for (let theta = 0; theta < 16; theta++) assert.ok(cleared(q[0] + r * Math.cos(theta * Math.PI / 8), q[1] + r * Math.sin(theta * Math.PI / 8), z), `uncleared emitted bowl at ${q}, height ${z}, radius ${r}`);
          }
          if (q[2] <= floor) {
            const r = tool.kind === 'v' ? Math.min(tool.diameterMm / 2, (floor - q[2]) * slope) : tool.diameterMm / 2;
            assert.ok(wallDistance(layer.geometry, q[0], q[1]) >= r - doc.geometryToleranceMm - 0.001, 'below-floor footprint outside label');
          }
        }
      }
    }
  }
}
module.exports = { verifyEmittedBowl };
