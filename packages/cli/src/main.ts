import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createEngine, git } from '@pushpilot/core';
import { c, closePrompts, AbortError } from './terminal.ts';
import { createTerminalInteraction } from './interaction.ts';
import { COMMANDS, overview } from './commands.ts';

const HELP = `${c.bold('PushPilot')} – set up Git and push to GitHub, safely.

${c.bold('Usage:')} pushpilot [command] [options]     ${c.dim('(short name: pp)')}

${c.bold('Every day:')}
  status      What changed, and what to do next ${c.dim('(or just: pushpilot)')}
  save        Pick changes, check for secrets, commit with a suggested message
  push        Upload to GitHub – sets everything up the first time
  pull        Bring in new changes from GitHub
  sync        Pull, then push – the safe way to stay up to date
  diff        Unsaved changes, secrets hidden ${c.dim('(--staged: staged only)')}
  history     Recent commits ${c.dim('(-n 50 for more)')}
  branch      List branches · branch new <name> · branch switch [name] · branch delete [name]

${c.bold('Getting started:')}
  doctor      Check your Git and GitHub setup (read-only)
  setup       Install and configure Git, your editor and GitHub sign-in
  init        Start a Git repository in this folder
  stage       Only choose files for the next commit (save does this for you)
  scan        Scan staged files for secrets (read-only)

${c.bold('Options:')}
  --dry-run       Show every command without running anything
  -y, --yes       Don't ask before normal steps (risky steps still ask)
  --json          Data output for scripts: status, history, diff, branch, doctor, scan
  -n, --limit N   Number of commits for history (default 20)
  --staged        diff: only what is staged
  -h, --help · -v, --version

PushPilot asks before every change, never asks for your password or
token, never force-pushes, and talks to GitHub only through git and the
official GitHub CLI.`;

function version(): string {
  // ../package.json is the CLI package's manifest from both src/ and dist/.
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
  return pkg.version;
}

export async function main(argv: string[]): Promise<number> {
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 20) {
    console.error(`PushPilot needs Node.js 20 or newer (you have ${process.versions.node}).`);
    return 1;
  }

  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        'dry-run': { type: 'boolean', default: false },
        yes: { type: 'boolean', short: 'y', default: false },
        json: { type: 'boolean', default: false },
        staged: { type: 'boolean', default: false },
        limit: { type: 'string', short: 'n' },
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', short: 'v', default: false },
      },
    });
  } catch (error) {
    console.error(c.red((error as Error).message));
    console.log(HELP);
    return 2;
  }

  const { values, positionals } = parsed;
  if (values.version) {
    console.log(version());
    return 0;
  }
  const [name, ...args] = positionals;
  if (values.help) {
    console.log(HELP);
    return 0;
  }
  if (!name) {
    // Inside a repository: show where things stand. Elsewhere: the help.
    const engine = createEngine({ ui: createTerminalInteraction() });
    const repo = (await git.isRepo(engine)) ? await git.repoRoot(engine) : null;
    if (repo) {
      engine.cwd = repo;
      return overview(engine);
    }
    console.log(HELP);
    console.log(`\nNew here? Start with: ${c.cyan('pushpilot doctor')}`);
    return 0;
  }
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (!command) {
    console.error(c.red(`Unknown command: ${name}`));
    console.log(HELP);
    return 2;
  }
  if (values.json && !command.json) {
    console.error(c.red(`--json is not available for "${name}". It works with: status, history, diff, branch, doctor, scan.`));
    return 2;
  }
  const limit = values.limit === undefined ? 20 : Number(values.limit);
  if (!Number.isInteger(limit) || limit < 1) {
    console.error(c.red('-n / --limit needs a whole number, for example -n 30'));
    return 2;
  }

  const engine = createEngine({
    dryRun: values['dry-run'],
    assumeYes: values.yes,
    ui: createTerminalInteraction({ toStderr: values.json }),
  });
  if (engine.dryRun && !values.json) console.log(c.yellow('Dry run: commands are shown but nothing is changed.\n'));

  try {
    return await command.run({ engine, args, json: values.json, staged: values.staged, limit });
  } catch (error) {
    if (error instanceof AbortError) {
      console.log(c.yellow(`\n${error.message} Stopped – steps already confirmed stay done; nothing else was changed.`));
      return 1;
    }
    console.error(c.red(`\nUnexpected error: ${(error as Error).message}`));
    if (process.env.PUSHPILOT_DEBUG) console.error((error as Error).stack);
    return 1;
  } finally {
    closePrompts();
  }
}
