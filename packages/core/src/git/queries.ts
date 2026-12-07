// Read-only queries against git and the GitHub CLI. Nothing here changes anything.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { CanCheck } from '../exec/run.ts';
import type { ChangeEntry } from '../types.ts';
import { parsePorcelainZ } from './helpers.ts';

export async function gitVersion(r: CanCheck): Promise<string | null> {
  const res = await r.check('git', ['--version']);
  return res.code === 0 ? res.stdout.trim() : null;
}

export async function ghVersion(r: CanCheck): Promise<string | null> {
  const res = await r.check('gh', ['--version']);
  return res.code === 0 ? (res.stdout.split(/\r?\n/)[0] ?? '').trim() : null;
}

/** GitHub login name if GitHub CLI is signed in, else null. Never reads the token. */
export async function ghLogin(r: CanCheck): Promise<string | null> {
  const res = await r.check('gh', ['auth', 'status', '--hostname', 'github.com']);
  if (res.code !== 0) return null;
  const m = `${res.stdout}\n${res.stderr}`.match(/Logged in to github\.com (?:account |as )([A-Za-z0-9-]+)/);
  return m?.[1] ?? 'unknown';
}

/** { id, login } of the signed-in GitHub user, via the official GitHub CLI. */
export async function ghUser(r: CanCheck): Promise<{ id: number; login: string } | null> {
  const res = await r.check('gh', ['api', 'user']);
  if (res.code !== 0) return null;
  try {
    const data = JSON.parse(res.stdout) as { id?: number; login?: string };
    return data.id && data.login ? { id: data.id, login: data.login } : null;
  } catch {
    return null;
  }
}

export async function getConfig(r: CanCheck, key: string, { global = false } = {}): Promise<string> {
  const res = await r.check('git', ['config', ...(global ? ['--global'] : []), '--get', key]);
  return res.code === 0 ? res.stdout.trim() : '';
}

export async function credentialHelperFor(r: CanCheck, url = 'https://github.com'): Promise<string> {
  const res = await r.check('git', ['config', '--get-urlmatch', 'credential.helper', url]);
  return res.code === 0 ? res.stdout.trim() : '';
}

export async function isRepo(r: CanCheck): Promise<boolean> {
  const res = await r.check('git', ['rev-parse', '--is-inside-work-tree']);
  return res.code === 0 && res.stdout.trim() === 'true';
}

export async function repoRoot(r: CanCheck): Promise<string | null> {
  const res = await r.check('git', ['rev-parse', '--show-toplevel']);
  return res.code === 0 ? res.stdout.trim() : null;
}

export async function currentBranch(r: CanCheck): Promise<string | null> {
  const res = await r.check('git', ['symbolic-ref', '--short', 'HEAD']);
  return res.code === 0 ? res.stdout.trim() : null;
}

export async function hasCommits(r: CanCheck): Promise<boolean> {
  const res = await r.check('git', ['rev-parse', '--verify', '-q', 'HEAD']);
  return res.code === 0;
}

export async function remoteUrl(r: CanCheck, name = 'origin'): Promise<string | null> {
  const res = await r.check('git', ['remote', 'get-url', name]);
  return res.code === 0 ? res.stdout.trim() : null;
}

