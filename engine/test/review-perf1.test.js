// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
// REVIEW-PERF1 R-01 (both readers): partitioning open sweeps moved vertices the web proof measures. These designs
// (o7-reviewer-56's e2e/F0 and e2e/A) must give exactly 747380c's checks.
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path');
const {runHolding}=require('./support/holding-data');
const load=(c,f)=>JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures','review-perf1',c,f),'utf8'));
const cases={
  F0:['Layers ava-a and ava-b: measured web 2.9990 mm at depth 0.0000 mm; minimum 3 mm'],
  A:['Layers ava-a and ava-b: measured web 1.6249 mm at depth 0.0000 mm; minimum 3 mm',
     'Layers ava-a and ava-b: measured web 0.3280 mm at depth 0.0000 mm; minimum 3 mm'],
};
for(const [c,messages] of Object.entries(cases)) test('REVIEW-PERF1 R-01 '+c+' keeps the base web proof',async t=>{
  const {result}=await runHolding(t,load(c,'design.json'),load(c,'tools.json'),load(c,'profile.json'));
  assert.equal(result.ok,false);
  assert.deepEqual(result.checks.map(k=>k.message),messages);
});
