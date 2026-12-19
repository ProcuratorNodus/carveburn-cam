// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

/**
 * @typedef {object} Speeds
 * @property {number|string} feed
 * @property {number|string} plunge
 * @property {number|string} spindleRpm
 * @property {number|string} laserPower
 * @property {number|string} rapidSpeed
 * @property {string} toolOn
 * @property {string} toolOff
 * @property {number|string} zClearance
 * @property {number|false} zOffset
 * @property {string} plasmaIHS
 * @property {boolean} rampPlunge
 */

/**
 * @typedef {object} Post
 * @property {string} g0
 * @property {string} g1
 * @property {string} sCommand
 * @property {number} sScale
 * @property {boolean} sNewline
 * @property {string} startGcode
 * @property {string} endGcode
 * @property {number} rapidSpeed
 * @property {boolean} hasSpindle
 * @property {string} ihsGcode
 */

// Preserve finite numeric strings from the original modal inputs, including formatting.
function finiteOr(value, fallback) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return value;
  return fallback;
}

function stringOr(value, fallback) {
  return typeof value === 'string' ? value : fallback;
}

function withPostDefaults(post = {}) {
  return {
    g0: stringOr(post.g0, 'G0'),
    g1: stringOr(post.g1, 'G1'),
    sCommand: stringOr(post.sCommand, 'S'),
    sScale: finiteOr(post.sScale, 1000),
    sNewline: post.sNewline === true,
    startGcode: stringOr(post.startGcode, ''),
    endGcode: stringOr(post.endGcode, ''),
    rapidSpeed: finiteOr(post.rapidSpeed, 1000),
    hasSpindle: post.hasSpindle === true,
    ihsGcode: stringOr(post.ihsGcode, '')
  };
}

// Lifted from js/advanced-cam-geometryutils.js for the writer's local calculations.
function indexOfMax(arr) {
  if (arr.length === 0) {
    return -1;
  }

  var max = 0;
  var maxIndex = 0;

  for (var i = 1; i < arr.length - 1; i++) {
    var dist = distanceFormula(arr[i].x, arr[i + 1].x, arr[i].y, arr[i + 1].y)
    // console.log("dist " + dist + " / index " + i)
    if (dist > max) {
      maxIndex = i;
      max = dist;
    }
  }

  return maxIndex;
}

// circular rotation of array (sort by largest helper)
function rotateRight(vertices, n) {
  var clone = vertices.slice(0);

  clone.unshift.apply(clone, clone.splice(n, clone.length))
  return clone;
}

function distanceFormula(x1, x2, y1, y2) {
  // get the distance between p1 and p2
  var a = (x2 - x1) * (x2 - x1);
  var b = (y2 - y1) * (y2 - y1);
  return Math.sqrt(a + b);
};

function newPointFromDistanceAndAngle(pt, ang, distance) {
  // use cos and sin to get a new point with an angle
  // and distance from an existing point
  // pt = [x,y]
  // ang = in degrees
  // distance = N
  var r = [];
  r.push(pt[0] + (distance * Math.cos(ang * Math.PI / 180)));
  r.push(pt[1] + (distance * Math.sin(ang * Math.PI / 180)));
  return r;
};

