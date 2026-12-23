// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
// Verbatim 1eeeab8 oracle; evaluated in the job seam lexical context.
function toolClearance(doc, jobs, result) {
  for(const job of jobs.values()) {
    // Bowl admission already proves per-pass cutting reach and the installed
    // envelope against earlier passes (bowl.js envelopeChecks).
    if (job.bowl) continue;
    const {tool,layer}=job, id=job.parentId ?? layer.id;
    const reach=tool.kind==='v' ? Math.min(tool.cutLengthMm,(tool.diameterMm-(tool.tipDiameterMm ?? 0))/(2*Math.tan(tool.angleDeg*Math.PI/360))) : tool.cutLengthMm;
    const datumOffset=tool.kind==='roundover' ? tool.datum.tipBelowDatumMm : 0;
    if(round4(job.depth-(job.startDepth ?? 0)) > round4(reach+datumOffset)) report(result,'tool-reach-insufficient',`Tool ${tool.id} depth ${job.depth} mm exceeds cutting reach ${reach} mm`,id);
    if(tool.usableReachMm !== undefined && round4(job.depth) > round4(tool.usableReachMm)) report(result,'tool-reach-insufficient',`Tool ${tool.id} exceeds installed usable reach`,id);
    if(job.depth <= tool.cutLengthMm+datumOffset && !tool.envelope) continue;
    const e=tool.envelope;
    const valid=s=>s && Number.isFinite(s.diameterMm) && s.diameterMm>0 && Number.isFinite(s.bottomMm) && s.bottomMm>=0 && Number.isFinite(s.topMm) && s.topMm>s.bottomMm;
    if(!valid(e?.shank) || !valid(e?.holder) || e.shank.bottomMm!==tool.cutLengthMm || e.holder.bottomMm!==e.shank.topMm || e.holder.diameterMm<e.shank.diameterMm) {
      report(result,'tool-geometry-incomplete',`Tool ${tool.id} needs a coherent installed shank and holder envelope`,id); continue;
    }
    for(const section of [e.shank,e.holder]) {
      if(job.depth<section.bottomMm+datumOffset) continue;
      // The bottom of a cylindrical section is its deepest contact. Use the
      // full segment at its deepest Z: a conservative bound on a sloping move.
      // Contact exactly at the stock top counts (REVIEW-BOWLV2 R-02).
      for(const [a,b] of job.cuts ?? []) {
        const plane=Math.max(-a[2],-b[2])-section.bottomMm-datumOffset;
        if(plane<0) continue;
        // At a level pass (or stationary plunge), a section no wider than
        // the cutting section below it occupies the very same cleared sweep.
        // Prove that analytically before applying polygon reserve rings.
        const ownRadius = isFormTool(tool) ? cutterGeometry(tool).cuttingRadiusAtHeight(Math.min(section.bottomMm,tool.cutLengthMm)) :
          tool.kind==='v' ? Math.min(tool.diameterMm/2,(tool.tipDiameterMm ?? 0)/2+section.bottomMm*Math.tan(tool.angleDeg*Math.PI/360)) :
          tool.kind==='ball' ? (section.bottomMm>=tool.diameterMm/2 ? tool.diameterMm/2 : Math.sqrt(Math.max(0,tool.diameterMm*section.bottomMm-section.bottomMm**2))) : tool.diameterMm/2;
        if((a[2]===b[2] || a[0]===b[0] && a[1]===b[1]) && section.diameterMm/2<=ownRadius) continue;
        const sectionEnd = a[0]===b[0] && a[1]===b[1] ? [b[0]+0.0001,b[1]] : b;
        const sweep=offsetPaths([[gridPoint({x:a[0],y:a[1]}),gridPoint({x:sectionEnd[0],y:sectionEnd[1]})]],Math.ceil(section.diameterMm/2*clipScale)+2,Clipper.EndType.etOpenRound);
        const parent=job.supportingPocketIds?.length ? floorChain(doc,id).map(cid=>jobs.get(cid)).filter(Boolean) : [];
        const air=[...parent,job].flatMap(j=>cutSweep(j,plane,{strict:false,reserve:-2}));
        const stock=clipRegions(sweep,productRegion(doc),Clipper.ClipType.ctIntersection);
        if(clipRegions(stock,air,Clipper.ClipType.ctDifference).length) {
          report(result,'tool-envelope-collision',`Tool ${tool.id} non-cutting envelope hits surviving stock at depth ${plane.toFixed(4)} mm`,id); break;
        }
      }
    }
  }
}


module.exports = toolClearance;
