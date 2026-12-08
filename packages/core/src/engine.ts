// The engine executes plans under the controlled-automation contract:
//   preview → approval (by risk level) → re-validate → execute → report.
// Interfaces never run commands themselves; they only show and approve.

import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { run } from './exec/run.ts';
import type { CanCheck, RunResult } from './exec/run.ts';
import { fingerprint } from './exec/fingerprint.ts';
import type { ExecAction, Interaction, Outcome, OutputMode, Plan, Step, StepResult, StepStatus } from './types.ts';

export interface EngineOptions {
  cwd?: string;
  dryRun?: boolean;
  /** Auto-approve medium-risk steps. High-risk steps still need a typed confirmation. */
  assumeYes?: boolean;
  ui: Interaction;
}

export interface Engine extends CanCheck {
  cwd: string;
  readonly dryRun: boolean;
  readonly assumeYes: boolean;
  readonly ui: Interaction;
  /** Read-only query. Always runs, never asks. */
  check(cmd: string, args?: readonly string[], options?: { input?: string }): Promise<RunResult>;
  execute(plan: Plan): Promise<Outcome>;
  /** Execute a one-step plan and return that step's result. */
  runStep(step: Step, options?: { fingerprint?: string }): Promise<StepResult>;
}

/** Shorthand for building an exec action. */
export function execAction(cmd: string, args: string[], output: OutputMode = 'stream', extra: Partial<ExecAction> = {}): ExecAction {
  return { kind: 'exec', cmd, args, output, ...extra };
}

function emptyResult(step: Step, status: StepStatus, code: number | null): StepResult {
  return { stepId: step.id, status, code, stdout: '', stderr: '' };
}

export function createEngine(options: EngineOptions): Engine {
  const engine: Engine = {
    cwd: options.cwd ?? process.cwd(),
    dryRun: options.dryRun ?? false,
    assumeYes: options.assumeYes ?? false,
    ui: options.ui,

    check(cmd, args = [], opts = {}) {
      return run(cmd, args, { input: opts.input, cwd: engine.cwd });
    },

    async execute(plan) {
      const { ui } = engine;
      const results: StepResult[] = [];

      for (const [index, step] of plan.steps.entries()) {
        ui.showStep(step, engine.dryRun);

        if (engine.dryRun) {
          const result = emptyResult(step, 'dry-run', 0);
          results.push(result);
          ui.stepFinished(step, result);
          continue;
        }

        if (!(await approve(engine, step))) {
          const result = emptyResult(step, 'skipped', null);
          results.push(result);
          ui.stepFinished(step, result);
          return { ok: false, results, stopped: 'cancelled' };
        }

        if (index === 0 && plan.fingerprint) {
          const now = await fingerprint(engine);
          if (now !== plan.fingerprint) {
            const result = emptyResult(step, 'stale', null);
            results.push(result);
            ui.stepFinished(step, result);
            return { ok: false, results, stopped: 'stale' };
          }
        }

        const result = await perform(engine, step);
        results.push(result);
        ui.stepFinished(step, result);
        if (result.status !== 'done') return { ok: false, results, stopped: 'failed' };
      }
      return { ok: true, results };
    },

    async runStep(step, opts = {}) {
      const outcome = await engine.execute({ workflow: step.id, steps: [step], fingerprint: opts.fingerprint });
      return outcome.results[0] ?? emptyResult(step, 'skipped', null);
    },
  };
  return engine;
}

async function approve(engine: Engine, step: Step): Promise<boolean> {
  if (step.risk === 'low') return true;
  if (step.risk === 'high') {
    return engine.ui.confirmTyped(step.confirmQuestion ?? 'This step is hard to undo.', step.confirmWord ?? 'yes');
  }
  return engine.assumeYes || engine.ui.approveStep(step);
}

async function perform(engine: Engine, step: Step): Promise<StepResult> {
  try {
    if (step.backup) {
      mkdirSync(dirname(step.backup.path), { recursive: true });
      writeFileSync(step.backup.path, step.backup.content, { mode: 0o600 });
    }
    const { action } = step;
    if (action.kind === 'append-file') {
      appendFileSync(action.path, action.text);
      return emptyResult(step, 'done', 0);
    }

    const mode = action.output ?? 'stream';
    if (mode === 'interactive' && engine.ui.runInteractive) {
      const code = await engine.ui.runInteractive(action.cmd, action.args, engine.cwd);
      return emptyResult(step, code === 0 ? 'done' : 'failed', code);
    }
    if (mode === 'interactive') engine.ui.releaseTerminal();
    const result = await run(action.cmd, action.args, {
      cwd: engine.cwd,
      env: action.env,
      input: action.stdin,
      mode,
      onOutput: (chunk, stream) => engine.ui.stepOutput(chunk, stream),
    });
    return {
      stepId: step.id,
      status: result.code === 0 ? 'done' : 'failed',
      code: result.code,
      stdout: result.stdout,
      stderr: result.stderr,
      notFound: result.notFound,
    };
  } catch (error) {
    return { ...emptyResult(step, 'failed', 1), stderr: (error as Error).message };
  }
}
