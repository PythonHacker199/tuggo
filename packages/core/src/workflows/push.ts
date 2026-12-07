// `push` workflow: init → .gitignore → stage → safety scan → commit → remote → push.
// Every change is a Step run by the engine (preview, approval, re-validation).

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, parse, resolve } from 'node:path';
import { execAction } from '../engine.ts';
import type { Engine } from '../engine.ts';
import type { ChangeEntry, Option, Step } from '../types.ts';
import * as git from '../git/queries.ts';
import {
  buildIgnoreBlock, describeStatus, hasCredentialsInUrl, ignoreRuleFor, isStaged, missingIgnoreLines,
  parseGitHubUrl, redactUrl, sanitizeRepoName, validateRepoName,
} from '../git/helpers.ts';
import { isRiskyFileName, scanStaged, scanWorkingFiles } from '../safety/secrets.ts';
import { fingerprint } from '../exec/fingerprint.ts';
import { explainPushError, isRejectedPush } from '../explain/push-errors.ts';

export type PushStatus =
  | 'pushed' | 'up-to-date' | 'nothing-to-commit' | 'saved-locally' | 'dry-run'
  | 'cancelled' | 'refused' | 'blocked' | 'failed';

export interface PushResult {
  status: PushStatus;
  webUrl?: string | null;
}

/** Outcomes that count as success for exit codes. */
export const PUSH_OK: ReadonlySet<PushStatus> = new Set<PushStatus>([
  'pushed', 'up-to-date', 'nothing-to-commit', 'saved-locally', 'dry-run',
]);

export async function push(engine: Engine): Promise<PushResult> {
  const { ui } = engine;
  if (!(await git.gitVersion(engine))) {
    ui.error('Git is not installed or not on your PATH. Run: pushpilot setup');
    return { status: 'failed' };
  }
  if (!(await git.getConfig(engine, 'user.name')) || !(await git.getConfig(engine, 'user.email'))) {
    ui.error('Git does not know your name and email yet. Run: pushpilot setup');
    return { status: 'failed' };
  }

  // 1. Repository
  if (!(await git.isRepo(engine))) {
    const init = await initRepo(engine);
    if (init !== 'created') return { status: init };
  }
  const root = await git.repoRoot(engine);
  if (!root) {
    ui.error('Could not find the top folder of this repository.');
    return { status: 'failed' };
  }
  engine.cwd = root;
  ui.info(`Project: ${root}`);

  // 2. .gitignore
  await offerGitignore(engine, root);

  // 3. Choose and stage files
  const staging = await chooseAndStage(engine);
  if (staging.result === 'cancel') return { status: 'cancelled' };

  // 4 + 5. Safety scan and commit
  if (staging.result === 'staged' || staging.result === 'dry') {
    const saved = await scanAndCommit(engine, root, staging.result === 'dry' ? staging.paths : null);
    if (saved === 'blocked') return { status: 'blocked' };
    if (saved === 'failed') return { status: 'failed' };
    if (saved === 'nothing') ui.warn('Nothing is staged any more, so there is nothing to commit.');
  } else {
    if (!(await git.hasCommits(engine))) {
      ui.say('Nothing to commit yet – add some files to this folder first.');
      return { status: 'nothing-to-commit' };
    }
    const up = await git.upstream(engine);
    const ahead = up ? await git.aheadCount(engine) : null;
    if (up && ahead === 0) {
      ui.success('Nothing to commit and nothing to push – everything is up to date.');
      return { status: 'up-to-date' };
    }
    ui.info('No new changes, but you have commits that are not on GitHub yet.');
  }

  // 6. Remote
  const remote = await ensureRemote(engine, root);
  if (!remote.ok) {
    if (!remote.skipped) return { status: 'failed' };
    if (engine.dryRun) {
      ui.success('Dry run finished – nothing was changed.');
      return { status: 'dry-run' };
    }
    ui.success('Your work is saved on this computer. Run pushpilot push again when you want to upload it.');
    return { status: 'saved-locally' };
  }

  // 7. Push
  return pushStep(engine, remote.webUrl);
}

// ---------------------------------------------------------------------------

