// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

function stage(layer) {
  if (layer.through) return 4;
  if (layer.operation === 'pocket') return 1;
  if (layer.operation === 'v-carve' || layer.operation === 'engrave' || layer.operation === 'profile' && layer.side === 'on') return 2;
  return 3;
}

function schedule(layers) {
  const files = [];
  for (const layer of [...layers].sort((a, b) => stage(a) - stage(b))) {
    const previous = files.at(-1);
    if (previous?.toolId === layer.toolId) {
      previous.layerIds.push(layer.id);
    } else {
      files.push({ file: files.length + 1, toolId: layer.toolId, layerIds: [layer.id] });
    }
  }
  return files;
}

module.exports = { schedule };