/** @param {object} tp @param {number} index @param {Speeds} sp @param {Post} post */
function generateGcode(tp, index, sp = {}, post = {}) {
  const cam = tp.userData;
  const toolpathGrp = cam.inflated;
  post = withPostDefaults(post);
  const cutSpeed = finiteOr(sp.feed, 1000);
  const plungeSpeed = finiteOr(sp.plunge, 300);
  const spindleRpm = finiteOr(sp.spindleRpm, 0);
  const rapidSpeed = finiteOr(sp.rapidSpeed, post.rapidSpeed);
  const toolon = stringOr(sp.toolOn, "");
  const tooloff = stringOr(sp.toolOff, "");
  let clearanceHeight = finiteOr(sp.zClearance, 10);
  const zoffset = finiteOr(sp.zOffset, false);
  const PlasmaIHS = stringOr(sp.plasmaIHS, "No");
  const rampplunge = sp.rampPlunge === true;
  const operation = stringOr(cam.camOperation, "");

  // Calculate Correct S Value
  //laserPwr // 0-100%

  var laserPwr = finiteOr(sp.laserPower, 0) / 100 * parseInt(post.sScale);

  // empty string to store gcode
  var g = "";
  g += "; Operation " + index + ": " + operation + "\n";
  if (operation.indexOf('CNC') == 0 || operation.indexOf('Drill') == 0) {
    g += "; Endmill Diameter: " + finiteOr(cam.camToolDia, 6.35) + "\n";
  } else if (operation.indexOf('Plasma') == 0) {
    g += "; Plasma Kerf: " + finiteOr(cam.camPlasmaKerf, 0) + "\n";
  } else if (operation.indexOf('Laser') == 0) {
    g += "; Laser Spot Diameter: " + finiteOr(cam.camSpotSize, 0) + "\n";
  } else if (operation.indexOf('Drag') == 0) {
    g += "; Drag Knife Swivel Offset: " + finiteOr(cam.camDragOffset, 0) + "\n";
  } else if (operation.indexOf('Pen') == 0) {
    g += "; Pen Diameter: " + finiteOr(cam.camToolDia, 6.35) + "\n";
  }

  if (operation.indexOf('Pen') == 0) {
    if (cam.plotterType == "Z-Axis") {
      clearanceHeight = finiteOr(cam.camPenUpZ, 5);
    }
  }

  // Optimise gcode, send commands only when changed
  var isToolOn = false;
  var isAtClearanceHeight = false;
  var isFeedrateSpecifiedAlready = false;
  var isSeekrateSpecifiedAlready = false;
  var lastxyz = false;

  //todo: settings applet
  var g0 = post.g0;
  var g1 = post.g1;
  var sOnSeperateLine = post.sNewline; // Marlin, Stepcraft, Mach3, LinuxCNC
  var s = post.sCommand; // or Stepcraft:  M10 Qxxx, or LinuxCNC/Mach3: M67 E(PWMSigNo) Qxxx \n G1 Move \n M68 E(PWMSigNo) Q0
  var IHScommand = post.ihsGcode; // or "G0 " + clearanceHeight + "\nG38.2 Z-30 F100\nG10 P2 L1 Z0" // Plasma IHS

  if (toolpathGrp) {
    if (post.hasSpindle) {
      if (operation.indexOf('CNC') == 0 || operation.indexOf('Drill') == 0) {
        g += `M3 S` + spindleRpm + `; Start Spindle\n`
        g += `G4 P8; Wait 8 seconds for spindle to spin up to speed\n`
      }
    }

    if (operation.indexOf('Pen') == 0) {
      g += tooloff;
    }

    toolpathGrp.traverse(function(child) {
      var toolDia = toolpathGrp.userData.toolDia;
      if (toolDia < 0) {
        toolDia = toolDia * -1
      }
      if (child.type == "Line") {
        var xpos_offset = child.position.x;
        var ypos_offset = child.position.y;
        // let's create gcode for all points in line

        // Find longest segment

        // Keep the original uppercase coordinate comparison without mutating the input.
        var closed = child.geometry.vertices.length > 2 && child.geometry.vertices[0].X === child.geometry.vertices[child.geometry.vertices.length - 1].X && child.geometry.vertices[0].Y === child.geometry.vertices[child.geometry.vertices.length - 1].Y;

        if (child.geometry.vertices.length > 2) {
          if (!closed && operation.indexOf('Plasma') != 0) {
            var bestSegment = indexOfMax(child.geometry.vertices)
            var bestSegment = child.geometry.vertices.slice(0)
            var clone = child.geometry.vertices.slice(0);
            clone.splice(-1, 1) // remove the last point (as its the "go back to first point"-point which will just be a duplicate point after rotation)
            var optimisedVertices = rotateRight(clone, bestSegment)
            optimisedVertices.push(optimisedVertices[0]) // add back the "go back to first point"-point - from the new first point
          } else {
            var optimisedVertices = child.geometry.vertices.slice(0)
          }

        } else {
          var optimisedVertices = child.geometry.vertices.slice(0)
        }

        for (var i = 0; i < optimisedVertices.length; i++) {

          // Convert to World Coordinates

          if (i == 0) {
            var localPt2 = optimisedVertices[i + 1]; // The next point - used for ramp plunges
            var worldPt2 = toolpathGrp.localToWorld(localPt2.clone()); // The next point - used for ramp plunges
            var xpos2 = worldPt2.x // The next point - used for ramp plunges
            var ypos2 = worldPt2.y // The next point - used for ramp plunges
            if (child.geometry.type == "CircleGeometry") {
              xpos2 = (xpos2 + xpos_offset);
              ypos2 = (ypos2 + ypos_offset);
            }
            var zpos2 = worldPt2.z;
            if (zoffset) {
              zpos2 = zpos2 - zoffset;
            }
          }
          var localPt = optimisedVertices[i];
          var worldPt = toolpathGrp.localToWorld(localPt.clone());
          var xpos = worldPt.x
          var ypos = worldPt.y
          if (child.geometry.type == "CircleGeometry") {
            xpos = (xpos + xpos_offset);
            ypos = (ypos + ypos_offset);
          }
          var zpos = worldPt.z;
          if (zoffset) {
            zpos = zpos - zoffset;
          }

          // First Move To
          if (i == 0) {
            // first point in line where we start lasering/milling

            // calc g0 rate
            var seekrate;
            if (isSeekrateSpecifiedAlready) {
              seekrate = "";
            } else {
              if (rapidSpeed) {
                seekrate = " F" + rapidSpeed;
                isSeekrateSpecifiedAlready = true;
              } else {
                seekrate = "";
              }
            }

            if (lastxyz.x == xpos.toFixed(4) && lastxyz.y == ypos.toFixed(4)) {
            } else {
              // move to clearance height, at first points XY pos
              if (!isAtClearanceHeight) {
                g += "\n" + g0 + " Z" + clearanceHeight + "; move to z-safe height\n"; // Position Before Plunge!
              }
              g += g0 + seekrate;
              g += " X" + xpos.toFixed(4) + " Y" + ypos.toFixed(4) + "\n"; // Move to XY position

              if (operation.indexOf('Plasma') == 0) {
                // then plunge at G0 to Z0 (No need to go slow, air)

                // if the tool is not on, we need to turn it on
                if (!isToolOn) {
                  if (PlasmaIHS == "Yes") {
                    g += IHScommand + "\n";
                  }

                  g += "\n" + g0 + " Z" + finiteOr(cam.camPlasmaPierceHeight, 0) + "; Move to Pierce Height\n"; // Move to Pierce Height

                  if (toolon) {
                    g += toolon
                    g += '; Tool On\n'
                  } else {
                    // Nothing - most of the firmwares use G0 = move, G1 = cut and doesnt need a toolon/tooloff command
                  };
                  isToolOn = true;

                  if (finiteOr(cam.camPlasmaPierceDelay, 0) != 0) {
                    g += "G4 P" + finiteOr(cam.camPlasmaPierceDelay, 0) + "; Pierce Delay\n"
                  }

                }

              } else if (operation.indexOf('Pen') == 0) {
                if (!isToolOn) {
                  if (toolon) {
                    g += toolon
                    g += '; Tool On\n'
                  } else {
                    // Nothing - most of the firmwares use G0 = move, G1 = cut and doesnt need a toolon/tooloff command
                  };
                  isToolOn = true;
                }
              } else {
                // then plunge at G0 to Z0 (No need to go slow, air)
                g += "\n" + g0 + " Z0\n"; // G0 to Z0 then Plunge!
              }
            }

            // then G1 plunge into material if not a pen

            if (!operation.indexOf('Pen') == 0) {
              if (!rampplunge) {
                g += g1 + " F" + plungeSpeed + " Z" + zpos.toFixed(4) + "; Direct Plunge\n "; // Plunge!!!!
              } else {
                var d = distanceFormula(xpos, xpos2, ypos, ypos2)
                if (d > (toolDia * 5)) {
                  // We can do ramp in our own little space - easiest
                  var deltaX = xpos2 - xpos;
                  var deltaY = ypos2 - ypos;
                  // get the line angle
                  var ang = Math.atan2(deltaY, deltaX);
                  // convert it to degrees for later math with addDegree
                  ang = ang * 180 / Math.PI;

                  var npt = [xpos, ypos]
                  npt = newPointFromDistanceAndAngle(npt, ang, (toolDia * 5));
                  if (lastxyz.z) {
                    var zdelta = zpos - lastxyz.z;
                  } else {
                    var zdelta = zpos - 0;
                  }
                  if (lastxyz.z) {
                    g += "\n" + g0 + " Z" + lastxyz.z + "; Position for Plunge\n "; // G0 to Z0 then Plunge!
                  } else {
                    g += "\n" + g0 + " Z" + 0 + "; Position for Plunge\n"; // G0 to Z0 then Plunge!
                  }
                  g += g1 + " F" + plungeSpeed;
                  g += " X" + npt[0].toFixed(4) + " Y" + npt[1].toFixed(4) + " Z" + (zpos - (zdelta / 2)).toFixed(4) + "\n"; // Move to XY position
                  g += g1 + " F" + plungeSpeed;
                  g += " X" + xpos.toFixed(4) + " Y" + ypos.toFixed(4) + " Z" + zpos.toFixed(4) + "\n"; // Move to XY position
                } else {
                  // Too short, either include next segment or something else
                }
              }
              isAtClearanceHeight = false;
            }

          } else {
            // we are in a non-first line so this is normal moving

            // do g1 @ feedrate move
            var feedrate;
            if (isFeedrateSpecifiedAlready) {} else {
              if (cutSpeed) {
                feedrate = " F" + cutSpeed;
                isFeedrateSpecifiedAlready = true;
              } else {
                feedrate = "";
              }
            }

            if (operation.indexOf('Pen') == 0) {
              g += g1 + feedrate;
              g += " X" + xpos.toFixed(4);
              g += " Y" + ypos.toFixed(4);
              g += "\n";
            } else if (sOnSeperateLine) {
              g += s + laserPwr + "\n";
              g += g1 + feedrate;
              g += " X" + xpos.toFixed(4);
              g += " Y" + ypos.toFixed(4);
              g += " Z" + zpos.toFixed(4) + "\n";
            } else {
              g += g1 + feedrate;
              g += " X" + xpos.toFixed(4);
              g += " Y" + ypos.toFixed(4);
              g += " Z" + zpos.toFixed(4);

              if (post.hasSpindle) {
                if (operation.indexOf('CNC') == 0 || operation.indexOf('Drill') == 0) {
                  g += " " + s + spindleRpm + "\n";
                }
              } else {
                g += " " + s + laserPwr + "\n";
              }

            }
            // end move
          }
          lastxyz = {
            x: xpos.toFixed(4),
            y: ypos.toFixed(4),
            z: zpos.toFixed(4)
          }
        } //end child

        // make feedrate not have to be specified again on next line if there is one already
        isFeedrateSpecifiedAlready = false;
        isToolOn = false;

        // tool off
        if (tooloff) {
          g += tooloff
          g += '; Tool Off\n'
        }
      } // end inflatepate/pocket/entity
      // move to clearance height, at first points XY pos
    });
  }
  if (!isAtClearanceHeight) {
    g += "; retracting back to z-safe";
    g += "\n" + g0 + " Z" + clearanceHeight + "\n"; // Position Before Plunge!
  }
  return g;
};

