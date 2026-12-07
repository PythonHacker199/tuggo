// Read-only views: diff and history. Secrets are masked before anything is returned.

import type { CanCheck } from '../exec/run.ts';
import * as git from '../git/queries.ts';
import type { CommitInfo } from '../git/queries.ts';
import { maskSecrets } from '../safety/secrets.ts';

/** Longest diff text returned; the rest is cut off (the file list is always complete). */
export const MAX_DIFF_CHARS = 400_000;

export interface DiffFile {
  path: string;
  /** null for binary files. */
  added: number | null;
  deleted: number | null;
}

export interface DiffResult {
  /** true = only staged changes; false = everything not yet committed. */
  staged: boolean;
  files: DiffFile[];
  /** New files Git does not track yet (not part of the diff text). */
  untracked: string[];
  /** Unified diff with secrets masked. */
  text: string;
  truncated: boolean;
}

/** Parse `git diff --numstat -z`. */
export function parseNumstatZ(output: string): DiffFile[] {
  const parts = output.split('\0');
  const files: DiffFile[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;
    const [added = '-', deleted = '-', path = ''] = part.split('\t');
    let name = path;
    if (!path) {
      // Rename/copy: the old and new paths follow as separate entries.
      i += 2;
      name = parts[i] ?? '';
    }
    files.push({ path: name, added: added === '-' ? null : Number(added), deleted: deleted === '-' ? null : Number(deleted) });
  }
  return files;
}

export async function diff(r: CanCheck, { staged = false, paths = [] }: { staged?: boolean; paths?: string[] } = {}): Promise<DiffResult> {
  const base = staged ? ['--cached'] : (await git.hasCommits(r)) ? ['HEAD'] : [];
  // --no-ext-diff: never start an external diff program configured by someone else.
  const common = ['diff', '--no-color', '--no-ext-diff', ...base];
  const tail = paths.length ? ['--', ...paths] : [];
  const [patch, numstat] = await Promise.all([
    r.check('git', [...common, ...tail]),
    r.check('git', [...common, '--numstat', '-z', ...tail]),
  ]);
  if (patch.code !== 0) throw new Error(`git diff failed: ${patch.stderr.trim()}`);

  const untracked = staged ? [] : (await git.status(r)).filter((e) => e.x === '?').map((e) => e.path)
    .filter((p) => !paths.length || paths.some((want) => p === want || p.startsWith(`${want.replace(/[\\/]$/, '')}/`)));
  const truncated = patch.stdout.length > MAX_DIFF_CHARS;
  const text = maskSecrets(truncated ? patch.stdout.slice(0, MAX_DIFF_CHARS) : patch.stdout);
  return { staged, files: parseNumstatZ(numstat.stdout), untracked, text, truncated };
}

export interface HistoryResult {
  commits: CommitInfo[];
  /** `git log --graph` drawing for text interfaces (secrets masked). */
  graph: string;
}

export async function history(r: CanCheck, { limit = 20 }: { limit?: number } = {}): Promise<HistoryResult> {
  if (!(await git.hasCommits(r))) return { commits: [], graph: '' };
  const n = Math.max(1, Math.min(Math.floor(limit), 1000));
  const [commits, graph] = await Promise.all([
    git.log(r, { limit: n }),
    r.check('git', ['log', '--graph', '--no-color', `--max-count=${n}`, '--format=%h %s  (%ar, %an)%d']),
  ]);
  return {
    commits: commits.map((c) => ({ ...c, subject: maskSecrets(c.subject) })),
    graph: maskSecrets(graph.stdout.trimEnd()),
  };
}
