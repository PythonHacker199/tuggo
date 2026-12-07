// `pushpilot push` – stage, scan for secrets, commit and push, one confirmed step at a time.

import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, parse, resolve } from 'node:path';
import { c, icons, ask, choose, confirm, confirmTyped, heading, parseSelection } from '../ui.js';
import * as git from '../git.js';
import { isRiskyFileName, printFindings, scanStaged, scanWorkingFiles } from '../secrets.js';

const MAX_LISTED = 60;

export async function push(runner) {
  if (!(await git.gitVersion(runner))) {
    console.log(c.red('Git is not installed or not on your PATH. Run: pushpilot setup'));
    return 1;
  }
  if (!(await git.getConfig(runner, 'user.name')) || !(await git.getConfig(runner, 'user.email'))) {
    console.log(c.red('Git does not know your name and email yet. Run: pushpilot setup'));
    return 1;
  }

  // 1. Repository
  if (!(await git.isRepo(runner))) {
    const outcome = await initRepo(runner);
    if (outcome !== 'created') return outcome === 'dry' ? 0 : 1;
  }
  const root = await git.repoRoot(runner);
  runner.cwd = root;
  console.log(`${icons.info} Project: ${c.bold(root)}`);

  // 2. .gitignore
  await offerGitignore(runner, root);

  // 3. Choose files and stage them
  const staging = await chooseAndStage(runner);
  if (staging.result === 'cancel') return 1;

  // 4. Secret scan + 5. commit
  if (staging.result === 'staged' || staging.result === 'dry') {
    const safe = await secretGate(runner, root, staging.result === 'dry' ? staging.paths : null);
    if (!safe) return 1;
    const committed = await commitStep(runner);
    if (committed === 'nothing') {
      console.log(c.yellow('Nothing is staged any more, so there is nothing to commit.'));
    } else if (!committed) {
      return 1;
    }
  } else if (staging.result === 'nothing') {
    if (!(await git.hasCommits(runner))) {
      console.log('Nothing to commit yet – add some files to this folder first.');
      return 0;
    }
    const up = await git.upstream(runner);
    const ahead = up ? await git.aheadCount(runner) : null;
    if (up && ahead === 0) {
      console.log(`${icons.ok} Nothing to commit and nothing to push – everything is up to date.`);
      return 0;
    }
    console.log(`${icons.info} No new changes, but you have commits that are not on GitHub yet.`);
  }

  // 6. Remote
  const remote = await ensureRemote(runner, root);
  if (!remote.ok) {
    if (remote.skipped) console.log(`\n${icons.ok} Your work is saved on this computer. Run pushpilot push again when you want to upload it.`);
    return remote.skipped ? 0 : 1;
  }

  // 7. Push
  return pushStep(runner, remote.webUrl);
}

// ---------------------------------------------------------------------------

async function initRepo(runner) {
  const dir = resolve(runner.cwd);
  console.log(`This folder is not a Git repository yet:\n  ${c.bold(dir)}`);

  const isHome = dir.toLowerCase() === resolve(homedir()).toLowerCase();
  const isDriveRoot = parse(dir).root === dir || parse(dir).root === `${dir}\\`;
  if (isHome || isDriveRoot) {
    console.log(c.red('\nThis is your home folder or the root of a drive.'));
    console.log('Making it a repository would track ALL your personal files. Open your project folder first:');
    console.log(c.cyan('  cd path\\to\\your-project'));
    return 'refused';
  }
  if (/^(desktop|documents|downloads|onedrive.*|pictures)$/i.test(basename(dir))) {
    console.log(c.yellow(`\n"${basename(dir)}" looks like a personal folder, not a project.`));
    if (!(await confirmTyped('Are you sure this is your project folder?', 'yes'))) return 'refused';
  }

  const result = await runner.step({
    title: 'Create a Git repository in this folder',
    why: 'Starts tracking this folder with Git. Adds a hidden .git folder; your files are not changed.',
    cmd: 'git',
    args: ['init', '-b', 'main'],
    mode: 'capture',
  });
  if (result.dryRun) {
    console.log(c.dim('\nDry run: stopping here – the next steps need the repository to exist.'));
    return 'dry';
  }
  return result.code === 0 ? 'created' : 'failed';
}

