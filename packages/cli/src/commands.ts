// CLI commands: thin wrappers that call core workflows, render results and
// turn them into exit codes. `--json` prints data for scripts and other tools.

import * as core from '@pushpilot/core';
import type { Engine, RepoSummary } from '@pushpilot/core';
import { c, icons } from './terminal.ts';
import { printChanges, printFindings } from './interaction.ts';

export interface CommandContext {
  engine: Engine;
  /** Positional arguments after the command name. */
  args: string[];
  json: boolean;
  staged: boolean;
  limit: number;
}

export interface Command {
  run: (ctx: CommandContext) => Promise<number>;
  /** Supports --json output. */
  json?: boolean;
}

const printJson = (value: unknown): void => {
  console.log(JSON.stringify(value, null, 2));
};

// ---------------------------------------------------------------------------
// Read-only views
// ---------------------------------------------------------------------------

export function printSummary(s: RepoSummary): void {
  const where = s.branch ? `On branch ${c.bold(s.branch)}` : c.yellow('Not on a branch (detached HEAD)');
  let sync = '';
  if (s.upstream) {
    const parts: string[] = [];
    if (s.ahead) parts.push(`${s.ahead} to upload`);
    if (s.behind) parts.push(`${s.behind} to download`);
    sync = parts.length ? ` · ${parts.join(', ')} (${s.upstream})` : ` · in step with ${s.upstream}`;
  } else if (s.branch && s.remote) {
    sync = ' · not on GitHub yet';
  }
  console.log(`${where}${c.dim(sync)}`);
  if (s.remote) console.log(c.dim(`GitHub: ${s.remote}`));
  if (s.lastCommit) {
    console.log(`Last save: ${c.cyan(s.lastCommit.short)} ${s.lastCommit.subject} ${c.dim(`(${s.lastCommit.relative}, ${s.lastCommit.author})`)}`);
  } else {
    console.log(c.dim('No commits yet.'));
  }
  if (s.operation) console.log(c.yellow(`A ${s.operation} is in progress${s.conflicts.length ? ` – ${s.conflicts.length} file(s) with conflicts` : ''}.`));

  if (s.changes.length) {
    printChanges(s.changes);
    const { staged, unstaged, untracked } = s.counts;
    console.log(c.dim(`  ${staged} staged · ${unstaged} not staged · ${untracked} new`));
  } else {
    console.log(`${icons.ok} No unsaved changes.`);
  }
  console.log('');
  console.log(s.next.command ? `${c.cyan('→')} ${c.bold(s.next.command)}  ${c.dim(`– ${s.next.reason}`)}` : `${c.cyan('→')} ${s.next.reason}`);
}

export const status: Command = {
  json: true,
  async run({ engine, json }) {
    if (!(await core.openRepo(engine))) return 1;
    const summary = await core.summarize(engine);
    if (json) printJson(summary);
    else printSummary(summary);
    return 0;
  },
};

/** Bare `pushpilot` inside a repository. */
export async function overview(engine: Engine): Promise<number> {
  const summary = await core.summarize(engine);
  printSummary(summary);
  console.log(c.dim('\nAll commands: pushpilot --help'));
  return 0;
}

export const history: Command = {
  json: true,
  async run({ engine, json, limit }) {
    if (!(await core.openRepo(engine))) return 1;
    const result = await core.history(engine, { limit });
    if (json) {
      printJson(result.commits);
      return 0;
    }
    if (!result.commits.length) {
      console.log('No commits yet. Save your first one with: pushpilot save');
      return 0;
    }
    console.log(result.graph);
    if (result.commits.length === limit) console.log(c.dim(`\nShowing the last ${limit}. More: pushpilot history -n ${limit * 2}`));
    return 0;
  },
};

function colourDiffLine(line: string): string {
  if (line.startsWith('+++') || line.startsWith('---')) return c.bold(line);
  if (line.startsWith('+')) return c.green(line);
  if (line.startsWith('-')) return c.red(line);
  if (line.startsWith('@@')) return c.cyan(line);
  if (line.startsWith('diff --git')) return c.bold(line);
  return line;
}

export const diff: Command = {
  json: true,
  async run({ engine, json, staged, args }) {
    if (!(await core.openRepo(engine))) return 1;
    const result = await core.diff(engine, { staged, paths: args });
    if (json) {
      printJson(result);
      return 0;
    }
    if (!result.files.length && !result.untracked.length) {
      console.log(staged ? 'Nothing is staged.' : 'No unsaved changes.');
      return 0;
    }
    if (result.text) console.log(result.text.trimEnd().split('\n').map(colourDiffLine).join('\n'));
    if (result.truncated) console.log(c.yellow('… the rest of the diff was cut off (it is very large).'));
    const added = result.files.reduce((n, f) => n + (f.added ?? 0), 0);
    const deleted = result.files.reduce((n, f) => n + (f.deleted ?? 0), 0);
    console.log('');
    console.log(c.dim(`${result.files.length} file(s) changed, ${c.green(`+${added}`)} ${c.red(`-${deleted}`)}${staged ? ' (staged only)' : ''}`));
    if (result.untracked.length) {
      console.log(c.dim(`New files not shown above (${result.untracked.length}): ${result.untracked.slice(0, 10).join(', ')}${result.untracked.length > 10 ? ', …' : ''}`));
    }
    return 0;
  },
};

// ---------------------------------------------------------------------------
// Setup and checks
// ---------------------------------------------------------------------------

