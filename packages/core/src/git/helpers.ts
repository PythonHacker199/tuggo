// Pure helpers: parsers and validators. No processes, no I/O.

import type { ChangeEntry, FileStatus } from '../types.ts';

// ---------- git status ----------

/** Parse `git status --porcelain=v1 -z` output. */
export function parsePorcelainZ(output: string): ChangeEntry[] {
  const parts = output.split('\0');
  const entries: ChangeEntry[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;
    const entry: ChangeEntry = { x: part.charAt(0), y: part.charAt(1), path: part.slice(3) };
    if (entry.x === 'R' || entry.x === 'C') {
      i += 1;
      entry.from = parts[i];
    }
    entries.push(entry);
  }
  return entries;
}

export function isStaged(entry: ChangeEntry): boolean {
  return !' ?!'.includes(entry.x);
}

export function describeStatus(entry: Pick<ChangeEntry, 'x' | 'y'>): FileStatus {
  const { x, y } = entry;
  if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) return 'conflict';
  if (x === '?') return 'new';
  if (x === 'R') return 'renamed';
  if (x === 'D' || y === 'D') return 'deleted';
  if (x === 'A') return 'new';
  return 'modified';
}

// ---------- remotes ----------

const OWNER = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})';
const REPO = '[A-Za-z0-9._-]{1,100}?';

export type GitHubUrl =
  | { ok: true; kind: 'https' | 'ssh'; owner: string; repo: string; url: string; webUrl: string }
  | { ok: false; error: string };

export function hasCredentialsInUrl(url: string): boolean {
  const u = url.trim();
  return /^[a-z][a-z0-9+.-]*:\/\/[^/\s]*@/i.test(u) && !/^ssh:\/\/git@/i.test(u);
}

/** Hide anything between :// and @ (usernames, passwords, tokens). */
export function redactUrl(url: string): string {
  return url.replace(/(:\/\/)[^/\s@]+@/, '$1***@');
}

export function stripCredentials(url: string): string {
  return url.replace(/(:\/\/)[^/\s@]+@/, '$1');
}

/** Validate a GitHub remote URL. */
export function parseGitHubUrl(input: string): GitHubUrl {
  const url = input.trim();
  if (hasCredentialsInUrl(url)) {
    return {
      ok: false,
      error: 'This URL contains a username or token. Never put credentials in a URL – PushPilot signs in through GitHub CLI instead.',
    };
  }
  if (/^http:\/\//i.test(url)) return { ok: false, error: 'Use https:// – plain http is not secure.' };

  let m = url.match(new RegExp(`^https://github\\.com/(${OWNER})/(${REPO})(?:\\.git)?/?$`));
  if (m) return gitHubResult('https', m[1] ?? '', m[2] ?? '');
  m = url.match(new RegExp(`^(?:ssh://)?git@github\\.com[:/](${OWNER})/(${REPO})(?:\\.git)?/?$`));
  if (m) return gitHubResult('ssh', m[1] ?? '', m[2] ?? '');

  return {
    ok: false,
    error: 'That does not look like a GitHub repository URL. Example: https://github.com/your-name/your-repo.git',
  };
}

function gitHubResult(kind: 'https' | 'ssh', owner: string, repo: string): GitHubUrl {
  if (repo === '.' || repo === '..') return { ok: false, error: 'Invalid repository name.' };
  return {
    ok: true,
    kind,
    owner,
    repo,
    url: kind === 'https' ? `https://github.com/${owner}/${repo}.git` : `git@github.com:${owner}/${repo}.git`,
    webUrl: `https://github.com/${owner}/${repo}`,
  };
}

// ---------- names and emails ----------

export function sanitizeRepoName(folderName: string): string {
  const name = folderName
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 100);
  return name || 'my-project';
}

/** Returns an error message, or null if the name is fine. */
export function validateRepoName(name: string): string | null {
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(name)) {
    return 'Use only letters, numbers, dots, dashes and underscores (max 100 characters).';
  }
  if (name === '.' || name === '..') return 'That name is not allowed.';
  return null;
}

export function noreplyEmail(id: number, login: string): string {
  return `${id}+${login}@users.noreply.github.com`;
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

// ---------- .gitignore ----------

export const GITIGNORE_TEMPLATE: readonly string[] = [
  '# Secrets – never commit these',
  '.env',
  '.env.*',
  '!.env.example',
  '*.pem',
  '*.key',
  'id_rsa',
  'id_ed25519',
  '# Installed packages',
  'node_modules/',
  'venv/',
  '.venv/',
  '__pycache__/',
  '# Build output',
  'dist/',
  'build/',
  '# OS and editor junk',
  '.DS_Store',
  'Thumbs.db',
  '.idea/',
];

/** Template rules (not comments) that are not already in the file. */
export function missingIgnoreLines(existing = ''): string[] {
  const have = new Set(existing.split(/\r?\n/).map((line) => line.trim()));
  return GITIGNORE_TEMPLATE.filter((line) => !line.startsWith('#') && !have.has(line));
}

export function buildIgnoreBlock(existing: string, lines: readonly string[]): string {
  const needsNewline = existing !== '' && !existing.endsWith('\n');
  return `${needsNewline ? '\n' : ''}${existing ? '\n' : ''}# Added by PushPilot\n${lines.join('\n')}\n`;
}

/** Turn a repo-relative path into an anchored .gitignore rule. */
export function ignoreRuleFor(path: string): string {
  return `/${path.replace(/\\/g, '/')}`;
}
