// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
// Capture the existing synthetic legacy corpus at base and compare every
// published file byte at tip, including the complete result.json and programs.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { assertSameBytes } = require('./support/same-output');
const { assertExpectedDifferences } = require('./support/legacy-differences');
async function main([revision, out, baseline]) {
  assert.ok(revision && path.isAbsolute(out), 'revision and absolute output directory required');
  const repo = path.resolve(__dirname,'../..');
  const loaded = new Set();
  if (revision !== 'tip') {
    const Module = require('node:module'), original = Module._extensions['.js'];
    Module._extensions['.js'] = (mod,file) => {
      if (!file.startsWith(path.join(repo,'engine/src/'))) return original(mod,file);
      const source = execFileSync('/usr/bin/git',['-C',repo,'show',revision+':'+path.relative(repo,file)],{encoding:'utf8'});
      loaded.add(path.relative(repo,file));
      mod._compile(source,file);
    };
  }
  const { runDesign } = require('../src/job');
  const { legacyInputs } = require('./support/tabs-legacy-inputs');
  let files = 0, programs = 0;
  const differences = [];
  for (const {name,design,tools,profile} of legacyInputs()) {
    const root = path.join(out,name);
    fs.mkdirSync(root,{recursive:true});
    const args = {outDir:path.join(root,'out')};
    for (const [key,value] of Object.entries({design,tools,profile})) {
      args[key+'Path'] = path.join(root,key+'.json');
      fs.writeFileSync(args[key+'Path'],JSON.stringify(value));
    }
    await runDesign(args);
    const dir = path.join(args.outDir,design.id.slice(0,8));
    if (baseline) {
      const base = path.join(baseline,name,'out',design.id.slice(0,8));
      assert.deepEqual(fs.readdirSync(dir).sort(),fs.readdirSync(base).sort(),name);
      for (const file of fs.readdirSync(dir).sort()) {
        try {
          assertSameBytes(fs.readFileSync(path.join(dir,file)),fs.readFileSync(path.join(base,file)),name+'/'+file);
        } catch (error) {
          if (error.code !== 'ERR_ASSERTION') throw error;
          differences.push(name+'/'+file);
          console.error('DIFFERENCE '+error.message);
        }
        files++; if (file.endsWith('.nc')) programs++;
      }
    }
    console.log((baseline ? (differences.some(f => f.startsWith(name+'/')) ? 'DIFFERENT ' : 'BYTE_IDENTICAL ') : 'CAPTURE ')+name);
  }
  if (revision !== 'tip') {
    assert.ok(loaded.has('engine/src/job.js'), 'base job source must be loaded');
    assert.ok(loaded.has('engine/src/holding.js'), 'base holding source must be loaded');
  }
  console.log(JSON.stringify({revision,files,programs,baseSources:loaded.size,differences}));
  if (baseline) assertExpectedDifferences(differences);
}
if (require.main === module && process.argv[2]) main(process.argv.slice(2)).catch(error => { console.error(error); process.exitCode = 1; });
