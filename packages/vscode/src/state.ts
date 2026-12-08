// The read-only snapshot the sidebar and status bar show. Built only from core
// queries: nothing here changes the repository.

import { git, previewCommitMessage, run, summarize } from '@pushpilot/core';
import type { BranchInfo, CanCheck, CommitPreview, RepoSummary } from '@pushpilot/core';

export type RepoState =
  | { kind: 'no-git' }
  | { kind: 'no-repo'; folder: string }
  | { kind: 'repo'; summary: RepoSummary; suggestion: CommitPreview | null; branches: BranchInfo[] };

/**
 * Read-only queries in `cwd`. GIT_OPTIONAL_LOCKS=0 stops background `git status`
 * from briefly locking the index, so a refresh can never make the user's own
 * commit fail with "index.lock exists".
 */
export function reader(cwd: string): CanCheck {
  return { check: (cmd, args = [], options = {}) => run(cmd, args, { cwd, input: options.input, env: { GIT_OPTIONAL_LOCKS: '0' } }) };
}

export async function loadState(folder: string): Promise<RepoState> {
  const here = reader(folder);
  if (!(await git.gitVersion(here))) return { kind: 'no-git' };
  const root = (await git.isRepo(here)) ? await git.repoRoot(here) : null;
  if (!root) return { kind: 'no-repo', folder };
  const r = reader(root);
  const [summary, suggestion, branches] = await Promise.all([summarize(r), previewCommitMessage(r), git.branches(r)]);
  return { kind: 'repo', summary, suggestion, branches };
}
