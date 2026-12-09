// Tests for the desktop controller and protocol, without Electron: real Git in
// a throwaway repository, and scripted answers in place of the window.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createController, createDesktopInteraction, stepView } from '../src/controller.ts';
import { ACTIONS, isActionId, isValidAnswer, nextActionId } from '../src/protocol.ts';
import type { Answer, LogLine, Prompt } from '../src/protocol.ts';
import { consoleCommandLine, terminalLaunch } from '../src/terminal.ts';

let base: string;
let repo: string;
const TOKEN = 'gh' + 'p_' + 'K4m'.repeat(12); // fake, assembled at runtime

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

before(() => {
  base = mkdtempSync(join(tmpdir(), 'tuggo-desktop-test-'));
  const gitconfig = join(base, '.gitconfig');
  writeFileSync(gitconfig, ['[user]', '\tname = Test User', '\temail = test@example.com', '[init]', '\tdefaultBranch = main', '[commit]', '\tgpgsign = false', '[core]', '\tautocrlf = false', ''].join('\n'));
  process.env.GIT_CONFIG_GLOBAL = gitconfig;
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  process.env.GIT_TERMINAL_PROMPT = '0';
  repo = join(base, 'app');
  mkdirSync(repo);
  git(repo, 'init', '-b', 'main');
  writeFileSync(join(repo, 'app.js'), 'console.log("hi");\n');
  git(repo, 'add', 'app.js');
  git(repo, 'commit', '-m', 'Initial commit');
});

after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

/** A controller whose questions are answered from a script, in order. */
function scripted(answers: ((p: Prompt) => Answer)[]) {
  const prompts: Prompt[] = [];
  const log: LogLine[] = [];
  const controller = createController({
    ask: async (prompt) => {
      prompts.push(prompt);
      const next = answers.shift();
      return next ? next(prompt) : { kind: 'cancel' };
    },
    emit: (line) => log.push(line),
    runInteractive: async () => null,
  });
  controller.setFolder(repo);
  return { controller, prompts, log };
}

test('protocol: action ids, next steps and answer validation', () => {
  assert.ok(isActionId('save'));
  assert.ok(!isActionId('rm -rf'));
  assert.ok(!isActionId(42));
  assert.equal(new Set(ACTIONS.map((a) => a.id)).size, ACTIONS.length);
  assert.equal(nextActionId('tuggo save'), 'save');
  assert.equal(nextActionId('tuggo branch switch'), 'branch.switch');
  assert.equal(nextActionId('git rebase --continue'), null);
  assert.equal(nextActionId(null), null);

  const pick: Prompt = { kind: 'pickOne', question: 'q', options: [{ label: 'a' }, { label: 'b' }], defaultIndex: 0 };
  assert.ok(isValidAnswer(pick, { kind: 'index', index: 1 }));
  assert.ok(!isValidAnswer(pick, { kind: 'index', index: 2 }));
  assert.ok(!isValidAnswer(pick, { kind: 'index', index: 0.5 }));
  assert.ok(!isValidAnswer(pick, { kind: 'yes', yes: true }));
  assert.ok(isValidAnswer(pick, { kind: 'cancel' }));
  const many: Prompt = { kind: 'pickMany', question: 'q', options: [{ label: 'a' }, { label: 'b' }] };
  assert.ok(isValidAnswer(many, { kind: 'indexes', indexes: [0, 1] }));
  assert.ok(!isValidAnswer(many, { kind: 'indexes', indexes: [0, 0] }));
  assert.ok(!isValidAnswer(many, { kind: 'indexes', indexes: [-1] }));
  assert.ok(!isValidAnswer({ kind: 'input', question: 'q' }, { kind: 'text', text: 'x'.repeat(1001) }));
  assert.ok(!isValidAnswer({ kind: 'approve', step: { title: 't', risk: 'medium' } }, { kind: 'yes', yes: 'true' }));
  assert.ok(!isValidAnswer(pick, null));
});

