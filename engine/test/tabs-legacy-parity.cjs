// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
// node tabs-legacy-parity.cjs <revision|tip> <capture-directory> <input-triplets> [baseline-directory]
// Each input directory contains design.json, tools.json and profile.json.
// Base source is read through git, never by changing the worktree or loading
// the browser entrypoints. Compare complete file bytes, without normalisation.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
async function main([revision,out,inputs,baseline]) {
  const repo=path.resolve(__dirname,'../..');
  if(revision!=='tip') {
    const Module=require('node:module'),extension=Module._extensions['.js'];
    Module._extensions['.js']=(mod,file)=>{
      if(!file.startsWith(path.join(repo,'engine/src/')))return extension(mod,file);
      const source=execFileSync('/usr/bin/git',['-C',repo,'show',revision+':'+path.relative(repo,file)],{encoding:'utf8'});
      return mod._compile(source,file);
    };
  }
  const {runDesign}=require('../src/job');
  const {holdingDesign,holdingTools,holdingProfile}=require('./support/holding-data');
  const {rounded}=require('./support/bowl-data');
  fs.mkdirSync(out,{recursive:true});
  const cases=[];
  for(const name of fs.readdirSync(inputs).sort()) {
    const root=path.join(inputs,name);
    if(!fs.existsSync(path.join(root,'design.json')))continue;
    cases.push({name,designPath:path.join(root,'design.json'),toolsPath:path.join(root,'tools.json'),profilePath:path.join(root,'profile.json')});
  }
  for(const small of [false,true]) {
    const d=holdingDesign();
    if(small) { d.holding.skinMm=3;d.layers=d.layers.filter(l=>l.id!=='label');
      for(const l of d.layers)if(l.id!=='bowl')l.geometry=[rounded(66,60,10)]; }
    const name=small?'v02_channel_skin_small':'v02_channel_skin',root=path.join(out,name);
    fs.mkdirSync(root,{recursive:true});
    for(const [file,data] of Object.entries({design:d,tools:holdingTools(),profile:holdingProfile()}))
      fs.writeFileSync(path.join(root,file+'.json'),JSON.stringify(data));
    cases.push({name,designPath:path.join(root,'design.json'),toolsPath:path.join(root,'tools.json'),profilePath:path.join(root,'profile.json')});
  }
  assert.ok(cases.length>=25,'provide at least 25 legacy input triplets');
  const designs=new Set();let files=0,programs=0;
  for(const {name,...args} of cases) {
    const doc=JSON.parse(fs.readFileSync(args.designPath));
    assert.ok(!doc.layers.some(l=>l.tabs?.placement),name);designs.add(JSON.stringify(doc));
    const outDir=path.join(out,name,'out'),result=await runDesign({...args,outDir});
    assert.equal(Object.hasOwn(result,'tabs'),false,name);
    const dir=path.join(outDir,doc.id.slice(0,8));
    if(baseline) {
      const base=path.join(baseline,name,'out',doc.id.slice(0,8));
      assert.deepEqual(fs.readdirSync(dir).sort(),fs.readdirSync(base).sort(),name);
      for(const file of fs.readdirSync(dir)) {
        assert.deepEqual(fs.readFileSync(path.join(dir,file)),fs.readFileSync(path.join(base,file)),name+'/'+file);
        files++; if(file.endsWith('.nc'))programs++;
      }
    }
    console.log((baseline?'BYTE_IDENTICAL':'CAPTURE')+' '+name+' ok='+result.ok);
  }
  assert.ok(designs.size>=25,'need 25 distinct legacy designs');
  const sha=execFileSync('/usr/bin/git',['-C',repo,'rev-parse',revision==='tip'?'HEAD':revision],{encoding:'utf8'}).trim();
  console.log(JSON.stringify({revision,sha,designs:designs.size,files,programs,tabsKey:false}));
}
if(require.main===module && process.argv[2])main(process.argv.slice(2)).catch(e=>{console.error(e);process.exitCode=1;});
