// `stage` – choose which changes go into the next commit. Secret-looking
// files are left out unless picked by hand.

import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { execAction } from '../engine.ts';
import type { Engine } from '../engine.ts';
import type { ChangeEntry, Option } from '../types.ts';
import * as git from '../git/queries.ts';
import { describeStatus, isStaged } from '../git/helpers.ts';
import { isRiskyFileName } from '../safety/secrets.ts';
import { fingerprint } from '../exec/fingerprint.ts';
import { diff } from './inspect.ts';

export type Staging =
  | { result: 'staged' }
  /** Dry run: what would have been staged. */
  | { result: 'dry'; paths: string[] }
  | { result: 'nothing' }
  | { result: 'cancel' };

type StageChoice = 'all' | 'pick' | 'staged' | 'diff' | 'cancel';

const MARKER = /^(<<<<<<<|>>>>>>>) /m;

/** A conflicted file still has <<<<<<< / >>>>>>> markers in it (unreadable files count as unresolved). */
export function stillConflicted(root: string, path: string): boolean {
  try {
    const file = join(root, path);
    if (statSync(file).size > 5 * 1024 * 1024) return true;
    return MARKER.test(readFileSync(file, 'utf8'));
  } catch {
    return true;
  }
}

export async function stage(engine: Engine): Promise<Staging> {
  const { ui } = engine;
  for (;;) {
    const before = engine.dryRun ? undefined : await fingerprint(engine);
    const entries = await git.status(engine);
    if (!entries.length) return { result: 'nothing' };

    // A conflict the user already fixed (no markers left) can be staged like any change.
    const conflicts = entries.filter((e) => describeStatus(e) === 'conflict' && stillConflicted(engine.cwd, e.path));
    if (conflicts.length) {
      ui.error('\nThese files have merge conflicts – fix them first:');
      conflicts.forEach((e) => ui.say(`  ${e.path}`));
      ui.say('Open each file, keep the right version, remove the <<<<<<< ======= >>>>>>> lines, then try again.');
      return { result: 'cancel' };
    }

    const risky = entries.filter((e) => describeStatus(e) !== 'deleted' && isRiskyFileName(e.path));
    const safe = entries.filter((e) => !risky.includes(e));
    const alreadyStaged = entries.filter((e) => isStaged(e) && describeStatus(e) !== 'conflict');

    ui.changes(entries.map((e) => {
      const status = describeStatus(e);
      return { status: status === 'conflict' ? 'modified' : status, path: e.path, staged: isStaged(e), risky: risky.includes(e) };
    }));
    if (entries.length > 300) ui.warn('  That is a lot of files. Are installed packages (node_modules, venv) being ignored?');

    const options: Option<StageChoice>[] = [
      { label: risky.length ? `Everything except secret-looking files (${safe.length})` : `All ${entries.length} files`, value: 'all' },
      { label: 'Let me pick files by number', value: 'pick' },
    ];
    if (alreadyStaged.length) options.push({ label: `Only what is already staged (${alreadyStaged.length})`, value: 'staged' });
    options.push({ label: 'Show me what changed first', value: 'diff' });
    options.push({ label: 'Cancel', value: 'cancel' });

    const choice = await ui.choose('What should go into this commit?', options);
    if (choice === 'cancel') return { result: 'cancel' };
    if (choice === 'staged') return { result: 'staged' };
    if (choice === 'diff') {
      const changes = await diff(engine);
      ui.say(changes.text.trimEnd() || '(no changes inside tracked files)');
      if (changes.truncated) ui.note('… the rest of the diff was cut off.');
      if (changes.untracked.length) ui.note(`New files (not shown above): ${changes.untracked.join(', ')}`);
      continue;
    }

    const picked: ChangeEntry[] = choice === 'all'
      ? safe
      : await ui.pickMany('Which files should go into this commit?',entries.map((e) => ({ label: e.path, value: e })));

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
