// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const fs = require('node:fs');
const { join } = require('node:path');
const { createHash } = require('node:crypto');
const { readDesign } = require('./design');
const { loadProfile, loadTools, matchTool, checkProgram } = require('./profile');
const { loadLegacy } = require('./legacy');
const { pathsToToolpathObject } = require('./shapes');
const { toolpathGcode, assembleProgram } = require('./gcode');
const { schedule } = require('./schedule');

const sha256 = value => createHash('sha256').update(value).digest('hex');
// Written Z has 4 decimals, so the checker's bound must use the same value.
const round4 = value => Math.round(value * 1e4) / 1e4;
const hasErrors = result => result.checks.some(check => check.severity === 'error');

function report(result, code, message, layer, severity = 'error', at) {
  const check = { code, severity, message };
  if (layer !== undefined) check.layer = layer;
  if (at !== undefined) check.at = at;
  result.checks.push(check);
}

// A refused version may still have a valid document UUID for publication.
function inputId(bytes) {
  try {
    const id = JSON.parse(bytes).id;
    return typeof id === 'string' ? id : null;
  } catch {
    return null;
  }
}

function destinationFor(outDir, id) {
  if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
  return join(outDir, id.slice(0, 8));
}

function exists(path) {
  // A dangling symbolic link is also an existing destination.
  try {
    fs.lstatSync(path);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

function refuseDestination(result) {
  report(result, 'destination-exists', 'The job directory already exists');
  result.ok = false;
  result.files = [];
  result.toolpaths = [];
  result.estimateMin = 0;
  for (const layer of result.layers) layer.uses = [];
  return result;
}

function publish(outDir, destination, result, programs) {
  if (exists(destination)) return refuseDestination(result);
  fs.mkdirSync(outDir, { recursive: true });
  const temp = fs.mkdtempSync(join(outDir, '.cb-job-'));
  try {
    if (result.ok) {
      for (const { name, text } of programs) fs.writeFileSync(join(temp, name), text);
      fs.writeFileSync(join(temp, 'preview.svg'), preview(result.toolpaths));
    }
    fs.writeFileSync(join(temp, 'result.json'), JSON.stringify(result, null, 2) + '\n');
    if (exists(destination)) return refuseDestination(result);
    try {
      // Concurrent jobs publish nonempty directories, so a competing rename
      // cannot replace the first publication.
      fs.renameSync(temp, destination);
    } catch (error) {
      if (exists(destination)) return refuseDestination(result);
      throw error;
    }
    return result;
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

function operationFor(layer) {
  if (layer.operation === 'pocket') return 'CNC: Pocket';
  if (layer.operation === 'drill') return 'Drill: Peck (Centered)';
  if (layer.operation === 'profile' && layer.side !== 'on') return 'CNC: Vector (path ' + layer.side + ')';
  return 'CNC: Vector (no offset)';
}

function drillSquare([x, y]) {
  const d = 0.001;
  return { closed: true, points: [[x - d, y - d], [x + d, y - d], [x + d, y + d], [x - d, y + d]] };
}

function camFor(layer, tool, recipe, profile, depth, tabTop) {
  return {
    camOperation: operationFor(layer),
    camToolDia: tool.diameterMm,
    camUnion: layer.operation === 'pocket' ? 'Yes' : 'No',
    camStepover: recipe.stepover * 100,
    camZStep: recipe.stepdownMm,
    camZDepth: depth, // The worker takes positive depth and emits negative Z.
    camFeedrate: recipe.feed,
    camPlungerate: recipe.plunge,
    camZClearance: profile.clearanceMm.min,
    camSpindleRpm: profile.spindle.rpm ?? 0,
    tRampPlunge: 'No',
    // The legacy worker measures tab depth upward from the final pass.
    camTabDepth: layer.tabs ? depth + tabTop : 0,
    camTabSpace: layer.tabs?.spacingMm ?? 0,
    camTabWidth: layer.tabs?.widthMm ?? 0
  };
}

function cuttingLines(group) {
  const lines = [];
  group?.traverse(object => {
    if (object.type === 'Line' && object.geometry.vertices.length >= 2) lines.push(object);
  });
  return lines;
}

function contains(points, { x, y }) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [ax, ay] = points[j], [bx, by] = points[i];
    if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

function area(points) {
  return points.reduce((sum, [x, y], index) => {
    const [nx, ny] = points[(index + 1) % points.length];
    return sum + x * ny - y * nx;
  }, 0);
}

function pocketChecks(result, layer, group, radius, tolerance) {
  // Each CCW contour is a separate area to clear. A clockwise hole is
  // material to leave in place, and must not be mistaken for a lost pocket.
  group.updateMatrixWorld(true);
  const vertices = cuttingLines(group).flatMap(line =>
    line.geometry.vertices.map(vertex => line.localToWorld(vertex.clone())));
  const holes = layer.geometry.filter(path => area(path.points) < 0);
  for (const { points } of layer.geometry.filter(path => area(path.points) > 0)) {
    const innerHoles = holes.filter(hole => contains(points, { x: hole.points[0][0], y: hole.points[0][1] }));
    if (!vertices.some(vertex => contains(points, vertex) &&
        !innerHoles.some(hole => contains(hole.points, vertex)))) {
      report(result, 'feature-narrower-than-tool', 'Pocket contour produced no toolpath', layer.id, 'error', points[0]);
    }
  }
  // A positive turn is an inside corner of the region being cleared (outer
  // and hole paths both have the region on their left). Compare the cutter
  // fillet's missed distance to the flattening tolerance, and the sampled
  // curvature to the bit radius.
  for (const { points } of layer.geometry) {
    for (const [i, b] of points.entries()) {
      const a = points[(i + points.length - 1) % points.length];
      const c = points[(i + 1) % points.length];
      const ux = b[0] - a[0], uy = b[1] - a[1];
      const vx = c[0] - b[0], vy = c[1] - b[1];
      const cross = ux * vy - uy * vx;
      if (cross <= 0) continue;
      const u = Math.hypot(ux, uy), v = Math.hypot(vx, vy);
      const turn = Math.atan2(cross, ux * vx + uy * vy);
      const miss = radius * (1 / Math.cos(turn / 2) - 1);
      const curvatureRadius = u * v * Math.hypot(c[0] - a[0], c[1] - a[1]) / (2 * cross);
      if (miss > tolerance || curvatureRadius < radius) {
        report(result, 'inside-corner-tighter-than-tool', 'The bit rounds an inside pocket corner', layer.id, 'warning', b);
        return;
      }
    }
  }
}

function tabTopFor(layer, thickness) {
  // Round toward stock top at the writer's four-decimal Z precision so a
  // positive requested holding height cannot round down into breakthrough.
  return Math.ceil((layer.tabs.heightMm - thickness) * 10000) / 10000;
}

function validateTabs(result, layer, thickness, depth, tabTop) {
  if (!layer.tabs) return true;
  const { heightMm, widthMm } = layer.tabs;
  if (heightMm <= 0 || heightMm > thickness || !(Number((-depth).toFixed(4)) < tabTop)) {
    report(result, 'field-invalid', 'tabs.heightMm must place the tab top within stock and above the cut depth', layer.id);
    return false;
  }
  for (const path of layer.geometry) {
    const perimeter = path.points.reduce((length, [x, y], i) => {
      const [nx, ny] = path.points[(i + 1) % path.points.length];
      return length + Math.hypot(nx - x, ny - y);
    }, 0);
    if (!path.closed || perimeter <= widthMm) {
      report(result, 'field-invalid', 'tabs.widthMm needs a closed part longer than one tab', layer.id, 'error', path.points[0]);
      return false;
    }
  }
  return true;
}

function hasTabInterval(vertices, top, width, diameter) {
  let raisedTravel = 0;
  let emittedTravel = 0;
  const rounded = value => Number(value.toFixed(4));
  for (let i = 1; i < vertices.length; i++) {
    const a = vertices[i - 1], b = vertices[i];
    if (Math.abs(a.z - top) <= 1e-9 && Math.abs(b.z - top) <= 1e-9) {
      raisedTravel += Math.hypot(b.x - a.x, b.y - a.y);
      emittedTravel += Math.hypot(rounded(b.x) - rounded(a.x), rounded(b.y) - rounded(a.y));
      // A raised interval that rounds down to at most the cutter diameter
      // leaves no holding width in the final program.
      if (raisedTravel >= width - 1e-6 && emittedTravel > diameter + 1e-9) return true;
    } else {
      raisedTravel = 0;
      emittedTravel = 0;
    }
  }
  return false;
}

function contourChecks(result, layer, group, tabTop, tool) {
  // Non-union vector output has one group per depth pass per input contour.
  // Drilling instead has one group per input point.
  const groupsPerContour = group.children.length / layer.geometry.length;
  for (const [i, path] of layer.geometry.entries()) {
    const groups = group.children.slice(i * groupsPerContour, (i + 1) * groupsPerContour);
    const lines = groups.flatMap(cuttingLines);
    if (!lines.length) {
      report(result, 'feature-narrower-than-tool', 'Contour produced no toolpath', layer.id, 'error',
        layer.operation === 'drill' ? path : path.points[0]);
    }
    if (layer.tabs && lines.length) {
      const deep = lines.filter(line => line.geometry.vertices.some(p => p.z < tabTop - 1e-9));
      const width = layer.tabs.widthMm + tool.diameterMm;
      if (!deep.length || deep.some(line => !hasTabInterval(line.geometry.vertices, tabTop, width, tool.diameterMm))) {
        report(result, 'field-invalid', 'tabs.widthMm cannot be made on the offset contour', layer.id, 'error', path.points[0]);
      }
    }
    if (operationFor(layer) === 'CNC: Vector (no offset)' && !path.closed) {
      // The legacy worker closes every polyline with >2 vertices. Drop only
      // the synthetic closing edge from open engravings and on-line profiles.
      const [x, y] = path.points.at(-1);
      for (const line of lines) {
        const vertices = line.geometry.vertices;
        const end = vertices.findIndex(vertex => vertex.x === x && vertex.y === y);
        if (end < 0) {
          report(result, 'program-unsafe', 'Open contour endpoint vanished in worker output', layer.id);
        } else {
          vertices.splice(end + 1);
        }
      }
    }
  }
}

// The checker accepts compact words and comments. Read the same modal words
// for the estimate and preview, including motion in custom post snippets.
function words(line) {
  const code = line.replace(/\([^()]*\)|;.*/g, '').replace(/\s/g, '').toUpperCase();
  return Array.from(code.matchAll(/([A-Z])([+-]?(?:\d+(?:\.\d*)?|\.\d+))/g),
    ([, letter, value]) => [letter, Number(value)]);
}

function motionState() {
  let position = [0, 0, 0];
  let motion;
  let feed;
  return line => {
    const block = words(line);
    const next = [...position];
    let axes = false;
    for (const [letter, value] of block) {
      if (letter === 'G' && (value === 0 || value === 1)) motion = value;
      if (letter === 'F') feed = value;
      const axis = 'XYZ'.indexOf(letter);
      if (axis >= 0) {
        next[axis] = value;
        axes = true;
      }
    }
    if (!axes) return null;
    const previous = position;
    position = next;
    return { motion, feed, from: previous, to: next };
  };
}

function adaptBody(body, recipe) {
  const readMotion = motionState();
  let emittedFeed;
  // The parity writer emits RPM inline and a per-layer M3 and fixed dwell.
  // Its CNC feed also stays modal across tab lifts. Set the plunge feed on
  // Z-only cuts, then restore the recipe's XY feed at the next XY cut.
  return body.split('\n').map(line => {
    const [code, ...comment] = line.split(';');
    if (/^\s*(?:M[35]\b|G4\s+P8\b)/.test(code)) return '';
    let adapted = code.replace(/\s*S[+-]?[\d.]+(?:e[+-]?\d+)?/gi, '');
    const move = readMotion(adapted);
    const explicitFeed = words(adapted).find(([letter]) => letter === 'F')?.[1];
    if (move?.motion === 1) {
      const vertical = move.from[0] === move.to[0] && move.from[1] === move.to[1] && move.from[2] !== move.to[2];
      const desiredFeed = vertical ? recipe.plunge : move.feed;
      if (desiredFeed !== (explicitFeed ?? emittedFeed)) {
        adapted = adapted.replace(/\s*F[+-]?[\d.]+(?:e[+-]?\d+)?/gi, '').trimEnd() + ' F' + desiredFeed;
      }
      emittedFeed = desiredFeed;
    } else if (explicitFeed !== undefined) {
      emittedFeed = explicitFeed;
    }
    return [adapted, ...comment].join(';');
  }).join('\n');
}

function parseFinal(text, rapidSpeed) {
  const readMotion = motionState();
  const moves = [];
  let estimateMin = 0;
  for (const line of text.split(/\r\n|\n|\r/)) {
    const move = readMotion(line);
    if (!move) continue;
    const kind = move.motion === 0 ? 'rapid' : 'cut';
    estimateMin += Math.hypot(...move.to.map((value, i) => value - move.from[i])) /
      (kind === 'rapid' ? rapidSpeed : move.feed);
    // Points are motion targets, starting from the previous run's final
    // target (initially the logical origin). A retract may start below zero.
    const previous = moves.at(-1);
    if (previous?.kind === kind) previous.points.push(move.to);
    else moves.push({ kind, points: [move.to] });
  }
  return { moves, estimateMin };
}

function preview(toolpaths) {
  const all = toolpaths.flatMap(path => path.moves.flatMap(move => move.points));
  const min = [0, 0], max = [0, 0];
  for (const [x, y] of all) {
    min[0] = Math.min(min[0], x);
    min[1] = Math.min(min[1], y);
    max[0] = Math.max(max[0], x);
    max[1] = Math.max(max[1], y);
  }
  const viewBox = [min[0] - 1, -max[1] - 1, max[0] - min[0] + 2, max[1] - min[1] + 2].join(' ');
  const lines = [];
  for (const path of toolpaths) {
    let previous = [0, 0, 0];
    for (const { kind, points } of path.moves) {
      const positions = [previous, ...points].map(([x, y]) => x + ',' + -y).join(' ');
      const color = kind === 'rapid' ? '#999' : '#235d86';
      lines.push('  <polyline fill="none" stroke="' + color + '" stroke-width="0.15" points="' + positions + '"/>');
      previous = points.at(-1);
    }
  }
  return ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + viewBox + '">', ...lines, '</svg>', ''].join('\n');
}

function toolSummary(tool) {
  const { id, kind, diameterMm, angleDeg, tipDiameterMm } = tool;
  return { id, kind, diameterMm, ...(angleDeg === undefined ? {} : { angleDeg }),
    ...(tipDiameterMm === undefined ? {} : { tipDiameterMm }) };
}

async function runDesign({ designPath, profilePath, toolsPath, outDir, stamp }) {
  const designBytes = fs.readFileSync(designPath);
  const profileBytes = fs.readFileSync(profilePath);
  const toolsBytes = fs.readFileSync(toolsPath);
  const { doc, checks } = readDesign(designBytes.toString('utf8'));
  const result = {
    format: 'carveburn.result', version: '0.1',
    documentId: doc?.id ?? inputId(designBytes), profileId: inputId(profileBytes),
    engine: { name: 'cb-engine', version: '0.1.0' },
    inputs: { documentSha256: sha256(designBytes), profileSha256: sha256(profileBytes), toolsSha256: sha256(toolsBytes) },
    ok: false, checks, layers: [], files: [], toolpaths: [], estimateMin: 0
  };
  const destination = destinationFor(outDir, result.documentId);
  if (destination && exists(destination)) return refuseDestination(result);
  let profile, tools;
  try {
    profile = loadProfile(profilePath);
    tools = loadTools(toolsPath);
    if (!profileBytes.equals(fs.readFileSync(profilePath)) || !toolsBytes.equals(fs.readFileSync(toolsPath))) {
      throw new Error('Profile or tools changed while being read');
    }
  } catch (error) {
    report(result, 'field-invalid', error.message);
  }
  const programs = [];
  if (doc) result.layers = doc.layers.map(({ id }) => ({ id, uses: [] }));
  if (!hasErrors(result)) {
    const rapidSpeed = profile.post.rapidSpeed ?? 1000; // parity writer default
    if (!Number.isFinite(rapidSpeed) || rapidSpeed <= 0) report(result, 'field-invalid', 'post.rapidSpeed must be positive');
    if (stamp !== undefined && (typeof stamp !== 'string' || /[\r\n]/.test(stamp))) {
      report(result, 'field-invalid', 'stamp must be single-line text');
    }
    const jobs = new Map();
    for (const layer of doc.layers) {
      if (layer.operation === 'v-carve') {
        report(result, 'operation-not-supported', 'V-carving waits for Task 11', layer.id);
        continue;
      }
      const tool = matchTool(layer.tool, tools, doc.blank.material);
      if (!tool) {
        report(result, 'no-matching-tool', 'No tool meets the requirement with a material recipe', layer.id);
        continue;
      }
      const depth = round4(layer.through ? doc.blank.thicknessMm + profile.breakthroughMm : layer.depthMm);
      const material = tool.materials[doc.blank.material];
      const recipe = { ...material, stepdownMm: round4(material.stepdownMm) };
      // The profile loader checks finiteness. Prevent zero or negative
      // increments from reaching the worker's depth loops.
      if (![depth, tool.diameterMm, recipe.feed, recipe.plunge, recipe.stepdownMm].every(value => Number.isFinite(value) && value > 0) ||
          !tool.id || /[\\/\r\n\0]/.test(tool.id) || tools.filter(other => other.id === tool.id).length !== 1) {
        report(result, 'field-invalid', 'Invalid depth, tool ID, diameter or recipe for this layer', layer.id);
        continue;
      }
      if (depth > tool.cutLengthMm) {
        report(result, 'depth-beyond-tool-reach', 'Resolved depth ' + depth + ' mm exceeds the cutting length ' + tool.cutLengthMm + ' mm of ' + tool.id, layer.id);
        continue;
      }
      jobs.set(layer.id, { layer, tool, depth, recipe });
    }
    if (!hasErrors(result) && jobs.size) {
      const legacy = loadLegacy();
      const post = { rapidSpeed, hasSpindle: true, startGcode: profile.post.startGcode, endGcode: profile.post.endGcode };
      for (const file of schedule([...jobs.values()].map(({ layer, tool }) => ({ ...layer, toolId: tool.id })))) {
        const parts = [];
        const firstCheck = result.checks.length;
        const fileHasErrors = () => result.checks.slice(firstCheck).some(check => check.severity === 'error');
        let minZ = 0;
        for (const id of file.layerIds) {
          const { layer, tool, recipe, depth } = jobs.get(id);
          minZ = Math.min(minZ, -depth);
          const index = doc.layers.indexOf(layer);
          try {
            const tabTop = layer.tabs ? tabTopFor(layer, doc.blank.thicknessMm) : 0;
            if (!validateTabs(result, layer, doc.blank.thicknessMm, depth, tabTop)) continue;
            const paths = layer.operation === 'drill' ? layer.geometry.map(drillSquare) : layer.geometry;
            const request = pathsToToolpathObject(paths, camFor(layer, tool, recipe, profile, depth, tabTop), legacy.THREE);
            const output = await legacy.runWorker(JSON.stringify(request.toJSON()), index);
            const group = output.userData.inflated;
            if (!cuttingLines(group).length) {
              report(result, 'feature-narrower-than-tool', 'Layer produced no toolpath', id);
              continue;
            }
            if (layer.operation === 'pocket') pocketChecks(result, layer, group, tool.diameterMm / 2, doc.geometryToleranceMm);
            else contourChecks(result, layer, group, tabTop, tool);
            if (fileHasErrors()) continue;
            parts.push(adaptBody(toolpathGcode(output, index, post), recipe));
          } catch (error) {
            report(result, 'program-unsafe', 'Toolpath generation failed: ' + error.message, id);
          }
        }
        if (fileHasErrors()) continue;
        if (profile.spindle.mode === 'program') {
          let start = 'M3 S' + profile.spindle.rpm + '\n';
          if (profile.spindle.spinUpSec !== undefined) start += 'G4 P' + profile.spindle.spinUpSec + '\n';
          parts.unshift(start);
          parts.push('M5\n');
        }
        const text = assembleProgram(parts, post, stamp ?? doc.createdAt);
        const checked = checkProgram(text, profile, { minZ });
        if (!checked.ok) {
          for (const message of checked.errors) report(result, 'program-unsafe', 'File ' + file.file + ': ' + message);
          continue;
        }
        const { moves, estimateMin } = parseFinal(text, rapidSpeed);
        const name = file.file + '-' + file.toolId + '.nc';
        programs.push({ name, text });
        result.files.push({ name, tool: toolSummary(jobs.get(file.layerIds[0]).tool), estimateMin, sha256: sha256(text) });
        result.toolpaths.push({ file: file.file, moves });
        for (const id of file.layerIds) {
          result.layers.find(layer => layer.id === id).uses.push({ file: file.file, toolId: file.toolId, role: 'cut' });
        }
      }
    }
  }
  result.ok = !hasErrors(result);
  if (result.ok) {
    result.estimateMin = result.files.reduce((sum, file) => sum + file.estimateMin, 0);
  } else {
    result.files = [];
    result.toolpaths = [];
    for (const layer of result.layers) layer.uses = [];
  }
  // Without a usable UUID there is no job directory to name. The caller
  // still receives the refusal and exact input digests.
  return destination ? publish(outDir, destination, result, programs) : result;
}

module.exports = { runDesign };
