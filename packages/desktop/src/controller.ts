// The desktop app's brain, with no Electron in it: it holds the open folder,
// runs core workflows, and turns the core's Interaction calls into Prompt
// messages for the window. main.ts connects it to IPC; the tests drive it
// directly with scripted answers.

import * as core from '@tuggo/core';
import type { CanCheck, Check, Engine, Interaction, Option, Step, StepResult } from '@tuggo/core';
import { ACTIONS } from './protocol.ts';
import type { ActionId, Answer, DiffView, HistoryView, LogLine, Prompt, RepoState, RunResult, Snapshot, StepView } from './protocol.ts';

export type Ask = (prompt: Prompt) => Promise<Answer>;
export type Emit = (line: LogLine) => void;
export type RunInteractive = (cmd: string, args: readonly string[], cwd: string) => Promise<number | null>;

/** Thrown when the user closes a question the workflow can't continue without. */
export class Cancelled extends Error {
  constructor() {
    super('Cancelled');
    this.name = 'Cancelled';
  }
}

export function stepView(step: Step): StepView {
  const { action } = step;
  return {
    title: step.title,
    risk: step.risk,
    ...(step.why ? { why: step.why } : {}),
    ...(step.note ? { note: step.note } : {}),
    ...(step.preview?.length ? { preview: step.preview } : {}),
    ...(action.kind === 'exec' ? { command: core.formatCommand(action.cmd, action.args) } : {}),
  };
}

const options = <T>(list: Option<T>[]) => list.map((o) => ({ label: o.label, ...(o.hint ? { hint: o.hint } : {}) }));

export interface InteractionDeps {
  ask: Ask;
  emit: Emit;
  runInteractive: RunInteractive;
}

/** The core's Interaction, implemented with Prompt messages and log lines. */
export function createDesktopInteraction({ ask, emit, runInteractive }: InteractionDeps): Interaction {
  /** The step between showStep and stepFinished: its approval is in progress. */
  let pending: Step | undefined;
  const line = (kind: LogLine['kind'], text: string): void => emit({ kind, text });

  return {
    heading: (text) => line('heading', text.trim()),
    say: (text) => line('say', text),
    info: (text) => line('info', text.trim()),
    success: (text) => line('success', text.trim()),
    warn: (text) => line('warn', text.trim()),
    error: (text) => line('error', text.trim()),
    note: (text) => line('note', text),

    findings(list) {
      for (const f of list) {
        const where = f.line ? `${f.file}:${f.line}` : f.file;
        line(f.severity === 'high' ? 'error' : 'warn', `${where}  ${f.name}  ${f.preview}`);
      }
    },

    changes(items) {
      line('say', `Changed files (${items.length}):`);
      for (const item of items.slice(0, 200)) line('say', `  ${item.path} (${item.status}${item.staged ? ', staged' : ''}${item.risky ? ', looks private' : ''})`);
      if (items.length > 200) line('say', `  … and ${items.length - 200} more`);
    },

    async choose<T>(question: string, list: Option<T>[], defaultIndex = 0): Promise<T> {
      const answer = await ask({ kind: 'pickOne', question, options: options(list), defaultIndex });
      if (answer.kind === 'index' && list[answer.index]) return list[answer.index]!.value;
      // Closing the dialog picks the workflow's own "Cancel" option when it has one.
      const cancel = list.find((o) => o.value === 'cancel');
      if (cancel) return cancel.value;
      throw new Cancelled();
    },

    async pickMany<T>(question: string, list: Option<T>[]): Promise<T[]> {
      const answer = await ask({ kind: 'pickMany', question, options: options(list) });
      if (answer.kind !== 'indexes') throw new Cancelled();
      return answer.indexes.map((i) => list[i]!.value);
    },

    async ask(question, opts = {}) {
      let error: string | undefined;
      for (;;) {
        const answer = await ask({
          kind: 'input',
          question,
          ...(opts.defaultValue !== undefined ? { defaultValue: opts.defaultValue } : {}),
          ...(error ? { error } : {}),
        });
        if (answer.kind !== 'text') throw new Cancelled();
        const problem = opts.validate?.(answer.text) ?? null;
        if (!problem) return answer.text;
        error = problem;
      }
    },

    async confirm(question, defaultYes = true) {
      const answer = await ask({ kind: 'confirm', question, defaultYes });
      return answer.kind === 'yes' && answer.yes;
    },

    async confirmTyped(question, word) {
      const answer = await ask({ kind: 'confirmTyped', question, word, ...(pending ? { step: stepView(pending) } : {}) });
      return answer.kind === 'text' && answer.text === word;
    },

    showStep(step, dryRun) {
      pending = step;
      line('step', `${step.title}${dryRun ? ' (preview only)' : ''}`);
      if (step.why) line('note', step.why);
      for (const p of step.preview ?? []) line('note', `+ ${p}`);
      if (step.action.kind === 'exec') line('command', core.formatCommand(step.action.cmd, step.action.args));
      if (step.note) line('note', step.note);
    },

    async approveStep(step) {
      const answer = await ask({ kind: 'approve', step: stepView(step) });
      return answer.kind === 'yes' && answer.yes;
    },

    stepOutput: (chunk) => line('output', chunk),

    stepFinished(step: Step, result: StepResult) {
      pending = undefined;
      switch (result.status) {
        case 'done':
          return line('result', '✓ Done');
        case 'dry-run':
          return line('note', '(preview only – not run)');
        case 'skipped':
          return line('note', 'Skipped – nothing was changed.');
        case 'stale':
          return line('warn', 'Not run – your files changed after this was shown. Try again.');
        case 'failed': {
          const { action } = step;
          if (result.notFound && action.kind === 'exec') return line('error', `Could not start "${action.cmd}". Is it installed and on your PATH?`);
          line('error', result.code === null ? 'Failed' : `Failed (exit code ${result.code})`);
          const quiet = action.kind !== 'exec' || (action.output ?? 'stream') === 'capture';
          if (quiet && result.stderr.trim()) line('output', result.stderr.trim());
          return;
        }
      }
    },

    // The desktop app has no terminal of its own; interactive programs use runInteractive.
    releaseTerminal() {},
    runInteractive,
  };
}

