// The terminal implementation of the core's Interaction interface.

import { formatCommand } from '@pushpilot/core';
import type { ChangeListItem, FileStatus, Finding, Interaction, Step, StepResult } from '@pushpilot/core';
import * as t from './terminal.ts';

const { c, icons } = t;

/** Changed-file lists longer than this are cut short on screen (all files stay pickable). */
export const MAX_LISTED = 60;

const STATUS_COLOUR: Record<FileStatus, (text: string) => string> = {
  new: c.green,
  modified: c.yellow,
  deleted: c.red,
  renamed: c.cyan,
  conflict: c.red,
};

export function printFindings(findings: Finding[]): void {
  for (const f of findings) {
    const icon = f.severity === 'high' ? icons.fail : icons.warn;
    const where = f.line ? `${f.file}:${f.line}` : f.file;
    console.log(`  ${icon} ${c.bold(where)}  ${f.name}  ${c.dim(f.preview)}`);
  }
}

export function printChanges(items: ChangeListItem[]): void {
  t.heading(`Changed files (${items.length})`);
  items.slice(0, MAX_LISTED).forEach((item, i) => {
    const warn = item.risky ? c.red('  ⚠ looks like a secret – skipped unless you pick it') : '';
    const staged = item.staged ? c.dim(' (staged)') : '';
    console.log(`  ${String(i + 1).padStart(3)}  ${STATUS_COLOUR[item.status](item.status.padEnd(8))} ${item.path}${staged}${warn}`);
  });
  if (items.length > MAX_LISTED) console.log(c.dim(`  … and ${items.length - MAX_LISTED} more`));
}

export interface TerminalOptions {
  /** Send messages to stderr, so stdout carries only data (used with --json). */
  toStderr?: boolean;
}

export function createTerminalInteraction({ toStderr = false }: TerminalOptions = {}): Interaction {
  const log = toStderr ? (text: string) => console.error(text) : (text: string) => console.log(text);
  return {
    heading: (text) => {
      log('');
      log(c.bold(text));
    },
    say: (text) => log(text),
    info: (text) => log(`${icons.info} ${text}`),
    success: (text) => log(`${icons.ok} ${text}`),
    warn: (text) => log(c.yellow(text)),
    error: (text) => log(c.red(text)),
    note: (text) => log(c.dim(text)),

    findings: printFindings,
    changes: printChanges,

    choose: t.choose,
    async pickMany(question, options) {
      const answer = await t.ask(`${question} Type their numbers, for example 1,3,5-8`, {
        validate: (v) => (t.parseSelection(v, options.length) ? null : `Use numbers from 1 to ${options.length}, like 1,3,5-8`),
      });
      return (t.parseSelection(answer, options.length) ?? []).flatMap((i) => {
        const option = options[i];
        return option ? [option.value] : [];
      });
    },
    ask: t.ask,
    confirm: t.confirm,
    confirmTyped: t.confirmTyped,

    showStep(step: Step) {
      console.log('');
      console.log(`${icons.step} ${c.bold(step.title)}`);
      if (step.why) console.log(c.dim(t.indent(step.why, 2)));
      for (const line of step.preview ?? []) console.log(`  ${c.yellow('+')} ${line}`);
      if (step.action.kind === 'exec') {
        console.log(`  ${c.yellow('$')} ${formatCommand(step.action.cmd, step.action.args)}`);
      }
      if (step.note) console.log(c.dim(t.indent(step.note, 4)));
    },

    approveStep(step) {
      return t.confirm(step.action.kind === 'exec' ? 'Run this?' : 'Make this change?');
    },

    stepOutput(chunk, stream) {
      (stream === 'stderr' ? process.stderr : process.stdout).write(chunk);
    },

    stepFinished(step: Step, result: StepResult) {
      const { action } = step;
      switch (result.status) {
        case 'done':
          console.log(c.green('  ✓ Done'));
          break;
        case 'dry-run':
          console.log(c.dim(action.kind === 'exec' ? '  (dry run – not executed)' : '  (dry run – not changed)'));
          break;
        case 'skipped':
          console.log(c.dim('  Skipped – nothing was changed.'));
          break;
        case 'stale':
          console.log(c.yellow('  Not run – your files changed after this was shown.'));
          break;
        case 'failed':
          if (result.notFound && action.kind === 'exec') {
            console.log(c.red(`  ✗ Could not start "${action.cmd}". Is it installed and on your PATH?`));
          } else {
            console.log(c.red(result.code === null ? '  ✗ Failed' : `  ✗ Failed (exit code ${result.code})`));
            const quiet = action.kind !== 'exec' || (action.output ?? 'stream') === 'capture';
            if (quiet && result.stderr.trim()) console.log(t.indent(result.stderr.trim()));
          }
          break;
      }
    },

    releaseTerminal: t.closePrompts,
  };
}
