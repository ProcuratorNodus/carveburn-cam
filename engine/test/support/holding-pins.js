// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const record = require('../golden/holding-programs.json');
const { signature, readProgram } = require('./winding');
const hash = text => createHash('sha256').update(text).digest('hex');
function prove(program, base, name) {
  assert.equal(hash(signature(program).join('\n')), base.segmentsSha256, name+' base XYZ segment multiset');
  assert.deepEqual(readProgram(program).plunges, base.plunges, name+' ordered base plunge XY');
  const { laps } = readProgram(program);
  assert.equal(laps.length, base.cw+base.ccw, name+' base lap count');
  if (base.reversed) {
    assert.equal(base.cw, 0, name+' base CCW');
    assert.ok(base.ccw > 0, name+' base has laps');
    assert.ok(laps.every(a => a < 0), name+' now CW');
  }
}
function holdingPins(programs, variant) {
  const rows = record.variants[variant];
  assert.equal(programs.length, rows.length);
  for (const [i, program] of programs.entries()) {
    prove(program, rows[i].base, rows[i].name);
    assert.equal(hash(program), rows[i].sha256, rows[i].name+' recorded bytes');
  }
}
module.exports = { record, prove, holdingPins };