async function offerGitignore(runner, root) {
  const file = join(root, '.gitignore');
  const existing = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const missing = git.missingIgnoreLines(existing);
  if (!missing.length) return;
  await runner.change({
    title: existing ? 'Add safety rules to your .gitignore' : 'Create a .gitignore file',
    why: 'Tells Git to never upload secrets (.env, keys), installed packages or junk files.',
    preview: missing,
    apply: () => appendFileSync(file, git.buildIgnoreBlock(existing, missing)),
  });
}

function statusLabel(entry) {
  const label = git.describeStatus(entry);
  const colour = { new: c.green, modified: c.yellow, deleted: c.red, renamed: c.cyan, conflict: c.red }[label] ?? String;
  return colour(label.padEnd(8));
}

async function chooseAndStage(runner) {
  const entries = await git.status(runner);
  if (!entries.length) return { result: 'nothing' };

  const conflicts = entries.filter((e) => git.describeStatus(e) === 'conflict');
  if (conflicts.length) {
    console.log(c.red('\nThese files have merge conflicts – fix them first:'));
    conflicts.forEach((e) => console.log(`  ${e.path}`));
    console.log('Open each file, keep the right version, remove the <<<<<<< ======= >>>>>>> lines, then run pushpilot push again.');
    return { result: 'cancel' };
  }

  const risky = entries.filter((e) => git.describeStatus(e) !== 'deleted' && isRiskyFileName(e.path));
  const safe = entries.filter((e) => !risky.includes(e));
  const alreadyStaged = entries.filter(git.isStaged);

  heading(`Changed files (${entries.length})`);
  entries.slice(0, MAX_LISTED).forEach((e, i) => {
    const warn = risky.includes(e) ? c.red('  ⚠ looks like a secret – skipped unless you pick it') : '';
    const staged = git.isStaged(e) ? c.dim(' (staged)') : '';
    console.log(`  ${String(i + 1).padStart(3)}  ${statusLabel(e)} ${e.path}${staged}${warn}`);
  });
  if (entries.length > MAX_LISTED) console.log(c.dim(`  … and ${entries.length - MAX_LISTED} more`));
  if (entries.length > 300) {
    console.log(c.yellow('  That is a lot of files. Are installed packages (node_modules, venv) being ignored?'));
  }

  const options = [
    {
      label: risky.length ? `Everything except secret-looking files (${safe.length})` : `All ${entries.length} files`,
      value: 'all',
    },
    { label: 'Let me pick files by number', value: 'pick' },
  ];
  if (alreadyStaged.length) options.push({ label: `Only what is already staged (${alreadyStaged.length})`, value: 'staged' });
  options.push({ label: 'Cancel', value: 'cancel' });

  const choice = await choose('What should go into this commit?', options);
  if (choice === 'cancel') return { result: 'cancel' };
  if (choice === 'staged') return { result: 'staged' };

  let picked;
  if (choice === 'all') {
    picked = safe;
  } else {
    const answer = await ask('File numbers (for example 1,3,5-8)', {
      validate: (v) => (parseSelection(v, entries.length) ? null : `Use numbers from 1 to ${entries.length}, like 1,3,5-8`),
    });
    picked = parseSelection(answer, entries.length).map((i) => entries[i]);
  }
  // Files whose changes are already fully staged need no "git add".
  const paths = picked.filter((e) => e.y !== ' ').map((e) => e.path);
  if (!paths.length && picked.some(git.isStaged)) return { result: 'staged' };
  if (!paths.length) {
    console.log('No files selected.');
    return alreadyStaged.length ? { result: 'staged' } : { result: 'nothing' };
  }

  const shown = paths.slice(0, 8).join(', ') + (paths.length > 8 ? `, … (+${paths.length - 8} more)` : '');
  const result = await runner.step({
    title: `Stage ${paths.length} file(s) for the commit`,
    why: 'Staging = choosing which changes go into the next snapshot.',
    cmd: 'git',
    args: ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'],
    note: `files (sent to git on stdin): ${shown}`,
    input: paths.join('\0'),
    mode: 'capture',
  });
  if (result.dryRun) return { result: 'dry', paths };
  if (result.skipped || result.code !== 0) return { result: 'cancel' };
  return { result: 'staged' };
}

