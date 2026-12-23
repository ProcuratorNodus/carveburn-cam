// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const Clipper = require('../../lib/clipperjs/clipper_unminified');
const { cellOpening } = require('./holding');
const scale = 10000, EPS = 1e-8;
// Q1 A lives here. Q2 A has no engine default: design.js requires the value.
const AUTO_UNSOUND_SEVERITY = 'error';
const CANDIDATE_STEP_MM = 0.25;
const grid = points => points.map(([x,y]) => ({X:Math.round(x*scale),Y:Math.round(y*scale)}));
const mod = (s,L) => (s%L+L)%L;
const distance = (a,b) => Math.hypot(a[0]-b[0],a[1]-b[1]);
function boolean(a,b,type) {
  const c=new Clipper.Clipper(),out=new Clipper.Paths();
  c.AddPaths(a,Clipper.PolyType.ptSubject,true); c.AddPaths(b,Clipper.PolyType.ptClip,true);
  c.Execute(type,out,Clipper.PolyFillType.pftNonZero,Clipper.PolyFillType.pftNonZero); return out;
}
const intersect = (a,b) => boolean(a,b,Clipper.ClipType.ctIntersection);
function grow(paths, mm) {
  const co=new Clipper.ClipperOffset(3,1),out=new Clipper.Paths();
  co.AddPaths(paths,Clipper.JoinType.jtRound,Clipper.EndType.etClosedPolygon); co.Execute(out,mm*scale); return out;
}
function inside(p,paths) {
  const q={X:Math.round(p[0]*scale),Y:Math.round(p[1]*scale)};
  let winding=0;
  for(const path of paths) {
    const hit=Clipper.Clipper.PointInPolygon(q,path);
    if(hit===-1)return true;
    if(hit)winding+=Math.sign(Clipper.Clipper.Area(path));
  }
  return winding!==0;
}
function contour(points) {
  let L=0;
  const edges=points.map((a,i)=>{
    const b=points[(i+1)%points.length],length=distance(a,b),s=L; L+=length;
    return {a,b,s,end:L,length,ux:(b[0]-a[0])/length,uy:(b[1]-a[1])/length};
  });
  const turns=edges.map((e,i)=>{
    const before=edges[(i+edges.length-1)%edges.length];
    return {s:e.s,angle:Math.abs(Math.atan2(before.ux*e.uy-before.uy*e.ux,before.ux*e.ux+before.uy*e.uy))};
  });
  const at=s=>{
    s=mod(s,L); const e=edges.find(e=>e.end>s)??edges.at(-1),u=s-e.s;
    return {point:[e.a[0]+u*e.ux,e.a[1]+u*e.uy],edge:e};
  };
  const turning=(s,half)=>turns.reduce((sum,t)=>sum+(Math.abs(mod(t.s-s+L/2,L)-L/2)<=half+EPS ? t.angle : 0),0);
  // Merge collinear segments, including a run that crosses the first vertex.
  const runs=[];
  for(const e of edges) {
    const previous=runs.at(-1);
    if(previous && turns[edges.indexOf(e)].angle<1e-6)previous.length+=e.length;
    else runs.push({s:e.s,length:e.length});
  }
  if(runs.length>1 && turns[0].angle<1e-6) {
    runs.at(-1).length+=runs[0].length; runs.shift();
  }
  const longest=runs.reduce((a,b)=>b.length>a.length+EPS?b:a);
  return {points,edges,turns,L,at,turning,anchor:mod(longest.s+longest.length/2,L),corners:new Map()};
}
function snap(point, contours) {
  let best;
  for(const [index,c] of contours.entries())for(const e of c.edges) {
    const u=Math.max(0,Math.min(e.length,(point[0]-e.a[0])*e.ux+(point[1]-e.a[1])*e.uy));
    const at=[e.a[0]+u*e.ux,e.a[1]+u*e.uy],d=distance(point,at);
    if(!best || d<best.distance-EPS)best={index,s:mod(e.s+u,c.L),at,distance:d};
  }
  return best;
}
function arcEdges(c,s,width) {
  const start=s-width/2,end=s+width/2,parts=[];
  for(const e of c.edges)for(let k=Math.floor(start/c.L)-1;k<=Math.ceil(end/c.L);k++) {
    const lo=Math.max(start,e.s+k*c.L),hi=Math.min(end,e.end+k*c.L);
    if(hi-lo>EPS)parts.push({e,lo,hi,a:c.at(lo+EPS).point,b:c.at(hi-EPS).point});
  }
  return parts.sort((a,b)=>a.lo-b.lo);
}
// The footprint is W along the outline and spans the kerf. Its square ends
// preserve the requested bridge; growing by the cutter radius determines
// exactly where the tool centre must rise. No arc-length widening retry.
function footprint(c,s,width,D,side) {
  // Compensation is relative to oriented boundaries: a clockwise counter
  // has its kerf on the opposite physical side of a CCW outer contour.
  const cutSide=side==='outside'?-1:side==='inside'?1:0;
  const center=c.at(s).point,a=c.at(s-width/2).point,b=c.at(s+width/2).point;
  const length=distance(a,b),ux=(b[0]-a[0])/length,uy=(b[1]-a[1])/length;
  // Parallel ends retain W across the kerf. Radial ends on an inside curve
  // would taper toward the counter, defeating the existing width proof.
  const arc=arcEdges(c,s,width).flatMap(p=>[p.a,p.b]);
  const sagitta=Math.max(0,...arc.map(p=>Math.abs(-(p[0]-center[0])*uy+(p[1]-center[1])*ux)));
  const lo=(cutSide<0?-D:cutSide>0?0:-D/2)-sagitta-0.001;
  const hi=(cutSide>0?D:cutSide<0?0:D/2)+sagitta+0.001;
  const point=(along,normal)=>[center[0]+ux*along-uy*normal,center[1]+uy*along+ux*normal];
  const polygon=grid([point(-width/2,lo),point(width/2,lo),point(width/2,hi),point(-width/2,hi)]);
  return [Clipper.Clipper.Area(polygon)<0?polygon.reverse():polygon];
}
function context(doc,job,jobs,cutSweep,topology) {
  const {layer,tool}=job,D=tool.diameterMm,W=layer.tabs.widthMm;
  const plane=doc.blank.thicknessMm-layer.tabs.heightMm;
  const other=boolean([...jobs.values()].filter(j=>j!==job).flatMap(j=>cutSweep(j,plane,{strict:true})),[],Clipper.ClipType.ctUnion);
  const opened=topology.cells.map(cell=>({cell,paths:grow(cellOpening(cell.paths,layer.tabs.minPartWidthMm),0.0003)}));
  return {D,W,other,opened,joinReserve:doc.geometryToleranceMm+0.0003};
}
function assess(c,s,ctx,side) {
  const {D,W,other,opened}=ctx;
  const reasons=[];
  if(c.L/4<W+2*D-EPS)reasons.push('short');
  if(other.length && intersect(footprint(c,s,W,D,side),other).length)reasons.push('crossed');
  if(!c.corners.has(D)) {
    const corners=new Set();
    for(let i=0;i<c.turns.length;i++) {
      const cluster=[];let turn=0;
      for(let k=0;k<c.turns.length;k++) {
        const t=c.turns[(i+k)%c.turns.length];
        if(k && mod(t.s-c.turns[i].s,c.L)>D+EPS)break;
        cluster.push(t);turn+=t.angle;
      }
      if(turn>=Math.PI/6-EPS)for(const t of cluster)if(t.angle>EPS)corners.add(t);
    }
    c.corners.set(D,[...corners]);
  }
  const corners=c.corners.get(D);
  if(corners.some(t=>Math.abs(mod(t.s-s+c.L/2,c.L)-c.L/2)<=W/2+D+EPS))reasons.push('corner');
  // Prove the complete join rails inside the opened cells, splitting at all
  // polygon crossings rather than testing only a tab's centre. The rails sit
  // just inside the physical pieces, allowing the document's contour
  // tolerance and three integer-grid quanta for the two round offsets.
  let thin=false;
  const orientation=Math.sign(Clipper.Clipper.Area(grid(c.points)));
  const cutSide=side==='outside'?-1:side==='inside'?1:0;
  for(const {e,a,b} of arcEdges(c,s,W)) {
    const joined=[];
    for(const sign of [-1,1]) {
      const offset=ctx.joinReserve+(cutSide===sign?D:cutSide===0?D/2:0);
      const rail=p=>({x:p[0]-e.uy*sign*offset,y:p[1]+e.ux*sign*offset});
      const u=rail(a),v=rail(b),cell=opened.find(o=>inside([(u.x+v.x)/2,(u.y+v.y)/2],o.paths));
      if(!cell || intervals(u,v,cell.paths).some(p=>!p.raised)){thin=true;break;}
      joined.push(cell.cell);
    }
    if(joined.length===2 && joined[0]===joined[1])thin=true;
    if(thin)break;
  }
  if(thin)reasons.push('thin');
  // Score on a document-derived compensated loop, independently of the
  // worker's traversal. The hard rules above stay on the visible outline.
  if(!c.bitContours) {
    const polygon=grid(c.points);if(Clipper.Clipper.Area(polygon)<0)polygon.reverse();
    const delta=side==='outside'?orientation*D/2:side==='inside'?-orientation*D/2:0;
    c.bitContours=(delta?grow([polygon],delta):[polygon]).map(p=>contour(p.map(q=>[q.X/scale,q.Y/scale])));
  }
  const onBit=snap(c.at(s).point,c.bitContours);
  const turning=onBit?c.bitContours[onBit.index].turning(onBit.s,(W+D)/2):Infinity;
  return {s,at:c.at(s).point,sound:!reasons.length,...(reasons.length?{why:reasons[0]}:{}),reasons,turning};
}
function autoCandidates(c,ctx,side) {
  let N=Math.max(3,Math.ceil(c.L/Math.max(40,8*ctx.D)));
  while(N>2 && c.L/N/2<ctx.W+2*ctx.D)N--;
  const share=c.L/N,candidates=[];
  for(let i=0;i<N;i++) {
    const ideal=c.anchor+i*share,lo=ideal-share/4,hi=ideal+share/4;
    const positions=[lo,ideal,hi];
    // Include turning/corner events as well as a deterministic search grid.
    for(const t of c.turns)for(const delta of [0,ctx.W/2+ctx.D+0.001,(ctx.W+ctx.D)/2+0.001])
      for(const sign of [-1,1]) {
        const p=ideal+mod(t.s+sign*delta-ideal+c.L/2,c.L)-c.L/2;
        if(p>=lo && p<=hi)positions.push(p);
      }
    const count=Math.ceil((hi-lo)/CANDIDATE_STEP_MM);
    for(let k=1;k<count;k++)positions.push(lo+(hi-lo)*k/count);
    let best;
    for(const s of positions) {
      const candidate=assess(c,mod(s,c.L),ctx,side);
      candidate.shift=Math.abs(s-ideal);
      const score=p=>[p.reasons.length,p.turning,p.shift,p.s];
      const a=score(candidate),b=best&&score(best);
      if(!best || a.some((v,i)=>Math.abs(v-b[i])>EPS && a.slice(0,i).every((v,j)=>Math.abs(v-b[j])<=EPS) && v<b[i]))best=candidate;
    }
    candidates.push(best);
  }
  return candidates;
}
function planTabs(doc,jobs,cutSweep,topology,retainingFixture) {
  const tabs=[],plans=new Map(),checks=[];
  const check=(code,message,layer,at,severity='error')=>checks.push({code,severity,message,layer,at});
  for(const declared of doc.layers.filter(l=>l.tabs?.placement)) {
    const job=jobs.get(declared.id); if(!job)continue;
    const layer=job.layer,ctx=context(doc,job,jobs,cutSweep,topology),contours=declared.geometry.map(p=>contour(p.points));
    const fixed=layer.tabs.placement==='fixed',snapped=[];
    if(fixed)for(const point of layer.tabs.at) {
      const p=snap(point,contours);
      if(p.distance>1+EPS)check('field-invalid',`Layer ${layer.id}: fixed tab is more than 1 mm off the outline`,layer.id,point);
      else snapped.push(p);
    }
    if(fixed)for(let i=0;i<snapped.length;i++)for(let k=0;k<i;k++) {
      const a=snapped[i],b=snapped[k];
      const arc=a.index===b.index?Math.min(Math.abs(a.s-b.s),contours[a.index].L-Math.abs(a.s-b.s)):Infinity;
      if(arc<ctx.W+ctx.D-EPS || distance(a.at,b.at)<ctx.W+ctx.D-EPS)
        check('field-invalid',`Layer ${layer.id}: fixed tabs overlap or are less than one bit diameter apart`,layer.id,a.at);
    }
    const selected=[];
    for(const [index,c] of contours.entries()) {
      // A fully swept counter has no enclosed material left to free.
      const polygon=grid(c.points);if(Clipper.Clipper.Area(polygon)<0)polygon.reverse();
      const frees=topology.cells.some(cell=>cell.outerJobs.includes(job) && inside(cell.at,[polygon]));
      const candidates=fixed?snapped.filter(p=>p.index===index).map(p=>assess(c,p.s,ctx,layer.side)):
        frees?autoCandidates(c,ctx,layer.side):[];
      const sound=candidates.filter(p=>p.sound);
      // Report every share's best candidate, including uncut suggestions in
      // successful jobs. Only the maker's fixed choices may cut unsound tabs.
      for(const p of candidates) {
        const at=p.at.map(n=>Math.round(n*scale)/scale);
        tabs.push({layer:layer.id,at,source:fixed?'fixed':'auto',sound:p.sound,...(p.why?{why:p.why}:{})});
        if(fixed || p.sound)selected.push({...p,at,index});
      }
      // Corner/thin/short fixed positions remain the maker's choice, subject
      // to the physical proofs. A bridge crossed by other work cannot survive.
      const surviving=candidates.filter(p=>!p.reasons.includes('crossed'));
      if(frees && !retainingFixture && (fixed?surviving.length<2:sound.length<2)) {
        const best=(fixed?candidates.find(p=>p.reasons.includes('crossed')):candidates.find(p=>!p.sound))??candidates[0];
        const why=fixed && best?.reasons.includes('crossed')?'crossed':best?.why??'short';
        check(fixed?'part-unretained':'tab-place-unsound',`Layer ${layer.id}: fewer than two ${fixed?'surviving':'sound'} tabs (${why}); use smaller tabs, place them by hand, or use a retaining fixture (holding.mode: "fixture")`,
          layer.id,best?.at??c.points[0],fixed?'error':AUTO_UNSOUND_SEVERITY);
      } else if(frees && !fixed && sound.length<candidates.length) {
        const best=candidates.find(p=>!p.sound);
        check('tab-place-unsound',`Layer ${layer.id}: placed ${sound.length} of ${candidates.length} asked tabs (${best.why})${retainingFixture?'; verified fixture retains the part':''}`,
          layer.id,best.at.map(n=>Math.round(n*scale)/scale),'warning');
      }
      if(fixed)for(const p of candidates.filter(p=>!p.sound))
        check('tab-place-unsound',`Layer ${layer.id}: fixed tab is ${p.why}`,layer.id,p.at,'warning');
    }
    plans.set(layer.id,selected.flatMap(p=>grow(footprint(contours[p.index],p.s,ctx.W,ctx.D,layer.side),ctx.D/2+0.0005)));
  }
  return {tabs,plans,checks};
}