test('consoleCommandLine only lets plain words through to cmd', () => {
  assert.equal(consoleCommandLine('gh', ['auth', 'login', '--hostname', 'github.com', '--web']), '/d /c start "Tuggo" /wait gh auth login --hostname github.com --web');
  assert.equal(consoleCommandLine('winget', ['install', '--id', 'Git.Git', '-e']), '/d /c start "Tuggo" /wait winget install --id Git.Git -e');
  for (const bad of ['a&b', 'a|b', 'a b', '"x"', '%PATH%', 'a^b', '(x)', 'a>b', '']) {
    assert.equal(consoleCommandLine('gh', [bad]), null, bad);
  }
});

test('stepView shows the exact command and drops empty fields', () => {
  const view = stepView({ id: 's', title: 'Do it', risk: 'medium', action: { kind: 'exec', cmd: 'git', args: ['commit', '-m', 'Fix login'] } });
  assert.deepEqual(view, { title: 'Do it', risk: 'medium', command: 'git commit -m "Fix login"' });
});

test('snapshot of a repository with an unsaved change', async () => {
  writeFileSync(join(repo, 'app.js'), 'console.log("hello");\n');
  const { controller } = scripted([]);
  const { state, busy } = await controller.snapshot();
  assert.equal(busy, null);
  assert.equal(state.kind, 'repo');
  if (state.kind !== 'repo') return;
  assert.equal(state.summary.branch, 'main');
  assert.deepEqual(state.summary.changes.map((c) => c.path), ['app.js']);
  assert.equal(nextActionId(state.summary.next.command), 'save');
  assert.ok(state.suggestion?.message);
  git(repo, 'checkout', '--', 'app.js');
});

test('snapshot without a folder, and of a plain folder', async () => {
  const { controller } = scripted([]);
  controller.setFolder(null);
  assert.deepEqual((await controller.snapshot()).state, { kind: 'no-folder' });
  const plain = join(base, 'plain');
  mkdirSync(plain);
  controller.setFolder(plain);
  assert.deepEqual((await controller.snapshot()).state, { kind: 'no-repo', folder: plain });
});

test('diff masks secrets and only serves changed files', async () => {
  writeFileSync(join(repo, 'app.js'), `const key = "${TOKEN}";\n`);
  const { controller } = scripted([]);
  const all = await controller.diff();
  assert.ok(all);
  assert.ok(all.text.includes('+const key'));
  assert.ok(!all.text.includes(TOKEN), 'secret must be masked');
  assert.ok(await controller.diff('app.js'));
  assert.equal(await controller.diff('../outside.txt'), null);
  assert.equal(await controller.diff('README.md'), null);
  git(repo, 'checkout', '--', 'app.js');
});

test('history lists the commits', async () => {
  const { controller } = scripted([]);
  const history = await controller.history();
  assert.ok(history);
  assert.equal(history.commits[0]?.subject, 'Initial commit');
  assert.equal(history.commits[0]?.parents, 0);
});

test('create a branch: invalid name is re-asked, then the step is approved', async () => {
  const { controller, prompts, log } = scripted([
    () => ({ kind: 'text', text: 'has space' }),
    () => ({ kind: 'text', text: 'feature-x' }),
    () => ({ kind: 'yes', yes: true }),
  ]);
  const result = await controller.run('branch.create');
  assert.deepEqual(result, { ok: true });
  assert.equal(prompts[0]?.kind, 'input');
  assert.equal(prompts[1]?.kind === 'input' ? prompts[1].error : undefined, 'Branch names cannot contain spaces – use - instead.');
  const approval = prompts[2];
  assert.equal(approval?.kind, 'approve');
  if (approval?.kind === 'approve') assert.equal(approval.step.command, 'git switch -c feature-x');
  assert.equal(git(repo, 'branch', '--show-current'), 'feature-x');
  assert.ok(log.some((l) => l.kind === 'title' && l.text === 'New branch'));
  assert.ok(log.some((l) => l.kind === 'command' && l.text === 'git switch -c feature-x'));
  git(repo, 'switch', 'main');
});

test('declining the approval changes nothing', async () => {
  const { controller } = scripted([() => ({ kind: 'yes', yes: false })]);
  const result = await controller.run('branch.delete', 'feature-x');
  assert.equal(result.ok, false);
  assert.ok(git(repo, 'branch', '--list', 'feature-x').includes('feature-x'));
});

