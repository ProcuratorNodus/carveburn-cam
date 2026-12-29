// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
test('holding byte pins follow one record', () => {
  for (const name of ['execution.test.js', 'writer-precision.test.js']) {
    const source = fs.readFileSync(path.join(__dirname, name), 'utf8');
    assert.match(source, /require\('\.\/support\/holding-pins'\)/, name+' shared record');
    assert.doesNotMatch(source, /[a-f0-9]{64}/, name+' has no private byte pins');
  }
});

test('plunge probe includes descents from clearance and keeps their order', () => {
  const { readProgram } = require('./support/winding');
  const program = 'G0 X1 Y2 Z5\nG1 Z-1\nG1 Z-2\nG0 X3 Y4 Z5\nG1 Z0\nG1 Z-1\n';
  assert.deepEqual(readProgram(program).plunges, [[1,2],[1,2],[3,4],[3,4]]);
});
