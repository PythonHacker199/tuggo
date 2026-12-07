// `sync` (and `pull`): bring GitHub's changes in safely, then upload yours.
//
//   fetch → classify (up to date / ahead / behind / diverged) → refuse if
//   unsaved changes are in the way → fast-forward, merge or rebase →
//   on conflict: stop, keep files, explain → push → verify 0/0.
// Never force-pushes. Every step is previewed and approved.

import { execAction } from '../engine.ts';
import type { Engine } from '../engine.ts';
import type { Step } from '../types.ts';
import * as git from '../git/queries.ts';
import { fingerprint } from '../exec/fingerprint.ts';
import { explainPushError, isRejectedPush } from '../explain/push-errors.ts';
import { openRepo } from './repo.ts';

export type SyncStatus =
  | 'up-to-date' | 'synced' | 'pulled' | 'pushed' | 'dry-run'
  | 'no-upstream' | 'conflict' | 'blocked' | 'cancelled' | 'failed';

export const SYNC_OK: ReadonlySet<SyncStatus> = new Set<SyncStatus>(['up-to-date', 'synced', 'pulled', 'pushed', 'dry-run']);

export interface SyncOptions {
  /** false = `pull`: bring changes in, but do not upload. */
  push?: boolean;
}

type Strategy = 'merge' | 'rebase' | 'cancel';

export async function sync(engine: Engine, { push = true }: SyncOptions = {}): Promise<SyncStatus> {
  const { ui } = engine;
  if (!(await openRepo(engine))) return 'failed';

  const op = await git.operationInProgress(engine);
  if (op) {
    explainUnfinished(engine, op, await git.conflictedFiles(engine));
    return 'blocked';
  }
  const branch = await git.currentBranch(engine);
  if (!branch) {
    ui.error('You are not on a branch (detached HEAD). Switch to one first: pushpilot branch switch <name>');
    return 'blocked';
  }
  const upstream = await git.upstream(engine);
  if (!upstream) {
    if (await git.remoteUrl(engine)) ui.warn(`Branch "${branch}" is not on GitHub yet. Run pushpilot push to upload it the first time.`);
    else ui.warn('This project is not connected to GitHub yet. Run pushpilot push to connect it.');
    return 'no-upstream';
  }
  const remote = (await git.getConfig(engine, `branch.${branch}.remote`)) || 'origin';
  const remoteRef = (await git.getConfig(engine, `branch.${branch}.merge`)) || `refs/heads/${branch}`;

  // 1. Download (changes nothing locally).
  const fetched = await engine.runStep({
    id: 'fetch',
    title: `Check GitHub for new changes (fetch from ${remote})`,
    why: 'Only downloads. Your files and branches are not changed.',
    risk: 'medium',
    action: execAction('git', ['fetch', '--prune', remote]),
  });
  if (fetched.status === 'skipped') return 'cancelled';
  if (fetched.status === 'failed') {
    const explanation = explainPushError(fetched.stderr);
    ui.error('\nCould not download from GitHub.');
    explanation.lines.forEach((line) => ui.say(line));
    return 'failed';
  }
  if (fetched.status === 'dry-run') ui.note('  Dry run: using what was downloaded last time.');

  // 2. Where do we stand?
  const ab = await git.aheadBehind(engine);
  if (!ab) {
    ui.error(`Could not compare "${branch}" with ${upstream}. Does that branch still exist on GitHub? (pushpilot branch shows "gone" if not.)`);
    return 'failed';
  }
  let { ahead } = ab;
  const { behind } = ab;
  if (!ahead && !behind) {
    ui.success(`Already up to date with ${upstream}.`);
    return 'up-to-date';
  }

  // 3. Bring GitHub's commits in.
  if (behind) {
    const brought = await integrate(engine, { branch, upstream, ahead, behind });
    if (brought !== 'done' && brought !== 'dry-run') return brought;
    if (!engine.dryRun) ahead = (await git.aheadBehind(engine))?.ahead ?? ahead;
  }

  // 4. Upload ours.
  if (!push) {
    if (engine.dryRun) {
      ui.success('Dry run finished – nothing was changed.');
      return 'dry-run';
    }
    if (ahead) ui.info(`You have ${ahead} commit(s) that are not on GitHub yet. Run pushpilot push (or pushpilot sync) to upload them.`);
    ui.success(behind ? `Pulled ${behind} commit(s) from ${upstream}.` : `Nothing new on ${upstream}.`);
    return 'pulled';
  }
  if (ahead) {
    const pushed = await engine.runStep({
      id: 'push',
      title: `Upload ${ahead} commit(s) to ${upstream}`,
      why: 'Sends your new commits to GitHub. PushPilot never force-pushes.',
      risk: 'medium',
      action: execAction('git', ['push', remote, `HEAD:${remoteRef}`]),
    });
    if (pushed.status === 'skipped') return 'cancelled';
    if (pushed.status === 'failed') {
      if (isRejectedPush(pushed.stderr)) {
        ui.warn('\nGitHub got new commits while you were syncing. Run pushpilot sync again.');
      } else {
        const explanation = explainPushError(pushed.stderr);
        ui.error(`\n${explanation.title}`);
        explanation.lines.forEach((line) => ui.say(line));
      }
      return 'failed';
    }
  }
  if (engine.dryRun) {
    ui.success('Dry run finished – nothing was changed.');
    return 'dry-run';
  }

  // 5. Verify.
  const after = await git.aheadBehind(engine);
  if (after && !after.ahead && !after.behind) {
    ui.success(`In sync: "${branch}" matches ${upstream}.`);
    return behind ? 'synced' : 'pushed';
  }
  ui.warn(`Finished, but "${branch}" and ${upstream} still differ (${after?.ahead ?? '?'} ahead, ${after?.behind ?? '?'} behind). Run pushpilot sync again.`);
  return 'failed';
}