/** Returns true if it is safe to commit. In dry-run mode `dryRunPaths` are scanned on disk. */
async function secretGate(runner, root, dryRunPaths) {
  heading('Checking for secrets');
  for (;;) {
    const { files, findings, skipped } = dryRunPaths
      ? scanWorkingFiles(root, dryRunPaths)
      : await scanStaged(runner);
    if (skipped.length) console.log(c.dim(`  Not scanned: ${skipped.map((s) => `${s.file} (${s.reason})`).join(', ')}`));
    if (!findings.length) {
      console.log(`${icons.ok} No secrets found in ${files.length} file(s).`);
      return true;
    }

    printFindings(findings);
    const high = findings.filter((f) => f.severity === 'high');
    if (!high.length) {
      return confirm('These might be secrets (or false alarms). Commit them anyway?', { defaultYes: false });
    }

    const badFiles = [...new Set(high.map((f) => f.file))];
    console.log(c.red(`\nBlocked: ${badFiles.length} file(s) look like they contain secrets.`));
    console.log('Once pushed, a secret can be copied by anyone who sees the repo – even if you delete it later.');
    if (dryRunPaths) {
      console.log(c.dim('Dry run: in a real run you would be asked to remove these from the commit.'));
      return true;
    }

    const action = await choose('What do you want to do?', [
      { label: 'Remove them from this commit and add them to .gitignore', hint: '(recommended)', value: 'unstage-ignore' },
      { label: 'Remove them from this commit only', value: 'unstage' },
      { label: 'Stop – I will fix it myself', value: 'stop' },
      { label: 'They are fake/test values – commit anyway', value: 'override' },
    ]);
    if (action === 'stop') return false;
    if (action === 'override') {
      return confirmTyped('Only do this if you are completely sure these are not real secrets.', 'commit anyway');
    }

    const hasHead = await git.hasCommits(runner);
    const unstage = await runner.step({
      title: `Remove ${badFiles.length} file(s) from this commit`,
      why: 'The files stay on your computer; they just will not be uploaded.',
      cmd: 'git',
      args: hasHead ? ['restore', '--staged', '--', ...badFiles] : ['rm', '--cached', '-q', '--', ...badFiles],
      mode: 'capture',
    });
    if (unstage.code !== 0) return false;

    if (action === 'unstage-ignore') {
      const file = join(root, '.gitignore');
      const existing = existsSync(file) ? readFileSync(file, 'utf8') : '';
      const rules = badFiles.map(git.ignoreRuleFor).filter((rule) => !existing.split(/\r?\n/).includes(rule));
      if (rules.length) {
        await runner.change({
          title: 'Add them to .gitignore',
          why: 'So they are never staged again by accident.',
          preview: rules,
          apply: () => appendFileSync(file, git.buildIgnoreBlock(existing, rules)),
        });
        await runner.check('git', ['add', '--', '.gitignore']);
      }
    }
    console.log(c.dim('  If any of these secrets were pushed before, change (rotate) them now.'));
    console.log(c.dim('  Scanning again…'));
  }
}

