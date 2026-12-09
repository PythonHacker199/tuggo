// `setup` workflow: Git, GitHub sign-in, identity, defaults, editor. Every change is a Step.

import { execAction } from '../engine.ts';
import type { Engine } from '../engine.ts';
import type { Option } from '../types.ts';
import * as git from '../git/queries.ts';
import { isValidEmail, noreplyEmail } from '../git/helpers.ts';
import {
  commandExists, currentOs, detectEditors, ensureOnWindowsPath, ensurePowerShellCanRunTuggo, findExeDir, installPlan, IDE_TIPS, refreshProcessPath,
  windowsToolDirs,
} from '../platform/platform.ts';
import type { EditorDef, InstallPlan, Os, Tool } from '../platform/platform.ts';

export interface SetupResult {
  ok: boolean;
  /** Tuggo added a folder to the saved user PATH. */
  pathChanged: boolean;
  /** Something was installed or added to PATH: terminals and editors opened earlier must be reopened. */
  restartNeeded: boolean;
}

interface SetupState {
  pathChanged: boolean;
  restartNeeded: boolean;
}

export async function setup(engine: Engine): Promise<SetupResult> {
  const { ui } = engine;
  const os = currentOs();
  const state: SetupState = { pathChanged: false, restartNeeded: false };

  ui.say('Tuggo setup');
  ui.note('Gets Git and GitHub ready on this computer. You will be asked before every change.');
  ui.note('Tuggo never asks for your GitHub password or token.');

  // 0. PowerShell (Windows): only shown when it blocks the tuggo launcher.
  await ensurePowerShellCanRunTuggo(engine, os);

  // Tools installed after this terminal opened are in the saved PATH but not
  // in ours yet. Use them, instead of offering to install them again.
  const late = await refreshProcessPath(engine, os);
  if (late.length) {
    state.restartNeeded = true;
    ui.note(`Found programs installed after this window was opened: ${late.join(', ')}`);
  }

  // 1. Git
  ui.heading('1. Git');
  let gitVer = await git.gitVersion(engine);
  if (!gitVer) gitVer = await ensureTool(engine, 'git', os, state);
  if (!gitVer) {
    ui.error('\nGit is still not available.');
    ui.say('Install it (see above), open a NEW terminal, then run tuggo setup again.');
    return { ok: false, ...state };
  }
  ui.success(gitVer);

  // 2. GitHub CLI + sign-in
  ui.heading('2. GitHub sign-in');
  let ghVer = await git.ghVersion(engine);
  if (!ghVer) ghVer = await ensureTool(engine, 'gh', os, state);
  let login: string | null = null;
  if (ghVer) {
    ui.success(ghVer);
    login = await ensureGhLogin(engine);
  } else {
    ui.warn('Skipping GitHub sign-in for now (GitHub CLI is not installed).');
  }

  // 3. Identity
  ui.heading('3. Your name and email (saved in every commit)');
  await setupIdentity(engine, login);

  // 4. Defaults
  ui.heading('4. Recommended Git settings');
  await setupDefaults(engine, os);

  // 5. Editor / IDE
  ui.heading('5. Your editor / IDE');
  const editor = await setupEditor(engine, os);

  ui.heading('Setup finished');
  if (state.pathChanged || state.restartNeeded) {
    ui.warn('Close this terminal and your editor (VS Code etc.), then open them again – only then can they find');
    ui.warn('the programs that were just installed or added to your PATH.');
  }
  const tip = editor ? IDE_TIPS[editor.id] : undefined;
  if (tip) ui.info(tip);
  ui.say('Run tuggo doctor any time to check, and tuggo push inside a project to upload it.');
  return { ok: true, ...state };
}

async function ensureTool(engine: Engine, tool: Tool, os: Os, state: SetupState): Promise<string | null> {
  const { ui } = engine;
  const label = tool === 'git' ? 'Git' : 'GitHub CLI (gh)';
  const versionOf = tool === 'git' ? git.gitVersion : git.ghVersion;
  ui.warn(`${label} is not available in this terminal.`);

  if (os === 'windows') {
    const exe = tool === 'git' ? 'git.exe' : 'gh.exe';
    const dirs = windowsToolDirs(tool);
    let dir = findExeDir(dirs, exe);
    if (dir) {
      ui.info(`Found ${label} at ${dir}, but it is not on your PATH.`);
    } else {
      const plan = installPlan(tool, os, { hasWinget: Boolean(await commandExists(engine, 'winget', os)) });
      if (!(await runInstallPlan(engine, plan, label))) return null;
      state.restartNeeded = true;
      // The installer saved its folder in PATH; pick it up without reopening the terminal.
      await refreshProcessPath(engine, os);
      dir = findExeDir(dirs, exe);
    }
    // Make sure the folder is in the saved PATH too, so every new terminal and editor finds it.
    if (dir) {
      const outcome = await ensureOnWindowsPath(engine, dir);
      if (outcome === 'added') state.pathChanged = true;
      if (outcome === 'present' || outcome === 'added') ui.success(`${label} is on your PATH, so it works in every new terminal: ${dir}`);
    }
    return versionOf(engine);
  }

  const plan = installPlan(tool, os, { hasBrew: Boolean(await commandExists(engine, 'brew', os)) });
  await runInstallPlan(engine, plan, label);
  return versionOf(engine);
}

