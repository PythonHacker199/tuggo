// `branch` – list, create, switch and delete branches. Deleting checks whether
// the work is merged first; unmerged work needs the branch name typed to delete.

import { execAction } from '../engine.ts';
import type { Engine } from '../engine.ts';
import type { Option } from '../types.ts';
import * as git from '../git/queries.ts';
import { openRepo } from './repo.ts';

export type BranchStatus = 'done' | 'dry-run' | 'cancelled' | 'invalid' | 'failed';

async function askBranchName(engine: Engine): Promise<string> {
  return engine.ui.ask('Name for the new branch (for example fix-login or feature/dark-mode)', {
    validate: (v) => (/\s/.test(v) ? 'Branch names cannot contain spaces – use - instead.' : null),
  });
}

export async function createBranch(engine: Engine, name?: string): Promise<BranchStatus> {
  const { ui } = engine;
  if (!(await openRepo(engine))) return 'failed';
  const wanted = name ?? (await askBranchName(engine));
  if (!(await git.isValidBranchName(engine, wanted))) {
    ui.error(`"${wanted}" is not a valid branch name. Use letters, numbers, - and /, for example fix-login.`);
    return 'invalid';
  }
  if (await git.branchExists(engine, wanted)) {
    ui.error(`A branch called "${wanted}" already exists. Switch to it with: pushpilot branch switch ${wanted}`);
    return 'invalid';
  }
  const from = (await git.currentBranch(engine)) ?? 'the current commit';
  const result = await engine.runStep({
    id: 'branch-create',
    title: `Create branch "${wanted}" from ${from} and switch to it`,
    why: 'A branch is a separate line of work. Your unsaved changes come with you.',
    risk: 'medium',
    action: execAction('git', ['switch', '-c', wanted], 'capture'),
  });
  return toStatus(result.status);
}

export async function switchBranch(engine: Engine, name?: string): Promise<BranchStatus> {
  const { ui } = engine;
  if (!(await openRepo(engine))) return 'failed';
  const all = await git.branches(engine);
  let target = name;
  if (!target) {
    const others = all.filter((b) => !b.current);
    if (!others.length) {
      ui.say('There is no other branch yet. Create one with: pushpilot branch new <name>');
      return 'cancelled';
    }
    const options: Option<string | null>[] = others.map((b) => ({ label: b.name, hint: b.relative ? `(last commit ${b.relative})` : undefined, value: b.name }));
    options.push({ label: 'Cancel', value: null });
    const picked = await ui.choose('Switch to which branch?', options);
    if (!picked) return 'cancelled';
    target = picked;
  }
  if (all.some((b) => b.current && b.name === target)) {
    ui.info(`You are already on "${target}".`);
    return 'done';
  }

  const local = await git.branchExists(engine, target);
  if (!local) {
    const remoteRef = await engine.check('git', ['rev-parse', '-q', '--verify', `refs/remotes/origin/${target}`]);
    if (remoteRef.code !== 0) {
      ui.error(`There is no branch called "${target}". See all branches with: pushpilot branch`);
      return 'invalid';
    }
  }
  const dirty = (await git.status(engine)).filter((e) => e.x !== '?').length;
  const result = await engine.runStep({
    id: 'branch-switch',
    title: local ? `Switch to branch "${target}"` : `Download branch "${target}" from GitHub and switch to it`,
    why: dirty
      ? `Your ${dirty} unsaved change(s) come with you. If they clash with "${target}", Git stops and changes nothing.`
      : 'Your files change to match that branch. Nothing is lost – switch back any time.',
    risk: 'medium',
    action: execAction('git', local ? ['switch', target] : ['switch', '--track', `origin/${target}`], 'capture'),
  });
  if (result.status === 'failed' && /overwritten|would be lost/i.test(result.stderr)) {
    ui.warn('Git stopped because your unsaved changes would be overwritten. Save them first (pushpilot save) or stash them (git stash).');
  }
  return toStatus(result.status);
}

export async function deleteBranch(engine: Engine, name?: string): Promise<BranchStatus> {
  const { ui } = engine;
  if (!(await openRepo(engine))) return 'failed';
  const all = await git.branches(engine);
  let target = name;
  if (!target) {
    const options: Option<string | null>[] = all.filter((b) => !b.current).map((b) => ({ label: b.name, value: b.name }));
    if (!options.length) {
      ui.say('There is no other branch to delete.');
      return 'cancelled';
    }
    options.push({ label: 'Cancel', value: null });
    const picked = await ui.choose('Delete which branch?', options);
    if (!picked) return 'cancelled';
    target = picked;
  }
  const info = all.find((b) => b.name === target);
  if (!info) {
    ui.error(`There is no branch called "${target}". See all branches with: pushpilot branch`);
    return 'invalid';
  }
  if (info.current) {
    ui.error(`You are on "${target}". Switch to another branch first: pushpilot branch switch`);
    return 'invalid';
  }

  // Safe to delete when every commit is in the current branch, or already on GitHub.
  const mergedHere = await git.isMerged(engine, target, 'HEAD');
  const onGitHub = info.upstream && !info.gone ? await git.isMerged(engine, target, `refs/remotes/${info.upstream}`) : false;
  if (mergedHere || onGitHub) {
    const result = await engine.runStep({
      id: 'branch-delete',
      title: `Delete branch "${target}"`,
      why: mergedHere ? 'All of its work is already in your current branch.' : `All of its work is on GitHub (${info.upstream}). Only this computer's copy is deleted.`,
      risk: 'medium',
      action: execAction('git', ['branch', mergedHere ? '-d' : '-D', '--', target], 'capture'),
    });
    return toStatus(result.status);
  }

  const unmerged = await engine.check('git', ['rev-list', '--count', `HEAD..refs/heads/${target}`]);
  const count = Number(unmerged.stdout.trim()) || 0;
  const result = await engine.runStep({
    id: 'branch-delete-unmerged',
    title: `Delete branch "${target}" and its ${count} unmerged commit(s)`,
    why: 'This work is not in any other branch and not on GitHub. Git keeps deleted commits for about 30 days (git reflog), after that they are gone.',
    risk: 'high',
    confirmQuestion: 'This deletes work that exists nowhere else.',
    confirmWord: target,
    action: execAction('git', ['branch', '-D', '--', target], 'capture'),
  });
  return toStatus(result.status);
}

function toStatus(status: string): BranchStatus {
  if (status === 'done') return 'done';
  if (status === 'dry-run') return 'dry-run';
  if (status === 'skipped' || status === 'stale') return 'cancelled';
  return 'failed';
}