async function commitStep(runner) {
  const staged = await runner.check('git', ['diff', '--cached', '--quiet']);
  if (!runner.dryRun && staged.code === 0) return 'nothing';

  const firstCommit = !(await git.hasCommits(runner));
  const message = await ask('Commit message – what did you change?', {
    defaultValue: firstCommit ? 'Initial commit' : undefined,
    validate: (v) => (v.length > 200 ? 'Keep it under 200 characters.' : null),
  });
  const result = await runner.step({
    title: 'Save a snapshot (commit)',
    why: 'Records the staged files with your message. Nothing is uploaded yet.',
    cmd: 'git',
    args: ['commit', '-m', message],
    mode: 'tee',
  });
  return result.code === 0;
}

async function ensureRemote(runner, root) {
  const existing = await git.remoteUrl(runner);
  if (existing) {
    if (git.hasCredentialsInUrl(existing)) {
      console.log(c.red(`\nYour remote URL contains a password or token: ${git.redactUrl(existing)}`));
      console.log('Fix it first (pushpilot doctor shows the exact command), then sign in with: gh auth login --web');
      return { ok: false };
    }
    const parsed = git.parseGitHubUrl(existing);
    console.log(`${icons.info} Remote "origin": ${existing}`);
    return { ok: true, webUrl: parsed.ok ? parsed.webUrl : null };
  }

  heading('Connect to GitHub');
  const how = await choose('This project is not connected to GitHub yet. How do you want to connect it?', [
    { label: 'Create a new repository on GitHub for me', hint: '(uses GitHub CLI)', value: 'create' },
    { label: 'I already created an empty repo on github.com – paste its URL', value: 'paste' },
    { label: 'Not now – keep everything on this computer', value: 'skip' },
  ]);
  if (how === 'skip') return { ok: false, skipped: true };
  if (how === 'paste') return pasteRemote(runner);
  return createRemote(runner, root);
}

async function pasteRemote(runner) {
  const answer = await ask('Repository URL', {
    validate: (v) => {
      const parsed = git.parseGitHubUrl(v);
      return parsed.ok ? null : parsed.error;
    },
  });
  const parsed = git.parseGitHubUrl(answer);
  const result = await runner.step({
    title: 'Connect this project to the GitHub repository',
    why: '"origin" is the usual name for your main online copy.',
    cmd: 'git',
    args: ['remote', 'add', 'origin', parsed.url],
    mode: 'capture',
  });
  return { ok: result.code === 0, webUrl: parsed.webUrl };
}

async function createRemote(runner, root) {
  if (!(await git.ghVersion(runner))) {
    console.log(c.yellow('GitHub CLI is not installed. Run pushpilot setup, or create the repo on github.com and paste its URL.'));
    return pasteRemote(runner);
  }
  let login = await git.ghLogin(runner);
  if (!login) {
    const result = await runner.step({
      title: 'Sign in to GitHub (opens your browser)',
      why: 'Official GitHub sign-in – PushPilot never sees your password or token.',
      cmd: 'gh',
      args: ['auth', 'login', '--hostname', 'github.com', '--web', '--git-protocol', 'https'],
      mode: 'inherit',
    });
    if (result.dryRun) login = 'you';
    else login = await git.ghLogin(runner);
    if (!login) return { ok: false };
  }

  const name = await ask('Repository name', {
    defaultValue: git.sanitizeRepoName(basename(root)),
    validate: git.validateRepoName,
  });
  let visibility = await choose('Who can see it?', [
    { label: 'Private – only you and people you invite', hint: '(recommended)', value: 'private' },
    { label: 'Public – anyone on the internet', value: 'public' },
  ]);
  if (visibility === 'public') {
    const sure = await confirmTyped('Public means anyone can see every file and the full history.', 'public');
    if (!sure) {
      console.log('Keeping it private.');
      visibility = 'private';
    }
  }

  const result = await runner.step({
    title: `Create the ${visibility} repository ${login}/${name} on GitHub`,
    why: 'Creates it on GitHub and connects it as "origin". Nothing is uploaded until the push step.',
    cmd: 'gh',
    args: ['repo', 'create', name, `--${visibility}`, '--source', '.', '--remote', 'origin'],
    mode: 'tee',
  });
  if (result.dryRun) return { ok: true, webUrl: `https://github.com/${login}/${name}` };
  if (result.code !== 0) {
    if (/already exists/i.test(result.stderr)) {
      console.log(c.yellow(`You already have a repository called ${name}. Run pushpilot push again and pick another name, or paste its URL.`));
    }
    return { ok: false };
  }
  const url = await git.remoteUrl(runner);
  const parsed = url ? git.parseGitHubUrl(url) : { ok: false };
  return { ok: true, webUrl: parsed.ok ? parsed.webUrl : `https://github.com/${login}/${name}` };
}

