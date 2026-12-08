// `save` – stage, scan for secrets, and commit with a suggested message.
// The suggestion is computed locally from file names: no code leaves the machine.

import { existsSync, readFileSync } from 'node:fs';
import { basename, join, posix } from 'node:path';
import { execAction } from '../engine.ts';
import type { Engine } from '../engine.ts';
import type { CanCheck } from '../exec/run.ts';
import type { FileStatus } from '../types.ts';
import * as git from '../git/queries.ts';
import { buildIgnoreBlock, describeStatus, ignoreRuleFor } from '../git/helpers.ts';
import { isRiskyFileName, scanStaged, scanWorkingFiles } from '../safety/secrets.ts';
import { fingerprint } from '../exec/fingerprint.ts';
import { openRepo } from './repo.ts';
import { stage } from './stage.ts';

// ---------------------------------------------------------------------------
// Commit message suggestion (Conventional Commits)
// ---------------------------------------------------------------------------

export interface ChangedFile {
  status: FileStatus;
  path: string;
}

export type CommitType = 'feat' | 'fix' | 'refactor' | 'docs' | 'test' | 'build' | 'ci' | 'chore';

export interface CommitSuggestion {
  type: CommitType;
  scope: string | null;
  subject: string;
  message: string;
  /** Only modified source files: it could be a fix or a refactor – ask the user. */
  ambiguous: boolean;
}

type Kind = 'test' | 'docs' | 'ci' | 'build' | 'chore' | 'source';

const GENERIC_DIRS = new Set(['src', 'lib', 'app', 'apps', 'packages', 'source', 'test', 'tests', '__tests__', 'spec', 'docs', 'doc', 'internal', 'pkg', 'cmd', '.github', 'workflows']);
const BUILD_FILES = /^(package(-lock)?\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|tsconfig(\..+)?\.json|jsconfig\.json|vite\.config\.\w+|webpack\.config\.\w+|rollup\.config\.\w+|babel\.config\.\w+|Makefile|Dockerfile|docker-compose\.ya?ml|requirements(-\w+)?\.txt|pyproject\.toml|setup\.(py|cfg)|Pipfile(\.lock)?|poetry\.lock|go\.(mod|sum)|Cargo\.(toml|lock)|pom\.xml|build\.gradle(\.kts)?|Gemfile(\.lock)?|composer\.(json|lock))$/i;
const CHORE_FILES = /^(\.gitignore|\.gitattributes|\.editorconfig|\.prettierrc.*|\.eslintrc.*|eslint\.config\.\w+|\.nvmrc|\.npmignore|LICEN[CS]E(\.\w+)?|CODEOWNERS)$/i;

