// End-to-end tests for the everyday commands (phase 2): status, save, diff,
// history, branch, pull and sync. A local bare repository plays GitHub, and a
// second clone plays "someone else" pushing changes. No network is used.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const BIN = fileURLToPath(new URL('../src/bin.ts', import.meta.url));
const TOKEN = 'gh' + 'p_' + 'K4m'.repeat(12); // fake, assembled at runtime

let base: string;
let env: NodeJS.ProcessEnv;
let counter = 0;

before(() => {
  base = mkdtempSync(join(tmpdir(), 'pushpilot-everyday-'));
  const home = join(base, 'home');
  mkdirSync(home);
  const globalConfig = join(home, '.gitconfig');
  writeFileSync(globalConfig, [
    '[user]', '\tname = Test User', '\temail = test@example.com',
    '[init]', '\tdefaultBranch = main',
    '[commit]', '\tgpgsign = false',
    '[core]', '\tautocrlf = false',
    '[pull]', '\trebase = false', '',
  ].join('\n'));
  env = { ...process.env, GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: '1', GH_CONFIG_DIR: join(home, 'gh'), NO_COLOR: '1' };
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
});

after(() => {
  try {
    rmSync(base, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // Best-effort cleanup.
  }
});

function git(cwd: string, ...args: string[]) {
  return spawnSync('git', args, { cwd, env, encoding: 'utf8' });
}

function ok(cwd: string, ...args: string[]): string {
  const r = git(cwd, ...args);
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout;
}

function cli(cwd: string, args: string[], input = '') {
  return spawnSync(process.execPath, ['--conditions=source', BIN, ...args], { cwd, env, input, encoding: 'utf8', timeout: 60_000 });
}

function write(dir: string, file: string, content: string): void {
  const path = join(dir, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function makeRepo(files: Record<string, string> = {}, { commit = false } = {}): string {
  const dir = join(base, `repo-${++counter}`);
  mkdirSync(dir);
  ok(dir, 'init', '-q', '-b', 'main');
  for (const [name, content] of Object.entries(files)) write(dir, name, content);
  if (commit) {
    ok(dir, 'add', '-A');
    ok(dir, 'commit', '-q', '-m', 'Initial commit');
  }
  return dir;
}

function commitFile(dir: string, file: string, content: string, message: string): void {
  write(dir, file, content);
  ok(dir, 'add', '--', file);
  ok(dir, 'commit', '-q', '-m', message);
}

/** "Me" (a repo with GitHub as origin) and "them" (another clone of the same GitHub repo). */
function pair(files: Record<string, string> = { 'shared.txt': 'one\ntwo\nthree\n' }) {
  const remote = join(base, `github-${++counter}.git`);
  ok(base, 'init', '-q', '--bare', '-b', 'main', remote);
  const me = makeRepo(files, { commit: true });
  ok(me, 'remote', 'add', 'origin', remote);
  ok(me, 'push', '-q', '-u', 'origin', 'main');
  const them = join(base, `them-${counter}`);
  ok(base, 'clone', '-q', remote, them);
  return { remote, me, them };
}

const remoteFiles = (remote: string): string => ok(base, '--git-dir', remote, 'ls-tree', '-r', '--name-only', 'main');
const lastSubject = (dir: string): string => ok(dir, 'log', '-1', '--format=%s').trim();

// ---------------------------------------------------------------------------

test('status --json describes the repository and suggests the next step', () => {
  const repo = makeRepo({ 'app.js': 'console.log(1)\n' });
  const r = cli(repo, ['status', '--json']);
  assert.equal(r.status, 0, r.stderr);
  const s = JSON.parse(r.stdout);
  assert.equal(s.branch, 'main');
  assert.equal(s.hasCommits, false);
  assert.equal(s.counts.untracked, 1);
  assert.equal(s.next.command, 'pushpilot save');
});

test('bare pushpilot inside a repository shows the overview', () => {
  const repo = makeRepo({ 'a.txt': 'a\n' }, { commit: true });
  const r = cli(repo, []);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /On branch main/);
  assert.match(r.stdout, /No unsaved changes/);
});

test('--json is refused for commands that change things', () => {
  const repo = makeRepo({ 'a.txt': 'a\n' });
  const r = cli(repo, ['save', '--json']);
  assert.equal(r.status, 2);
});

test('save suggests a Conventional Commit message from the files', () => {
  const repo = makeRepo({ 'README.md': '# Demo\n' }, { commit: true });
  write(repo, 'src/auth/login.js', 'export const login = () => true;\n');
  // answers: stage all, accept the suggested message
  const r = cli(repo, ['save', '--yes'], '1\n\n');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(lastSubject(repo), 'feat(auth): add login.js');
});

test('save asks fix-or-refactor when only source files changed', () => {
  const repo = makeRepo({ 'app.js': 'let a = 1;\n' }, { commit: true });
  write(repo, 'app.js', 'let a = 2;\n');
  // answers: stage all, type 3 = refactor, accept message
  const r = cli(repo, ['save', '--yes'], '1\n3\n\n');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(lastSubject(repo), 'refactor: update app.js');
});

test('save still blocks secrets', () => {
  const repo = makeRepo({ 'a.txt': 'a\n' }, { commit: true });
  write(repo, 'config.js', `export const token = "${TOKEN}";\n`);
  // answers: stage all, then "Stop – I will fix it myself"
  const r = cli(repo, ['save', '--yes'], '1\n3\n');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /Blocked/);
  assert.ok(!r.stdout.includes(TOKEN) && !r.stderr.includes(TOKEN), 'token leaked');
  assert.equal(lastSubject(repo), 'Initial commit');
});

test('diff shows changes but never a secret', () => {
  const repo = makeRepo({ 'config.js': 'export const a = 1;\n' }, { commit: true });
  write(repo, 'config.js', `export const a = 1;\nexport const token = "${TOKEN}";\n`);
  write(repo, 'new.txt', 'hello\n');
  const r = cli(repo, ['diff']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /config\.js/);
  assert.match(r.stdout, /new\.txt/);
  assert.ok(!r.stdout.includes(TOKEN), 'token leaked in diff');

  const j = cli(repo, ['diff', '--json']);
  const data = JSON.parse(j.stdout);
  assert.equal(data.files[0].path, 'config.js');
  assert.equal(data.files[0].added, 1);
  assert.deepEqual(data.untracked, ['new.txt']);
  assert.ok(!j.stdout.includes(TOKEN), 'token leaked in diff --json');
});

test('history lists commits, newest first', () => {
  const repo = makeRepo({ 'a.txt': 'a\n' }, { commit: true });
  commitFile(repo, 'b.txt', 'b\n', 'feat: add b');
  const r = cli(repo, ['history', '--json', '-n', '5']);
  assert.equal(r.status, 0, r.stderr);
  const commits = JSON.parse(r.stdout);
  assert.deepEqual(commits.map((c: { subject: string }) => c.subject), ['feat: add b', 'Initial commit']);
  const text = cli(repo, ['history']);
  assert.match(text.stdout, /feat: add b/);
});

test('branch: create, switch, and delete only with the right confirmation', () => {
  const repo = makeRepo({ 'a.txt': 'a\n' }, { commit: true });
  assert.equal(cli(repo, ['branch', 'new', 'feature', '--yes']).status, 0);
  assert.equal(ok(repo, 'branch', '--show-current').trim(), 'feature');
  commitFile(repo, 'f.txt', 'f\n', 'feat: f');

  assert.equal(cli(repo, ['branch', 'switch', 'main', '--yes']).status, 0);
  assert.equal(ok(repo, 'branch', '--show-current').trim(), 'main');

  const list = JSON.parse(cli(repo, ['branch', '--json']).stdout);
  assert.deepEqual(list.map((b: { name: string }) => b.name).sort(), ['feature', 'main']);

  // "feature" has work that is nowhere else: the exact name must be typed, even with --yes.
  const refused = cli(repo, ['branch', 'delete', 'feature', '--yes'], 'yes\n');
  assert.equal(refused.status, 1, refused.stdout);
  assert.equal(git(repo, 'rev-parse', '-q', '--verify', 'refs/heads/feature').status, 0, 'branch must survive');

  const deleted = cli(repo, ['branch', 'delete', 'feature', '--yes'], 'feature\n');
  assert.equal(deleted.status, 0, deleted.stdout + deleted.stderr);
  assert.notEqual(git(repo, 'rev-parse', '-q', '--verify', 'refs/heads/feature').status, 0);

  // A merged branch is deleted with a normal approval.
  ok(repo, 'branch', 'done-work');
  assert.equal(cli(repo, ['branch', 'delete', 'done-work', '--yes']).status, 0);
  assert.equal(cli(repo, ['branch', 'new', 'bad name', '--yes']).status, 1);
});

test('pull fast-forwards when GitHub is ahead', () => {
  const { me, them } = pair();
  commitFile(them, 'theirs.txt', 'hi\n', 'feat: theirs');
  ok(them, 'push', '-q');

  const r = cli(me, ['pull', '--yes']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(existsSync(join(me, 'theirs.txt')));
  assert.equal(lastSubject(me), 'feat: theirs');
});

test('pull refuses while there are unsaved changes, and changes nothing', () => {
  const { me, them } = pair();
  commitFile(them, 'theirs.txt', 'hi\n', 'feat: theirs');
  ok(them, 'push', '-q');
  write(me, 'shared.txt', 'local edit\n');

  const r = cli(me, ['pull', '--yes']);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /unsaved change/);
  assert.ok(!existsSync(join(me, 'theirs.txt')));
  assert.equal(readFileSync(join(me, 'shared.txt'), 'utf8'), 'local edit\n');
});

test('sync merges diverged work and pushes it', () => {
  const { remote, me, them } = pair();
  commitFile(them, 'theirs.txt', 'hi\n', 'feat: theirs');
  ok(them, 'push', '-q');
  commitFile(me, 'mine.txt', 'mine\n', 'feat: mine');

  // answer: merge (the default)
  const r = cli(me, ['sync', '--yes'], '\n');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const files = remoteFiles(remote);
  assert.match(files, /mine\.txt/);
  assert.match(files, /theirs\.txt/);
  const status = JSON.parse(cli(me, ['status', '--json']).stdout);
  assert.equal(status.ahead, 0);
  assert.equal(status.behind, 0);
});

test('sync can rebase instead, keeping history linear', () => {
  const { me, them } = pair();
  commitFile(them, 'theirs.txt', 'hi\n', 'feat: theirs');
  ok(them, 'push', '-q');
  commitFile(me, 'mine.txt', 'mine\n', 'feat: mine');

  const r = cli(me, ['sync', '--yes'], '2\n');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(ok(me, 'rev-list', '--merges', '--count', 'HEAD').trim(), '0');
  assert.equal(ok(me, 'log', '-2', '--format=%s').trim().split(/\r?\n/).join('|'), 'feat: mine|feat: theirs');
});

test('sync stops on a conflict, keeps both versions, and save finishes the merge', () => {
  const { remote, me, them } = pair();
  commitFile(them, 'shared.txt', 'one\nTHEIRS\nthree\n', 'fix: theirs');
  ok(them, 'push', '-q');
  commitFile(me, 'shared.txt', 'one\nMINE\nthree\n', 'fix: mine');

  const r = cli(me, ['sync', '--yes'], '\n');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /conflict/i);
  assert.match(r.stdout, /shared\.txt/);
  assert.match(r.stdout, /git merge --abort/);
  const conflicted = readFileSync(join(me, 'shared.txt'), 'utf8');
  assert.match(conflicted, /<<<<<<< /);
  assert.match(conflicted, /MINE/);
  assert.match(conflicted, /THEIRS/);

  // Saving while markers remain is refused.
  const early = cli(me, ['save', '--yes'], '1\n\n');
  assert.equal(early.status, 1, early.stdout);
  assert.match(early.stdout, /merge conflicts/);

  // Fix the file, then save (finishes the merge) and sync (uploads it).
  write(me, 'shared.txt', 'one\nMINE and THEIRS\nthree\n');
  const saved = cli(me, ['save', '--yes'], '1\n\n');
  assert.equal(saved.status, 0, saved.stdout + saved.stderr);
  assert.equal(ok(me, 'rev-list', '--merges', '--count', 'HEAD').trim(), '1');

  const synced = cli(me, ['sync', '--yes']);
  assert.equal(synced.status, 0, synced.stdout + synced.stderr);
  assert.equal(ok(base, '--git-dir', remote, 'show', 'main:shared.txt'), 'one\nMINE and THEIRS\nthree\n');
});

test('sync with nothing new says so and changes nothing', () => {
  const { me } = pair();
  const head = ok(me, 'rev-parse', 'HEAD');
  const r = cli(me, ['sync', '--yes']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /up to date/);
  assert.equal(ok(me, 'rev-parse', 'HEAD'), head);
});

test('sync --dry-run shows the plan and changes nothing', () => {
  const { remote, me, them } = pair();
  commitFile(them, 'theirs.txt', 'hi\n', 'feat: theirs');
  ok(them, 'push', '-q');
  ok(me, 'fetch', '-q');
  commitFile(me, 'mine.txt', 'mine\n', 'feat: mine');
  const head = ok(me, 'rev-parse', 'HEAD');

  const r = cli(me, ['sync', '--dry-run'], '\n');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /git merge --no-edit origin\/main/);
  assert.match(r.stdout, /git push origin HEAD:refs\/heads\/main/);
  assert.equal(ok(me, 'rev-parse', 'HEAD'), head);
  assert.doesNotMatch(remoteFiles(remote), /mine\.txt/);
});
