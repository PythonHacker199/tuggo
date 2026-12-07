// Repository overview: one read-only snapshot that every interface can show,
// plus a plain-English suggestion for what to do next.

import type { CanCheck } from '../exec/run.ts';
import type { Engine } from '../engine.ts';
import type { ChangeEntry, ChangeListItem } from '../types.ts';
import * as git from '../git/queries.ts';
import type { CommitInfo, Operation } from '../git/queries.ts';
import { describeStatus, isStaged, redactUrl } from '../git/helpers.ts';
import { isRiskyFileName } from '../safety/secrets.ts';

export interface RepoSummary {
  root: string;
  /** null when HEAD is detached. */
  branch: string | null;
  hasCommits: boolean;
  /** origin URL with any credentials removed. */
  remote: string | null;
  upstream: string | null;
  /** Counted against the last download (fetch) – run sync for fresh numbers. */
  ahead: number | null;
  behind: number | null;
  operation: Operation | null;
  conflicts: string[];
  changes: ChangeListItem[];
  counts: { staged: number; unstaged: number; untracked: number };
  lastCommit: CommitInfo | null;
  next: NextStep;
}

export interface NextStep {
  /** The command to run, or null when there is nothing to do. */
  command: string | null;
  reason: string;
}

/**
 * Make sure Git works and we are inside a repository; move the engine to its
 * top folder. Prints the problem and returns false otherwise.
 */
export async function openRepo(engine: Engine): Promise<boolean> {
  if (!(await git.gitVersion(engine))) {
    engine.ui.error('Git is not installed or not on your PATH. Run: pushpilot setup');
    return false;
  }
  const root = (await git.isRepo(engine)) ? await git.repoRoot(engine) : null;
  if (!root) {
    engine.ui.error('This folder is not a Git repository. Run pushpilot init to start one (or pushpilot push to do everything).');
    return false;
  }
  engine.cwd = root;
  return true;
}

export function toChangeList(entries: ChangeEntry[]): ChangeListItem[] {
  return entries.map((e) => {
    const status = describeStatus(e);
    return { status, path: e.path, staged: isStaged(e), risky: status !== 'deleted' && isRiskyFileName(e.path) };
  });
}

export async function summarize(r: CanCheck): Promise<RepoSummary> {
  const root = (await git.repoRoot(r)) ?? '';
  const [branch, hasCommits, remote, upstream, operation, entries] = await Promise.all([
    git.currentBranch(r), git.hasCommits(r), git.remoteUrl(r), git.upstream(r), git.operationInProgress(r), git.status(r),
  ]);
  const ab = upstream ? await git.aheadBehind(r) : null;
  const lastCommit = hasCommits ? ((await git.log(r, { limit: 1 }))[0] ?? null) : null;
  const conflicts = entries.filter((e) => describeStatus(e) === 'conflict').map((e) => e.path);
  const counts = {
    staged: entries.filter((e) => isStaged(e)).length,
    unstaged: entries.filter((e) => e.x !== '?' && e.y !== ' ').length,
    untracked: entries.filter((e) => e.x === '?').length,
  };

  const summary: Omit<RepoSummary, 'next'> = {
    root,
    branch,
    hasCommits,
    remote: remote ? redactUrl(remote) : null,
    upstream,
    ahead: ab?.ahead ?? null,
    behind: ab?.behind ?? null,
    operation,
    conflicts,
    changes: toChangeList(entries),
    counts,
    lastCommit,
  };
  return { ...summary, next: nextStep(summary) };
}

export function nextStep(s: Omit<RepoSummary, 'next'>): NextStep {
  if (s.operation === 'rebase') {
    return s.conflicts.length
      ? { command: null, reason: 'A rebase stopped on a conflict. Fix the files listed, then: git add <file> and git rebase --continue (or git rebase --abort to undo).' }
      : { command: 'git rebase --continue', reason: 'A rebase is waiting to continue.' };
  }
  if (s.operation === 'merge') {
    return s.conflicts.length
      ? { command: null, reason: 'A merge stopped on a conflict. Fix the files listed (remove the <<<<<<< ======= >>>>>>> lines), then run pushpilot save to finish it – or git merge --abort to undo.' }
      : { command: 'pushpilot save', reason: 'All conflicts are fixed – save to finish the merge.' };
  }
  if (s.operation) return { command: null, reason: `A ${s.operation} is in progress. Finish it with git ${s.operation} --continue, or undo it with git ${s.operation} --abort.` };
  if (s.changes.length) return { command: 'pushpilot save', reason: 'You have changes that are not saved (committed) yet.' };
  if (!s.hasCommits) return { command: null, reason: 'Nothing here yet – add some files to this folder, then run pushpilot save.' };
  if (!s.remote) return { command: 'pushpilot push', reason: 'This project is not connected to GitHub yet.' };
  if (!s.branch) return { command: 'pushpilot branch switch', reason: 'You are not on a branch (detached HEAD). Switch to a branch before making changes.' };
  if (!s.upstream) return { command: 'pushpilot push', reason: `Branch "${s.branch}" is not on GitHub yet.` };
  if (s.ahead && s.behind) return { command: 'pushpilot sync', reason: `You and GitHub both have new commits (${s.ahead} here, ${s.behind} there).` };
  if (s.behind) return { command: 'pushpilot pull', reason: `GitHub has ${s.behind} new commit(s) you don't have yet.` };
  if (s.ahead) return { command: 'pushpilot push', reason: `You have ${s.ahead} commit(s) that are not on GitHub yet.` };
  return { command: null, reason: 'Everything is saved and up to date (as of the last sync).' };
}