export function classifyFile(path: string): Kind {
  const p = path.replace(/\\/g, '/');
  const name = posix.basename(p);
  if (/(^|\/)(test|tests|__tests__|spec)\//i.test(p) || /\.(test|spec)\.[^/]+$/i.test(name)) return 'test';
  if (/^\.github\/workflows\//i.test(p) || /^\.gitlab-ci\.ya?ml$/i.test(p) || /^\.circleci\//i.test(p)) return 'ci';
  if (BUILD_FILES.test(name)) return 'build';
  if (CHORE_FILES.test(name)) return 'chore';
  if (/\.(md|mdx|rst|adoc|txt)$/i.test(name) || /^docs?\//i.test(p)) return 'docs';
  return 'source';
}

/** The first folder name that says something (skips src/, packages/, …). */
export function scopeOf(path: string): string | null {
  const dirs = path.replace(/\\/g, '/').split('/').slice(0, -1);
  const meaningful = dirs.find((d) => !GENERIC_DIRS.has(d.toLowerCase()));
  return meaningful ? meaningful.toLowerCase().replace(/[^a-z0-9._-]/g, '-') : null;
}

function mostCommon(values: (string | null)[]): string | null {
  const counts = new Map<string, number>();
  for (const v of values) if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const [first, second] = sorted;
  if (!first) return null;
  // A scope must cover most of the files, and must not be a tie.
  if (second && second[1] === first[1]) return null;
  return first[1] * 2 >= values.length ? first[0] : null;
}

export function suggestCommitMessage(files: ChangedFile[]): CommitSuggestion {
  if (!files.length) return { type: 'chore', scope: null, subject: 'update files', message: 'chore: update files', ambiguous: false };

  const kinds = files.map((f) => classifyFile(f.path));
  const only = (k: Kind): boolean => kinds.every((x) => x === k);
  const source = files.filter((_, i) => kinds[i] === 'source');

  let type: CommitType;
  let ambiguous = false;
  if (only('test')) type = 'test';
  else if (only('docs')) type = 'docs';
  else if (only('ci')) type = 'ci';
  else if (only('build')) type = 'build';
  else if (!source.length) type = kinds.every((k) => k === 'ci' || k === 'build' || k === 'chore') ? 'chore' : 'docs';
  else if (source.some((f) => f.status === 'new')) type = 'feat';
  else if (source.every((f) => f.status === 'deleted' || f.status === 'renamed')) type = 'refactor';
  else {
    type = 'fix';
    ambiguous = true;
  }

  const focus = source.length ? source : files;
  const scope = mostCommon(focus.map((f) => scopeOf(f.path)));

  const statuses = new Set(focus.map((f) => f.status));
  const verb = statuses.size === 1 && statuses.has('new') ? 'add'
    : statuses.size === 1 && statuses.has('deleted') ? 'remove'
      : statuses.size === 1 && statuses.has('renamed') ? 'move'
        : 'update';

  let object: string;
  const [firstFile] = focus;
  if (focus.length === 1 && firstFile) object = basename(firstFile.path);
  else if (scope) object = `${scope} (${focus.length} files)`;
  else object = `${basename(firstFile?.path ?? 'files')} and ${focus.length - 1} other file${focus.length === 2 ? '' : 's'}`;

  const head = `${type}${scope ? `(${scope})` : ''}: `;
  let subject = `${verb} ${object}`;
  if (head.length + subject.length > 72) subject = `${subject.slice(0, 72 - head.length - 1)}…`;
  return { type, scope, subject, message: head + subject, ambiguous };
}

export function withType(s: CommitSuggestion, type: CommitType): string {
  return `${type}${s.scope ? `(${s.scope})` : ''}: ${s.subject}`;
}

/** Staged files with their status, for the suggestion. */
export async function stagedChanges(r: CanCheck): Promise<ChangedFile[]> {
  const res = await r.check('git', ['diff', '--cached', '--name-status', '-z']);
  if (res.code !== 0) return [];
  const parts = res.stdout.split('\0').filter(Boolean);
  const files: ChangedFile[] = [];
  for (let i = 0; i < parts.length; i++) {
    const letter = (parts[i] ?? '').charAt(0);
    if (letter === 'R' || letter === 'C') {
      files.push({ status: 'renamed', path: parts[i + 2] ?? '' });
      i += 2;
    } else {
      const status: FileStatus = letter === 'A' ? 'new' : letter === 'D' ? 'deleted' : letter === 'U' ? 'conflict' : 'modified';
      files.push({ status, path: parts[i + 1] ?? '' });
      i += 1;
    }
  }
  return files;
}

// ---------------------------------------------------------------------------
// Safety gate + commit (shared by `save` and `push`)
// ---------------------------------------------------------------------------

export type CommitOutcome = 'committed' | 'nothing' | 'blocked' | 'failed';

/** Scan what is staged, let the user deal with findings, then commit. Repeats if files change in between. */
export async function scanAndCommit(engine: Engine, root: string, dryRunPaths: string[] | null): Promise<CommitOutcome> {
  for (;;) {
    const gate = await safetyGate(engine, root, dryRunPaths);
    if (!gate.safe) return 'blocked';
    const commit = await commitStep(engine, gate.fingerprint, dryRunPaths);
    if (commit !== 'stale') return commit;
    engine.ui.warn('Your staged files changed after the safety check – checking them again.');
  }
}

type ScanAction = 'unstage-ignore' | 'unstage' | 'stop' | 'override';

/** Returns safe=true if it is OK to commit, plus the repo fingerprint the commit must match. */
async function safetyGate(engine: Engine, root: string, dryRunPaths: string[] | null): Promise<{ safe: boolean; fingerprint?: string }> {
  const { ui } = engine;
  ui.heading('Checking for secrets');
  const approved = async (): Promise<{ safe: true; fingerprint?: string }> =>
    ({ safe: true, fingerprint: engine.dryRun ? undefined : await fingerprint(engine) });

  for (;;) {
    const report = dryRunPaths ? scanWorkingFiles(root, dryRunPaths) : await scanStaged(engine);
    if (report.skipped.length) {
      ui.note(`  Not scanned: ${report.skipped.map((s) => `${s.file} (${s.reason})`).join(', ')}`);
    }
    if (!report.findings.length) {
      ui.success(`No secrets found in ${report.files.length} file(s).`);
      return approved();
    }

    ui.findings(report.findings);
    const high = report.findings.filter((f) => f.severity === 'high');
    if (!high.length) {
      return (await ui.confirm('These might be secrets or problems (or false alarms). Commit them anyway?', false))
        ? approved()
        : { safe: false };
    }

    const badFiles = [...new Set(high.map((f) => f.file))];
    ui.error(`\nBlocked: ${badFiles.length} file(s) should not be committed.`);
    if (high.some((f) => f.rule !== 'large-file')) {
      ui.say('Once pushed, a secret can be copied by anyone who sees the repo – even if you delete it later.');
    }
    if (dryRunPaths) {
      ui.note('Dry run: in a real run you would be asked to remove these from the commit.');
      return { safe: true };
    }

    const action = await ui.choose<ScanAction>('What do you want to do?', [
      { label: 'Remove them from this commit and add them to .gitignore', hint: '(recommended)', value: 'unstage-ignore' },
      { label: 'Remove them from this commit only', value: 'unstage' },
      { label: 'Stop – I will fix it myself', value: 'stop' },
      { label: 'They are fake/test values – commit anyway', value: 'override' },
    ]);
    if (action === 'stop') return { safe: false };
    if (action === 'override') {
      return (await ui.confirmTyped('Only do this if you are completely sure these are not real secrets.', 'commit anyway'))
        ? approved()
        : { safe: false };
    }

    const hasHead = await git.hasCommits(engine);
    const unstage = await engine.runStep({
      id: 'unstage',
      title: `Remove ${badFiles.length} file(s) from this commit`,
      why: 'The files stay on your computer; they just will not be uploaded.',
      risk: 'medium',
      action: execAction('git', hasHead ? ['restore', '--staged', '--', ...badFiles] : ['rm', '--cached', '-q', '--', ...badFiles], 'capture'),
    });
    if (unstage.status !== 'done') return { safe: false };

    if (action === 'unstage-ignore') {
      const file = join(root, '.gitignore');
      const existing = existsSync(file) ? readFileSync(file, 'utf8') : '';
      const lines = existing.split(/\r?\n/);
      const rules = badFiles.map(ignoreRuleFor).filter((rule) => !lines.includes(rule));
      if (rules.length) {
        await engine.execute({
          workflow: 'ignore-files',
          steps: [
            {
              id: 'ignore-rules',
              title: 'Add them to .gitignore',
              why: 'So they are never staged again by accident.',
              preview: rules,
              risk: 'medium',
              action: { kind: 'append-file', path: file, text: buildIgnoreBlock(existing, rules) },
            },
            {
              id: 'ignore-stage',
              title: 'Include the updated .gitignore in this commit',
              risk: 'medium',
              action: execAction('git', ['add', '--', '.gitignore'], 'capture'),
            },
          ],
        });
      }
    }
    ui.note('  If any of these secrets were pushed before, change (rotate) them now.');
    ui.note('  Scanning again…');
  }
}

/** The message Git prepared for an unfinished merge, or null when no merge is in progress. */
export async function pendingMergeMessage(r: CanCheck): Promise<string | null> {
  if ((await git.operationInProgress(r)) !== 'merge') return null;
  const res = await r.check('git', ['rev-parse', '--path-format=absolute', '--git-path', 'MERGE_MSG']);
  try {
    const first = readFileSync(res.stdout.trim(), 'utf8').split(/\r?\n/).find((l) => l.trim() && !l.startsWith('#'));
    return first?.trim() || 'Merge remote changes';
  } catch {
    return 'Merge remote changes';
  }
}

export interface CommitPreview {
  message: string;
  /** `save` will ask fix / feat / refactor / chore before using it. */
  ambiguous: boolean;
}

/**
 * The message `save` would suggest right now, for interfaces that show it
 * ahead of time (the VS Code sidebar). Read-only. Uses the staged files, or –
 * when nothing is staged – every change except secret-looking files, which is
 * what "Stage everything" would pick. null when there is nothing to save.
 */
export async function previewCommitMessage(r: CanCheck): Promise<CommitPreview | null> {
  const merge = await pendingMergeMessage(r);
  if (merge) return { message: merge, ambiguous: false };
  const entries = await git.status(r);
  if (!entries.length) return null;
  if (!(await git.hasCommits(r))) return { message: 'Initial commit', ambiguous: false };
  const staged = await stagedChanges(r);
  const files = staged.length
    ? staged
    : entries.filter((e) => !isRiskyFileName(e.path)).map((e) => ({ status: describeStatus(e), path: e.path }));
  if (!files.length) return null;
  const s = suggestCommitMessage(files);
  return { message: s.message, ambiguous: s.ambiguous };
}

async function commitStep(engine: Engine, before: string | undefined, dryRunPaths: string[] | null): Promise<CommitOutcome | 'stale'> {
  const { ui } = engine;
  const mergeMessage = await pendingMergeMessage(engine);
  if (!engine.dryRun && !mergeMessage && !(await git.hasStagedChanges(engine))) return 'nothing';

  let suggestion: string;
  if (!(await git.hasCommits(engine))) {
    suggestion = 'Initial commit';
  } else if (mergeMessage) {
    suggestion = mergeMessage;
  } else {
    const files = dryRunPaths
      ? (await git.status(engine)).filter((e) => dryRunPaths.includes(e.path)).map((e) => ({ status: describeStatus(e), path: e.path }))
      : await stagedChanges(engine);
    const s = suggestCommitMessage(files);
    suggestion = s.message;
    if (s.ambiguous) {
      const type = await ui.choose<CommitType>('What kind of change is this?', [
        { label: 'fix – fixes something that was broken', value: 'fix' },
        { label: 'feat – adds something new', value: 'feat' },
        { label: 'refactor – tidies code, same behaviour', value: 'refactor' },
        { label: 'chore – other maintenance', value: 'chore' },
      ]);
      suggestion = withType(s, type);
    }
  }

  const message = await ui.ask('Commit message – what did you change?', {
    defaultValue: suggestion,
    validate: (v) => (v.length > 200 ? 'Keep it under 200 characters.' : null),
  });
  const result = await engine.runStep({
    id: 'commit',
    title: 'Save a snapshot (commit)',
    why: 'Records the staged files with your message. Nothing is uploaded yet.',
    risk: 'medium',
    action: execAction('git', ['commit', '-m', message]),
  }, { fingerprint: before });

  if (result.status === 'stale') return 'stale';
  return result.status === 'done' || result.status === 'dry-run' ? 'committed' : 'failed';
}

// ---------------------------------------------------------------------------
// The `save` command
// ---------------------------------------------------------------------------

export type SaveStatus = 'saved' | 'nothing' | 'cancelled' | 'blocked' | 'failed' | 'dry-run';

export async function save(engine: Engine): Promise<SaveStatus> {
  const { ui } = engine;
  if (!(await openRepo(engine))) return 'failed';
  if (!(await git.getConfig(engine, 'user.name')) || !(await git.getConfig(engine, 'user.email'))) {
    ui.error('Git does not know your name and email yet. Run: pushpilot setup');
    return 'failed';
  }
  const op = await git.operationInProgress(engine);
  if (op && op !== 'merge') {
    ui.error(`A ${op} is in progress. Fix the conflicted files, then: git add <file> and git ${op} --continue (or git ${op} --abort).`);
    return 'blocked';
  }

  const staging = await stage(engine);
  if (staging.result === 'cancel') return 'cancelled';
  if (staging.result === 'nothing' && !(await pendingMergeMessage(engine))) {
    ui.say('Nothing to save – there are no changes since the last commit.');
    return 'nothing';
  }

  const outcome = await scanAndCommit(engine, engine.cwd, staging.result === 'dry' ? staging.paths : null);
  if (outcome === 'blocked') return 'blocked';
  if (outcome === 'failed') return 'failed';
  if (outcome === 'nothing') {
    ui.warn('Nothing is staged any more, so there is nothing to commit.');
    return 'nothing';
  }
  if (engine.dryRun) {
    ui.success('Dry run finished – nothing was changed.');
    return 'dry-run';
  }
  ui.success('Saved. Next: pushpilot push (or pushpilot sync) to upload it to GitHub.');
  return 'saved';
}
