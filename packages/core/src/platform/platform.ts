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

/**
 * Folders in the saved PATH values (Machine and User, from the registry) that
 * `current` (this program's PATH) lacks – typically tools installed after this
 * terminal or VS Code was started. Unexpanded `%VAR%` entries are skipped.
 */
export function missingPathEntries(saved: readonly string[], current: string | undefined, os: Os = currentOs()): string[] {
  const out: string[] = [];
  for (const value of saved) {
    for (const raw of value.split(pathSep(os))) {
      const dir = raw.trim();
      if (!dir || dir.includes('%')) continue;
      if (pathContains(current, dir, os) || out.some((d) => normalizeDir(d, os) === normalizeDir(dir, os))) continue;
      out.push(dir);
    }
  }
  return out;
}

/** Windows: the existing folders saved in PATH that this program can't see yet. Read-only. */
export async function stalePathEntries(r: CanCheck, os: Os = currentOs()): Promise<string[]> {
  if (os !== 'windows') return [];
  const machine = (await readWindowsPath(r, 'Machine')) ?? '';
  const user = (await readWindowsPath(r, 'User')) ?? '';
  return missingPathEntries([machine, user], process.env['PATH'], os).filter((dir) => existsSync(dir));
}

/**
 * Windows: let this program see folders that installers added to PATH after it
 * started (what reopening the terminal would do). Changes only this process.
 */
export async function refreshProcessPath(r: CanCheck, os: Os = currentOs()): Promise<string[]> {
  const added = await stalePathEntries(r, os);
  for (const dir of added) process.env['PATH'] = appendToPath(process.env['PATH'], dir, os);
  return added;
}

export function backupFilePath(now: Date = new Date()): string {
  return join(homedir(), '.tuggo', `path-backup-${now.toISOString().replace(/[:.]/g, '-')}.txt`);
}

export type PathOutcome = 'present' | 'added' | 'skipped' | 'failed';

/**
 * Make sure `dir` is on PATH for this process and for future terminals.
 * Only the *user* PATH is edited (no admin rights), after a typed
 * confirmation, and the old value is backed up first.
 */
export async function ensureOnWindowsPath(engine: Engine, dir: string): Promise<PathOutcome> {
  // This process only, so Tuggo can use the tool right away. Not persistent.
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
    note: `TUGGO_NEW_PATH = <your current user PATH>;${dir}\nThe old PATH is backed up first to ${backup}`,
    risk: 'high',
    confirmQuestion: 'This changes your Windows user PATH.',
    confirmWord: 'yes',
    action: {
      kind: 'exec',
      cmd: 'powershell',
      args: [...PS, "[Environment]::SetEnvironmentVariable('Path', $env:TUGGO_NEW_PATH, 'User')"],
      env: { TUGGO_NEW_PATH: appendToPath(user, dir, 'windows') },
      output: 'capture',
    },
    backup: { path: backup, content: user },
  });
  if (result.status === 'done') return 'added';
  if (result.status === 'failed') return 'failed';
  return 'skipped';
}

// ---------- PowerShell execution policy ----------
//
// npm installs three launchers for `tuggo`: tuggo, tuggo.cmd and tuggo.ps1.
// PowerShell prefers tuggo.ps1, and Windows PowerShell blocks *every* script
// by default ("Restricted"), so typing `tuggo` fails with "running scripts is
// disabled on this system" before Tuggo even starts. tuggo.cmd always works.

export interface PolicyReport {
  /** Effective policy for a new PowerShell window (Process scope ignored). */
  effective: string;
  /** Scope -> policy, as Get-ExecutionPolicy -List shows it. */
  scopes: Record<string, string>;
}

/** blocked: tuggo.ps1 cannot run, fixable by the user; locked: blocked by Group Policy. */
export type PolicyVerdict = 'ok' | 'blocked' | 'locked';

const BLOCKING = new Set(['restricted', 'allsigned', 'default']);
const GROUP_POLICY_SCOPES = ['MachinePolicy', 'UserPolicy'];

// The Process scope is cleared first (inside that one child process only) so a
// Bypass inherited from whoever started Tuggo does not hide the real setting.
const CLEAR_PROCESS_SCOPE = 'Set-ExecutionPolicy -Scope Process -ExecutionPolicy Undefined -Force -ErrorAction SilentlyContinue';
const POLICY_REPORT_SCRIPT = [
  CLEAR_PROCESS_SCOPE,
  "Get-ExecutionPolicy -List | ForEach-Object { '{0}={1}' -f $_.Scope, $_.ExecutionPolicy }",
  "'Effective=' + (Get-ExecutionPolicy)",
].join('; ');

