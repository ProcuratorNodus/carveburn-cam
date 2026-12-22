// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
// Translated from the REVIEW-HOLD2E reader's raster. Parse the actual NC text;
// no engine geometry, preview moves, clipping or planner is used here.
function segments(programs) {
  const out = [];
  for (const program of programs) {
    let p = [0,0,0], mode;
    for (const line of program.split('\n')) {
      const words = [...line.split(';')[0].matchAll(/([A-Z])\s*(-?\d+(?:\.\d+)?)/g)];
      const q = [...p]; let moved = false;
      for (const [,letter,value] of words) {
        if (letter === 'G' && [0,1].includes(+value)) mode = +value;
        const axis = 'XYZ'.indexOf(letter);
        if (axis >= 0) { q[axis] = +value; moved = true; }
      }
      if (moved && mode === 1) out.push([p,q]);
      p = q;
    }
  }
  return out;
}
function raster(doc, programs, diameterMm = 6.35, step = 0.25) {
  const blank = doc.blank, w = blank.widthMm ?? blank.diameterMm, h = blank.heightMm ?? blank.diameterMm;
  const nx = Math.round(w/step), ny = Math.round(h/step), depth = new Float32Array(nx*ny);
  const x = i => -w/2+(i+0.5)*step, y = j => -h/2+(j+0.5)*step, r = diameterMm/2;
  for (const [a,b] of segments(programs)) {
    // All through profiles here use vertical plunges and constant-Z XY cuts.
    const z = Math.min(a[2],b[2]); if (z >= 0) continue;
    const dx = b[0]-a[0], dy = b[1]-a[1], len = dx*dx+dy*dy;
    const i0 = Math.max(0,Math.floor((Math.min(a[0],b[0])-r+w/2)/step));
    const i1 = Math.min(nx-1,Math.ceil((Math.max(a[0],b[0])+r+w/2)/step));
    const j0 = Math.max(0,Math.floor((Math.min(a[1],b[1])-r+h/2)/step));
    const j1 = Math.min(ny-1,Math.ceil((Math.max(a[1],b[1])+r+h/2)/step));
    for (let j=j0;j<=j1;j++) for (let i=i0;i<=i1;i++) {
      const u = len ? Math.max(0,Math.min(1,((x(i)-a[0])*dx+(y(j)-a[1])*dy)/len)) : 0;
      if ((x(i)-a[0]-u*dx)**2+(y(j)-a[1]-u*dy)**2 <= r*r)
        depth[j*nx+i] = Math.min(depth[j*nx+i],z);
    }
  }
  const labels = new Int32Array(nx*ny), components = [];
  const material = k => depth[k] > -blank.thicknessMm &&
    (blank.shape !== 'circle' || Math.hypot(x(k%nx),y(k/nx|0)) <= w/2);
  for (let k=0;k<labels.length;k++) {
    if (labels[k] || !material(k)) continue;
    const id = components.length+1, pending = [k]; labels[k] = id;
    let count = 0, edge = 0;
    while (pending.length) {
      const p = pending.pop(), i = p%nx, j = p/nx|0; count++;
      if (!i || !j || i === nx-1 || j === ny-1) edge++;
      for (const [a,b] of [[i+1,j],[i-1,j],[i,j+1],[i,j-1]]) {
        if (a<0 || b<0 || a>=nx || b>=ny) continue;
        const q = b*nx+a;
        if (!labels[q] && material(q)) { labels[q] = id; pending.push(q); }
      }
    }
    components.push({id,areaMm2:count*step*step,edgeMm:edge*step});
  }
  return {components,at:(px,py) => labels[Math.floor((py+h/2)/step)*nx+Math.floor((px+w/2)/step)]};
}
module.exports = {segments,raster};