/** @param {object} tp @param {number} index @param {Post} post */
function toolpathGcode(tp, index, post = {}) {
  const cam = tp.userData;
  if (cam.camOperation == undefined) return '';
  post = withPostDefaults(post);
  const operation = cam.camOperation;
  const plunge = finiteOr(cam.camPlungerate, 300);
  const sp = {
    feed: operation.indexOf('Drill') == 0 ? plunge : cam.camFeedrate,
    plunge,
    spindleRpm: cam.camSpindleRpm,
    laserPower: cam.camLaserPower,
    rapidSpeed: post.rapidSpeed,
    toolOn: '',
    toolOff: '',
    zClearance: cam.camZClearance,
    zOffset: false,
    plasmaIHS: cam.camPlasmaIHS,
    rampPlunge: cam.tRampPlunge == 'Yes'
  };

  if (operation.indexOf('Pen') == 0) {
    if (cam.plotterType == 'Z-Axis') {
      sp.toolOn = 'G0 Z' + finiteOr(cam.camPenDownZ, 0) + ' ; Activate Pen';
      sp.toolOff = 'G0 Z' + finiteOr(cam.camPenUpZ, 5) + ' ; Lift Pen';
    } else {
      var penMoveTime = finiteOr(cam.camPenTime, 0) / 1000;
      sp.toolOn = 'M3S' + finiteOr(cam.camPenDown, 0) + '\nG4 P' + penMoveTime + '; Move Servo';
      sp.toolOff = 'M3S' + finiteOr(cam.camPenUp, 255) + '\nG4 P' + penMoveTime + '; Move Servo';
    }
    sp.zClearance = 0;
  }

  if (operation.indexOf('Plasma') == 0) {
    sp.toolOn = 'M3S' + post.sScale;
    sp.toolOff = 'M5';
  }

  const gcode = generateGcode(tp, index, sp, post);
  const passes = finiteOr(cam.camPasses, 0);
  if (parseInt(passes) && operation.indexOf('Laser') == 0) {
    var g = '';
    for (var k = 0; k < passes; k++) {
      g += '; Pass ' + k + '\n';
      g += gcode;
    }
    return g;
  }
  return gcode;
}

/** @param {string[]} parts @param {Post} post @param {string} stamp */
function assembleProgram(parts, post = {}, stamp = '') {
  post = withPostDefaults(post);
  var g = '; GCODE Generated by cb-engine (based on OpenBuilds CAM) ' + stamp + '\nG21 ; mm-mode\n';
  if (post.startGcode) {
    g += post.startGcode;
    g += '\n';
  }
  for (const part of parts) {
    g += part;
  }
  g += '\n';
  if (post.endGcode) {
    g += post.endGcode;
  }
  return g;
}

module.exports = { generateGcode, toolpathGcode, assembleProgram };
