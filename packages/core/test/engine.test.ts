// Tests for the controlled-automation contract: approval by risk level,
// dry-run, stale-plan protection, backups and stop-on-failure.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createEngine, execAction } from '../src/engine.ts';
import type { EngineOptions } from '../src/engine.ts';
import { fingerprint } from '../src/exec/fingerprint.ts';
import { checkFileSize } from '../src/safety/secrets.ts';
import type { Interaction, Step } from '../src/types.ts';

let base: string;
let counter = 0;

before(() => {
  base = mkdtempSync(join(tmpdir(), 'pushpilot-engine-'));
});

after(() => {
  try {
    rmSync(base, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // Best-effort cleanup.
  }
});

function freshDir(): string {
  const dir = join(base, `case-${++counter}`);
  mkdirSync(dir);
  return dir;
}

interface FakeUi extends Interaction {
  calls: string[];
}

/** A scripted Interaction: approvals and typed words are fixed up front. */
function fakeUi({ approve = true, typed = '' }: { approve?: boolean; typed?: string } = {}): FakeUi {
  const calls: string[] = [];
  const quiet = (): void => {};
  return {
    calls,
    heading: quiet, say: quiet, info: quiet, success: quiet, warn: quiet, error: quiet, note: quiet,
    findings: quiet, changes: quiet, stepOutput: quiet, releaseTerminal: () => { calls.push('release'); },
    choose: async (_q, options) => { const first = options[0]; if (!first) throw new Error("no options"); return first.value; },
    pickMany: async () => [],
    ask: async () => '',
    confirm: async () => approve,
    confirmTyped: async (_q, word) => { calls.push(`typed:${word}`); return typed === word; },
    showStep: (step, dryRun) => { calls.push(`show:${step.id}${dryRun ? ':dry' : ''}`); },
    approveStep: async (step) => { calls.push(`approve:${step.id}`); return approve; },
    stepFinished: (step, result) => { calls.push(`finished:${step.id}:${result.status}`); },
  };
}

function engineWith(ui: Interaction, options: Partial<EngineOptions> = {}) {
  return createEngine({ cwd: options.cwd ?? freshDir(), ui, ...options });
}

function appendStep(file: string, id = 'append', risk: Step['risk'] = 'medium'): Step {
  return { id, title: `Append to ${id}`, risk, action: { kind: 'append-file', path: file, text: 'x\n' } };
}

test('low-risk steps run without asking', async () => {
  const ui = fakeUi({ approve: false });
  const engine = engineWith(ui);
  const file = join(engine.cwd, 'a.txt');
  const outcome = await engine.execute({ workflow: 't', steps: [appendStep(file, 'low', 'low')] });
  assert.ok(outcome.ok);
  assert.ok(!ui.calls.some((c) => c.startsWith('approve:')));
  assert.equal(readFileSync(file, 'utf8'), 'x\n');
});

test('a declined medium-risk step stops the plan and changes nothing', async () => {
  const ui = fakeUi({ approve: false });
  const engine = engineWith(ui);
  const first = join(engine.cwd, 'first.txt');
  const second = join(engine.cwd, 'second.txt');
  const outcome = await engine.execute({ workflow: 't', steps: [appendStep(first, 'one'), appendStep(second, 'two')] });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.stopped, 'cancelled');
  assert.deepEqual(outcome.results.map((r) => r.status), ['skipped']);
  assert.ok(!existsSync(first) && !existsSync(second));
  assert.ok(!ui.calls.includes('show:two'), 'later steps are not even shown');
});

test('--yes approves medium-risk steps but high-risk steps still need the typed word', async () => {
  const ui = fakeUi({ approve: false, typed: 'nope' });
  const engine = engineWith(ui, { assumeYes: true });
  const medium = join(engine.cwd, 'medium.txt');
  const high = join(engine.cwd, 'high.txt');
  const outcome = await engine.execute({
    workflow: 't',
    steps: [appendStep(medium, 'medium'), { ...appendStep(high, 'high', 'high'), confirmWord: 'public' }],
  });
  assert.equal(outcome.stopped, 'cancelled');
  assert.ok(existsSync(medium), 'medium step ran without a prompt');
  assert.ok(!ui.calls.includes('approve:medium'));
  assert.ok(ui.calls.includes('typed:public'));
  assert.ok(!existsSync(high), 'high step did not run without the exact word');
});

test('a high-risk step runs only after the exact word is typed', async () => {
  const ui = fakeUi({ typed: 'yes' });
  const engine = engineWith(ui);
  const file = join(engine.cwd, 'high.txt');
  const result = await engine.runStep(appendStep(file, 'high', 'high'));
  assert.equal(result.status, 'done');
  assert.ok(existsSync(file));
});

