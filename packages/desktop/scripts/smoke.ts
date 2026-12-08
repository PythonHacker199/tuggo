// Starts the desktop app on a throwaway repository and lets src/smoke.ts drive
// the window. Uses its own Git config and profile, so your settings are
// untouched; no network is used. TUGGO_SMOKE_SHOW=1 shows the window.

import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const electron = createRequire(import.meta.url)('electron') as string;

const base = mkdtempSync(join(tmpdir(), 'tuggo-desktop-'));
const home = join(base, 'home');
mkdirSync(home);
const gitconfig = join(home, '.gitconfig');
writeFileSync(gitconfig, ['[user]', '\tname = Test User', '\temail = test@example.com', '[init]', '\tdefaultBranch = main', '[commit]', '\tgpgsign = false', '[core]', '\tautocrlf = false', ''].join('\n'));
const env: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1', GH_CONFIG_DIR: join(home, 'gh'), GIT_TERMINAL_PROMPT: '0' };
delete env.GH_TOKEN;
delete env.GITHUB_TOKEN;
delete env.ELECTRON_RUN_AS_NODE;

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
}

// One commit, then an unsaved change that contains a (fake) token.
const repo = join(base, 'app');
mkdirSync(repo);
git(repo, 'init', '-b', 'main');
writeFileSync(join(repo, 'config.js'), 'export const name = "app";\n');
git(repo, 'add', 'config.js');
git(repo, 'commit', '-m', 'Initial commit');
const secret = 'gh' + 'p_' + 'Q7w'.repeat(12); // fake, assembled at runtime
writeFileSync(join(repo, 'config.js'), `export const name = "app";\nconst key = "${secret}";\n`);

const child = spawn(electron, [join(root, 'dist', 'smoke.mjs')], {
  cwd: root,
  env: { ...env, TUGGO_SMOKE_REPO: repo, TUGGO_SMOKE_SECRET: secret },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let out = '';
child.stdout.on('data', (d: Buffer) => {
  out += d.toString();
  process.stdout.write(d);
});
child.stderr.on('data', (d: Buffer) => {
  const s = d.toString();
  // Chromium's own start-up chatter is not ours.
  if (!/DevTools|GPU|gpu_|dxgi|Gtk|dbus|cache_util|disk_cache/i.test(s)) process.stderr.write(d);
});
child.on('exit', (code) => {
  rmSync(base, { recursive: true, force: true });
  const passed = code === 0 && out.includes('SMOKE PASS');
  if (!passed) console.error(`Desktop smoke test failed (exit code ${code}).`);
  process.exit(passed ? 0 : 1);
});
