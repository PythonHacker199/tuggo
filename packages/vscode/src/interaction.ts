// The VS Code implementation of the core's Interaction interface.
// Messages go to the "PushPilot" log; questions go through the Prompter
// (pickers, input boxes, modal approvals); programs that need a terminal
// (installers, GitHub sign-in) open in a VS Code terminal.

import { formatCommand } from '@pushpilot/core';
import type { Interaction, Option, Step, StepResult } from '@pushpilot/core';
import type { Prompter } from './prompter.ts';
import { changeDescription } from './present.ts';

/** Thrown when the user dismisses a question the workflow can't continue without. */
export class Cancelled extends Error {
  constructor() {
    super('Cancelled');
    this.name = 'Cancelled';
  }
}

export interface Log {
  appendLine(text: string): void;
  append(text: string): void;
  show(preserveFocus?: boolean): void;
}

/** Non-blocking notifications. */
export interface Notifier {
  info(text: string): void;
  warn(text: string): void;
  error(text: string): void;
}

export interface VSCodeInteractionDeps {
  log: Log;
  notify: Notifier;
  /** Read on every question, so tests can swap it at any time. */
  prompter: () => Prompter;
  runInTerminal: (cmd: string, args: readonly string[], cwd: string) => Promise<number | null>;
}

const clean = (text: string): string => text.trim();

export function createVSCodeInteraction(deps: VSCodeInteractionDeps): Interaction {
  const { log, notify } = deps;
  /** The step between showStep and stepFinished: its approval is in progress. */
  let pending: Step | undefined;

  return {
    heading(text) {
      log.appendLine('');
      log.appendLine(clean(text));
    },
    say: (text) => log.appendLine(text),
    info: (text) => log.appendLine(`i ${clean(text)}`),
    note: (text) => log.appendLine(text),
    success(text) {
      log.appendLine(`✓ ${clean(text)}`);
      notify.info(clean(text));
    },
    warn(text) {
      log.appendLine(`! ${clean(text)}`);
      notify.warn(clean(text));
    },
    error(text) {
      log.appendLine(`✗ ${clean(text)}`);
      notify.error(clean(text));
    },

    findings(list) {
      for (const f of list) {
        const where = f.line ? `${f.file}:${f.line}` : f.file;
        log.appendLine(`  ${f.severity === 'high' ? '✗' : '!'} ${where}  ${f.name}  ${f.preview}`);
      }
      log.show(true);
    },

    changes(items) {
      log.appendLine(`Changed files (${items.length}):`);
      for (const item of items.slice(0, 200)) log.appendLine(`  ${item.path} (${changeDescription(item)})`);
      if (items.length > 200) log.appendLine(`  … and ${items.length - 200} more`);
    },

    async choose<T>(question: string, options: Option<T>[], defaultIndex = 0): Promise<T> {
      const value = await deps.prompter().pickOne(question, options.map((o) => ({ label: o.label, description: o.hint, value: o.value })), defaultIndex);
      if (value !== undefined) return value;
      // Escape picks the workflow's own "Cancel" option when it has one.
      const cancel = options.find((o) => o.value === 'cancel');
      if (cancel) return cancel.value;
      throw new Cancelled();
    },

    async pickMany<T>(question: string, options: Option<T>[]): Promise<T[]> {
      const values = await deps.prompter().pickMany(question, options.map((o) => ({ label: o.label, description: o.hint, value: o.value })));
      if (values === undefined) throw new Cancelled();
      return values;
    },

    async ask(question, options = {}) {
      const answer = await deps.prompter().input(question, options.defaultValue, options.validate);
      if (answer === undefined) throw new Cancelled();
      return answer;
    },

    confirm: (question) => deps.prompter().confirm(question),
    confirmTyped: (question, word) => deps.prompter().confirmTyped(question, word, pending),

    showStep(step, dryRun) {
      pending = step;
      log.appendLine('');
      log.appendLine(`▸ ${step.title}${dryRun ? ' (preview only)' : ''}`);
      if (step.why) log.appendLine(`  ${step.why}`);
      for (const line of step.preview ?? []) log.appendLine(`  + ${line}`);
      if (step.action.kind === 'exec') log.appendLine(`  $ ${formatCommand(step.action.cmd, step.action.args)}`);
      if (step.note) log.appendLine(`  ${step.note}`);
      log.show(true);
    },

    approveStep: (step) => deps.prompter().approve(step),

    stepOutput: (chunk) => log.append(chunk),

    stepFinished(step: Step, result: StepResult) {
      pending = undefined;
      switch (result.status) {
        case 'done':
          log.appendLine('  ✓ Done');
          break;
        case 'dry-run':
          log.appendLine('  (preview only – not run)');
          break;
        case 'skipped':
          log.appendLine('  Skipped – nothing was changed.');
          break;
        case 'stale':
          log.appendLine('  Not run – your files changed after this was shown. Try again.');
          notify.warn('Your files changed after the preview, so nothing was run. Try again.');
          break;
        case 'failed': {
          const { action } = step;
          if (result.notFound && action.kind === 'exec') {
            log.appendLine(`  ✗ Could not start "${action.cmd}". Is it installed and on your PATH?`);
          } else {
            log.appendLine(result.code === null ? '  ✗ Failed' : `  ✗ Failed (exit code ${result.code})`);
            const quiet = action.kind !== 'exec' || (action.output ?? 'stream') === 'capture';
            if (quiet && result.stderr.trim()) log.appendLine(result.stderr.trim());
          }
          log.show(true);
          break;
        }
      }
    },

    // VS Code has no terminal of ours to hand over; interactive programs use runInteractive.
    releaseTerminal() {},
    runInteractive: (cmd, args, cwd) => deps.runInTerminal(cmd, args, cwd),
  };
}