async function pushStep(runner, webUrl) {
  const branch = (await git.currentBranch(runner)) ?? 'main';
  const up = runner.dryRun ? null : await git.upstream(runner);
  const args = up ? ['push'] : ['push', '-u', 'origin', branch];

  const attempt = () => runner.step({
    title: `Upload to GitHub (push branch "${branch}")`,
    why: up ? 'Sends your new commits to GitHub.' : 'Sends your commits to GitHub and remembers where to push next time.',
    cmd: 'git',
    args,
    mode: 'tee',
  });

  let result = await attempt();
  if (result.dryRun) {
    console.log(`\n${icons.ok} Dry run finished – nothing was changed.`);
    return 0;
  }
  if (result.skipped) return 1;

  if (result.code !== 0 && /rejected|fetch first|non-fast-forward/i.test(result.stderr)) {
    heading('GitHub has changes you do not have yet');
    console.log('Someone (maybe you, on the website or another computer) added commits to GitHub.');
    console.log('PushPilot will never force-push – that would delete those commits.');
    const pull = await runner.step({
      title: 'Download GitHub’s changes and put your commits on top',
      why: 'git pull --rebase replays your commits after the ones on GitHub.',
      cmd: 'git',
      args: ['pull', '--rebase', 'origin', branch],
      mode: 'tee',
    });
    if (pull.code !== 0) {
      if (!pull.skipped) {
        console.log(c.yellow('\nSome files changed in both places (a conflict).'));
        console.log('Fix the files Git lists above, then run:  git add <file>  and  git rebase --continue');
        console.log('Or undo everything with:                    git rebase --abort');
      }
      return 1;
    }
    result = await attempt();
  }

  if (result.code === 0) {
    console.log(`\n${icons.ok} ${c.green('Pushed!')}${webUrl ? ` See it at ${c.cyan(webUrl)}` : ''}`);
    return 0;
  }

  explainPushError(result.stderr);
  return 1;
}

function explainPushError(stderr) {
  const text = String(stderr);
  console.log('');
  if (/GH013|push protection|secret/i.test(text)) {
    console.log(c.red('GitHub found a secret in your commits and blocked the push (push protection).'));
    console.log('Remove the secret from the file, then: git add <file>  and  git commit --amend --no-edit');
    console.log('If it was in an older commit, ask for help before rewriting history. Rotate that key either way.');
  } else if (/GH001|exceeds GitHub's file size limit|large files/i.test(text)) {
    console.log(c.red('A file is larger than GitHub allows (100 MB).'));
    console.log('Remove it from the commit or use Git LFS: https://git-lfs.com');
  } else if (/Authentication failed|could not read Username|403|Permission .*denied|denied to/i.test(text)) {
    console.log(c.red('GitHub did not accept your sign-in for this repository.'));
    console.log('Run pushpilot setup (or gh auth login --web), and check you have access to the repo.');
  } else if (/Repository not found|does not appear to be a git repository/i.test(text)) {
    console.log(c.red('GitHub could not find that repository.'));
    console.log('Check the URL with: git remote -v   (and that you are signed in to the right account)');
  } else if (/Could not resolve host|unable to access/i.test(text)) {
    console.log(c.red('Could not reach GitHub. Check your internet connection and try again.'));
  } else {
    console.log(c.red('The push failed. The message from Git is shown above.'));
  }
}