async function initRepo(engine: Engine): Promise<'created' | 'dry-run' | 'refused' | 'failed'> {
  const { ui } = engine;
  const dir = resolve(engine.cwd);
  ui.say(`This folder is not a Git repository yet:\n  ${dir}`);

  const isHome = dir.toLowerCase() === resolve(homedir()).toLowerCase();
  const { root } = parse(dir);
  const isDriveRoot = root === dir || root === `${dir}\\` || root === `${dir}/`;
  if (isHome || isDriveRoot) {
    ui.error('\nThis is your home folder or the root of a drive.');
    ui.say('Making it a repository would track ALL your personal files. Open your project folder first:');
    ui.say('  cd path/to/your-project');
    return 'refused';
  }
  if (/^(desktop|documents|downloads|onedrive.*|pictures)$/i.test(basename(dir))) {
    ui.warn(`\n"${basename(dir)}" looks like a personal folder, not a project.`);
    if (!(await ui.confirmTyped('Are you sure this is your project folder?', 'yes'))) return 'refused';
  }

  const result = await engine.runStep({
    id: 'init',
    title: 'Create a Git repository in this folder',
    why: 'Starts tracking this folder with Git. Adds a hidden .git folder; your files are not changed.',
    risk: 'medium',
    action: execAction('git', ['init', '-b', 'main'], 'capture'),
  });
  if (result.status === 'dry-run') {
    ui.note('\nDry run: stopping here – the next steps need the repository to exist.');
    return 'dry-run';
  }
  return result.status === 'done' ? 'created' : 'failed';
}

async function offerGitignore(engine: Engine, root: string): Promise<void> {
  const file = join(root, '.gitignore');
  const existing = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const missing = missingIgnoreLines(existing);
  if (!missing.length) return;
  await engine.runStep({
    id: 'gitignore',
    title: existing ? 'Add safety rules to your .gitignore' : 'Create a .gitignore file',
    why: 'Tells Git to never upload secrets (.env, keys), installed packages or junk files.',
    preview: missing,
    risk: 'medium',
    action: { kind: 'append-file', path: file, text: buildIgnoreBlock(existing, missing) },
  });
}

type Staging =
  | { result: 'staged' }
  | { result: 'dry'; paths: string[] }
  | { result: 'nothing' }
  | { result: 'cancel' };

type StageChoice = 'all' | 'pick' | 'staged' | 'cancel';

async function chooseAndStage(engine: Engine): Promise<Staging> {
  const { ui } = engine;
  for (;;) {
    const before = engine.dryRun ? undefined : await fingerprint(engine);
    const entries = await git.status(engine);
    if (!entries.length) return { result: 'nothing' };

    const conflicts = entries.filter((e) => describeStatus(e) === 'conflict');
    if (conflicts.length) {
      ui.error('\nThese files have merge conflicts – fix them first:');
      conflicts.forEach((e) => ui.say(`  ${e.path}`));
      ui.say('Open each file, keep the right version, remove the <<<<<<< ======= >>>>>>> lines, then run pushpilot push again.');
      return { result: 'cancel' };
    }

    const risky = entries.filter((e) => describeStatus(e) !== 'deleted' && isRiskyFileName(e.path));
    const safe = entries.filter((e) => !risky.includes(e));
    const alreadyStaged = entries.filter((e) => isStaged(e));

    ui.changes(entries.map((e) => ({ status: describeStatus(e), path: e.path, staged: isStaged(e), risky: risky.includes(e) })));
    if (entries.length > 300) ui.warn('  That is a lot of files. Are installed packages (node_modules, venv) being ignored?');

    const options: Option<StageChoice>[] = [
      { label: risky.length ? `Everything except secret-looking files (${safe.length})` : `All ${entries.length} files`, value: 'all' },
      { label: 'Let me pick files by number', value: 'pick' },
    ];
    if (alreadyStaged.length) options.push({ label: `Only what is already staged (${alreadyStaged.length})`, value: 'staged' });
    options.push({ label: 'Cancel', value: 'cancel' });

    const choice = await ui.choose('What should go into this commit?', options);
    if (choice === 'cancel') return { result: 'cancel' };
    if (choice === 'staged') return { result: 'staged' };

    const picked: ChangeEntry[] = choice === 'all'
      ? safe
      : await ui.pickMany('File numbers (for example 1,3,5-8)', entries.map((e) => ({ label: e.path, value: e })));

    // Files whose changes are already fully staged need no "git add".
    const paths = picked.filter((e) => e.y !== ' ').map((e) => e.path);
    if (!paths.length && picked.some((e) => isStaged(e))) return { result: 'staged' };
    if (!paths.length) {
      ui.say('No files selected.');
      return alreadyStaged.length ? { result: 'staged' } : { result: 'nothing' };
    }

    const shown = paths.slice(0, 8).join(', ') + (paths.length > 8 ? `, … (+${paths.length - 8} more)` : '');
    const result = await engine.runStep({
      id: 'stage',
      title: `Stage ${paths.length} file(s) for the commit`,
      why: 'Staging = choosing which changes go into the next snapshot.',
      note: `files (sent to git on stdin): ${shown}`,
      risk: 'medium',
      action: execAction('git', ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], 'capture', { stdin: paths.join('\0') }),
    }, { fingerprint: before });

    if (result.status === 'stale') {
      ui.warn('Your files changed while you were choosing – here is the updated list.');
      continue;
    }
    if (result.status === 'dry-run') return { result: 'dry', paths };
    if (result.status !== 'done') return { result: 'cancel' };
    return { result: 'staged' };
  }
}