// Exact line/polygon intersections split every worker segment. Classification
// at interval midpoints avoids depending on polygon winding or toolpath start.
function intervals(a,b,paths) {
  const dx=b.x-a.x,dy=b.y-a.y,ts=[0,1];
  for(const path of paths)for(let i=0;i<path.length;i++) {
    const p=path[i],q=path[(i+1)%path.length],px=p.X/scale,py=p.Y/scale;
    const ex=(q.X-p.X)/scale,ey=(q.Y-p.Y)/scale,den=dx*ey-dy*ex;
    if(Math.abs(den)<EPS)continue;
    const t=((px-a.x)*ey-(py-a.y)*ex)/den,u=((px-a.x)*dy-(py-a.y)*dx)/den;
    if(t>EPS && t<1-EPS && u>=-EPS && u<=1+EPS)ts.push(t);
  }
  ts.sort((a,b)=>a-b);
  const unique=ts.filter((t,i)=>!i || t-ts[i-1]>EPS);
  return unique.slice(1).map((hi,i)=>({lo:unique[i],hi,raised:inside([a.x+(hi+unique[i])/2*dx,a.y+(hi+unique[i])/2*dy],paths)}));
}
function liftTabs(group,paths,top) {
  group.updateMatrixWorld(true);
  group.traverse(line=>{
    if(line.type!=='Line' || line.geometry.vertices.length<2)return;
    const original=line.geometry.vertices.map(v=>line.localToWorld(v.clone())),parts=[];
    for(let i=1;i<original.length;i++) {
      const a=original[i-1],b=original[i];
      for(const part of intervals(a,b,paths)) {
        const point=t=>a.clone().lerp(b,t);
        parts.push({a:point(part.lo),b:point(part.hi),raised:part.raised});
      }
    }
    // Rotate a closed loop into full-depth travel; even a shallow pass never
    // begins over a footprint. Choose the middle of a clear interval.
    const closed=original[0].distanceTo(original.at(-1))<0.0001;
    if(closed) {
      const index=parts.findIndex(p=>!p.raised && p.a.distanceTo(p.b)>0.001);
      if(index<0)throw Object.assign(new Error('Tabs cover the complete cutter loop'),{code:'part-unretained'});
      const p=parts[index],middle=p.a.clone().lerp(p.b,0.5);
      const ordered=[{...p,a:middle},...parts.slice(index+1),...parts.slice(0,index),{...p,b:middle}];
      parts.splice(0,parts.length,...ordered);
    }
    const vertices=[];
    for(const p of parts) {
      const a=p.a.clone(),b=p.b.clone();
      if(p.raised){a.z=Math.max(a.z,top);b.z=Math.max(b.z,top);}
      if(!vertices.length || vertices.at(-1).distanceTo(a)>EPS)vertices.push(a);
      vertices.push(b);
    }
    line.geometry.vertices=vertices.map(v=>line.worldToLocal(v));
  });
}
module.exports={planTabs,liftTabs};
