// Runs the extension tests inside your installed VS Code – nothing is
// downloaded. VS Code starts with a throwaway profile, extensions folder and Git
// config, so your own settings are untouched. A local bare repository plays
// GitHub; no network is used. Set TUGGO_VSCODE to pick another VS Code.

import { runTests } from '@vscode/test-electron';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

function findVSCode(): string | undefined {
  if (process.env.TUGGO_VSCODE) return process.env.TUGGO_VSCODE;
  const candidates = process.platform === 'win32'
    ? [
      join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Microsoft VS Code', 'Code.exe'),
      join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Microsoft VS Code', 'Code.exe'),
    ]
    : process.platform === 'darwin'
      ? ['/Applications/Visual Studio Code.app/Contents/MacOS/Code', '/Applications/Visual Studio Code.app/Contents/MacOS/Electron']
      : ['/usr/share/code/code', '/usr/lib/code/code', '/snap/code/current/usr/share/code/code'];
  return candidates.find((p) => existsSync(p));
}

const vscodeExecutablePath = findVSCode();
if (!vscodeExecutablePath) {
  console.error('Could not find VS Code. Set TUGGO_VSCODE to the VS Code executable (Code.exe on Windows).');
  process.exit(1);
}

const base = mkdtempSync(join(tmpdir(), 'tuggo-vscode-'));
const home = join(base, 'home');
mkdirSync(home);
const gitconfig = join(home, '.gitconfig');
writeFileSync(gitconfig, [
  '[user]', '\tname = Test User', '\temail = test@example.com',
  '[init]', '\tdefaultBranch = main',
  '[commit]', '\tgpgsign = false',
  '[core]', '\tautocrlf = false',
  '[pull]', '\trebase = false', '',
].join('\n'));
const gitEnv = { GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1', GH_CONFIG_DIR: join(home, 'gh'), GIT_TERMINAL_PROMPT: '0' };
const env: NodeJS.ProcessEnv = { ...process.env, ...gitEnv };
delete env.GH_TOKEN;
delete env.GITHUB_TOKEN;

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

// "GitHub" (a bare repo), my clone with one pushed commit, and a second clone for "someone else".
const remote = join(base, 'remote.git');
git(base, 'init', '--bare', '-b', 'main', remote);
const app = join(base, 'app');
git(base, 'clone', remote, app);
writeFileSync(join(app, 'README.md'), '# App\n\nHello.\n');
git(app, 'add', 'README.md');
git(app, 'commit', '-m', 'Initial commit');
git(app, 'push', '-u', 'origin', 'main');
git(base, 'clone', remote, join(base, 'them'));

// A quiet throwaway profile: no telemetry, no updates, no built-in Git extension
// competing for the repository while the tests run.
const userData = join(base, 'user-data');
mkdirSync(join(userData, 'User'), { recursive: true });
writeFileSync(join(userData, 'User', 'settings.json'), JSON.stringify({
  'telemetry.telemetryLevel': 'off',
  'update.mode': 'none',
  'extensions.autoUpdate': false,
  'extensions.autoCheckUpdates': false,
  'git.enabled': false,
  'chat.disableAIFeatures': true,
  'workbench.startupEditor': 'none',
  'security.workspace.trust.enabled': false,
  'tuggo.terminal.checkPowerShell': false,
}, null, 2));

let exitCode = 0;
try {
  await runTests({
    vscodeExecutablePath,
    extensionDevelopmentPath: root,
    extensionTestsPath: join(root, 'dist-test', 'suite.cjs'),
    launchArgs: [
      app,
      '--user-data-dir', userData,
      '--extensions-dir', join(base, 'extensions'),
      '--disable-extension', 'vscode.git',
      '--disable-extension', 'vscode.github',
      '--skip-welcome',
      '--skip-release-notes',
      '--disable-workspace-trust',
    ],
    extensionTestsEnv: { ...gitEnv, TUGGO_E2E_BASE: base },
  });
} catch (error) {
  console.error(`Extension tests failed: ${(error as Error).message ?? String(error)}`);
  exitCode = 1;
} finally {
  try {
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  } catch {
    console.warn(`Could not remove ${base} (VS Code may still be closing).`);
  }
}
process.exit(exitCode);