export const POLICY_FIX_SCRIPT = 'Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned -Force';
export const POLICY_UNDO_SCRIPT = 'Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy Undefined';

export function parsePolicyReport(stdout: string): PolicyReport | null {
  const scopes: Record<string, string> = {};
  let effective = '';
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^\s*(\w+)=(\w+)\s*$/.exec(line);
    if (!m) continue;
    const [, key = '', value = ''] = m;
    if (key === 'Effective') effective = value;
    else scopes[key] = value;
  }
  return effective ? { effective, scopes } : null;
}

export function policyVerdict(report: PolicyReport): PolicyVerdict {
  if (!BLOCKING.has(report.effective.toLowerCase())) return 'ok';
  const enforcedByGroupPolicy = GROUP_POLICY_SCOPES.some((scope) => {
    const value = report.scopes[scope];
    return value != null && value.toLowerCase() !== 'undefined';
  });
  return enforcedByGroupPolicy ? 'locked' : 'blocked';
}

/** Windows PowerShell's execution policy, or null if it could not be read (or not Windows). */
export async function readExecutionPolicy(r: CanCheck, os: Os = currentOs()): Promise<PolicyReport | null> {
  if (os !== 'windows') return null;
  const res = await r.check('powershell', [...PS, POLICY_REPORT_SCRIPT]);
  return res.code === 0 ? parsePolicyReport(res.stdout) : null;
}

/**
 * Offer to let PowerShell run npm launchers such as tuggo.ps1. Only the
 * CurrentUser scope changes (no admin), and only after a typed confirmation.
 */
export async function ensurePowerShellCanRunTuggo(engine: Engine, os: Os = currentOs()): Promise<PolicyVerdict | null> {
  const { ui } = engine;
  const before = await readExecutionPolicy(engine, os);
  if (!before) return null;
  const verdict = policyVerdict(before);
  if (verdict === 'ok') return 'ok';

  ui.heading('Before we start: PowerShell');
  if (verdict === 'locked') {
    ui.warn(`Your organisation's policy stops PowerShell from running scripts (${before.effective}).`);
    ui.say('Tuggo cannot change that. In PowerShell, type tuggo.cmd instead of tuggo – it works the same.');
    return 'locked';
  }

  ui.warn(`PowerShell is blocking scripts on this computer (policy: ${before.effective}).`);
  ui.say('That is why typing tuggo in PowerShell says "running scripts is disabled on this system".');
  ui.say('Until this is fixed, tuggo.cmd works, and so does the Command Prompt.');
  const result = await engine.runStep({
    id: 'ps-policy',
    title: 'Let PowerShell run the tuggo command (and other npm tools)',
    why: [
      'Sets the PowerShell policy to RemoteSigned for your user account only – the setting Microsoft',
      'recommends for developers. Scripts on this computer can run; scripts downloaded from the',
      'internet still need a trusted signature. No admin rights needed.',
    ].join('\n'),
    note: `To undo it later: ${POLICY_UNDO_SCRIPT}`,
    risk: 'high',
    confirmQuestion: 'This changes a Windows security setting for your user account.',
    confirmWord: 'yes',
    action: { kind: 'exec', cmd: 'powershell', args: [...PS, `${CLEAR_PROCESS_SCOPE}; ${POLICY_FIX_SCRIPT}`], output: 'capture' },
  });
  if (result.status === 'dry-run') return 'blocked';
  if (result.status !== 'done') {
    if (result.status === 'failed') ui.warn('Windows did not accept the change.');
    ui.info('Keep typing tuggo.cmd in PowerShell for now, or use the Command Prompt.');
    return 'blocked';
  }

  const after = await readExecutionPolicy(engine, os);
  if (after && policyVerdict(after) === 'ok') {
    ui.success('PowerShell can now run tuggo. Open a new PowerShell window and type: tuggo');
    return 'ok';
  }
  ui.warn('The setting was saved, but something else still blocks scripts. Keep using tuggo.cmd.');
  return after ? policyVerdict(after) : 'blocked';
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
