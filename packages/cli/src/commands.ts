// CLI commands: thin wrappers that call core workflows and turn results into exit codes.

import * as core from '@pushpilot/core';
import type { Engine } from '@pushpilot/core';
import { c, icons } from './terminal.ts';
import { printFindings } from './interaction.ts';

export type Command = (engine: Engine) => Promise<number>;

export const doctor: Command = async (engine) => {
  console.log(`${c.bold('PushPilot doctor')} ${c.dim('– read-only check, nothing will be changed')}\n`);
  const checks = await core.doctor(engine);
  for (const check of checks) {
    const detail = check.detail ? c.dim(` – ${check.detail}`) : '';
    console.log(`${icons[check.status]} ${check.label}${detail}`);
    if (check.fix && check.status !== 'ok') console.log(c.dim(`    fix: ${check.fix}`));
  }
  const fails = checks.filter((r) => r.status === 'fail').length;
  const warns = checks.filter((r) => r.status === 'warn').length;
  console.log('');
  if (!fails && !warns) console.log(c.green('All good – you are ready to push.'));
  else console.log(`${fails} problem(s), ${warns} warning(s). ${c.cyan('pushpilot setup')} fixes most of them.`);
  return fails ? 1 : 0;
};

export const setup: Command = async (engine) => ((await core.setup(engine)).ok ? 0 : 1);

export const push: Command = async (engine) => (core.PUSH_OK.has((await core.push(engine)).status) ? 0 : 1);

export const scan: Command = async (engine) => {
  if (!(await core.git.gitVersion(engine))) {
    console.log(c.red('Git is not installed or not on your PATH. Run: pushpilot setup'));
    return 1;
  }
  const root = (await core.git.isRepo(engine)) ? await core.git.repoRoot(engine) : null;
  if (!root) {
    console.log('This folder is not a Git repository.');
    return 1;
  }
  engine.cwd = root;

  const { files, findings, skipped } = await core.scanStaged(engine);
  if (!files.length) {
    console.log('Nothing is staged. Stage files with "git add" first, or use pushpilot push.');
    return 0;
  }
  if (skipped.length) {
    console.log(c.dim(`Skipped ${skipped.length} file(s): ${skipped.map((s) => `${s.file} (${s.reason})`).join(', ')}`));
  }
  if (!findings.length) {
    console.log(`${icons.ok} No secrets found in ${files.length} staged file(s).`);
    return 0;
  }
  printFindings(findings);
  const high = findings.filter((f) => f.severity === 'high').length;
  console.log('');
  if (high) {
    console.log(c.red(`${high} problem(s) that should not be committed. Unstage with: git restore --staged <file>`));
    return 1;
  }
  console.log(c.yellow('Possible secrets – check them before committing.'));
  return 0;
};

export const COMMANDS: Record<string, Command> = { doctor, setup, push, scan };
