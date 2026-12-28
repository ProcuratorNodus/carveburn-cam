// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const { parseArgs } = require('node:util');
const { runDesign } = require('../src/job');

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      design: { type: 'string' },
      profile: { type: 'string' },
      tools: { type: 'string' },
      out: { type: 'string' },
      stamp: { type: 'string' }
    }
  });
  if (positionals.length !== 1 || positionals[0] !== 'run' ||
      !values.design || !values.profile || !values.tools || !values.out) {
    throw new Error('Usage: cb-engine run --design <p> --profile <p> --tools <p> --out <dir> [--stamp <text>]');
  }
  const result = await runDesign({
    designPath: values.design, profilePath: values.profile, toolsPath: values.tools,
    outDir: values.out, stamp: values.stamp
  });
  // The full result lives in the published directory. A refusal is also
  // visible when the destination already exists or a UUID cannot be read.
  console.log(JSON.stringify({ ok: result.ok, checks: result.checks, estimateMin: result.estimateMin, placement: result.placement }));
  if (!result.ok) process.exitCode = 1;
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
