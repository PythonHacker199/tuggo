// The messages that cross between the Tuggo window (renderer) and the main
// process. Plain JSON only: the window never sees a function, a path outside
// the open repository, or a secret (diffs and history are masked by the core).

import type { BranchInfo, CommitPreview, Risk, RepoSummary } from '@tuggo/core';

/** Every workflow the window can ask for. Anything else is rejected. */
export const ACTIONS = [
  { id: 'save', title: 'Save my changes', hint: 'Commit with a suggested message – scans for secrets first', needsRepo: true },
  { id: 'sync', title: 'Sync with GitHub', hint: 'Get the latest changes, then upload yours', needsRepo: true },
  { id: 'pull', title: 'Get changes from GitHub', hint: 'Download without uploading', needsRepo: true },
  { id: 'push', title: 'Upload to GitHub', hint: 'Creates a private GitHub repository if there is none', needsRepo: false },
  { id: 'stage', title: 'Choose files for the next save', hint: 'Pick exactly which files go into the commit', needsRepo: true },
  { id: 'init', title: 'Start a repository here', hint: 'Turn this folder into a Git repository', needsRepo: false },
  { id: 'branch.create', title: 'New branch', hint: 'Start a separate line of work', needsRepo: true },
  { id: 'branch.switch', title: 'Switch branch', hint: 'Move to another branch', needsRepo: true },
  { id: 'branch.delete', title: 'Delete a branch', hint: 'Asks you to type the name if work would be lost', needsRepo: true },
  { id: 'scan', title: 'Scan for secrets', hint: 'Check the staged files for passwords and keys', needsRepo: true },
  { id: 'doctor', title: 'Check my setup', hint: 'Read-only check of Git, GitHub CLI and sign-in', needsRepo: false },
  { id: 'setup', title: 'Set up Git and GitHub', hint: 'Install and configure what is missing', needsRepo: false },
  { id: 'signIn', title: 'Sign in to GitHub', hint: 'Official GitHub sign-in in your browser', needsRepo: false },
] as const;

export type ActionId = (typeof ACTIONS)[number]['id'];

/** The core's next step is a CLI command; these are the ones the app can do with one click. */
const NEXT: Record<string, ActionId> = {
  'tuggo save': 'save',
  'tuggo sync': 'sync',
  'tuggo pull': 'pull',
  'tuggo push': 'push',
  'tuggo branch switch': 'branch.switch',
};

export function nextActionId(command: string | null): ActionId | null {
  return command ? (NEXT[command] ?? null) : null;
}

export function isActionId(value: unknown): value is ActionId {
  return typeof value === 'string' && ACTIONS.some((a) => a.id === value);
}

/** A step as the approval dialog shows it. */
export interface StepView {
  title: string;
  why?: string;
  note?: string;
  preview?: string[];
  risk: Risk;
  /** The exact command, when the step runs one. */
  command?: string;
}

export interface PromptOption {
  label: string;
  hint?: string;
}

/** A question from a running workflow. Answers refer to options by index. */
export type Prompt =
  | { kind: 'pickOne'; question: string; options: PromptOption[]; defaultIndex: number }
  | { kind: 'pickMany'; question: string; options: PromptOption[] }
  | { kind: 'input'; question: string; defaultValue?: string; error?: string }
  | { kind: 'confirm'; question: string; defaultYes: boolean }
  | { kind: 'approve'; step: StepView }
  | { kind: 'confirmTyped'; question: string; word: string; step?: StepView };

export type Answer =
  | { kind: 'cancel' }
  | { kind: 'index'; index: number }
  | { kind: 'indexes'; indexes: number[] }
  | { kind: 'text'; text: string }
  | { kind: 'yes'; yes: boolean };

export type LogKind = 'title' | 'heading' | 'say' | 'info' | 'success' | 'warn' | 'error' | 'note' | 'step' | 'command' | 'output' | 'result';

export interface LogLine {
  kind: LogKind;
  text: string;
}

export type RepoState =
  | { kind: 'no-folder' }
  | { kind: 'no-git'; folder: string }
  | { kind: 'no-repo'; folder: string }
  | { kind: 'repo'; folder: string; summary: RepoSummary; suggestion: CommitPreview | null; branches: BranchInfo[] };

export interface Snapshot {
  state: RepoState;
  /** Title of the workflow that is running, if any. */
  busy: string | null;
}

export interface RunResult {
  /** false when the workflow failed, was cancelled, or another one was running. */
  ok: boolean;
  message?: string;
}

export interface DiffView {
  text: string;
  truncated: boolean;
  files: { path: string; added: number | null; deleted: number | null }[];
  untracked: string[];
}

export interface HistoryView {
  commits: { short: string; subject: string; author: string; relative: string; refs: string[]; parents: number }[];
  graph: string;
}

/** IPC channel names. */
export const CH = {
  state: 'tuggo:state',
  openFolder: 'tuggo:open-folder',
  run: 'tuggo:run',
  diff: 'tuggo:diff',
  history: 'tuggo:history',
  showFolder: 'tuggo:show-folder',
  answer: 'tuggo:answer',
  /** window → main, once: the first state is on screen. */
  ready: 'tuggo:ready',
  // main → window
  log: 'tuggo:log',
  prompt: 'tuggo:prompt',
  changed: 'tuggo:changed',
} as const;

/** What the preload script exposes to the window as `window.tuggo`. */
export interface TuggoBridge {
  state(): Promise<Snapshot>;
  openFolder(): Promise<Snapshot>;
  run(action: ActionId, arg?: string): Promise<RunResult>;
  diff(file?: string): Promise<DiffView | null>;
  history(): Promise<HistoryView | null>;
  showFolder(): Promise<void>;
  answer(id: number, answer: Answer): Promise<void>;
  ready(): void;
  onLog(listener: (line: LogLine) => void): void;
  onPrompt(listener: (id: number, prompt: Prompt) => void): void;
  onChanged(listener: (snapshot: Snapshot) => void): void;
}

/** Checks an answer that came from the window before a workflow uses it. */
export function isValidAnswer(prompt: Prompt, answer: unknown): answer is Answer {
  if (typeof answer !== 'object' || answer === null) return false;
  const a = answer as Record<string, unknown>;
  if (a.kind === 'cancel') return true;
  switch (prompt.kind) {
    case 'pickOne':
      return a.kind === 'index' && Number.isInteger(a.index) && (a.index as number) >= 0 && (a.index as number) < prompt.options.length;
    case 'pickMany':
      return (
        a.kind === 'indexes' &&
        Array.isArray(a.indexes) &&
        a.indexes.length <= prompt.options.length &&
        a.indexes.every((i) => Number.isInteger(i) && i >= 0 && i < prompt.options.length) &&
        new Set(a.indexes).size === a.indexes.length
      );
    case 'input':
    case 'confirmTyped':
      return a.kind === 'text' && typeof a.text === 'string' && a.text.length <= 1000;
    case 'confirm':
    case 'approve':
      return a.kind === 'yes' && typeof a.yes === 'boolean';
  }
}
