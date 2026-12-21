// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const test = require('node:test');
const assert = require('node:assert/strict');
const { linkFloorRows } = require('../src/vcarve');
const point = (x, y, z = -1) => ({ x, y, z });
const pocket = { geometry: [{ closed: true, points: [[0,0],[10,0],[10,10],[0,10]] }] };

test('CB-V4 adjacent floor rows form a serpentine without repeated entries', () => {
  const rows = Array.from({length: 20}, (_, i) => [point(1, 1 + i * .05), point(9, 1 + i * .05)]);
  const linked = linkFloorRows(rows, pocket, .06);
  assert.equal(linked.length, 1, 'one entry for a continuous raster');
  // Every original cutting segment survives, in either direction.
  for (const [a,b] of rows) assert.ok(linked.some(line => line.slice(1).some((q,i) =>
    JSON.stringify([line[i],q]) === JSON.stringify([a,b]) || JSON.stringify([line[i],q]) === JSON.stringify([b,a]))));
  assert.ok(linked.flat().every(p => p.z === -1));
});

test('CB-V4 links never cross an island, a concavity, or a depth transition', () => {
  const hole = { geometry: [...pocket.geometry, {closed: true, points:[[4,2],[4,8],[6,8],[6,2]]}] };
  const rows = [[point(1,5),point(3,5)], [point(7,5),point(9,5)]];
  assert.equal(linkFloorRows(rows, hole, 5).length, 2);
  const concave = {geometry:[{closed:true,points:[[0,0],[10,0],[10,10],[6,10],[6,2],[4,2],[4,10],[0,10]]}]};
  assert.equal(linkFloorRows(rows, concave, 5).length, 2);
  const depths = [rows[0], rows[0].map(p=>({...p,z:-2}))];
  assert.equal(linkFloorRows(depths, pocket, 5).length, 2);
  assert.deepEqual(depths.map(l=>l[0].z), [-1,-2]);
});

test('CB-V4 nearby row ends follow an island boundary instead of retracting', () => {
  const hole = { geometry: [...pocket.geometry, {closed:true,points:[[4,2],[4,8],[6,8],[6,2]]}] };
  const rows = [[point(1,2.05),point(4,2.05)], [point(4.05,2),point(4.05,1)]];
  const linked = linkFloorRows(rows,hole,.06);
  assert.equal(linked.length,1);
  assert.ok(linked[0].some(p=>p.x===4 && p.y===2), 'connector follows the existing corner');
});
