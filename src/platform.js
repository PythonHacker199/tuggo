// Operating-system specific bits: installing tools, editors, Windows PATH.

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { c } from './ui.js';

export function currentOs(platform = process.platform) {
  if (platform === 'win32') return 'windows';
  if (platform === 'darwin') return 'mac';
  return 'linux';
}

const pathSep = (os) => (os === 'windows' ? ';' : ':');

function normalizeDir(dir, os) {
  const trimmed = String(dir).trim().replace(/[\\/]+$/, '');
  return os === 'windows' ? trimmed.replace(/\//g, '\\').toLowerCase() : trimmed;
}

export function pathContains(pathValue, dir, os = currentOs()) {
  const target = normalizeDir(dir, os);
  return String(pathValue || '')
    .split(pathSep(os))
    .filter(Boolean)
    .some((entry) => normalizeDir(entry, os) === target);
}

export function appendToPath(pathValue, dir, os = currentOs()) {
  const sep = pathSep(os);
  const base = String(pathValue || '').replace(new RegExp(`\\${sep}+$`), '');
  return base ? `${base}${sep}${dir}` : dir;
}

// ---------- finding and installing tools ----------

export function windowsToolDirs(tool, env = process.env) {
  const programFiles = env.ProgramFiles || 'C:\\Program Files';
  const localAppData = env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
  if (tool === 'git') {
    return [join(programFiles, 'Git', 'cmd'), join(localAppData, 'Programs', 'Git', 'cmd')];
  }
  return [join(programFiles, 'GitHub CLI'), join(localAppData, 'Programs', 'GitHub CLI')];
}

export function findExeDir(dirs, exe) {
  return dirs.find((dir) => existsSync(join(dir, exe))) ?? null;
}

/** Full path of a program on PATH, or null. Uses `where` (Windows) / `which`. */
export async function commandExists(runner, name, os = currentOs()) {
  const r = await runner.check(os === 'windows' ? 'where' : 'which', [name]);
  return r.code === 0 ? r.stdout.split(/\r?\n/)[0].trim() : null;
}

const WINGET_IDS = { git: 'Git.Git', gh: 'GitHub.cli' };

/** How to install git or gh on this OS. { kind:'run', cmd, args } or { kind:'manual', text }. */
export function installPlan(tool, os, { hasWinget = false, hasBrew = false } = {}) {
  if (os === 'windows') {
    if (hasWinget) {
      return { kind: 'run', cmd: 'winget', args: ['install', '--id', WINGET_IDS[tool], '-e', '--source', 'winget'] };
    }
    return {
      kind: 'manual',
      text: tool === 'git'
        ? 'Download Git from https://git-scm.com/download/win and run the installer (keep the default options).'
        : 'Download GitHub CLI from https://cli.github.com and run the installer.',
    };
  }
  if (os === 'mac') {
    if (hasBrew) return { kind: 'run', cmd: 'brew', args: ['install', tool] };
    if (tool === 'git') return { kind: 'run', cmd: 'xcode-select', args: ['--install'] };
    return { kind: 'manual', text: 'Install Homebrew from https://brew.sh, then run: brew install gh' };
  }
  return {
    kind: 'manual',
    text: tool === 'git'
      ? 'Install it with your package manager:\n  Ubuntu/Debian: sudo apt install git\n  Fedora:        sudo dnf install git\n  Arch:          sudo pacman -S git'
      : 'Follow the official guide: https://github.com/cli/cli/blob/trunk/docs/install_linux.md',
  };
}

// ---------- Windows PATH ----------

const PS = ['-NoProfile', '-NonInteractive', '-Command'];

export async function readWindowsPath(runner, scope = 'User') {
  const r = await runner.check('powershell', [...PS, `[Environment]::GetEnvironmentVariable('Path','${scope}')`]);
  return r.code === 0 ? r.stdout.replace(/\r?\n$/, '') : null;
}

export function backupPath(value) {
  const dir = join(homedir(), '.pushpilot');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `path-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`);
  writeFileSync(file, value ?? '', { mode: 0o600 });
  return file;
}

/**
 * Make sure `dir` is on PATH for this process and for future terminals.
 * Only the *user* PATH is edited (no admin rights needed), after a typed
 * confirmation, and the old value is backed up first.
 * Returns 'present' | 'added' | 'skipped' | 'failed'.
 */
