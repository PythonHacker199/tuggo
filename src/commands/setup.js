// `pushpilot setup` – guided first-time setup. Every change asks first.

import { c, icons, ask, choose, heading, indent } from '../ui.js';
import * as git from '../git.js';
import {
  currentOs, commandExists, detectEditors, ensureOnWindowsPath, findExeDir,
  installPlan, IDE_TIPS, windowsToolDirs,
} from '../platform.js';

export async function setup(runner) {
  const os = currentOs();
  const state = { pathChanged: false };

  console.log(c.bold('PushPilot setup'));
  console.log(c.dim('Gets Git and GitHub ready on this computer. You will be asked before every change.'));
  console.log(c.dim('PushPilot never asks for your GitHub password or token.'));

  // 1. Git
  heading('1. Git');
  let gitVer = await git.gitVersion(runner);
  if (!gitVer) gitVer = await ensureTool(runner, 'git', os, state);
  if (!gitVer) {
    console.log(c.red('\nGit is still not available.'));
    console.log('Install it (see above), open a NEW terminal, then run pushpilot setup again.');
    return 1;
  }
  console.log(`${icons.ok} ${gitVer}`);

  // 2. GitHub CLI + sign-in
  heading('2. GitHub sign-in');
  let ghVer = await git.ghVersion(runner);
  if (!ghVer) ghVer = await ensureTool(runner, 'gh', os, state);
  let login = null;
  if (ghVer) {
    console.log(`${icons.ok} ${ghVer}`);
    login = await ensureGhLogin(runner);
  } else {
    console.log(c.yellow('Skipping GitHub sign-in for now (GitHub CLI is not installed).'));
  }

  // 3. Name and email
  heading('3. Your name and email (saved in every commit)');
  await setupIdentity(runner, login);

  // 4. Sensible defaults
  heading('4. Recommended Git settings');
  await setupDefaults(runner, os);

  // 5. Editor / IDE
  heading('5. Your editor / IDE');
  const editor = await setupEditor(runner, os);

  // Done
  heading('Setup finished');
  if (state.pathChanged) {
    console.log(c.yellow('Your PATH was changed: close this terminal and your IDE, then open them again.'));
  }
  if (editor && IDE_TIPS[editor.id]) console.log(`${icons.info} ${IDE_TIPS[editor.id]}`);
  console.log(`Run ${c.cyan('pushpilot doctor')} any time to check, and ${c.cyan('pushpilot push')} inside a project to upload it.`);
  return 0;
}

async function ensureTool(runner, tool, os, state) {
  const label = tool === 'git' ? 'Git' : 'GitHub CLI (gh)';
  const versionOf = tool === 'git' ? git.gitVersion : git.ghVersion;
  console.log(c.yellow(`${label} is not available in this terminal.`));

  if (os === 'windows') {
    const exe = tool === 'git' ? 'git.exe' : 'gh.exe';
    const dirs = windowsToolDirs(tool);
    let dir = findExeDir(dirs, exe);
    if (dir) {
      console.log(`${icons.info} Found ${label} at ${dir}, but it is not on your PATH.`);
    } else {
      const plan = installPlan(tool, os, { hasWinget: Boolean(await commandExists(runner, 'winget', os)) });
      if (!(await runInstallPlan(runner, plan, label))) return null;
      dir = findExeDir(dirs, exe);
    }
    if (dir) {
      const outcome = await ensureOnWindowsPath(runner, dir);
      if (outcome === 'added') state.pathChanged = true;
    }
    return versionOf(runner);
  }

  const plan = installPlan(tool, os, { hasBrew: Boolean(await commandExists(runner, 'brew', os)) });
  await runInstallPlan(runner, plan, label);
  return versionOf(runner);
}

async function runInstallPlan(runner, plan, label) {
  if (plan.kind === 'manual') {
    console.log(`\n${c.bold(`How to install ${label}:`)}`);
    console.log(indent(plan.text, 2));
    console.log(`Then open a new terminal and run ${c.cyan('pushpilot setup')} again.`);
    return false;
  }
  const result = await runner.step({
    title: `Install ${label}`,
    why: `Uses ${plan.cmd}, your system's official package manager.\nIt may ask for admin permission or ask you to accept the licence.`,
    cmd: plan.cmd,
    args: plan.args,
    mode: 'inherit',
  });
  return result.code === 0 && !result.dryRun;
}

