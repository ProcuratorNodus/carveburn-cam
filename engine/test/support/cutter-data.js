// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
function cutter(kind = 'bowl') {
  return { id: 'ava-' + kind, kind,
    ...(kind === 'bowl' ? { diameterMm: 20, cornerRadiusMm: 4 } :
      { radiusMm: 4, tipDiameterMm: 2, datum: { kind: 'radius-bottom', tipBelowDatumMm: 1 } }),
    cutLengthMm: 12, shankDiameterMm: 6, usableReachMm: 20, plungeCapable: true,
    model: { id: 'ava-' + kind, version: '1', source: 'Synthetic Ava drawing' },
    envelope: { pilot: false, bearing: false, shank: { diameterMm: 6, bottomMm: 12, topMm: 25 },
      holder: { diameterMm: 30, bottomMm: 25, topMm: 40 } },
    spindle: { id: 'ava-spindle', colletDiameterMm: 6 },
    materials: { maple: { operation: kind === 'bowl' ? 'bowl-pocket' : 'edge-roundover',
      modelId: 'ava-' + kind, modelVersion: '1', source: 'Synthetic Ava recipe',
      feed: 500, plunge: 100, rpm: 12000, stepdownMm: 1, stepover: 0.2,
      entry: 'plunge', finishAllowanceMm: 0, clearanceMm: 2 } } };
}
module.exports = { cutter };
// Make one synthetic installed configuration per exact design requirement.
function toolsFor(doc) {
  const seen = new Set();
  return doc.layers.filter(l => ['bowl', 'roundover'].includes(l.tool.kind)).flatMap(l => {
    const key = JSON.stringify(l.tool);
    if (seen.has(key)) return [];
    seen.add(key);
    const tool = Object.assign(cutter(l.tool.kind), structuredClone(l.tool));
    tool.id += '-' + seen.size;
    return [tool];
  });
}
module.exports.toolsFor = toolsFor;
