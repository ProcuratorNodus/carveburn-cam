// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

// The reader limits this optional policy to 0.2 layers with a kept wall.
function directionFor(layer) { return layer.direction ?? 'climb'; }

// Reverse a closed walk without moving its entry, exit, or any XYZ vertex.
// Existing pocket rings (including clockwise islands) already cut climb.
function traverseClosed(points, layer, outside = false) {
  const reverse = outside !== (module.exports.directionFor(layer) === 'conventional');
  return reverse ? [points[0], ...points.slice(1, -1).reverse(), points.at(-1)] : points;
}

// Worker profiles and pockets already cut climb. Keep its compensation and
// tab planning intact, then reverse the complete XYZ walk when requested.
function traverseGroup(group, layer) {
  if (!['profile', 'pocket'].includes(layer.operation)) return;
  group.traverse(object => {
    const points = object.geometry?.vertices;
    if (object.type !== 'Line' || points.length < 3) return;
    const first = points[0], last = points.at(-1);
    if (first.x === last.x && first.y === last.y && first.z === last.z)
      object.geometry.vertices = traverseClosed(points, layer);
  });
}
module.exports = { directionFor, traverseClosed, traverseGroup };
