// Read-only helpers around git and the GitHub CLI, plus pure validators.
// Nothing in this file changes anything; changes go through runner.step().

export async function gitVersion(runner) {
  const r = await runner.check('git', ['--version']);
  return r.code === 0 ? r.stdout.trim() : null;
}

export async function ghVersion(runner) {
  const r = await runner.check('gh', ['--version']);
  return r.code === 0 ? r.stdout.split(/\r?\n/)[0].trim() : null;
}

/** GitHub login name if GitHub CLI is signed in, else null. Never reads the token. */
export async function ghLogin(runner) {
  const r = await runner.check('gh', ['auth', 'status', '--hostname', 'github.com']);
  if (r.code !== 0) return null;
  const m = `${r.stdout}\n${r.stderr}`.match(/Logged in to github\.com (?:account |as )([A-Za-z0-9-]+)/);
  return m ? m[1] : 'unknown';
}

/** { id, login } of the signed-in GitHub user (via the official GitHub CLI). */
export async function ghUser(runner) {
  const r = await runner.check('gh', ['api', 'user']);
  if (r.code !== 0) return null;
  try {
    const data = JSON.parse(r.stdout);
    return data && data.id && data.login ? { id: data.id, login: data.login } : null;
  } catch {
    return null;
  }
}

export async function getConfig(runner, key, { global = false } = {}) {
  const args = ['config', ...(global ? ['--global'] : []), '--get', key];
  const r = await runner.check('git', args);
  return r.code === 0 ? r.stdout.trim() : '';
}

export async function credentialHelperFor(runner, url = 'https://github.com') {
  const r = await runner.check('git', ['config', '--get-urlmatch', 'credential.helper', url]);
  return r.code === 0 ? r.stdout.trim() : '';
}

export async function isRepo(runner) {
  const r = await runner.check('git', ['rev-parse', '--is-inside-work-tree']);
  return r.code === 0 && r.stdout.trim() === 'true';
}

export async function repoRoot(runner) {
  const r = await runner.check('git', ['rev-parse', '--show-toplevel']);
  return r.code === 0 ? r.stdout.trim() : null;
}

export async function currentBranch(runner) {
  const r = await runner.check('git', ['symbolic-ref', '--short', 'HEAD']);
  return r.code === 0 ? r.stdout.trim() : null;
}

export async function hasCommits(runner) {
  const r = await runner.check('git', ['rev-parse', '--verify', '-q', 'HEAD']);
  return r.code === 0;
}

export async function remoteUrl(runner, name = 'origin') {
  const r = await runner.check('git', ['remote', 'get-url', name]);
  return r.code === 0 ? r.stdout.trim() : null;
}

export async function upstream(runner) {
  const r = await runner.check('git', ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  return r.code === 0 ? r.stdout.trim() : null;
}

export async function aheadCount(runner) {
  const r = await runner.check('git', ['rev-list', '--count', '@{u}..HEAD']);
  return r.code === 0 ? Number(r.stdout.trim()) : null;
}

export async function status(runner) {
  const r = await runner.check('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  if (r.code !== 0) throw new Error(`git status failed: ${r.stderr.trim()}`);
  return parsePorcelainZ(r.stdout);
}

export async function trackedFiles(runner) {
  const r = await runner.check('git', ['ls-files', '-z']);
  return r.code === 0 ? r.stdout.split('\0').filter(Boolean) : [];
}

// ---------- pure helpers (unit-tested) ----------

/** Parse `git status --porcelain=v1 -z` output. */
export function parsePorcelainZ(output) {
  const parts = String(output).split('\0');
  const entries = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;
    const entry = { x: part[0], y: part[1], path: part.slice(3) };
    if (entry.x === 'R' || entry.x === 'C') entry.from = parts[++i];
    entries.push(entry);
  }
  return entries;
}

export function isStaged(entry) {
  return !' ?!'.includes(entry.x);
}

export function describeStatus(entry) {
  const { x, y } = entry;
  if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) return 'conflict';
  if (x === '?') return 'new';
  if (x === 'R') return 'renamed';
  if (x === 'D' || y === 'D') return 'deleted';
  if (x === 'A') return 'new';
  return 'modified';
}

const OWNER = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})';
const REPO = '[A-Za-z0-9._-]{1,100}?';

export function hasCredentialsInUrl(url) {
  return /^[a-z][a-z0-9+.-]*:\/\/[^/\s]*@/i.test(String(url).trim()) && !/^ssh:\/\/git@/i.test(String(url).trim());
}

/** Hide anything between :// and @ (usernames, passwords, tokens). */
export function redactUrl(url) {
  return String(url).replace(/(:\/\/)[^/\s@]+@/, '$1***@');
}

/** Validate a GitHub remote URL. Returns { ok, kind, owner, repo, url, webUrl } or { ok:false, error }. */
export function parseGitHubUrl(input) {
  const url = String(input).trim();
  if (hasCredentialsInUrl(url)) {
    return {
      ok: false,
      error: 'This URL contains a username or token. Never put credentials in a URL – PushPilot signs in through GitHub CLI instead.',
    };
  }
  if (/^http:\/\//i.test(url)) return { ok: false, error: 'Use https:// – plain http is not secure.' };

  let m = url.match(new RegExp(`^https://github\\.com/(${OWNER})/(${REPO})(?:\\.git)?/?$`));
  if (m) return gitHubResult('https', m[1], m[2]);
  m = url.match(new RegExp(`^(?:ssh://)?git@github\\.com[:/](${OWNER})/(${REPO})(?:\\.git)?/?$`));
  if (m) return gitHubResult('ssh', m[1], m[2]);

  return {
    ok: false,
    error: 'That does not look like a GitHub repository URL. Example: https://github.com/your-name/your-repo.git',
  };
}

function gitHubResult(kind, owner, repo) {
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

export function sanitizeRepoName(folderName) {
  const name = String(folderName)
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 100);
  return name || 'my-project';
}

/** Returns an error message, or null if the name is fine. */
export function validateRepoName(name) {
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(name)) {
    return 'Use only letters, numbers, dots, dashes and underscores (max 100 characters).';
  }
  if (name === '.' || name === '..') return 'That name is not allowed.';
  return null;
}

export function noreplyEmail(id, login) {
  return `${id}+${login}@users.noreply.github.com`;
}

export function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email));
}

// ---------- .gitignore ----------

export const GITIGNORE_TEMPLATE = [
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
export function missingIgnoreLines(existing = '') {
  const have = new Set(String(existing).split(/\r?\n/).map((l) => l.trim()));
  return GITIGNORE_TEMPLATE.filter((line) => !line.startsWith('#') && !have.has(line));
}

export function buildIgnoreBlock(existing, lines) {
  const needsNewline = existing && !existing.endsWith('\n');
  return `${needsNewline ? '\n' : ''}${existing ? '\n' : ''}# Added by PushPilot\n${lines.join('\n')}\n`;
}

/** Turn a repo-relative path into an anchored .gitignore rule. */
export function ignoreRuleFor(path) {
  return `/${String(path).replace(/\\/g, '/')}`;
}
