// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
// Independent emitted-program probe. Modal XYZ and IJ arcs, including full circles.
function readProgram(program) {
  let p = [0,0,0], motion = 0;
  const segments = [], laps = [], pending = [], plunges = [], entries = [];
  const key = p => p.slice(0,2).map(n => n.toFixed(6)).join(',');
  for (const line of program.split('\n')) {
    const code = line.replace(/;.*/, '').replace(/\([^)]*\)/g, '');
    const words = Object.fromEntries([...code.matchAll(/([A-Z])\s*(-?\d+(?:\.\d*)?)/g)].map(m => [m[1],+m[2]]));
    if (words.G !== undefined) motion = words.G;
    if (![0,1,2,3].includes(motion) || !/[XYZIJ]/.test(code)) continue;
    const q = ['X','Y','Z'].map((a,i) => words[a] ?? p[i]);
    if (motion === 1 && q[2] < p[2] && q[0] === p[0] && q[1] === p[1])
      plunges.push(q.slice(0,2).map(n => (+n.toFixed(3)) || 0));
    // Entry from stock top/clearance, excluding descents off a raised tab.
    if (motion === 1 && p[2] >= 0 && q[2] < 0 && q[0] === p[0] && q[1] === p[1])
      entries.push(q.slice(0,2).map(n => (+n.toFixed(3)) || 0));
    if (motion === 0 || Math.max(p[2],q[2]) > 0) pending.length = 0;
    else {
      const points = [];
      if (motion === 2 || motion === 3) {
        const c = [p[0]+(words.I??0), p[1]+(words.J??0)];
        const r = Math.hypot(p[0]-c[0],p[1]-c[1]);
        const a = Math.atan2(p[1]-c[1],p[0]-c[0]);
        let sweep = Math.atan2(q[1]-c[1],q[0]-c[0])-a;
        if (motion === 2) { while (sweep >= -1e-12) sweep -= 2*Math.PI; }
        else { while (sweep <= 1e-12) sweep += 2*Math.PI; }
        const n = Math.ceil(Math.abs(sweep)/(Math.PI/180));
        for (let i=1;i<n;i++) points.push([c[0]+r*Math.cos(a+sweep*i/n),c[1]+r*Math.sin(a+sweep*i/n),p[2]+(q[2]-p[2])*i/n]);
      }
      points.push(q);
      let prev = p;
      for (const next of points) {
        segments.push([prev,next]);
        if (key(prev) !== key(next)) {
          if (!pending.length) pending.push(prev);
          const at = pending.findIndex(v => key(v) === key(next));
          pending.push(next);
          if (at >= 0) {
            const loop = pending.slice(at);
            const area = loop.slice(1).reduce((s,b,i) => s+loop[i][0]*b[1]-b[0]*loop[i][1],0)/2;
            if (Math.abs(area)>1e-8) laps.push(area);
            pending.splice(at+1);
          }
        }
        prev = next;
      }
    }
    p = q;
  }
  return { laps, segments, plunges, entries };
}
function signature(program) {
  const { segments } = readProgram(program);
  const point = p => p.map(n => (+n.toFixed(3)) || 0).join(',');
  return segments.map(s => s.map(point).sort().join('|')).sort();
}
module.exports = { readProgram, signature };
