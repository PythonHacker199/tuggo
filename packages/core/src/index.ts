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
export { push, PUSH_OK } from './workflows/push.ts';
export type { PushResult, PushStatus } from './workflows/push.ts';
export { setup } from './workflows/setup.ts';
export type { SetupResult } from './workflows/setup.ts';