export const doctor: Command = {
  json: true,
  async run({ engine, json }) {
    const checks = await core.doctor(engine);
    const fails = checks.filter((r) => r.status === 'fail').length;
    const warns = checks.filter((r) => r.status === 'warn').length;
    if (json) {
      printJson(checks);
      return fails ? 1 : 0;
    }
    console.log(`${c.bold('PushPilot doctor')} ${c.dim('– read-only check, nothing will be changed')}\n`);
    for (const check of checks) {
      const detail = check.detail ? c.dim(` – ${check.detail}`) : '';
      console.log(`${icons[check.status]} ${check.label}${detail}`);
      if (check.fix && check.status !== 'ok') console.log(c.dim(`    fix: ${check.fix}`));
    }
    console.log('');
    if (!fails && !warns) console.log(c.green('All good – you are ready to push.'));
    else console.log(`${fails} problem(s), ${warns} warning(s). ${c.cyan('pushpilot setup')} fixes most of them.`);
    return fails ? 1 : 0;
  },
};

export const setup: Command = {
  run: async ({ engine }) => ((await core.setup(engine)).ok ? 0 : 1),
};

export const scan: Command = {
  json: true,
  async run({ engine, json }) {
    if (!(await core.openRepo(engine))) return 1;
    const report = await core.scanStaged(engine);
    const high = report.findings.filter((f) => f.severity === 'high').length;
    if (json) {
      printJson(report);
      return high ? 1 : 0;
    }
    if (!report.files.length) {
      console.log('Nothing is staged. Stage files with "git add" first, or use pushpilot save.');
      return 0;
    }
    if (report.skipped.length) {
      console.log(c.dim(`Skipped ${report.skipped.length} file(s): ${report.skipped.map((s) => `${s.file} (${s.reason})`).join(', ')}`));
    }
    if (!report.findings.length) {
      console.log(`${icons.ok} No secrets found in ${report.files.length} staged file(s).`);
      return 0;
    }
    printFindings(report.findings);
    console.log('');
    if (high) {
      console.log(c.red(`${high} problem(s) that should not be committed. Unstage with: git restore --staged <file>`));
      return 1;
    }
    console.log(c.yellow('Possible secrets – check them before committing.'));
    return 0;
  },
};

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

export const init: Command = {
  async run({ engine }) {
    const result = await core.init(engine);
    return result === 'created' || result === 'exists' || result === 'dry-run' ? 0 : 1;
  },
};

export const stage: Command = {
  async run({ engine }) {
    if (!(await core.openRepo(engine))) return 1;
    const result = await core.stage(engine);
    if (result.result === 'cancel') return 1;
    if (result.result === 'nothing') console.log('No changes to stage.');
    else if (result.result === 'staged') console.log(`\n${icons.ok} Staged. Next: ${c.cyan('pushpilot save')} to commit it.`);
    return 0;
  },
};

export const save: Command = {
  async run({ engine }) {
    const result = await core.save(engine);
    return result === 'saved' || result === 'nothing' || result === 'dry-run' ? 0 : 1;
  },
};

export const push: Command = {
  run: async ({ engine }) => (core.PUSH_OK.has((await core.push(engine)).status) ? 0 : 1),
};

export const pull: Command = {
  run: async ({ engine }) => (core.SYNC_OK.has(await core.sync(engine, { push: false })) ? 0 : 1),
};

export const sync: Command = {
  run: async ({ engine }) => (core.SYNC_OK.has(await core.sync(engine)) ? 0 : 1),
};

const BRANCH_ACTIONS: Record<string, 'new' | 'switch' | 'delete' | 'list'> = {
  list: 'list', ls: 'list',
  new: 'new', create: 'new', add: 'new',
  switch: 'switch', checkout: 'switch', go: 'switch',
  delete: 'delete', remove: 'delete', rm: 'delete',
};

export const branch: Command = {
  json: true,
  async run({ engine, args, json }) {
    const [word, name] = args;
    const action = word ? (Object.hasOwn(BRANCH_ACTIONS, word) ? BRANCH_ACTIONS[word] : undefined) : 'list';
    if (!action) {
      console.error(c.red(`Unknown branch action "${word}". Use: pushpilot branch [list | new <name> | switch [name] | delete [name]]`));
      return 2;
    }
    if (json && action !== 'list') {
      console.error(c.red('--json only works with "pushpilot branch" (the list).'));
      return 2;
    }
    if (action === 'list') {
      if (!(await core.openRepo(engine))) return 1;
      const list = await core.git.branches(engine);
      if (json) {
        printJson(list);
        return 0;
      }
      if (!list.length) {
        console.log('No branches yet – save your first commit with: pushpilot save');
        return 0;
      }
      for (const b of list) {
        const mark = b.current ? c.green('*') : ' ';
        const label = b.current ? c.green(c.bold(b.name)) : b.name;
        let track: string;
        if (b.gone) track = c.yellow(' (deleted on GitHub)');
        else if (b.upstream) track = c.dim(` ${b.upstream}${b.ahead ? ` ↑${b.ahead}` : ''}${b.behind ? ` ↓${b.behind}` : ''}`);
        else track = c.dim(' (only on this computer)');
        console.log(`${mark} ${label}${track}  ${c.dim(`${b.lastCommit} · ${b.relative}`)}`);
      }
      console.log(c.dim('\nNew: pushpilot branch new <name> · Switch: pushpilot branch switch <name> · Delete: pushpilot branch delete <name>'));
      return 0;
    }
    const result = action === 'new'
      ? await core.createBranch(engine, name)
      : action === 'switch'
        ? await core.switchBranch(engine, name)
        : await core.deleteBranch(engine, name);
    return result === 'done' || result === 'dry-run' ? 0 : 1;
  },
};

export const COMMANDS: Record<string, Command> = {
  status, history, log: history, diff, branch,
  save, commit: save, push, pull, sync, init, stage,
  doctor, setup, scan,
};
