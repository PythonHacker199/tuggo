// Bundle the CLI (and the core it imports) into one ES module, dist/bin.js, so
// the npm package `tuggo` has zero dependencies. Not minified: anyone can read
// exactly what the tool does.

import { build } from 'esbuild';
import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

// Old per-file output from tsc; only the bundle is shipped now.
rmSync(new URL('../dist', import.meta.url), { recursive: true, force: true });

await build({
  absWorkingDir: root,
  entryPoints: ['src/bin.ts'],
  outfile: 'dist/bin.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  // Resolve @tuggo/core to its TypeScript sources (the "source" export).
  conditions: ['source'],
  legalComments: 'none',
  logLevel: 'warning',
});
console.log('Built CLI bundle (dist/bin.js).');
