// Pure presentation helpers for the VS Code extension. No `vscode` import here,
// so these are unit-tested with node --test like the rest of the project.

import { formatCommand } from '@pushpilot/core';
import type { BranchInfo, ChangeListItem, Check, NextStep, RepoSummary, Step } from '@pushpilot/core';

/** "↑2 ↓1"; empty when nothing to upload or download. */
export function arrows(ahead: number | null, behind: number | null): string {
  const parts: string[] = [];
  if (ahead) parts.push(`↑${ahead}`);
  if (behind) parts.push(`↓${behind}`);
  return parts.join(' ');
}

/** How this branch stands against GitHub, in plain English. */
export function syncDescription(s: RepoSummary): string {
  if (!s.branch) return 'not on a branch (detached HEAD)';
  if (!s.remote) return 'not connected to GitHub';
  if (!s.upstream) return 'not on GitHub yet';
  const parts: string[] = [];
  if (s.ahead) parts.push(`${s.ahead} to upload`);
  if (s.behind) parts.push(`${s.behind} to download`);
  return parts.length ? `${parts.join(', ')} (${s.upstream})` : `in step with ${s.upstream}`;
}

export function statusBarText(s: RepoSummary): string {
  const counts = arrows(s.ahead, s.behind);
  const warn = s.operation ? ' $(warning)' : '';
  return `$(rocket) ${s.branch ?? 'detached'}${counts ? ` ${counts}` : ''}${warn}`;
}

export interface NextAction {
  /** VS Code command id, or null when there is nothing to click. */
  commandId: string | null;
  title: string;
}

const NEXT_ACTIONS: Record<string, NextAction> = {
  'pushpilot save': { commandId: 'pushpilot.save', title: 'Save your changes' },
  'pushpilot push': { commandId: 'pushpilot.push', title: 'Upload to GitHub' },
  'pushpilot pull': { commandId: 'pushpilot.pull', title: 'Get changes from GitHub' },
  'pushpilot sync': { commandId: 'pushpilot.sync', title: 'Sync with GitHub' },
  'pushpilot branch switch': { commandId: 'pushpilot.branch.switch', title: 'Switch to a branch' },
};

/** Turn the core's next step (a CLI command) into something to click in VS Code. */
export function nextAction(next: NextStep): NextAction {
  if (!next.command) return { commandId: null, title: next.reason.startsWith('Everything') ? 'All set' : 'Needs your attention' };
  return NEXT_ACTIONS[next.command] ?? { commandId: null, title: `In a terminal: ${next.command}` };
}

/** The body of an approval dialog: why, what is added, the exact command. */
export function stepDetail(step: Step): string {
  const lines: string[] = [];
  if (step.why) lines.push(step.why, '');
  for (const line of step.preview ?? []) lines.push(`+ ${line}`);
  if (step.action.kind === 'exec') lines.push(`$ ${formatCommand(step.action.cmd, step.action.args)}`);
  else lines.push(`Adds to the file: ${step.action.path}`);
  if (step.note) lines.push('', step.note);
  return lines.join('\n').trim();
}

export function approveButton(step: Step): string {
  return step.action.kind === 'exec' ? 'Run' : 'Make this change';
}

export function changeDescription(item: ChangeListItem): string {
  const staged = item.staged ? ', staged' : '';
  const risky = item.risky ? ' – looks like a secret, not included unless you pick it' : '';
  return `${item.status}${staged}${risky}`;
}

export function branchDescription(b: BranchInfo): string {
  let track: string;
  if (b.gone) track = 'deleted on GitHub';
  else if (b.upstream) track = arrows(b.ahead, b.behind) || 'in step';
  else track = 'only on this computer';
  return b.relative ? `${track} · ${b.relative}` : track;
}

/** File events worth a sidebar refresh: working files, and the parts of .git that move HEAD or branches. */
export function isRelevantChange(path: string): boolean {
  const i = path.indexOf('/.git/');
  if (i < 0) return !path.endsWith('/.git');
  const inside = path.slice(i + '/.git/'.length);
  return inside === 'HEAD' || inside === 'MERGE_HEAD' || inside.startsWith('refs/');
}

const CHECK_ICONS: Record<Check['status'], string> = { ok: '✓', warn: '!', fail: '✗', info: 'i' };

/** `pushpilot doctor` as log lines. */
export function doctorLines(checks: Check[]): string[] {
  const lines: string[] = [];
  for (const check of checks) {
    lines.push(`${CHECK_ICONS[check.status]} ${check.label}${check.detail ? ` – ${check.detail}` : ''}`);
    if (check.fix && check.status !== 'ok') lines.push(`    fix: ${check.fix}`);
  }
  return lines;
}

export function doctorVerdict(checks: Check[]): { ok: boolean; text: string } {
  const fails = checks.filter((c) => c.status === 'fail').length;
  const warns = checks.filter((c) => c.status === 'warn').length;
  if (!fails && !warns) return { ok: true, text: 'All good – you are ready to push.' };
  return { ok: false, text: `${fails} problem(s), ${warns} warning(s). "PushPilot: Set up Git and GitHub" fixes most of them.` };
}
