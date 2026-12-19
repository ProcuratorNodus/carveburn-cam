// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const fs = require('node:fs');

function readJson(path) {
  return JSON.parse(fs.readFileSync(path, 'utf8'));
}

function requireObject(value, field) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${field} must be an object`);
  }
  return value;
}

function requireString(value, field) {
  if (typeof value !== 'string') throw new Error(`${field} must be a string`);
}

function requireFinite(value, field) {
  if (!Number.isFinite(value)) throw new Error(`${field} must be a finite number`);
}

function requireChoice(value, field, choices) {
  if (!choices.includes(value)) throw new Error(`${field} must be one of ${choices.join(', ')}`);
}

function refuseTodo(value, field = '') {
  const marker = 'TODO-from-gSender';
  if (field.includes(marker) || (typeof value === 'string' && value.includes(marker))) {
    throw new Error(`${field || 'profile'} contains ${marker}`);
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      refuseTodo(child, field ? `${field}.${key}` : key);
    }
  }
}

function loadProfile(path) {
  const profile = requireObject(readJson(path), 'profile');
  refuseTodo(profile);
  requireString(profile.id, 'id');
  requireChoice(profile.controller, 'controller', ['grbl', 'grblHAL']);

  const work = requireObject(profile.workMm, 'workMm');
  for (const axis of ['x', 'y', 'z']) requireFinite(work[axis], `workMm.${axis}`);
  const maxFeed = requireObject(profile.maxFeed, 'maxFeed');
  requireFinite(maxFeed.xy, 'maxFeed.xy');
  requireFinite(maxFeed.z, 'maxFeed.z');

  const jig = requireObject(profile.jig, 'jig');
  if (!Array.isArray(jig.originMm) || jig.originMm.length !== 2) {
    throw new Error('jig.originMm must be an [x, y] pair');
  }
  jig.originMm.forEach((coordinate, index) => requireFinite(coordinate, `jig.originMm.${index}`));
  const window = requireObject(jig.xyWindowMm, 'jig.xyWindowMm');
  for (const edge of ['minX', 'maxX', 'minY', 'maxY']) {
    requireFinite(window[edge], `jig.xyWindowMm.${edge}`);
  }

  const clearance = requireObject(profile.clearanceMm, 'clearanceMm');
  requireFinite(clearance.min, 'clearanceMm.min');
  requireFinite(clearance.max, 'clearanceMm.max');
  requireFinite(profile.breakthroughMm, 'breakthroughMm');

  const spindle = requireObject(profile.spindle, 'spindle');
  requireChoice(spindle.mode, 'spindle.mode', ['sender', 'program']);
  if (spindle.mode === 'program') {
    requireFinite(spindle.rpm, 'spindle.rpm');
    if (spindle.spinUpSec !== undefined) requireFinite(spindle.spinUpSec, 'spindle.spinUpSec');
  }

  const post = requireObject(profile.post, 'post');
  if (typeof post.startGcode !== 'string' || !/^G90\s+G94\s+G17\s+G54(?=\s|[;(]|$)/.test(post.startGcode)) {
    throw new Error('post.startGcode must begin G90 G94 G17 G54');
  }
  requireString(post.endGcode, 'post.endGcode');
  if (!Array.isArray(post.extraWords)) throw new Error('post.extraWords must be an array');
  post.extraWords.forEach((word, index) => requireString(word, `post.extraWords.${index}`));

  return profile;
}

function loadTools(path) {
  const tools = readJson(path);
  if (!Array.isArray(tools)) throw new Error('tools must be an array');
  for (const [index, tool] of tools.entries()) {
    requireObject(tool, `tools.${index}`);
    const field = `tools.${index}`;
    requireString(tool.id, `${field}.id`);
    requireChoice(tool.kind, `${field}.kind`, ['flat', 'v', 'ball', 'drill']);
    requireFinite(tool.diameterMm, `${field}.diameterMm`);
    requireFinite(tool.cutLengthMm, `${field}.cutLengthMm`);
    if (tool.angleDeg !== undefined) requireFinite(tool.angleDeg, `${field}.angleDeg`);
    if (tool.tipDiameterMm !== undefined) requireFinite(tool.tipDiameterMm, `${field}.tipDiameterMm`);

    const materials = requireObject(tool.materials, `${field}.materials`);
    for (const [material, recipe] of Object.entries(materials)) {
      const recipeField = `${field}.materials.${material}`;
      requireObject(recipe, recipeField);
      for (const key of ['feed', 'plunge', 'stepdownMm', 'stepover']) {
        requireFinite(recipe[key], `${recipeField}.${key}`);
      }
      if (recipe.stepover <= 0 || recipe.stepover > 1) {
        throw new Error(`${recipeField}.stepover must be a fraction greater than 0 and at most 1`);
      }
    }
  }
  return tools;
}

function matchTool(req, tools, material) {
  return tools.find(tool =>
    tool.kind === req.kind &&
    (req.diameterMm === undefined || tool.diameterMm === req.diameterMm) &&
    (req.maxDiameterMm === undefined || tool.diameterMm <= req.maxDiameterMm) &&
    (req.minDiameterMm === undefined || tool.diameterMm >= req.minDiameterMm) &&
    (req.angleDeg === undefined || tool.angleDeg === req.angleDeg) &&
    Object.hasOwn(tool.materials, material)
  ) ?? null;
}

// CB-J1b adds checkProgram here, once CB-E3's writer is available.

module.exports = { loadProfile, loadTools, matchTool };
