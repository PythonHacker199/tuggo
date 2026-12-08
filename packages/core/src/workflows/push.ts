// `push` workflow: init → .gitignore → stage → safety scan → commit → remote → push.
// Every change is a Step run by the engine (preview, approval, re-validation).

import { basename } from 'node:path';
import { execAction } from '../engine.ts';
import type { Engine } from '../engine.ts';
import type { Step } from '../types.ts';
import * as git from '../git/queries.ts';
import { hasCredentialsInUrl, parseGitHubUrl, redactUrl, sanitizeRepoName, validateRepoName } from '../git/helpers.ts';
import { explainPushError, isRejectedPush } from '../explain/push-errors.ts';
import { initRepo, offerGitignore } from './init.ts';
import { stage } from './stage.ts';
import { scanAndCommit } from './save.ts';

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
  const staging = await stage(engine);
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

/** GitHub sign-in through the official GitHub CLI in the browser. PushPilot never sees the token. */
export const signInStep: Step = {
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
