// Unit tests for the pure parts of the phase 2 workflows.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyFile, scopeOf, suggestCommitMessage } from '../src/workflows/save.ts';
import { parseNumstatZ } from '../src/workflows/inspect.ts';
import { nextStep } from '../src/workflows/repo.ts';
import type { RepoSummary } from '../src/workflows/repo.ts';
import { parseLog } from '../src/git/queries.ts';
import { maskSecrets } from '../src/safety/secrets.ts';

const TOKEN = 'gh' + 'p_' + 'Z9x'.repeat(12); // fake, assembled at runtime

test('classifyFile', () => {
  assert.equal(classifyFile('src/app.test.ts'), 'test');
  assert.equal(classifyFile('tests/helpers.py'), 'test');
  assert.equal(classifyFile('README.md'), 'docs');
  assert.equal(classifyFile('docs/guide/setup.html'), 'docs');
  assert.equal(classifyFile('.github/workflows/ci.yml'), 'ci');
  assert.equal(classifyFile('package-lock.json'), 'build');
  assert.equal(classifyFile('packages/core/tsconfig.json'), 'build');
  assert.equal(classifyFile('.gitignore'), 'chore');
  assert.equal(classifyFile('src/index.ts'), 'source');
});

test('scopeOf skips generic folders', () => {
  assert.equal(scopeOf('src/auth/login.ts'), 'auth');
  assert.equal(scopeOf('packages/core/src/engine.ts'), 'core');
  assert.equal(scopeOf('src/index.ts'), null);
  assert.equal(scopeOf('README.md'), null);
});

test('suggestCommitMessage: new source file is a feature with a scope', () => {
  const s = suggestCommitMessage([{ status: 'new', path: 'src/auth/login.ts' }]);
  assert.equal(s.message, 'feat(auth): add login.ts');
  assert.equal(s.ambiguous, false);
});

test('suggestCommitMessage: only modified source is ambiguous (fix or refactor)', () => {
  const s = suggestCommitMessage([{ status: 'modified', path: 'app.js' }]);
  assert.equal(s.type, 'fix');
  assert.equal(s.ambiguous, true);
  assert.equal(s.subject, 'update app.js');
});

test('suggestCommitMessage: docs, tests, build and ci', () => {
  assert.equal(suggestCommitMessage([{ status: 'modified', path: 'README.md' }]).message, 'docs: update README.md');
  assert.equal(suggestCommitMessage([{ status: 'new', path: 'test/a.test.js' }, { status: 'new', path: 'test/b.test.js' }]).type, 'test');
  assert.equal(suggestCommitMessage([{ status: 'modified', path: 'package.json' }, { status: 'modified', path: 'package-lock.json' }]).type, 'build');
  assert.equal(suggestCommitMessage([{ status: 'new', path: '.github/workflows/ci.yml' }]).type, 'ci');
});

test('suggestCommitMessage: several files without a common folder', () => {
  const s = suggestCommitMessage([
    { status: 'deleted', path: 'old.js' },
    { status: 'deleted', path: 'unused.js' },
    { status: 'deleted', path: 'legacy.js' },
  ]);
  assert.equal(s.message, 'refactor: remove old.js and 2 other files');
});

test('suggestCommitMessage keeps the first line short', () => {
  const s = suggestCommitMessage([{ status: 'new', path: `src/${'very-long-name-'.repeat(8)}.ts` }]);
  assert.ok(s.message.length <= 72, s.message);
});

test('maskSecrets hides tokens and private-key bodies, keeps placeholders', () => {
  const diff = [
    `+const token = "${TOKEN}";`,
    '+API_KEY="your-api-key-here"',
    '+-----BEGIN RSA PRIVATE KEY-----', // pushpilot:allow (test fixture)
    '+MIIEowIBAAKCAQEAsecretsecretsecret',
    '+-----END RSA PRIVATE KEY-----',
  ].join('\n');
  const masked = maskSecrets(diff);
  assert.ok(!masked.includes(TOKEN), 'token must be masked');
  assert.match(masked, /ghp_\*+/);
  assert.match(masked, /your-api-key-here/);
  assert.ok(!masked.includes('MIIEowIBAAKCAQEAsecretsecretsecret'));
  assert.match(masked, /\+\[private key hidden by PushPilot\]/);
  assert.match(masked, /END RSA PRIVATE KEY/);
});

test('parseNumstatZ handles text, binary and renamed files', () => {
  const out = ['3\t1\tsrc/a.ts', '-\t-\tlogo.png', '0\t0\t', 'old.txt', 'new.txt', ''].join('\0');
  assert.deepEqual(parseNumstatZ(out), [
    { path: 'src/a.ts', added: 3, deleted: 1 },
    { path: 'logo.png', added: null, deleted: null },
    { path: 'new.txt', added: 0, deleted: 0 },
  ]);
});

test('parseLog reads records and refs', () => {
  const rec = (fields: string[]) => `${fields.join('\x1f')}\x1e`;
  const out = rec(['a'.repeat(40), 'aaaaaaa', 'feat: add x', 'Ann', '2026-12-07T10:00:00+05:30', '2 hours ago', 'HEAD -> main, origin/main', 'b'.repeat(40)])
    + '\n' + rec(['b'.repeat(40), 'bbbbbbb', 'Initial commit', 'Ann', '2026-12-06T10:00:00+05:30', '1 day ago', '', '']);
  const commits = parseLog(out);
  assert.equal(commits.length, 2);
  assert.deepEqual(commits[0]?.refs, ['main', 'origin/main']);
  assert.deepEqual(commits[1]?.parents, []);
  assert.equal(commits[1]?.subject, 'Initial commit');
});

function summary(over: Partial<RepoSummary>): Omit<RepoSummary, 'next'> {
  return {
    root: '/r', branch: 'main', hasCommits: true, remote: 'https://github.com/a/b.git', upstream: 'origin/main',
    ahead: 0, behind: 0, operation: null, conflicts: [], changes: [], counts: { staged: 0, unstaged: 0, untracked: 0 },
    lastCommit: null, ...over,
  };
}

test('nextStep suggests the right command', () => {
  assert.equal(nextStep(summary({})).command, null);
  assert.equal(nextStep(summary({ changes: [{ status: 'new', path: 'a', staged: false, risky: false }] })).command, 'pushpilot save');
  assert.equal(nextStep(summary({ ahead: 2 })).command, 'pushpilot push');
  assert.equal(nextStep(summary({ behind: 1 })).command, 'pushpilot pull');
  assert.equal(nextStep(summary({ ahead: 1, behind: 1 })).command, 'pushpilot sync');
  assert.equal(nextStep(summary({ remote: null, upstream: null })).command, 'pushpilot push');
  assert.equal(nextStep(summary({ operation: 'merge', conflicts: ['a.txt'] })).command, null);
  assert.equal(nextStep(summary({ operation: 'merge' })).command, 'pushpilot save');
});
