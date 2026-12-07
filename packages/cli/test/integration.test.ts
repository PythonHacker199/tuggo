// End-to-end tests: run the real CLI against throwaway repositories in the
// OS temp folder. A local bare repository plays the role of GitHub, so these
// tests never touch the network or anyone's GitHub account.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const BIN = fileURLToPath(new URL('../src/bin.ts', import.meta.url));
const TOKEN = 'gh' + 'p_' + 'Q7w'.repeat(12); // fake, assembled at runtime

let base: string;
let env: NodeJS.ProcessEnv;
let counter = 0;

before(() => {
  base = mkdtempSync(join(tmpdir(), 'pushpilot-test-'));
  const home = join(base, 'home');
  mkdirSync(home);
  const globalConfig = join(home, '.gitconfig');
  writeFileSync(globalConfig, [
    '[user]', '\tname = Test User', '\temail = test@example.com',
    '[init]', '\tdefaultBranch = main',
    '[commit]', '\tgpgsign = false',
    '[core]', '\tautocrlf = false', '',
  ].join('\n'));
  env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    GH_CONFIG_DIR: join(home, 'gh'),
    NO_COLOR: '1',
  };
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
});

after(() => {
  try {
    rmSync(base, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // Temp folder cleanup is best-effort (Windows can hold file locks briefly).
  }
});

function makeRepo(files: Record<string, string> = {}) {
  const dir = join(base, `repo-${++counter}`);
  mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  return dir;
}

function git(cwd: string, ...args: string[]) {
  return spawnSync('git', args, { cwd, env, encoding: 'utf8' });
}

function cli(cwd: string, args: string[], input = '') {
  return spawnSync(process.execPath, ['--conditions=source', BIN, ...args], { cwd, env, input, encoding: 'utf8', timeout: 60_000 });
}

test('scan blocks a staged secret and never prints it', () => {
  const repo = makeRepo({ '.env': `GITHUB_TOKEN=${TOKEN}\n`, 'app.js': 'console.log("hi")\n' });
  git(repo, 'add', '.env', 'app.js');
  const r = cli(repo, ['scan']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /\.env/);
  assert.ok(!r.stdout.includes(TOKEN) && !r.stderr.includes(TOKEN), 'token leaked into output');

  git(repo, 'rm', '--cached', '-q', '.env');
  const clean = cli(repo, ['scan']);
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  assert.match(clean.stdout, /No secrets found/);
});

test('doctor is read-only', () => {
  const repo = makeRepo({ 'a.txt': 'a\n' });
  const before = git(repo, 'status', '--porcelain').stdout;
  const r = cli(repo, ['doctor']);
  assert.ok([0, 1].includes(r.status ?? -1), r.stdout + r.stderr);
  assert.match(r.stdout, /Git installed/);
  assert.match(r.stdout, /Commit name set/);
  assert.equal(git(repo, 'status', '--porcelain').stdout, before);
});

test('doctor flags a committed .env file', () => {
  const repo = makeRepo({ '.env': 'A=1\n' });
  git(repo, 'add', '.env');
  git(repo, 'commit', '-q', '-m', 'oops');
  const r = cli(repo, ['doctor']);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /Secret-looking file is committed: \.env/);
});

test('push --dry-run changes nothing', () => {
  const repo = makeRepo({ 'app.js': 'console.log("hi")\n' });
  const before = git(repo, 'status', '--porcelain').stdout;
  // answers: stage all, commit message, "not now" for GitHub
  const r = cli(repo, ['push', '--dry-run'], '1\nInitial commit\n3\n');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /git add -A/);
  assert.match(r.stdout, /git commit -m "Initial commit"/);
  assert.ok(!existsSync(join(repo, '.gitignore')), '.gitignore must not be created in dry run');
  assert.equal(git(repo, 'status', '--porcelain').stdout, before);
  assert.notEqual(git(repo, 'rev-parse', '--verify', '-q', 'HEAD').status, 0, 'no commit expected');
});

test('push blocks a secret and commits nothing when the user stops', () => {
  const repo = makeRepo({ 'config.js': `export const token = "${TOKEN}";\n` });
  // answers: stage all, then "Stop – I will fix it myself"
  const r = cli(repo, ['push', '--yes'], '1\n3\n');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /Blocked/);
  assert.ok(!r.stdout.includes(TOKEN) && !r.stderr.includes(TOKEN), 'token leaked into output');
  assert.notEqual(git(repo, 'rev-parse', '--verify', '-q', 'HEAD').status, 0, 'nothing may be committed');
});

test('push removes a secret file from the commit, ignores it, and pushes the rest', () => {
  const remote = join(base, `remote-${++counter}.git`);
  spawnSync('git', ['init', '-q', '--bare', remote], { env });
  const repo = makeRepo({ 'app.js': 'console.log("hi")\n', 'README.md': '# Demo\n' });
  writeFileSync(join(repo, 'creds.txt'), `token ${TOKEN}\n`);
  git(repo, 'remote', 'add', 'origin', remote);

  // answers: stage all, unstage + ignore the secret file, commit message
  const r = cli(repo, ['push', '--yes'], '1\n1\nFirst commit\n');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(!r.stdout.includes(TOKEN) && !r.stderr.includes(TOKEN), 'token leaked into output');

  const files = spawnSync('git', ['--git-dir', remote, 'ls-tree', '-r', '--name-only', 'main'], { env, encoding: 'utf8' }).stdout;
  assert.match(files, /app\.js/);
  assert.match(files, /README\.md/);
  assert.match(files, /\.gitignore/);
  assert.doesNotMatch(files, /creds\.txt/);

  const ignore = spawnSync('git', ['--git-dir', remote, 'show', 'main:.gitignore'], { env, encoding: 'utf8' }).stdout;
  assert.match(ignore, /^\/creds\.txt$/m);
  assert.match(ignore, /^\.env$/m);

  // Running again: nothing to do.
  const again = cli(repo, ['push', '--yes']);
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.match(again.stdout, /up to date/);
});

test('push refuses to turn the home folder into a repository', () => {
  const home = join(base, 'home');
  const r = spawnSync(process.execPath, ['--conditions=source', BIN, 'push'], {
    cwd: home, env: { ...env, HOME: home, USERPROFILE: home }, input: '', encoding: 'utf8', timeout: 60_000,
  });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /home folder/);
  assert.ok(!existsSync(join(home, '.git')));
});
