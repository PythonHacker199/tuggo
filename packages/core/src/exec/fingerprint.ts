import { createHash } from 'node:crypto';
import type { CanCheck } from './run.ts';

/**
 * A hash of the repository state a plan depends on: HEAD, the index and
 * working-tree status (including untracked files) and the upstream commit.
 * Taken when a plan is shown and compared again right before it runs, so a
 * stale plan is never executed.
 *
 * Limitation: further edits inside a file that is already modified or
 * untracked do not change the status output, so they are not detected.
 */
export async function fingerprint(repo: CanCheck): Promise<string> {
  const [head, status, upstream] = await Promise.all([
    repo.check('git', ['rev-parse', '-q', '--verify', 'HEAD']),
    repo.check('git', ['--no-optional-locks', 'status', '--porcelain=v2', '-z', '--untracked-files=all']),
    repo.check('git', ['rev-parse', '-q', '--verify', '@{u}']),
  ]);
  return createHash('sha256')
    .update([head.stdout, status.stdout, upstream.stdout].join('\0'))
    .digest('hex');
}
