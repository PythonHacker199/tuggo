// Operating-system specific logic: installing tools, editors, Windows PATH.

import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { CanCheck } from '../exec/run.ts';
import type { Engine } from '../engine.ts';

export type Os = 'windows' | 'mac' | 'linux';
export type Tool = 'git' | 'gh';

export function currentOs(platform: string = process.platform): Os {
  if (platform === 'win32') return 'windows';
  if (platform === 'darwin') return 'mac';
  return 'linux';
}

const pathSep = (os: Os): string => (os === 'windows' ? ';' : ':');

function normalizeDir(dir: string, os: Os): string {
  const trimmed = dir.trim().replace(/[\\/]+$/, '');
  return os === 'windows' ? trimmed.replace(/\//g, '\\').toLowerCase() : trimmed;
}

export function pathContains(pathValue: string | undefined, dir: string, os: Os = currentOs()): boolean {
  const target = normalizeDir(dir, os);
  return (pathValue ?? '')
    .split(pathSep(os))
    .filter(Boolean)
    .some((entry) => normalizeDir(entry, os) === target);
}

export function appendToPath(pathValue: string | undefined, dir: string, os: Os = currentOs()): string {
  const sep = pathSep(os);
  const base = (pathValue ?? '').replace(new RegExp(`\\${sep}+$`), '');
  return base ? `${base}${sep}${dir}` : dir;
}

// ---------- finding and installing tools ----------

export function windowsToolDirs(tool: Tool, env: NodeJS.ProcessEnv = process.env): string[] {
  const programFiles = env['ProgramFiles'] || 'C:\\Program Files';
  const localAppData = env['LOCALAPPDATA'] || join(homedir(), 'AppData', 'Local');
  if (tool === 'git') return [join(programFiles, 'Git', 'cmd'), join(localAppData, 'Programs', 'Git', 'cmd')];
  return [join(programFiles, 'GitHub CLI'), join(localAppData, 'Programs', 'GitHub CLI')];
}

export function findExeDir(dirs: readonly string[], exe: string): string | null {
  return dirs.find((dir) => existsSync(join(dir, exe))) ?? null;
}

/** Full path of a program on PATH, or null. Uses `where` (Windows) / `which`. */
export async function commandExists(r: CanCheck, name: string, os: Os = currentOs()): Promise<string | null> {
  const res = await r.check(os === 'windows' ? 'where' : 'which', [name]);
  return res.code === 0 ? (res.stdout.split(/\r?\n/)[0] ?? '').trim() : null;
}

export type InstallPlan = { kind: 'run'; cmd: string; args: string[] } | { kind: 'manual'; text: string };

const WINGET_IDS: Record<Tool, string> = { git: 'Git.Git', gh: 'GitHub.cli' };

export function installPlan(tool: Tool, os: Os, { hasWinget = false, hasBrew = false } = {}): InstallPlan {
  if (os === 'windows') {
    if (hasWinget) return { kind: 'run', cmd: 'winget', args: ['install', '--id', WINGET_IDS[tool], '-e', '--source', 'winget'] };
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

export async function readWindowsPath(r: CanCheck, scope: 'User' | 'Machine' = 'User'): Promise<string | null> {
  const res = await r.check('powershell', [...PS, `[Environment]::GetEnvironmentVariable('Path','${scope}')`]);
  return res.code === 0 ? res.stdout.replace(/\r?\n$/, '') : null;
}

export function backupFilePath(now: Date = new Date()): string {
  return join(homedir(), '.pushpilot', `path-backup-${now.toISOString().replace(/[:.]/g, '-')}.txt`);
}

export type PathOutcome = 'present' | 'added' | 'skipped' | 'failed';

/**
 * Make sure `dir` is on PATH for this process and for future terminals.
 * Only the *user* PATH is edited (no admin rights), after a typed
 * confirmation, and the old value is backed up first.
 */
export async function ensureOnWindowsPath(engine: Engine, dir: string): Promise<PathOutcome> {
  // This process only, so PushPilot can use the tool right away. Not persistent.
  if (!pathContains(process.env['PATH'], dir, 'windows')) {
    process.env['PATH'] = appendToPath(process.env['PATH'], dir, 'windows');
  }

  const machine = (await readWindowsPath(engine, 'Machine')) ?? '';
  const user = await readWindowsPath(engine, 'User');
  if (user === null) {
    engine.ui.warn(`Could not read your PATH. Add this folder to PATH by hand: ${dir}`);
    return 'failed';
  }
  if (pathContains(machine, dir, 'windows') || pathContains(user, dir, 'windows')) return 'present';

  const backup = backupFilePath();
  const result = await engine.runStep({
    id: 'path-add',
    title: `Add ${dir} to your PATH`,
    why: 'So this tool works in every new terminal and inside your IDE.\nOnly your user PATH changes (no admin needed).',
    note: `PUSHPILOT_NEW_PATH = <your current user PATH>;${dir}\nThe old PATH is backed up first to ${backup}`,
    risk: 'high',
    confirmQuestion: 'This changes your Windows user PATH.',
    confirmWord: 'yes',
    action: {
      kind: 'exec',
      cmd: 'powershell',
      args: [...PS, "[Environment]::SetEnvironmentVariable('Path', $env:PUSHPILOT_NEW_PATH, 'User')"],
      env: { PUSHPILOT_NEW_PATH: appendToPath(user, dir, 'windows') },
      output: 'capture',
    },
    backup: { path: backup, content: user },
  });
  if (result.status === 'done') return 'added';
  if (result.status === 'failed') return 'failed';
  return 'skipped';
}

// ---------- editors and IDEs ----------

export interface EditorDef {
  id: string;
  label: string;
  editor: string;
  bin?: string;
  os?: Os;
  always?: boolean;
  detect?: () => boolean;
}

const NOTEPADPP = 'C:\\Program Files\\Notepad++\\notepad++.exe';

export const EDITORS: readonly EditorDef[] = [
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

export const IDE_TIPS: Readonly<Record<string, string>> = {
  vscode: 'VS Code uses the Git on your PATH automatically. Restart VS Code, then open Source Control (Ctrl+Shift+G).',
  cursor: 'Cursor uses the Git on your PATH automatically. Restart Cursor, then open Source Control (Ctrl+Shift+G).',
  jetbrains: 'In your JetBrains IDE: Settings → Version Control → Git → "Path to Git executable" → Test. PyCharm/WebStorm work the same way.',
  sublime: 'Sublime Text / Sublime Merge use the Git on your PATH. Restart them after setup.',
  notepadpp: 'Notepad++ will open for commit messages. Save and close the tab to finish the commit.',
  notepad: 'Notepad will open for commit messages. Save and close it to finish the commit.',
  nano: 'Nano opens in the terminal. Ctrl+O saves, Ctrl+X exits.',
  vim: 'Vim opens in the terminal. Press i to type, then Esc and :wq to save and exit.',
};

export async function detectEditors(r: CanCheck, os: Os = currentOs()): Promise<(EditorDef & { found: boolean })[]> {
  const list: (EditorDef & { found: boolean })[] = [];
  for (const editor of EDITORS) {
    if (editor.os && editor.os !== os) continue;
    let found = Boolean(editor.always);
    if (!found && editor.detect) found = editor.detect();
    if (!found && editor.bin) found = Boolean(await commandExists(r, editor.bin, os));
    list.push({ ...editor, found });
  }
  return list;
}
