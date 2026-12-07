// `pushpilot doctor` – read-only health check. Changes nothing.

import { c, icons } from '../ui.js';
import * as git from '../git.js';
import { isRiskyFileName } from '../secrets.js';
import { currentOs, findExeDir, windowsToolDirs } from '../platform.js';

export async function doctor(runner) {
  console.log(`${c.bold('PushPilot doctor')} ${c.dim('– read-only check, nothing will be changed')}\n`);
  const results = [];
  const add = (status, label, detail = '', fix = '') => results.push({ status, label, detail, fix });
  const os = currentOs();

  // Git
  const gitVer = await git.gitVersion(runner);
  if (gitVer) {
    add('ok', 'Git installed', gitVer);
  } else {
    const dir = os === 'windows' ? findExeDir(windowsToolDirs('git'), 'git.exe') : null;
    if (dir) add('fail', 'Git is installed but not on your PATH', dir, 'pushpilot setup (it can add Git to your PATH)');
    else add('fail', 'Git not found', '', 'pushpilot setup');
  }

  if (gitVer) {
    const name = await git.getConfig(runner, 'user.name');
    const email = await git.getConfig(runner, 'user.email');
    if (name) add('ok', 'Commit name set', name);
    else add('fail', 'Commit name not set', '', 'pushpilot setup');

    if (!email) add('fail', 'Commit email not set', '', 'pushpilot setup');
    else if (email.endsWith('@users.noreply.github.com')) add('ok', 'Commit email set', `${email} (private)`);
    else add('info', 'Commit email set', email, 'Your commit email is public. pushpilot setup can switch to a private GitHub email.');

    const branch = await git.getConfig(runner, 'init.defaultBranch');
    if (branch === 'main') add('ok', 'Default branch for new repos', branch);
    else if (branch) add('info', 'Default branch for new repos', `${branch} (GitHub uses "main")`, 'git config --global init.defaultBranch main');
    else add('warn', 'Default branch not set (Git may use "master")', '', 'git config --global init.defaultBranch main');

    const helper = await git.credentialHelperFor(runner);
    if (helper) add('ok', 'Git knows how to sign in to GitHub', helper);
    else add('warn', 'No GitHub sign-in configured for Git', '', 'pushpilot setup (signs in with GitHub CLI)');
  }

  // GitHub CLI
  const ghVer = await git.ghVersion(runner);
  if (ghVer) {
    add('ok', 'GitHub CLI installed', ghVer);
    const login = await git.ghLogin(runner);
    if (login) add('ok', 'Signed in to GitHub', login);
    else add('warn', 'Not signed in to GitHub CLI', '', 'pushpilot setup  (or: gh auth login --web)');
  } else {
    add('warn', 'GitHub CLI (gh) not installed', 'needed to create repos and sign in safely', 'pushpilot setup');
  }

  // Current folder
  if (gitVer && (await git.isRepo(runner))) {
    const root = await git.repoRoot(runner);
    const branch = await git.currentBranch(runner);
    add('ok', 'Inside a Git repository', `${root} (branch ${branch ?? 'detached'})`);

    const url = await git.remoteUrl(runner);
    if (!url) {
      add('info', 'No remote yet', '', 'pushpilot push can create a GitHub repo for you');
    } else if (git.hasCredentialsInUrl(url)) {
      const parsed = git.parseGitHubUrl(url.replace(/(:\/\/)[^/\s@]+@/, '$1'));
      add('fail', 'Your remote URL contains a password or token', git.redactUrl(url),
        parsed.ok ? `git remote set-url origin ${parsed.url}` : 'git remote set-url origin <url without credentials>');
    } else {
      add('ok', 'Remote "origin"', url);
    }

    const tracked = await git.trackedFiles(runner);
    const risky = tracked.filter((f) => isRiskyFileName(f));
    for (const file of risky) {
      add('fail', `Secret-looking file is committed: ${file}`, '',
        `git rm --cached "${file}"  then add it to .gitignore – and change (rotate) any keys it held`);
    }
  } else if (gitVer) {
    add('info', 'This folder is not a Git repository', '', 'cd into your project, then run pushpilot push');
  }

  for (const r of results) {
    const detail = r.detail ? c.dim(` – ${r.detail}`) : '';
    console.log(`${icons[r.status]} ${r.label}${detail}`);
    if (r.fix && r.status !== 'ok') console.log(c.dim(`    fix: ${r.fix}`));
  }

  const fails = results.filter((r) => r.status === 'fail').length;
  const warns = results.filter((r) => r.status === 'warn').length;
  console.log('');
  if (!fails && !warns) console.log(c.green('All good – you are ready to push.'));
  else console.log(`${fails} problem(s), ${warns} warning(s). ${c.cyan('pushpilot setup')} fixes most of them.`);
  return fails ? 1 : 0;
}