export async function ensureOnWindowsPath(runner, dir) {
  // This process only – lets PushPilot use the tool right away. Not persistent.
  if (!pathContains(process.env.PATH, dir, 'windows')) {
    process.env.PATH = appendToPath(process.env.PATH, dir, 'windows');
  }

  const machine = (await readWindowsPath(runner, 'Machine')) ?? '';
  const user = await readWindowsPath(runner, 'User');
  if (user === null) {
    console.log(c.yellow(`  ! Could not read your PATH. Add this folder to PATH by hand: ${dir}`));
    return 'failed';
  }
  if (pathContains(machine, dir, 'windows') || pathContains(user, dir, 'windows')) return 'present';

  const next = appendToPath(user, dir, 'windows');
  const result = await runner.step({
    title: `Add ${dir} to your PATH`,
    why: 'So this tool works in every new terminal and inside your IDE.\nOnly your user PATH changes (no admin needed). The old value is backed up first.',
    cmd: 'powershell',
    args: [...PS, "[Environment]::SetEnvironmentVariable('Path', $env:PUSHPILOT_NEW_PATH, 'User')"],
    note: `PUSHPILOT_NEW_PATH = <your current user PATH>;${dir}`,
    env: { PUSHPILOT_NEW_PATH: next },
    mode: 'capture',
    risky: { question: 'This changes your Windows user PATH.', word: 'yes' },
    before: () => {
      const file = backupPath(user);
      console.log(c.dim(`  Old PATH backed up to ${file}`));
    },
  });
  if (result.dryRun) return 'skipped';
  if (result.skipped) return 'skipped';
  return result.code === 0 ? 'added' : 'failed';
}

// ---------- editors and IDEs ----------

const NOTEPADPP = 'C:\\Program Files\\Notepad++\\notepad++.exe';

export const EDITORS = [
  { id: 'vscode', label: 'Visual Studio Code', bin: 'code', editor: 'code --wait' },
  { id: 'cursor', label: 'Cursor', bin: 'cursor', editor: 'cursor --wait' },
  { id: 'jetbrains', label: 'JetBrains IDE (IntelliJ IDEA)', bin: 'idea', editor: 'idea --wait' },
  { id: 'sublime', label: 'Sublime Text', bin: 'subl', editor: 'subl -n -w' },
  { id: 'notepadpp', label: 'Notepad++', os: 'windows', detect: () => existsSync(NOTEPADPP),
    editor: "'C:/Program Files/Notepad++/notepad++.exe' -multiInst -notabbar -nosession -noPlugin" },
  { id: 'notepad', label: 'Notepad', os: 'windows', always: true, editor: 'notepad' },
  { id: 'nano', label: 'Nano (simple terminal editor)', always: true, editor: 'nano' },
  { id: 'vim', label: 'Vim (Git’s default – hard for beginners)', always: true, editor: 'vim' },
];

export const IDE_TIPS = {
  vscode: 'VS Code uses the Git on your PATH automatically. Restart VS Code, then open Source Control (Ctrl+Shift+G).',
  cursor: 'Cursor uses the Git on your PATH automatically. Restart Cursor, then open Source Control (Ctrl+Shift+G).',
  jetbrains: 'In your JetBrains IDE: Settings → Version Control → Git → "Path to Git executable" → Test. PyCharm/WebStorm work the same way.',
  sublime: 'Sublime Text / Sublime Merge use the Git on your PATH. Restart them after setup.',
  notepadpp: 'Notepad++ will open for commit messages. Save and close the tab to finish the commit.',
  notepad: 'Notepad will open for commit messages. Save and close it to finish the commit.',
  nano: 'Nano opens in the terminal. Ctrl+O saves, Ctrl+X exits.',
  vim: 'Vim opens in the terminal. Press i to type, then Esc and :wq to save and exit.',
};

export async function detectEditors(runner, os = currentOs()) {
  const list = [];
  for (const editor of EDITORS) {
    if (editor.os && editor.os !== os) continue;
    let found = Boolean(editor.always);
    if (!found && editor.detect) found = editor.detect();
    if (!found && editor.bin) found = Boolean(await commandExists(runner, editor.bin, os));
    list.push({ ...editor, found });
  }
  return list;
}
