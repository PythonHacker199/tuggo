import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildIgnoreBlock, describeStatus, hasCredentialsInUrl, ignoreRuleFor, isValidEmail, missingIgnoreLines,
  noreplyEmail, parseGitHubUrl, parsePorcelainZ, redactUrl, sanitizeRepoName, validateRepoName,
} from '../src/git.js';
import { appendToPath, currentOs, installPlan, pathContains } from '../src/platform.js';
import { parseSelection } from '../src/ui.js';
import { formatCommand, run } from '../src/run.js';

test('parseGitHubUrl accepts https and ssh forms', () => {
  for (const url of [
    'https://github.com/octo-cat/my.repo',
    'https://github.com/octo-cat/my.repo.git',
    'https://github.com/octo-cat/my.repo/',
    'git@github.com:octo-cat/my.repo.git',
    'ssh://git@github.com/octo-cat/my.repo.git',
  ]) {
    const r = parseGitHubUrl(url);
    assert.ok(r.ok, url);
    assert.equal(r.owner, 'octo-cat');
    assert.equal(r.repo, 'my.repo');
    assert.equal(r.webUrl, 'https://github.com/octo-cat/my.repo');
  }
});

test('parseGitHubUrl rejects credentials, http and junk', () => {
  const withToken = parseGitHubUrl('https://user:abc123@github.com/o/r.git'); // pushpilot:allow (fake value)
  assert.equal(withToken.ok, false);
  assert.match(withToken.error, /credentials/);
  assert.equal(parseGitHubUrl('http://github.com/o/r').ok, false);
  assert.equal(parseGitHubUrl('https://gitlab.com/o/r').ok, false);
  assert.equal(parseGitHubUrl('github.com/o/r').ok, false);
  assert.equal(parseGitHubUrl('https://github.com/o/r; rm -rf /').ok, false);
});

test('credential detection and redaction', () => {
  assert.ok(hasCredentialsInUrl('https://x-access-token:abc@github.com/o/r.git')); // pushpilot:allow (fake value)
  assert.ok(!hasCredentialsInUrl('https://github.com/o/r.git'));
  assert.ok(!hasCredentialsInUrl('ssh://git@github.com/o/r.git'));
  assert.equal(redactUrl('https://me:secret@github.com/o/r'), 'https://***@github.com/o/r'); // pushpilot:allow (fake value)
});

test('repo names', () => {
  assert.equal(sanitizeRepoName('My Cool Project!'), 'My-Cool-Project');
  assert.equal(sanitizeRepoName('...'), 'my-project');
  assert.equal(validateRepoName('ok-name_1.0'), null);
  assert.ok(validateRepoName('bad name'));
  assert.ok(validateRepoName('..'));
  assert.ok(validateRepoName('a'.repeat(101)));
});

test('emails', () => {
  assert.equal(noreplyEmail(123, 'octo'), '123+octo@users.noreply.github.com');
  assert.ok(isValidEmail('a@b.co'));
  assert.ok(!isValidEmail('not an email'));
});

test('.gitignore helpers', () => {
  const missing = missingIgnoreLines('');
  assert.ok(missing.includes('.env'));
  assert.ok(missing.includes('node_modules/'));
  assert.ok(!missing.some((l) => l.startsWith('#')));
  assert.deepEqual(missingIgnoreLines(missing.join('\n')), []);
  assert.deepEqual(missingIgnoreLines('node_modules/\r\n.env\r\n').includes('.env'), false);
  assert.equal(buildIgnoreBlock('', ['.env']), '# Added by PushPilot\n.env\n');
  assert.equal(buildIgnoreBlock('dist/', ['.env']), '\n\n# Added by PushPilot\n.env\n');
  assert.equal(ignoreRuleFor('config\\secrets.json'), '/config/secrets.json');
});

test('parsePorcelainZ handles untracked, modified and renamed', () => {
  const entries = parsePorcelainZ('?? a.txt\0 M src/b.js\0R  new.js\0old.js\0D  gone.md\0');
  assert.equal(entries.length, 4);
  assert.deepEqual(entries.map(describeStatus), ['new', 'modified', 'renamed', 'deleted']);
  assert.equal(entries[2].from, 'old.js');
  assert.equal(entries[1].path, 'src/b.js');
  assert.equal(describeStatus({ x: 'U', y: 'U' }), 'conflict');
});

test('PATH helpers', () => {
  const winPath = 'C:\\Windows;C:\\Program Files\\Git\\cmd\\;';
  assert.ok(pathContains(winPath, 'c:/program files/git/cmd', 'windows'));
  assert.ok(!pathContains(winPath, 'C:\\Program Files\\GitHub CLI', 'windows'));
  assert.equal(appendToPath('C:\\a;', 'C:\\b', 'windows'), 'C:\\a;C:\\b');
  assert.equal(appendToPath('', 'C:\\b', 'windows'), 'C:\\b');
  assert.ok(pathContains('/usr/bin:/usr/local/bin/', '/usr/local/bin', 'linux'));
  assert.equal(currentOs('win32'), 'windows');
  assert.equal(currentOs('darwin'), 'mac');
});

test('install plans', () => {
  assert.deepEqual(installPlan('git', 'windows', { hasWinget: true }).args, ['install', '--id', 'Git.Git', '-e', '--source', 'winget']);
  assert.equal(installPlan('gh', 'windows', { hasWinget: false }).kind, 'manual');
  assert.deepEqual(installPlan('gh', 'mac', { hasBrew: true }).args, ['install', 'gh']);
  assert.equal(installPlan('git', 'linux').kind, 'manual');
});

test('parseSelection', () => {
  assert.deepEqual(parseSelection('1,3-4', 5), [0, 2, 3]);
  assert.deepEqual(parseSelection(' 2 , 2 ', 5), [1]);
  assert.equal(parseSelection('0', 5), null);
  assert.equal(parseSelection('6', 5), null);
  assert.equal(parseSelection('4-2', 5), null);
  assert.equal(parseSelection('abc', 5), null);
});

test('formatCommand quotes only when needed', () => {
  assert.equal(formatCommand('git', ['commit', '-m', 'hello world']), 'git commit -m "hello world"');
  assert.equal(formatCommand('git', ['add', 'src/a.js']), 'git add src/a.js');
  assert.equal(formatCommand('git', ['commit', '-m', 'say "hi"']), 'git commit -m "say \\"hi\\""');
});

test('run never uses a shell', async () => {
  const r = await run(process.execPath, ['-e', 'process.stdout.write(process.argv[1])', 'a && echo injected']);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, 'a && echo injected');
});

test('run reports missing programs', async () => {
  const r = await run('pushpilot-definitely-missing-program', []);
  assert.equal(r.code, -1);
  assert.ok(r.notFound);
});
