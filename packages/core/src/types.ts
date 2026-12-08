// Shared types for PushPilot. Every interface (CLI, VS Code, desktop) speaks
// these types, so a plan shown in one looks and behaves the same in another.

/** low = read-only, no approval · medium = reversible, approval · high = destructive or public, typed confirmation */
export type Risk = 'low' | 'medium' | 'high';

/** capture = quiet · stream = show output live · interactive = the program needs the terminal */
export type OutputMode = 'capture' | 'stream' | 'interactive';

export interface ExecAction {
  kind: 'exec';
  cmd: string;
  args: string[];
  stdin?: string;
  env?: Record<string, string>;
  output?: OutputMode;
}

export interface AppendFileAction {
  kind: 'append-file';
  path: string;
  text: string;
}

export type Action = ExecAction | AppendFileAction;

/** One change PushPilot wants to make. Plain data: it can be shown, logged or sent over RPC. */
export interface Step {
  id: string;
  title: string;
  why?: string;
  note?: string;
  /** Lines to show before approval (e.g. .gitignore rules being added). */
  preview?: string[];
  risk: Risk;
  /** High risk only: the question and the exact word the user must type. */
  confirmQuestion?: string;
  confirmWord?: string;
  action: Action;
  /** Written after approval, before the action runs (e.g. the old PATH). */
  backup?: { path: string; content: string };
}

export interface Plan {
  workflow: string;
  steps: Step[];
  /** Repository state when the plan was shown. If it differs at execution time, nothing runs. */
  fingerprint?: string;
}

export type StepStatus = 'done' | 'failed' | 'skipped' | 'dry-run' | 'stale';

export interface StepResult {
  stepId: string;
  status: StepStatus;
  code: number | null;
  stdout: string;
  stderr: string;
  notFound?: boolean;
}

export interface Outcome {
  ok: boolean;
  results: StepResult[];
  stopped?: 'cancelled' | 'stale' | 'failed';
}

export type Severity = 'high' | 'warn';

export interface Finding {
  file: string;
  line: number | null;
  rule: string;
  name: string;
  severity: Severity;
  /** Always masked – never a full secret. */
  preview: string;
}

export interface ScanReport {
  files: string[];
  findings: Finding[];
  skipped: { file: string; reason: string }[];
}

export type CheckStatus = 'ok' | 'warn' | 'fail' | 'info';

export interface Check {
  status: CheckStatus;
  label: string;
  detail?: string;
  fix?: string;
}

/** One entry of `git status --porcelain`. */
export interface ChangeEntry {
  x: string;
  y: string;
  path: string;
  from?: string;
}

export type FileStatus = 'new' | 'modified' | 'deleted' | 'renamed' | 'conflict';

export interface ChangeListItem {
  status: FileStatus;
  path: string;
  staged: boolean;
  risky: boolean;
}

export interface Option<T> {
  label: string;
  hint?: string;
  value: T;
}

export interface AskOptions {
  defaultValue?: string;
  validate?: (value: string) => string | null;
}

/**
 * Everything the core needs from a user interface. The core never prints or
 * prompts directly – it calls these methods. The CLI implements them in the
 * terminal; VS Code and the desktop app will implement them with their own UI.
 */
export interface Interaction {
  heading(text: string): void;
  say(text: string): void;
  info(text: string): void;
  success(text: string): void;
  warn(text: string): void;
  error(text: string): void;
  note(text: string): void;

  /** Show scanner findings (already masked). */
  findings(list: Finding[]): void;
  /** Show changed files. `pickMany` options that follow use the same order. */
  changes(items: ChangeListItem[]): void;

  choose<T>(question: string, options: Option<T>[], defaultIndex?: number): Promise<T>;
  pickMany<T>(question: string, options: Option<T>[]): Promise<T[]>;
  ask(question: string, options?: AskOptions): Promise<string>;
  confirm(question: string, defaultYes?: boolean): Promise<boolean>;
  confirmTyped(question: string, word: string): Promise<boolean>;

  /** Preview a step (always called, also in dry-run mode). */
  showStep(step: Step, dryRun: boolean): void;
  /** Approval for a medium-risk step. High-risk steps use confirmTyped. */
  approveStep(step: Step): Promise<boolean>;
  stepOutput(chunk: string, stream: 'stdout' | 'stderr'): void;
  stepFinished(step: Step, result: StepResult): void;
  /** Called before a program that needs the terminal for itself (installers, browser sign-in). */
  releaseTerminal(): void;
  /**
   * Optional: run a program that needs a terminal (installers, browser sign-in)
   * somewhere the user can see and type into it, and resolve with its exit code.
   * Interfaces without a terminal of their own (VS Code, desktop) implement this;
   * the engine has already shown and approved the step. Still no shell.
   */
  runInteractive?(cmd: string, args: readonly string[], cwd: string): Promise<number | null>;
}
