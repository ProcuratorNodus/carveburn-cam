// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
// Frozen 5d858fa floor erosion and coverage proof. Function bodies are
// verbatim; stockFloor wraps the one floor expression from vCarveJob.

const Clipper = require('../../../lib/clipperjs/clipper_unminified');

const scale = 10000;
const toGrid = paths => paths.map(path => path.points.map(([x, y]) => ({ X: Math.round(x * scale), Y: Math.round(y * scale) })));

function offset(paths, delta, end = Clipper.EndType.etClosedPolygon) {
  const co = new Clipper.ClipperOffset(3, 1);
  co.AddPaths(paths, Clipper.JoinType.jtRound, end);
  const result = new Clipper.Paths();
  co.Execute(result, delta * scale);
  return result;
}

function medialCovers(rings, lines, tan, gap = 0.02, witness) {
  const segs = [], cells = new Map();
  const cellKey = (x,y) => `${Math.floor(x)},${Math.floor(y)}`;
  for (const line of lines) for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], r = Math.max(-a.z, -b.z, 0) * tan;
    const s = { a,b, x0:Math.min(a.x,b.x)-r-gap, x1:Math.max(a.x,b.x)+r+gap,
      y0:Math.min(a.y,b.y)-r-gap, y1:Math.max(a.y,b.y)+r+gap };
    segs.push(s);
    for(let x=Math.floor(s.x0);x<=Math.floor(s.x1);x++) for(let y=Math.floor(s.y0);y<=Math.floor(s.y1);y++) {
      const k=cellKey(x,y); if(!cells.has(k)) cells.set(k,[]); cells.get(k).push(s);
    }
  }
  function distance(x,y,candidates) {
    let best=Infinity;
    for(const {a,b} of candidates) {
      const f=t=>Math.hypot(a.x+(b.x-a.x)*t-x,a.y+(b.y-a.y)*t-y)+(a.z+(b.z-a.z)*t)*tan;
      let lo=0,hi=1;
      for(let k=0;k<40;k++) {
        const l=(2*lo+hi)/3,r=(lo+2*hi)/3;
        if(f(l)<f(r)) hi=r; else lo=l;
      }
      best=Math.min(best,f(0),f(1),f((lo+hi)/2));
    }
    return best;
  }
  let worst={gapMm:-Infinity,at:null}, ok=true;
  function interval(u,v,level=0) {
    const x=(u[0]+v[0])/2,y=(u[1]+v[1])/2;
    let d=distance(x,y,cells.get(cellKey(x,y)) || []);
    if(d>gap && witness) d=distance(x,y,segs);
    if(d>worst.gapMm) worst={gapMm:d,at:[x,y]};
    const half=Math.hypot(v[0]-u[0],v[1]-u[1])/2;
    if(d+half<=gap) return true;
    if(d>gap || level>=20) return false;
    const m=[x,y];
    const left=interval(u,m,level+1),right=interval(m,v,level+1);
    return left && right;
  }
  for(const pts of rings) for(let i=0;i<pts.length;i++) {
    const u=pts[i],v=pts[(i+1)%pts.length];
    const n=Math.max(1,Math.ceil(Math.hypot(v[0]-u[0],v[1]-u[1])/.1));
    for(let k=0;k<n;k++) {
      const a=[u[0]+(v[0]-u[0])*k/n,u[1]+(v[1]-u[1])*k/n];
      const b=[u[0]+(v[0]-u[0])*(k+1)/n,u[1]+(v[1]-u[1])*(k+1)/n];
      if(!interval(a,b)) { ok=false; if(!witness) return false; }
    }
  }
  if(witness) Object.assign(witness,worst);
  return ok;
}

const stockFloor = (outlines, radius) => offset(toGrid(outlines), -radius);

module.exports = { stockFloor, medialCovers };