async function ensureGhLogin(runner) {
  let login = await git.ghLogin(runner);
  if (login) {
    console.log(`${icons.ok} Signed in to GitHub as ${c.bold(login)}`);
  } else {
    console.log('You will sign in on github.com in your browser. GitHub CLI stores the key in your');
    console.log("system's secure credential store – PushPilot never sees it.");
    const result = await runner.step({
      title: 'Sign in to GitHub (opens your browser)',
      why: 'Official GitHub sign-in. It shows a one-time code; paste it in the browser page.',
      cmd: 'gh',
      args: ['auth', 'login', '--hostname', 'github.com', '--web', '--git-protocol', 'https'],
      mode: 'inherit',
    });
    if (result.code !== 0 || result.dryRun) return null;
    login = await git.ghLogin(runner);
    if (!login) return null;
  }

  if (!(await git.credentialHelperFor(runner))) {
    await runner.step({
      title: 'Let Git use your GitHub sign-in',
      why: 'After this, git push never asks for a password.',
      cmd: 'gh',
      args: ['auth', 'setup-git', '--hostname', 'github.com'],
      mode: 'capture',
    });
  }
  return login;
}

async function setupIdentity(runner, login) {
  const currentName = await git.getConfig(runner, 'user.name', { global: true });
  const currentEmail = await git.getConfig(runner, 'user.email', { global: true });

  const name = await ask('Your name for commits', {
    defaultValue: currentName || undefined,
    validate: (v) => (v.length > 100 ? 'Please keep it under 100 characters.' : null),
  });
  if (name !== currentName) {
    await runner.step({
      title: 'Save your commit name',
      cmd: 'git',
      args: ['config', '--global', 'user.name', name],
      mode: 'capture',
    });
  }

  let noreply = null;
  if (login) {
    const user = await git.ghUser(runner);
    if (user) noreply = git.noreplyEmail(user.id, user.login);
  }

  const options = [];
  if (noreply) options.push({ label: noreply, hint: '(recommended – private GitHub email, hides your real one)', value: noreply });
  if (currentEmail && currentEmail !== noreply) options.push({ label: `Keep ${currentEmail}`, value: currentEmail });
  options.push({ label: 'Type a different email', value: '__type' });

  let email = options.length === 1 ? '__type' : await choose('Which email should your commits use?', options);
  if (email === '__type') {
    email = await ask('Email', { validate: (v) => (git.isValidEmail(v) ? null : 'That does not look like an email address.') });
  }
  if (!noreply) {
    console.log(c.dim('  Tip: commit emails are public. Sign in with GitHub CLI and re-run setup to use a private one.'));
  }
  if (email !== currentEmail) {
    await runner.step({
      title: 'Save your commit email',
      cmd: 'git',
      args: ['config', '--global', 'user.email', email],
      mode: 'capture',
    });
  }
}

async function setupDefaults(runner, os) {
  const wanted = [
    { key: 'init.defaultBranch', value: 'main', why: 'New repositories start on "main", the same as GitHub.' },
    { key: 'core.autocrlf', value: os === 'windows' ? 'true' : 'input', why: 'Keeps line endings consistent between Windows, macOS and Linux.' },
    { key: 'pull.rebase', value: 'false', why: 'Makes "git pull" merge by default and silences a confusing warning.' },
  ];
  for (const item of wanted) {
    const current = await git.getConfig(runner, item.key, { global: true });
    if (current === item.value) {
      console.log(`${icons.ok} ${item.key} = ${item.value}`);
      continue;
    }
    await runner.step({
      title: `Set ${item.key} to ${item.value}${current ? ` (currently ${current})` : ''}`,
      why: item.why,
      cmd: 'git',
      args: ['config', '--global', item.key, item.value],
      mode: 'capture',
    });
  }
}

async function setupEditor(runner, os) {
  const editors = await detectEditors(runner, os);
  const current = await git.getConfig(runner, 'core.editor', { global: true });
  const options = editors.map((e) => ({
    label: e.label + (e.found && !e.always ? c.green(' (found)') : ''),
    value: e,
  }));
  options.push({ label: current ? `Keep current (${current})` : 'Skip', value: null });

  const firstFound = editors.findIndex((e) => e.found && !e.always);
  const choice = await choose('Which editor/IDE do you use? (Git opens it to write commit messages)', options, {
    defaultIndex: firstFound >= 0 ? firstFound : options.length - 1,
  });
  if (!choice) return null;
  if (!choice.found) {
    console.log(c.yellow(`  ${choice.label} was not found on this computer – Git will fail to open it until it is installed.`));
  }
  if (choice.editor !== current) {
    await runner.step({
      title: `Use ${choice.label} for commit messages`,
      cmd: 'git',
      args: ['config', '--global', 'core.editor', choice.editor],
      mode: 'capture',
    });
  }
  return choice;
}
