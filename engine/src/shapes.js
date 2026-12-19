// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

function pathsToToolpathObject(paths, cam, THREE) {
  const group = new THREE.Group();

  // Defaults from js/advanced-cam-modal.js, including the pocket merge default.
  group.userData = {
    camOperation: '... Select Operation ...',
    camToolDia: 6.35,
    camStepover: 40,
    camZStart: 0,
    camZStep: 1,
    camZDepth: 6,
    camTabDepth: 0,
    camTabSpace: 50,
    camTabWidth: 6,
    camDirection: 'Climb',
    camUnion: cam.camOperation === 'CNC: Pocket' ? 'Yes' : 'No',
    camFeedrate: 1000,
    camPlungerate: 300,
    camZClearance: 10,
    ...cam
  };

  for (const { points, closed } of paths) {
    const geometry = new THREE.Geometry();
    for (const [x, y] of points) {
      geometry.vertices.push(new THREE.Vector3(x, y, 0));
    }
    if (closed) {
      geometry.vertices.push(geometry.vertices[0].clone());
    }
    const line = new THREE.Line(geometry);
    line.userData.closed = closed;
    group.add(line);
  }
  return group;
}

module.exports = { pathsToToolpathObject };
