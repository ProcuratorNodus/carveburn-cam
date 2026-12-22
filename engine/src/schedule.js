// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

function stage(layer) {
  if (layer.through) return 4;
  if (layer.operation === 'pocket') return 1;
  if (layer.operation === 'v-carve' || layer.operation === 'engrave' || layer.operation === 'profile' && layer.side === 'on') return 2;
  return 3;
}

function stageV02(layer) {
  if (layer.internalVFloor) return 2;
  if (['pocket', 'bowl-pocket'].includes(layer.operation)) return 1;
  if (['v-carve', 'engrave'].includes(layer.operation)) return 2;
  if (layer.operation === 'perimeter-channel') return 4;
  if (layer.operation === 'edge-roundover') return 5;
  return layer.through ? 6 : 3;
}

function schedule(layers, version = '0.1') {
  const rank = version === '0.2' ? stageV02 : stage;
  let ordered = [...layers].sort((a, b) => rank(a) - rank(b));
  if (version === '0.2') {
    const pending = ordered, done = new Set();
    const byId = new Map(layers.map(l => [l.id, l]));
    const releaseDeps = require('./holding').releaseDependencies(layers);
    const deps = l => [...(l.after ?? []), ...(l.floorLayerId ? [l.floorLayerId] : []), ...(releaseDeps.get(l.id) ?? [])];
    const fail = () => { throw Object.assign(new Error('Cannot satisfy layer prerequisites and mandatory stages'), { code: 'sequence-invalid' }); };
    for (const l of layers) for (const id of deps(l)) {
      if (!byId.has(id) || rank(byId.get(id)) > rank(l)) fail();
    }
    ordered = [];
    while (pending.length) {
      const index = pending.findIndex(l => rank(l) === rank(pending[0]) && deps(l).every(id => done.has(id)));
      if (index < 0) fail();
      const [next] = pending.splice(index, 1);
      ordered.push(next); done.add(next.id);
    }
  }
  const files = [];
  let previousStage;
  for (const layer of ordered) {
    const previous = files.at(-1);
    if (previous?.toolId === layer.toolId && (version !== '0.2' || previousStage === rank(layer))) previous.layerIds.push(layer.id);
    else files.push({ file: files.length + 1, toolId: layer.toolId, layerIds: [layer.id] });
    previousStage = rank(layer);
  }
  return files;
}

module.exports = { schedule, stageV02 };