test('dry run shows every step and changes nothing', async () => {
  const ui = fakeUi();
  const engine = engineWith(ui, { dryRun: true });
  const file = join(engine.cwd, 'dry.txt');
  const outcome = await engine.execute({
    workflow: 't',
    steps: [
      appendStep(file, 'one'),
      { id: 'two', title: 'Run node', risk: 'medium', action: execAction(process.execPath, ['-e', `require('fs').writeFileSync(${JSON.stringify(file)}, 'ran')`], 'capture') },
    ],
  });
  assert.ok(outcome.ok);
  assert.deepEqual(outcome.results.map((r) => r.status), ['dry-run', 'dry-run']);
  assert.deepEqual(ui.calls.filter((c) => c.startsWith('show:')), ['show:one:dry', 'show:two:dry']);
  assert.ok(!ui.calls.some((c) => c.startsWith('approve:')));
  assert.ok(!existsSync(file));
});

test('a failed step stops the plan', async () => {
  const ui = fakeUi();
  const engine = engineWith(ui);
  const file = join(engine.cwd, 'after.txt');
  const outcome = await engine.execute({
    workflow: 't',
    steps: [
      { id: 'fail', title: 'Fail', risk: 'medium', action: execAction(process.execPath, ['-e', 'process.exit(3)'], 'capture') },
      appendStep(file, 'after'),
    ],
  });
  assert.equal(outcome.stopped, 'failed');
  assert.equal(outcome.results[0]?.code, 3);
  assert.ok(!existsSync(file));
});

test('exec steps get stdin and extra env, never a shell', async () => {
  const engine = engineWith(fakeUi());
  const result = await engine.runStep({
    id: 'echo',
    title: 'Echo',
    risk: 'medium',
    action: execAction(process.execPath, ['-e', 'process.stdin.pipe(process.stdout); process.stderr.write(process.env.PP_TEST ?? "")'], 'capture', {
      stdin: 'a && echo injected',
      env: { PP_TEST: 'env-ok' },
    }),
  });
  assert.equal(result.status, 'done');
  assert.equal(result.stdout, 'a && echo injected');
  assert.equal(result.stderr, 'env-ok');
});

test('interactive steps release the terminal first', async () => {
  const ui = fakeUi();
  const engine = engineWith(ui);
  await engine.runStep({ id: 'i', title: 'Interactive', risk: 'medium', action: execAction(process.execPath, ['-e', ''], 'interactive') });
  assert.ok(ui.calls.indexOf('release') > ui.calls.indexOf('approve:i'));
});

test('backups are written only after approval', async () => {
  const declined = engineWith(fakeUi({ approve: false }));
  const backupA = join(declined.cwd, 'backup', 'a.txt');
  await declined.runStep({ ...appendStep(join(declined.cwd, 'x.txt')), backup: { path: backupA, content: 'old' } });
  assert.ok(!existsSync(backupA));

  const approved = engineWith(fakeUi());
  const backupB = join(approved.cwd, 'backup', 'b.txt');
  await approved.runStep({ ...appendStep(join(approved.cwd, 'x.txt')), backup: { path: backupB, content: 'old' } });
  assert.equal(readFileSync(backupB, 'utf8'), 'old');
});

function gitRepo(): string {
  const dir = freshDir();
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(base, 'no-global-config') };
  const r = spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  writeFileSync(join(dir, 'a.txt'), 'a');
  return dir;
}

test('a stale plan is never executed', async () => {
  const ui = fakeUi();
  const engine = engineWith(ui, { cwd: gitRepo() });
  const shownAt = await fingerprint(engine);
  writeFileSync(join(engine.cwd, 'b.txt'), 'appeared after the plan was shown');

  const target = join(base, `stale-target-${counter}.txt`);
  const outcome = await engine.execute({ workflow: 't', steps: [appendStep(target)], fingerprint: shownAt });
  assert.equal(outcome.stopped, 'stale');
  assert.equal(outcome.results[0]?.status, 'stale');
  assert.ok(!existsSync(target));
});

test('an unchanged plan runs', async () => {
  const engine = engineWith(fakeUi(), { cwd: gitRepo() });
  const shownAt = await fingerprint(engine);
  const target = join(base, `fresh-target-${counter}.txt`);
  const outcome = await engine.execute({ workflow: 't', steps: [appendStep(target)], fingerprint: shownAt });
  assert.ok(outcome.ok);
  assert.ok(existsSync(target));
});

test('large files warn above 50 MB and block above 100 MB', () => {
  const MB = 1024 * 1024;
  assert.equal(checkFileSize('small.bin', 1 * MB), null);
  assert.equal(checkFileSize('video.mp4', 60 * MB)?.severity, 'warn');
  assert.equal(checkFileSize('dump.sql', 150 * MB)?.severity, 'high');
});
