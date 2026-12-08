// @pushpilot/core – the shared engine used by every PushPilot interface.

export type * from './types.ts';

export { createEngine, execAction } from './engine.ts';
export type { Engine, EngineOptions } from './engine.ts';

export { run, formatCommand, quoteArg } from './exec/run.ts';
export type { CanCheck, RunOptions, RunResult } from './exec/run.ts';
export { fingerprint } from './exec/fingerprint.ts';

export * as git from './git/queries.ts';
export * from './git/helpers.ts';
export * from './safety/secrets.ts';
export * from './platform/platform.ts';
export * from './explain/push-errors.ts';

export { doctor } from './workflows/doctor.ts';
export { push, PUSH_OK, signInStep } from './workflows/push.ts';
export type { PushResult, PushStatus } from './workflows/push.ts';
export { setup } from './workflows/setup.ts';
export type { SetupResult } from './workflows/setup.ts';

export { openRepo, summarize, nextStep, toChangeList } from './workflows/repo.ts';
export type { RepoSummary, NextStep } from './workflows/repo.ts';
export { init, initRepo, offerGitignore } from './workflows/init.ts';
export type { InitStatus } from './workflows/init.ts';
export { stage } from './workflows/stage.ts';
export type { Staging } from './workflows/stage.ts';
export { save, scanAndCommit, suggestCommitMessage, previewCommitMessage, classifyFile, scopeOf } from './workflows/save.ts';
export type { SaveStatus, CommitSuggestion, CommitPreview, CommitType, ChangedFile } from './workflows/save.ts';
export { sync, SYNC_OK, explainUnfinished } from './workflows/sync.ts';
export type { SyncStatus, SyncOptions } from './workflows/sync.ts';
export { createBranch, switchBranch, deleteBranch } from './workflows/branch.ts';
export type { BranchStatus } from './workflows/branch.ts';
export { diff, history, parseNumstatZ } from './workflows/inspect.ts';
export type { DiffResult, DiffFile, HistoryResult } from './workflows/inspect.ts';
export type { CommitInfo, BranchInfo, Operation } from './git/queries.ts';
