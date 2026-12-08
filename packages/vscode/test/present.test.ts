// Unit tests for the VS Code extension's pure helpers (no VS Code needed).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BranchInfo, RepoSummary, Step } from '@pushpilot/core';
import {
  approveButton, arrows, branchDescription, changeDescription, doctorLines, doctorVerdict,
  isRelevantChange, nextAction, statusBarText, stepDetail, syncDescription,
} from '../src/present.ts';

function summary(overrides: Partial<RepoSummary> = {}): RepoSummary {
  return {
    root: '/work/app',
    branch: 'main',
    hasCommits: true,
    remote: 'https://github.com/me/app.git',
    upstream: 'origin/main',
    ahead: 0,
    behind: 0,
    operation: null,
    conflicts: [],
    changes: [],
    counts: { staged: 0, unstaged: 0, untracked: 0 },
    lastCommit: null,
    next: { command: null, reason: 'Everything is saved and up to date (as of the last sync).' },
    ...overrides,
  };
}

test('arrows and sync description', () => {
  assert.equal(arrows(0, 0), '');
  assert.equal(arrows(2, 1), '↑2 ↓1');
  assert.equal(syncDescription(summary()), 'in step with origin/main');
  assert.equal(syncDescription(summary({ ahead: 2, behind: 3 })), '2 to upload, 3 to download (origin/main)');
  assert.equal(syncDescription(summary({ upstream: null })), 'not on GitHub yet');
  assert.equal(syncDescription(summary({ remote: null, upstream: null })), 'not connected to GitHub');
  assert.equal(syncDescription(summary({ branch: null })), 'not on a branch (detached HEAD)');
});

test('status bar text shows branch, arrows and a warning during a merge', () => {
  assert.equal(statusBarText(summary()), '$(rocket) main');
  assert.equal(statusBarText(summary({ ahead: 1 })), '$(rocket) main ↑1');
  assert.equal(statusBarText(summary({ operation: 'merge' })), '$(rocket) main $(warning)');
  assert.equal(statusBarText(summary({ branch: null })), '$(rocket) detached');
});

test('the next step maps to a clickable command', () => {
  assert.deepEqual(nextAction({ command: 'pushpilot save', reason: '' }), { commandId: 'pushpilot.save', title: 'Save your changes' });
  assert.equal(nextAction({ command: 'pushpilot sync', reason: '' }).commandId, 'pushpilot.sync');
  assert.equal(nextAction({ command: 'pushpilot pull', reason: '' }).commandId, 'pushpilot.pull');
  assert.equal(nextAction({ command: 'pushpilot push', reason: '' }).commandId, 'pushpilot.push');
  assert.equal(nextAction({ command: 'pushpilot branch switch', reason: '' }).commandId, 'pushpilot.branch.switch');
  assert.deepEqual(nextAction({ command: 'git rebase --continue', reason: '' }), { commandId: null, title: 'In a terminal: git rebase --continue' });
  assert.equal(nextAction({ command: null, reason: 'Everything is saved and up to date.' }).title, 'All set');
  assert.equal(nextAction({ command: null, reason: 'A merge stopped on a conflict.' }).title, 'Needs your attention');
});

test('approval dialogs show why and the exact command', () => {
  const step: Step = {
    id: 'commit',
    title: 'Save a snapshot (commit)',
    why: 'Records the staged files.',
    risk: 'medium',
    action: { kind: 'exec', cmd: 'git', args: ['commit', '-m', 'feat(auth): add login'] },
  };
  assert.equal(stepDetail(step), 'Records the staged files.\n\n$ git commit -m "feat(auth): add login"');
  assert.equal(approveButton(step), 'Run');

  const file: Step = { id: 'ignore', title: 'Update .gitignore', risk: 'medium', preview: ['.env'], action: { kind: 'append-file', path: '/w/.gitignore', text: '.env\n' } };
  assert.equal(stepDetail(file), '+ .env\nAdds to the file: /w/.gitignore');
  assert.equal(approveButton(file), 'Make this change');
});

test('change and branch descriptions', () => {
  assert.equal(changeDescription({ status: 'modified', path: 'a.ts', staged: true, risky: false }), 'modified, staged');
  assert.match(changeDescription({ status: 'new', path: '.env', staged: false, risky: true }), /looks like a secret/);

  const b = (o: Partial<BranchInfo>): BranchInfo => ({
    name: 'x', current: false, upstream: null, ahead: 0, behind: 0, gone: false, lastCommit: 'msg', relative: '2 days ago', ...o,
  });
  assert.equal(branchDescription(b({})), 'only on this computer · 2 days ago');
  assert.equal(branchDescription(b({ upstream: 'origin/x' })), 'in step · 2 days ago');
  assert.equal(branchDescription(b({ upstream: 'origin/x', ahead: 1 })), '↑1 · 2 days ago');
  assert.equal(branchDescription(b({ upstream: 'origin/x', gone: true })), 'deleted on GitHub · 2 days ago');
});

test('doctor lines and verdict', () => {
  const checks = [
    { status: 'ok' as const, label: 'Git installed', detail: '2.50' },
    { status: 'fail' as const, label: 'Signed in to GitHub', fix: 'gh auth login --web' },
  ];
  assert.deepEqual(doctorLines(checks), ['✓ Git installed – 2.50', '✗ Signed in to GitHub', '    fix: gh auth login --web']);
  assert.equal(doctorVerdict(checks).ok, false);
  assert.equal(doctorVerdict([checks[0]!]).ok, true);
});

test('only relevant file events refresh the sidebar', () => {
  assert.equal(isRelevantChange('/w/app/src/a.ts'), true);
  assert.equal(isRelevantChange('/w/app/.git/HEAD'), true);
  assert.equal(isRelevantChange('/w/app/.git/refs/heads/main'), true);
  assert.equal(isRelevantChange('/w/app/.git/MERGE_HEAD'), true);
  assert.equal(isRelevantChange('/w/app/.git/index'), false);
  assert.equal(isRelevantChange('/w/app/.git/objects/ab/cdef'), false);
  assert.equal(isRelevantChange('/w/app/.git'), false);
});
