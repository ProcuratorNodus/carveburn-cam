// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

// Synthetic: an unstable glyph turns the final coverage proof on, and a plain
// contour beside it is what the proof refuses with the original bundle sites.
const glyph = require('../fixtures/ava-unstable-medial.json');
const beside = points => [...glyph, { closed: true, points: points.map(([x, y]) => [Number((x + 47.6167).toFixed(4)), y]) }];

module.exports = {
  covered: beside([[7.5713,0],[2.7516,2.383],[-2.4099,2.0871],[-6.4966,0],[-3.1668,-2.7425],[2.549,-2.2075]]),
  uncovered: beside([[14.0603,0],[4.9149,7.5632],[-7.3472,2.669],[-11.1585,-4.0536],[4.2134,-6.4837]])
};
