// Extension tests: run inside a real VS Code by test-e2e/run.ts. The dialogs are
// answered by a scripted Prompter; everything else is real – the extension,
// the core engine, Git, and a local bare repository playing GitHub.

import * as vscode from 'vscode';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Step } from '@tuggo/core';
import type { TuggoApi } from '../src/extension.ts';
import type { PickItem, Prompter } from '../src/prompter.ts';

const BASE = process.env.TUGGO_E2E_BASE ?? '';
const APP = join(BASE, 'app');
const THEM = join(BASE, 'them');
const TOKEN = 'gh' + 'p_' + 'K4m'.repeat(12); // fake, assembled at runtime

/** Answers every dialog the way a careful user would; records what was asked. */
class ScriptedPrompter implements Prompter {
  /** Answers for input boxes, in order; when empty the suggested value is accepted. */
  answers: string[] = [];
  /** Step ids to decline in the approval modal. */
  decline = new Set<string>();
  /** Whether the typed confirmation is given. */
  typeIt = true;
  approved: string[] = [];
  typedWords: string[] = [];
  questions: string[] = [];

  async pickOne<T>(title: string, items: PickItem<T>[], activeIndex: number): Promise<T | undefined> {
    this.questions.push(title);
    return items[activeIndex]?.value;
  }

  async pickMany<T>(title: string, items: PickItem<T>[]): Promise<T[] | undefined> {
    this.questions.push(title);
    return items.map((i) => i.value);
  }

  async input(prompt: string, value?: string): Promise<string | undefined> {
    this.questions.push(prompt);
    return this.answers.shift() ?? value ?? '';
  }

  async confirm(): Promise<boolean> {
    return true;
  }

  async approve(step: Step): Promise<boolean> {
    if (this.decline.has(step.id)) return false;
    this.approved.push(step.id);
    return true;
  }

  async confirmTyped(_question: string, word: string): Promise<boolean> {
    this.typedWords.push(word);
    return this.typeIt;
  }
}

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

function write(dir: string, file: string, text: string): void {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
}

const remoteHead = (): string => git(APP, 'ls-remote', 'origin', 'refs/heads/main').split(/\s/)[0] ?? '';

let api: TuggoApi;
let prompter: ScriptedPrompter;

function freshPrompter(): ScriptedPrompter {
  prompter = new ScriptedPrompter();
  api.setPrompter(prompter);
  return prompter;
}

async function repoState() {
  const state = await api.refresh();
  assert.equal(state?.kind, 'repo', 'the workspace should be a repository');
  if (state?.kind !== 'repo') throw new Error('not a repo');
  return state;
}

const tests: [string, () => Promise<void>][] = [];
const test = (name: string, fn: () => Promise<void>): void => {
  tests.push([name, fn]);
};

// ---------------------------------------------------------------------------

test('activates and registers its commands', async () => {
  const ext = vscode.extensions.getExtension<TuggoApi>('tuggo.tuggo-vscode');
  assert.ok(ext, 'extension is installed in the test instance');
  api = await ext.activate();
  freshPrompter();
  const commands = await vscode.commands.getCommands(true);
  for (const id of ['tuggo.save', 'tuggo.sync', 'tuggo.pull', 'tuggo.push', 'tuggo.branch.create', 'tuggo.doctor']) {
    assert.ok(commands.includes(id), `${id} is registered`);
  }
  const state = await repoState();
  assert.equal(state.summary.branch, 'main');
  assert.match(api.statusBarText(), /main/);
});

test('sidebar shows the change and the suggested commit', async () => {
  write(APP, 'src/auth/login.ts', 'export const login = () => true;\n');
  const state = await repoState();
  assert.deepEqual(state.summary.changes.map((c) => c.path), ['src/auth/login.ts']);
  assert.equal(state.suggestion?.message, 'feat(auth): add login.ts');
  assert.equal(state.summary.next.command, 'tuggo save');
});

test('declining the commit in the approval dialog changes nothing', async () => {
  const p = freshPrompter();
  p.decline.add('commit');
  const before = git(APP, 'rev-parse', 'HEAD');
  await vscode.commands.executeCommand('tuggo.save');
  assert.equal(git(APP, 'rev-parse', 'HEAD'), before, 'no commit was made');
  assert.ok(p.approved.includes('stage'), 'staging was approved first');
  assert.match(api.logText(), /git commit -m "feat\(auth\): add login\.ts"/, 'the exact command was shown');
});

test('save commits with the suggested message', async () => {
  const p = freshPrompter();
  const result = await vscode.commands.executeCommand('tuggo.save');
  assert.equal(result, 'saved');
  assert.equal(git(APP, 'log', '-1', '--format=%s'), 'feat(auth): add login.ts');
  assert.ok(p.approved.includes('commit'));
  const state = await repoState();
  assert.equal(state.summary.changes.length, 0);
  assert.equal(state.summary.next.command, 'tuggo push');
});

test('sync uploads the commit to GitHub', async () => {
  const p = freshPrompter();
  const result = await vscode.commands.executeCommand('tuggo.sync');
  assert.equal(result, 'pushed');
  assert.ok(p.approved.includes('fetch'), 'contacting GitHub needed approval');
  assert.equal(remoteHead(), git(APP, 'rev-parse', 'HEAD'));
  const state = await repoState();
  assert.equal(state.summary.ahead, 0);
  assert.equal(state.summary.behind, 0);
  assert.equal(api.statusBarText(), '$(rocket) main');
});

