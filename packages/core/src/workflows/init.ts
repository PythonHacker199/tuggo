// `init` – start a repository safely, and add a protective .gitignore.

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, parse, resolve } from 'node:path';
import { execAction } from '../engine.ts';
import type { Engine } from '../engine.ts';
import * as git from '../git/queries.ts';
import { buildIgnoreBlock, missingIgnoreLines } from '../git/helpers.ts';

export type InitRepoResult = 'created' | 'dry-run' | 'refused' | 'failed';

/** Create a repository in engine.cwd – but never in a home folder or drive root. */
export async function initRepo(engine: Engine): Promise<InitRepoResult> {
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

/** Offer to add the safety rules (secrets, packages, junk) that are missing from .gitignore. */
export async function offerGitignore(engine: Engine, root: string): Promise<void> {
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

export type InitStatus = 'created' | 'exists' | InitRepoResult;

/** The `init` command: create the repository (if needed) and the .gitignore. */
export async function init(engine: Engine): Promise<InitStatus> {
  const { ui } = engine;
  if (!(await git.gitVersion(engine))) {
    ui.error('Git is not installed or not on your PATH. Run: pushpilot setup');
    return 'failed';
  }
  if (await git.isRepo(engine)) {
    const root = (await git.repoRoot(engine)) ?? engine.cwd;
    engine.cwd = root;
    ui.info(`Already a Git repository: ${root}`);
    await offerGitignore(engine, root);
    return 'exists';
  }
  const created = await initRepo(engine);
  if (created !== 'created') return created;
  await offerGitignore(engine, engine.cwd);
  ui.success('Repository ready. Next: pushpilot save to take your first snapshot.');
  return 'created';
}
