// Bundle the desktop app with esbuild:
//   dist/app.mjs      main process (with the core); `electron` stays external
//   dist/smoke.mjs    main process + the UI smoke test (not in --production)
//   dist/preload.cjs  sandboxed preload (CommonJS, only requires `electron`)
//   dist/renderer/    the page: index.html, styles.css, app.js, logo
// --production minifies and drops source maps.

import { build } from 'esbuild';
import type { BuildOptions } from 'esbuild';
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const assets = join(root, '..', '..', 'assets');
const production = process.argv.includes('--production');
const dist = join(root, 'dist');

rmSync(dist, { recursive: true, force: true });
mkdirSync(join(dist, 'renderer'), { recursive: true });

const common = {
  absWorkingDir: root,
  bundle: true,
  // Resolve @tuggo/core to its TypeScript sources (the "source" export).
  conditions: ['source'],
  sourcemap: production ? false : 'linked',
  minify: production,
  legalComments: 'none',
  logLevel: 'warning',
} satisfies BuildOptions;

await Promise.all([
  build({
    ...common,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    external: ['electron'],
    entryPoints: production ? { app: 'src/app.ts' } : { app: 'src/app.ts', smoke: 'src/smoke.ts' },
    outdir: 'dist',
    outExtension: { '.js': '.mjs' },
  }),
  build({ ...common, platform: 'browser', format: 'cjs', target: 'chrome130', external: ['electron'], entryPoints: ['src/preload.ts'], outfile: 'dist/preload.cjs' }),
  build({ ...common, platform: 'browser', format: 'iife', target: 'chrome130', entryPoints: ['renderer/app.ts'], outfile: 'dist/renderer/app.js' }),
]);

copyFileSync(join(root, 'renderer', 'index.html'), join(dist, 'renderer', 'index.html'));
copyFileSync(join(root, 'renderer', 'styles.css'), join(dist, 'renderer', 'styles.css'));
copyFileSync(join(assets, 'logo.svg'), join(dist, 'renderer', 'logo.svg'));
copyFileSync(join(assets, 'icon.png'), join(dist, 'renderer', 'logo.png'));