async function runInstallPlan(engine: Engine, plan: InstallPlan, label: string): Promise<boolean> {
  const { ui } = engine;
  if (plan.kind === 'manual') {
    ui.say(`\nHow to install ${label}:`);
    plan.text.split('\n').forEach((line) => ui.say(`  ${line}`));
    ui.say('Then open a new terminal and run tuggo setup again.');
    return false;
  }
  const result = await engine.runStep({
    id: `install-${label}`,
    title: `Install ${label}`,
    why: `Uses ${plan.cmd}, your system's official package manager.\nIt may ask for admin permission or ask you to accept the licence.`,
    risk: 'medium',
    action: execAction(plan.cmd, plan.args, 'interactive'),
  });
  return result.status === 'done';
}

async function ensureGhLogin(engine: Engine): Promise<string | null> {
  const { ui } = engine;
  let login = await git.ghLogin(engine);
  if (login) {
    ui.success(`Signed in to GitHub as ${login}`);
  } else {
    ui.say('You will sign in on github.com in your browser. GitHub CLI stores the key in your');
    ui.say("system's secure credential store – Tuggo never sees it.");
    const result = await engine.runStep({
      id: 'gh-login',
      title: 'Sign in to GitHub (opens your browser)',
      why: 'Official GitHub sign-in. It shows a one-time code; paste it in the browser page.',
      risk: 'medium',
      action: execAction('gh', ['auth', 'login', '--hostname', 'github.com', '--web', '--git-protocol', 'https'], 'interactive'),
    });
    if (result.status !== 'done') return null;
    login = await git.ghLogin(engine);
    if (!login) return null;
  }

  if (!(await git.credentialHelperFor(engine))) {
    await engine.runStep({
      id: 'gh-setup-git',
      title: 'Let Git use your GitHub sign-in',
      why: 'After this, git push never asks for a password.',
      risk: 'medium',
      action: execAction('gh', ['auth', 'setup-git', '--hostname', 'github.com'], 'capture'),
    });
  }
  return login;
}

async function setupIdentity(engine: Engine, login: string | null): Promise<void> {
  const { ui } = engine;
  const currentName = await git.getConfig(engine, 'user.name', { global: true });
  const currentEmail = await git.getConfig(engine, 'user.email', { global: true });

  const name = await ui.ask('Your name for commits', {
    defaultValue: currentName || undefined,
    validate: (v) => (v.length > 100 ? 'Please keep it under 100 characters.' : null),
  });
  if (name !== currentName) {
    await engine.runStep({
      id: 'config-name',
      title: 'Save your commit name',
      risk: 'medium',
      action: execAction('git', ['config', '--global', 'user.name', name], 'capture'),
    });
  }

  let noreply: string | null = null;
  if (login) {
    const user = await git.ghUser(engine);
    if (user) noreply = noreplyEmail(user.id, user.login);
  }

  const options: Option<string>[] = [];
  if (noreply) options.push({ label: noreply, hint: '(recommended – private GitHub email, hides your real one)', value: noreply });
  if (currentEmail && currentEmail !== noreply) options.push({ label: `Keep ${currentEmail}`, value: currentEmail });
  options.push({ label: 'Type a different email', value: '__type' });

  let email = options.length === 1 ? '__type' : await ui.choose('Which email should your commits use?', options);
  if (email === '__type') {
    email = await ui.ask('Email', { validate: (v) => (isValidEmail(v) ? null : 'That does not look like an email address.') });
  }
  if (!noreply) ui.note('  Tip: commit emails are public. Sign in with GitHub CLI and re-run setup to use a private one.');
  if (email !== currentEmail) {
    await engine.runStep({
      id: 'config-email',
      title: 'Save your commit email',
      risk: 'medium',
      action: execAction('git', ['config', '--global', 'user.email', email], 'capture'),
    });
  }
}

async function setupDefaults(engine: Engine, os: Os): Promise<void> {
  const wanted = [
    { key: 'init.defaultBranch', value: 'main', why: 'New repositories start on "main", the same as GitHub.' },
    { key: 'core.autocrlf', value: os === 'windows' ? 'true' : 'input', why: 'Keeps line endings consistent between Windows, macOS and Linux.' },
    { key: 'pull.rebase', value: 'false', why: 'Makes "git pull" merge by default and silences a confusing warning.' },
  ];
  for (const item of wanted) {
    const current = await git.getConfig(engine, item.key, { global: true });
    if (current === item.value) {
      engine.ui.success(`${item.key} = ${item.value}`);
      continue;
    }
    await engine.runStep({
      id: `config-${item.key}`,
      title: `Set ${item.key} to ${item.value}${current ? ` (currently ${current})` : ''}`,
      why: item.why,
      risk: 'medium',
      action: execAction('git', ['config', '--global', item.key, item.value], 'capture'),
    });
  }
}

async function setupEditor(engine: Engine, os: Os): Promise<EditorDef | null> {
  const { ui } = engine;
  const editors = await detectEditors(engine, os);
  const current = await git.getConfig(engine, 'core.editor', { global: true });
  const options: Option<(EditorDef & { found: boolean }) | null>[] = editors.map((e) => ({
    label: e.label,
    hint: e.found && !e.always ? '(found)' : undefined,
    value: e,
  }));
  options.push({ label: current ? `Keep current (${current})` : 'Skip', value: null });

  const firstFound = editors.findIndex((e) => e.found && !e.always);
  const choice = await ui.choose('Which editor/IDE do you use? (Git opens it to write commit messages)', options,
    firstFound >= 0 ? firstFound : options.length - 1);
  if (!choice) return null;
  if (!choice.found) {
    ui.warn(`  ${choice.label} was not found on this computer – Git will fail to open it until it is installed.`);
  }
  if (choice.editor !== current) {
    await engine.runStep({
      id: 'config-editor',
      title: `Use ${choice.label} for commit messages`,
      risk: 'medium',
      action: execAction('git', ['config', '--global', 'core.editor', choice.editor], 'capture'),
    });
  }
  return choice;
}
