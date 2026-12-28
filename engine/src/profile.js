// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const fs = require('node:fs');
const { validateToolModel, isFormTool, validateCutter, validateCutterRecipe, stockCuttingRadius } = require('./cutters');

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

// The only custom-post words checkProgram models safely: a dwell (its P
// parameter is read there) and coolant. Anything else may change offsets,
// feed mode or the spindle in ways the checker does not follow.
const SAFE_EXTRA_WORDS = new Set(['G4', 'M7', 'M8', 'M9']);

function normalizeWord(word) {
  const name = word.toUpperCase();
  // Command numbers have the same meaning with or without leading zeroes.
  return /^[GM]\d+(?:\.\d+)?$/.test(name) ? name[0] + Number(name.slice(1)) : name;
}

function loadProfile(path) {
  return validateProfile(readJson(path));
}

// Validate the exact snapshot whose digest the job records.
function validateProfile(profile) {
  requireObject(profile, 'profile');
  // Named before the TODO scan, so an old placeholder profile hears the real reason.
  if (Object.hasOwn(profile, 'jig')) throw new Error('jig was replaced by startSpotMm');
  // Named before the TODO scan too: a ceiling over the stock top is not converted.
  if (['min', 'max'].some(key => Object.hasOwn(profile.clearanceMm ?? {}, key))) {
    throw new Error('clearanceMm is now {aboveStockMm, ceilingAboveSpoilboardMm}');
  }
  refuseTodo(profile);
  if (profile.minWebMm !== undefined && !(Number.isFinite(profile.minWebMm) && profile.minWebMm > 0)) throw new Error('minWebMm must be positive mm');
  if (profile.fillPolicy !== undefined) {
    const policy = requireObject(profile.fillPolicy, 'fillPolicy');
    if (Object.keys(policy).some(k => !['id', 'epoxyMinDepthMm', 'paintMinDepthMm'].includes(k)) ||
        typeof policy.id !== 'string' || !/^[^@\s]+@[^@\s]+$/.test(policy.id)) throw new Error('fillPolicy requires a versioned id');
    for (const field of ['epoxyMinDepthMm', 'paintMinDepthMm']) {
      if (!(Number.isFinite(policy[field]) && policy[field] > 0)) throw new Error('fillPolicy.' + field + ' must be positive mm');
    }
  }
  requireString(profile.id, 'id');
  if (typeof profile.verified !== 'boolean') throw new Error('verified must be a boolean');
  requireString(profile.owner, 'owner');
  if (profile.fixtures !== undefined) {
    if (!Array.isArray(profile.fixtures)) throw new Error('fixtures must be an array');
    const ids = new Set();
    for (const fixture of profile.fixtures) {
      requireObject(fixture, 'fixture');
      if (Object.keys(fixture).some(k => !['id', 'verified', 'minSkinMm', 'retainsAfterRelease'].includes(k)) ||
          typeof fixture.id !== 'string' || !fixture.id.trim() || ids.has(fixture.id) ||
          typeof fixture.verified !== 'boolean') throw new Error('Invalid or duplicate fixture record');
      if (fixture.minSkinMm !== undefined && !(Number.isFinite(fixture.minSkinMm) && fixture.minSkinMm > 0)) throw new Error('fixture.minSkinMm must be positive mm');
      if (fixture.retainsAfterRelease !== undefined && typeof fixture.retainsAfterRelease !== 'boolean') throw new Error('fixture.retainsAfterRelease must be a boolean');
      ids.add(fixture.id);
    }
  }
  if (profile.sources !== undefined) {
    requireObject(profile.sources, 'sources');
    for (const [field, source] of Object.entries(profile.sources)) {
      const name = `sources.${field}`;
      requireObject(source, name);
      requireString(source.date, `${name}.date`);
      if (source.url === undefined && source.measured === undefined) {
        throw new Error(`${name} must have a url or measured note`);
      }
      if (source.url !== undefined) requireString(source.url, `${name}.url`);
      if (source.measured !== undefined) requireString(source.measured, `${name}.measured`);
    }
  }
  requireChoice(profile.controller, 'controller', ['grbl', 'grblHAL']);

  const work = requireObject(profile.workMm, 'workMm');
  for (const axis of ['x', 'y', 'z']) requireFinite(work[axis], `workMm.${axis}`);
  const maxFeed = requireObject(profile.maxFeed, 'maxFeed');
  requireFinite(maxFeed.xy, 'maxFeed.xy');
  requireFinite(maxFeed.z, 'maxFeed.z');

  for (const axis of ['x', 'y']) {
    if (work[axis] <= 0) throw new Error(`workMm.${axis} must be positive`);
  }
  if (profile.startSpotMm !== undefined) {
    const spot = profile.startSpotMm;
    if (!Array.isArray(spot) || spot.length !== 2) throw new Error('startSpotMm must be an [x, y] pair');
    ['x', 'y'].forEach((axis, index) => {
      requireFinite(spot[index], `startSpotMm.${index}`);
      if (spot[index] < 0 || spot[index] > work[axis]) throw new Error(`startSpotMm.${index} must be inside the travel, 0 to workMm.${axis}`);
    });
  }
  const clearance = requireObject(profile.clearanceMm, 'clearanceMm');
  for (const field of ['aboveStockMm', 'ceilingAboveSpoilboardMm']) {
    requireFinite(clearance[field], `clearanceMm.${field}`);
    if (clearance[field] <= 0) throw new Error(`clearanceMm.${field} must be positive`);
  }
  requireFinite(profile.breakthroughMm, 'breakthroughMm');
  if (profile.breakthroughMm < 0) throw new Error('breakthroughMm must not be negative');

  const spindle = requireObject(profile.spindle, 'spindle');
  requireChoice(spindle.mode, 'spindle.mode', ['sender', 'program', 'recipe']);
  if (spindle.mode === 'program') requireFinite(spindle.rpm, 'spindle.rpm');
  if (spindle.mode === 'recipe') {
    for (const field of ['minRpm', 'maxRpm']) {
      requireFinite(spindle[field], `spindle.${field}`);
      if (spindle[field] <= 0) throw new Error(`spindle.${field} must be positive`);
    }
    if (spindle.maxRpm < spindle.minRpm) throw new Error('spindle.maxRpm must be at least spindle.minRpm');
  }
  if (spindle.mode === 'recipe') {
    requireFinite(spindle.spinUpSec, 'spindle.spinUpSec');
    if (spindle.spinUpSec <= 0) throw new Error('spindle.spinUpSec must be positive in recipe mode');
  }
  if (spindle.mode === 'program') {
    if (spindle.spinUpSec !== undefined) {
      requireFinite(spindle.spinUpSec, 'spindle.spinUpSec');
      if (spindle.spinUpSec < 0 || Object.is(spindle.spinUpSec, -0)) {
        throw new Error('spindle.spinUpSec must not be negative');
      }
    }
  }

  const post = requireObject(profile.post, 'post');
  if (typeof post.startGcode !== 'string' || !/^G90\s+G94\s+G17\s+G54(?=\s|[;(]|$)/.test(post.startGcode)) {
    throw new Error('post.startGcode must begin G90 G94 G17 G54');
  }
  requireString(post.endGcode, 'post.endGcode');
  if (!Array.isArray(post.extraWords)) throw new Error('post.extraWords must be an array');
  post.extraWords.forEach((word, index) => {
    requireString(word, `post.extraWords.${index}`);
    if (!SAFE_EXTRA_WORDS.has(normalizeWord(word))) {
      throw new Error(`post.extraWords.${index} ${word} is not a modeled safe word (allowed: G4, M7, M8, M9)`);
    }
  });

  return profile;
}

// One job's safe Z pair, both above the stock top (Z0). The ceiling is set over
// the spoilboard, so the board's thickness comes off it.
function jobClearance({ clearanceMm }, thicknessMm) {
  // Subtracted in decimal. The largest Number at or under that exact value
  // accepts and refuses the same Numbers as the exact value would.
  const max = toNumber(minus(clearanceMm.ceilingAboveSpoilboardMm, thicknessMm), false);
  return { min: clearanceMm.aboveStockMm, max };
}

// The thickest stock the profile allows, for a message: never stated high.
const mostStockMm = ({ clearanceMm }) =>
  publish(minus(clearanceMm.ceilingAboveSpoilboardMm, clearanceMm.aboveStockMm), false);

// A minimum height for a writer that states 4 decimals: never written under it.
const writtenAbove = heightMm => publish(decimal(heightMm), true);

function loadTools(path, { allowIncomplete = false } = {}) {
  const tools = readJson(path);
  if (!Array.isArray(tools)) throw new Error('tools must be an array');
  for (const [index, tool] of tools.entries()) {
    requireObject(tool, `tools.${index}`);
    const field = `tools.${index}`;
    requireString(tool.id, `${field}.id`);
    requireChoice(tool.kind, `${field}.kind`, ['flat', 'v', 'ball', 'drill', 'bowl', 'roundover']);
    if (isFormTool(tool)) {
      try {
        validateCutter(tool);
        if (!tool.materials || typeof tool.materials !== 'object' || Array.isArray(tool.materials) || !Object.keys(tool.materials).length) {
          throw Object.assign(new Error(`${field}.materials is missing or inconsistent`), { code: 'tool-recipe-incomplete' });
        }
        for (const material of Object.keys(tool.materials)) validateCutterRecipe(tool, material);
      } catch (error) {
        // Jobs retain incomplete candidates so admission can name the layer and reason.
        if (!allowIncomplete || !['tool-geometry-incomplete', 'tool-recipe-incomplete'].includes(error.code)) throw error;
      }
      continue;
    }
    if (tool.model !== undefined) validateToolModel(tool, `${field}.model`);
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
  const matches = tools.filter(tool =>
    tool.kind === req.kind &&
    (req.diameterMm === undefined || tool.diameterMm === req.diameterMm) &&
    (req.maxDiameterMm === undefined || tool.diameterMm <= req.maxDiameterMm) &&
    (req.minDiameterMm === undefined || tool.diameterMm >= req.minDiameterMm) &&
    (req.angleDeg === undefined || tool.angleDeg === req.angleDeg) &&
    (req.cornerRadiusMm === undefined || tool.cornerRadiusMm === req.cornerRadiusMm) &&
    (req.radiusMm === undefined || tool.radiusMm === req.radiusMm) &&
    (req.tipDiameterMm === undefined || tool.tipDiameterMm === req.tipDiameterMm) &&
    (req.datum === undefined || (tool.datum?.kind === req.datum.kind && tool.datum?.tipBelowDatumMm === req.datum.tipBelowDatumMm)) &&
    (isFormTool(tool) || Object.hasOwn(tool.materials, material))
  );
  // A complete installed tool wins over an incomplete one listed first, so
  // admission can still name the incomplete tool when nothing complete matches.
  const complete = tool => {
    if (!isFormTool(tool)) return true;
    try {
      validateCutter(tool);
      validateCutterRecipe(tool, material);
      return true;
    } catch {
      return false;
    }
  };
  return matches.find(complete) ?? matches[0] ?? null;
}

function programWords(line) {
  const code = line.replace(/\([^()]*\)|;.*/g, '').replace(/\s/g, '').toUpperCase();
  const wordPattern = /([A-Z])([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:E[+-]?\d+)?)/y;
  const words = [];
  let offset = 0;
  while (offset < code.length) {
    wordPattern.lastIndex = offset;
    const match = wordPattern.exec(code);
    if (!match) throw new Error(`Expected a word with a finite number at ${code.slice(offset)}`);
    const [, letter, number] = match;
    const value = Number(number);
    if (!Number.isFinite(value)) throw new Error(`Non-finite number in ${match[0]}`);
    if (number.includes('E')) throw new Error(`Unsupported number notation in ${match[0]}`);
    const name = letter === 'G' || letter === 'M' ? letter + value : letter;
    words.push({ name, value, number });
    offset = wordPattern.lastIndex;
  }
  return words;
}

// Coordinates, radii and travel are decimals as written. A finite Number stands
// for its shortest decimal form, which names it exactly. Sums of those are kept
// as BigInt decimals up to the fit decision: turned back into a Number they lose
// their tail, which publishes a cut outside the travel or refuses an exact fit.
function decimal(value) {
  if (typeof value === 'object') return value;
  const [mantissa, power = '0'] = String(value).split('e');
  const [whole, fraction = ''] = mantissa.split('.');
  return { units: BigInt(whole + fraction), exp: Number(power) - fraction.length };
}

function minus(a, b) {
  const x = decimal(a), y = decimal(b), exp = Math.min(x.exp, y.exp);
  const units = value => value.units * 10n ** BigInt(value.exp - exp);
  return { units: units(x) - units(y), exp };
}

const text = ({ units, exp }) => `${units}e${exp}`;

// The exact value written out in full, for a message.
function plain({ units, exp }) {
  if (exp >= 0) return String(units * 10n ** BigInt(exp));
  const digits = (units < 0n ? -units : units).toString().padStart(1 - exp, '0'), cut = digits.length + exp;
  const fraction = digits.slice(cut).replace(/0+$/, '');
  return (units < 0n ? '-' : '') + digits.slice(0, cut) + (fraction ? '.' + fraction : '');
}

// The next Number above (up) or below a finite one.
function neighbour(number, up) {
  if (number === 0) return up ? Number.MIN_VALUE : -Number.MIN_VALUE;
  const bits = new BigInt64Array(new Float64Array([number]).buffer);
  bits[0] += number > 0 === up ? 1n : -1n;
  return new Float64Array(bits.buffer)[0];
}

// The nearest Number at or above (up), or at or below, the exact value.
function toNumber(value, up) {
  const number = Number(text(value));
  const excess = minus(number, value).units;
  return (up ? excess < 0n : excess > 0n) ? neighbour(number, up) : number;
}

// The next 4-decimal value at or above (up), or at or below, the exact one.
function toGrid(value, up) {
  if (value.exp >= -4) return value;
  const step = 10n ** BigInt(-4 - value.exp);
  let units = value.units / step; // truncates toward zero
  const rest = value.units % step;
  if (up && rest > 0n) units += 1n;
  if (!up && rest < 0n) units -= 1n;
  return { units, exp: -4 };
}

const publish = (value, up) => toNumber(toGrid(value, up), up);

// Grows one footprint edge to take in `at - radius` (min edges) or, with the
// radius negated, `at + radius` (max edges). Edges are exact decimal strings.
function widen(footprint, edge, at, radius) {
  const lower = edge.startsWith('min');
  const current = footprint[edge];
  // Cheap skip: far inside the box, binary drift cannot matter.
  if (current !== undefined &&
      (lower ? at - radius > Number(current) + 1e-6 : at - radius < Number(current) - 1e-6)) return;
  const reach = minus(at, radius);
  if (current === undefined || (lower ? minus(current, reach) : minus(reach, current)).units > 0n) {
    footprint[edge] = text(reach);
  }
}

function checkProgram(gcode, profile, bounds) {
  const recipeSpindle = profile.spindle.mode === 'recipe';
  const programSpindle = profile.spindle.mode === 'program' || recipeSpindle;
  // Recipe mode requires a plan supplied by the caller, never a speed inferred
  // from the program being checked. Legacy fixed-program calls need no plan.
  const plannedRpm = recipeSpindle ? bounds.rpm : profile.spindle.rpm;
  const allowed = new Set(['G0', 'G1', 'G17', 'G21', 'G54', 'G90', 'G94', 'M2', 'M30', 'F', 'X', 'Y', 'Z']);
  for (const word of profile.post.extraWords) {
    const name = normalizeWord(word);
    if (SAFE_EXTRA_WORDS.has(name)) allowed.add(name);
  }
  if (programSpindle) {
    for (const word of ['M3', 'M5', 'S', 'G4']) allowed.add(word);
  }
  const forbidden = new Set(['G20', 'G91', 'G92', 'G28', 'G30', 'G53', 'G55', 'G56', 'G57', 'G58', 'G59', 'M6', 'M4', 'T']);
  if (!programSpindle) {
    for (const word of ['M3', 'M5', 'S']) forbidden.add(word);
  }

  const errors = [];
  if (recipeSpindle && (!Number.isFinite(plannedRpm) || !(plannedRpm > 0) ||
      plannedRpm < profile.spindle.minRpm || plannedRpm > profile.spindle.maxRpm)) {
    errors.push('File planned rpm must be a positive finite number within spindle.minRpm/maxRpm');
  }
  // The job's own pair, from jobClearance. Without it nothing would be bounded.
  const clearance = bounds.clearance ?? {};
  if (!Number.isFinite(clearance.min) || !Number.isFinite(clearance.max)) {
    errors.push('File clearance requires a finite minimum and ceiling for this job');
  }
  const footprint = bounds.footprint;
  let position = { X: 0, Y: 0, Z: 0 };
  let firstMotion = true;
  let millimetres = false;
  let absolute = false;
  let motion;
  let feed;
  let spindleRunning = false;
  let dwelled = false;
  let rpm;
  let ended = false;
  let lastLine = 0;

  for (const [index, line] of gcode.split(/\r\n|\n|\r/).entries()) {
    const refuse = message => errors.push(`Line ${index + 1}: ${message}`);
    let words;
    try {
      words = programWords(line);
    } catch (error) {
      refuse(error.message);
      continue;
    }

    lastLine = index + 1;
    if (ended && words.length) refuse('Executable block after program end (M2 or M30)');

    const block = new Map();
    for (const { name, value } of words) {
      const dwellParameter = name === 'P' && allowed.has('G4') && words.some(word => word.name === 'G4');
      if (forbidden.has(name) || (!allowed.has(name) && !dwellParameter)) {
        refuse(`Word ${name} is not permitted`);
      }
      if (block.has(name)) refuse(`Duplicate word ${name}`);
      block.set(name, value);
    }
    if (block.has('G4')) {
      // Non-finite numbers and duplicate words are already refused above.
      if (!block.has('P') || words.some(word => word.name === 'P' && word.number.startsWith('-'))) {
        refuse('G4 requires one non-negative P dwell length');
      }
      if (words.some(word => word.name !== 'G4' && word.name !== 'P')) {
        refuse('G4 block may contain only G4 and P');
      }
    }
    for (const [a, b] of [['G0', 'G1'], ['M3', 'M5'], ['M2', 'M30']]) {
      if (block.has(a) && block.has(b)) refuse(`Conflicting words ${a} and ${b}`);
    }

    if (block.has('G21')) millimetres = true;
    if (block.has('G90')) absolute = true;
    if (block.has('G0')) motion = 'G0';
    if (block.has('G1')) motion = 'G1';
    if (block.has('F')) feed = block.get('F');
    if (block.has('S')) rpm = block.get('S');
    if (block.has('M3')) { spindleRunning = true; dwelled = false; }
    if (block.has('M5')) spindleRunning = false;
    if (block.has('G4') && spindleRunning && block.get('P') >= profile.spindle.spinUpSec) dwelled = true;

    const axes = ['X', 'Y', 'Z'].filter(axis => block.has(axis));
    if (motion === 'G1' && (block.has('G1') || axes.length) && !(feed > 0)) {
      refuse('G1 requires a positive feed');
    }
    if (axes.length) {
      if (!millimetres || !absolute) refuse('Motion requires G21 and G90');
      if (!motion) refuse('Motion requires G0 or G1');
      const next = { ...position };
      for (const axis of axes) next[axis] = block.get(axis);
      const changesXY = next.X !== position.X || next.Y !== position.Y;

      if (firstMotion && (axes.length !== 1 || axes[0] !== 'Z' || next.Z < clearance.min || next.Z <= position.Z)) {
        refuse('First motion must be Z-only up to clearance');
      }
      firstMotion = false;

      if (motion === 'G0') {
        if (changesXY && (position.Z < clearance.min || next.Z < clearance.min)) {
          refuse('Lateral rapid below minimum clearance');
        }
        if (next.Z < 0) refuse('Rapid target below Z 0');
      }

      const endpoints = [position, next];
      if (endpoints.some(point => point.Z > clearance.max || point.Z < bounds.minZ)) {
        refuse('Z outside the file depth or clearance ceiling');
      }
      if (footprint) {
        // Linear segments lie inside their endpoint box. The deepest endpoint
        // supplies a conservative radius throughout a sloped segment.
        const depth = Math.min(position.Z, next.Z);
        let radius = 0;
        if (bounds.tool && depth < 0) {
          radius = stockCuttingRadius(bounds.tool, depth);
          // A legacy V bit may state no angle: take its full radius.
          if (!Number.isFinite(radius)) radius = bounds.tool.diameterMm / 2;
        }
        for (const { X, Y } of endpoints) {
          widen(footprint, 'minX', X, radius);
          widen(footprint, 'maxX', X, -radius);
          widen(footprint, 'minY', Y, radius);
          widen(footprint, 'maxY', Y, -radius);
        }
      }

      if (motion === 'G1' && (changesXY || next.Z !== position.Z)) {
        const maxFeed = changesXY ? profile.maxFeed.xy : profile.maxFeed.z;
        if (feed > maxFeed) refuse(`Feed ${feed} exceeds ${changesXY ? 'XY' : 'Z'} limit ${maxFeed}`);
        if (programSpindle && (!spindleRunning || !(rpm > 0) || rpm !== plannedRpm)) {
          refuse(`Cut requires M3 at S${plannedRpm}`);
        }
        if (recipeSpindle && !dwelled) refuse(`Cut requires G4 P${profile.spindle.spinUpSec} after M3`);
      }
      position = next;
    }

    if (block.has('M2') || block.has('M30')) {
      spindleRunning = false;
      ended = true;
    }
  }
  if (!ended) errors.push(`Line ${lastLine}: Program must end with M2 or M30`);

  return { ok: errors.length === 0, errors };
}

// Zero is the part's front-left, wherever the maker puts it on the bed. A job
// fits when its footprint is no wider than the travel; the start range is every
// place, measured from the front-left end of travel, where zero may then go.
// Fit and startSpotFits are judged on the exact bounds. Published numbers are on
// the 4-decimal grid: the footprint never shrinks, a range never grows.
function placeFootprint(footprint, { workMm, startSpotMm }) {
  const footprintMm = {};
  const startRangeMm = {};
  const tooWide = [];
  let startSpotFits = true;
  for (const [index, axis] of ['X', 'Y'].entries()) {
    const key = axis.toLowerCase();
    const min = decimal(footprint[`min${axis}`]), max = decimal(footprint[`max${axis}`]), travel = workMm[key];
    footprintMm[`min${axis}`] = publish(min, false);
    footprintMm[`max${axis}`] = publish(max, true);
    const low = minus(0, min), high = minus(travel, max);
    const span = minus(max, min), overshoot = minus(span, travel);
    if (overshoot.units > 0n) {
      tooWide.push({ axis, span: publish(span, true), travel, overshoot: publish(overshoot, true) });
    }
    startRangeMm[key] = [publish(low, true), publish(high, false)];
    // A fit with no grid value inside its range gets the nearest Numbers inside
    // it. A range narrower than their spacing holds none: low is then above high.
    if (startRangeMm[key][0] > startRangeMm[key][1]) startRangeMm[key] = [toNumber(low, true), toNumber(high, false)];
    // A range narrower still holds no Number at all: no start the shop can state
    // lies inside it, so the job is refused (REVIEW-ENGINE-WORK-AREA RULINGS 9).
    if (overshoot.units <= 0n && startRangeMm[key][0] > startRangeMm[key][1]) tooWide.push({ axis, unstatable: [plain(low), plain(high)] });
    if (startSpotMm !== undefined) {
      startSpotFits &&= minus(startSpotMm[index], low).units >= 0n && minus(high, startSpotMm[index]).units >= 0n;
    }
  }
  const placement = { footprintMm, startRangeMm };
  if (startSpotMm !== undefined) placement.startSpotFits = startSpotFits;
  return { placement, tooWide };
}

module.exports = { loadProfile, validateProfile, jobClearance, mostStockMm, writtenAbove, loadTools, matchTool, checkProgram, placeFootprint };
