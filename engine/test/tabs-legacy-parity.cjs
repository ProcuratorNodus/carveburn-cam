// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
// One command, using only committed synthetic inputs:
// node engine/test/tabs-legacy-parity.cjs --verify <capture-directory>
// Low-level: <revision|tip> <capture-directory> [input-triplets] [baseline-directory]
// Base source is read through git, never by changing the worktree or loading
// the browser entrypoints. Compare complete file bytes, except result.json,
// which is compared as parsed data without `placement` and
// `inputs.profileSha256`.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {assertSameOutput}=require('./support/same-output');
const {assertExpectedDifferences}=require('./support/legacy-differences');
// The profile's shape differs across the two runs, so its digest and the new
// placement block are normalized; wall reversal differences are reported below.
function comparable(file) {
  if(path.basename(file)!=='result.json') return fs.readFileSync(file);
  const result=JSON.parse(fs.readFileSync(file));
  delete result.placement;delete result.inputs.profileSha256;
  return result;
}
async function main([revision,out,inputs,baseline]) {
  const repo=path.resolve(__dirname,'../..');
  assert.ok(out,'provide a capture directory');
  fs.mkdirSync(out,{recursive:true});
  if(revision==='--verify') {
    const root=fs.mkdtempSync(path.join(path.resolve(out),'comparison-'));
    const base=path.join(root,'base'),tip=path.join(root,'tip');
    // Separate sequential processes isolate the base module hook and use at
    // most one engine at a time. An empty input argument selects the corpus.
    for(const args of [['a6095fb',base],['tip',tip,'',base]])
      execFileSync(process.execPath,[__filename,...args],{stdio:'inherit',cwd:repo});
    console.log('PARITY_PASS '+root); return;
  }
  const loaded=new Set();
  if(revision!=='tip') {
    const Module=require('node:module'),extension=Module._extensions['.js'];
    Module._extensions['.js']=(mod,file)=>{
      if(!file.startsWith(path.join(repo,'engine/src/')))return extension(mod,file);
      const source=execFileSync('/usr/bin/git',['-C',repo,'show',revision+':'+path.relative(repo,file)],{encoding:'utf8'});
      loaded.add(path.relative(repo,file));
      return mod._compile(source,file);
    };
  }
  const {runDesign}=require('../src/job');
  const {legacyInputs}=require('./support/tabs-legacy-inputs');
  const corpus=legacyInputs();
  // Positive control: a6095fb refuses the later placement field; the current
  // engine accepts it. This proves the comparison really loads base sources.
  const control=structuredClone(corpus.find(c=>c.name==='legacy-rectangle').design);
  control.layers[0].tabs={placement:'auto',widthMm:6,heightMm:2,minPartWidthMm:12.7};
  const controlChecks=require('../src/design').readDesign(JSON.stringify(control)).checks;
  if(revision==='a6095fb') {
    assert.ok(loaded.has('engine/src/job.js'));
    assert.ok(controlChecks.some(c=>c.code==='field-invalid'));
  } else if(revision==='tip') assert.deepEqual(controlChecks,[]);
  console.log('SOURCE_CONTROL '+revision+' placement='+(controlChecks.length?'refused':'accepted'));
  const cases=[];
  if(inputs)for(const name of fs.readdirSync(inputs).sort()) {
    const root=path.join(inputs,name);
    if(!fs.existsSync(path.join(root,'design.json')))continue;
    cases.push({name,designPath:path.join(root,'design.json'),toolsPath:path.join(root,'tools.json'),profilePath:path.join(root,'profile.json')});
  }
  for(const {name,design,tools,profile} of corpus.filter(c=>!inputs || c.name.startsWith('v02_channel_skin'))) {
    const root=path.join(out,name);
    fs.mkdirSync(root,{recursive:true});
    for(const [file,data] of Object.entries({design,tools,profile}))
      fs.writeFileSync(path.join(root,file+'.json'),JSON.stringify(data));
    cases.push({name,designPath:path.join(root,'design.json'),toolsPath:path.join(root,'tools.json'),profilePath:path.join(root,'profile.json')});
  }
  assert.ok(cases.length>=25,'provide at least 25 legacy input triplets');
  const designs=new Set();let files=0,programs=0;
  const differences=[];
  for(const {name,...args} of cases) {
    // The base loader requires a jig, which the tip refuses: give the base run a wide one.
    if(revision!=='tip') {
      const profile=JSON.parse(fs.readFileSync(args.profilePath));
      profile.jig={originMm:[profile.workMm.x/2,profile.workMm.y/2],xyWindowMm:{minX:-220,maxX:220,minY:-220,maxY:220}};
      delete profile.startSpotMm;
      const {aboveStockMm,ceilingAboveSpoilboardMm}=profile.clearanceMm;
      const {thicknessMm}=JSON.parse(fs.readFileSync(args.designPath)).blank;
      profile.clearanceMm={min:aboveStockMm,max:Math.round((ceilingAboveSpoilboardMm-thicknessMm)*1e6)/1e6};
      args.profilePath=path.join(out,name+'.base-profile.json');
      fs.writeFileSync(args.profilePath,JSON.stringify(profile));
    }
    const doc=JSON.parse(fs.readFileSync(args.designPath));
    assert.ok(!doc.layers.some(l=>l.tabs?.placement),name);designs.add(JSON.stringify(doc));
    const outDir=path.join(out,name,'out'),result=await runDesign({...args,outDir});
    assert.equal(Object.hasOwn(result,'tabs'),false,name);
    const dir=path.join(outDir,doc.id.slice(0,8));
    if(baseline) {
      const base=path.join(baseline,name,'out',doc.id.slice(0,8));
      assert.deepEqual(fs.readdirSync(dir).sort(),fs.readdirSync(base).sort(),name);
      for(const file of fs.readdirSync(dir)) {
        try {
          assertSameOutput(comparable(path.join(dir,file)),comparable(path.join(base,file)),name+'/'+file);
        } catch (error) {
          if (error.code !== 'ERR_ASSERTION') throw error;
          differences.push(name+'/'+file);
          console.error('DIFFERENCE '+error.message);
        }
        files++; if(file.endsWith('.nc'))programs++;
      }
    }
    console.log((baseline?(differences.some(f=>f.startsWith(name+'/'))?'DIFFERENT':'BYTE_IDENTICAL'):'CAPTURE')+' '+name+' ok='+result.ok);
  }
  assert.ok(designs.size>=25,'need 25 distinct legacy designs');
  const sha=execFileSync('/usr/bin/git',['-C',repo,'rev-parse',revision==='tip'?'HEAD':revision],{encoding:'utf8'}).trim();
  console.log(JSON.stringify({revision,sha,designs:designs.size,files,programs,tabsKey:false,differences}));
  if(baseline) assertExpectedDifferences(differences);
}
if(require.main===module && process.argv[2])main(process.argv.slice(2)).catch(e=>{console.error(e);process.exitCode=1;});
