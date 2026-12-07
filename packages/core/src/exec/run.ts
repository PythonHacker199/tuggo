// The only place PushPilot starts other programs.
// shell:false always: user text (commit messages, repo names, paths) is a
// plain argument and can never start another command.

import { spawn } from 'node:child_process';
import type { ChildProcess, StdioOptions } from 'node:child_process';
import type { OutputMode } from '../types.ts';

export interface RunOptions {
  cwd?: string;
  env?: Record<string, string>;
  input?: string;
  mode?: OutputMode;
  onOutput?: (chunk: string, stream: 'stdout' | 'stderr') => void;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
  notFound?: boolean;
}

/** Anything that can run read-only queries: the engine, or a test double. */
export interface CanCheck {
  check(cmd: string, args?: readonly string[], options?: { input?: string }): Promise<RunResult>;
}

/** Quote one argument for display only. */
export function quoteArg(arg: string): string {
  if (arg === '') return '""';
  if (/^[\w@%+=:,./\\-]+$/.test(arg)) return arg;
  return `"${arg.replace(/"/g, '\\"')}"`;
}

export function formatCommand(cmd: string, args: readonly string[] = []): string {
  return [cmd, ...args].map(quoteArg).join(' ');
}

/** Run a program and wait for it. Never rejects. */
export function run(cmd: string, args: readonly string[] = [], options: RunOptions = {}): Promise<RunResult> {
  const { cwd, env, input, mode = 'capture', onOutput } = options;
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let settled = false;
    const finish = (result: RunResult): void => {
      if (!settled) {
        settled = true;
        resolve(result);
      }
    };

    const stdio: StdioOptions = mode === 'interactive' ? 'inherit' : [input != null ? 'pipe' : 'ignore', 'pipe', 'pipe'];
    let child: ChildProcess;
    try {
      child = spawn(cmd, [...args], {
        cwd,
        env: env ? { ...process.env, ...env } : process.env,
        shell: false,
        windowsHide: true,
        stdio,
      });
    } catch (error) {
      const e = error as NodeJS.ErrnoException;
      finish({ code: -1, stdout: '', stderr: e.message, notFound: e.code === 'ENOENT' });
      return;
    }

    if (mode !== 'interactive') {
      child.stdout?.setEncoding('utf8');
      child.stderr?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => {
        out += chunk;
        if (mode === 'stream') onOutput?.(chunk, 'stdout');
      });
      child.stderr?.on('data', (chunk: string) => {
        err += chunk;
        if (mode === 'stream') onOutput?.(chunk, 'stderr');
      });
      if (input != null) child.stdin?.end(input);
    }

    child.on('error', (e: NodeJS.ErrnoException) =>
      finish({ code: -1, stdout: out, stderr: err || e.message, notFound: e.code === 'ENOENT' }));
    child.on('close', (code: number | null) => finish({ code: code ?? -1, stdout: out, stderr: err }));
  });
}