/**
 * Read-only queries in `cwd`. GIT_OPTIONAL_LOCKS=0 stops a refresh from briefly
 * locking the index, so it can never make the user's own commit fail.
 */
export function reader(cwd: string): CanCheck {
  return { check: (cmd, args = [], opts = {}) => core.run(cmd, args, { cwd, input: opts.input, env: { GIT_OPTIONAL_LOCKS: '0' } }) };
}

export async function loadState(folder: string | null): Promise<RepoState> {
  if (!folder) return { kind: 'no-folder' };
  const here = reader(folder);
  if (!(await core.git.gitVersion(here))) return { kind: 'no-git', folder };
  const root = (await core.git.isRepo(here)) ? await core.git.repoRoot(here) : null;
  if (!root) return { kind: 'no-repo', folder };
  const r = reader(root);
  const [summary, suggestion, branches] = await Promise.all([core.summarize(r), core.previewCommitMessage(r), core.git.branches(r)]);
  return { kind: 'repo', folder, summary, suggestion, branches };
}

const CHECK_ICONS: Record<Check['status'], string> = { ok: '✓', warn: '!', fail: '✗', info: 'i' };

async function perform(action: ActionId, e: Engine, ui: Interaction, arg: string | undefined): Promise<boolean> {
  switch (action) {
    case 'save': {
      const status = await core.save(e);
      return status === 'saved' || status === 'nothing';
    }
    case 'sync':
      return core.SYNC_OK.has(await core.sync(e));
    case 'pull':
      return core.SYNC_OK.has(await core.sync(e, { push: false }));
    case 'push':
      return core.PUSH_OK.has((await core.push(e)).status);
    case 'stage': {
      if (!(await core.openRepo(e))) return false;
      const { result } = await core.stage(e);
      return result === 'staged' || result === 'nothing';
    }
    case 'init': {
      const status = await core.init(e);
      return status === 'created' || status === 'exists';
    }
    case 'branch.create':
      return (await core.createBranch(e, arg)) === 'done';
    case 'branch.switch':
      return (await core.switchBranch(e, arg)) === 'done';
    case 'branch.delete':
      return (await core.deleteBranch(e, arg)) === 'done';
    case 'signIn':
      return (await e.runStep(core.signInStep)).status === 'done';
    case 'setup':
      return (await core.setup(e)).ok;
    case 'doctor': {
      const checks = await core.doctor(e);
      ui.note('Read-only check – nothing is changed.');
      for (const check of checks) {
        const text = `${CHECK_ICONS[check.status]} ${check.label}${check.detail ? ` – ${check.detail}` : ''}`;
        if (check.status === 'fail') ui.error(text);
        else if (check.status === 'warn') ui.warn(text);
        else ui.say(text);
        if (check.fix && check.status !== 'ok') ui.note(`    fix: ${check.fix}`);
      }
      const failed = checks.some((c) => c.status === 'fail');
      if (failed) ui.warn('Some things need fixing – "Set up Git and GitHub" can do it for you.');
      else ui.success('Everything needed is ready.');
      return !failed;
    }
    case 'scan': {
      if (!(await core.openRepo(e))) return false;
      const report = await core.scanStaged(e);
      if (!report.files.length) {
        ui.success('Nothing is staged, so there is nothing to scan. (Saving scans your files automatically.)');
        return true;
      }
      if (!report.findings.length) {
        ui.success(`No secrets found in ${report.files.length} staged file(s).`);
        return true;
      }
      ui.findings(report.findings);
      const high = report.findings.filter((f) => f.severity === 'high').length;
      if (high) ui.error(`${high} problem(s) that should not be committed. Saving will stop and offer to unstage them.`);
      else ui.warn('Possible secrets – check them before committing.');
      return high === 0;
    }
  }
}

