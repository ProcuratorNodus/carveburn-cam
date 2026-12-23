// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const repoRoot = path.resolve(__dirname, '../..');
const libraries = [
  '/lib/clipperjs/clipper_unminified.js',
  '/lib/threejs/three.min.js',
  '/lib/gl-matrix.js',
  '/lib/tbfleming/web-cam-cpp.js'
];

function loadLegacy({ preview = true } = {}) {
  let handler;
  let pendingResolve;
  const loaded = new Set();
  const noop = () => {};

  function runFile(file) {
    const filename = path.join(repoRoot, file);
    vm.runInContext(fs.readFileSync(filename, 'utf8'), context, { filename });
  }

  function importScripts(...files) {
    for (const file of files) {
      if (!libraries.includes(file)) {
        throw new Error('Unexpected worker library: ' + file);
      }
      if (!loaded.has(file)) {
        runFile(file);
        loaded.add(file);
      }
    }
  }

  const context = vm.createContext({
    navigator: { userAgent: 'Chrome', appName: 'Netscape' },
    importScripts,
    showAlert: noop,
    console: { log: noop, info: noop, warn: noop, error: noop, time: noop, timeEnd: noop },
    addEventListener(type, listener) {
      if (type === 'message') {
        handler = listener;
      }
    },
    postMessage(message) {
      if (!message.toolpath || !pendingResolve) {
        return;
      }

      // Follow the app's ObjectLoader sequence for the nested toolpath groups.
      const loader = new context.THREE.ObjectLoader();
      const object = loader.parse(JSON.parse(message.toolpath));
      if (object.userData.inflated) {
        object.userData.inflated = loader.parse(object.userData.inflated);
        const inflated = object.userData.inflated;
        if (inflated.userData.pretty) {
          inflated.userData.pretty = loader.parse(inflated.userData.pretty);
        }
      }
      pendingResolve(object);
      pendingResolve = undefined;
    }
  });

  // In browser workers, self is the global object. Clipper installs itself there.
  context.self = context;
  importScripts(...libraries);
  runFile('workers/toolpath/worker/toolpathworker.js');

  function runWorker(toolpathJson, index) {
    return new Promise((resolve, reject) => {
      pendingResolve = resolve;
      try {
        // The legacy message handler computes and posts its result synchronously.
        // The worker's performance flag skips only browser stroke meshes.
        // Cutting lines (including tabs) still follow the same worker path.
        handler({ data: { data: { toolpath: toolpathJson, index, performanceLimit: !preview } } });
        if (pendingResolve) {
          reject(new Error('Toolpath worker returned without posting a toolpath'));
        }
      } finally {
        pendingResolve = undefined;
      }
    });
  }

  return { THREE: context.THREE, runWorker };
}

module.exports = { loadLegacy };
