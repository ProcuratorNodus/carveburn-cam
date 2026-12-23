// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
// Committed, deterministic synthetic inputs for the full-file parity proof.
const fs=require('node:fs'),path=require('node:path');
const {holdingDesign,holdingTools,holdingProfile}=require('./holding-data');
const {rounded}=require('./bowl-data');
const {tabs,rect,cut,design,notch,bridge,circle}=require('./through-review-data');
function legacyInputs() {
  const fixture=name=>JSON.parse(fs.readFileSync(path.join(__dirname,'../fixtures',name)));
  const cases=[];
  function add(name,doc,tools=holdingTools(),profile=holdingProfile()) {
    // Preserve existing compiled geometry; all generated source labels use Ava.
    doc.source.inputs={name:'Ava'};
    cases.push({name,design:doc,tools,profile});
  }
  const acceptedTools=fixture('tools-accept-test.json'),profile=holdingProfile();
  for(const name of ['accept-0.1','accept-arched-0.1','accept-monogram-0.1','accept-ring-0.1','accept-side-0.1'])
    add(name,fixture(name+'.json'),acceptedTools,profile);
  add('accept-curved-0.1',fixture('accept-curved-0.1.json'),fixture('tools-curved-test.json'),profile);
  for(const name of ['refuse-0.2','refuse-bowl-corebox-0.2','refuse-bowl-shallow-0.2',
    'refuse-early-release-0.2','refuse-fill-conflict-0.2','refuse-fill-depth-0.2'])
    add(name,fixture(name+'.json'),acceptedTools,profile);
  // Frozen design documents from the parent's compiled Ava sign comparison.
  // These files are the public interface, with no layout implementation here.
  for(const size of ['4x4','5x5','8x10']) {
    const name='compiled-sign-'+size,synthetic=holdingProfile();
    synthetic.workMm.x=synthetic.workMm.y=500;
    synthetic.jig.originMm=[250,250];
    synthetic.jig.xyWindowMm={minX:-220,maxX:220,minY:-220,maxY:220};
    add(name,fixture('tabs-legacy/'+name+'.json'),fixture('tools-test.json'),synthetic);
  }
  const big=d=>{d.blank.widthMm=d.blank.heightMm=160;return d;};
  add('legacy-circle',big(design([cut('Ava',circle(35),'outside',tabs())])));
  for(const r of [14,7.5]) add('legacy-round-O-'+r,big(design([
    cut('outline',circle(35),'outside',tabs()),cut('counter',circle(r),'inside',tabs())])));
  add('legacy-block-O',big(design([cut('letter',rect(-13,-20,26,40),'outside',tabs(6,2,30)),
    cut('counter',rect(-6,-13,12,26),'inside',tabs(6,2,30))])));
  add('legacy-rectangle',big(design([cut('Ava',rect(-50,-30,100,60),'outside',tabs(6,2,40))])));
  add('legacy-rounded',big(design([cut('Ava',rounded(100,60,3),'outside',tabs(6,2,40))])));
  add('legacy-notch-0',notch(0)); add('legacy-notch-10',notch(10)); add('legacy-bridge',bridge());
  const H={closed:true,points:[[-40,-35],[-15,-35],[-15,-2],[15,-2],[15,-35],[40,-35],
    [40,35],[15,35],[15,2],[-15,2],[-15,35],[-40,35]]};
  add('legacy-serif',big(design([cut('Ava',H,'outside',tabs(6,2,40))])));
  const counter=circle(14);counter.points.reverse();
  add('legacy-ring-one-layer',big(design([cut('Ava',[circle(35),counter],'outside',tabs())])));
  add('legacy-fixture',big(design([cut('Ava',circle(35),'outside',null)],true)));
  add('legacy-bare-refused',big(design([cut('Ava',circle(35),'outside',null)])));
  add('legacy-inside-circle',big(design([cut('Ava',circle(35),'inside',tabs())])));
  for(const small of [false,true]) {
    const d=holdingDesign();
    if(small) {
      d.holding.skinMm=3;d.layers=d.layers.filter(l=>l.id!=='label');
      for(const l of d.layers)if(l.id!=='bowl')l.geometry=[rounded(66,60,10)];
    }
    add(small?'v02_channel_skin_small':'v02_channel_skin',d);
  }
  return cases;
}
module.exports={legacyInputs};
