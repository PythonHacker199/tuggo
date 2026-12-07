// `doctor` – read-only health check. Returns data; the interface decides how to show it.

import type { CanCheck } from '../exec/run.ts';
import type { Check } from '../types.ts';
import * as git from '../git/queries.ts';
import { hasCredentialsInUrl, parseGitHubUrl, redactUrl, stripCredentials } from '../git/helpers.ts';
import { isRiskyFileName } from '../safety/secrets.ts';
import { currentOs, findExeDir, windowsToolDirs } from '../platform/platform.ts';

export async function doctor(repo: CanCheck): Promise<Check[]> {
  const checks: Check[] = [];
  const add = (check: Check): void => {
    checks.push(check);
  };

  // Git
  const gitVer = await git.gitVersion(repo);
  if (gitVer) {
    add({ status: 'ok', label: 'Git installed', detail: gitVer });
  } else {
    const dir = currentOs() === 'windows' ? findExeDir(windowsToolDirs('git'), 'git.exe') : null;
    if (dir) add({ status: 'fail', label: 'Git is installed but not on your PATH', detail: dir, fix: 'pushpilot setup (it can add Git to your PATH)' });
    else add({ status: 'fail', label: 'Git not found', fix: 'pushpilot setup' });
  }

  if (gitVer) {
    const name = await git.getConfig(repo, 'user.name');
    const email = await git.getConfig(repo, 'user.email');
    if (name) add({ status: 'ok', label: 'Commit name set', detail: name });
    else add({ status: 'fail', label: 'Commit name not set', fix: 'pushpilot setup' });

    if (!email) add({ status: 'fail', label: 'Commit email not set', fix: 'pushpilot setup' });
    else if (email.endsWith('@users.noreply.github.com')) add({ status: 'ok', label: 'Commit email set', detail: `${email} (private)` });
    else add({ status: 'info', label: 'Commit email set', detail: email, fix: 'Your commit email is public. pushpilot setup can switch to a private GitHub email.' });

    const branch = await git.getConfig(repo, 'init.defaultBranch');
    if (branch === 'main') add({ status: 'ok', label: 'Default branch for new repos', detail: branch });
    else if (branch) add({ status: 'info', label: 'Default branch for new repos', detail: `${branch} (GitHub uses "main")`, fix: 'git config --global init.defaultBranch main' });
    else add({ status: 'warn', label: 'Default branch not set (Git may use "master")', fix: 'git config --global init.defaultBranch main' });

    const helper = await git.credentialHelperFor(repo);
    if (helper) add({ status: 'ok', label: 'Git knows how to sign in to GitHub', detail: helper });
    else add({ status: 'warn', label: 'No GitHub sign-in configured for Git', fix: 'pushpilot setup (signs in with GitHub CLI)' });
  }

  // GitHub CLI
  const ghVer = await git.ghVersion(repo);
  if (ghVer) {
    add({ status: 'ok', label: 'GitHub CLI installed', detail: ghVer });
    const login = await git.ghLogin(repo);
    if (login) add({ status: 'ok', label: 'Signed in to GitHub', detail: login });
    else add({ status: 'warn', label: 'Not signed in to GitHub CLI', fix: 'pushpilot setup  (or: gh auth login --web)' });
  } else {
    add({ status: 'warn', label: 'GitHub CLI (gh) not installed', detail: 'needed to create repos and sign in safely', fix: 'pushpilot setup' });
  }

  // Current folder
  if (gitVer && (await git.isRepo(repo))) {
    const root = await git.repoRoot(repo);
    const branch = await git.currentBranch(repo);
    add({ status: 'ok', label: 'Inside a Git repository', detail: `${root} (branch ${branch ?? 'detached'})` });

    const url = await git.remoteUrl(repo);
    if (!url) {
      add({ status: 'info', label: 'No remote yet', fix: 'pushpilot push can create a GitHub repo for you' });
    } else if (hasCredentialsInUrl(url)) {
      const parsed = parseGitHubUrl(stripCredentials(url));
      add({
        status: 'fail',
        label: 'Your remote URL contains a password or token',
        detail: redactUrl(url),
        fix: parsed.ok ? `git remote set-url origin ${parsed.url}` : 'git remote set-url origin <url without credentials>',
      });
    } else {
      add({ status: 'ok', label: 'Remote "origin"', detail: url });
    }

    for (const file of (await git.trackedFiles(repo)).filter((f) => isRiskyFileName(f))) {
      add({
        status: 'fail',
        label: `Secret-looking file is committed: ${file}`,
        fix: `git rm --cached "${file}"  then add it to .gitignore – and change (rotate) any keys it held`,
      });
    }
  } else if (gitVer) {
    add({ status: 'info', label: 'This folder is not a Git repository', fix: 'cd into your project, then run pushpilot push' });
  }

  return checks;
}