export interface Controller {
  readonly folder: string | null;
  readonly busy: string | null;
  setFolder(folder: string | null): void;
  snapshot(): Promise<Snapshot>;
  run(action: ActionId, arg?: string): Promise<RunResult>;
  diff(file?: string): Promise<DiffView | null>;
  history(): Promise<HistoryView | null>;
  /** The open repository's top folder, or null. */
  root(): Promise<string | null>;
}

export function createController(deps: InteractionDeps): Controller {
  let folder: string | null = null;
  let busy: string | null = null;
  const ui = createDesktopInteraction(deps);

  async function root(): Promise<string | null> {
    const state = await loadState(folder);
    return state.kind === 'repo' ? state.summary.root : null;
  }

  return {
    get folder() {
      return folder;
    },
    get busy() {
      return busy;
    },
    setFolder(next) {
      folder = next;
    },

    async snapshot() {
      return { state: await loadState(folder), busy };
    },

    async run(action, arg) {
      const meta = ACTIONS.find((a) => a.id === action);
      if (!meta) return { ok: false, message: 'Unknown action.' };
      if (busy) return { ok: false, message: `Tuggo is still working on "${busy}". Wait for it to finish first.` };
      if (!folder) return { ok: false, message: 'Open a folder first.' };
      busy = meta.title;
      deps.emit({ kind: 'title', text: meta.title });
      const engine = core.createEngine({ cwd: folder, ui });
      try {
        const ok = await perform(action, engine, ui, arg);
        return { ok };
      } catch (error) {
        if (error instanceof Cancelled) {
          deps.emit({ kind: 'note', text: 'Stopped – nothing more was changed.' });
          return { ok: false, message: 'Stopped' };
        }
        const message = (error as Error).message;
        deps.emit({ kind: 'error', text: message });
        return { ok: false, message };
      } finally {
        busy = null;
      }
    },

    async diff(file) {
      const state = await loadState(folder);
      if (state.kind !== 'repo') return null;
      // Only files Git reports as changed: the window can't ask for anything else.
      if (file !== undefined && !state.summary.changes.some((c) => c.path === file)) return null;
      const result = await core.diff(reader(state.summary.root), { paths: file ? [file] : [] });
      return {
        text: result.text,
        truncated: result.truncated,
        files: result.files.map((f) => ({ path: f.path, added: f.added, deleted: f.deleted })),
        untracked: result.untracked,
      };
    },

    async history() {
      const r = await root();
      if (!r) return null;
      const result = await core.history(reader(r), { limit: 200 });
      return {
        graph: result.graph,
        commits: result.commits.map((c) => ({ short: c.short, subject: c.subject, author: c.author, relative: c.relative, refs: c.refs, parents: c.parents.length })),
      };
    },

    root,
  };
}
