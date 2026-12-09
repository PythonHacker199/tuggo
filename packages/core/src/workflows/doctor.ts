// `doctor` – read-only health check. Returns data; the interface decides how to show it.

import type { CanCheck } from '../exec/run.ts';
import type { Check } from '../types.ts';
import * as git from '../git/queries.ts';
import { hasCredentialsInUrl, parseGitHubUrl, redactUrl, stripCredentials } from '../git/helpers.ts';
import { isRiskyFileName } from '../safety/secrets.ts';
import { currentOs, findExeDir, pathContains, policyVerdict, readExecutionPolicy, readWindowsPath, windowsToolDirs } from '../platform/platform.ts';
import type { Tool } from '../platform/platform.ts';

/** Windows: a tool that is installed but this window can't run. Explains why and what to do. */
async function installedButHidden(r: CanCheck, tool: Tool, label: string): Promise<Check | null> {
  if (currentOs() !== 'windows') return null;
  const dir = findExeDir(windowsToolDirs(tool), tool === 'git' ? 'git.exe' : 'gh.exe');
  if (!dir) return null;
  const saved = `${(await readWindowsPath(r, 'Machine')) ?? ''};${(await readWindowsPath(r, 'User')) ?? ''}`;
  if (pathContains(saved, dir, 'windows')) {
    return { status: 'fail', label: `${label} is installed, but this window was opened before that`, detail: dir, fix: 'Close and reopen this terminal (and VS Code), then try again' };
  }
  return { status: 'fail', label: `${label} is installed but not on your PATH`, detail: dir, fix: 'tuggo setup (it adds it to your PATH)' };
}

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
    add((await installedButHidden(repo, 'git', 'Git')) ?? { status: 'fail', label: 'Git not found', fix: 'tuggo setup' });
  }

  if (gitVer) {
    const name = await git.getConfig(repo, 'user.name');
    const email = await git.getConfig(repo, 'user.email');
    if (name) add({ status: 'ok', label: 'Commit name set', detail: name });
    else add({ status: 'fail', label: 'Commit name not set', fix: 'tuggo setup' });

    if (!email) add({ status: 'fail', label: 'Commit email not set', fix: 'tuggo setup' });
    else if (email.endsWith('@users.noreply.github.com')) add({ status: 'ok', label: 'Commit email set', detail: `${email} (private)` });
    else add({ status: 'info', label: 'Commit email set', detail: email, fix: 'Your commit email is public. tuggo setup can switch to a private GitHub email.' });

    const branch = await git.getConfig(repo, 'init.defaultBranch');
    if (branch === 'main') add({ status: 'ok', label: 'Default branch for new repos', detail: branch });
    else if (branch) add({ status: 'info', label: 'Default branch for new repos', detail: `${branch} (GitHub uses "main")`, fix: 'git config --global init.defaultBranch main' });
    else add({ status: 'warn', label: 'Default branch not set (Git may use "master")', fix: 'git config --global init.defaultBranch main' });

    const helper = await git.credentialHelperFor(repo);
    if (helper) add({ status: 'ok', label: 'Git knows how to sign in to GitHub', detail: helper });
    else add({ status: 'warn', label: 'No GitHub sign-in configured for Git', fix: 'tuggo setup (signs in with GitHub CLI)' });
  }

  // GitHub CLI
  const ghVer = await git.ghVersion(repo);
  if (ghVer) {
    add({ status: 'ok', label: 'GitHub CLI installed', detail: ghVer });
    const login = await git.ghLogin(repo);
    if (login) add({ status: 'ok', label: 'Signed in to GitHub', detail: login });
    else add({ status: 'warn', label: 'Not signed in to GitHub CLI', fix: 'tuggo setup  (or: gh auth login --web)' });
  } else {
    add((await installedButHidden(repo, 'gh', 'GitHub CLI (gh)'))
      ?? { status: 'warn', label: 'GitHub CLI (gh) not installed', detail: 'needed to create repos and sign in safely', fix: 'tuggo setup' });
  }

  // Windows PowerShell blocks npm's tuggo.ps1 launcher unless scripts are allowed.
  const policy = await readExecutionPolicy(repo);
  if (policy) {
    const verdict = policyVerdict(policy);
    if (verdict === 'ok') add({ status: 'ok', label: 'PowerShell can run the tuggo command', detail: policy.effective });
    else if (verdict === 'locked') add({ status: 'info', label: 'PowerShell scripts are blocked by your organisation', detail: policy.effective, fix: 'In PowerShell, type tuggo.cmd instead of tuggo' });
    else add({ status: 'warn', label: 'PowerShell blocks the tuggo command ("running scripts is disabled")', detail: policy.effective, fix: 'tuggo.cmd setup  (until then, type tuggo.cmd instead of tuggo)' });
  }

  // Current folder
  if (gitVer && (await git.isRepo(repo))) {
    const root = await git.repoRoot(repo);
    const branch = await git.currentBranch(repo);
    add({ status: 'ok', label: 'Inside a Git repository', detail: `${root} (branch ${branch ?? 'detached'})` });

    const url = await git.remoteUrl(repo);
    if (!url) {
      add({ status: 'info', label: 'No remote yet', fix: 'tuggo push can create a GitHub repo for you' });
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
    add({ status: 'info', label: 'This folder is not a Git repository', fix: 'cd into your project, then run tuggo push' });
  }

  return checks;
}