async function scanAndCommit(engine: Engine, root: string, dryRunPaths: string[] | null): Promise<'committed' | 'nothing' | 'blocked' | 'failed'> {
  for (;;) {
    const gate = await safetyGate(engine, root, dryRunPaths);
    if (!gate.safe) return 'blocked';
    const commit = await commitStep(engine, gate.fingerprint);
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

async function commitStep(engine: Engine, before: string | undefined): Promise<'committed' | 'nothing' | 'failed' | 'stale'> {
  if (!engine.dryRun && !(await git.hasStagedChanges(engine))) return 'nothing';

  const firstCommit = !(await git.hasCommits(engine));
  const message = await engine.ui.ask('Commit message – what did you change?', {
    defaultValue: firstCommit ? 'Initial commit' : undefined,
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

type RemoteResult = { ok: true; webUrl: string | null } | { ok: false; skipped?: boolean };
type ConnectChoice = 'create' | 'paste' | 'skip';

async function ensureRemote(engine: Engine, root: string): Promise<RemoteResult> {
  const { ui } = engine;
  const existing = await git.remoteUrl(engine);
  if (existing) {
    if (hasCredentialsInUrl(existing)) {
      ui.error(`\nYour remote URL contains a password or token: ${redactUrl(existing)}`);
      ui.say('Fix it first (pushpilot doctor shows the exact command), then sign in with: gh auth login --web');
      return { ok: false };
    }
    const parsed = parseGitHubUrl(existing);
    ui.info(`Remote "origin": ${existing}`);
    return { ok: true, webUrl: parsed.ok ? parsed.webUrl : null };
  }

  ui.heading('Connect to GitHub');
  const how = await ui.choose<ConnectChoice>('This project is not connected to GitHub yet. How do you want to connect it?', [
    { label: 'Create a new repository on GitHub for me', hint: '(uses GitHub CLI)', value: 'create' },
    { label: 'I already created an empty repo on github.com – paste its URL', value: 'paste' },
    { label: 'Not now – keep everything on this computer', value: 'skip' },
  ]);
  if (how === 'skip') return { ok: false, skipped: true };
  if (how === 'paste') return pasteRemote(engine);
  return createRemote(engine, root);
}

async function pasteRemote(engine: Engine): Promise<RemoteResult> {
  const answer = await engine.ui.ask('Repository URL', {
    validate: (v) => {
      const parsed = parseGitHubUrl(v);
      return parsed.ok ? null : parsed.error;
    },
  });
  const parsed = parseGitHubUrl(answer);
  if (!parsed.ok) return { ok: false };
  const result = await engine.runStep({
    id: 'remote-add',
    title: 'Connect this project to the GitHub repository',
    why: '"origin" is the usual name for your main online copy.',
    risk: 'medium',
    action: execAction('git', ['remote', 'add', 'origin', parsed.url], 'capture'),
  });
  if (result.status === 'done' || result.status === 'dry-run') return { ok: true, webUrl: parsed.webUrl };
  return { ok: false };
}

const signInStep: Step = {
  id: 'gh-login',
  title: 'Sign in to GitHub (opens your browser)',
  why: 'Official GitHub sign-in – PushPilot never sees your password or token.',
  risk: 'medium',
  action: execAction('gh', ['auth', 'login', '--hostname', 'github.com', '--web', '--git-protocol', 'https'], 'interactive'),
};

async function createRemote(engine: Engine, root: string): Promise<RemoteResult> {
  const { ui } = engine;
  if (!(await git.ghVersion(engine))) {
    ui.warn('GitHub CLI is not installed. Run pushpilot setup, or create the repo on github.com and paste its URL.');
    return pasteRemote(engine);
  }
  let login = await git.ghLogin(engine);
  if (!login) {
    const result = await engine.runStep(signInStep);
    login = result.status === 'dry-run' ? 'you' : await git.ghLogin(engine);
    if (!login) return { ok: false };
  }

  const name = await ui.ask('Repository name', {
    defaultValue: sanitizeRepoName(basename(root)),
    validate: validateRepoName,
  });
  const visibility = await ui.choose<'private' | 'public'>('Who can see it?', [
    { label: 'Private – only you and people you invite', hint: '(recommended)', value: 'private' },
    { label: 'Public – anyone on the internet', value: 'public' },
  ]);

  const createStep = (v: 'private' | 'public'): Step => ({
    id: 'repo-create',
    title: `Create the ${v} repository ${login}/${name} on GitHub`,
    why: 'Creates it on GitHub and connects it as "origin". Nothing is uploaded until the push step.',
    risk: v === 'public' ? 'high' : 'medium',
    confirmQuestion: 'Public means anyone can see every file and the full history.',
    confirmWord: 'public',
    action: execAction('gh', ['repo', 'create', name, `--${v}`, '--source', '.', '--remote', 'origin']),
  });
  let result = await engine.runStep(createStep(visibility));
  if (result.status === 'skipped' && visibility === 'public') {
    ui.say('Keeping it private.');
    result = await engine.runStep(createStep('private'));
  }
  if (result.status === 'dry-run') return { ok: true, webUrl: `https://github.com/${login}/${name}` };
  if (result.status === 'skipped') {
    ui.say('Not created. Run pushpilot push again to choose again.');
    return { ok: false };
  }
  if (result.status !== 'done') {
    if (/already exists/i.test(result.stderr)) {
      ui.warn(`You already have a repository called ${name}. Run pushpilot push again and pick another name, or paste its URL.`);
    }
    return { ok: false };
  }
  const url = await git.remoteUrl(engine);
  const parsed = url ? parseGitHubUrl(url) : null;
  return { ok: true, webUrl: parsed?.ok ? parsed.webUrl : `https://github.com/${login}/${name}` };
}

async function pushStep(engine: Engine, webUrl: string | null): Promise<PushResult> {
  const { ui } = engine;
  const branch = (await git.currentBranch(engine)) ?? 'main';
  const up = engine.dryRun ? null : await git.upstream(engine);
  const step: Step = {
    id: 'push',
    title: `Upload to GitHub (push branch "${branch}")`,
    why: up ? 'Sends your new commits to GitHub.' : 'Sends your commits to GitHub and remembers where to push next time.',
    risk: 'medium',
    action: execAction('git', up ? ['push'] : ['push', '-u', 'origin', branch]),
  };

  let result = await engine.runStep(step);
  if (result.status === 'dry-run') {
    ui.success('Dry run finished – nothing was changed.');
    return { status: 'dry-run' };
  }
  if (result.status === 'skipped') return { status: 'cancelled' };

  if (result.status === 'failed' && isRejectedPush(result.stderr)) {
    ui.heading('GitHub has changes you do not have yet');
    ui.say('Someone (maybe you, on the website or another computer) added commits to GitHub.');
    ui.say('PushPilot will never force-push – that would delete those commits.');
    const pull = await engine.runStep({
      id: 'pull-rebase',
      title: 'Download GitHub’s changes and put your commits on top',
      why: 'git pull --rebase replays your commits after the ones on GitHub.',
      risk: 'medium',
      action: execAction('git', ['pull', '--rebase', 'origin', branch]),
    });
    if (pull.status !== 'done') {
      if (pull.status === 'failed') {
        ui.warn('\nSome files changed in both places (a conflict), or the download failed.');
        ui.say('For a conflict: fix the files Git lists above, then run  git add <file>  and  git rebase --continue');
        ui.say('Or undo everything with:  git rebase --abort');
      }
      return { status: pull.status === 'skipped' ? 'cancelled' : 'failed' };
    }
    result = await engine.runStep(step);
  }

  if (result.status === 'done') {
    ui.success(`Pushed!${webUrl ? ` See it at ${webUrl}` : ''}`);
    return { status: 'pushed', webUrl };
  }
  if (result.status === 'skipped') return { status: 'cancelled' };

  const explanation = explainPushError(result.stderr);
  ui.error(`\n${explanation.title}`);
  explanation.lines.forEach((line) => ui.say(line));
  return { status: 'failed' };
}
