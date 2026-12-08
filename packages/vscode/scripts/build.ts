// Bundle the extension (and the core it imports) into one CommonJS file that
// VS Code loads. `vscode` is provided by VS Code itself. --tests also bundles
// the extension tests; --production minifies and drops source maps.

import { build } from 'esbuild';
import type { BuildOptions } from 'esbuild';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const production = process.argv.includes('--production');
const tests = process.argv.includes('--tests');

const common = {
  absWorkingDir: root,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['vscode'],
  // Resolve @pushpilot/core to its TypeScript sources (the "source" export).
  conditions: ['source'],
  sourcemap: production ? false : 'linked',
  minify: production,
  legalComments: 'none',
  logLevel: 'warning',
} satisfies BuildOptions;

await build({ ...common, entryPoints: ['src/extension.ts'], outfile: 'dist/extension.cjs' });
if (tests) await build({ ...common, entryPoints: ['test-e2e/suite.ts'], outfile: 'dist-test/suite.cjs' });
console.log(`Built ${production ? 'production ' : ''}extension${tests ? ' and tests' : ''}.`);
