// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const { designFor, circle } = require('./bowl-data');
const tabs = (widthMm = 8, heightMm = 2, spacingMm = 35) => ({ widthMm, heightMm, spacingMm });
const rect = (x, y, w, h) => ({ closed:true, points:[[x,y],[x+w,y],[x+w,y+h],[x,y+h]] });
const shift = (p, x) => ({ ...p, points:p.points.map(([px,py]) => [+(px+x).toFixed(4),py]) });
const cut = (id, geometry, side = 'outside', tab = tabs()) => ({ id, operation:'profile', side, through:true,
  tool:{kind:'flat',diameterMm:6.35}, geometry:[].concat(geometry), ...(tab ? {tabs:tab} : {}) });
function design(layers, fixture = false) {
  const doc = designFor(circle(35)); doc.blank.thicknessMm = 8; doc.layers = layers;
  if (fixture) doc.holding = {mode:'fixture',fixtureId:'synthetic-ava'};
  return doc;
}
function notch(nx) {
  const d = design([cut('part', {closed:true, points:[[-47,-20],[47,-20],[47,50],[nx+14,50],
    [nx+14,20],[nx-14,20],[nx-14,50],[-47,50]]}, 'outside', tabs(8,2,300))]);
  d.blank.widthMm = 100; d.blank.heightMm = 106; return d;
}
function slots() {
  return design([cut('a',rect(-30,-30,60,8),'inside',null), cut('b',rect(-30,22,60,8),'inside',null),
    cut('cc',rect(-30,-30,8,60),'inside',null), cut('d',rect(22,-30,8,60),'inside',null),
    cut('hole',circle(6,96),'inside',null)],true);
}
function bridge() {
  const d = design([cut('C',{closed:true,points:[[45,10],[45,45],[-45,45],[-45,-45],[45,-45],
    [45,-10],[25,-10],[25,-25],[-25,-25],[-25,25],[25,25],[25,10]]},'inside',tabs(6,2,30)),
  cut('bridge',rect(20,-16,30,32),'inside',tabs(5,2,12)),cut('Q',rect(-8,-8,16,16),'inside',tabs(5,2,20))]);
  d.blank.widthMm = d.blank.heightMm = 140; return d;
}
module.exports = {tabs,rect,shift,cut,design,notch,slots,bridge,circle};
