import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createEngine } from '@pushpilot/core';
import { c, closePrompts, AbortError } from './terminal.ts';
import { createTerminalInteraction } from './interaction.ts';
import { COMMANDS } from './commands.ts';

const HELP = `${c.bold('PushPilot')} – set up Git and push to GitHub, safely.

${c.bold('Usage:')} pushpilot <command> [options]     ${c.dim('(short name: pp)')}

${c.bold('Commands:')}
  doctor    Check your Git and GitHub setup (read-only)
  setup     Install and configure Git, your editor and GitHub sign-in
  push      Stage, scan for secrets, commit and push – step by step
  scan      Scan staged files for secrets (read-only)

${c.bold('Options:')}
  --dry-run   Show every command without running anything
  -y, --yes   Don't ask before normal steps (risky steps still ask)
  -h, --help  Show this help
  -v, --version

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
  const name = positionals[0];
  if (values.help || !name) {
    console.log(HELP);
    if (!name && !values.help) console.log(`\nNew here? Start with: ${c.cyan('pushpilot doctor')}`);
    return 0;
  }
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (!command) {
    console.error(c.red(`Unknown command: ${name}`));
    console.log(HELP);
    return 2;
  }

  const engine = createEngine({ dryRun: values['dry-run'], assumeYes: values.yes, ui: createTerminalInteraction() });
  if (engine.dryRun) console.log(c.yellow('Dry run: commands are shown but nothing is changed.\n'));

  try {
    return await command(engine);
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
