// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

// The shop's writer depth grid and the smallest V depth the writer can state.
const DEPTH_GRID_MM = 0.0001;
const MIN_V_DEPTH_MM = DEPTH_GRID_MM;

// A requested floor may increase the physical minimum, never lower it.
const PHYSICAL_MIN_FLOOR_MM = 1;
const effectiveMinFloorMm = requested => Math.max(PHYSICAL_MIN_FLOOR_MM, requested ?? 3);

module.exports = { DEPTH_GRID_MM, MIN_V_DEPTH_MM, PHYSICAL_MIN_FLOOR_MM, effectiveMinFloorMm };
