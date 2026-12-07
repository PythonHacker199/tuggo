// Read-only queries against git and the GitHub CLI. Nothing here changes anything.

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
