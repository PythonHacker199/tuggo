// PowerShell execution policy: the reason `tuggo` fails in a fresh Windows
// PowerShell ("running scripts is disabled on this system").

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Engine } from '../src/engine.ts';
import type { RunResult } from '../src/exec/run.ts';
import type { Step, StepResult } from '../src/types.ts';
import {
  ensurePowerShellCanRunTuggo, parsePolicyReport, policyVerdict, readExecutionPolicy, POLICY_FIX_SCRIPT,
} from '../src/platform/platform.ts';

const report = (effective: string, scopes: Record<string, string> = {}): string =>
  [
    ...['MachinePolicy', 'UserPolicy', 'Process', 'CurrentUser', 'LocalMachine'].map((s) => `${s}=${scopes[s] ?? 'Undefined'}`),
    `Effective=${effective}`,
  ].join('\r\n') + '\r\n';

test('parsePolicyReport reads every scope and the effective policy', () => {
  const parsed = parsePolicyReport(report('Restricted', { LocalMachine: 'Restricted' }));
  assert.ok(parsed);
  assert.equal(parsed.effective, 'Restricted');
  assert.equal(parsed.scopes['LocalMachine'], 'Restricted');
  assert.equal(parsed.scopes['CurrentUser'], 'Undefined');
  assert.equal(parsePolicyReport('garbage\n'), null);
  assert.equal(parsePolicyReport(''), null);
});

test('policyVerdict: which policies block npm launchers, and who can fix it', () => {
  const verdict = (out: string): string => {
    const parsed = parsePolicyReport(out);
    assert.ok(parsed);
    return policyVerdict(parsed);
  };
  assert.equal(verdict(report('Restricted')), 'blocked'); // Windows default
  assert.equal(verdict(report('AllSigned', { CurrentUser: 'AllSigned' })), 'blocked');
  assert.equal(verdict(report('RemoteSigned', { CurrentUser: 'RemoteSigned' })), 'ok');
  assert.equal(verdict(report('Unrestricted')), 'ok');
  assert.equal(verdict(report('Bypass')), 'ok');
  assert.equal(verdict(report('Restricted', { MachinePolicy: 'Restricted' })), 'locked');
  assert.equal(verdict(report('AllSigned', { UserPolicy: 'AllSigned' })), 'locked');
});

interface Fake {
  engine: Engine;
  steps: Step[];
  log: string[];
}

/** A fake engine: policy reads come from `reads` in order; the step is approved or not. */
function fakeEngine(reads: string[], approve: boolean): Fake {
  const steps: Step[] = [];
  const log: string[] = [];
  const say = (kind: string) => (text: string): void => { log.push(`${kind}:${text}`); };
  const engine = {
    ui: { heading: say('heading'), say: say('say'), info: say('info'), success: say('success'), warn: say('warn'), note: say('note'), error: say('error') },
    check: async (cmd: string): Promise<RunResult> => {
      assert.equal(cmd, 'powershell');
      const next = reads.shift();
      return next == null ? { code: 1, stdout: '', stderr: 'no more reads' } : { code: 0, stdout: next, stderr: '' };
    },
    runStep: async (step: Step): Promise<StepResult> => {
      steps.push(step);
      return { stepId: step.id, status: approve ? 'done' : 'skipped', code: approve ? 0 : null, stdout: '', stderr: '' };
    },
  } as unknown as Engine;
  return { engine, steps, log };
}

test('readExecutionPolicy does nothing outside Windows', async () => {
  const { engine } = fakeEngine([], true);
  assert.equal(await readExecutionPolicy(engine, 'linux'), null);
  assert.equal(await readExecutionPolicy(engine, 'mac'), null);
});

test('setup stays silent when PowerShell already allows scripts', async () => {
  const fake = fakeEngine([report('RemoteSigned', { CurrentUser: 'RemoteSigned' })], true);
  assert.equal(await ensurePowerShellCanRunTuggo(fake.engine, 'windows'), 'ok');
  assert.equal(fake.steps.length, 0);
  assert.equal(fake.log.length, 0);
});

test('a blocked policy is fixed for the current user only, after a typed yes', async () => {
  const fake = fakeEngine([report('Restricted'), report('RemoteSigned', { CurrentUser: 'RemoteSigned' })], true);
  assert.equal(await ensurePowerShellCanRunTuggo(fake.engine, 'windows'), 'ok');
  assert.equal(fake.steps.length, 1);
  const step = fake.steps[0];
  assert.ok(step);
  assert.equal(step.risk, 'high');
  assert.equal(step.confirmWord, 'yes');
  assert.ok(step.action.kind === 'exec');
  if (step.action.kind === 'exec') {
    assert.equal(step.action.cmd, 'powershell');
    const script = step.action.args.at(-1) ?? '';
    assert.ok(script.endsWith(POLICY_FIX_SCRIPT));
    assert.ok(!/LocalMachine|Unrestricted|Bypass/.test(script), 'never machine-wide, never Unrestricted/Bypass');
  }
  assert.ok(fake.log.some((l) => l.startsWith('success:')));
});

test('declining keeps the policy and points to tuggo.cmd', async () => {
  const fake = fakeEngine([report('Restricted')], false);
  assert.equal(await ensurePowerShellCanRunTuggo(fake.engine, 'windows'), 'blocked');
  assert.equal(fake.steps.length, 1);
  assert.ok(fake.log.some((l) => l.includes('tuggo.cmd')));
});

test('a Group Policy lock is explained, not fought', async () => {
  const fake = fakeEngine([report('Restricted', { MachinePolicy: 'Restricted' })], true);
  assert.equal(await ensurePowerShellCanRunTuggo(fake.engine, 'windows'), 'locked');
  assert.equal(fake.steps.length, 0);
  assert.ok(fake.log.some((l) => l.includes('tuggo.cmd')));
});