async function integrate(
  engine: Engine,
  { branch, upstream, ahead, behind }: { branch: string; upstream: string; ahead: number; behind: number },
): Promise<'done' | 'dry-run' | SyncStatus> {
  const { ui } = engine;

  // Uncommitted changes to tracked files could clash with what comes in.
  const dirty = (await git.status(engine)).filter((e) => e.x !== '?');
  if (dirty.length) {
    ui.error(`\nYou have ${dirty.length} unsaved change(s), so PushPilot will not bring in GitHub's changes yet:`);
    dirty.slice(0, 10).forEach((e) => ui.say(`  ${e.path}`));
    if (dirty.length > 10) ui.say(`  … and ${dirty.length - 10} more`);
    ui.say('Save them first with pushpilot save (or put them aside with git stash), then run this again.');
    return 'blocked';
  }

  const before = engine.dryRun ? undefined : await fingerprint(engine);
  let step: Step;
  let strategy: Exclude<Strategy, 'cancel'> = 'merge';
  if (!ahead) {
    step = {
      id: 'fast-forward',
      title: `Bring in ${behind} new commit(s) from ${upstream}`,
      why: 'Fast-forward: your branch simply moves ahead. None of your work is changed.',
      risk: 'medium',
      action: execAction('git', ['merge', '--ff-only', upstream]),
    };
  } else {
    ui.heading('You and GitHub both have new commits');
    ui.say(`  ${ahead} on this computer, ${behind} on GitHub (${upstream}).`);
    const choice = await ui.choose<Strategy>('How should they be combined?', [
      { label: 'Merge – keep both histories, add a merge commit', hint: '(recommended)', value: 'merge' },
      { label: 'Rebase – put your commits on top (tidier history; rewrites your unpushed commits)', value: 'rebase' },
      { label: 'Cancel', value: 'cancel' },
    ]);
    if (choice === 'cancel') return 'cancelled';
    strategy = choice;
    step = choice === 'merge'
      ? {
        id: 'merge',
        title: `Merge ${upstream} into ${branch}`,
        why: 'Combines GitHub\'s commits with yours. If the same lines changed in both, Git stops and asks you to choose.',
        risk: 'medium',
        action: execAction('git', ['merge', '--no-edit', upstream]),
      }
      : {
        id: 'rebase',
        title: `Rebase ${branch} onto ${upstream}`,
        why: 'Replays your commits after GitHub\'s. If the same lines changed in both, Git stops and asks you to choose.',
        risk: 'medium',
        action: execAction('git', ['rebase', upstream]),
      };
  }

  const result = await engine.runStep(step, { fingerprint: before });
  if (result.status === 'dry-run') return 'dry-run';
  if (result.status === 'skipped') return 'cancelled';
  if (result.status === 'stale') {
    ui.warn('Your files changed after the preview – nothing was done. Run the command again.');
    return 'cancelled';
  }
  if (result.status === 'done') return 'done';

  const conflicts = await git.conflictedFiles(engine);
  const op = await git.operationInProgress(engine);
  if (conflicts.length && op) {
    explainUnfinished(engine, op, conflicts);
    return 'conflict';
  }
  if (strategy === 'merge' && /unrelated histories/i.test(result.stderr)) {
    ui.warn('\nThis project and the GitHub repository have completely separate histories.');
    ui.say('That usually happens when the GitHub repo was created with its own README or licence.');
    const forced = await engine.runStep({
      id: 'merge-unrelated',
      title: `Join the two histories (merge ${upstream} with --allow-unrelated-histories)`,
      why: 'Keeps every file from both sides. Only do this if the GitHub repository really is this project.',
      risk: 'high',
      confirmQuestion: 'Joining unrelated histories cannot be undone easily.',
      confirmWord: 'merge',
      action: execAction('git', ['merge', '--no-edit', '--allow-unrelated-histories', upstream]),
    });
    if (forced.status === 'done') return 'done';
    if (forced.status === 'skipped') return 'cancelled';
    const again = await git.conflictedFiles(engine);
    const againOp = await git.operationInProgress(engine);
    if (again.length && againOp) {
      explainUnfinished(engine, againOp, again);
      return 'conflict';
    }
  }
  if (!ahead && /not possible to fast-forward|diverging/i.test(result.stderr)) {
    ui.warn('GitHub changed again while you were deciding. Run pushpilot sync again.');
  }
  return 'failed';
}

/** Explain a merge/rebase that stopped, and how to finish or undo it. Files are never touched. */
export function explainUnfinished(engine: Engine, op: git.Operation, conflicts: string[]): void {
  const { ui } = engine;
  ui.heading(conflicts.length ? 'Some files changed in both places (a conflict)' : `A ${op} is not finished yet`);
  if (conflicts.length) {
    ui.say('PushPilot stopped here and kept your files. Inside each one, both versions are marked like this:');
    ui.say('  <<<<<<<  your version  =======  GitHub\'s version  >>>>>>>');
    ui.say('Conflicted files:');
    conflicts.forEach((f) => ui.say(`  ${f}`));
  }
  if (op === 'merge') {
    ui.say('To finish: edit each file, keep the right lines, delete the marker lines, then run pushpilot save.');
    ui.say('To undo the whole merge instead:  git merge --abort');
  } else if (op === 'rebase') {
    ui.say('To finish: edit each file, then run  git add <file>  and  git rebase --continue');
    ui.say('To undo the whole rebase instead:  git rebase --abort');
  } else {
    ui.say(`To finish: fix the files, git add them, then git ${op} --continue. To undo: git ${op} --abort`);
  }
}