test('closing a question stops the workflow', async () => {
  const { controller, log } = scripted([() => ({ kind: 'cancel' })]);
  const result = await controller.run('branch.create');
  assert.deepEqual(result, { ok: false, message: 'Stopped' });
  assert.ok(log.some((l) => l.text === 'Stopped – nothing more was changed.'));
  assert.equal(controller.busy, null);
});

test('only one workflow at a time', async () => {
  let release: ((a: Answer) => void) | undefined;
  const controller = createController({
    ask: () => new Promise((resolve) => (release = resolve)),
    emit: () => undefined,
    runInteractive: async () => null,
  });
  controller.setFolder(repo);
  const first = controller.run('branch.create');
  assert.equal(controller.busy, 'New branch');
  // Wait until the first workflow is really waiting for an answer.
  for (let i = 0; !release && i < 200; i++) await new Promise((r) => setTimeout(r, 25));
  assert.ok(release, 'the first workflow should be asking for a branch name');
  const second = await controller.run('save');
  assert.equal(second.ok, false);
  assert.match(second.message ?? '', /still working on "New branch"/);
  release!({ kind: 'cancel' });
  await first;
  assert.equal(controller.busy, null);
});

test('run without a folder asks to open one', async () => {
  const { controller } = scripted([]);
  controller.setFolder(null);
  assert.deepEqual(await controller.run('save'), { ok: false, message: 'Open a folder first.' });
});

test('interaction: choose falls back to the workflow’s own Cancel option', async () => {
  const ui = createDesktopInteraction({ ask: async () => ({ kind: 'cancel' }), emit: () => undefined, runInteractive: async () => null });
  const picked = await ui.choose('Which?', [{ label: 'A', value: 'a' }, { label: 'Cancel', value: 'cancel' }]);
  assert.equal(picked, 'cancel');
  await assert.rejects(ui.choose('Which?', [{ label: 'A', value: 'a' }]), /Cancelled/);
  assert.equal(await ui.confirm('Sure?'), false);
});

test('interaction: typed confirmation needs the exact word and shows the step', async () => {
  const prompts: Prompt[] = [];
  const ui = createDesktopInteraction({
    ask: async (p) => (prompts.push(p), { kind: 'text', text: 'feature' }),
    emit: () => undefined,
    runInteractive: async () => null,
  });
  ui.showStep({ id: 'd', title: 'Delete branch', risk: 'high', action: { kind: 'exec', cmd: 'git', args: ['branch', '-D', '--', 'feature-x'] } }, false);
  assert.equal(await ui.confirmTyped('Really?', 'feature-x'), false);
  const p = prompts[0];
  assert.equal(p?.kind, 'confirmTyped');
  if (p?.kind === 'confirmTyped') assert.equal(p.step?.command, 'git branch -D -- feature-x');
});

test('terminalLaunch opens macOS Terminal and the first Linux terminal found, plain words only', () => {
  const words = ['gh', 'auth', 'login', '--hostname', 'github.com', '--web'];
  const mac = terminalLaunch('darwin', 'gh', words.slice(1), () => false);
  assert.ok(mac);
  assert.equal(mac.cmd, '/usr/bin/osascript');
  assert.ok(mac.args.includes(`do script "${words.join(' ')}"`));

  const onlyXterm = terminalLaunch('linux', 'gh', words.slice(1), (p) => p === 'xterm');
  assert.deepEqual(onlyXterm, { cmd: 'xterm', args: ['-e', ...words], name: 'xterm' });
  const gnome = terminalLaunch('linux', 'gh', words.slice(1), (p) => p === 'xterm' || p === 'gnome-terminal');
  assert.deepEqual(gnome?.args, ['--', ...words]);

  assert.equal(terminalLaunch('linux', 'gh', ['auth'], () => false), null, 'no terminal installed');
  assert.equal(terminalLaunch('win32', 'gh', ['auth'], () => true), null, 'Windows uses consoleCommandLine');
  for (const bad of ['a b', 'x"; do shell script "rm', "it's", 'a\b', '$(x)', 'a;b', '']) {
    assert.equal(terminalLaunch('darwin', 'gh', [bad], () => true), null, bad);
    assert.equal(terminalLaunch('linux', 'gh', [bad], () => true), null, bad);
  }
});
