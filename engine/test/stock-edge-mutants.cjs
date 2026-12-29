// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
// Preload for the stock-edge regression tests. Mutation stays in memory;
// production source and goldens are never rewritten.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const Module = require('node:module');
const target = path.resolve(__dirname,'../src/holding.js');
const original = Module._extensions['.js'];
const mutant = process.env.STOCK_EDGE_MUTANT;
const mutations = {
  'strict-tolerance': ['distance(p) > 1 || distance(q) > 1',
    'distance(p) > 0 || distance(q) > 0'],
  'open-perimeter': ['const perimeter = [...blank[0],blank[0][0]];',
    'const perimeter = [...blank[0]];'],
  'largest-touching': ['cells.find(cell => contact(cell) > halfEdge',
    '[...cells].sort((a,b) => b.areaMm2-a.areaMm2).find(cell => contact(cell) > 0'],
  'no-half': ['contact(cell) > halfEdge','contact(cell) > 0'],
  'own-outline': ['contact(cell) > halfEdge','contact(cell) > length(cell.paths.map(p => [...p,p[0]]))/2']
};
// Only as a --require preload with STOCK_EDGE_MUTANT set; the engine gate's
// test discovery also loads this file, which must then do nothing.
if (mutant !== undefined) {
  assert.ok(mutations[mutant],'set STOCK_EDGE_MUTANT to a named stock mutant');
  Module._extensions['.js'] = (mod,file) => {
    if (file !== target) return original(mod,file);
    const source = fs.readFileSync(file,'utf8'), [before,after] = mutations[mutant];
    assert.equal(source.split(before).length,2,'mutation target must exist exactly once');
    mod._compile(source.replace(before,after),file);
  };
}