export async function upstream(r: CanCheck): Promise<string | null> {
  const res = await r.check('git', ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  return res.code === 0 ? res.stdout.trim() : null;
}

export async function aheadCount(r: CanCheck): Promise<number | null> {
  const res = await r.check('git', ['rev-list', '--count', '@{u}..HEAD']);
  return res.code === 0 ? Number(res.stdout.trim()) : null;
}

export async function status(r: CanCheck): Promise<ChangeEntry[]> {
  const res = await r.check('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  if (res.code !== 0) throw new Error(`git status failed: ${res.stderr.trim()}`);
  return parsePorcelainZ(res.stdout);
}

export async function trackedFiles(r: CanCheck): Promise<string[]> {
  const res = await r.check('git', ['ls-files', '-z']);
  return res.code === 0 ? res.stdout.split('\0').filter(Boolean) : [];
}

export async function hasStagedChanges(r: CanCheck): Promise<boolean> {
  const res = await r.check('git', ['diff', '--cached', '--quiet']);
  return res.code === 1;
}

/** Commits on HEAD not on the upstream (ahead) and the other way round (behind). Null without an upstream. */
export async function aheadBehind(r: CanCheck): Promise<{ ahead: number; behind: number } | null> {
  const res = await r.check('git', ['rev-list', '--left-right', '--count', 'HEAD...@{u}']);
  if (res.code !== 0) return null;
  const [ahead, behind] = res.stdout.trim().split(/\s+/).map(Number);
  return { ahead: ahead ?? 0, behind: behind ?? 0 };
}

export interface CommitInfo {
  hash: string;
  short: string;
  subject: string;
  author: string;
  /** ISO 8601 */
  date: string;
  relative: string;
  /** Branch and tag names pointing at this commit. */
  refs: string[];
  parents: string[];
}

const LOG_FORMAT = ['%H', '%h', '%s', '%an', '%aI', '%ar', '%D', '%P'].join('%x1f') + '%x1e';

export function parseLog(output: string): CommitInfo[] {
  return output.split('\x1e').map((record) => record.replace(/^\r?\n/, '')).filter(Boolean).map((record) => {
    const [hash = '', short = '', subject = '', author = '', date = '', relative = '', refs = '', parents = ''] = record.split('\x1f');
    return {
      hash, short, subject, author, date, relative,
      refs: refs.split(',').map((s) => s.trim().replace(/^HEAD -> /, '')).filter((s) => s && s !== 'HEAD'),
      parents: parents.split(' ').filter(Boolean),
    };
  });
}

export async function log(r: CanCheck, { limit = 20 }: { limit?: number } = {}): Promise<CommitInfo[]> {
  const res = await r.check('git', ['log', `--max-count=${limit}`, `--format=${LOG_FORMAT}`]);
  return res.code === 0 ? parseLog(res.stdout) : [];
}

/** A merge or rebase that was started and not finished (usually because of a conflict). */
export type Operation = 'merge' | 'rebase' | 'cherry-pick' | 'revert';

const OPERATION_MARKERS: [string, Operation][] = [
  ['rebase-merge', 'rebase'], ['rebase-apply', 'rebase'], ['MERGE_HEAD', 'merge'],
  ['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', 'revert'],
];

export async function operationInProgress(r: CanCheck): Promise<Operation | null> {
  const res = await r.check('git', ['rev-parse', '--absolute-git-dir']);
  if (res.code !== 0) return null;
  const gitDir = res.stdout.trim();
  for (const [marker, op] of OPERATION_MARKERS) {
    if (existsSync(join(gitDir, marker))) return op;
  }
  return null;
}

export interface BranchInfo {
  name: string;
  current: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
  /** The upstream branch was deleted on the remote. */
  gone: boolean;
  lastCommit: string;
  relative: string;
}

export async function branches(r: CanCheck): Promise<BranchInfo[]> {
  const format = ['%(HEAD)', '%(refname:short)', '%(upstream:short)', '%(upstream:track)', '%(contents:subject)', '%(committerdate:relative)'].join('%1f');
  const res = await r.check('git', ['for-each-ref', '--sort=-committerdate', `--format=${format}`, 'refs/heads']);
  if (res.code !== 0) return [];
  return res.stdout.split(/\r?\n/).filter(Boolean).map((line) => {
    const [head = '', name = '', up = '', track = '', lastCommit = '', relative = ''] = line.split('\x1f');
    return {
      name,
      current: head === '*',
      upstream: up || null,
      ahead: Number(track.match(/ahead (\d+)/)?.[1] ?? 0),
      behind: Number(track.match(/behind (\d+)/)?.[1] ?? 0),
      gone: track.includes('gone'),
      lastCommit,
      relative,
    };
  });
}

/** True if every commit of `branch` is already in `into`. */
export async function isMerged(r: CanCheck, branch: string, into: string): Promise<boolean> {
  const res = await r.check('git', ['merge-base', '--is-ancestor', `refs/heads/${branch}`, into]);
  return res.code === 0;
}

export async function isValidBranchName(r: CanCheck, name: string): Promise<boolean> {
  if (!name || name.startsWith('-')) return false;
  const res = await r.check('git', ['check-ref-format', '--branch', name]);
  return res.code === 0;
}

export async function branchExists(r: CanCheck, name: string): Promise<boolean> {
  const res = await r.check('git', ['rev-parse', '-q', '--verify', `refs/heads/${name}`]);
  return res.code === 0;
}

/** Files with unresolved conflicts. */
export async function conflictedFiles(r: CanCheck): Promise<string[]> {
  const res = await r.check('git', ['diff', '--name-only', '--diff-filter=U', '-z']);
  return res.code === 0 ? res.stdout.split('\0').filter(Boolean) : [];
}