test('a sync conflict stops and explains; save finishes the merge; sync uploads it', async () => {
  git(THEM, 'pull', '--quiet');
  write(THEM, 'README.md', '# App\n\nHello from them.\n');
  git(THEM, 'commit', '-am', 'docs: their greeting');
  git(THEM, 'push', '--quiet');
  write(APP, 'README.md', '# App\n\nHello from me.\n');
  git(APP, 'commit', '-am', 'docs: my greeting');

  freshPrompter();
  assert.equal(await vscode.commands.executeCommand('tuggo.sync'), 'conflict');
  let state = await repoState();
  assert.equal(state.summary.operation, 'merge');
  assert.deepEqual(state.summary.conflicts, ['README.md']);
  assert.match(readFileSync(join(APP, 'README.md'), 'utf8'), /<<<<<<< /, 'conflict markers are kept for the user');
  assert.match(api.statusBarText(), /\$\(warning\)/);

  write(APP, 'README.md', '# App\n\nHello from me and them.\n');
  freshPrompter();
  assert.equal(await vscode.commands.executeCommand('tuggo.save'), 'saved');
  assert.equal(git(APP, 'rev-list', '--count', '--merges', 'HEAD'), '1', 'a merge commit was made');
  state = await repoState();
  assert.equal(state.summary.operation, null);

  assert.equal(await vscode.commands.executeCommand('tuggo.sync'), 'pushed');
  assert.equal(remoteHead(), git(APP, 'rev-parse', 'HEAD'));
});

test('branches: create, switch, and deleting unsaved work needs the name typed', async () => {
  const p = freshPrompter();
  p.answers.push('feature-x');
  assert.equal(await vscode.commands.executeCommand('tuggo.branch.create'), 'done');
  assert.equal(git(APP, 'branch', '--show-current'), 'feature-x');
  write(APP, 'notes.txt', 'idea\n');
  git(APP, 'add', 'notes.txt');
  git(APP, 'commit', '-m', 'wip: idea');

  assert.equal(await vscode.commands.executeCommand('tuggo.branch.switch', 'main'), 'done');
  assert.equal(git(APP, 'branch', '--show-current'), 'main');
  const state = await repoState();
  assert.deepEqual(state.branches.map((b) => b.name).sort(), ['feature-x', 'main']);

  p.typeIt = false;
  assert.notEqual(await vscode.commands.executeCommand('tuggo.branch.delete', 'feature-x'), 'done');
  assert.equal(git(APP, 'branch', '--list', 'feature-x').trim(), 'feature-x', 'not deleted without the typed name');
  assert.deepEqual(p.typedWords, ['feature-x']);

  p.typeIt = true;
  assert.equal(await vscode.commands.executeCommand('tuggo.branch.delete', 'feature-x'), 'done');
  assert.equal(git(APP, 'branch', '--list', 'feature-x'), '');
});

test('the changes document masks secrets', async () => {
  write(APP, 'README.md', `# App\n\nHello from me and them.\nkey = "${TOKEN}"\n`);
  const doc = await vscode.commands.executeCommand<vscode.TextDocument>('tuggo.openDiff', 'README.md');
  assert.ok(doc);
  const text = doc.getText();
  assert.match(text, /README\.md/);
  assert.ok(!text.includes(TOKEN), 'the full token is never shown');
  assert.match(text, /ghp_/);
  git(APP, 'checkout', '--', 'README.md');
});

test('the history document lists the commits', async () => {
  const doc = await vscode.commands.executeCommand<vscode.TextDocument>('tuggo.history');
  assert.ok(doc);
  assert.match(doc.getText(), /feat\(auth\): add login\.ts/);
  assert.match(doc.getText(), /Merge/);
});

test('programs that need a terminal run in a VS Code terminal', async () => {
  const code = await api.runInTerminal('git', ['--version'], APP);
  assert.equal(code, 0);
});

test('new terminals get PATH folders saved after VS Code started (Windows)', async () => {
  const fresh = await api.refreshTerminalPath();
  assert.ok(Array.isArray(fresh));
  for (const dir of api.terminalPathDirs()) assert.ok(!/%/.test(dir), `expanded: ${dir}`);
  assert.deepEqual(await api.refreshTerminalPath(), [], 'a second check adds nothing new');
});

// ---------------------------------------------------------------------------

export async function run(): Promise<void> {
  assert.ok(BASE, 'TUGGO_E2E_BASE is set by run.ts');
  const failed: string[] = [];
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log(`  ✓ ${name}`);
    } catch (error) {
      failed.push(name);
      console.log(`  ✗ ${name}\n${(error as Error).stack ?? String(error)}`);
      if (api) console.log(`--- Tuggo log (last 3000 chars) ---\n${api.logText().slice(-3000)}`);
    }
  }
  console.log(`\n${tests.length - failed.length}/${tests.length} extension tests passed`);
  if (failed.length) throw new Error(`${failed.length} extension test(s) failed: ${failed.join('; ')}`);
}
