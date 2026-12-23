// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

// Heights are relative to the bowl's lowest cutting plane or the roundover's
// radius-bottom datum. Installed sections are conservative rotating cylinders.
const isFormTool = tool => ['bowl', 'roundover'].includes(tool.kind);
function need(ok, field, code = 'tool-geometry-incomplete') {
  if (!ok) throw Object.assign(new Error(`${field} is missing or inconsistent`), { code });
}
// Floating-point slack for a declared roundover diameter against 2R + tip.
const diameterToleranceMm = 1e-6;
const positive = n => Number.isFinite(n) && n > 0;
const nonnegative = n => Number.isFinite(n) && n >= 0;
const text = s => typeof s === 'string' && s.trim().length > 0;
function validateToolModel(tool, field = 'model') {
  need(text(tool.model?.id) && text(tool.model?.version) && text(tool.model?.source), field);
}
function validateCutter(tool) {
  need(isFormTool(tool), 'kind');
  if (tool.kind === 'bowl') {
    need(positive(tool.diameterMm), 'diameterMm');
    need(positive(tool.cornerRadiusMm) && tool.cornerRadiusMm < tool.diameterMm / 2, 'cornerRadiusMm');
  } else {
    need(positive(tool.radiusMm), 'radiusMm');
    need(nonnegative(tool.tipDiameterMm), 'tipDiameterMm');
    need(tool.datum?.kind === 'radius-bottom' && nonnegative(tool.datum.tipBelowDatumMm), 'datum');
    need(tool.diameterMm === undefined || (positive(tool.diameterMm) && Math.abs(tool.diameterMm - (2 * tool.radiusMm + tool.tipDiameterMm)) <= diameterToleranceMm), 'diameterMm');
  }
  validateToolModel(tool);
  need(positive(tool.cutLengthMm) && tool.cutLengthMm >= (tool.kind === 'bowl' ? tool.cornerRadiusMm : tool.radiusMm), 'cutLengthMm');
  need(positive(tool.shankDiameterMm), 'shankDiameterMm');
  need(typeof tool.plungeCapable === 'boolean', 'plungeCapable');
  need(text(tool.spindle?.id) && positive(tool.spindle.colletDiameterMm) && tool.spindle.colletDiameterMm === tool.shankDiameterMm, 'spindle');
  const e = tool.envelope;
  need(e && e.pilot === false && e.bearing === false, 'envelope (no pilot or bearing)');
  for (const name of ['shank', 'holder']) {
    const s = e[name];
    // A fully gripped shank has no exposed length; the holder still has volume.
    need(s && positive(s.diameterMm) && nonnegative(s.bottomMm) && positive(s.topMm) &&
      (name === 'shank' ? s.topMm >= s.bottomMm : s.topMm > s.bottomMm), `envelope.${name}`);
  }
  need(e.shank.diameterMm === tool.shankDiameterMm && e.shank.bottomMm === tool.cutLengthMm, 'envelope.shank');
  need(e.holder.bottomMm === e.shank.topMm && e.holder.diameterMm >= tool.shankDiameterMm, 'envelope.holder');
  need(positive(tool.usableReachMm) && tool.usableReachMm >= tool.cutLengthMm && tool.usableReachMm <= e.holder.bottomMm, 'usableReachMm');
  return tool;
}
function validateCutterRecipe(tool, material) {
  const recipe = Object.hasOwn(tool.materials ?? {}, material) ? tool.materials[material] : null;
  const check = (ok, field) => need(ok, `materials.${material}.${field}`, 'tool-recipe-incomplete');
  check(recipe && typeof recipe === 'object' && !Array.isArray(recipe), 'recipe');
  for (const field of ['feed', 'plunge', 'rpm', 'stepdownMm', 'clearanceMm']) check(positive(recipe[field]), field);
  check(recipe.operation === (tool.kind === 'bowl' ? 'bowl-pocket' : 'edge-roundover'), 'operation');
  check(recipe.modelId === tool.model?.id && recipe.modelVersion === tool.model?.version, 'model');
  check(text(recipe.source), 'source');
  check(['plunge', 'cleared-space'].includes(recipe.entry) && (recipe.entry !== 'plunge' || tool.plungeCapable), 'entry');
  check(nonnegative(recipe.finishAllowanceMm), 'finishAllowanceMm');
  if (tool.kind === 'bowl') {
    check(positive(recipe.stepover) && recipe.stepover <= 1 &&
      recipe.stepover * tool.diameterMm <= tool.diameterMm - 2 * tool.cornerRadiusMm, 'stepover');
  }
  check(recipe.stepdownMm <= tool.cutLengthMm, 'stepdownMm');
  return recipe;
}
function cutterGeometry(tool) {
  validateCutter(tool);
  const bowl = tool.kind === 'bowl';
  const R = bowl ? tool.cornerRadiusMm : tool.radiusMm;
  const a = bowl ? tool.diameterMm / 2 - R : tool.tipDiameterMm / 2;
  const maxRadiusMm = a + R;
  const b = bowl ? 0 : tool.datum.tipBelowDatumMm;
  function cuttingHeightAtRadius(r) {
    if (!nonnegative(r)) throw new RangeError('radius must be finite and nonnegative');
    if (r > maxRadiusMm) return Infinity;
    if (bowl) return r <= a ? 0 : R - Math.sqrt(Math.max(0, R * R - (r - a) ** 2));
    if (r < a) return -b;
    return Math.sqrt(Math.max(0, R * R - (a + R - r) ** 2));
  }
  function cuttingRadiusAtHeight(h) {
    if (!Number.isFinite(h)) throw new RangeError('height must be finite');
    if (h < -b || h > tool.cutLengthMm) return 0;
    if (h < 0) return a;
    if (h >= R) return maxRadiusMm;
    return bowl ? a + Math.sqrt(Math.max(0, 2 * R * h - h * h)) :
      a + R - Math.sqrt(Math.max(0, R * R - h * h));
  }
  const envelope = [{ kind: 'cutting', bottomMm: -b, topMm: tool.cutLengthMm, diameterMm: 2 * maxRadiusMm },
    ...['shank', 'holder'].map(kind => ({ kind, ...tool.envelope[kind] }))];
  function envelopeRadiusAtHeight(h) {
    if (!Number.isFinite(h)) throw new RangeError('height must be finite');
    return Math.max(cuttingRadiusAtHeight(h), ...envelope.slice(1)
      .map(s => h >= s.bottomMm && h <= s.topMm ? s.diameterMm / 2 : 0));
  }
  return { kind: tool.kind, model: { ...tool.model }, maxRadiusMm, flatRadiusMm: bowl ? a : 0,
    cuttingHeightAtRadius, cuttingRadiusAtHeight, envelope, envelopeRadiusAtHeight };
}
function stockCuttingRadius(tool, z) {
  if (z >= 0) return 0;
  const h = Math.min(-z - (tool.kind === 'roundover' ? tool.datum.tipBelowDatumMm : 0), tool.cutLengthMm);
  if (isFormTool(tool)) return cutterGeometry(tool).cuttingRadiusAtHeight(h);
  if (tool.kind === 'v') return Math.min(tool.diameterMm / 2,
    (tool.tipDiameterMm ?? 0) / 2 + h * Math.tan(tool.angleDeg * Math.PI / 360));
  if (tool.kind === 'ball' && h < tool.diameterMm / 2) {
    const r = tool.diameterMm / 2;
    return Math.sqrt(2 * r * h - h * h);
  }
  return tool.diameterMm / 2;
}
module.exports = { stockCuttingRadius, validateToolModel, isFormTool, validateCutter, validateCutterRecipe, cutterGeometry };
